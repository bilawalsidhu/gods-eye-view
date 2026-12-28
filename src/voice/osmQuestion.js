/**
 * The optional parts of an `osm_query`: conditions on what OpenStreetMap says
 * about each place, a relation to another kind (near, far from) and an order.
 * They combine freely, and either side of a relation may be a live layer
 * (`liveSide.js`), whose conditions are `liveFilters`. Pure: `osmActions.js`
 * fetches, this decides.
 *
 * A place whose tags do not say whether it meets a condition is unknown: it
 * is left out of the matches, and the answer says for how many places the
 * fact is known.
 *
 * @module voice/osmQuestion
 */
import {
  describeOsmCondition,
  normalizeOsmCondition,
  OSM_NUMERIC_FACT_IDS,
  osmConditionHolds,
  osmFactLabel,
  osmFactText,
} from '../data/osmFacts.js';
import { matchOsmPreset, OSM_PRESETS } from '../data/osmPresets.js';
import { nearestAmong, searchedKm } from '../data/osmRelation.js';
import { approxDistanceKm } from '../data/approxDistance.js';
import {
  assignLiveFilters,
  describeLiveFilters,
  LIVE_KIND_LABELS,
  liveNumericFields,
  matchLiveKind,
} from './liveSide.js';
import { voiceLayer } from './layerManifest.js';

const MAX_CONDITIONS = 6;
const MAX_KM = 100;
const RELATIONS = Object.freeze(['near', 'farFrom']);

const refuse = (code, error) => ({ ok: false, code, error });

/** Models fill parts they do not use with blanks; those are absent. */
const isBlank = (value) =>
  value === null || value === undefined || !String(value).trim();
const isBlankRelation = (input) =>
  isBlank(input) ||
  (typeof input === 'object' && !Array.isArray(input) && isBlank(input.what));

/**
 * What a phrase asks for: a live kind (`live: true`, `id` its layer) or an
 * OpenStreetMap preset, else null.
 */
export const matchKind = (phrase) =>
  matchLiveKind(phrase) || matchOsmPreset(phrase);

/** How a question reads, orders and says the numbers of what it lists. */
const factsOf = (kind) =>
  kind?.live
    ? {
        numeric: liveNumericFields(kind.id),
        label: (id) => id,
        text: (id, value) => {
          const unit = voiceLayer(kind.id).query.fields[id].unit;
          return `${value}${unit && /^\p{L}+$/u.test(unit) ? ` ${unit}` : ''}`;
        },
      }
    : {
        numeric: OSM_NUMERIC_FACT_IDS,
        label: osmFactLabel,
        text: osmFactText,
      };

function parseRelation(key, input) {
  if (typeof input !== 'object' || Array.isArray(input))
    return refuse(
      'BAD_VALUE',
      `${key} needs {what, km}, such as {what: "fire station", km: 2}, not "${input}".`,
    );
  const preset = matchKind(input.what);
  if (!preset)
    return refuse(
      'UNKNOWN_KIND',
      `${key} has no kind "${input.what}". Possible: ${[
        ...LIVE_KIND_LABELS,
        ...Object.values(OSM_PRESETS).map(({ label }) => label),
      ].join(', ')}.`,
    );
  const km = isBlank(input.km) ? NaN : Number(input.km);
  if (!(km > 0 && km <= MAX_KM))
    return refuse(
      'BAD_DISTANCE',
      `${key} needs km above 0 and up to ${MAX_KM}, not "${input.km}".`,
    );
  return { ok: true, relation: { key, preset, km } };
}

