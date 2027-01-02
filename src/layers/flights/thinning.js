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
import {
  flightSubordinationStrength,
  hasActiveStaticLayer,
} from '../../data/staticLayerPresence.js';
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

/** Whether a record is in an emergency: its emergency, or a 7500/7600/7700 squawk. */
function _isEmergencyMeta(meta) {
  if (isEmergency(meta?.emergency)) return true;
  // The squawk is read once.
  const squawk = meta?.squawk;
  return squawk === '7500' || squawk === '7600' || squawk === '7700';
}

/**
 * A contact's thinning rank, as the layer ranks it by default: its record's
 * rank (`computeFlightThinningRank`), taking it as military or not.
 * @param {string} _id
 * @param {object|undefined} meta The contact's record.
 * @param {boolean} isMilitary
 * @returns {number}
 */
function defaultRankOf(_id, meta, isMilitary) {
  _rankFlags.isMilitary = isMilitary;
  _rankFlags.isEmergency = _isEmergencyMeta(meta);
  return computeFlightThinningRank(meta, _rankFlags);
}

/** Reusable solve summary object for zero-allocation ticks. */
const _solveOut = { kept: 0, thinned: 0 };

/**
 * Create the Flights screen-space overlap thinning controller.
 *
 * The icon set (`flightState._icons`) and the icon part (`parts.icons`) may
 * offer these, each used only when present:
 * - `icons.hasUnseen()` and `icons.hasSpotlightHidden()`: whether any contact
 *   is unseen or spotlight-hidden; while none is, no contact is asked.
 * - `icons.look(id)`: the item's size and scale, read in place of `item(id)`.
 * - `parts.icons._horizonIn` (three numbers), `_horizonInto(eye, kept)` and
 *   `_aboveHorizonAt(horizon)`: a horizon kept across passes and judged on
 *   the position written into `_horizonIn`, in place of `_aboveHorizon`.
 *   Used only when `_horizonIn` is set, the other two are functions and
 *   `_horizonInto` returns an object; otherwise the pass makes its horizon
 *   and asks `_aboveHorizon`.
 *
 * @param {object} context
 * @param {(id: string, meta: object|undefined, isMilitary: boolean) => number} [context.rankOf]
 *   A contact's thinning rank, 0 to 100; by default its record's rank
 *   (`computeFlightThinningRank`).
 */
