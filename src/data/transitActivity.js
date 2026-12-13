import { greatCircleKm, isGeoPoint } from '../geoDistance.js';
import { TRANSIT_ENABLED_FEEDS } from './transitFeeds.js';
import { VIEW_BAND_HYSTERESIS } from './viewBands.js';

/** The largest summary is a 120 nautical mile circle with 256 occupied cells. */
export const ACTIVITY_MAX_CELLS = 256;
// The planner and the layer must agree on which views can use an
// off-centre summary while crossing Metro in either direction.
export const ACTIVITY_ENTER_HEIGHT_M = 96_000;
export const ACTIVITY_EXIT_HEIGHT_M = 72_000;
const NM_KM = 1.852;
const RADII = [2, 5, 12, 30, 60, 120];

/** Whether two standard query radii are one inward zoom step apart. */
export function narrowsActivityRadius(previous, next) {
  const index = RADII.indexOf(next);
  return index >= 0 && previous != null && previous === RADII[index + 1];
}

/** Is a feed centre actually inside this view, even when it crosses 180°? */
function inside(center, bounds, heightM) {
  if (!bounds || !(center.lat >= bounds.south && center.lat <= bounds.north))
    return false;
  // A tilted view can yield a whole-earth rectangle when its corners
  // miss the globe. Never turn that fallback into remote coverage.
  const span =
    bounds.east - bounds.west + (bounds.east < bounds.west ? 360 : 0);
  const expected = heightM / 100_000;
  if (
    span >= 180 ||
    bounds.north - bounds.south > expected * 4 ||
    span * Math.cos((center.lat * Math.PI) / 180) > expected * 5
  )
    return false;
  return bounds.west > bounds.east
    ? center.lon >= bounds.west || center.lon <= bounds.east
    : center.lon >= bounds.west && center.lon <= bounds.east;
}

/**
 * One bounded circle for the closest covered city in view. At wide scales
 * centre it on the feed, so approaching the same city reuses one answer.
 * A loaded timetable alone never supplies recorded positions.
 * @param {{lat:number, lon:number}|null} point Ground under the centre.
 * @param {number} heightM
 * @param {{feeds?: readonly object[], bounds?:object|null, recorded?:boolean, previousRadiusNm?:number, preferCenter?:boolean}} options
 * @returns {{lat:number, lon:number, radiusNm:number}|null}
 */
export function transitActivityArea(
  point,
  heightM,
  {
    feeds = TRANSIT_ENABLED_FEEDS,
    bounds,
    recorded = false,
    previousRadiusNm,
    preferCenter = false,
  } = {},
) {
  if (!(heightM > 0 && heightM <= 2_700_000) || !isGeoPoint(point)) return null;
  let nearest;
  let distance = Infinity;
  for (const feed of feeds) {
    if (
      !isGeoPoint(feed?.center) ||
      feed.positions === 'schedule' ||
      (recorded && !(feed.activityHistory ?? feed.historyRetention))
    )
      continue;
    const km = greatCircleKm(point, feed.center);
    if (km >= distance) continue;
    if (
      km > feed.loadRadiusKm &&
      (km > heightM * 0.0016 || !inside(feed.center, bounds, heightM))
    )
      continue;
    distance = km;
    nearest = feed;
  }
  if (!nearest) return null;
  const spanKm = heightM * 0.0007;
  let radiusNm = RADII.find((r) => r * NM_KM >= spanKm) ?? 120;
  // Preserve a covered recording across small changes in tilt. Enter
  // the next smaller circle only once the camera has moved clearly
  // inside it. Outward travel still expands coverage immediately.
  if (
    recorded &&
    narrowsActivityRadius(previousRadiusNm, radiusNm) &&
    spanKm >= radiusNm * NM_KM * (1 - VIEW_BAND_HYSTERESIS)
  )
    radiusNm = previousRadiusNm;
  // Keep the viewport centre at street scale, including on national feeds.
  const anchor =
    distance > radiusNm * NM_KM * 0.65 &&
    inside(nearest.center, bounds, heightM)
      ? nearest.center
      : (preferCenter || heightM > 180_000) && distance < 80
        ? nearest.center
        : point;
  return { lat: anchor.lat, lon: anchor.lon, radiusNm };
}

/** Refinement must lie inside the measured area, even when a wide
 * query was anchored on the feed instead of the camera focus. */
export function containsActivityArea(outer, center, radiusNm) {
  return (
    outer.radiusNm >= radiusNm &&
    greatCircleKm(outer, center) <= (outer.radiusNm - radiusNm) * NM_KM
  );
}

/**
 * On an oblique descent the centre ray can travel tens of kilometres
 * toward the hub used by a regional query. Accept that displacement
 * only inside the original circle and only when at least four fifths
 * of the travel closes the distance to the hub. A sideways pan or a
 * local request must still pass the normal, tighter test.
 */
export function convergesOnActivity(area, start, point) {
  if (!area || area.radiusNm < 30) return false;
  const distance = greatCircleKm(start, area);
  return (
    distance <= Math.min(80, area.radiusNm * NM_KM) &&
    distance - greatCircleKm(point, area) >= greatCircleKm(start, point) * 0.8
  );
}

