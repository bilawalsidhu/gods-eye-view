/**
 * @module render/cesium/anchoredZoom
 * @description The Cesium camera port's `controls.zoomAnchor`: a wheel zoom
 * that starts with the cursor on the selected thing heads for the thing, not
 * for the surface under it (`render/camera/anchoredZoom.js`).
 *
 * It listens on the canvas in the capture phase, so it sees each wheel event
 * (a trackpad pinch arrives as the pinch relay's own Ctrl+wheel there) before
 * Cesium's handler. An event it zooms with goes no farther; any other goes on
 * to Cesium untouched. The anchor is decided on a gesture's first event and
 * kept until the wheel rests, so a swipe never switches target halfway.
 *
 * It zooms only where Cesium's own wheel zoom would (the controller's wheel
 * bindings, modifier keys included), never on a thing the Earth hides, and
 * never takes the eye under the surface while collision is on.
 */
import * as Cesium from 'cesium';
import {
  ANCHOR_GESTURE_GAP_MS,
  anchoredEye,
  anchoredStandoffM,
  anchoredZoomDistanceM,
  cesiumWheelDelta,
  cursorOnAnchor,
} from '../camera/anchoredZoom.js';

const scratchTarget = new Cesium.Cartesian3();
const scratchToTarget = new Cesium.Cartesian3();
const scratchScreen = new Cesium.Cartesian2();
const scratchMoved = new Cesium.Cartesian3();
const scratchCarto = new Cesium.Cartographic();

/** Bisection steps when a move would end under the surface. */
const FLOOR_STEPS = 12;

/** Cesium's modifier for a DOM event, as `ScreenSpaceEventHandler` reads it. */
function wheelModifier(event) {
  if (event.shiftKey) return Cesium.KeyboardEventModifier.SHIFT;
  if (event.ctrlKey) return Cesium.KeyboardEventModifier.CTRL;
  if (event.altKey) return Cesium.KeyboardEventModifier.ALT;
  return undefined;
}

/**
 * Whether the controller zooms on this wheel event: a plain WHEEL binding
 * with no modifier held, or a WHEEL binding with the modifier held.
 * @param {object} controller
 * @param {WheelEvent} event
 */
export function wheelZooms(controller, event) {
  const types = controller.zoomEventTypes;
  const bindings = Array.isArray(types) ? types : types == null ? [] : [types];
  const modifier = wheelModifier(event);
  const WHEEL = Cesium.CameraEventType.WHEEL;
  return bindings.some((binding) =>
    modifier === undefined
      ? binding === WHEEL
      : binding?.eventType === WHEEL && binding.modifier === modifier,
  );
}

/**
 * Install the anchored wheel zoom on `widget`'s canvas.
 * @param {{canvas: HTMLCanvasElement, camera: object, scene: object,
 *   trackedEntity?: object}} widget A Cesium Viewer or CesiumWidget.
 * @param {{anchor: () => ({position: {x: number, y: number, z: number},
 *   minRangeM?: number, speedMps?: number}|null), controller: object,
 *   now?: () => number, project?: Function}} options `anchor` answers the
 *   selected thing, or null when nothing selected can be zoomed on;
 *   `project` puts a world point on the canvas (Cesium's own by default).
 * @returns {() => void} Uninstall.
 */
