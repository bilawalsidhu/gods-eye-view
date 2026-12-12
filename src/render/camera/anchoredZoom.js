/**
 * @module render/camera/anchoredZoom
 * @description Wheel zoom on the selected thing, shared by every renderer.
 *
 * A wheel zoom heads for the surface under the cursor. Drawn icons are not
 * in the depth pass, so with the cursor on a plane at cruise altitude the
 * eye dives toward the ground 12 km under it: the plane slides away from
 * the cursor by parallax and, once the eye is level with it, sits above the
 * top of the screen. With the cursor on the selected thing, the
 * zoom heads for the thing instead: the eye moves along its ray to the thing,
 * so the thing stays on the same pixel, and stops `anchoredStandoffM` short
 * of it. Everywhere else the wheel zooms as it always has.
 */
import { add, distance, normalize, scale, sub } from '../../geo/index.js';

/** How near the cursor (CSS px) the selected thing's drawn point must be. */
export const ANCHOR_RADIUS_PX = 48;

/** Wheel events closer together than this (ms) are one gesture. */
export const ANCHOR_GESTURE_GAP_MS = 200;

/** Seconds of the thing's own motion the stand-off leaves in view. */
const STANDOFF_SECONDS = 10;
const MIN_STANDOFF_M = 150;
const MAX_STANDOFF_M = 100_000;

/**
 * How far short of the thing an anchored zoom stops: ten seconds of its
 * speed (at most 100 km), so a moving thing the camera is not following
 * stays in view a while, and never closer than its follow minimum, however
 * large. About 2 km for an airliner at cruise, 76 km for a satellite in low
 * orbit.
 * @param {{minRangeM?: number, speedMps?: number}} anchor
 * @returns {number} Metres.
 */
export function anchoredStandoffM({ minRangeM, speedMps } = {}) {
  const moving = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  return Math.max(
    MIN_STANDOFF_M,
    Number.isFinite(minRangeM) ? minRangeM : 0,
    Math.min(MAX_STANDOFF_M, moving * STANDOFF_SECONDS),
  );
}

/**
 * Cesium's screen travel for a wheel delta, CSS px (`CameraEventAggregator`
 * turns each wheel event into a 7.5°-per-unit arc). Positive zooms in.
 * @param {number} wheelDelta From `cesiumWheelDelta`.
 * @returns {number}
 */
export function cesiumWheelArcPx(wheelDelta) {
  return Number.isFinite(wheelDelta) ? 7.5 * ((wheelDelta * Math.PI) / 180) : 0;
}

/**
 * The screen travel Cesium's zoom inertia replays on a frame `seconds` after
 * a wheel event of `arcPx` (`ScreenSpaceCameraController`'s
 * `maintainInertia`: half the event's travel, decaying as
 * `exp(-(1 - inertiaZoom) * 25 * t)`, until under half a pixel). Zero once
 * it has died out, and always with `inertiaZoom` at 1 or more (no inertia).
 * @param {number} arcPx The event's travel (`cesiumWheelArcPx`).
 * @param {number} seconds Since the event.
 * @param {number} inertiaZoom The controller's.
 * @returns {number} Signed px, like `arcPx`.
 */
export function cesiumZoomCoastPx(arcPx, seconds, inertiaZoom) {
  if (!(inertiaZoom < 1) || !(seconds >= 0) || !Number.isFinite(arcPx))
    return 0;
  const coast = 0.5 * arcPx * Math.exp(-(1 - inertiaZoom) * 25 * seconds);
  return Math.abs(coast) < 0.5 ? 0 : coast;
}

/**
 * The distance to the thing after one frame of zoom with `arcPx` of screen
 * travel, as Cesium's own zoom works it out (`ScreenSpaceCameraController`
 * moves `zoomFactor` times the distance left per screen height of travel,
 * the travel capped at `maximumMovementRatio` of the screen), so an anchored
 * zoom feels like any other: inward toward a stand-off instead of the
 * surface, never past it; outward away from the thing.
 * @param {{distanceM: number, standoffM: number, arcPx: number,
 *   zoomFactor?: number, heightPx: number, maximumMovementRatio?: number}} step
 *   `arcPx` from `cesiumWheelArcPx` or `cesiumZoomCoastPx` (positive zooms in).
 * @returns {number} The distance to the thing after the step, metres.
 */
export function anchoredZoomDistanceM({
  distanceM,
  standoffM,
  arcPx,
  zoomFactor,
  heightPx,
  maximumMovementRatio,
}) {
  if (!(distanceM > 0) || !(heightPx > 0) || !Number.isFinite(arcPx) || !arcPx)
    return distanceM;
  const factor = zoomFactor > 0 ? zoomFactor : 5;
  const cap = maximumMovementRatio > 0 ? maximumMovementRatio : 0.1;
  const ratio = Math.min(arcPx / heightPx, cap);
  if (ratio > 0) {
    if (!(distanceM > standoffM)) return distanceM;
    return distanceM - (distanceM - standoffM) * Math.min(0.9, factor * ratio);
  }
  return distanceM + distanceM * Math.min(1, -factor * ratio);
}

/**
 * The eye after an anchored step: moved along its ray to `target`, toward
 * it or away, so the target keeps its pixel while the view turns nowhere.
 * @param {{x: number, y: number, z: number}} eye ECEF.
 * @param {{x: number, y: number, z: number}} target ECEF.
 * @param {number} nextDistanceM From `anchoredZoomDistanceM`.
 * @returns {{x: number, y: number, z: number}}
 */
export function anchoredEye(eye, target, nextDistanceM) {
  const d = distance(eye, target);
  if (!(d > 0) || !(nextDistanceM > 0) || !Number.isFinite(nextDistanceM))
    return { x: eye.x, y: eye.y, z: eye.z };
  return add(eye, scale(normalize(sub(target, eye)), d - nextDistanceM));
}

/**
 * Cesium's wheel delta for a DOM wheel event (`ScreenSpaceEventHandler`):
 * pixels as they are, lines as 40 px, pages as 120 px, sign flipped so a
 * positive delta zooms in.
 * @param {{deltaY: number, deltaMode: number}} event
 * @returns {number}
 */
export function cesiumWheelDelta(event) {
  const dy = Number(event?.deltaY);
  if (!Number.isFinite(dy)) return 0;
  if (event.deltaMode === 1) return -dy * 40;
  if (event.deltaMode === 2) return -dy * 120;
  return -dy;
}

/**
 * Whether a wheel gesture starting with the cursor at `cursor` zooms on the
 * selected thing drawn at `screen`: in front of the eye, and within
 * `ANCHOR_RADIUS_PX` of the cursor.
 * @param {{x: number, y: number}|null} screen The thing's drawn point.
 * @param {{x: number, y: number}} cursor
 * @param {boolean} inFront
 * @returns {boolean}
 */
export function cursorOnAnchor(screen, cursor, inFront) {
  if (!inFront || !screen || !Number.isFinite(screen.x)) return false;
  return (
    Math.hypot(screen.x - cursor.x, screen.y - cursor.y) <= ANCHOR_RADIUS_PX
  );
}
