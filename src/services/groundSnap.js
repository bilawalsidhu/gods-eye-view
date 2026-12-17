/**
 * One-shot cached ground-height snap for MODELED grounded aircraft.
 *
 * Why: a parked/taxiing plane's feed altitude is last-known baro or 0 m — nowhere
 * near the photoreal tile skin in ellipsoid heights (buried ~100+ m at inland
 * airports like AUS, floating ~30 m at sea-level fields like SFO, where the geoid
 * sits below the ellipsoid). A 3D model placed at the meta altitude therefore
 * renders inside the tiles or hovering above them. Billboards dodge this with
 * disableDepthTestDistance; a depth-tested glTF model cannot.
 *
 * Discipline: scene.sampleHeight forces a synchronous offscreen
 * pick render, so it is NEVER called per frame. Each grounded modeled plane gets
 * ONE successful sample, cached per icao; the cache stops answering directly when
 * the plane moves >MOVE_INVALIDATE_M from the sampled spot (taxiing). A sample
 * that misses (OSM fallback with no tileset skin, sample outside loaded
 * geometry) is a retry-later signal with per-icao exponential backoff. Tiles
 * still streaming is not a miss: no sample was taken, so it earns no backoff
 * and the plane asks again on the next tick, sampling as soon as the tiles
 * settle. A per-window budget stops a freshly modeled airport cluster from firing
 * dozens of pick renders in one fleet tick.
 *
 * What a caller gets while a sample is outstanding depends on whether this
 * contact has ever HAD one, and the difference is the difference between two
 * kinds of wrong:
 *  - COLD (nothing ever resolved here) — null. There is no evidence of where the
 *    ground is, and the only honest answer for a depth-tested model is not to
 *    place it at all; the caller keeps the depth-test-free billboard.
 *  - WARM (a snap resolved, then taxi invalidated it and the resample has not
 *    landed) — the last measurement, held within HELD_SNAP_MAX_DRIFT_M. Hiding
 *    the model here would pop a taxiing aircraft from 3D back to 2D for a whole
 *    retry backoff, and the ground it was measured on a few dozen metres back is
 *    real evidence, not a guess. Same shape as the billboard chain's
 *    `_heldDisplayFloorM` (flights.js): hold the last thing that resolved,
 *    bounded by how far the contact can have travelled from it.
 *
 * A hold is a MEMORY, and it is ranked accordingly: held evidence never outranks
 * fresh evidence that contradicts it. Distance travelled is only a proxy for
 * "does this still describe the ground here", and it is a loose one — a contact
 * can taxi 200 m onto a different surface well inside the bound, and because a
 * miss preserves the hold, nothing in the retry path would ever correct that.
 * So where the mesh-floor cells have actually MEASURED the surface under the
 * contact's current position, and that surface is ABOVE the held value by more
 * than HELD_SNAP_CONTRADICTION_M, the measurement wins: the hold is dropped and
 * the contact is COLD again. The fallback is the floored 2D billboard, which is
 * the honest picture — a model buried in the apron is not a better one.
 *
 * Shared by flights.js and militaryFlights.js (one instance each — the caches
 * are per-layer, keyed by that layer's icao space).
 */

import { scaleToGeodeticSurface, toLonLatH } from '../geo/ellipsoid.js';
import { distanceSquared } from '../geo/vector.js';
import { heightsOf } from '../queries/heights.js';
import { findGlobe } from '../render/rendererOf.js';

/** Taxi threshold: a cached snap answers directly for moves up to this far from
 *  the sampled spot (m). Past it the value is demoted to a held last-known and a
 *  resample runs. */
const MOVE_INVALIDATE_M = 50;
/** @constant {number} How far a contact may travel from the spot its snap was
 *  measured before dropping the hold. At ~10 m/s, 250 m covers about 25 s of
 *  a 30 s retry backoff. On a ~0.5% airfield grade that is ~1.3 m of vertical
 *  error. The bound is a quarter of HELD_FLOOR_MAX_DRIFT_KM because the held
 *  value sets placement directly and its error shows in both directions. */
const HELD_SNAP_MAX_DRIFT_M = 250;
/** @constant {number} Fresh mesh evidence more than this far above a hold
 *  drops it (m; see the file header). Above same-surface grade disagreement
 *  (≲3 m), below a visibly wrong placement (belly offsets ~2–5 m); one-sided
 *  because the floor chain under-reads, so a contact taxiing downhill can
 *  float until a resample succeeds. */
const HELD_SNAP_CONTRADICTION_M = 5;
/** @constant {number} Over how much travel a moving contact goes from the height
 *  it stood at to the next one measured (m). One measurement per 50 m up a 2%
 *  runway is a metre's step otherwise. By distance, not time: a contact that
 *  stands still keeps its height. */
const STEP_BLEND_M = 25;
/** @constant {number} A contact measured again within this far of its last
 *  measurement has rolled there (m); one further off was held while tiles
 *  streamed, or the clock jumped, and takes its new height at once. */
