/**
 * `osm_query`: find OpenStreetMap features of one curated kind inside an area
 * handle or the view ("all hospitals in Kathmandu"), show them in the OSM
 * Places layer, and leave them queryable by analyst_query.
 *
 * The server searches the area's bounding box (bounded size, one preset);
 * this keeps only features inside the area's own geometry, so a count inside
 * a province is exact. An area too large to list is counted over its bounding
 * box instead, and the answer says so.
 *
 * Optional parts narrow and order the list: `conditions` on what
 * OpenStreetMap says about a place, `near` and `farFrom` another kind, and
 * `sortBy` (`osmQuestion.js`). They need every place listed, so an area too
 * large to list is refused. The other kind of a relation is a second search
 * over the box grown by the distance; searches run one after another, as the
 * server allows one per client, inside one time budget.
 *
 * Either side may be a live layer (`liveSide.js`): "hospitals near active
 * fires", "fires within 5 km of a power plant". It is read first, from what
 * the layer holds, and OpenStreetMap is then searched only where the answer
 * can be, in a few boxes, so such a question reaches a larger area.
 *
 * Bulk search needs an operator-configured Overpass (`OVERPASS_UPSTREAMS`):
 * without one the tool is left out of the voice session, and the server
 * route refuses with OVERPASS_NOT_CONFIGURED. Public Nominatim is never used
 * for it.
 *
 * @module voice/osmActions
 */

import { OSM_PRESETS } from '../data/osmPresets.js';
import { osmFactOrder } from '../data/osmFacts.js';
import { pointInPreparedArea } from '../data/areaGeometry.js';
import { coverBoxes, growBox } from '../data/osmRelation.js';
import { describeLiveTime, LIVE_KIND_LABELS } from './liveSide.js';
import { voiceLayer } from './layerManifest.js';
import {
  applyConditions,
  applyRelation,
  describeAnswer,
  matchKind,
  parseOsmQuestion,
  referentDetail,
  sortRows,
} from './osmQuestion.js';
import {
  dedupeOsmRecords,
  mapOsmFeature,
  OSM_PLACES_LAYER_ID,
} from '../layers/osmPlaces/model.js';
import {
  displacedLayerResult,
  watchExplicitLayerOff,
} from './layerActionOwnership.js';

export const OSM_QUERY_LIMITS = Object.freeze({
  /** Mirrors the server: largest box listed, and largest box counted (deg²). */
  maxFetchDeg2: 4,
  maxCountDeg2: 36,
  /**
   * Boxes searched in one question with a live layer, all mapped kinds
   * together. The server answers twelve searches a minute, so a retry has to
   * fit as well.
   */
  maxBoxes: 6,
  defaultLimit: 500,
  maxLimit: 1000,
  /**
   * The answer waits this long before cancelling its provider request. It
   * must outlast the server's whole search (`OSM_FEATURE_LIMITS.upstreamBudgetMs`,
   * 22 s), or the cancelled search caches nothing for the retry.
   */
  budgetMs: 25_000,
});

/** Area of a [west, south, east, north] box in square degrees (antimeridian-aware). */
export function boxDeg2([west, south, east, north]) {
  const width = west <= east ? east - west : 180 - west + (east + 180);
  return width * (north - south);
}

/** "pharmacies" → "pharmacy", "hospitals" → "hospital". */
function singularLabel(label) {
  if (label.endsWith('ies')) return `${label.slice(0, -3)}y`;
  return label.endsWith('s') ? label.slice(0, -1) : label;
}

const maxLimitText = OSM_QUERY_LIMITS.maxLimit.toLocaleString('en-US');

/** Places a result numbers for "the second one" (the card shows these). */
const MAX_REFERENTS = 5;

const EXAMPLES = Object.values(OSM_PRESETS)
  .slice(0, 12)
  .map((preset) => preset.label)
  .join(', ');

/** The boxes to search for what may lie within `km` of these points. */
const boxesAround = (points, km, options) =>
  coverBoxes(
    points.map(({ lat, lon }) => growBox([lon, lat, lon, lat], km)),
    {
      maxDeg2: OSM_QUERY_LIMITS.maxFetchDeg2,
      ...options,
    },
  );

