

import * as Cesium from 'cesium';
import { cachedMeshFloor, meshFloorPreferred, reportValidatedMeshFloorCell } from './groundFloor.js';

const MOVE_INVALIDATE_M = 50;

const HELD_SNAP_MAX_DRIFT_M = 250;

const HELD_SNAP_CONTRADICTION_M = 5;

const RETRY_BASE_MS = 2000;

const RETRY_MAX_MS = 30000;

const SAMPLE_BUDGET_PER_WINDOW = 4;

const SAMPLE_WINDOW_MS = 250;

/**
 * True when the active photoreal tileset has finished streaming the tiles in
 * view (cctv.js's projectionTilesReady pattern: first Cesium3DTileset found in
 * scene.primitives, duck-typed via its boolean tilesLoaded). Sampling before
 * that both blows the frame budget on forced synchronous loads and produces
 * misses that would burn retry backoff for nothing. With NO tileset present
 * (OSM fallback) this returns true so the sample path is not permanently
 * blocked — the sample just misses and backs off.
 * @param {Cesium.Viewer} viewer
 * @returns {boolean}
 */
function _tilesReady(viewer) {
  const prims = viewer?.scene?.primitives;
  if (!prims) return false;
  for (let i = 0; i < prims.length; i++) {
    let p = null;
    try { p = prims.get(i); } catch { continue; }
    if (p && p.show !== false && typeof p.tilesLoaded === 'boolean') {
      return p.tilesLoaded === true;
    }
  }
  return true;
}

/**
 * Create a per-layer ground-snap cache.
 * @returns {{
 *   heightFor: (viewer: Cesium.Viewer, icao: string, pos: Cesium.Cartesian3,
 *               getExclusions?: () => Array<unknown>) => number|null,
 *   forget: (icao: string) => void,
 *   clear: () => void,
 * }}
 */
