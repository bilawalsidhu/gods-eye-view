/**
 * A live layer as one side of an `osm_query`: "hospitals near active fires",
 * "fires within 5 km of a power plant". The analyst engine reads the layer,
 * so its states, conditions and time coverage are those of `analyst_query`.
 *
 * A layer that is off, loading, failed or without data at the map's time is
 * refused: only a layer that was read can say that nothing is near. What it
 * did not hand over in full comes back as `limits`.
 *
 * @module voice/liveSide
 */
import { prepareBboxArea } from '../data/areaGeometry.js';
import {
  createAnalystEngine,
  validateAnalystSpec,
} from '../data/analystEngine.js';
import { coverageTime } from '../data/timeCoverage.js';
import { snapshotAgeLabel } from '../data/layerSnapshot.js';
import { VOICE_LAYER_MANIFEST, voiceLayer } from './layerManifest.js';
import { formatFallbackReferentLabel } from './referents.js';

const OP_SIGNS = Object.freeze({
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  eq: '=',
  neq: '≠',
  contains: 'contains',
});

const LIVE_KINDS = VOICE_LAYER_MANIFEST.filter(({ relation }) => relation).map(
  ({ id, relation }) => Object.freeze({ id, label: relation, live: true }),
);

/** What the live kinds are called, for a refusal that lists what is possible. */
export const LIVE_KIND_LABELS = Object.freeze(
  LIVE_KINDS.map(({ label }) => label),
);

/** "All active fires" → "fire": how a kind is said does not matter. */
const spoken = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[-_\s]+/g, ' ')
    .trim()
    .replace(/^((all|any|the|a|an|active|live|current|recent) )+/, '')
    .replace(/s$/, '');

/**
 * More ways to say a kind. "Large fires" or "strong earthquakes" are no names:
 * taken as the plain kind, the condition in them would be lost unsaid.
 */
const ALSO = Object.freeze({
  'local-firms': ['forest fires', 'wild fires', 'bushfires', 'bush fires'],
});

const BY_NAME = new Map(
  LIVE_KINDS.flatMap((kind) =>
    [
      kind.id,
      kind.label,
      ...voiceLayer(kind.id).aliases,
      ...(ALSO[kind.id] || []),
    ].map((name) => [spoken(name), kind]),
  ),
);

/**
 * The live kind a phrase names ("active fires", "earthquake"), or null.
 * @param {string} phrase
 * @returns {{id: string, label: string, live: true}|null} `id` is the layer.
 */
export const matchLiveKind = (phrase) => BY_NAME.get(spoken(phrase)) || null;

/**
 * Give each condition to every live side whose layer has its field. One that
 * the listed kind has too (`ageHours`, `lat`) is about what is listed only.
 * @param {object[]} filters As `analyst_query` takes them.
 * @param {string[]} layerIds
 * @param {string|null} [listed] The layer of `what`, when that is live. It
 *   comes first in `layerIds`.
 * @returns {{byLayer: Map<string, object[]>}|{code: string, error: string}}
 */
export function assignLiveFilters(filters, layerIds, listed = null) {
  const byLayer = new Map(layerIds.map((id) => [id, []]));
  for (const filter of filters) {
    let refused = null;
    let taken = false;
    for (const [id, own] of byLayer) {
      const { refusal } = validateAnalystSpec({ filters: [filter] }, [id]);
      if (!refusal) {
        own.push(filter);
        taken = true;
        if (id === listed) break;
      } else if (!refused || refusal.code !== 'UNKNOWN_FIELD')
        refused = refusal;
    }
    if (!taken || (refused && refused.code !== 'UNKNOWN_FIELD'))
      return { code: refused.code, error: refused.error };
  }
  return { byLayer };
}

/** Conditions in words: "frp > 50 MW, confidence ≥ 0.8". */
export function describeLiveFilters(filters, layerId) {
  const [{ spec }, { fields }] = [
    validateAnalystSpec({ filters }, [layerId]),
    voiceLayer(layerId).query,
  ];
  return spec.filters
    .map(({ field, op, value, type }) => {
      const unit = fields[field]?.unit;
      const text =
        type === 'time' ? coverageTime(value) : [value].flat().join(' or ');
      return `${field} ${OP_SIGNS[op]} ${text}${unit && /^\p{L}+$/u.test(unit) ? ` ${unit}` : ''}`;
    })
    .join(', ');
}

/** The number fields a live kind can be ordered by. */
export const liveNumericFields = (layerId) =>
  Object.entries(voiceLayer(layerId).query.fields)
    .filter(([, { type }]) => type === 'number')
    .map(([name]) => name);