/** The boxes that hold every part of an area. */
const boxesOver = (parts, options) =>
  coverBoxes(parts, { maxDeg2: OSM_QUERY_LIMITS.maxFetchDeg2, ...options });

/** An outline's parts as boxes, or its whole box when it has none. */
const partBoxes = (area, bbox) =>
  area?.prepared?.parts?.length
    ? area.prepared.parts.map(({ bbox: [w, s, e, n] }) => {
        const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;
        return e - w >= 360 ? [-180, s, 180, n] : [wrap(w), s, wrap(e), n];
      })
    : [bbox];

/** The sources as one phrase: "OpenStreetMap, USGS and NASA FIRMS". */
const joined = (names) =>
  [...new Set(names.filter(Boolean))]
    .join(', ')
    .replace(/, ([^,]*)$/, ' and $1');

/** The box searched for a relation's other kind, or null when too large. */
function relationBox(bbox, { key, km }) {
  // Twice the distance, where it fits, so a far place's nearest one is found.
  return (
    (key === 'farFrom' ? [2 * km, km] : [km])
      .map((grow) => growBox(bbox, grow))
      .find((box) => boxDeg2(box) <= OSM_QUERY_LIMITS.maxFetchDeg2) || null
  );
}

/**
 * Run one `osm_query`.
 * @param {object} deps
 * @param {object} deps.dataManager
 * @param {(areaId: string) => object|null} deps.getArea
 * @param {() => number[]|null} deps.viewBox Current view as [w, s, e, n].
 * @param {() => {lat: number, lon: number}|null} [deps.viewCenter] Ground
 *   point `sortBy: 'distance'` measures from when no `center` is given.
 * @param {(enabled: boolean) => Promise<object>} deps.enableLayer
 * @param {Function} deps.search `/api/osm/features` client.
 * @param {() => void} [deps.onCredit] Registers the OpenStreetMap credit.
 * @param {(layerId: string, request: {box: number[], filters: object[]}, options: object) => Promise<object>} [deps.readLive]
 *   Reads a live layer's records in a box (`readLiveSide`).
 * @param {(rows: object[]|null, presentation?: object, options?: {truncated: boolean, layerId?: string, recordsAt?: number|null}) => void} [deps.rememberResults]
 *   Hands the listed places, the scope they were found in and whether the
 *   list was capped to analyst follow-ups; null forgets the previous set.
 *   `layerId` and `recordsAt`, the time their ages count from, are set for a
 *   live layer's records.
 * @param {(step: string, label?: string) => void} [deps.progress]
 * @param {object} args
 * @param {{isCurrent?: () => boolean, budgetMs?: number, signal?: AbortSignal}} [options]
 */