export function installAnchoredZoom(
  widget,
  {
    anchor,
    controller,
    now = () => performance.now(),
    project = (scene, target, out) =>
      Cesium.SceneTransforms.worldToWindowCoordinates(scene, target, out),
  },
) {
  const { canvas, camera, scene } = widget;
  const ellipsoid = scene.globe?.ellipsoid ?? Cesium.Ellipsoid.WGS84;
  // Cesium's horizon test: false for a point the Earth hides from the eye.
  const visible = (eye, target) =>
    new Cesium.EllipsoidalOccluder(ellipsoid, eye).isPointVisible(target);
  // Lowest the eye may go at `point`: the controller's minimum zoom distance
  // above the ground, as Cesium's own collision keeps it. Null with
  // collision off.
  const floorOk = (point) => {
    if (controller.enableCollisionDetection === false) return true;
    const carto = Cesium.Cartographic.fromCartesian(
      point,
      ellipsoid,
      scratchCarto,
    );
    if (!carto) return false;
    const ground = scene.globe?.getHeight?.(carto);
    const clearance = Math.max(1, controller.minimumZoomDistance || 0);
    return carto.height >= (Number.isFinite(ground) ? ground : 0) + clearance;
  };
  // The gesture under way: when its last event came, and whether it zooms
  // on the selected thing.
  let lastEventMs = -Infinity;
  let anchored = false;

  const resolve = () => {
    let found = null;
    try {
      found = anchor();
    } catch {
      return null;
    }
    const p = found?.position;
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    return {
      ...found,
      target: Cesium.Cartesian3.fromElements(p.x, p.y, p.z, scratchTarget),
    };
  };

  const onWheel = (event) => {
    const at = now();
    const fresh = at - lastEventMs > ANCHOR_GESTURE_GAP_MS;
    lastEventMs = at;
    const delta = cesiumWheelDelta(event);
    if (
      !(delta > 0) ||
      !wheelZooms(controller, event) ||
      controller.enableInputs === false ||
      controller.enableZoom === false ||
      widget.trackedEntity ||
      !Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY)
    ) {
      anchored = false;
      return;
    }
    const found = resolve();
    if (!found) {
      anchored = false;
      return;
    }
    const eye = camera.positionWC;
    // A thing behind the Earth is never zoomed on, even when it projects
    // under the cursor; one that sets mid-gesture hands the wheel back.
    if (!visible(eye, found.target)) {
      anchored = false;
      return;
    }
    const toTarget = Cesium.Cartesian3.subtract(
      found.target,
      eye,
      scratchToTarget,
    );
    const distanceM = Cesium.Cartesian3.magnitude(toTarget);
    const standoffM = anchoredStandoffM(found);
    if (fresh) {
      const inFront = Cesium.Cartesian3.dot(toTarget, camera.directionWC) > 0;
      const screen = inFront
        ? project(scene, found.target, scratchScreen)
        : null;
      const rect = canvas.getBoundingClientRect();
      anchored =
        distanceM > standoffM &&
        cursorOnAnchor(
          screen,
          { x: event.clientX - rect.left, y: event.clientY - rect.top },
          inFront,
        );
    }
    if (!anchored) return;
    // Within an anchored gesture the wheel never reaches Cesium, so a swipe
    // that arrives at the stand-off stops there instead of diving past.
    event.preventDefault();
    event.stopImmediatePropagation();
    const next = anchoredZoomDistanceM({
      distanceM,
      standoffM,
      wheelDelta: delta,
      zoomFactor: controller.zoomFactor,
      heightPx: canvas.clientHeight,
    });
    if (!(next < distanceM)) return;
    const moved = anchoredEye(eye, found.target, next);
    const end = Cesium.Cartesian3.fromElements(
      moved.x,
      moved.y,
      moved.z,
      scratchMoved,
    );
    // Never under the surface: a step that would end there stops short, at
    // the farthest point along it that stays above.
    if (!floorOk(end)) {
      if (!floorOk(eye)) return;
      let lo = 0;
      let hi = 1;
      const start = Cesium.Cartesian3.clone(eye);
      const goal = Cesium.Cartesian3.clone(end);
      for (let i = 0; i < FLOOR_STEPS; i++) {
        const mid = (lo + hi) / 2;
        Cesium.Cartesian3.lerp(start, goal, mid, end);
        if (floorOk(end)) lo = mid;
        else hi = mid;
      }
      if (!(lo > 0)) return;
      Cesium.Cartesian3.lerp(start, goal, lo, end);
    }
    camera.position = Cesium.Cartesian3.clone(end);
    scene.requestRender?.();
  };

  canvas.addEventListener('wheel', onWheel, { capture: true, passive: false });
  return () => canvas.removeEventListener('wheel', onWheel, { capture: true });
}
