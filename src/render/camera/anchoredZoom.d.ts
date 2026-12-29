/**
 * Wheel zoom on the selected thing, shared by every renderer
 * (`anchoredZoom.js`): when a gesture anchors, how far short of the thing it
 * stops, and the steps it moves the eye by.
 */

interface Point {
  x: number;
  y: number;
  z: number;
}

export {};

/** How near the cursor (CSS px) the selected thing's drawn point must be. */
export const ANCHOR_RADIUS_PX: number;
/** Wheel events closer together than this (ms) are one gesture. */
export const ANCHOR_GESTURE_GAP_MS: number;

/** How far short of the thing an anchored zoom stops, metres. */
export function anchoredStandoffM(anchor?: {
  minRangeM?: number;
  speedMps?: number;
}): number;

/** Cesium's screen travel for a wheel delta, CSS px; positive zooms in. */
export function cesiumWheelArcPx(wheelDelta: number): number;

/** The travel Cesium's zoom inertia replays `seconds` after a wheel event. */
export function cesiumZoomCoastPx(
  arcPx: number,
  seconds: number,
  inertiaZoom: number,
): number;

/** The distance to the thing after one frame of zoom, metres. */
export function anchoredZoomDistanceM(step: {
  distanceM: number;
  standoffM: number;
  arcPx: number;
  zoomFactor?: number;
  heightPx: number;
  maximumMovementRatio?: number;
}): number;

/** The eye moved along its ray to `target`, `nextDistanceM` from it. */
export function anchoredEye(
  eye: Point,
  target: Point,
  nextDistanceM: number,
): Point;

/** Cesium's wheel delta for a DOM wheel event; positive zooms in. */
export function cesiumWheelDelta(event?: {
  deltaY?: number;
  deltaMode?: number;
}): number;

/** Whether a gesture with the cursor at `cursor` zooms on the thing drawn at `screen`. */
export function cursorOnAnchor(
  screen: { x: number; y: number } | null,
  cursor: { x: number; y: number },
  inFront: boolean,
): boolean;
