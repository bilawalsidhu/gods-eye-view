/**
 * Screen-space overlap thinning for the Flights layer (`HAL-1237` + PR #2051).
 *
 * Hides crowded Flights icons through the `thinned` mask (`createContactIcons`)
 * only when an icon would overlap on screen one ranked before it
 * (`createAircraftOverlapThinner` in `data/aircraftThinning.js`):
 *   - Pinned contacts (tracked, pending-restore, focused, 3D-modeled,
 *     spotlighted, emergency, focus-evidence) always draw.
 *   - Remaining contacts rank by `computeFlightThinningRank` (military/fastjet/UAV
 *     → quadjet/widebody → airliner → bizjet/turboprop → helicopter → light →
 *     ground), then deterministic `fnv1a(id)` hash tie-break.
 *   - Above `THIN_SMALL_TYPES_FROM_M` (with hysteresis back at `THIN_SMALL_TYPES_BACK_M`),
 *     small types (`ground`, `light`, `helicopters`, `glider`) yield while a
 *     primary category is shown and no airline/type filter is active.
 *   - Below `THIN_ALL_BELOW_M` or in Cockpit mode, every contact draws unthinned.
 *
 * @module layers/flights/thinning
 */
import { createAircraftOverlapThinner } from '../../data/aircraftThinning.js';
import {
  AIRCRAFT_CATEGORIES,
  aircraftCategory,
} from '../../data/aircraftClass.js';
import { isEmergency } from '../../data/aircraftEmergency.js';
import {
  computeFlightThinningRank,
  contactThinningHash,
} from '../../data/contactThinning.js';
import { hasLayerSpotlight, isSpotlightMatch } from '../../data/spotlight.js';
import { horizonFrom } from '../../geo/horizon.js';
import { distance, poseMoved, vec } from '../../geo/vector.js';
import { canvasOf, findCamera, findQuery } from '../../render/rendererOf.js';
import { keptForTracking } from './categories.js';
import {
  THIN_ALL_BELOW_M,
  THIN_HIDDEN_CATEGORIES,
  THIN_HIDDEN_CLASSES,
  THIN_MOVED_FRACTION,
  THIN_MOVING_MS,
  THIN_SHRINK_FROM_M,
  THIN_SHRINK_MIN,
  THIN_SHRINK_POWER,
  THIN_SMALL_TYPES_BACK_M,
  THIN_SMALL_TYPES_FROM_M,
  THIN_STILL_MS,
  THIN_TURNED_COS,
} from './policy.js';
import { flightThinTuning } from './thinTuning.js';

/** Reusable flags object for zero-allocation priority ranking. */
const _rankFlags = { isMilitary: false, isEmergency: false };
/** Reusable solve summary object for zero-allocation ticks. */
const _solveOut = { kept: 0, thinned: 0 };

/**
 * Create the Flights screen-space overlap thinning controller.
 */
