import { courseSlewCapDps } from '../../data/motionModel.js';
import { createAircraftIcons } from '../../data/aircraftIconLayer.js';
import { motionCourse } from '../../render/motion/iconMotion.js';
import { distanceSquared, norm180 } from '../../geo/vector.js';
import { isEmergency } from '../../data/aircraftEmergency.js';
import {
  computeFlightThinningRank,
  contactThinningHash,
  isFlightEligibleForTier,
  selectThinningTier,
} from '../../data/contactThinning.js';
import { hasLayerSpotlight, isSpotlightMatch } from '../../data/spotlight.js';
import { findCamera } from '../../render/rendererOf.js';
import {
  COCKPIT_CONTACT_SIZE_PX,
  COURSE_MAX_DPS,
  FLOOR_FAR_EVERY_TICKS,
  FLOOR_NEAR_M,
  STALE_ALPHA,
  followsClock,
} from './policy.js';

/** Pinned grounded rows rewrite only past this displayed move (m²) or turn (°). */
const PIN_MOVE_SQ_M = 1;
const PIN_TURN_DEG = 0.1;
/** Re-solve altitude thinning at most every 2 s while steady at one tier. */
const FLIGHT_THINNING_INTERVAL_MS = 2_000;
/** Reusable flags object for zero-alloc rank/eligibility calls. */
const _flightThinFlags = {
  isMilitary: false,
  isEmergency: false,
  primaryCategoriesShown: true,
};

/**
 * The flights layer's contacts as one icon set (`createAircraftIcons`), plus
 * the grounded floor: a floor-pinned row holds a CPU position, so it is not
 * planned, and settling a grounded contact puts it straight onto the floor.
 */