export function createThinning({
  flightState,
  services,
  parts,
  rankOf = defaultRankOf,
  tuning = flightThinTuning,
  cameraPose = () =>
    flightState._viewer ? findCamera(flightState._viewer)?.pose() : null,
  project = null,
  projectMany = null,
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
  let projSlots = new Int32Array(0);
  let projWorldXyz = new Float64Array(0);
  let projScreenXy = new Float32Array(0);
  let projDistM = new Float64Array(0);

  const liveStats = { drawn: 0, total: 0, thinned: 0, heightM: Number.NaN };
  // The horizon kept across passes (`_horizonInto`), when the icon part keeps one.
  let thinHorizon = null;

  function ensureCandidateSlots(needed) {
    if (needed <= candidateSlots.length) return;
    let next = candidateSlots.length > 0 ? candidateSlots.length : 256;
    while (next < needed) next <<= 1;
    candidateSlots = new Int32Array(next);
    projSlots = new Int32Array(next);
    projWorldXyz = new Float64Array(next * 3);
    projScreenXy = new Float32Array(next * 2);
    projDistM = new Float64Array(next);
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
      // Its plan ran out while it was hidden, so it was not planned then: a
      // host's planner may start it where it is now rather than from where
      // that plan left it, which nobody saw (`shownAgain`).
      if (icons.expires(id) <= t)
        parts.icons._planIcon?.(id, { shownAgain: true });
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
    const sub = flightState._cockpitContactMode
      ? 0
      : flightSubordinationStrength(heightM, hasActiveStaticLayer());
    if (tuning.setSubordination?.(sub)) {
      tunedVersion = tuning.version;
      parts.icons._syncRecede?.();
      parts.icons._syncFarScale?.();
      parts.icons._syncFleetAlpha?.();
    }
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
    // The icon part's kept horizon, judged on numbers (`_aboveHorizonAt`),
    // only when it offers all three and `_horizonInto` gives an object; else
    // a horizon made for this pass, judged by `_aboveHorizon`.
    const iconParts = parts.icons;
    const horizonIn = iconParts._horizonIn;
    let keptHorizon = null;
    if (
      horizonIn &&
      typeof iconParts._horizonInto === 'function' &&
      typeof iconParts._aboveHorizonAt === 'function'
    ) {
      const given = iconParts._horizonInto(pose.position, thinHorizon);
      if (given !== null && typeof given === 'object') keptHorizon = given;
    }
    thinHorizon = keptHorizon;
    const horizon = keptHorizon ?? horizonFrom(pose.position);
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
    const deadReckon =
      typeof parts.motion?._deadReckon === 'function'
        ? parts.motion._deadReckon
        : null;
    let renderTime = null;
    let projCount = 0;
    // Asked of each contact only while any is unseen or spotlight-hidden.
    const anyUnseen = icons.hasUnseen?.() ?? true;
    const anyHidden = icons.hasSpotlightHidden?.() ?? true;

    for (let i = 0; i < count; i += 1) {
      const id = ids[i];
      // Leave Replay-unseen contacts unthinned so `due(t)` still fires their
      // first-fix replan and clears `unseen` on schedule.
      if (anyUnseen && icons.unseen(id)) {
        icons.setThinned(id, false);
        continue;
      }
      // Spotlight-hidden contacts (`isolate`/`exclude`) are suppressed by their
      // own visibility flag and must not consume visible thinning slots.
      if (anyHidden && icons.spotlightHidden?.(id)) {
        icons.setThinned(id, false);
        continue;
      }
      // Refresh expired hidden flights from live dead-reckoning without writing
      // to GPU/Cesium so departing contacts reappear cleanly once clear.
      let position;
      if (deadReckon && icons.expires(id) <= t) {
        if (renderTime === null) {
          renderTime =
            typeof parts.motion?._displayTimeAt === 'function'
              ? parts.motion._displayTimeAt(t)
              : t;
        }
        position =
          deadReckon(id, scratch, renderTime) ?? icons.position(id, t, scratch);
      } else {
        position = icons.position(id, t, scratch);
      }
      if (!position) {
        _applyThinnedState(icons, id, false, t);
        continue;
      }
      let above;
      if (keptHorizon) {
        horizonIn[0] = position.x;
        horizonIn[1] = position.y;
        horizonIn[2] = position.z;
        above = iconParts._aboveHorizonAt(keptHorizon);
      } else above = iconParts._aboveHorizon(position, horizon);
      if (!above) continue;
      const p3 = projCount * 3;
      projSlots[projCount] = i;
      projWorldXyz[p3] = position.x;
      projWorldXyz[p3 + 1] = position.y;
      projWorldXyz[p3 + 2] = position.z;
      projDistM[projCount] = distance(pose.position, position);
      projCount += 1;
    }

    if (projCount > 0) {
      const query = flightState._viewer ? findQuery(flightState._viewer) : null;
      if (typeof projectMany === 'function') {
        projectMany(projWorldXyz.subarray(0, projCount * 3), projScreenXy);
      } else if (!project && typeof query?.projectMany === 'function') {
        query.projectMany(
          projWorldXyz.subarray(0, projCount * 3),
          projScreenXy,
        );
      } else {
        const scalarProject =
          typeof project === 'function'
            ? project
            : (pos) => query?.project?.(pos) ?? null;
        for (let k = 0; k < projCount; k += 1) {
          const p3 = k * 3;
          scratch.x = projWorldXyz[p3];
          scratch.y = projWorldXyz[p3 + 1];
          scratch.z = projWorldXyz[p3 + 2];
          const s = scalarProject(scratch);
          projScreenXy[k * 2] = s ? s.x : Number.NaN;
          projScreenXy[k * 2 + 1] = s ? s.y : Number.NaN;
        }
      }
    }

    const hasLook = typeof icons.look === 'function';
    let candidateCount = 0;
    for (let k = 0; k < projCount; k += 1) {
      const sx = projScreenXy[k * 2];
      const sy = projScreenXy[k * 2 + 1];
      if (!(sx >= 0 && sx <= width && sy >= 0 && sy <= height)) continue;

      const slot = projSlots[k];
      const id = ids[slot];
      const meta = data.get(id);
      const item = hasLook ? icons.look(id) : icons.item(id);
      const sizePx =
        Math.max(item?.size?.[0] ?? 20, item?.size?.[1] ?? 20) *
        (item?.scale ?? 1) *
        shrink *
        scaleAt(item?.scaleByDistance, projDistM[k]);

      const pinned = _pinned(id, meta, focusFlightId, spotlightOn);
      const smallType = _yields(id, meta, largerShown);
      const rank = rankOf(id, meta, Boolean(isMilitaryIcao?.(id)));
      let hash = hashCache?.get(id);
      if (hash === undefined) {
        hash = contactThinningHash(id);
        hashCache?.set(id, hash);
      }

      thinner.add(slot, id, sx, sy, sizePx, rank, hash, pinned, smallType);
      candidateSlots[candidateCount++] = slot;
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
    const unseenNow = icons.hasUnseen?.() ?? true;
    for (let i = 0; i < count; i += 1) {
      const id = ids[i];
      if (unseenNow && icons.unseen(id)) continue;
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
    const sub = flightState._cockpitContactMode
      ? 0
      : flightSubordinationStrength(pose.height, hasActiveStaticLayer());
    tuning.setSubordination?.(sub);
    const tuningChanged = tunedVersion !== tuning.version;
    if (tuningChanged) {
      parts.icons._syncRecede?.();
      parts.icons._syncFarScale?.();
      parts.icons._syncFleetAlpha?.();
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
    tuning.setSubordination?.(0);
    thinner.clear();
    liveStats.drawn = 0;
    liveStats.total = 0;
    liveStats.thinned = 0;
    liveStats.heightM = Number.NaN;
  }

  return { tick, refresh, stats, reset };
}