/** A small pan can reuse the same circle and timestamp. A full halving
 * of the recorded radius requests a finer grid even at the same second. */
export function sameActivityArea(previous, next) {
  return (
    previous &&
    next &&
    previous.at === next.at &&
    previous.radiusNm >= next.radiusNm &&
    (previous.at == null
      ? previous.radiusNm <= next.radiusNm * 2
      : previous.radiusNm < next.radiusNm * 2) &&
    greatCircleKm(previous, next) <= previous.radiusNm * NM_KM * 0.2
  );
}

/**
 * Check a compact observation response before it can become pickable. A
 * requested historical instant must match exactly, never a live fallback.
 * @param {object} value
 * @param {number|undefined} at Requested whole epoch seconds, absent for live.
 * @param {number} nowMs
 */
export function validTransitActivity(value, at, nowMs) {
  return (
    Number.isSafeInteger(value?.atMs) &&
    (at === undefined
      ? Math.abs(nowMs - value.atMs) < 90_000
      : value.atMs === at * 1000) &&
    Array.isArray(value.feeds) &&
    value.feeds.length <= 500 &&
    value.feeds.every(
      (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{1,63}$/.test(id),
    ) &&
    Array.isArray(value.cells) &&
    (value.cells.length === 0) === (value.feeds.length === 0) &&
    value.cells.length <= ACTIVITY_MAX_CELLS &&
    value.cells.every(
      (row) =>
        Array.isArray(row) &&
        row.length === 4 &&
        Number.isFinite(row[0]) &&
        Math.abs(row[0]) <= 90 &&
        Number.isFinite(row[1]) &&
        Math.abs(row[1]) <= 180 &&
        typeof row[2] === 'string' &&
        row[2].length <= 32 &&
        Number.isSafeInteger(row[3]) &&
        row[3] > 0 &&
        row[3] <= 1_000_000,
    )
  );
}

/** The ground grid halves in each dimension as the camera distance halves. */
export function activityLevel(heightM) {
  return Math.max(
    0,
    Math.min(18, Math.round(Math.log2(640_000_000 / heightM))),
  );
}

/**
 * Bin a bounded response only on a new answer, filter or level. Preserve
 * every count when a smaller screen needs a coarser grid. The meridian
 * separating +180 and −180 is always a cell edge.
 * @param {Array<[number, number, string, number]>} rows
 * @param {number} level
 * @param {number} limit
 * @param {{lat:number, lon:number}|null} [focus] Ground focus of a close live approach.
 * @returns {Array<{lat:number, lon:number, count:number}>}
 */
export function groupTransitActivity(rows, level, limit, focus = null) {
  const groups = new Map();
  const finest = 2 ** level;
  let n = finest;
  let budget = limit;
  for (; n >= 1; n /= 2) {
    groups.clear();
    for (const [lat, lon, , count] of rows) {
      const key = activityCellKey(lat, lon, n);
      let cell = groups.get(key);
      if (!cell) {
        cell = { lat: 0, lon: 0, count: 0 };
        groups.set(key, cell);
      }
      cell.lat += lat * count;
      cell.lon += lon * count;
      cell.count += count;
    }
    if (groups.size <= budget) break;
    // On a crowded landing, reserve half the capacity for detail near the
    // camera. Wide and recorded views keep the same uniform grid as before.
    if (focus) budget = Math.max(2, Math.floor(limit / 2));
  }
  let result = Array.from(groups.values());
  for (const cell of result) {
    cell.lat /= cell.count;
    cell.lon /= cell.count;
  }
  if (focus && n < finest && groups.size < limit)
    result = refineNearFocus(rows, level, limit, focus, n, groups);
  return result.sort(
    (a, b) => b.count - a.count || a.lon - b.lon || a.lat - b.lat,
  );
}

function activityCellKey(lat, lon, n) {
  const x = Math.min(2 * n - 1, Math.floor(((lon + 180) * n) / 180));
  const y = Math.min(n - 1, Math.floor(((lat + 90) * n) / 180));
  return y * (2 * n) + x;
}

// Replace whole parent cells, nearest first. Each vehicle contributes once.
// Only a strictly smaller parent can refine again. Each split descends
// at least one ground level and the children share the remaining budget.
function refineNearFocus(rows, level, limit, focus, n, groups) {
  const members = new Map();
  for (const row of rows) {
    const parent = groups.get(activityCellKey(row[0], row[1], n));
    if (!members.has(parent)) members.set(parent, []);
    members.get(parent).push(row);
  }
  const parents = Array.from(members, ([cell, children]) => ({
    cell,
    children,
    distance: greatCircleKm(focus, cell),
  }));
  parents.sort(
    (a, b) =>
      a.distance - b.distance ||
      a.cell.lon - b.cell.lon ||
      a.cell.lat - b.cell.lat,
  );
  const result = [];
  let spare = limit - parents.length;
  for (const { cell, children } of parents) {
    if (children.length === 1 || !spare) result.push(cell);
    else {
      const finer = groupTransitActivity(
        children,
        level,
        spare + 1,
        children.length < rows.length ? focus : null,
      );
      spare -= finer.length - 1;
      result.push(...finer);
    }
  }
  return result;
}
