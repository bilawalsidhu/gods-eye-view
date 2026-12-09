import { militaryOsmKey } from '../sources/militaryTileGeometry.js';
export { militaryOsmKey } from '../sources/militaryTileGeometry.js';
import { requestWithDeadline } from '../sources/requestDeadline.js';
import { loadBundledJson } from './bundledJson.js';
import { createRetryableLoader } from './retryableLoad.js';

export const MILITARY_POINT_CAP = 512;
export const MILITARY_LABEL_CAP = 24;

const MILITARY_NAMES_TIMEOUT_MS = 10_000;

/** Share a bounded acquisition; failed assets become retryable after cooldown. */
export function createMilitaryNamesLoader({
  loadPack = (signal) =>
    loadBundledJson(
      new URL('./local_data/osm_military_names/names.json', import.meta.url),
      { signal },
    ),
  timeoutMs = MILITARY_NAMES_TIMEOUT_MS,
  ...retryOptions
} = {}) {
  return createRetryableLoader(async () => {
    const pack = await requestWithDeadline(loadPack, { timeoutMs });
    const records = pack.records.map(
      ([
        osmKey,
        name,
        longitude,
        latitude,
        west,
        south,
        east,
        north,
        kind,
        areaM2,
      ]) => ({
        id: `osm:military:${osmKey}`,
        osmKey,
        name,
        longitude,
        latitude,
        bbox: [west, south, east, north],
        class: pack.classes[kind],
        areaM2,
        kind: 'installation',
        namedArea: true,
        pointOnly: true,
        validation: 'unreviewed',
        sources: [
          { name: 'OpenStreetMap', id: osmKey },
          { name: 'Overture Maps Foundation', id: osmKey },
        ],
      }),
    );
    records.sort(
      (a, b) => b.areaM2 - a.areaM2 || a.osmKey.localeCompare(b.osmKey),
    );
    return { records, byId: new Map(records.map((r) => [r.osmKey, r])) };
  }, retryOptions);
}

/** Load and index the separate data asset only when installation context needs it. */
export const loadMilitaryNames = createMilitaryNamesLoader();

/** Join exact source identity before parcel merging; reject geographically inconsistent ids. */
export function nameMilitaryFragment(fragment, names) {
  const osmKey = militaryOsmKey(fragment.featureKey);
  const named = names?.byId.get(osmKey);
  if (!named || !fragment.footprint?.length) return fragment;
  const [west, south, east, north] = named.bbox;
  const epsilon = (fragment.tileEpsilon || 0) * 2 + 0.0001;
  const xs = fragment.footprint.map((p) => p[0]);
  const ys = fragment.footprint.map((p) => p[1]);
  if (
    Math.max(...xs) < west - epsilon ||
    Math.min(...xs) > east + epsilon ||
    Math.max(...ys) < south - epsilon ||
    Math.min(...ys) > north + epsilon
  )
    return fragment;
  return {
    ...fragment,
    name: named.name,
    class: named.class,
    osmKey,
    namedArea: true,
    areaM2: named.areaM2,
    nameRecord: named,
  };
}

/**
 * Stand an Overpass way or relation at the same marker point the names pack
 * and the vector tiles give it, so the marker does not move when the source
 * behind a view changes. A named area takes its label point; an unnamed one
 * takes the point this session already drew it at (`anchors`, the map
 * mergeMilitaryFragments keeps), or lends its own to later tile views. A node
 * is a point already and is left alone.
 * @param {object} record Normalized Overpass installation.
 * @param {?{byId: Map<string, object>}} names Loaded names pack, if any.
 * @param {Map<string, number[]>} anchors `[longitude, latitude]` by OSM key.
 * @returns {object} The record, at its stable marker point.
 */
export function anchorMilitaryRecord(record, names, anchors) {
  const match = /^osm:(way|relation):(\d+)$/.exec(record?.id || '');
  if (!match) return record;
  const osmKey = match[1][0] + match[2];
  const named = names?.byId.get(osmKey);
  const point = named ? [named.longitude, named.latitude] : anchors.get(osmKey);
  if (!point) {
    // Until the pack loads, a named area is not told apart from an unnamed
    // one; its own point is lent only as a first guess, never over a tile's.
    anchors.set(osmKey, [record.longitude, record.latitude]);
    return record;
  }
  return point[0] === record.longitude && point[1] === record.latitude
    ? record
    : { ...record, longitude: point[0], latitude: point[1] };
}

/**
 * Area-ranked spatial thinning of visible label points, including dateline
 * views. With `thinned` false every point in the box is kept, up to `cap`.
 */
export function militaryNamesInView(
  names,
  box,
  cap = MILITARY_POINT_CAP,
  thinned = true,
) {
  const width =
    box.east >= box.west ? box.east - box.west : 360 + box.east - box.west;
  const height = box.north - box.south;
  const cells = new Set(),
    records = [];
  let count = 0;
  for (const record of names?.records || []) {
    const x = (record.longitude - box.west + 360) % 360;
    if (x > width || record.latitude < box.south || record.latitude > box.north)
      continue;
    count++;
    const cell = `${Math.min(31, Math.floor((x / width) * 32))}:${Math.min(15, Math.floor(((record.latitude - box.south) / height) * 16))}`;
    if ((thinned && cells.has(cell)) || records.length >= cap) continue;
    cells.add(cell);
    records.push(record);
  }
  return { records, count };
}
