import { canvasOf, findCamera } from '../../render/rendererOf.js';
import { renderedFrames } from '../../data/renderedFrames.js';
import * as ownHistoryWrites from './historyWrites.js';
import {
  motionCourse,
  motionPosition,
} from '../../render/motion/iconMotion.js';
import {
  fromDegrees,
  fromRadians,
  toCartographicRadians,
  toLonLatH,
} from '../../geo/ellipsoid.js';
import { eastNorthUp, framePoint } from '../../geo/frames.js';
import {
  addSeconds,
  julianLessThan,
  julianFromEpochMs,
  julianToEpochMs,
  secondsDifference,
} from '../../geo/julian.js';
import {
  add,
  clamp,
  copyInto,
  distance,
  lerpInto,
  RADIANS_PER_DEGREE,
  scale,
  sub,
  toDegrees,
  vec,
} from '../../geo/vector.js';
import {
  COURSE_HOLD_SPEED_MPS,
  lerpAngleDeg,
  floorCoastedPosition,
  staleHoldsForFix,
  arcOffsetEnu,
  courseSlewCapDps,
  RECOVER_SNAP_M,
  recoveryMs,
  limitCourseStep,
  corridorPathLatLon,
} from '../../data/motionModel.js';
import * as ownPlaced from './placed.js';
import { floorNearEye } from './recordPolicy.js';
import { approxDistanceKm } from '../../data/approxDistance.js';
import {
  modelVisualAnchor,
  modelAnchorWorld,
} from '../../data/modelVisualAnchor.js';
import { headingFrame } from '../../data/modelRecord.js';
import {
  FOCUS_EVIDENCE_DEV,
  MODEL_HEADING_OFFSET_DEG,
  TRACKED_BILLBOARD_SCALE_BY_DISTANCE,
  DR_CORRECTION_MS,
  COURSE_SLEW_DT_MAX_SEC,
  COURSE_MAX_DPS,
  HELD_FLOOR_MAX_DRIFT_KM,
  NEIGHBOR_FLOOR_PROBE_MS,
  FLOOR_SEED_GRACE_MS,
  FLOOR_EASE_MAX_STEP,
  FLOOR_EASE_TAU_MS,
  FLOOR_EASE_EPSILON_M,
  DISPLAY_CORRIDOR_RADIUS_KM,
  DISPLAY_CORRIDOR_LOOKAHEAD_SEC,
  DISPLAY_CORRIDOR_CELL_BUDGET,
  DISPLAY_CORRIDOR_FAIR_SHARE,
  displayDelayMs,
  followsClock,
} from './policy.js';
import { readEntityRecord } from '../../data/entityRecords.js';
import {
  aircraftMotionRegime,
  createMotionRegime,
  fixEpochMs,
  historyFix,
  fixSpeedMps,
  fixTrackDeg,
  staleCoastSeconds,
  rawPositionJumped,
  rawStepSpeedMps,
} from '../../data/aircraftMotionRegime.js';

/** Whether two ECEF points are the same point, component for component. */
const samePoint = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;

/** Where a flights record carries its reported speed and track. */
const RECORD_FIELDS = { speed: 'velocity', track: 'true_track' };

/** Half a coarse floor cell (0.001°), less a margin so rounding keeps a
 *  clamped coordinate inside the cell. */
const HALF_CELL_DEG = 0.00049;

/**
 * A coordinate held within half a cell of the cell's centre (the short way
 * round for longitude), so a read lands in the given cell.
 * @param {number} deg @param {number} centreDeg
 * @returns {number}
 */
function clampToCell(deg, centreDeg) {
  let d = deg - centreDeg;
  d -= 360 * Math.round(d / 360);
  return centreDeg + Math.max(-HALF_CELL_DEG, Math.min(HALF_CELL_DEG, d));
}

/**
 * The layer's motion: where each contact is drawn each frame.
 * @param {object} context The layer's parts context.
 * @param {object} [context.placed] Where the layer's aircraft are placed:
 *   the module whose functions this part calls (./placed.js's, by default),
 *   for a caller that keeps its own placement state.
 * @param {object} [context.historyWrites] The in-place edits this part makes
 *   to a contact's history (./historyWrites.js's, by default), for a caller
 *   that keeps a copy of the histories.
 */