export function createIcons({ flightState, services, parts, resolveAsset }) {
  const icons = createAircraftIcons({
    state: flightState,
    services,
    parts,
    resolveAsset,
    layerId: 'flights',
    displayDelay: flightState._displayDelay,
    followsClock: () => followsClock(flightState),
    staleAlpha: STALE_ALPHA,
    courseMaxDps: COURSE_MAX_DPS,
    cockpitContactSizePx: COCKPIT_CONTACT_SIZE_PX,
    holdsPlan: (icao24) =>
      flightState._focusEvidenceIds.has(icao24) ||
      flightState._floorPinned.has(icao24),
    // A pin stops at the last floor pass, which skips a tracked contact.
    beforeSettle: (icao24) => flightState._floorPinned.delete(icao24),
    // Straight onto the floor under where it is drawn, not its fix's floor
    // until the next fleet tick raises it.
    afterSettle(icao24) {
      if (!flightState._grounded.has(icao24)) return;
      const t = icons._displayMs();
      _floorIcon(icao24, parts.motion._displayTimeAt(t), t, Date.now());
    },
    onForget(icao24) {
      flightState._displayFloorState.delete(icao24);
      flightState._grounded.delete(icao24);
      flightState._floorPinned.delete(icao24);
      flightState._thinningHashes.delete(icao24);
    },
  });

  /**
   * True when any primary high-tier flight category (`airliners`, `regional`,
   * `bizjets`) remains enabled. Hiding an unrelated category (e.g. `bizjets`)
   * keeps this `true`, whereas isolating `light` / `helicopters` / `ground`
   * flips it to `false` so those classes stay eligible across zoom tiers.
   */
  function _hasPrimaryFlightCategoryShown() {
    const categories = flightState._categories;
    if (!categories) return true;
    return (
      categories.airliners !== false ||
      categories.regional !== false ||
      categories.bizjets !== false
    );
  }

  /**
   * Apply deterministic, zero-allocation cube-sphere altitude thinning across
   * the live flight fleet (HAL-1237). Skips GPU/CPU work for thinned-out
   * contacts while preserving tracked, emergency, spotlighted, and explicitly
   * filtered aircraft.
   *
   * Pass a plain boolean `forceOrOptions` on hot paths to guarantee 0 allocations.
   */
  function _applyAltitudeThinning(
    t,
    nowMs,
    pose = null,
    forceOrOptions = false,
  ) {
    const set = flightState._icons;
    if (!set) return;
    const force =
      forceOrOptions === true ||
      (forceOrOptions !== null &&
        typeof forceOrOptions === 'object' &&
        forceOrOptions.force === true);
    const ids = set.idList();
    const count = ids.length;
    const resolvedPose =
      pose ??
      (flightState._viewer ? findCamera(flightState._viewer)?.pose?.() : null);
    const heightM = resolvedPose?.height ?? NaN;
    const thinner = flightState._thinner;
    const nextTier = selectThinningTier(heightM, thinner.tier);
    const trackedChanged =
      flightState._trackedIcao !== flightState._lastThinningTracked;
    const cockpitChanged =
      flightState._cockpitContactMode !== flightState._lastThinningCockpit;
    const tierChanged = nextTier !== thinner.tier;
    const due =
      force ||
      flightState._thinningDirty ||
      tierChanged ||
      trackedChanged ||
      cockpitChanged ||
      (thinner.active &&
        nowMs - flightState._lastThinningMs >= FLIGHT_THINNING_INTERVAL_MS);
    if (!due) return;

    flightState._thinningDirty = false;
    flightState._lastThinningMs = nowMs;
    flightState._lastThinningTracked = flightState._trackedIcao;
    flightState._lastThinningCockpit = flightState._cockpitContactMode;

    const filter = flightState._flightFilter;
    const hasFilter =
      (filter?.airlines?.length ?? 0) > 0 || (filter?.types?.length ?? 0) > 0;
    const bypass =
      flightState._cockpitContactMode === true ||
      hasFilter ||
      !Number.isFinite(heightM);

    const active = thinner.beginPass(count, heightM, bypass);
    if (active) {
      const records = flightState.records.data;
      const isMilitaryIcao = services.militaryRegistry?.isMilitaryIcao;
      const focusTarget = services.focus?.getFocusTarget?.() ?? null;
      const focusFlightId =
        focusTarget?.ownerLayer === 'flights' ? focusTarget.id : null;
      const spotlightOn = hasLayerSpotlight('flights');
      const trackedIcao = flightState._trackedIcao;
      const pendingRestoreId = flightState._pendingTrackingRestore?.id ?? null;
      const restoreCandidate = flightState._restoreCandidate;
      const focusEvidenceIds = flightState._focusEvidenceIds;
      const hashCache = flightState._thinningHashes;
      const posScratch = flightState._thinningPosScratch;
      const primaryCategoriesShown = _hasPrimaryFlightCategoryShown();

      for (let i = 0; i < count; i += 1) {
        const icao24 = ids[i];
        // Replay/clock-follow: a contact not yet present at world time must
        // never claim a cell slot and leave the cell blank.
        if (set.unseen(icao24)) continue;
        const info = records.get(icao24);
        const emergency =
          isEmergency(info?.emergency) ||
          info?.squawk === '7500' ||
          info?.squawk === '7600' ||
          info?.squawk === '7700';
        const exempt =
          icao24 === trackedIcao ||
          icao24 === pendingRestoreId ||
          icao24 === restoreCandidate ||
          icao24 === focusFlightId ||
          emergency ||
          focusEvidenceIds.has(icao24) ||
          (spotlightOn && isSpotlightMatch('flights', icao24, info));
        if (exempt) {
          thinner.keepExempt(i);
          continue;
        }
        const military = Boolean(isMilitaryIcao?.(icao24));
        _flightThinFlags.isMilitary = military;
        _flightThinFlags.isEmergency = false;
        _flightThinFlags.primaryCategoriesShown = primaryCategoriesShown;
        if (
          !isFlightEligibleForTier(
            info,
            thinner.tier,
            heightM,
            _flightThinFlags,
          )
        ) {
          continue;
        }
        const pos = set.position(icao24, t, posScratch);
        if (!pos) continue;
        let hash = hashCache.get(icao24);
        if (hash === undefined) {
          hash = contactThinningHash(icao24);
          hashCache.set(icao24, hash);
        }
        const rank = computeFlightThinningRank(info, _flightThinFlags);
        thinner.offerPos(i, pos, rank, hash);
      }
      thinner.finishPass();
    }

    const mask = thinner.keepMask;
    for (let i = 0; i < count; i += 1) {
      const icao24 = ids[i];
      // Leave Replay-unseen contacts unthinned so `due(t)` still fires their
      // first-fix replan and clears `unseen` on schedule (`unseen` already
      // hides them from drawing).
      const shouldThin = active && mask[i] === 0 && !set.unseen(icao24);
      if (set.setThinned(icao24, shouldThin) && !shouldThin) {
        if (set.expires(icao24) <= t) icons._planIcon(icao24);
        if (set.focus(icao24) < 1) flightState._iconFocusActive += 1;
      }
    }
  }

  /**
   * Grounded contacts stand on the floor under where they are DRAWN, which the
   * renderer cannot sample. While the floor lifts one, the CPU pins its item
   * to a hold at the floored dead-reckoned position each tick (rewritten only
   * when it moved); once nothing lifts it the item goes back to its planned
   * motion.
   * @param {object} renderTime The display instant (the motion part's `_displayTimeAt`).
   * @param {number} t The same instant, epoch ms.
   * @param {number} nowMs
   * @param {{x: number, y: number, z: number}|null} cameraPosition The eye.
   */
  function _floorGroundedIcons(renderTime, t, nowMs, cameraPosition) {
    const set = flightState._icons;
    // Past FLOOR_NEAR_M a taxiing contact moves well under a pixel per tick,
    // so far rows take turns: each refreshes every FLOOR_FAR_EVERY_TICKS. Their
    // eases onto a lower floor advance per call, so they run that much slower
    // out there too — sub-pixel at that range, and full rate once near.
    const turn = flightState._floorTick++ % FLOOR_FAR_EVERY_TICKS;
    const nearSq = FLOOR_NEAR_M * FLOOR_NEAR_M;
    let index = -1;
    for (const icao24 of flightState._grounded) {
      if (icao24 === flightState._trackedIcao) continue;
      if (!set.has(icao24) || set.thinned(icao24)) continue;
      index += 1;
      if (
        index % FLOOR_FAR_EVERY_TICKS !== turn &&
        cameraPosition &&
        distanceSquared(cameraPosition, set.position(icao24, t)) > nearSq
      )
        continue;
      _floorIcon(icao24, renderTime, t, nowMs);
    }
  }

  /** One grounded contact's floor pass (see `_floorGroundedIcons`). */
  function _floorIcon(icao24, renderTime, t, nowMs) {
    const set = flightState._icons;
    if (!set?.has(icao24)) return;
    const info = flightState.records.data.get(icao24);
    const raw = parts.motion._deadReckon(
      icao24,
      flightState._scratchFleetPos,
      renderTime,
    );
    const rawCourse =
      flightState._drCourseDeg ?? (info && info.true_track) ?? 0;
    const hold = flightState._drCourseHold;
    const speed = flightState._drSpeedMps ?? info?.velocity ?? NaN;
    const display = parts.motion._floorGroundedDisplayPosition(
      icao24,
      info,
      raw,
      parts.rendering._modelOwnsVisual(icao24),
      nowMs,
    );
    if (!display || display === raw) {
      if (flightState._floorPinned.delete(icao24))
        icons._planIcon(icao24, { fromCourseDeg: set.course(icao24, t) });
      return;
    }
    // Following the clock, not drawn at a time before it was there.
    set.setUnseen(icao24, flightState._drUnseen);
    const planned = set.expires(icao24) !== -Infinity;
    const prev = planned ? set.course(icao24, t) : null;
    // The pin holds the position; the renderer glides the course onto the
    // target, so the rate stays exact however seldom the pin is rewritten.
    const target = hold && prev != null ? prev : rawCourse;
    const item = set.item(icao24);
    if (
      flightState._floorPinned.has(icao24) &&
      distanceSquared(display, set.position(icao24, t)) <= PIN_MOVE_SQ_M &&
      Math.abs(norm180(target - motionCourse(item.motion, item.course, t))) <=
        PIN_TURN_DEG
    )
      return;
    flightState._floorPinned.add(icao24);
    set.update(
      icao24,
      {
        pos: { x: display.x, y: display.y, z: display.z },
        course: target,
        motion: { kind: 'hold', courseDeg: target },
        courseGlide:
          prev == null
            ? undefined
            : {
                fromCourseDeg: prev,
                t0: t,
                rateDps: courseSlewCapDps(speed, COURSE_MAX_DPS),
              },
      },
      { expiresAt: Infinity },
    );
  }

  return { ...icons, _floorGroundedIcons, _applyAltitudeThinning };
}
