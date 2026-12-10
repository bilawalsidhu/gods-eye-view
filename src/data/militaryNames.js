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
    markSubordinateSites(records);
    return { records, byId: new Map(records.map((r) => [r.osmKey, r])) };
  }, retryOptions);
}

/** How many times larger an area must be to stand for one inside it. */
export const MILITARY_PARENT_AREA_RATIO = 4;

/**
 * Note, on each named area whose bounds lie inside a much larger named
 * area's, that larger area's key (`within`): Fort Campbell's cantonment,
 * airfields and ranges all lie within Fort Campbell. A wide view draws the
 * parent alone (militaryNamesInView). The largest containing area is taken,
 * so a parent is never itself listed under a third.
 * @param {object[]} records Named areas, largest first.
 */
export function markSubordinateSites(records) {
  // Parents by the 1° cells their bounds touch; a child is looked up by the
  // cell of its label point, which its parent's bounds must hold.
  const cells = new Map();
  for (const record of records) {
    const [west, south, east, north] = record.bbox;
    let parent = null;
    const here = cells.get(
      `${Math.floor(record.longitude)}:${Math.floor(record.latitude)}`,
    );
    if (here)
      for (const candidate of here) {
        if (candidate.areaM2 < record.areaM2 * MILITARY_PARENT_AREA_RATIO)
          break;
        const [pw, ps, pe, pn] = candidate.bbox;
        if (west >= pw && south >= ps && east <= pe && north <= pn) {
          parent = candidate;
          break;
        }
      }
    if (parent) {
      record.within = parent.osmKey;
      continue;
    }
    // Bounds wider than a few cells are not a single site's; skip them.
    if (east - west > 4 || north - south > 4 || east < west) continue;
    for (let x = Math.floor(west); x <= Math.floor(east); x++)
      for (let y = Math.floor(south); y <= Math.floor(north); y++) {
        const key = `${x}:${y}`;
        let list = cells.get(key);
        if (!list) cells.set(key, (list = []));
        list.push(record);
      }
  }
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
 * views: one site, the largest, per display cell. A thinned view also leaves
 * out an area that lies within a much larger one (markSubordinateSites), so a
 * base is one point and its cantonment or airfield never takes its place. With `thinned` false
 * every point in the box is kept, up to `cap`.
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
  // Display cells are squares of the world, not fractions of the view: their
  // size is a power of two degrees (at most 32 across the view and 16 down)
  // and they are counted from 180°W 90°S. A pan therefore keeps every cell,
  // and a zoom that changes the size splits each cell in four or joins four
  // into one, so the largest site of a cell stays drawn through both: sites
  // are only added zooming in and only removed zooming out, never swapped.
  const cellDeg = 2 ** Math.ceil(Math.log2(Math.max(width / 32, height / 16)));
  const column = (longitude) => Math.floor((longitude + 180) / cellDeg);
  const row = (latitude) => Math.floor((latitude + 90) / cellDeg);
  // A cell cut by the view's edge is still won by its largest site, in view
  // or not, so a site at the edge does not change as the view moves.
  const outerWest = thinned ? column(box.west) * cellDeg - 180 : box.west;
  const outerSouth = thinned ? row(box.south) * cellDeg - 90 : box.south;
  const outerNorth = thinned ? (row(box.north) + 1) * cellDeg - 90 : box.north;
  const outerWidth = thinned
    ? Math.min(
        360,
        Math.ceil((box.west - outerWest + width) / cellDeg) * cellDeg,
      )
    : width;
  const cells = new Set(),
    held = new Set(),
    records = [];
  let count = 0;
  for (const record of names?.records || []) {
    const { longitude, latitude } = record;
    if (
      (longitude - outerWest + 360) % 360 > outerWidth ||
      latitude < outerSouth ||
      latitude > outerNorth
    )
      continue;
    const inView =
      (longitude - box.west + 360) % 360 <= width &&
      latitude >= box.south &&
      latitude <= box.north;
    if (inView) count++;
    if (!thinned) {
      if (records.length < cap) records.push(record);
      continue;
    }
    // Largest first, so a parent is met before the areas within it.
    if (record.within && held.has(record.within)) continue;
    held.add(record.osmKey);
    const cell = `${column(longitude)}:${row(latitude)}`;
    if (cells.has(cell)) continue;
    cells.add(cell);
    if (inView && records.length < cap) records.push(record);
  }
  return { records, count };
}
