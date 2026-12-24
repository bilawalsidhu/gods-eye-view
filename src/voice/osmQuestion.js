/**
 * The optional parts of an `osm_query`: conditions on what OpenStreetMap says
 * about each place, a relation to another kind (near, far from) and an order.
 * They combine freely. Pure: `osmActions.js` fetches, this decides.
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
  osmFactValue,
} from '../data/osmFacts.js';
import { matchOsmPreset, OSM_PRESETS } from '../data/osmPresets.js';
import { nearestIsCertain, nearestPlace } from '../data/osmRelation.js';
import { approxDistanceKm } from '../data/approxDistance.js';

const MAX_CONDITIONS = 6;
const MAX_KM = 100;
const RELATIONS = Object.freeze(['near', 'farFrom']);

const refuse = (code, error) => ({ ok: false, code, error });

function parseRelation(key, input) {
  const preset = matchOsmPreset(input.what);
  if (!preset)
    return refuse(
      'UNKNOWN_KIND',
      `${key} has no kind "${input.what}". Possible: ${Object.values(
        OSM_PRESETS,
      )
        .map(({ label }) => label)
        .join(', ')}.`,
    );
  const km = input.km === null || input.km === '' ? NaN : Number(input.km);
  if (!(km > 0 && km <= MAX_KM))
    return refuse(
      'BAD_DISTANCE',
      `${key} needs km above 0 and up to ${MAX_KM}, not "${input.km}".`,
    );
  return { ok: true, relation: { key, preset, km } };
}

function parseSort(args, relations) {
  const by = args.sortBy;
  const dir = args.sortDir;
  if (dir && !['asc', 'desc'].includes(dir))
    return refuse('BAD_SORT', 'sortDir must be asc or desc.');
  if (by === 'distance') {
    const center = args.center || null;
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
  if (!OSM_NUMERIC_FACT_IDS.includes(by))
    return refuse(
      'UNKNOWN_FIELD',
      `Cannot sort by "${by}". Possible: distance, near, farFrom, ${OSM_NUMERIC_FACT_IDS.join(', ')}.`,
    );
  return { ok: true, sort: { by, dir: dir || 'desc' } };
}

/**
 * Check an osm_query's optional parts.
 * @param {object} args Tool arguments.
 * @returns {{ok: true, question: object|null}|{ok: false, code: string, error: string}}
 *   `question` is null when no optional part is given.
 */
export function parseOsmQuestion(args) {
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
    if (!args[key]) continue;
    const parsed = parseRelation(key, args[key]);
    if (!parsed.ok) return parsed;
    relations.push(parsed.relation);
  }
  let sort = null;
  if (args.sortBy) {
    const parsed = parseSort(args, relations);
    if (!parsed.ok) return parsed;
    sort = parsed.sort;
  }
  return {
    ok: true,
    question:
      conditions.length || relations.length || sort
        ? { conditions, relations, sort }
        : null,
  };
}

/**
 * The places that meet every condition, and for how many of all the places
 * each condition's fact is known.
 * @param {object[]} records
 * @param {object[]} conditions
 * @param {(record: object) => object} tagsOf A record's OpenStreetMap tags.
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
const nameField = (key) => `${key}Name`;

/**
 * The places within `km` of the other kind (`near`), or farther than `km`
 * from all of it (`farFrom`), each with the nearest one's distance and name.
 * The nearest one to a far place may lie outside the searched box; then both
 * are null.
 * @param {object[]} records
 * @param {{key: string, preset: object, km: number}} relation
 * @param {{records: object[], box: number[]}} others The other kind, from a
 *   box at least `km` larger on every side.
 * @param {string} kind The places' own preset id.
 */
export function applyRelation(records, { key, preset, km }, others, kind) {
  const rows = [];
  for (const record of records) {
    const nearest = nearestPlace(record, others.records, {
      sameKind: preset.id === kind,
    });
    const isNear = nearest !== null && nearest.km <= km;
    if (isNear !== (key === 'near')) continue;
    const certain =
      nearest !== null &&
      (isNear || nearestIsCertain(record, nearest.km, others.box));
    rows.push({
      ...record,
      [kmField(key)]: certain ? Math.round(nearest.km * 100) / 100 : null,
      [nameField(key)]: certain ? nearest.place.name : null,
    });
  }
  return rows;
}

/**
 * Order the matches; places without the value go last, whichever way.
 * @returns {{rows: object[], values: Map<string, number|null>}}
 */
export function sortRows(rows, { by, dir }, tagsOf, center) {
  const valueOf = (row) => {
    if (by === 'distance')
      return approxDistanceKm(center.lat, center.lon, row.lat, row.lon);
    if (RELATIONS.includes(by)) return row[kmField(by)];
    return osmFactValue(by, tagsOf(row));
  };
  const values = new Map(rows.map((row) => [row.id, valueOf(row)]));
  const sign = dir === 'asc' ? 1 : -1;
  const sorted = rows.slice().sort((a, b) => {
    const [x, y] = [values.get(a.id), values.get(b.id)];
    if (x === null || y === null) return (x === null) - (y === null);
    return (x - y) * sign;
  });
  return { rows: sorted, values };
}

const kmText = (km) =>
  km < 1 ? `${Math.round(km * 1000)} m` : `${Math.round(km * 10) / 10} km`;

/** The question's conditions and relations in words, for "(…)". */
function describeQuestion({ conditions, relations }) {
  return [
    ...conditions.map(describeOsmCondition),
    ...relations.map(({ key, preset, km }) =>
      key === 'near'
        ? `within ${kmText(km)} of ${preset.label}`
        : `more than ${kmText(km)} from ${preset.label}`,
    ),
  ].join(', ');
}

/**
 * What an order adds to the answer: the first place, and for how many
 * matches the value is known when not for all.
 * @returns {{first: string|null, fact: object|null}}
 */
function describeSort({ by, dir }, rows, values, unnamed) {
  const known = [...values.values()].filter((value) => value !== null).length;
  const isFact = OSM_NUMERIC_FACT_IDS.includes(by);
  const fact =
    known < rows.length
      ? {
          label: isFact ? osmFactLabel(by) : 'distance',
          known,
          of: rows.length,
        }
      : null;
  if (!known) return { first: null, fact };
  const [row] = rows;
  const name = row.name || unnamed;
  const value = values.get(row.id);
  if (isFact) {
    // A century sorts by its middle year; the answer says what is mapped.
    const told =
      (by === 'startYear' && row.startDate) || osmFactText(by, value);
    return { first: `first by ${osmFactLabel(by)}: ${name}, ${told}`, fact };
  }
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
 * @param {{rows: object[], values: Map, facts: object[], unnamed: string}} found
 *   The ordered matches, their order values, and each condition's known count.
 * @returns {{criteria: string, facts: object[], notes: string[]}} The parts
 *   in words, for how many places each fact is known, and what follows the count.
 */
export function describeAnswer(question, { rows, values, facts, unnamed }) {
  const order =
    question.sort && rows.length
      ? describeSort(question.sort, rows, values, unnamed)
      : null;
  const told = [...facts, order?.fact].filter((fact) => fact?.of);
  return {
    criteria: describeQuestion(question),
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
    }
  const value = sort ? values.get(row.id) : null;
  if (value !== null && value !== undefined && !RELATIONS.includes(sort.by))
    detail[sort.by === 'distance' ? 'distanceKm' : sort.by] =
      Math.round(value * 100) / 100;
  // "C18" sorts by its middle year; the row says what is mapped.
  if (sort?.by === 'startYear' && row.startDate)
    detail.startDate = row.startDate;
  return detail;
}