const ROLLED_MAX_M = 60;
/** @constant {number} Moved less than this since it last asked, a contact
 *  stands still (m). */
const STOPPED_M = 0.01;
/** First retry delay after a sample finds no ground (ms); doubles per consecutive miss. */
const RETRY_BASE_MS = 2000;
/** Backoff cap (ms) — on the OSM fallback (no tile skin) sampleHeight misses forever. */
const RETRY_MAX_MS = 30000;
/** Max sampleHeight calls per window across the layer (airport-cluster burst guard). */
const SAMPLE_BUDGET_PER_WINDOW = 4;
/** Budget window length (ms). */
const SAMPLE_WINDOW_MS = 250;

/**
 * True when the drawn surface has finished streaming what is in view: the
 * base tiles (the globe port's `tiles` settle kind) and whatever surface
 * heights answer from (`surface`: the globe's terrain while it is shown,
 * otherwise every shown 3D tileset, whoever added it). Sampling
 * before that both blows the frame budget on forced synchronous loads and
 * produces misses that would burn retry backoff for nothing. With the globe
 * hidden and NO tiles drawn the sample could only miss, and this says not
 * ready, which is the same miss and backoff without the probe. False
 * without a globe port to ask.
 * @param {object} viewer
 * @returns {boolean}
 */
function _tilesReady(viewer) {
  try {
    const globe = findGlobe(viewer);
    return globe?.isSettled('tiles') === true && globe.isSettled('surface');
  } catch {
    return false; // mid-teardown
  }
}

/**
 * Create a per-layer ground-snap cache.
 * @returns {{
 *   heightFor: (viewer: object, icao: string, pos: {x: number, y: number, z: number},
 *               exclusions?: {sets: string[]}) => number|null,
 *   forget: (icao: string) => void,
 *   clear: () => void,
 * }}
 */
