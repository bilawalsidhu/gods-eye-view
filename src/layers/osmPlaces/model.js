/**
 * OSM Places records: OpenStreetMap features found by a voice search,
 * mapped to plain analyst records. Pure — no Cesium.
 * @module layers/osmPlaces/model
 */
import { approxDistanceM } from '../../data/approxDistance.js';
import { OSM_FACT_IDS, osmFactValue } from '../../data/osmFacts.js';

export const OSM_PLACES_LAYER_ID = 'osm-places';
/** A node and a way/relation of the same name this close are one site mapped twice. */
const SAME_SITE_M = 75;

/** Longest tag value kept; OSM names are open text that reaches the model. */
const MAX_TEXT = 120;

/**
 * A tag value as plain bounded text: control characters (newlines, tabs)
 * become spaces; format characters (bidi overrides, zero-width spaces) are
 * dropped, except the zero-width (non-)joiners Persian and Indic names spell
 * with; runs of whitespace collapse, and long values are cut with an
 * ellipsis.
 */
function text(value) {
  if (typeof value !== 'string') return null;
  const clean = value
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/(?![\u200c\u200d])\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;
  // Cut on code points so an emoji's surrogate pair is never split.
  const chars = Array.from(clean);
  return chars.length <= MAX_TEXT
    ? clean
    : `${chars
        .slice(0, MAX_TEXT - 1)
        .join('')
        .trimEnd()}…`;
}

/**
 * One feature from `/api/osm/features` → an analyst record.
 * @param {{id: string, lat: number, lon: number, tags?: object}} feature
 * @param {{id: string, label: string}} preset
 * @returns {object|null}
 */
export function mapOsmFeature(feature, preset) {
  if (!Number.isFinite(feature?.lat) || !Number.isFinite(feature?.lon))
    return null;
  const tags = feature.tags || {};
  const [osmType] = String(feature.id || '').split('/');
  const facts = Object.fromEntries(
    OSM_FACT_IDS.map((id) => {
      const value = osmFactValue(id, tags);
      return [id, typeof value === 'string' ? text(value) : value];
    }),
  );
  return {
    ...facts,
    id: String(feature.id),
    lat: feature.lat,
    lon: feature.lon,
    name: text(tags['name:en']) || text(tags.name),
    kind: preset.id,
    operator: text(tags.operator) || text(tags.brand),
    brand: text(tags.brand),
    emergency: text(tags.emergency),
    wheelchair: text(tags.wheelchair),
    openingHours: text(tags.opening_hours),
    startDate: text(tags.start_date),
    city: text(tags['addr:city']),
    osmType: ['node', 'way', 'relation'].includes(osmType) ? osmType : null,
  };
}

/**
 * Whether two records are one site mapped twice: a node and a way/relation
 * with the same name within 75 m.
 */
export function isSameOsmSite(a, b) {
  return Boolean(
    a.name &&
    a.osmType &&
    b.osmType &&
    (a.osmType === 'node') !== (b.osmType === 'node') &&
    a.name.toLowerCase() === b.name?.toLowerCase() &&
    approxDistanceM(a, b) <= SAME_SITE_M,
  );
}

/**
 * Remove double counting without merging distinct places:
 *
 * - the same OSM element (identical `type/id`) is counted once;
 * - a node and a way/relation with the same name within 75 m are one site
 *   mapped twice (a point on the building and the building outline), and
 *   merge;
 * - two nodes, or two ways, are always distinct places — two neighbouring
 *   cafés of one chain are two cafés — and never merge, whatever their names.
 *
 * @param {object[]} records
 * @returns {{records: object[], merged: number}}
 */
export function dedupeOsmRecords(records) {
  const kept = [];
  const seen = new Set();
  let merged = 0;
  for (const record of records) {
    if (seen.has(record.id)) {
      merged += 1;
      continue;
    }
    seen.add(record.id);
    if (kept.some((other) => isSameOsmSite(record, other))) merged += 1;
    else kept.push(record);
  }
  return { records: kept, merged };
}