export function createThinning({
  flightState,
  services,
  parts,
  tuning = flightThinTuning,
  cameraPose = () =>
    flightState._viewer ? findCamera(flightState._viewer)?.pose() : null,
  project = (position) =>
    findQuery(flightState._viewer)?.project(position) ?? null,
  viewSize = () => {
    const canvas = canvasOf(flightState._viewer);
    return {
      width: canvas?.clientWidth ?? 0,
      height: canvas?.clientHeight ?? 0,
    };
  },
}) {
  const scaleAt = services?.focus?.nearFarScalarValueAtDistance ?? (() => 1);
  const thinner = createAircraftOverlapThinner();
  const scratch = vec();
  let high = false;
  let lastMs = -Infinity;
  let lastPose = null;
  let lastTracked = null;
  let lastCockpit = false;
  let tunedVersion = tuning.version;
  let candidateSlots = new Int32Array(0);

  const liveStats = { drawn: 0, total: 0, thinned: 0, heightM: Number.NaN };

  function ensureCandidateSlots(needed) {
    if (needed <= candidateSlots.length) return;
    let next = candidateSlots.length > 0 ? candidateSlots.length : 256;
    while (next < needed) next <<= 1;
    candidateSlots = new Int32Array(next);
  }

  function _isEmergencyMeta(meta) {
    return (
      isEmergency(meta?.emergency) ||
      meta?.squawk === '7500' ||
      meta?.squawk === '7600' ||
      meta?.squawk === '7700'
    );
  }

  function _pinned(icao24, meta, focusFlightId, spotlightOn) {
    return (
      keptForTracking(flightState, icao24) ||
      flightState._models?.has(icao24) ||
      icao24 === focusFlightId ||
      flightState._focusEvidenceIds?.has(icao24) ||
      _isEmergencyMeta(meta) ||
      (spotlightOn && isSpotlightMatch('flights', icao24, meta))
    );
  }

  /**
   * Helicopters, light aircraft, ground vehicles, and gliders (in Other) yield
   * while Airliners, Regional, or Business is shown and no airline/type filter
   * is active.
   */
  function _yields(icao24, meta, largerShown) {
    if (!largerShown) return false;
    const klass = parts.categories.classOf(icao24, meta);
    return (
      THIN_HIDDEN_CLASSES.has(klass) ||
      THIN_HIDDEN_CATEGORIES.has(aircraftCategory(klass))
    );
  }

  /** Hysteresis latch for small-type suppression. */
  function _high(height) {
    if (!Number.isFinite(height)) return high;
    high = high
      ? height > THIN_SMALL_TYPES_BACK_M
      : height >= THIN_SMALL_TYPES_FROM_M;
    return high;
  }

  /** Icon shrink factor used by the overlap pass at a camera height. */
  function _shrink(height) {
    if (!(height > THIN_SHRINK_FROM_M)) return 1;
    return Math.max(
      THIN_SHRINK_MIN,
      (THIN_SHRINK_FROM_M / height) ** THIN_SHRINK_POWER,
    );
  }

  function _applyThinnedState(icons, id, shouldThin, t) {
    if (icons.setThinned(id, shouldThin) && !shouldThin) {
      if (icons.expires(id) <= t) parts.icons._planIcon?.(id);
      if (icons.focus(id) < 1) flightState._iconFocusActive += 1;
    }
  }

  function _unthinAll(t, heightM) {
    const icons = flightState._icons;
    if (!icons) {
      liveStats.drawn = 0;
      liveStats.total = 0;
      liveStats.thinned = 0;
      liveStats.heightM = heightM;
      return;
    }
    const ids = icons.idList();
    let total = 0;
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      if (!icons.unseen(id)) total += 1;
      _applyThinnedState(icons, id, false, t);
    }
    liveStats.drawn = total;
    liveStats.total = total;
    liveStats.thinned = 0;
    liveStats.heightM = heightM;
  }

  /**
   * Thin the fleet now.
   * @param {number} [nowMs=Date.now()]
   * @param {object|null} [poseOverride=null]
   */
  function refresh(nowMs = Date.now(), poseOverride = null) {
    const icons = flightState._icons;
    const pose = poseOverride ?? cameraPose();
    if (!icons || !pose?.position) return;
    lastMs = nowMs;
    lastPose = pose;
    lastTracked = flightState._trackedIcao;
    lastCockpit = flightState._cockpitContactMode === true;
    flightState._thinningDirty = false;
    tunedVersion = tuning.version;

    const t = parts.icons._displayMs();
    const heightM = pose.height;
    const smallTypesOut = _high(heightM);
    if (!(heightM >= THIN_ALL_BELOW_M) || flightState._cockpitContactMode) {
      _unthinAll(t, heightM);
      return;
    }
    const { width, height } = viewSize();
    if (!(width > 0 && height > 0)) {
      lastMs = -Infinity;
      return;
    }

    const shrink = _shrink(heightM);
    const data = flightState.records.data;
    const horizon = horizonFrom(pose.position);
    const filter = flightState._flightFilter;
    const largerShown =
      smallTypesOut &&
      !(
        (filter?.airlines?.length ?? 0) > 0 || (filter?.types?.length ?? 0) > 0
      ) &&
      AIRCRAFT_CATEGORIES.some(
        (category) =>
          category !== 'other' &&
          !THIN_HIDDEN_CATEGORIES.has(category) &&
          flightState._categories?.[category] !== false,
      );

    const isMilitaryIcao = services?.militaryRegistry?.isMilitaryIcao;
    const focusTarget = services?.focus?.getFocusTarget?.() ?? null;
    const focusFlightId =
      focusTarget?.ownerLayer === 'flights' ? focusTarget.id : null;
    const spotlightOn = hasLayerSpotlight('flights');
    const hashCache = flightState._thinningHashes;
    const ids = icons.idList();
    const count = ids.length;

    thinner.begin(count);
    ensureCandidateSlots(count);
    let candidateCount = 0;

    for (let i = 0; i < count; i += 1) {
      const id = ids[i];
      // Leave Replay-unseen contacts unthinned so `due(t)` still fires their
      // first-fix replan and clears `unseen` on schedule.
      if (icons.unseen(id)) {
        icons.setThinned(id, false);
        continue;
      }
      const position = icons.position(id, t, scratch);
      if (!position) {
        _applyThinnedState(icons, id, false, t);
        continue;
      }
      if (!parts.icons._aboveHorizon(position, horizon)) continue;
      const screen = project(position);
      if (
        !screen ||
        !(
          screen.x >= 0 &&
          screen.x <= width &&
          screen.y >= 0 &&
          screen.y <= height
        )
      )
        continue;

      const meta = data.get(id);
      const item = icons.item(id);
      const sizePx =
        Math.max(item?.size?.[0] ?? 20, item?.size?.[1] ?? 20) *
        (item?.scale ?? 1) *
        shrink *
        scaleAt(item?.scaleByDistance, distance(pose.position, position));

      const pinned = _pinned(id, meta, focusFlightId, spotlightOn);
      const smallType = _yields(id, meta, largerShown);
      _rankFlags.isMilitary = Boolean(isMilitaryIcao?.(id));
      _rankFlags.isEmergency = _isEmergencyMeta(meta);
      const rank = computeFlightThinningRank(meta, _rankFlags);
      let hash = hashCache?.get(id);
      if (hash === undefined) {
        hash = contactThinningHash(id);
        hashCache?.set(id, hash);
      }

      thinner.add(
        i,
        id,
        screen.x,
        screen.y,
        sizePx,
        rank,
        hash,
        pinned,
        smallType,
      );
      candidateSlots[candidateCount++] = i;
    }

    thinner.solve(tuning.overlap, _solveOut);
    const mask = thinner.keepMask;
    for (let k = 0; k < candidateCount; k += 1) {
      const slot = candidateSlots[k];
      const id = ids[slot];
      _applyThinnedState(icons, id, mask[slot] === 0, t);
    }

    let total = 0;
    let thinned = 0;
    for (let i = 0; i < count; i += 1) {
      const id = ids[i];
      if (icons.unseen(id)) continue;
      total += 1;
      if (icons.thinned(id)) thinned += 1;
    }
    liveStats.drawn = total - thinned;
    liveStats.total = total;
    liveStats.thinned = thinned;
    liveStats.heightM = heightM;
  }

  /**
   * Called from the fleet pass: sync live tuning changes immediately and re-run
   * overlap thinning on the moving (250 ms) or still (1,000 ms) cadence.
   * @param {number} [nowMs=Date.now()]
   * @param {object|null} [poseOverride=null]
   */
  function tick(nowMs = Date.now(), poseOverride = null) {
    const pose = poseOverride ?? cameraPose();
    if (!pose?.position) return;
    const tuningChanged = tunedVersion !== tuning.version;
    if (tuningChanged) {
      parts.icons._syncRecede?.();
      parts.icons._syncFarScale?.();
    }
    const wait = poseMoved(lastPose, pose, THIN_MOVED_FRACTION, THIN_TURNED_COS)
      ? THIN_MOVING_MS
      : THIN_STILL_MS;
    const stateChanged =
      flightState._thinningDirty ||
      flightState._trackedIcao !== lastTracked ||
      (flightState._cockpitContactMode === true) !== lastCockpit;
    if (tuningChanged || stateChanged || nowMs - lastMs >= wait) {
      refresh(nowMs, pose);
    }
  }

  /** Return live thinning statistics (zero-alloc internal storage). */
  function stats() {
    return liveStats;
  }

  /** Reset cached pose/hysteresis state on layer disable or destroy. */
  function reset() {
    high = false;
    lastMs = -Infinity;
    lastPose = null;
    lastTracked = null;
    lastCockpit = false;
    thinner.clear();
    liveStats.drawn = 0;
    liveStats.total = 0;
    liveStats.thinned = 0;
    liveStats.heightM = Number.NaN;
  }

  return { tick, refresh, stats, reset };
}
