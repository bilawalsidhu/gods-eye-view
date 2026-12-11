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
 * speed, so a moving thing the camera is not following stays in view a
 * while, and never closer than its follow minimum. About 2 km for an
 * airliner at cruise, 76 km for a satellite in low orbit.
 * @param {{minRangeM?: number, speedMps?: number}} anchor
 * @returns {number} Metres.
 */
export function anchoredStandoffM({ minRangeM, speedMps } = {}) {
  const floor = Math.max(
    MIN_STANDOFF_M,
    Number.isFinite(minRangeM) ? minRangeM : 0,
  );
  const moving = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  return Math.min(MAX_STANDOFF_M, Math.max(floor, moving * STANDOFF_SECONDS));
}

/**
 * The distance a Cesium wheel step would cover, as Cesium's own zoom works
 * it out (`CameraEventAggregator` turns the delta into a 7.5°-per-unit arc
 * of screen travel, `ScreenSpaceCameraController` zooms `zoomFactor` times
 * the distance left per screen height of travel), so an anchored notch
 * feels like any other, toward a stand-off instead of the surface.
 * Never past the stand-off: the step eases to a stop there.
 * @param {{distanceM: number, standoffM: number, wheelDelta: number,
 *   zoomFactor: number, heightPx: number}} step `wheelDelta` is Cesium's
 *   (positive zooms in).
 * @returns {number} The distance to the thing after the step, metres.
 */
export function anchoredZoomDistanceM({
  distanceM,
  standoffM,
  wheelDelta,
  zoomFactor,
  heightPx,
}) {
  if (!(distanceM > standoffM) || !(wheelDelta > 0) || !(heightPx > 0))
    return distanceM;
  const travelPx = 7.5 * ((wheelDelta * Math.PI) / 180);
  const fraction = Math.min(
    0.9,
    ((zoomFactor > 0 ? zoomFactor : 5) * travelPx) / heightPx,
  );
  return distanceM - (distanceM - standoffM) * fraction;
}

/**
 * The eye after an anchored step: moved along its ray to `target`, so the
 * target keeps its pixel while the view turns nowhere.
 * @param {{x: number, y: number, z: number}} eye ECEF.
 * @param {{x: number, y: number, z: number}} target ECEF.
 * @param {number} nextDistanceM From `anchoredZoomDistanceM`.
 * @returns {{x: number, y: number, z: number}}
 */
export function anchoredEye(eye, target, nextDistanceM) {
  const d = distance(eye, target);
  if (!(d > 0) || !(nextDistanceM < d)) return { x: eye.x, y: eye.y, z: eye.z };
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