/**
 * Read one live layer's records inside a box.
 * @param {object} deps
 * @param {object} deps.providers The analyst engine's providers, plus
 *   `getHiddenCount?(layerKey)`: records its own filter on the map leaves out.
 * @param {{isLive: () => boolean, wallNow: () => number}} deps.clock
 * @param {string} layerId
 * @param {{box: number[], filters?: object[]}} request
 * @param {{signal?: AbortSignal, isCurrent?: () => boolean}} [options]
 * @returns {Promise<{ok: true, rows: object[], limits: string[], source: string|null,
 *   asOf: number|null, agesFrom: number|null, window: string|null, current: boolean,
 *   feedState: string|null}|{ok: false, code: string, error: string}>}
 *   Rows keep their analyst fields and gain a `name`. `agesFrom` is the
 *   moment their ages count from when that is not the map's time, `current`
 *   is set when they are of now while the map shows another time.
 */
export async function readLiveSide(
  { providers, clock },
  layerId,
  { box, filters = [] },
  options = {},
) {
  const { label } = LIVE_KINDS.find(({ id }) => id === layerId);
  const recordsAt = providers.getRecordsAt?.(layerId) ?? null;
  const current = !clock.isLive() && recordsAt === null;
  // Records of now are as old as they are now, whatever the map shows.
  const agesFrom = recordsAt ?? (current ? clock.wallNow() : null);
  let rows = [];
  const engine = createAnalystEngine({
    ...providers,
    getRecordsAt: () => agesFrom,
    resolveAreaScope: async () => ({
      ok: true,
      area: { name: 'the area searched', prepared: prepareBboxArea(box) },
    }),
  });
  const result = await engine.query(
    {
      layers: [layerId],
      filters,
      scope: { kind: 'area', areaId: 'searched' },
      limit: 1,
    },
    {
      ...options,
      beforeCommit: async (_result, { matched }) => {
        rows = matched.flatMap((group) => group.rows);
      },
    },
  );
  if (!result.ok)
    return {
      ok: false,
      code: result.code,
      error:
        result.code === 'LAYER_OFF'
          ? `The ${layerId} layer is off, so I cannot tell about ${label}. Turn it on with set_layer_visibility, then ask again.`
          : `${result.error} So I cannot tell about ${label}.`,
      ...(result.cancelled ? { cancelled: true } : {}),
      ...(result.layerStatus ? { layerStatus: result.layerStatus } : {}),
    };
  const [layer] = result.coverage.layersQueried;
  // A layer never read has 0 here.
  const asOf = recordsAt ?? (layer.lastUpdate || null);
  // Switched on but never read: its zero is not one.
  if (layer.status === 'empty' && asOf === null)
    return {
      ok: false,
      code: 'NOT_READY',
      error: `${layerId} has not loaded yet, so I cannot tell about ${label}. Ask again in a moment.`,
    };
  const { returned, truncated } = result.coverage.records;
  const hidden = providers.getHiddenCount?.(layerId) || 0;
  const feedState =
    layer.feedState && !['nominal', 'loading'].includes(layer.feedState)
      ? layer.feedState
      : null;
  return {
    ok: true,
    rows: rows.map((row) => ({
      ...row,
      name:
        row.name ||
        formatFallbackReferentLabel(row, layerId) ||
        label.replace(/s$/, ''),
    })),
    limits: [
      ...(truncated
        ? [
            `counted the first ${returned.toLocaleString('en-US')} loaded records`,
          ]
        : []),
      ...(hidden
        ? [
            `the layer's own filter hides ${hidden.toLocaleString('en-US')} ${label}`,
          ]
        : []),
      ...(feedState === 'partial'
        ? [`only part of the ${label} feed loaded`]
        : []),
      // Records from before the feed stopped: a newer one may be right there.
      ...(['stale', 'degraded'].includes(feedState)
        ? [
            `the ${label} feed was last updated ${snapshotAgeLabel(layer.lastUpdate, clock.wallNow()) ?? 'an unknown time ago'}, so newer ones are missing`,
          ]
        : []),
      ...(result.unknownValues || []).map(
        ({ field, records }) =>
          `${field} is unknown for ${records.toLocaleString('en-US')} ${records === 1 ? 'record that matches' : 'records that match'} the rest of the query, so ${records === 1 ? 'it is' : 'they are'} not counted`,
      ),
    ],
    source: layer.source || null,
    asOf,
    agesFrom,
    window: layer.window || null,
    current,
    feedState,
  };
}

/**
 * When a live side's data is from, for the answer and its card.
 * @param {string} label What the records are called.
 * @param {object} side From {@link readLiveSide}.
 * @returns {string[]}
 */
export function describeLiveTime(label, side) {
  return [
    `${label}: ${side.window || 'loaded data'} as of ${side.asOf === null ? 'an unknown time' : coverageTime(side.asOf)}`,
    ...(side.current
      ? [`${label} are as they are now, not at the map's time`]
      : []),
  ];
}