export async function osmQuery(
  {
    dataManager,
    getArea,
    viewBox,
    viewCenter = () => null,
    enableLayer,
    search,
    readLive = async () => ({
      ok: false,
      code: 'LIVE_UNAVAILABLE',
      error: 'Live layers cannot be read here.',
    }),
    onCredit = () => {},
    rememberResults = () => {},
    progress = () => {},
  },
  args = {},
  {
    isCurrent = () => true,
    budgetMs = OSM_QUERY_LIMITS.budgetMs,
    signal = null,
  } = {},
) {
  const fail = (code, error, extra = {}) => ({
    ok: false,
    action: 'osm_query',
    code,
    error,
    ...extra,
  });
  const cancelled = () =>
    fail('CANCELLED', 'This request was superseded.', { cancelled: true });
  const preset = matchKind(args.what);
  if (!preset)
    return fail(
      'UNKNOWN_KIND',
      `I can search OpenStreetMap for kinds like ${EXAMPLES}, and find ${LIVE_KIND_LABELS.join(' or ')} near them. Say which.`,
    );
  const parsed = parseOsmQuestion(args, preset);
  if (!parsed.ok) return fail(parsed.code, parsed.error);
  const { question } = parsed;
  const usesLive = Boolean(
    preset.live || question?.relations.some((one) => one.preset.live),
  );

  let bbox;
  let area = null;
  let areaName;
  if (args.areaId) {
    area = getArea(args.areaId);
    if (!area)
      return fail(
        'AREA_UNKNOWN',
        `No area "${args.areaId}" on this page — call resolve_area again.`,
      );
    bbox = area.bbox;
    areaName = area.name;
  } else {
    bbox = viewBox();
    if (!bbox) return fail('NO_VIEW', 'Point the camera at the ground first.');
    areaName = 'the view';
  }
  const deg2 = boxDeg2(bbox);
  if (deg2 > OSM_QUERY_LIMITS.maxCountDeg2 && !usesLive)
    return fail(
      'AREA_TOO_LARGE',
      `${areaName} is too large to search — name a smaller area or zoom in.`,
    );
  const listable = deg2 <= OSM_QUERY_LIMITS.maxFetchDeg2;
  if (question && !listable && !usesLive)
    return fail(
      'AREA_TOO_LARGE',
      `${areaName} is too large to check each of its ${preset.label} — name a smaller area or zoom in.`,
    );
  const tooWide = ({ km, preset: kind }) =>
    fail(
      'AREA_TOO_LARGE',
      `${areaName} with ${km} km around it is too large to search for ${kind.label} — name a smaller area or distance.`,
    );
  const relations = (question?.relations || []).map((relation) => ({
    ...relation,
    box: relation.preset.live
      ? // Twice the distance, as for mapped places; nothing is fetched here.
        growBox(bbox, (relation.key === 'farFrom' ? 2 : 1) * relation.km)
      : relationBox(bbox, relation),
  }));
  // Around live records the other kind is searched in boxes of its own.
  const unsearchable = !preset.live && relations.find(({ box }) => !box);
  if (unsearchable) return tooWide(unsearchable);
  const center =
    question?.sort?.by === 'distance'
      ? question.sort.center || viewCenter()
      : null;
  if (question?.sort?.by === 'distance' && !center)
    return fail('NO_VIEW', 'Point the camera at the ground first.');
  const limit = Math.max(
    1,
    Math.min(
      OSM_QUERY_LIMITS.maxLimit,
      Number(args.limit) || OSM_QUERY_LIMITS.defaultLimit,
    ),
  );

  // 1) The live sides, from what their layers hold now.
  /** Live kinds read, `{id, label, side}`, the listed one first. */
  const live = [];
  for (const [kind, box, relation] of [
    ...(preset.live ? [[preset, bbox, null]] : []),
    ...relations
      .filter((one) => one.preset.live)
      .map((one) => [one.preset, one.box, one]),
  ]) {
    const side = await readLive(
      kind.id,
      { box, filters: question.liveFilters.get(kind.id) },
      { isCurrent, ...(signal ? { signal } : {}) },
    );
    if (!isCurrent()) return cancelled();
    if (!side.ok) {
      const { ok: _ok, code, error, ...extra } = side;
      return fail(code, error, extra);
    }
    live.push({ ...kind, side });
    if (relation) relation.side = side;
  }
  /** Near a live kind with nothing around: no place can match. */
  const noneNear = relations.filter(
    (relation) =>
      relation.preset.live &&
      relation.key === 'near' &&
      !relation.side.rows.length,
  );
  const nothingNear = noneNear.length > 0;
  const surelyNone = noneNear.some((relation) => !relation.side.limits.length);
  const vague = relations.find(
    (relation) =>
      relation.preset.live &&
      relation.key === 'farFrom' &&
      relation.side.limits.length,
  );
  // One left out could be right next door.
  if (vague && !surelyNone)
    return fail(
      'RELATION_INCOMPLETE',
      `I cannot be sure what is far from ${vague.preset.label}: ${vague.side.limits.join('; ')}.`,
    );

  // 2) Where to search OpenStreetMap for the listed kind.
  const mappedSides = relations.filter((one) => !one.preset.live).length;
  let boxes = [bbox];
  if (preset.live || nothingNear) boxes = [];
  else if (usesLive && !listable) {
    const near = relations.find(({ key, side }) => side && key === 'near');
    const parts = partBoxes(area, bbox);
    // Each mapped kind it is related to takes one more.
    const maxBoxes = OSM_QUERY_LIMITS.maxBoxes - mappedSides;
    boxes = near
      ? boxesAround(near.side.rows, near.km, {
          within: bbox,
          touching: parts,
          maxBoxes,
        })
      : boxesOver(parts, { within: bbox, maxBoxes });
    if (!boxes)
      return fail(
        'AREA_TOO_LARGE',
        `${near ? `The ground in ${areaName} within ${near.km} km of ${near.preset.label}` : areaName} is too large to search for ${preset.label} — name a smaller area${near ? ' or distance' : ''}.`,
      );
  }

  const initiallyEnabled = Boolean(
    dataManager?.isEnabled?.(OSM_PLACES_LAYER_ID),
  );
  const controller = new AbortController();
  const cancelProvider = () => controller.abort();
  signal?.addEventListener?.('abort', cancelProvider, { once: true });
  if (signal?.aborted) cancelProvider();
  // Live records stay on their own layer: OSM Places shows none of them.
  const offWatch = preset.live
    ? { requested: () => false, stop() {} }
    : watchExplicitLayerOff(dataManager, OSM_PLACES_LAYER_ID, {
        onOff: () => controller.abort(),
      });
  const displaced = () =>
    displacedLayerResult(
      dataManager,
      OSM_PLACES_LAYER_ID,
      'osm_query',
      'OSM Places was turned off while I searched, so I left it off and discarded the result.',
    );
  const wasDisplaced = () =>
    !preset.live &&
    (offWatch.requested() ||
      (initiallyEnabled && !dataManager?.isEnabled?.(OSM_PLACES_LAYER_ID)));
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timeout: true }), budgetMs);
  });
  /** One search, as `{answer}`, or `{failure}` with what to return. */
  const askBox = async (kind, box, max) => {
    progress('osm', kind.label);
    const answer = await Promise.race([
      search(
        {
          preset: kind.id,
          bbox: box,
          mode: listable || usesLive ? 'features' : 'count',
          limit: max,
        },
        { signal: controller.signal },
      ).catch((error) => ({ ok: false, error: error?.message })),
      deadline,
    ]);
    if (wasDisplaced()) return { failure: displaced() };
    if (!isCurrent()) return { failure: cancelled() };
    if (answer.timeout) {
      controller.abort();
      return {
        failure: fail(
          'OSM_TIMEOUT',
          'OpenStreetMap did not answer in time; ask again in a moment.',
        ),
      };
    }
    // The tool is only offered with an operator Overpass; if it is called
    // anyway, say so plainly rather than as a transient failure.
    if (answer.code === 'OVERPASS_NOT_CONFIGURED')
      return {
        failure: fail(
          'OVERPASS_NOT_CONFIGURED',
          'Place search needs a configured Overpass server.',
        ),
      };
    if (!answer.ok)
      return {
        failure: fail(
          answer.status === 429 || answer.status === 503
            ? 'OSM_BUSY'
            : 'OSM_UNAVAILABLE',
          answer.error || 'OpenStreetMap search failed.',
        ),
      };
    return { answer };
  };
  /** One kind over several boxes, a place in two of them once. */
  const ask = async (kind, some, max) => {
    if (some.length === 1) return askBox(kind, some[0], max);
    const features = new Map();
    let truncated = false;
    for (const box of some) {
      const { answer, failure } = await askBox(kind, box, max);
      if (failure) return { failure };
      for (const feature of answer.features || [])
        features.set(String(feature.id), feature);
      truncated ||= Boolean(answer.truncated);
    }
    return { answer: { features: [...features.values()], truncated } };
  };
  /** Whether OpenStreetMap was read, for the answer to name it. */
  let searched = false;
  try {
    // The outline and the parts are checked over every place, so the limit
    // then caps the list, not the count.
    const { answer, failure } = await ask(
      preset,
      boxes,
      OSM_QUERY_LIMITS.maxLimit,
    );
    if (failure) return failure;
    searched = boxes.length > 0;

    if (!listable && !usesLive) {
      if (wasDisplaced()) return displaced();
      // Nothing listed, so "those" names nothing a follow-up could filter.
      rememberResults(null);
      const count = answer.count;
      return {
        ok: true,
        action: 'osm_query',
        kind: preset.label,
        kindSingular: singularLabel(preset.label),
        count,
        complete: false,
        countScope: 'bounding-box',
        area: areaName,
        shown: false,
        say: area
          ? `About ${count?.toLocaleString('en-US') ?? 'an unknown number of'} ${preset.label} in the rectangle around ${areaName} — too large to list; name a smaller area to see them.`
          : `About ${count?.toLocaleString('en-US') ?? 'an unknown number of'} ${preset.label} in view — too many to list; zoom in to see them.`,
        display: {
          source: 'OpenStreetMap',
          caveat: `counted over the bounding box of ${areaName}, not its outline`,
        },
      };
    }

    const inside = (feature) =>
      !area?.prepared ||
      pointInPreparedArea(area.prepared, feature.lat, feature.lon);
    const mapped = (answer.features || [])
      .filter(inside)
      .map((feature) => mapOsmFeature(feature, preset))
      .filter(Boolean);
    const { merged, twins, ...places } = dedupeOsmRecords(mapped);
    const found = preset.live
      ? live[0].side.rows.filter(inside)
      : places.records;
    let records = found;
    /** What a live side left out, in words. */
    const limits = [
      ...new Set(
        live
          .filter((one, i) => (preset.live && i === 0) || one.side.rows.length)
          .flatMap(({ side }) => side.limits),
      ),
      ...(surelyNone
        ? []
        : noneNear.flatMap((relation) => relation.side.limits)),
    ];
    let complete = !answer.truncated && !limits.length;
    if (surelyNone) complete = true;
    /** The kinds whose search was cut, for the answer to name. */
    const cut = answer.truncated ? [preset.label] : [];
    /** How many places a cut search did reach. */
    let reached = boxes.length > 1 ? answer.features.length : 0;
    let facts = [];
    let values = new Map();
    /** Relations whose other kind has no place in the searched box. */
    const unmapped = [];
    if (question) {
      const tags = new Map(
        answer.features.map((feature) => [String(feature.id), feature.tags]),
      );
      const tagsOf = ({ id }) =>
        [id, ...(twins.get(id) || [])].map((one) => tags.get(one) || {});
      const matched = applyConditions(found, question.conditions, tagsOf);
      ({ rows: records, facts } = matched);
      for (const relation of relations) {
        // Nothing left to compare: spare the server the search.
        if (!records.length) break;
        if (relation.preset.live) {
          records = applyRelation(
            records,
            relation,
            { records: relation.side.rows, box: relation.box },
            preset.id,
          );
          continue;
        }
        const around = relation.box
          ? [relation.box]
          : boxesAround(records, relation.km, {
              within: growBox(bbox, relation.km),
              maxBoxes: Math.floor(OSM_QUERY_LIMITS.maxBoxes / mappedSides),
            });
        if (!around) return tooWide(relation);
        const other = await ask(
          relation.preset,
          around,
          OSM_QUERY_LIMITS.maxLimit,
        );
        if (other.failure) return other.failure;
        searched = true;
        if (other.answer.truncated) {
          // A place past the cut could be right next door.
          if (relation.key === 'farFrom')
            return fail(
              'RELATION_INCOMPLETE',
              `There are more than ${maxLimitText} ${relation.preset.label} around ${areaName}, so I cannot be sure what is far from them — name a smaller area.`,
            );
          complete = false;
          cut.push(relation.preset.label);
          if (around.length > 1) reached += other.answer.features.length;
        }
        const others = (other.answer.features || [])
          .map((feature) => mapOsmFeature(feature, relation.preset))
          .filter(Boolean);
        if (!others.length) {
          // Searched only around the records, it may well be mapped elsewhere.
          if (relation.box)
            unmapped.push(
              question.relations.find(({ key }) => key === relation.key),
            );
          // Near a kind nobody mapped there is none, however many were read.
          if (
            relation.box &&
            relation.key === 'near' &&
            !other.answer.truncated
          )
            complete = true;
        }
        records = applyRelation(
          records,
          relation,
          { records: dedupeOsmRecords(others).records, box: relation.box },
          preset.id,
        );
      }
      if (question.sort)
        ({ rows: records, values } = sortRows(
          records,
          question.sort,
          preset.live
            ? (id, row) => (Number.isFinite(row[id]) ? row[id] : null)
            : (id, row) => osmFactOrder(id, tagsOf(row)),
          center,
        ));
    }
    const count = records.length;
    const unnamed = `unnamed ${singularLabel(preset.label)}`;
    const told = question
      ? describeAnswer(question, {
          rows: records,
          values,
          facts,
          unmapped,
          unnamed,
        })
      : null;
    // The search was cut and nothing it reached counts: how many there are is
    // not known, and "at least 0" would read as none.
    const unknown = !complete && !count;
    const cutCount = reached ? reached.toLocaleString('en-US') : maxLimitText;
    const partly = [
      ...(cut.length
        ? [`only the first ${cutCount} ${cut.join(' and ')} were checked`]
        : []),
      ...limits,
    ].join('; ');
    if (!question || args.limit || count > OSM_QUERY_LIMITS.maxLimit) {
      // The count stays whole. "The tallest five" never fills up with places
      // whose height nobody mapped.
      if (question?.sort)
        records = records.filter((row) => values.get(row.id) !== null);
      records = records.slice(
        0,
        !question || args.limit ? limit : OSM_QUERY_LIMITS.maxLimit,
      );
    }

    let shown = false;
    // Read, but not drawn by OSM Places.
    if (preset.live && searched) onCredit();
    if (!args.countOnly && !preset.live) {
      const layer = dataManager?.layers?.get(OSM_PLACES_LAYER_ID)?.module;
      if (layer?.setResults) {
        if (!dataManager.isEnabled?.(OSM_PLACES_LAYER_ID)) {
          const enabled = await enableLayer(true);
          if (wasDisplaced()) return displaced();
          if (!isCurrent()) return cancelled();
          if (enabled?.ok === false)
            return fail('LAYER_OFF', enabled.error || 'OSM Places is off.');
        }
        if (wasDisplaced()) return displaced();
        layer.setResults(records, {
          kind: preset.id,
          label: preset.label,
          area: areaName,
        });
        shown = true;
        onCredit();
      }
    }
    if (wasDisplaced()) return displaced();
    // These places are now "the last answer": follow-ups filter them and
    // "the second one" is the second row below. A follow-up keeps naming the
    // area they were found in, as an analyst count over that area would.
    // A capped list stays capped: follow-ups count a floor, with the caveat.
    const allListed = complete && records.length === count;
    const capped =
      records.length < count
        ? [`listed the first ${records.length}; there are more`]
        : cut.length
          ? [`checked the first ${cutCount}; there are more`]
          : [];
    const times = [
      ...new Set(live.flatMap((one) => describeLiveTime(one.label, one.side))),
    ];
    const absent = noneNear
      .filter(({ side }) => !side.limits.length)
      .map(
        ({ km, preset: kind }) =>
          `no ${kind.label} in ${areaName} or within ${km} km of it`,
      );
    // Nothing listed is no "first N".
    const caveats = [
      ...unmapped.map(
        ({ preset: kind }) => `no ${kind.label} mapped around here`,
      ),
      ...(allListed || (question && complete && !records.length)
        ? []
        : [...capped, ...limits]),
    ];
    const known = [...absent, ...times];
    const display = {
      ...(area?.level ? { areaLevel: area.level } : {}),
      ...(caveats.length || known.length
        ? { caveat: [...caveats, ...known].join('; ') }
        : {}),
    };
    rememberResults(
      unknown ? null : records,
      {
        ...(area
          ? {
              scopeLabel: `inside ${areaName}`,
              coverageScope: `area:${args.areaId}`,
              areaId: args.areaId,
            }
          : { scopeLabel: 'in view', coverageScope: 'view' }),
        ...(Object.keys(display).length ? { display } : {}),
      },
      {
        truncated: !allListed,
        ...(preset.live
          ? { layerId: preset.id, recordsAt: live[0].side.agesFrom }
          : {}),
      },
    );
    const layerId = preset.live ? preset.id : OSM_PLACES_LAYER_ID;
    const timeField = preset.live && voiceLayer(preset.id).query.timeField;
    const referents = (
      question?.sort
        ? records
        : [...records.filter((r) => r.name), ...records.filter((r) => !r.name)]
    )
      .slice(0, MAX_REFERENTS)
      .map((r, index) => ({
        n: index + 1,
        id: r.id,
        ...(preset.live && r.key ? { key: r.key } : {}),
        label: r.name || unnamed,
        layerId,
        lat: Math.round(r.lat * 1e4) / 1e4,
        lon: Math.round(r.lon * 1e4) / 1e4,
        ...(timeField && Number.isFinite(r[timeField])
          ? { time: new Date(r[timeField]).toISOString() }
          : {}),
        ...(question ? referentDetail(r, question, values) : {}),
      }));
    const sources = [
      ...(searched || !usesLive ? ['OpenStreetMap'] : []),
      ...live.map(({ side }) => side.source),
    ];
    // Said first: with none mapped, every place counts as far from them.
    const unmeasured = unmapped.find(({ key }) => key === 'farFrom');
    const lead = unmeasured
      ? `No ${unmeasured.preset.label} mapped around here to measure from: `
      : '';
    return {
      ok: true,
      action: 'osm_query',
      kind: preset.label,
      kindSingular: singularLabel(preset.label),
      count: unknown ? null : count,
      complete,
      area: areaName,
      ...(area?.areaId ? { areaId: area.areaId } : {}),
      shown,
      ...(shown ? { layerId: OSM_PLACES_LAYER_ID } : {}),
      ...(told
        ? {
            ...(nothingNear ? {} : { checked: found.length }),
            ...(told.criteria ? { criteria: told.criteria } : {}),
            ...(told.facts.length ? { facts: told.facts } : {}),
          }
        : {}),
      ...(records.length < count ? { listed: records.length } : {}),
      ...(live.length
        ? {
            live: live.map(({ id, label, side }) => ({
              layerId: id,
              label,
              source: side.source,
              asOf:
                side.asOf === null ? null : new Date(side.asOf).toISOString(),
              ...(side.window ? { window: side.window } : {}),
              ...(side.current ? { notAtMapTime: true } : {}),
            })),
          }
        : {}),
      referents,
      say: [
        `${lead}${unknown ? 'Unknown number of' : `${complete ? '' : 'At least '}${count.toLocaleString('en-US')}`} ${count === 1 ? singularLabel(preset.label) : preset.label} ${area ? `in ${areaName}` : 'in view'}${told?.criteria ? ` (${told.criteria})` : ''}${joined(sources) ? `, per ${joined(sources)}` : ''}`,
        ...unmapped
          .filter(({ key }) => key === 'near')
          .map(({ preset: kind }) => `no ${kind.label} mapped around here`),
        ...(told?.notes || []),
        ...(complete
          ? []
          : [
              unknown
                ? `${partly}, and ${cut.length ? 'they give' : 'the rest gives'} no match`
                : partly,
            ]),
        ...known,
      ].join('; '),
      display: {
        source: 'OpenStreetMap',
        ...(live.length ? { sources: sources.filter(Boolean) } : {}),
        ...(merged ? { merged: `${merged} duplicate mappings merged` } : {}),
        caveat: [
          ...caveats,
          ...(caveats.length > unmapped.length || !(searched || !usesLive)
            ? []
            : ['OpenStreetMap coverage varies by place']),
          ...known,
        ].join('; '),
      },
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', cancelProvider);
    offWatch.stop();
  }
}
