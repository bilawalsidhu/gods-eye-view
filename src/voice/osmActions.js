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
 * Bulk search needs an operator-configured Overpass (`OVERPASS_UPSTREAMS`):
 * without one the tool is left out of the voice session, and the server
 * route refuses with OVERPASS_NOT_CONFIGURED. Public Nominatim is never used
 * for it.
 *
 * @module voice/osmActions
 */

import { matchOsmPreset, OSM_PRESETS } from '../data/osmPresets.js';
import { pointInPreparedArea } from '../data/areaGeometry.js';
import { growBox } from '../data/osmRelation.js';
import {
  applyConditions,
  applyRelation,
  describeAnswer,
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
 * @param {(rows: object[]|null, presentation?: object, options?: {truncated: boolean}) => void} [deps.rememberResults]
 *   Hands the listed places, the scope they were found in and whether the
 *   list was capped to analyst follow-ups; null forgets the previous set.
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
  const preset = matchOsmPreset(args.what);
  if (!preset)
    return fail(
      'UNKNOWN_KIND',
      `I can search OpenStreetMap for kinds like ${EXAMPLES}. Say which.`,
    );
  const parsed = parseOsmQuestion(args);
  if (!parsed.ok) return fail(parsed.code, parsed.error);
  const { question } = parsed;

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
  if (deg2 > OSM_QUERY_LIMITS.maxCountDeg2)
    return fail(
      'AREA_TOO_LARGE',
      `${areaName} is too large to search — name a smaller area or zoom in.`,
    );
  const listable = deg2 <= OSM_QUERY_LIMITS.maxFetchDeg2;
  if (question && !listable)
    return fail(
      'AREA_TOO_LARGE',
      `${areaName} is too large to check each of its ${preset.label} — name a smaller area or zoom in.`,
    );
  const relations = (question?.relations || []).map((relation) => ({
    ...relation,
    box: relationBox(bbox, relation),
  }));
  const unsearchable = relations.find(({ box }) => !box);
  if (unsearchable)
    return fail(
      'AREA_TOO_LARGE',
      `${areaName} with ${unsearchable.km} km around it is too large to search for ${unsearchable.preset.label} — name a smaller area or distance.`,
    );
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

  const initiallyEnabled = Boolean(
    dataManager?.isEnabled?.(OSM_PLACES_LAYER_ID),
  );
  const controller = new AbortController();
  const cancelProvider = () => controller.abort();
  signal?.addEventListener?.('abort', cancelProvider, { once: true });
  if (signal?.aborted) cancelProvider();
  const offWatch = watchExplicitLayerOff(dataManager, OSM_PLACES_LAYER_ID, {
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
    offWatch.requested() ||
    (initiallyEnabled && !dataManager?.isEnabled?.(OSM_PLACES_LAYER_ID));
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timeout: true }), budgetMs);
  });
  /** One search, as `{answer}`, or `{failure}` with what to return. */
  const ask = async (kind, box, max) => {
    progress('osm', kind.label);
    const answer = await Promise.race([
      search(
        {
          preset: kind.id,
          bbox: box,
          mode: listable ? 'features' : 'count',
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
  try {
    // The outline and the parts are checked over every place, so the limit
    // then caps the list, not the count.
    const { answer, failure } = await ask(
      preset,
      bbox,
      OSM_QUERY_LIMITS.maxLimit,
    );
    if (failure) return failure;

    if (!listable) {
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
    const { records: found, merged, twins } = dedupeOsmRecords(mapped);
    let records = found;
    let complete = !answer.truncated;
    /** The kinds whose search was cut, for the answer to name. */
    const cut = answer.truncated ? [preset.label] : [];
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
        const other = await ask(
          relation.preset,
          relation.box,
          OSM_QUERY_LIMITS.maxLimit,
        );
        if (other.failure) return other.failure;
        if (other.answer.truncated) {
          // A place past the cut could be right next door.
          if (relation.key === 'farFrom')
            return fail(
              'RELATION_INCOMPLETE',
              `There are more than ${maxLimitText} ${relation.preset.label} around ${areaName}, so I cannot be sure what is far from them — name a smaller area.`,
            );
          complete = false;
          cut.push(relation.preset.label);
        }
        const others = (other.answer.features || [])
          .map((feature) => mapOsmFeature(feature, relation.preset))
          .filter(Boolean);
        if (!others.length) {
          unmapped.push(
            question.relations.find(({ key }) => key === relation.key),
          );
          // Near a kind nobody mapped there is none, however many were read.
          if (relation.key === 'near' && !other.answer.truncated)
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
          tagsOf,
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
    const cutText = `only the first ${maxLimitText} ${cut.join(' and ')} were checked`;
    if (!question || args.limit) {
      // The count stays whole. "The tallest five" never fills up with places
      // whose height nobody mapped.
      if (question?.sort)
        records = records.filter((row) => values.get(row.id) !== null);
      records = records.slice(0, limit);
    }

    let shown = false;
    if (!args.countOnly) {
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
    const cappedCaveat =
      records.length === count
        ? `checked the first ${maxLimitText}; there are more`
        : `listed the first ${records.length}; there are more`;
    // Nothing listed is no "first N".
    const caveats = [
      ...unmapped.map(
        ({ preset: kind }) => `no ${kind.label} mapped around here`,
      ),
      ...(allListed || (question && complete && !records.length)
        ? []
        : [cappedCaveat]),
    ];
    const display = {
      ...(area?.level ? { areaLevel: area.level } : {}),
      ...(caveats.length ? { caveat: caveats.join('; ') } : {}),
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
      { truncated: !allListed },
    );
    const referents = (
      question?.sort
        ? records
        : [...records.filter((r) => r.name), ...records.filter((r) => !r.name)]
    )
      .slice(0, MAX_REFERENTS)
      .map((r, index) => ({
        n: index + 1,
        id: r.id,
        label: r.name || unnamed,
        layerId: OSM_PLACES_LAYER_ID,
        lat: Math.round(r.lat * 1e4) / 1e4,
        lon: Math.round(r.lon * 1e4) / 1e4,
        ...(question ? referentDetail(r, question, values) : {}),
      }));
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
            checked: found.length,
            ...(told.criteria ? { criteria: told.criteria } : {}),
            ...(told.facts.length ? { facts: told.facts } : {}),
          }
        : {}),
      ...(records.length < count ? { listed: records.length } : {}),
      referents,
      say: [
        `${lead}${unknown ? 'Unknown number of' : `${complete ? '' : 'At least '}${count.toLocaleString('en-US')}`} ${count === 1 ? singularLabel(preset.label) : preset.label} ${area ? `in ${areaName}` : 'in view'}${told?.criteria ? ` (${told.criteria})` : ''}, per OpenStreetMap`,
        ...unmapped
          .filter(({ key }) => key === 'near')
          .map(({ preset: kind }) => `no ${kind.label} mapped around here`),
        ...(told?.notes || []),
        ...(complete
          ? []
          : [unknown ? `${cutText}, and they give no match` : cutText]),
      ].join('; '),
      display: {
        source: 'OpenStreetMap',
        ...(merged ? { merged: `${merged} duplicate mappings merged` } : {}),
        caveat: (caveats.length > unmapped.length
          ? caveats
          : [...caveats, 'OpenStreetMap coverage varies by place']
        ).join('; '),
      },
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', cancelProvider);
    offWatch.stop();
  }
}