export function createGroundSnap() {
  /** @type {Map<string, {h: number|null, samplePos: Cesium.Cartesian3|null,
   *  held: boolean, nextRetryMs: number, misses: number}>} Per-icao snap state:
   *  the sampled height and the surface point it was measured at, whether that
   *  pair is still the fresh answer or has been demoted to a bounded last-known
   *  (`held`), and the retry backoff a miss earned. */
  const entries = new Map();
  let windowStartMs = 0;
  let windowCount = 0;
  const scratchCarto = new Cesium.Cartographic();
  const scratchSurfacePos = new Cesium.Cartesian3();

  const scratchHeldCarto = new Cesium.Cartographic();

  /**
   * The last measurement for a contact whose fresh snap has been demoted — it
   * taxied past MOVE_INVALIDATE_M and the resample has not landed yet.
   *
   * Answers only while the contact is still within HELD_SNAP_MAX_DRIFT_M of the
   * spot the value was measured at; past that the memory is DROPPED rather than
   * stretched, and the contact is back to no evidence (null, model hidden). The
   * bound is purely spatial on purpose: the ground under a contact that has not
   * moved does not change with time, so what invalidates the value is the
   * contact MOVING, which is exactly what this measures.
   *
   * @param {{h: number|null, samplePos: Cesium.Cartesian3|null, held: boolean}|undefined} entry
   * @param {Cesium.Cartesian3} surfacePos - Contact's position on the ellipsoid.
   * @returns {number|null}
   */
  function heldSnapM(entry, surfacePos) {
    if (!entry || !entry.held || entry.h == null || !entry.samplePos) return null;
    if (Cesium.Cartesian3.distanceSquared(surfacePos, entry.samplePos)
      > HELD_SNAP_MAX_DRIFT_M * HELD_SNAP_MAX_DRIFT_M) {
      return dropHold(entry);
    }

    const fresh = freshMeasuredFloorAt(surfacePos);
    if (fresh != null && fresh - entry.h > HELD_SNAP_CONTRADICTION_M) {
      return dropHold(entry);
    }
    return entry.h;
  }

  function dropHold(entry) {
    entry.h = null;
    entry.samplePos = null;
    entry.held = false;
    return null;
  }

  /**
   * Independently measured surface height at the contact's CURRENT position, or
   * null where nothing has measured there yet.
   *
   * MESH cells only, deliberately — not `cachedGroundFloor`. A snap is a
   * `sampleHeight` of the RENDERED skin, and the mesh cells are that same
   * measurement through the same validation gate (written by this module's own
   * successful samples and by `meshFloorSampler.js`). `cachedGroundFloor` falls
   * back to the Re:Earth DEM, which is a DIFFERENT surface: the spread between
   * skin and DEM is precisely what `MESH_FLOOR_BELOW/ABOVE_PRIOR_M` budgets for
   * (15 m / 80 m), so testing a snap against a DEM cell would throw away good
   * holds over a disagreement that says nothing about where the model sits.
   *
   * The contact's OWN cell only. A neighbour is ~111 m away and may be a
   * terminal roof — that is why `neighborFloorM` leans to the lowest and refuses
   * to answer from a single sample — and borrowing one to DISCARD a real
   * measurement would let a roof cell hide a correctly placed model.
   *
   * @param {Cesium.Cartesian3} surfacePos - Contact's position on the ellipsoid.
   * @returns {number|null}
   */
  function freshMeasuredFloorAt(surfacePos) {
    const carto = Cesium.Cartographic.fromCartesian(
      surfacePos, Cesium.Ellipsoid.WGS84, scratchHeldCarto,
    );
    if (!carto) return null;
    return cachedMeshFloor(
      Cesium.Math.toDegrees(carto.latitude),
      Cesium.Math.toDegrees(carto.longitude),
    );
  }

  /**
   * Cached tile-skin height (m, ellipsoid) at the aircraft's lat/lon, or null
   * when this contact has NO ground evidence at all (caller keeps the model
   * hidden and calls again on a later tick — cheap map hit until a retry is due).
   * A contact that HAS resolved once keeps that answer through a resample outage;
   * see `heldSnapM`.
   *
   * @param {Cesium.Viewer} viewer - Live viewer (sampling + tiles-ready check).
   * @param {string} icao - Cache key (per-layer icao space).
   * @param {Cesium.Cartesian3} pos - Current display position. Cache movement
   *   is measured after projecting this input to the WGS84 ellipsoid, so a
   *   poll-time altitude/datum change cannot invalidate a stationary snap.
   * @param {(() => Array<unknown>)|undefined} getExclusions - Lazily builds the
   *   scene.sampleHeight objectsToExclude list (own billboards/models/entities —
   *   the vertical pick ray at a plane's OWN lat/lon lands on its icon/model
   *   otherwise). Only invoked when a sample actually fires.
   * @returns {number|null}
   */
  function heightFor(viewer, icao, pos, getExclusions) {
    const surfacePos = Cesium.Ellipsoid.WGS84.scaleToGeodeticSurface(pos, scratchSurfacePos);
    if (!surfacePos) return null;
    const cached = entries.get(icao);
    if (cached && cached.h != null && cached.samplePos && !cached.held) {
      if (Cesium.Cartesian3.distanceSquared(surfacePos, cached.samplePos) <= MOVE_INVALIDATE_M * MOVE_INVALIDATE_M) {
        return cached.h;
      }

      cached.held = true;
      cached.nextRetryMs = 0;
      cached.misses = 0;
    }
    const now = Date.now();
    const entry = entries.get(icao);
    if (entry && now < entry.nextRetryMs) return heldSnapM(entry, surfacePos);

    if (now - windowStartMs > SAMPLE_WINDOW_MS) { windowStartMs = now; windowCount = 0; }
    if (windowCount >= SAMPLE_BUDGET_PER_WINDOW) return heldSnapM(entry, surfacePos);
    const misses = entry ? entry.misses : 0;
    const miss = () => {

      const held = !!(entry && entry.held && entry.h != null && entry.samplePos);
      const next = {
        h: held ? entry.h : null,
        samplePos: held ? entry.samplePos : null,
        held,
        nextRetryMs: now + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** misses),
        misses: misses + 1,
      };
      entries.set(icao, next);
      return heldSnapM(next, surfacePos);
    };
    if (!_tilesReady(viewer)) return miss();
    windowCount += 1;
    let sampled;
    try {
      const carto = Cesium.Cartographic.fromCartesian(pos, Cesium.Ellipsoid.WGS84, scratchCarto);

      sampled = viewer.scene.sampleHeight(carto, getExclusions ? getExclusions() : undefined);
    } catch {
      sampled = undefined;
    }

    if (!Number.isFinite(sampled) || sampled < -150) return miss();
    if (meshFloorPreferred()) {
      reportValidatedMeshFloorCell(
        Cesium.Math.toDegrees(scratchCarto.latitude),
        Cesium.Math.toDegrees(scratchCarto.longitude),
        sampled,
      );
    }

    entries.set(icao, {
      h: sampled,
      samplePos: Cesium.Cartesian3.clone(surfacePos),
      held: false,
      nextRetryMs: 0,
      misses: 0,
    });
    return sampled;
  }

  function forget(icao) { entries.delete(icao); }

  function clear() { entries.clear(); }

  return { heightFor, forget, clear };
}
