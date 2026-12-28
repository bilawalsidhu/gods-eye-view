import { EARTH_RADIUS_M } from '../geoDistance.js';
import { unitVector } from '../geo/vector.js';

const ENTER_ELEVATION = Math.tan((10 * Math.PI) / 180);
const LEAVE_ELEVATION = Math.tan((8 * Math.PI) / 180);

// Remembered rows can put items in view even when the index reports 'none'.
export function cardScopeRank(scope, beyondRows = 0, count, unavailable) {
  if (Number.isFinite(count) && count > 0) return scope === 'closest' ? 1 : 0;
  if (scope === 'none' || count === 0 || unavailable)
    return beyondRows > 0 ? 1 : 2;
  return 0;
}

export const isOverheadLayer = (id) =>
  id === 'satellites' || id === 'flights' || id === 'local-adsb';
/** An aircraft layer read with the 10°/8° overhead test. */
export const isOverheadAircraftLayer = (id) =>
  isOverheadLayer(id) && id !== 'satellites';

/**
 * Look from the reference point's local horizon, not the globe camera's tilt.
 * Returns a predicate `(point, heightM, held)`: whether a point (lat/lon or a
 * unit vector) at `heightM` stands above 10° of elevation. `held` marks an
 * item already overhead, which stays until it drops below 8°.
 */
export function aircraftOverheadTest(observer) {
  const from = unitVector(observer.lat, observer.lon);
  const observerR = EARTH_RADIUS_M + (observer.altitudeM ?? 0);
  const scratch = { x: 0, y: 0, z: 0 };
  return (point, heightM, held) => {
    if (!Number.isFinite(heightM)) return false;
    const at = Number.isFinite(point.x)
      ? point
      : unitVector(point.lat, point.lon, scratch);
    const dot = Math.max(
      -1,
      Math.min(1, from.x * at.x + from.y * at.y + from.z * at.z),
    );
    const targetR = EARTH_RADIUS_M + heightM;
    const up = targetR * dot - observerR;
    const horizontal = targetR * Math.sqrt(Math.max(0, 1 - dot * dot));
    return (
      up > 0 && up >= horizontal * (held ? LEAVE_ELEVATION : ENTER_ELEVATION)
    );
  };
}

/** Overhead aircraft past its listed rows: counted, not dropped. */
export const overheadUnlisted = (overhead) =>
  Math.max(0, (overhead?.count ?? 0) - (overhead?.items?.length ?? 0));

/** Counted items past the listed rows in the view and its overhead group. */
export const unlistedInScope = ({ inScope, count, shown, overhead }) =>
  (inScope && Number.isFinite(count) ? Math.max(0, count - shown) : 0) +
  overheadUnlisted(overhead);

/**
 * What a folded layer card counts beside its Overhead group. With nothing
 * in its own scope, the overhead aircraft alone, under the Overhead label
 * (`overheadOnly`). With both, their sum under both labels (`both`): the
 * overhead aircraft need not lie in the card's own scope. `settled` false
 * (a read loading or failed) and `additive` false (a provider total) leave
 * the count as it is.
 */
export function overheadFold({
  count,
  overhead,
  settled = true,
  additive = true,
}) {
  const above = settled ? (overhead?.count ?? 0) : 0;
  const overheadOnly = !count && above > 0;
  const both =
    !overheadOnly &&
    additive &&
    above > 0 &&
    Number.isFinite(count) &&
    count > 0;
  return {
    overheadOnly,
    both,
    count: overheadOnly ? above : both ? count + above : count,
  };
}

/**
 * Nothing in view, rows past it: a layer card's head counts those rows
 * (unless the layer's own summary leads).
 */
export function beyondOnlyHead({
  globe,
  settled,
  count,
  rows,
  beyond,
  fold,
  headline,
}) {
  return (
    !globe &&
    settled &&
    !count &&
    !rows &&
    beyond > 0 &&
    !fold.overheadOnly &&
    !fold.both &&
    !headline
  );
}