export function createMotion({
  flightState,
  services,
  parts,
  layer,
  resolveAsset,
  placed = ownPlaced,
  historyWrites = ownHistoryWrites,
}) {
  const { placeLiveAircraft } = placed;
  const { lift: liftHistory } = historyWrites;
  const {
    cachedGroundFloor,
    GROUND_FLOOR_LIFT_M,
    neighborFloorM,
    stickyFloorCell,
    displayFloorHeightM,
    coarseFloorCoord,
    corridorFloorCells,
    allocateCorridorCells,
  } = services.groundFloor;
  const {
    nearFarScalarValueAtDistance,
    clearFocusTarget,
    publishFocusTargetAt,
  } = services.focus;

  /** The camera's pose, or null without a camera to ask. */
  function _pose() {
    const viewer = flightState._viewer;
    try {
      return (viewer && findCamera(viewer)?.pose()) ?? null;
    } catch {
      return null;
    }
  }

  /** The renderer canvas's CSS height (the viewer's own canvas when no
   *  renderer is bound), or 0 without either. */
  function _viewportHeightPx() {
    const viewer = flightState._viewer;
    const canvas = canvasOf(viewer);
    return Number(canvas?.clientHeight) || 0;
  }

  // Fixes leave the cache with their history; corrected positions invalidate
  // the local frame even when the existing Cartesian is mutated in place.
  const fixFrames = new WeakMap();
  /** `_motionRegime`'s reused result. */
  const regime = createMotionRegime();

  /**
   * Lifts stale grounded contacts onto floors that warmed after their last feed
   * fix. Once per poll, patch the stored fix and icon of feed-absent grounded
   * contacts below the floor. Zero-velocity dead reckoning renders the patched
   * fix in place.
   * @param {Set<string>} currentIcaos - Contacts present in THIS poll (already
   *   floored by the live path — skipped here).
   */

  function _refloorStaleGroundedContacts(currentIcaos) {
    // forEach: no entry is made per record.
    flightState.records.data.forEach((info, icao24) => {
      if (!info?.onGround || currentIcaos.has(icao24)) return;
      if (!Number.isFinite(info.rawLat) || !Number.isFinite(info.rawLon))
        return;
      const floor = cachedGroundFloor(info.rawLat, info.rawLon);
      if (!Number.isFinite(floor)) return;
      const lifted = floor + GROUND_FLOOR_LIFT_M;
      if (
        Number.isFinite(info.renderAltitudeM) &&
        info.renderAltitudeM >= floor - 1
      )
        return;
      const drawnM = info.renderAltitudeM;
      info.renderAltitudeM = lifted;
      const position = fromDegrees(info.rawLon, info.rawLat, lifted);
      liftHistory(
        flightState._positionHistory,
        icao24,
        position,
        drawnM,
        lifted,
      );
      // Above the ellipsoid now (or floors say otherwise next poll).
      parts.icons._applyIconPresentation(icao24);
      parts.icons._planIcon(icao24);
    });
  }

  /**
   * Dead-reckon an aircraft's current position using ENU (East-North-Up) frame math.
   *
   * Projects forward from the last known API fix using the aircraft's ground
   * velocity and true_track heading.  The ENU transform avoids repeated lat/lon
   * trig, keeping the per-frame cost low.
   *
   * If this aircraft is the tracked target and a lerp is in progress (new API
   * fix just arrived), the function first blends from the old dead-reckoned
   * position toward the corrected fix before projecting forward.
   *
   * @param {string} icao24 - ICAO 24-bit transponder address of the aircraft.
   * @returns {{x: number, y: number, z: number}|null} Estimated ECEF position, or null if no history exists.
   */

  function _deadReckon(icao24, result, sampledRenderTime) {
    const info = flightState.records.data.get(icao24);
    flightState._drUnseen = false;
    if (FOCUS_EVIDENCE_DEV && flightState._focusEvidenceIds.has(icao24)) {
      const position = parts.icons._iconPosition(icao24, vec());
      flightState._drCourseDeg = info?.true_track || 0;
      flightState._drSpeedMps = info?.velocity || 0;
      flightState._drCourseHold =
        flightState._drSpeedMps < COURSE_HOLD_SPEED_MPS;
      flightState._drExtrapolating = false;
      return position ? copyInto(position, result || vec()) : null;
    }
    const history = flightState._positionHistory.get(icao24);
    if (!history || history.length === 0) {
      flightState._drCourseDeg = null;
      flightState._drSpeedMps = null;
      flightState._drCourseHold = false;
      flightState._drExtrapolating = false;
      return null;
    }

    const out = result || vec();
    // A host-supplied placement decides where a live contact is drawn; with
    // none, or no answer for this contact, the layer's own motion below does.
    // A host's placement module may answer null instead: it owns the contact
    // but has no place for it yet, so it is not drawn at all (the layer's own
    // motion would draw it at another delay than the placement's).
    const placedHere = placeLiveAircraft(
      flightState,
      services.placement,
      icao24,
      info,
      history,
      out,
      cachedGroundFloor,
    );
    if (placedHere) return out;
    if (placedHere === null) {
      flightState._drCourseDeg = null;
      flightState._drSpeedMps = null;
      flightState._drCourseHold = false;
      flightState._drExtrapolating = false;
      return null;
    }
    // Render behind real time, as late as the feed is (displayDelayMs), so we
    // interpolate between two KNOWN fixes whenever possible.
    const renderTime =
      sampledRenderTime ??
      addSeconds(
        julianFromEpochMs(flightState.now(), flightState._scratchRenderTime),
        -displayDelayMs(flightState) / 1000,
        flightState._scratchRenderTime,
      );

    const regime = _motionRegime(history, info, renderTime);
    // Following the clock, a time well before its first fix is before it
    // was there: it is not drawn.
    flightState._drUnseen = regime.unseen;
    if (regime.kind === 'between' && regime.piece) {
      // Along the curve between the two reports, as the icon and the trail.
      const ms = julianToEpochMs(renderTime);
      const segment = regime.piece.segment;
      flightState._drCourseDeg = motionCourse(segment, undefined, ms);
      flightState._drSpeedMps = segment.speedMps;
      flightState._drCourseHold = segment.speedMps < COURSE_HOLD_SPEED_MPS;
      flightState._drExtrapolating = false;
      return copyInto(motionPosition(segment, null, ms), out);
    }
    if (regime.kind === 'between') {
      const { a, b, span } = regime;
      const t = span > 0 ? secondsDifference(renderTime, a.time) / span : 1.0;
      const trackCourse = lerpAngleDeg(regime.trackFrom, regime.trackTo, t);
      flightState._drCourseDeg =
        regime.chordCourse != null
          ? lerpAngleDeg(trackCourse, regime.chordCourse, regime.blend)
          : trackCourse;
      flightState._drSpeedMps = regime.speed;
      flightState._drCourseHold = regime.speed < COURSE_HOLD_SPEED_MPS;
      flightState._drExtrapolating = false;
      return lerpInto(a.position, b.position, t, out);
    }
    const dt = clamp(
      secondsDifference(renderTime, regime.fix.time),
      regime.minDt,
      regime.maxDt,
    );
    _extrapolateFix(regime.fix, info, dt, out, regime.turnRateDps);
    // A coast never goes below the ground.
    return dt > 0 ? floorCoastedPosition(out, cachedGroundFloor) : out;
  }

  /**
   * Which motion a contact's history gives at `renderTime` — the one choice
   * `_deadReckon` (CPU) and the icon planner (GPU segment) both draw from
   * (`aircraftMotionRegime`). The result is a reused scratch: read it before
   * the next call.
   */
  /** Whether the snapshots loaded tell who was there at `epochMs`
   * (snapshotTimeline's `knowsAt`): true when not following the clock. */
  const knowsAt = (epochMs) =>
    flightState.timeline?.knowsAt?.(epochMs) !== false;

  function _motionRegime(history, info, renderTime) {
    return aircraftMotionRegime(
      history,
      info,
      renderTime,
      RECORD_FIELDS,
      regime,
      { cachedGroundFloor, knowsAt },
    );
  }

  /**
   * When the plane's newest position report was made, ms; without a report
   * in its history, when it was last heard from; null without either.
   * @param {string} icao24
   * @returns {number|null}
   */
  function _lastReportEpochMs(icao24) {
    const newest = flightState._positionHistory.get(icao24)?.at(-1);
    if (newest)
      return Number.isFinite(newest.reportEpochMs)
        ? newest.reportEpochMs
        : fixEpochMs(newest);
    const contactMs = flightState.records.data.get(icao24)?.lastContactEpochMs;
    return Number.isFinite(contactMs) ? contactMs : null;
  }

  /**
   * Whether a contact has stopped where its coast ended (or held at its last
   * report) with no newer report, and since when it has had none.
   * @param {string} icao24
   * @returns {{reportEpochMs: number, holds: boolean}|null} Null while a
   *   report is ahead of the display time or the contact is still coasting.
   */
  function _signalLost(icao24) {
    const newest = flightState._positionHistory.get(icao24)?.at(-1);
    if (!newest) return null;
    const newestMs = fixEpochMs(newest);
    const elapsedSec =
      (flightState.now() - displayDelayMs(flightState) - newestMs) / 1000;
    if (!(elapsedSec > 0)) return null;
    const info = flightState.records.data.get(icao24);
    const coastSec = staleCoastSeconds(newest, info, cachedGroundFloor);
    if (!(elapsedSec > coastSec)) return null;
    return {
      reportEpochMs: Number.isFinite(newest.reportEpochMs)
        ? newest.reportEpochMs
        : newestMs,
      holds: staleHoldsForFix(newest, {
        onGround: info?.onGround,
        cachedGroundFloor,
      }),
    };
  }

  /**
   * Dead-reckon a fix along its own velocity/track by `dt` seconds, integrating a
   * constant-rate-turn arc when `turnRateDps` is significant (straight line
   * otherwise). Positive `dt` projects FORWARD (after the fix); negative `dt`
   * projects BACKWARD (before the fix) — used for warm-up, estimating where the
   * aircraft was before its first observed fix. ENU frame: east = +X, north = +Y,
   * up = +Z; heading 0 deg = north, 90 deg = east. Sets `_drCourseDeg` to the
   * arc's instantaneous end course on every path.
   * Arc math adapted from skylight (https://github.com/cpaczek/skylight, MIT).
   */

  function _extrapolateFix(fix, info, dt, out, turnRateDps = 0) {
    const speed = fixSpeedMps(fix, info, RECORD_FIELDS);
    const heading = fixTrackDeg(fix, info, RECORD_FIELDS);
    flightState._drSpeedMps = speed;
    flightState._drCourseHold = speed < COURSE_HOLD_SPEED_MPS;
    flightState._drExtrapolating = true;
    if (speed === 0 || dt === 0) {
      flightState._drCourseDeg = heading;
      return copyInto(fix.position, out);
    }
    // Constant-rate-turn arc (straight line when turnRateDps ≈ 0) — a plane in a
    // standard-rate turn is ~90° of arc wrong per 30 s if extrapolated straight.
    arcOffsetEnu(speed, heading, turnRateDps, dt, flightState._scratchArc);
    flightState._drCourseDeg = flightState._scratchArc.endCourseDeg;
    const offset = flightState._scratchOffset;
    offset.x = flightState._scratchArc.east;
    offset.y = flightState._scratchArc.north;
    offset.z = 0;
    let frame = fixFrames.get(fix);
    if (!frame) {
      frame = { position: vec(), enu: null };
      fixFrames.set(fix, frame);
    }
    if (!frame.enu || !samePoint(frame.position, fix.position)) {
      frame.enu = eastNorthUp(fix.position);
      copyInto(fix.position, frame.position);
    }
    return copyInto(framePoint(frame.enu, offset), out);
  }

  /**
   * True while the tracked aircraft's delayed display time (now − displayDelayMs)
   * predates its oldest real fix — i.e. _deadReckon is extrapolating backward, with no
   * real history yet sitting BEHIND the displayed icon. The trail must draw nothing in
   * this window (every accumulated point is ahead of the icon).
   * @returns {boolean}
   */

  function _isTrackWarmingUp() {
    if (!flightState._trackedIcao) return false;
    const history = flightState._positionHistory.get(flightState._trackedIcao);
    if (!history || history.length === 0) return true;
    const renderTime = addSeconds(
      julianFromEpochMs(flightState.now()),
      -displayDelayMs(flightState) / 1000,
      flightState._scratchWarmupTime,
    );
    return julianLessThan(renderTime, history[0].time);
  }

  /** Resolve the selected aircraft's actual rendered square extent this frame. */

  function _trackedFocusSizePx(icao24, position) {
    const pose = _pose();
    if (!pose || !position) return 28;
    const rangeM = distance(pose.position, position);
    const viewportHeightPx = _viewportHeightPx();
    if (parts.rendering._modelOwnsVisual(icao24)) {
      const spec = parts.rendering._modelSpec(
        flightState.records.data.get(icao24),
      );
      // Drawn as the fleet draws it: at its true size.
      const focalLengthPx = viewportHeightPx / (2 * Math.tan(pose.fovy / 2));
      const projectedDiameterPx =
        (2 * spec.nativeRadiusM * spec.scale * focalLengthPx) / rangeM;
      return projectedDiameterPx;
    }

    const sprite = readEntityRecord(flightState._trackedEntity)?.sprite;
    const width = sprite?.width ?? 28;
    const height = sprite?.height ?? 28;
    const scale = sprite?.scale ?? 1;
    const scaleByDistance =
      sprite?.scaleByDistance ?? TRACKED_BILLBOARD_SCALE_BY_DISTANCE;
    const distanceScale = nearFarScalarValueAtDistance(scaleByDistance, rangeM);
    return Math.max(width, height) * scale * distanceScale;
  }

  /**
   * Per-frame-cached, discontinuity-smoothed tracked DISPLAY position. Cached by drawn
   * frame (see renderedFrames.js) so the position / rotation / trail-head callbacks share ONE computation
   * (and one reconciliation-state update) per frame. Returns a stable module holder, or
   * null when the aircraft has no fix.
   * @param {string} icao24
   * @returns {{x: number, y: number, z: number}|null}
   */

  function _trackedDisplayPosition(icao24) {
    const frame = renderedFrames(flightState._viewer);
    if (
      frame === flightState._cachedDRFrame &&
      icao24 === flightState._drReconcileIcao
    )
      return flightState._cachedDRPosition;

    // Does the reconciliation state belong to THIS aircraft? (Capture before overwriting
    // _drReconcileIcao, so a track switch doesn't inherit the old plane's _drPrevRaw.)
    const sameTrack =
      flightState._drReconcileValid && flightState._drReconcileIcao === icao24;
    const raw = _deadReckon(icao24, flightState._scratchDrRaw);
    flightState._cachedDRPlaced =
      Boolean(raw) && flightState._drSpeedPlaced === true;
    flightState._cachedDRPlacedPast =
      flightState._cachedDRPlaced && flightState._drExtrapolating === true;
    flightState._cachedDRCourse = flightState._drCourseDeg;
    flightState._cachedDRSpeedMps = flightState._drSpeedMps;
    flightState._cachedDRHold = flightState._drCourseHold;
    flightState._cachedDRFrame = frame;
    flightState._drReconcileIcao = icao24;
    if (!raw) {
      flightState._cachedDRPosition = null;
      flightState._drReconcileValid = false;
      clearFocusTarget('flights', icao24);
      return null;
    }

    const nowMs = Date.now();
    // How far the contact may move between frames goes by the world's time,
    // which plays faster than the wall clock when following it at a rate.
    const worldMs = followsClock(flightState) ? flightState.now() : nowMs;
    const info = flightState.records.data.get(icao24);
    const dtSec = Math.max(
      0.001,
      (worldMs - flightState._drPrevWorldMs) / 1000,
    );
    let snapped = false;
    let jumpedThisFrame = false;
    if (sameTrack) {
      const speed = (info && info.velocity) || 0;
      // A jump: a new report moved the path the raw position is on.
      const jumped = rawPositionJumped(
        raw,
        flightState._drPrevRaw,
        flightState._drPrevRawStep,
        flightState._drPrevRawStepSec,
        dtSec,
      );
      if (jumped) {
        // Discontinuity — re-anchor so the DISPLAYED position stays continuous,
        // then ease onto the new path no faster than a little over its speed;
        // farther off than RECOVER_SNAP_M it is a break, and it jumps.
        // From where the icon would be this frame had it carried on as it
        // was moving, not from where it was last frame: it never stands
        // still for a frame.
        const anchor =
          flightState._drPrevStepSec > 0
            ? add(
                flightState._drPrevDisplay,
                scale(
                  flightState._drPrevStep,
                  dtSec / flightState._drPrevStepSec,
                ),
              )
            : flightState._drPrevDisplay;
        const errorM = distance(anchor, raw);
        jumpedThisFrame = true;
        snapped = errorM >= RECOVER_SNAP_M;
        copyInto(snapped ? vec() : sub(anchor, raw), flightState._drCorrection);
        flightState._drCorrectionStartMs = nowMs;
        flightState._drCorrectionMs = Math.max(
          DR_CORRECTION_MS,
          // As fast as the path it was drawn on moves: the newest report's
          // speed can be stale or 0 minutes ahead of it.
          recoveryMs(
            errorM,
            rawStepSpeedMps(
              flightState._drPrevRawStep,
              flightState._drPrevRawStepSec,
              speed,
            ),
          ),
        );
      }
    } else {
      copyInto(vec(), flightState._drCorrection);
      flightState._drCorrectionStartMs = nowMs - DR_CORRECTION_MS; // fully decayed
      flightState._drCorrectionMs = DR_CORRECTION_MS;
    }

    const elapsed = nowMs - flightState._drCorrectionStartMs;
    const easeMs = flightState._drCorrectionMs ?? DR_CORRECTION_MS;
    const factor = elapsed >= easeMs ? 0 : 1 - elapsed / easeMs;
    let display = copyInto(
      add(raw, scale(flightState._drCorrection, factor)),
      flightState._trackedPosHolder,
    );
    // Same display floor the fleet pass applies — otherwise selecting a correctly
    // floored grounded billboard swapped it for an unfloored tracked entity and
    // dropped the cyan target back under the mesh. Applied HERE, at the single
    // point every VISUAL consumer's per-frame position is computed, so the
    // readout anchor, detection bracket, trail head and follow-camera all read
    // the one floored value (the anti-jitter contract forbids recomputing per
    // consumer). NOT the single point for DATA: `_describeFlight` deliberately
    // reports sensor truth — see the note there. Skipped while a tracked 3D model
    // owns the visual: it rides groundSnap's one-shot sample and moving its input
    // would force a re-sample (T7).
    display = _floorGroundedDisplayPosition(
      icao24,
      info,
      display,
      parts.rendering._modelOwnsVisual(icao24),
      nowMs,
    );

    // How the icon moved this frame, to carry it on through a re-anchor.
    if (sameTrack && !snapped) {
      copyInto(
        sub(display, flightState._drPrevDisplay),
        flightState._drPrevStep,
      );
      flightState._drPrevStepSec = dtSec;
    } else flightState._drPrevStepSec = 0;
    // The raw step, to judge the next frame by; none after a jump (its
    // step is the jump) or a track switch.
    if (sameTrack && !jumpedThisFrame) {
      copyInto(sub(raw, flightState._drPrevRaw), flightState._drPrevRawStep);
      flightState._drPrevRawStepSec = dtSec;
    } else flightState._drPrevRawStepSec = 0;
    copyInto(raw, flightState._drPrevRaw);
    copyInto(display, flightState._drPrevDisplay);
    flightState._drPrevWorldMs = worldMs;
    flightState._drReconcileValid = true;
    flightState._cachedDRPosition = display;
    const focusSizePx = _trackedFocusSizePx(
      icao24,
      flightState._cachedDRPosition,
    );
    // Publish only the exact per-frame display cache the tracked billboard/camera
    // consumes. Re-running DR from a later frame phase recreates the historical
    // target-vs-camera jitter bug.
    publishFocusTargetAt({
      ownerLayer: 'flights',
      id: icao24,
      viewer: flightState._viewer,
      displayPosition: flightState._cachedDRPosition,
      widthPx: focusSizePx,
      heightPx: focusSizePx,
    });
    return display;
  }

  /** The tracked plane's current display position WITHOUT recomputing — the exact value the
   *  follow-camera already settled on this frame (in the Viewer _onTick). getDetectableObjects + the
   *  readout run in postRender, later in the same frame, so calling _trackedDisplayPosition there would
   *  re-run the dead-reckon on a fresh sample and double-advance the reconciliation → the label jitters
   *  against the now-stable plane (the model's jitter fix, resurfacing in the labels). Returns null when
   *  there's no valid fix for the tracked aircraft, so callers fall back to the icon position. */

  /** Whether a host-supplied placement placed the tracked aircraft where
   *  `_trackedDisplayCached` holds it this frame, rather than this layer's
   *  own motion at its display delay. */

  function _trackedPlaced() {
    return (
      _trackedDisplayCached() !== null && flightState._cachedDRPlaced === true
    );
  }

  /** Whether that placement drew the tracked aircraft past its newest fix
   *  this frame (coasting on from it, or holding at it). */

  function _trackedPlacedPast() {
    return _trackedPlaced() && flightState._cachedDRPlacedPast === true;
  }

  function _trackedDisplayCached() {
    return flightState._drReconcileValid &&
      flightState._drReconcileIcao === flightState._trackedIcao
      ? flightState._cachedDRPosition
      : null;
  }

  /**
   * The position the tracked aircraft is VISUALLY at this frame — the translation its
   * 3D model is actually rendering with when the model owns the visual, otherwise the
   * cached dead-reckoned position the billboard uses.
   *
   * This exists because a grounded plane's model rides a one-shot ground snap while its
   * billboard deliberately stays at the reported (buried) altitude — a ~100 m vertical
   * split at an inland airport. Anything anchored to the display position while the model
   * is what you can see drifts below the aircraft and only converges as the coarse floor
   * cell warms ("the buoy"), sometimes never.
   *
   * It reads the placement `_updateTrackedModel` already recorded this frame — no
   * sampling, no `_modelDisplayPosition` call from postRender, and no new dead reckoning,
   * so the follow-camera anti-jitter contract on the entity record's `displayPosition` is untouched.
   */

  /**
   * The rendering model record currently drawing the tracked aircraft (tracked
   * model once rendered, or the fleet model still drawing while the tracked
   * model is absent or loading), or null when the billboard owns the visual.
   */
  function _trackedVisualModel(icao24) {
    if (!icao24) return null;
    if (typeof parts.rendering._visualModelRecord === 'function')
      return parts.rendering._visualModelRecord(icao24);
    if (!parts.rendering._modelOwnsVisual(icao24)) return null;
    if (flightState._trackedModel?.ready && flightState._trackedModel?.show)
      return flightState._trackedModel;
    const fleet = flightState._models?.get?.(icao24);
    if (fleet?.ready && fleet?.show) return fleet;
    return flightState._trackedModel?.matrix ? flightState._trackedModel : null;
  }

  function _trackedVisualCached() {
    const icao24 = flightState._trackedIcao;
    const model = _trackedVisualModel(icao24);
    if (model?.matrix) {
      const spec = parts.rendering._modelSpec(
        flightState.records.data.get(icao24),
      );
      return modelVisualAnchor(
        model.matrix,
        spec.visualCenterNative,
        parts.rendering._modelDrawnScale(model, spec),
        flightState._trackedVisualPos,
      );
    }
    return _trackedDisplayCached();
  }

  /** Trail endpoint for the rendered tracked owner. Brackets/readouts stay on
   * the visual centre; only the trail moves to the model's lower-centre hardpoint. */
  /** The tracked model's rendered bounding radius (m), or 0 when no model of this
   *  contact is drawing, at the scale it is drawn at — the trail head has to
   *  be judged against the size the operator SEES. */
  /** World-space origin of the tracked model, or null when no model of this
   *  contact is drawing. This is the centre the rendered bounding sphere is
   *  measured from, so the trail clip and the envelope agree on one frame. */

  function _trackedModelCenterWorld() {
    const model = _trackedVisualModel(flightState._trackedIcao);
    if (!model?.matrix) return null;
    const m = model.matrix;
    const out = flightState._scratchTrailClip;
    out.x = m[12];
    out.y = m[13];
    out.z = m[14];
    return out;
  }

  function _trackedModelEnvelopeM() {
    const icao24 = flightState._trackedIcao;
    const model = _trackedVisualModel(icao24);
    if (!model?.matrix) return 0;
    const spec = parts.rendering._modelSpec(
      flightState.records.data.get(icao24),
    );
    return spec.nativeRadiusM * parts.rendering._modelDrawnScale(model, spec);
  }

  /** Scratch 4x4 ENU heading frame for pre-model aft-belly trail anchoring. */
  const _trailAnchorFrame = new Float64Array(16);

  function _trackedTrailCached() {
    const icao24 = flightState._trackedIcao;
    const model = _trackedVisualModel(icao24);
    if (model?.matrix) {
      const spec = parts.rendering._modelSpec(
        flightState.records.data.get(icao24),
      );
      // Through the model's OWN render chain (modelVisualAnchor's hand-rolled
      // half-correction put this offset on the lateral axis — see
      // modelAnchorWorld).
      return modelAnchorWorld(
        model.matrix,
        spec.trailAnchorNative,
        parts.rendering._modelDrawnScale(model, spec),
        flightState._trackedTrailPos,
      );
    }
    // Only this frame's: the trail head is drawn before the frame's own
    // position callbacks run, and the frame before may be long gone.
    const cached =
      flightState._cachedDRFrame === renderedFrames(flightState._viewer)
        ? _trackedDisplayCached()
        : null;
    if (!cached || !flightState._trackedIcao) return cached;
    // Project the aft-belly hardpoint even before the 3D model owns the visual
    // so the trail head never jumps laterally or aft at the 2D↔3D handoff.
    const spec = parts.rendering._modelSpec?.(
      flightState.records.data.get(flightState._trackedIcao),
    );
    const anchor = spec?.trailAnchorNative;
    if (
      spec?.url &&
      anchor &&
      (anchor[0] || anchor[1] || anchor[2]) &&
      !services.aircraftPresentation?.isTr3b?.(flightState._trackedIcao)
    ) {
      const heading =
        ((_trackedDisplayCourse() || 0) +
          (spec.headingOffsetDeg ?? MODEL_HEADING_OFFSET_DEG)) *
        RADIANS_PER_DEGREE;
      headingFrame(cached, heading, _trailAnchorFrame);
      return modelAnchorWorld(
        _trailAnchorFrame,
        anchor,
        spec.scale,
        flightState._trackedTrailPos,
      );
    }
    return cached;
  }

  /** Smoothed world course for the tracked aircraft this frame. Reads the
   *  frame-cached course (set by _trackedDisplayPosition — the follow-camera's
   *  own computation), NEVER re-runs _deadReckon. Safe to call more than once
   *  per frame: the second call sees dt≈0 and the limiter is a no-op.
   *
   *  The smoothed value lives in the SHARED per-icao _displayCourse entry (see
   *  its declaration): on click the limiter continues from whatever nose the
   *  fleet pass was displaying, and on untrack the fleet pass continues from
   *  whatever nose this path last wrote — the tracked and fleet consumers of
   *  the same aircraft can never disagree across the handoff. */

  function _trackedDisplayCourse() {
    const info = flightState.records.data.get(flightState._trackedIcao);
    const fallback = (info && info.true_track) || 0;
    const cacheValid =
      flightState._drReconcileValid &&
      flightState._drReconcileIcao === flightState._trackedIcao &&
      flightState._cachedDRCourse != null;
    const raw = cacheValid ? flightState._cachedDRCourse : fallback;
    const nowMs = Date.now();
    const dt = flightState._trackedCourseMs
      ? Math.min(
          COURSE_SLEW_DT_MAX_SEC,
          (nowMs - flightState._trackedCourseMs) / 1000,
        )
      : 0;
    flightState._trackedCourseMs = nowMs;
    const prev = flightState._displayCourse.get(flightState._trackedIcao);
    // Hover hold: at near-zero displayed speed both the chord and the reported
    // track are noise — keep the last stable nose direction instead of chasing.
    if (cacheValid && flightState._cachedDRHold && prev != null) return prev;
    const cap = courseSlewCapDps(
      cacheValid
        ? flightState._cachedDRSpeedMps
        : ((info && info.velocity) ?? NaN),
      COURSE_MAX_DPS,
    );
    const course = limitCourseStep(prev, raw, cap, dt);
    flightState._displayCourse.set(flightState._trackedIcao, course);
    return course;
  }

  /** Reset reconciliation + per-frame cache when tracking stops or switches
   *  target. Deliberately does NOT touch _displayCourse: the smoothed course
   *  entry belongs to the AIRCRAFT (not to the tracked session) and must
   *  survive the handoff back to the fleet pass. */

  function _resetTrackedDisplay() {
    flightState._drReconcileValid = false;
    flightState._drReconcileIcao = null;
    flightState._cachedDRFrame = -1;
    flightState._cachedDRPosition = null;
    flightState._cachedDRCourse = null;
    flightState._cachedDRSpeedMps = null;
    flightState._cachedDRHold = false;
    flightState._trackedCourseMs = 0;
  }

  /**
   * The floor to stand a grounded contact on while its own cell is unresolved.
   *
   * Owner directive (2026-08-21, after a Re:Earth outage buried a parked contact
   * at a Texas field): "hold the last known altitude until a fresh one comes in.
   * Never render otherwise." Two tiers, strongest first:
   *  own — a floor this contact's OWN cell resolved to while it stood there.
   *        Nothing weaker can improve on it, and its cell warming again is picked
   *        up by the live read, not here. Valid only within
   *        HELD_FLOOR_MAX_DRIFT_KM of where it was measured.
   *  neighbor — the LOWEST of at least two resolved ADJACENT cells (~111 m away,
   *        the same apron). Two at least, because one reading cannot be checked
   *        against anything, and the LOWEST because a high reading beside a cold
   *        cell is as likely to be a terminal roof as ground — see neighborFloorM.
   *
   * BOTH are validated measurements out of the shared floor cache. A third tier
   * that read the rendered mesh directly, where no DEM existed to check it, was
   * built and then REMOVED: run against a real GPU with the proxy down it
   * recorded a coarse-LOD 20.6 m for ground that is really ~122 m (see the note
   * in meshFloorSampler.js). Nothing in this chain is a guess.
   *
   * A neighbour hold keeps re-probing at the throttle so it can UPGRADE: a parked
   * contact that first answered from one neighbour would otherwise keep it after
   * a better one warmed. A held value is never dropped for nothing — a failed
   * probe leaves the previous answer standing — and a re-probe that lands LOWER
   * eases rather than steps (see the ease note in the clamp below).
   *
   * A REHYDRATED SEED is the one exception to the tier order. A floor parked by
   * `_retireDisplayFloorState` and picked back up on a later re-ground was
   * measured while the contact stood somewhere it no longer necessarily is: it is
   * a memory, not a reading, and it outranks nothing. So `seeded` demotes an
   * `own` floor below the neighbour tier — when two fresh adjacent cells can
   * answer, they answer, and the seed is discarded. It serves only while nothing
   * fresh contradicts it, which is exactly the flap case it exists for (a rotation
   * outruns its own cells, so nothing nearby is warm either). Without this a
   * contact that re-grounded 0.5 km away kept a 200 m floor while its new
   * neighbourhood read 100 m and 105 m, and rendered 100 m in the air.
   *
   * @param {object} state - The contact's `_displayFloorState` entry (mutated).
   * @param {{lat: number, lon: number}} cell - Cell the display is reading now.
   * @param {number} nowMs - Tick clock.
   * @returns {number|null} Floor to use, or null when nothing anywhere can answer.
   */

  function _heldDisplayFloorM(state, cell, nowMs) {
    if (
      state.heldTier &&
      !(
        Number.isFinite(state.heldM) &&
        state.heldCell &&
        approxDistanceKm(
          cell.lat,
          cell.lon,
          state.heldCell.lat,
          state.heldCell.lon,
        ) <= HELD_FLOOR_MAX_DRIFT_KM
      )
    ) {
      // Out of range: the held value is no longer a measurement of anywhere this
      // contact has been. Drop it rather than stretch it.
      _dropHeldFloor(state);
    }
    if (state.heldTier === 'own' && !state.seeded) return state.heldM;
    if (
      state.probeMs != null &&
      nowMs - state.probeMs < NEIGHBOR_FLOOR_PROBE_MS
    )
      return state.heldM;
    state.probeMs = nowMs;
    const near = neighborFloorM(cell);
    if (near != null) return _adoptHeldFloorM(state, near, cell, 'neighbor');
    return state.heldM;
  }

  /** Records a held floor and the tier it came from; returns it. Every caller
   *  passes a floor measured for the cell the contact is reading NOW, so an
   *  adoption always clears the seed flag: live evidence has arrived. */

  function _adoptHeldFloorM(state, floorM, cell, tier) {
    state.heldM = floorM;
    state.heldCell = cell;
    state.heldTier = tier;
    state.seeded = false;
    return floorM;
  }

  /** Forgets the held floor and everything that describes where it came from,
   *  leaving the rest of the contact's display state alone. */

  function _dropHeldFloor(state) {
    state.heldM = null;
    state.heldCell = null;
    state.heldTier = null;
    state.seeded = false;
  }

  /** Whether a parked seed has been away longer than the grace window.
   *
   *  ONE judgement, asked from BOTH sides of the park, because neither side sees
   *  the whole story on its own. While the contact keeps reporting, the retire
   *  path asks it and drops the entry. But a contact can be parked and then make
   *  no calls at all — off the poll for a long-haul cruise, out of the corridor
   *  radius, tab hidden — and then re-ground; nothing ran in between, so an
   *  expiry checked only on the retire path never fires and an arbitrarily old
   *  measurement walks back in (measured: parked 198 s, still reused). The
   *  rehydration side therefore asks the same question against the wall clock
   *  before it clears `retiredMs`.
   *  @param {object} state @param {number} nowMs - Tick clock. */

  function _seedExpired(state, nowMs) {
    return (
      state.retiredMs != null && nowMs - state.retiredMs > FLOOR_SEED_GRACE_MS
    );
  }

  /** Retires a contact's display-floor state. Called the moment it stops being a
   *  grounded billboard — airborne, model-owned, or gone.
   *
   *  The floor itself is kept as a rehydration seed for FLOOR_SEED_GRACE_MS (see
   *  above) and MARKED as one; everything that describes the contact's CURRENT
   *  rendering is cleared, so a re-ground recomputes from scratch and cannot be
   *  mistaken for a hold release. Nothing visual is touched, so the T7
   *  model-ownership gate is unaffected.
   *  @param {string} icao24 @param {number} nowMs - Tick clock. */

  function _retireDisplayFloorState(icao24, nowMs) {
    const state = flightState._displayFloorState.get(icao24);
    if (!state) return;
    if (state.retiredMs == null) {
      state.retiredMs = nowMs;
      state.seeded = true; // what it answers with next is a memory, not a reading
      state.heldActive = false; // a later landing is an arrival, not a release
      state.easedM = null;
      state.easeMs = null;
      state.probeMs = null; // re-ground may probe immediately
      state.out = null;
      state.effectiveM = null;
      copyInto(vec(), state.in); // invalidate the memo
      _noteFloorState(icao24);
    } else if (_seedExpired(state, nowMs)) {
      flightState._displayFloorState.delete(icao24); // airborne long enough to be anywhere
    }
  }

  /**
   * Floors a GROUNDED contact's DISPLAYED position onto the local ground.
   *
   * `renderAltitudeM` is chosen once per poll from the floor of the FIX's coarse
   * cell. The position that renders is the dead-reckoned one, which drifts away
   * from that fix for the whole segment — and for up to 300 s / several hundred
   * metres while a ground contact coasts through its stale-feed grace. Across a
   * graded apron (KAUS spans ~119–140 m ellipsoidal) that drift buries the
   * sprite under the mesh it is now over; `scripts/qa-floor-verify.mjs` measured
   * −15.5 m. A second, smaller share comes from the fix-time floor itself: a
   * taxiing contact whose current cell is still cold falls back to the PREVIOUS
   * fix's cell (see the grounded `surfaceM` chain) and nothing revisits that
   * height once the cell warms — the stale re-floor sweep deliberately skips
   * contacts present in the poll. Both are cured by reading the floor at the
   * coordinate actually being displayed.
   *
   * Discipline:
   *  - READ-ONLY against the shared floor cache. No latch, no heal, no sampling.
   *    Keeping cold cells rare is `_collectDisplayCorridorCells`'s job, not this
   *    one's. When the cell is cold, `_heldDisplayFloorM` holds the last floor that
   *    answered. A grounded contact's unclamped height can be the geoid, tens of
   *    metres under the mesh.
   *    Still never an invented surface: every tier is a measurement, and when
   *    none exists the position passes through as before.
   *  - Grounded contacts only. Airborne heights are the fix-time clamp's job.
   *  - NEVER when a 3D model owns the visual (T7): the model rides groundSnap's
   *    one-shot tileset sample and the billboard hides behind it, so clamping the
   *    hidden billboard would put a SECOND ground chain on one contact — and the
   *    one the operator is not looking at. (The original rationale was narrower:
   *    lifting the datum dragged groundSnap's input past its 50 m
   *    move-invalidation and forced a re-sample every frame. groundSnap now
   *    measures that distance on the ellipsoid, so a purely vertical change costs
   *    nothing; the gate stays for the reason above.) Same gate the military
   *    layer's grounded billboard lift uses.
   *
   * @param {string} icao24 - Contact key (owns one `_displayFloorState` entry).
   * @param {object|null|undefined} info - `_flightData` record for this contact.
   * @param {{x: number, y: number, z: number}|null} pos - Dead-reckoned display position.
   * @param {boolean} modelOwnsVisual - Whether a 3D model is drawing this contact.
   * @param {number} [nowMs] - Tick clock, passed by both callers so the release
   *   ease advances on the same clock the rest of the tick uses.
   * @returns {{x: number, y: number, z: number}|null} `pos` itself when nothing moves (the common
   *   case — no allocation, no rebuild), otherwise the lifted position.
   */

  function _floorGroundedDisplayPosition(
    icao24,
    info,
    pos,
    modelOwnsVisual,
    nowMs = Date.now(),
  ) {
    if (!pos || !info?.onGround || modelOwnsVisual) {
      _retireDisplayFloorState(icao24, nowMs);
      return pos;
    }
    const state = flightState._displayFloorState.get(icao24);
    const carto = toCartographicRadians(pos);
    // Boundary hysteresis: a position jittering across a cell edge would flip
    // floors at fleet-tick rate (see stickyFloorCell).
    const latDeg = toDegrees(carto.lat);
    const lonDeg = toDegrees(carto.lon);
    const cell = stickyFloorCell(latDeg, lonDeg, state?.cell);
    // A cell holds rendered-surface readings at the points they were taken,
    // so the floor is read where the contact is, held inside its sticky cell.
    const floor = cachedGroundFloor(
      clampToCell(latDeg, cell.lat),
      clampToCell(lonDeg, cell.lon),
    );
    const next = state || {
      cell,
      in: vec(),
      out: null,
      effectiveM: null,
      heldM: null,
      heldCell: null,
      heldTier: null,
      heldActive: false,
      seeded: false,
      probeMs: null,
      easedM: null,
      easeMs: null,
      retiredMs: null,
    };
    // Back on the ground. Judge the seed's AGE here, before `retiredMs` is
    // cleared: a contact that made no calls while it was away never reached the
    // retire path's own expiry branch, so this is the only place that can tell an
    // hour-old measurement from a three-poll-old one.
    if (_seedExpired(next, nowMs)) _dropHeldFloor(next);
    // The seed (if any survived) is live again, and the drift bound plus the
    // neighbour tier in the hold chain decide whether it still describes ground
    // this contact is on.
    next.retiredMs = null;
    // The floor to clamp against: this cell when it has one, otherwise the last
    // one that resolved for this contact (never the geoid the poll path fell to).
    // Snapshot what the contact was standing on BEFORE the chain overwrites it —
    // the ease decision below needs the previous value, and `_heldDisplayFloorM`
    // adopts into the same fields.
    const wasHeld = next.heldActive;
    const stoodOnM = next.heldM;
    let effective = floor;
    if (Number.isFinite(effective)) {
      _adoptHeldFloorM(next, effective, cell, 'own');
      next.heldActive = false;
    } else {
      effective = _heldDisplayFloorM(next, cell, nowMs);
      next.heldActive = Number.isFinite(effective);
    }
    // The floor moved DOWN under a contact that was standing on a BORROWED one.
    // Dropping it by that difference in a single tick is the snap the owner asked
    // not to have, so approach it instead. Two ways in, and both need it:
    //  - the real floor arrives below the hold (releasing the hold);
    //  - a re-probe finds a LOWER neighbour than the one being held, which the
    //    12 m spread bound can make a large step on a mesa edge (200 m held, a
    //    120 m neighbour warms, the bounded answer is 132 m) — and can happen
    //    AGAIN while the first approach is still running.
    // Scoped to a borrowed floor on purpose: an ordinary cell-to-cell change
    // between two resolved floors is the existing path and keeps its timing.
    if (
      next.easedM == null &&
      wasHeld &&
      Number.isFinite(stoodOnM) &&
      Number.isFinite(effective) &&
      effective < stoodOnM
    ) {
      next.easedM = stoodOnM; // start from where the contact is actually drawn
      next.easeMs = nowMs;
    }
    if (next.easedM != null) {
      if (!Number.isFinite(effective) || effective >= next.easedM) {
        // Nothing to approach, or the floor rose: take it whole and stop.
        next.easedM = null;
        next.easeMs = null;
      } else {
        // Exponential approach from the DISPLAYED value. The target may have
        // moved since last tick; that changes only where this is heading, never
        // where it is, so there is no seam to jump across.
        const dtMs = Math.max(0, nowMs - next.easeMs);
        next.easeMs = nowMs;
        const closed = Math.min(
          FLOOR_EASE_MAX_STEP,
          1 - Math.exp(-dtMs / FLOOR_EASE_TAU_MS),
        );
        let value = next.easedM + (effective - next.easedM) * closed;
        if (Math.abs(value - effective) <= FLOOR_EASE_EPSILON_M) {
          value = effective; // arrive exactly, so a parked contact stops rebuilding
          next.easedM = null;
          next.easeMs = null;
        } else {
          next.easedM = value;
        }
        effective = value;
      }
    }
    // Same input position AND the same EFFECTIVE floor ⇒ the same answer as last
    // tick, so skip the rebuild. A clamped stationary contact (parked, coasting
    // on a zero-velocity fix) hits this every tick; without it the identical
    // Cartesian was rebuilt at ~12 Hz forever. The test is deliberately on the
    // OUTPUT of the hold chain, not on its inputs: keying it to the raw cell
    // floor let a parked contact whose cell never warmed return a memoized
    // unresolved answer forever, so an adjacent-cell floor warming later was
    // never adopted. One owned entry per grounded
    // contact — O(grounded), dropped on eviction, on destroy, and the moment the
    // contact stops being a grounded billboard.
    if (state && state.effectiveM === effective && samePoint(pos, state.in)) {
      _noteFloorState(icao24);
      return state.out || pos;
    }
    const lifted = displayFloorHeightM(carto.height, effective);
    next.cell = cell;
    next.effectiveM = effective;
    copyInto(pos, next.in);
    if (lifted == null) {
      next.out = null;
    } else {
      // The cache OWNS its output: returning a shared scratch would let the next
      // contact in the fleet loop overwrite a position already handed out.
      next.out = copyInto(
        fromRadians(carto.lon, carto.lat, lifted),
        next.out || vec(),
      );
    }
    if (!state) flightState._displayFloorState.set(icao24, next);
    else _noteFloorState(icao24);
    return next.out || pos;
  }

  /**
   * Tells the display-floor store that a contact's entry was changed in place,
   * when the store asks to be told (`touch`); a plain Map is not.
   * @param {string} icao24
   */
  function _noteFloorState(icao24) {
    flightState._displayFloorState.touch?.(icao24);
  }

  /**
   * Adds the cells each grounded contact's DISPLAY is about to render over to
   * this poll's floor warm/sample batch.
   *
   * The poll loop otherwise collects FIX cells only, so the clamp above has data
   * exactly where the contact ISN'T. A contact taxiing at 10 m/s crosses a
   * ~111 m cell every ~11 s while the batch runs once per 30 s poll, so it stays
   * permanently ahead of its own floor data (the "taxiing cache" failure mode, at
   * cell granularity) and the clamp silently passes.
   *
   * The corridor therefore follows the direction the display is actually MOVING,
   * which is not always toward the fix:
   *  - INTERPOLATING between two fixes — the display is walking to the newest
   *    fix, so that fix is the endpoint (exact, no projection error).
   *  - EXTRAPOLATING — coasting past the newest fix on a stale feed, or the
   *    pre-history warm-up — the display travels along its course AWAY from that
   *    fix. Aiming at the fix here warms the BACKTRAIL while the contact stays
   *    one sampling cycle ahead and buried, so the endpoint is the position its
   *    own kinematics put it at two poll intervals from now.
   *
   * Runs EVERY poll, warm cells included, for the same reason the fix cells do:
   * `warmGroundFloor` skips cells that already have a real DEM, but the mesh
   * sampler needs to see a cell again AFTER its DEM prior lands, since a sample
   * without that prior is rejected. Offering a cell once would leave it DEM-only
   * for the session — at fields where the photogrammetric mesh sits well above
   * bare earth that is still metres of burial.
   *
   * Budgeting is need-ranked and dedupe-first: cells this poll already collected
   * cost NOTHING (a parked contact's corridor is its own fix cell, so it never
   * competes), candidates are ordered by how many of their cells are actually
   * cold, and each takes at most DISPLAY_CORRIDOR_FAIR_SHARE before anyone takes
   * seconds. Insertion-order spending starved the contacts that needed it most.
   *
   * Purely additive to the existing batch: same fire-and-forget DEM resolve, same
   * one-shot DEM-validated mesh sampler. No latch, no heal.
   *
   * @param {Array<{lat: number, lon: number}>} out - This poll's warm points.
   * @param {number|null} viewerLat @param {number|null} viewerLon - Viewer subpoint.
   * @param {number} [viewerHeightKm] - The camera's height: from high up no floor shows.
   */

  function _collectDisplayCorridorCells(
    out,
    viewerLat,
    viewerLon,
    viewerHeightKm = 0,
  ) {
    if (viewerLat == null || viewerLon == null) return;
    // Cells the poll already collected (grounded + low-airborne fix cells).
    const seen = new Set();
    for (const p of out) {
      const c = coarseFloorCoord(p.lat, p.lon);
      seen.add(`${c.lat},${c.lon}`);
    }

    const candidates = [];
    // forEach: no entry is made per record.
    flightState.records.data.forEach((info, icao24) => {
      if (!info?.onGround) return;
      // T7: a contact whose 3D model is the visual never reads a display floor.
      if (parts.rendering._modelOwnsVisual(icao24)) return;
      if (!Number.isFinite(info.rawLat) || !Number.isFinite(info.rawLon))
        return;
      // Within the corridor radius along the ground, and near enough the
      // camera, its height counted, for the floor to show (floorNearEye).
      if (
        approxDistanceKm(viewerLat, viewerLon, info.rawLat, info.rawLon) >
          DISPLAY_CORRIDOR_RADIUS_KM ||
        !floorNearEye(
          viewerLat,
          viewerLon,
          viewerHeightKm,
          info.rawLat,
          info.rawLon,
        )
      )
        return;
      const dr = _deadReckon(icao24, flightState._scratchCorridorPos);
      if (!dr) return;
      // Read the sibling scratches IMMEDIATELY, before any other _deadReckon call.
      const extrapolating = flightState._drExtrapolating;
      const speedMps = Number.isFinite(flightState._drSpeedMps)
        ? flightState._drSpeedMps
        : info.velocity || 0;
      const courseDeg =
        flightState._drCourseDeg != null
          ? flightState._drCourseDeg
          : info.true_track || 0;
      const c = toLonLatH(dr);
      if (!c) return;
      const lat = c.lat;
      const lon = c.lon;
      const cells = corridorFloorCells(
        corridorPathLatLon({
          extrapolating,
          displayLat: lat,
          displayLon: lon,
          courseDeg,
          speedMps,
          // Same turn the dead-reckon integrates — a sustained-turn taxi leaves a
          // straight tangent within a few hundred metres.
          turnRateDps: info.turnRateDps || 0,
          fixLat: info.rawLat,
          fixLon: info.rawLon,
          lookaheadSec: DISPLAY_CORRIDOR_LOOKAHEAD_SEC,
        }),
      );
      let cold = 0;
      for (const cell of cells) {
        if (cachedGroundFloor(cell.lat, cell.lon) == null) cold += 1;
      }
      candidates.push({ cells, cold, speedMps });
    });
    flightState._corridorEpoch += 1;
    for (const cell of allocateCorridorCells(
      candidates,
      seen,
      DISPLAY_CORRIDOR_CELL_BUDGET,
      DISPLAY_CORRIDOR_FAIR_SHARE,
      flightState._corridorEpoch,
    )) {
      out.push(cell);
    }
  }
  return {
    _refloorStaleGroundedContacts,
    _deadReckon,
    _displayTimeAt: julianFromEpochMs,
    _fixEpochMs: fixEpochMs,
    _historyFix: historyFix,
    _motionRegime,
    _signalLost,
    _lastReportEpochMs,
    _extrapolateFix,
    _isTrackWarmingUp,
    _trackedFocusSizePx,
    _trackedDisplayPosition,
    _trackedDisplayCached,
    _trackedPlaced,
    _trackedPlacedPast,
    _trackedVisualCached,
    _trackedModelCenterWorld,
    _trackedModelEnvelopeM,
    _trackedTrailCached,
    _trackedDisplayCourse,
    _resetTrackedDisplay,
    _heldDisplayFloorM,
    _retireDisplayFloorState,
    _floorGroundedDisplayPosition,
    _collectDisplayCorridorCells,
  };
}