/** A given centre, or null when either coordinate does not read. */
function parseCenter(center) {
  const [lat, lon] = [center?.lat, center?.lon].map((value) =>
    isBlank(value) ? NaN : Number(value),
  );
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

function parseSort(args, relations, { numeric }) {
  const by = args.sortBy;
  const dir = args.sortDir;
  if (dir && !['asc', 'desc'].includes(dir))
    return refuse('BAD_SORT', 'sortDir must be asc or desc.');
  if (by === 'distance') {
    const center = parseCenter(args.center);
    if (center && !(Math.abs(center.lat) <= 90 && Math.abs(center.lon) <= 180))
      return refuse('BAD_SORT', 'center needs lat and lon in degrees.');
    return { ok: true, sort: { by, dir: dir || 'asc', center } };
  }
  if (RELATIONS.includes(by)) {
    if (!relations.some(({ key }) => key === by))
      return refuse('BAD_SORT', `sortBy ${by} needs ${by} with a kind and km.`);
    return {
      ok: true,
      sort: { by, dir: dir || (by === 'near' ? 'asc' : 'desc') },
    };
  }
  if (!numeric.includes(by))
    return refuse(
      'UNKNOWN_FIELD',
      `Cannot sort by "${by}". Possible: distance, near, farFrom, ${numeric.join(', ')}.`,
    );
  return { ok: true, sort: { by, dir: dir || 'desc' } };
}

/**
 * Check an osm_query's optional parts.
 * @param {object} args Tool arguments.
 * @param {object} [kind] What `what` asks for, from {@link matchKind}.
 * @returns {{ok: true, question: object|null}|{ok: false, code: string, error: string}}
 *   `question` is null when no optional part is given. Its `liveFilters` are
 *   the conditions per live layer.
 */
export function parseOsmQuestion(args, kind = null) {
  const given = args.conditions ?? [];
  if (!Array.isArray(given) || given.length > MAX_CONDITIONS)
    return refuse(
      'BAD_VALUE',
      `conditions is a list of up to ${MAX_CONDITIONS}.`,
    );
  const conditions = [];
  for (const input of given) {
    const { condition, error } = normalizeOsmCondition(input);
    if (error) return refuse('BAD_CONDITION', error);
    conditions.push(condition);
  }
  const relations = [];
  for (const key of RELATIONS) {
    if (isBlankRelation(args[key])) continue;
    const parsed = parseRelation(key, args[key]);
    if (!parsed.ok) return parsed;
    relations.push(parsed.relation);
  }
  const facts = factsOf(kind);
  let sort = null;
  if (!isBlank(args.sortBy)) {
    const parsed = parseSort(args, relations, facts);
    if (!parsed.ok) return parsed;
    sort = parsed.sort;
  }
  const live = [kind, ...relations.map(({ preset }) => preset)].filter(
    (one) => one?.live,
  );
  if (kind?.live) {
    if (!relations.length)
      return refuse(
        'NO_RELATION',
        `${kind.label} on their own are for analyst_query, layers ["${kind.id}"]. Here they need near or farFrom.`,
      );
    if (conditions.length)
      return refuse(
        'BAD_CONDITION',
        `conditions are about mapped places. Use liveFilters for ${kind.label}.`,
      );
  }
  const filters = args.liveFilters ?? [];
  if (!Array.isArray(filters) || filters.length > MAX_CONDITIONS)
    return refuse(
      'BAD_VALUE',
      `liveFilters is a list of up to ${MAX_CONDITIONS}.`,
    );
  if (filters.length && !live.length)
    return refuse(
      'BAD_CONDITION',
      `liveFilters need a live kind in what, near or farFrom: ${LIVE_KIND_LABELS.join(', ')}.`,
    );
  const assigned = assignLiveFilters(
    filters,
    live.map(({ id }) => id),
    kind?.live ? kind.id : null,
  );
  if (assigned.error) return refuse(assigned.code, assigned.error);
  const liveFilters = assigned.byLayer;
  for (const relation of relations) {
    const own = liveFilters.get(relation.preset.id);
    if (relation.preset.live && own.length)
      relation.preset = {
        ...relation.preset,
        label: `${relation.preset.label} with ${describeLiveFilters(own, relation.preset.id)}`,
      };
  }
  // Said nearest (or farthest) first: the distance is half of the answer.
  if (live.length && !sort) {
    const { key } = relations.find(({ preset }) => preset.live) || relations[0];
    sort = { by: key, dir: key === 'near' ? 'asc' : 'desc' };
  }
  return {
    ok: true,
    question:
      conditions.length || relations.length || sort
        ? { conditions, relations, sort, facts, kind, liveFilters }
        : null,
  };
}

/**
 * The places that meet every condition, and for how many of all the places
 * each condition's fact is known.
 * @param {object[]} records
 * @param {object[]} conditions
 * @param {(record: object) => object[]} tagsOf A record's OpenStreetMap tags,
 *   one set per mapping.
 */
export function applyConditions(records, conditions, tagsOf) {
  const known = conditions.map(() => 0);
  const rows = records.filter((record) => {
    const held = conditions.map((condition) =>
      osmConditionHolds(condition, tagsOf(record)),
    );
    held.forEach((value, i) => {
      if (value !== null) known[i] += 1;
    });
    return held.every((value) => value === true);
  });
  return {
    rows,
    facts: conditions.map(({ field }, i) => ({
      label: osmFactLabel(field),
      known: known[i],
      of: records.length,
    })),
  };
}

/** The relation's record fields: `nearKm` and `nearName`, or `farFrom…`. */
const kmField = (key) => `${key}Km`;
/** Set instead of the distance when nothing was found as far as searched. */
const AT_LEAST = 'farFromAtLeastKm';
const nameField = (key) => `${key}Name`;

/**
 * The places within `km` of the other kind (`near`), or farther than `km`
 * from all of it (`farFrom`), each with the nearest one's distance and name.
 * The nearest one to a far place may lie outside the searched box; then both
 * are null and `farFromAtLeastKm` says how far around it none is mapped.
 * @param {object[]} records
 * @param {{key: string, preset: object, km: number}} relation
 * @param {{records: object[], box: number[]|null}} others The other kind, from
 *   a box at least `km` larger on every side, or null when only the ground
 *   within `km` of each place was searched.
 * @param {string} kind The places' own preset id.
 */
export function applyRelation(records, { key, preset, km }, others, kind) {
  const rows = [];
  const nearestTo = nearestAmong(others.records);
  for (const record of records) {
    const nearest = nearestTo(record, {
      sameKind: preset.id === kind && !preset.live,
    });
    const isNear = nearest !== null && nearest.km <= km;
    if (isNear !== (key === 'near')) continue;
    const searched = others.box
      ? Math.max(km, searchedKm(record, others.box))
      : km;
    const certain = nearest !== null && (isNear || nearest.km <= searched);
    rows.push({
      ...record,
      [kmField(key)]: certain ? Math.round(nearest.km * 100) / 100 : null,
      [nameField(key)]: certain ? nearest.place.name : null,
      // Rounded down: "at least" has to stay true.
      ...(certain ? {} : { [AT_LEAST]: Math.floor(searched * 100) / 100 }),
    });
  }
  return rows;
}

/**
 * Order the matches; places without the value go last, whichever way. A far
 * place with only a lower bound counts as farther than any known distance.
 * @param {object[]} rows
 * @param {{by: string, dir: string}} sort
 * @param {(id: string, row: object) => number|null} factOf A row's own number.
 * @param {{lat: number, lon: number}|null} center
 * @returns {{rows: object[], values: Map<string, number|null>}}
 */
export function sortRows(rows, { by, dir }, factOf, center) {
  const valueOf = (row) => {
    if (by === 'distance')
      return approxDistanceKm(center.lat, center.lon, row.lat, row.lon);
    if (RELATIONS.includes(by)) return row[kmField(by)] ?? row[AT_LEAST];
    return factOf(by, row);
  };
  const values = new Map(rows.map((row) => [row.id, valueOf(row)]));
  const sign = dir === 'asc' ? 1 : -1;
  const bounded = (row) => by === 'farFrom' && row[AT_LEAST] !== undefined;
  const sorted = rows.slice().sort((a, b) => {
    if (bounded(a) !== bounded(b)) return bounded(a) ? sign : -sign;
    const [x, y] = [values.get(a.id), values.get(b.id)];
    if (x === null || y === null) return (x === null) - (y === null);
    return (x - y) * sign;
  });
  return { rows: sorted, values };
}

const kmText = (km) =>
  km < 1 ? `${Math.round(km * 1000)} m` : `${Math.round(km * 10) / 10} km`;

/** Rounded down, for "more than". */
const boundText = (km) => kmText(km < 1 ? km : Math.floor(km * 10) / 10);

/**
 * The question's conditions and relations in words, for "(…)". Far from a
 * kind nobody mapped here is not a finding, so it is left out.
 */
function describeQuestion(
  { conditions, relations, kind, liveFilters },
  unmapped,
) {
  return [
    ...conditions.map(describeOsmCondition),
    ...(kind?.live && liveFilters.get(kind.id).length
      ? [describeLiveFilters(liveFilters.get(kind.id), kind.id)]
      : []),
    ...relations
      .filter(
        (relation) => relation.key === 'near' || !unmapped.includes(relation),
      )
      .map(({ key, preset, km }) =>
        key === 'near'
          ? `within ${kmText(km)} of ${preset.label}`
          : `more than ${kmText(km)} from ${preset.label}`,
      ),
  ].join(', ');
}

/**
 * Which far place comes first, when some have only a lower bound: named only
 * where no bound leaves it open. Null when every distance is known.
 */
function describeBounded(dir, rows, unnamed) {
  const bounds = rows.map((row) => row[AT_LEAST]).filter(Number.isFinite);
  if (!bounds.length) return null;
  const word = dir === 'asc' ? 'closest' : 'farthest';
  const [first, second] = rows;
  // Not Math.min(...bounds): a live layer can hold too many to spread.
  const least = bounds.reduce((low, bound) => Math.min(low, bound));
  const settled =
    rows.length === 1 ||
    (dir === 'asc'
      ? first.farFromKm !== null && first.farFromKm <= least
      : bounds.length === 1 && first[AT_LEAST] >= second.farFromKm);
  if (!settled)
    return `${word} not certain: ${bounds.length} of them ${bounds.length === 1 ? 'is' : 'are'} more than ${boundText(least)} from any, how much is not known`;
  return first.farFromKm === null
    ? `${word}: ${first.name || unnamed}, more than ${boundText(first[AT_LEAST])} from any`
    : null;
}

/**
 * What an order adds to the answer: the first place, and for how many
 * matches the value is known when not for all.
 * @returns {{first: string|null, fact: object|null}}
 */
function describeSort({ by, dir }, facts, rows, values, unnamed) {
  const known = [...values.values()].filter((value) => value !== null).length;
  const isFact = facts.numeric.includes(by);
  const fact =
    known < rows.length
      ? { label: facts.label(by), known, of: rows.length }
      : null;
  if (!known) return { first: null, fact };
  const [row] = rows;
  const name = row.name || unnamed;
  const value = values.get(row.id);
  if (isFact) {
    // A century sorts by its middle year; the answer says what is mapped.
    const told = (by === 'startYear' && row.startDate) || facts.text(by, value);
    const [low, high] =
      by === 'startYear' ? ['earliest', 'latest'] : ['lowest', 'highest'];
    const end = dir === 'asc' ? low : high;
    return { first: `${end} by ${facts.label(by)}: ${name}, ${told}`, fact };
  }
  const bounded = by === 'farFrom' && describeBounded(dir, rows, unnamed);
  if (bounded) return { first: bounded, fact };
  const from = row[nameField(by)];
  return {
    first: `${dir === 'asc' ? 'closest' : 'farthest'}: ${name}, ${kmText(value)}${from ? ` from ${from}` : ''}`,
    fact,
  };
}

const n = (value) => value.toLocaleString('en-US');

/**
 * What the answer says about a question.
 * @param {object} question
 * @param {{rows: object[], values: Map, facts: object[], unmapped: object[], unnamed: string}} found
 *   The ordered matches, their order values, each condition's known count,
 *   and the relations whose other kind is not mapped around here at all.
 * @returns {{criteria: string, facts: object[], notes: string[]}} The parts
 *   in words, for how many places each fact is known, and what follows the count.
 */
export function describeAnswer(
  question,
  { rows, values, facts, unmapped, unnamed },
) {
  // With none mapped there is no distance to order by.
  const orderable = !unmapped.some(({ key }) => key === question.sort?.by);
  const order =
    question.sort && rows.length && orderable
      ? describeSort(question.sort, question.facts, rows, values, unnamed)
      : null;
  const told = [...facts, order?.fact].filter((fact) => fact?.of);
  return {
    criteria: describeQuestion(question, unmapped),
    facts: told,
    notes: [
      ...new Set(
        [
          order?.first,
          ...told
            .filter(({ known, of }) => known < of)
            .map(
              ({ label, known, of }) =>
                `${label} known for ${n(known)} of ${n(of)}`,
            ),
        ].filter(Boolean),
      ),
    ],
  };
}

/** A sorted or related row's own numbers, for the numbered list. */
export function referentDetail(row, { relations, sort }, values) {
  const detail = {};
  for (const { key } of relations)
    if (row[kmField(key)] !== null) {
      detail[kmField(key)] = row[kmField(key)];
      if (row[nameField(key)]) detail[nameField(key)] = row[nameField(key)];
    } else detail[AT_LEAST] = row[AT_LEAST];
  const value = sort ? values.get(row.id) : null;
  if (sort?.by === 'startYear') {
    // A century sorts by its middle, but only one definite year is a year.
    if (row.startYear !== null) detail.startYear = row.startYear;
    if (row.startDate) detail.startDate = row.startDate;
  } else if (
    value !== null &&
    value !== undefined &&
    !RELATIONS.includes(sort.by)
  )
    detail[sort.by === 'distance' ? 'distanceKm' : sort.by] =
      Math.round(value * 100) / 100;
  return detail;
}