export function createGroundSnap({ groundFloor }) {
  const { cachedMeshFloor, meshFloorPreferred, reportValidatedMeshFloorCell } =
    groundFloor;
  /** @type {Map<string, {h: number|null, fromM?: number|null,
   *  waitedAt?: {x: number, y: number, z: number}|null, samplePos: {x: number, y: number, z: number}|null,
   *  held: boolean, nextRetryMs: number, misses: number}>} Per-icao snap state:
   *  the sampled height, the height it stood at before while it blends from that
   *  (`fromM`), where it last asked while held (`waitedAt`), and the surface
   *  point it was measured at, whether that
   *  pair is still the fresh answer or has been demoted to a bounded last-known
   *  (`held`), and the retry backoff a miss earned. */
  const entries = new Map();
  let windowStartMs = 0;
  let windowCount = 0;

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
   * @param {{h: number|null, samplePos: {x: number, y: number, z: number}|null, held: boolean}|undefined} entry
   * @param {{x: number, y: number, z: number}} surfacePos - Contact's position on the ellipsoid (ECEF).
   * @returns {number|null}
   */
  function heldSnapM(entry, surfacePos) {
    if (!entry || !entry.held || entry.h == null || !entry.samplePos)
      return null;
    if (
      distanceSquared(surfacePos, entry.samplePos) >
      HELD_SNAP_MAX_DRIFT_M * HELD_SNAP_MAX_DRIFT_M
    ) {
      return dropHold(entry);
    }
    // Held memory never outranks fresh contradicting evidence. Inside the drift
    // bound the contact can still have taxied onto a different surface — an
    // apron edge, a ramp, the far side of a rise — and since a miss PRESERVES
    // the hold, nothing else would ever correct it: the model would stay buried
    // (or floating) for as long as the resample kept missing.
    const fresh = freshMeasuredFloorAt(surfacePos);
    if (fresh != null && fresh - entry.h > HELD_SNAP_CONTRADICTION_M) {
      return dropHold(entry);
    }
    entry.waitedAt = surfacePos;
    return entry.h;
  }

  /** The height a contact stands at: its measurement, reached from the height
   *  it stood at before over STEP_BLEND_M from where it was taken. Only the
   *  place decides: callers asking at other places do not change it. */
  function standingM(entry, surfacePos) {
    if (entry.fromM == null) return entry.h;
    const travelled = Math.sqrt(distanceSquared(surfacePos, entry.samplePos));
    if (travelled >= STEP_BLEND_M) return entry.h;
    return entry.fromM + ((entry.h - entry.fromM) * travelled) / STEP_BLEND_M;
  }

  /** Forget a demoted measurement: it no longer describes anywhere this contact
   *  is, so the contact is COLD again (model hidden, floored billboard). */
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
   * @param {{x: number, y: number, z: number}} surfacePos - Contact's position on the ellipsoid (ECEF).
   * @returns {number|null}
   */
  function freshMeasuredFloorAt(surfacePos) {
    const at = toLonLatH(surfacePos);
    if (!at) return null;
    return cachedMeshFloor(at.lat, at.lon);
  }

  /**
   * Cached tile-skin height (m, ellipsoid) at the aircraft's lat/lon, or null
   * when this contact has NO ground evidence at all (caller keeps the model
   * hidden and calls again on a later tick — cheap map hit until a retry is due).
   * A contact that HAS resolved once keeps that answer through a resample outage;
   * see `heldSnapM`.
   *
   * @param {object} viewer - Live viewer (sampling + tiles-ready check).
   * @param {string} icao - Cache key (per-layer icao space).
   * @param {{x: number, y: number, z: number}} pos - Current display position
   *   (ECEF). Cache movement is measured after projecting this input to the
   *   WGS84 ellipsoid, so a poll-time altitude/datum change cannot invalidate
   *   a stationary snap.
   * @param {{sets?: string[]}} [exclusions] - The caller's own draw set ids
   *   (its markers and models). The sample asks the renderer's query port
   *   (`heightsOf`), which sees through every draw set not drawn as ground
   *   and these: the vertical ray at a plane's OWN lat/lon would otherwise
   *   land on its icon or model.
   * @returns {number|null}
   */
  function heightFor(viewer, icao, pos, exclusions) {
    const surfacePos = scaleToGeodeticSurface(pos);
    if (!surfacePos) return null;
    const cached = entries.get(icao);
    if (cached && cached.h != null && cached.samplePos && !cached.held) {
      if (
        distanceSquared(surfacePos, cached.samplePos) <=
        MOVE_INVALIDATE_M * MOVE_INVALIDATE_M
      ) {
        return standingM(cached, surfacePos);
      }
      // Taxied away from the sampled spot. The measurement is DEMOTED to a
      // bounded last-known rather than deleted, and the resample runs below: a
      // miss now holds the aircraft on the ground it just left instead of
      // hiding a model that was already up.
      cached.held = true;
      cached.nextRetryMs = 0;
      cached.misses = 0;
    }
    const now = Date.now();
    const entry = entries.get(icao);
    // Backoff in force, unless it ends further off than any backoff can:
    // a retry stamped before the clock stepped back would otherwise wait for
    // the clock to catch up.
    if (
      entry &&
      now < entry.nextRetryMs &&
      entry.nextRetryMs - now <= RETRY_MAX_MS
    )
      return heldSnapM(entry, surfacePos);
    // Per-window budget: deny WITHOUT a retry stamp so the overflow simply
    // tries again next tick instead of waiting out a backoff it didn't earn.
    // A clock that stepped back also opens a new window, or none would open
    // until it caught up.
    if (now < windowStartMs || now - windowStartMs > SAMPLE_WINDOW_MS) {
      windowStartMs = now;
      windowCount = 0;
    }
    if (windowCount >= SAMPLE_BUDGET_PER_WINDOW)
      return heldSnapM(entry, surfacePos);
    const misses = entry ? entry.misses : 0;
    const miss = () => {
      // A held measurement survives the miss — only the retry schedule moves.
      const held = !!(
        entry &&
        entry.held &&
        entry.h != null &&
        entry.samplePos
      );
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
    // Tiles still streaming: no sample is taken, so no backoff is earned (as
    // with the budget above). The next tick asks again, and the first one after
    // the tiles settle samples.
    if (!_tilesReady(viewer)) return heldSnapM(entry, surfacePos);
    windowCount += 1;
    const at = toLonLatH(pos);
    const exclude = Array.isArray(exclusions?.sets)
      ? exclusions.sets
      : undefined;
    const sampled = !at ? null : heightsOf(viewer).now(at, { exclude });
    // Same sanity floor as cctv.js's sampleGroundHeight: a hit far below the
    // ellipsoid is pick garbage, not ground.
    if (!Number.isFinite(sampled) || sampled < -150) return miss();
    if (meshFloorPreferred()) {
      reportValidatedMeshFloorCell(at.lat, at.lon, sampled);
    }
    // A fresh sample RELEASES any hold: this is a measurement of where the
    // contact is now, and it outranks a memory of where it was.
    // One that stopped while its measurement was waited for would never travel
    // the blend.
    const stopped =
      entry?.waitedAt != null &&
      distanceSquared(surfacePos, entry.waitedAt) < STOPPED_M * STOPPED_M;
    const stoodM = heldSnapM(entry, surfacePos);
    // Further apart than one surface's slope is another surface: no blend.
    const fromM =
      stoodM != null &&
      !stopped &&
      Math.abs(sampled - stoodM) <= HELD_SNAP_CONTRADICTION_M &&
      distanceSquared(surfacePos, entry.samplePos) <=
        ROLLED_MAX_M * ROLLED_MAX_M
        ? stoodM
        : null;
    entries.set(icao, {
      h: sampled,
      fromM,
      samplePos: surfacePos,
      held: false,
      nextRetryMs: 0,
      misses: 0,
    });
    return fromM ?? sampled;
  }

  /** Drop one aircraft's snap (eviction / ground-flag flip / suppression). */
  function forget(icao) {
    entries.delete(icao);
  }

  /** Drop everything (layer destroy). */
  function clear() {
    entries.clear();
  }

  return { heightFor, forget, clear };
}
