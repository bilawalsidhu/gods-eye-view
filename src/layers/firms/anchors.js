// DEM ground anchors for rendered FIRMS detections. A dot at ellipsoid height 0
// reads as buried in high terrain at close, oblique zoom.
//
// The fix rides the height-datum ship's machinery end to end: anchors read
// the SAME shared ground floor every other ground-adjacent consumer uses
// (groundFloor.cachedGroundFloor — rendered-mesh cell ?? real Re:Earth DEM
// cell), and cold cells warm through the same batched, chunked, cached
// resolver. No 3D-Tiles sampling happens here (zero steady-state raycasts);
// fires are static, and floor cells latch warm for the session, so each
// rendered detection costs at most one DEM lookup EVER — and detections
// sharing a ~111 m coarse cell share that lookup.

/** @constant {number} Metres above the resolved floor for a fire anchor.
 *  The DEM is bare earth while the fire glow represents a 375 m VIIRS pixel;
 *  a few metres of lift biases "slightly above the visible surface" (owner
 *  principle) without a visible hover on the screen-sized sprite. */
export const FIRE_ANCHOR_LIFT_M = 5;

/**
 * Synchronous anchor height for one detection: shared ground floor + lift
 * when the floor is warm, else 0 (the pre-fix ellipsoid anchor — dots render
 * exactly as before until their floor lands). Warm-cache read only; never
 * triggers network or sampling.
 * @param {number} lat
 * @param {number} lon
 * @returns {number} Ellipsoidal anchor height in metres.
 */
export function createFireAnchors({
  cachedGroundFloor,
  resolveGroundFloorCells,
  floorPoint = null,
  readFloorPoint = null,
  floorRevision = null,
  pinFloorPoint = null,
  unpinFloorPoint = null,
}) {
  function fireAnchorHeight(lat, lon) {
    const floor = cachedGroundFloor(lat, lon);
    return floor != null ? floor + FIRE_ANCHOR_LIFT_M : 0;
  }

  /**
   * A fire's point for {@link fireAnchorHeightAt}, made once and kept with the
   * fire; null for a coordinate that is not finite, or a floor that keeps no
   * points (then `fireAnchorHeight` it is).
   * @param {number} lat
   * @param {number} lon
   * @returns {object|null}
   */
  function fireAnchorPoint(lat, lon) {
    return floorPoint && readFloorPoint ? floorPoint(lat, lon) : null;
  }

  /**
   * `fireAnchorHeight(lat, lon)` of the point's coordinate, read the same
   * way, written to `out[0]`: read for every fire on every frame, it hands
   * back no number to be boxed.
   * @param {object} point From {@link fireAnchorPoint}.
   * @param {Float64Array} out
   */
  function fireAnchorHeightAt(point, out) {
    if (readFloorPoint(point, out)) out[0] += FIRE_ANCHOR_LIFT_M;
    else out[0] = 0;
  }

  /**
   * A count that changes whenever an anchor height read here could answer
   * differently, or null when the floor keeps none (then every read may).
   * @returns {number|null}
   */
  function fireAnchorRevision() {
    const revision = floorRevision?.();
    return Number.isFinite(revision) ? revision : null;
  }

  /**
   * Keep the floor cell a fire's point (`fireAnchorPoint`) reads however
   * cold, so a caller that reads it only when `fireAnchorRevision` changes
   * does not see it let go meanwhile; false when the floor pins nothing.
   * @param {object} point
   * @returns {boolean}
   */
  function pinFireAnchor(point) {
    return point && pinFloorPoint ? pinFloorPoint(point) : false;
  }

  /** Let go of a pin of `pinFireAnchor`. */
  function unpinFireAnchor(point) {
    if (point && unpinFloorPoint) unpinFloorPoint(point);
  }

  /** @type {?Promise<boolean>} Tail of the batch chain — batches run strictly
   *  sequentially so overlapping renders can't stack concurrent requests on
   *  the single dev-server proxy (same courtesy as terrainHeights' sequential
   *  chunking). Each queued batch re-filters against the warm cache when it
   *  actually runs, so cells resolved by an earlier batch are never refetched. */
  let _chain = null;

  /**
   * Batched warm of the ground-floor cells behind a rendered detection set.
   * Fire-and-forget safe (never rejects). Resolves `true` only when at least
   * one requested point actually gained a warm floor — a failed resolve (proxy
   * down caches only geoid fallbacks, which do NOT count as a floor) resolves
   * `false`, so a render → warm → re-render chain terminates instead of
   * looping; the next natural rebuild retries and the cache self-heals.
   * @param {Array<{lat: number, lon: number}>} points - Rendered detections.
   * @returns {Promise<boolean>} Whether any requested point warmed.
   */
  function warmFireAnchorFloors(points) {
    const cold = collectCold(points);
    if (!cold.length) return Promise.resolve(false);
    const prev = _chain;
    const run = prev ? prev.then(() => resolveBatch(cold)) : resolveBatch(cold);
    _chain = run.then(
      () => true,
      () => false,
    );
    return run;
  }

  /** @returns {Array<{lat: number, lon: number}>} Points with no warm floor. */
  function collectCold(points) {
    if (!Array.isArray(points)) return [];
    const cold = [];
    for (const p of points) {
      if (!Number.isFinite(p?.lat) || !Number.isFinite(p?.lon)) continue;
      if (cachedGroundFloor(p.lat, p.lon) != null) continue;
      cold.push({ lat: p.lat, lon: p.lon });
    }
    return cold;
  }

  /** Resolves one batch (re-filtered at run time) and reports whether it warmed anything. */
  async function resolveBatch(points) {
    const cold = points.filter((p) => cachedGroundFloor(p.lat, p.lon) == null);
    if (!cold.length) return false;
    await resolveGroundFloorCells(cold);
    return cold.some((p) => cachedGroundFloor(p.lat, p.lon) != null);
  }

  /** Test hook: drops the batch chain (module caches live in groundFloor/terrainHeights). */
  function _resetFireAnchorsForTest() {
    _chain = null;
  }

  return {
    fireAnchorHeight,
    fireAnchorPoint,
    fireAnchorHeightAt,
    fireAnchorRevision,
    pinFireAnchor,
    unpinFireAnchor,
    warmFireAnchorFloors,
    _resetFireAnchorsForTest,
  };
}
