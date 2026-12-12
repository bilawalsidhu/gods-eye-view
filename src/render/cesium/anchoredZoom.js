/**
 * @module render/cesium/anchoredZoom
 * @description The Cesium camera port's `controls.zoomAnchor`: a wheel zoom
 * that starts with the cursor on the selected thing heads for the thing, not
 * for the surface under it (`render/camera/anchoredZoom.js`).
 *
 * It listens on the canvas in the capture phase, so it sees each wheel event
 * (a trackpad pinch arrives as the pinch relay's own Ctrl+wheel there) before
 * Cesium's handler, and in the window's capture phase, so it knows which
 * wheel events inside the viewer are still on their way (a pinch's stopped
 * original included) when a camera command comes. A gesture's first event
 * with travel while the camera is free decides it: a zoom-in with the cursor
 * on the selected thing anchors the gesture until the wheel rests, on the
 * thing it started on (already inside its stop, the gesture holds there);
 * one that starts zooming out stays Cesium's. A camera command that is not
 * the wheel's own ends the gesture's moves.
 *
 * It stops no wheel event on its way, so whatever watches for the user's
 * camera input sees it as it would any wheel. For an anchored
 * gesture only Cesium's own wheel zoom is held: the controller's
 * `zoomEventTypes` reads without its wheel bindings until the gesture and
 * its coast are over (what is set meanwhile is kept, and read back by
 * `configuredZoomEventTypes`), the coasts the controller was running stop,
 * and it forgets the wheel events it saw before it takes the wheel back, so
 * it never coasts on them. Meanwhile the gesture moves the eye as Cesium's
 * zoom would (each frame the last event's travel, else its coast, with
 * Cesium's step, movement cap and zoom inertia), along the ray to the thing,
 * and never farther out than where the gesture started (or than the stop,
 * when it started inside it).
 *
 * It zooms only where Cesium's own wheel zoom would (the controller's wheel
 * bindings, modifier keys included), only in 3D, never on a thing the Earth
 * hides, and, while collision is on, stops a step short of the surface where
 * the eye would end (the surface's height asked for there, as Cesium's own
 * collision asks for it under the eye).
 */
import * as Cesium from 'cesium';
import {
  ANCHOR_GESTURE_GAP_MS,
  anchoredEye,
  anchoredStandoffM,
  anchoredZoomDistanceM,
  cesiumWheelArcPx,
  cesiumWheelDelta,
  cesiumZoomCoastPx,
  cursorOnAnchor,
} from '../camera/anchoredZoom.js';
import {
  forgetWheelMovements,
  stopCameraCoasts,
  surfaceHeight,
} from './internals.js';

const scratchTarget = new Cesium.Cartesian3();
const scratchToTarget = new Cesium.Cartesian3();
const scratchScreen = new Cesium.Cartesian2();
const scratchMoved = new Cesium.Cartesian3();
const scratchCarto = new Cesium.Cartographic();
const scratchEyeCarto = new Cesium.Cartographic();
const scratchGoal = new Cesium.Cartesian3();

/**
 * Halvings that find where a step comes down to its floor: heights only, no
 * ground asked for, to a centimetre on a step of up to about 170 km.
 */
const FLOOR_HALVINGS = 24;
/** Tries at that point, each asking for the ground under the last one. */
const FLOOR_TRIES = 3;

/** Cesium's modifier for a DOM event, as `ScreenSpaceEventHandler` reads it. */
function wheelModifier(event) {
  if (event.shiftKey) return Cesium.KeyboardEventModifier.SHIFT;
  if (event.ctrlKey) return Cesium.KeyboardEventModifier.CTRL;
  if (event.altKey) return Cesium.KeyboardEventModifier.ALT;
  return undefined;
}

/** A controller's event types as a list, as Cesium reads them. */
const bindingList = (types) =>
  Array.isArray(types) ? types : types == null ? [] : [types];

/** A binding's event type: a bare type, or `{eventType, modifier}`. */
const bindingType = (binding) => binding?.eventType ?? binding;

/** Controllers whose wheel zoom is held: what their bindings are set to. */
const heldBindings = new WeakMap();

/**
 * The controller's zoom bindings as they are set: while an anchored gesture
 * holds its wheel zoom, `zoomEventTypes` reads without the wheel bindings,
 * and this reads what is set all the same (`cameraControls.js`'
 * `zoomInputs`).
 * @param {object} controller ScreenSpaceCameraController.
 * @returns {*}
 */
export function configuredZoomEventTypes(controller) {
  const held = heldBindings.get(controller);
  return held ? held.configured : controller.zoomEventTypes;
}

/**
 * Hold the controller's wheel zoom: `zoomEventTypes` reads without its wheel
 * bindings, and what is written to it meanwhile is kept for after.
 * @param {object} controller
 * @returns {(() => void)|null} Give it back; null where the bindings cannot
 *   be held (not a plain property).
 */
function holdWheelZoom(controller, onSet) {
  if (heldBindings.has(controller)) return null;
  const own = Object.getOwnPropertyDescriptor(controller, 'zoomEventTypes');
  if (!own?.configurable || !('value' in own)) return null;
  const held = { configured: own.value, effective: null };
  const apply = () => {
    held.effective = bindingList(held.configured).filter(
      (binding) => bindingType(binding) !== Cesium.CameraEventType.WHEEL,
    );
  };
  apply();
  Object.defineProperty(controller, 'zoomEventTypes', {
    configurable: true,
    enumerable: own.enumerable,
    get: () => held.effective,
    set(value) {
      held.configured = value;
      apply();
      onSet?.(value);
    },
  });
  heldBindings.set(controller, held);
  return () => {
    heldBindings.delete(controller);
    Object.defineProperty(controller, 'zoomEventTypes', {
      ...own,
      value: held.configured,
    });
  };
}

/**
 * Whether `zoomEventTypes` zooms on this wheel event: a WHEEL binding,
 * bare or `{eventType}`, with no modifier held, or a WHEEL binding with the
 * modifier held.
 * @param {*} zoomEventTypes The controller's.
 * @param {WheelEvent} event
 */
export function wheelZooms(zoomEventTypes, event) {
  const modifier = wheelModifier(event);
  const WHEEL = Cesium.CameraEventType.WHEEL;
  return bindingList(zoomEventTypes).some(
    (binding) =>
      bindingType(binding) === WHEEL && binding?.modifier === modifier,
  );
}

/**
 * Install the anchored wheel zoom on `widget`'s canvas.
 * @param {{canvas: HTMLCanvasElement, camera: object, scene: object,
 *   trackedEntity?: object}} widget A Cesium Viewer or CesiumWidget.
 * @param {{anchor: () => ({position: {x: number, y: number, z: number},
 *   key?: string, minRangeM?: number, speedMps?: number}|null),
 *   controller: object,
 *   subscribeCameraHandoff?: (listener: () => void) => () => void,
 *   now?: () => number, project?: Function}} options
 *   `anchor` answers the selected thing, or null when nothing selected can
 *   be zoomed on; `subscribeCameraHandoff` tells of each camera command (the
 *   camera port's `onCommand`); `project` puts a world point on the canvas
 *   (Cesium's own by default).
 * @returns {() => void} Uninstall.
 */
export function installAnchoredZoom(
  widget,
  {
    anchor,
    controller,
    subscribeCameraHandoff,
    now = () => performance.now(),
    project = (scene, target, out) =>
      Cesium.SceneTransforms.worldToWindowCoordinates(scene, target, out),
  },
) {
  const { canvas, camera, scene } = widget;
  const ellipsoid = scene.globe?.ellipsoid ?? Cesium.Ellipsoid.WGS84;
  // Cesium's horizon test: false for a point the Earth hides from the eye.
  const occluder = new Cesium.EllipsoidalOccluder(
    ellipsoid,
    Cesium.Cartesian3.ZERO,
  );
  const visible = (eye, target) => {
    occluder.cameraPosition = eye;
    return occluder.isPointVisible(target);
  };
  // The ground at `carto`: 3D tiles and terrain, as Cesium's collision
  // finds them (the shown globe and collidable tilesets), else the
  // ellipsoid. A scene without that lookup reads its shown globe.
  const groundAt = (carto) => {
    const height =
      typeof scene.getHeight === 'function'
        ? surfaceHeight(scene, carto, Cesium.HeightReference.CLAMP_TO_GROUND)
        : scene.globe?.show !== false
          ? scene.globe?.getHeight?.(carto)
          : undefined;
    return Number.isFinite(height) ? height : 0;
  };
  const collides = () => controller.enableCollisionDetection !== false;
  const clearance = () => Math.max(1, controller.minimumZoomDistance || 0);
  // The lowest the eye may be at `carto`: the controller's minimum zoom
  // distance above the ground, as Cesium's own collision keeps it.
  const floorAt = (carto) => groundAt(carto) + clearance();
  // Height over the ellipsoid of the point `t` along `from`→`to`, into `out`.
  const heightAlong = (from, to, t, out) => {
    Cesium.Cartesian3.lerp(from, to, t, out);
    return (
      Cesium.Cartographic.fromCartesian(out, ellipsoid, scratchCarto)?.height ??
      Number.NaN
    );
  };
  // Whether the eye may be at `point` (anywhere with collision off).
  const floorOk = (point) => {
    if (!collides()) return true;
    const carto = Cesium.Cartographic.fromCartesian(
      point,
      ellipsoid,
      scratchCarto,
    );
    return Boolean(carto) && carto.height >= floorAt(carto);
  };
  // Whether the camera is free for a wheel zoom on the world.
  const cameraFree = () =>
    controller.enableInputs !== false &&
    controller.enableZoom !== false &&
    !widget.trackedEntity &&
    scene.mode === Cesium.SceneMode.SCENE3D &&
    Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY);

  // The gesture under way: when its last event came, whether its first
  // zoom-in has decided it, the thing it is anchored on (its `key`), how far
  // the eye was from it at the start, or the stop when inside it (no zoom out
  // goes farther), and whether the thing has been let go or replaced since
  // (the rest of the gesture then moves nothing).
  let lastEventMs = -Infinity;
  let decided = false;
  let anchored = false;
  let anchorKey;
  let startDistanceM = Infinity;
  let lost = false;
  // The last event's travel, waiting for the next frame, and the coast of
  // the last event applied: its travel and when it came. Cesium too moves
  // with the last wheel event of a frame, and coasts from its time.
  let pending = null;
  let coast = null;
  // The wheel events still on their way through their listeners: those
  // that reached the canvas, and those they were sent from inside (the
  // pinch relay stops the original and sends its own wheel to the canvas).
  // While one is (its `eventPhase`, none once its dispatch is over, stopped
  // or not), camera commands are theirs (the app ends its own camera motions
  // on any wheel), not a command that takes the camera. A wheel some other
  // listener takes before the canvas (a rail stepping its panel) is not.
  const wheels = [];
  // The wheel events met in the window's capture phase, inside the viewer.
  const met = [];
  const viewer = widget.container ?? canvas;
  const prune = (list) => {
    let kept = 0;
    for (const w of list) if (w.eventPhase > 0) list[kept++] = w;
    list.length = kept;
  };
  const meetWheel = (event) => {
    const target = event.target;
    // Only nodes can be inside the viewer (a wheel sent on the window is not).
    if (
      typeof viewer.contains === 'function' &&
      !(typeof target?.nodeType === 'number' && viewer.contains(target))
    )
      return;
    prune(met);
    if (!met.includes(event)) met.push(event);
  };
  const noteWheel = (event) => {
    prune(wheels);
    prune(met);
    for (const w of met) if (!wheels.includes(w)) wheels.push(w);
    if (!wheels.includes(event)) wheels.push(event);
  };
  const inWheel = () => wheels.some((w) => w.eventPhase > 0);
  // The keys of the gesture's last wheel event, kept after its coast.
  let lastKeys = null;
  let giveBack = null;
  let removeFrame = null;

  /** The selected thing, when it can be zoomed on from `eye`. */
  const resolve = (eye) => {
    let found = null;
    try {
      found = anchor();
    } catch {
      return null;
    }
    const p = found?.position;
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    const target = Cesium.Cartesian3.fromElements(p.x, p.y, p.z, scratchTarget);
    // A thing behind the Earth is never zoomed on, even when it projects
    // under the cursor.
    if (!visible(eye, target)) return null;
    return { ...found, target };
  };

  /**
   * Move the eye along its ray to `found` (the thing, as `resolve` gave it
   * this frame), by `arcPx` of travel.
   */
  const step = (found, arcPx) => {
    if (!arcPx || !cameraFree()) return;
    const eye = camera.positionWC;
    const toTarget = Cesium.Cartesian3.subtract(
      found.target,
      eye,
      scratchToTarget,
    );
    const distanceM = Cesium.Cartesian3.magnitude(toTarget);
    const stepped = anchoredZoomDistanceM({
      distanceM,
      standoffM: anchoredStandoffM(found),
      arcPx,
      zoomFactor: controller.zoomFactor,
      heightPx: canvas.clientHeight,
      maximumMovementRatio: controller.maximumMovementRatio,
    });
    // Back along the ray no farther than where the gesture started, or the
    // stop when it started inside it (or than the eye already is, when the
    // thing has drawn away meanwhile).
    const next =
      stepped > distanceM
        ? Math.min(stepped, Math.max(startDistanceM, distanceM))
        : stepped;
    if (!(next !== distanceM)) return;
    const moved = anchoredEye(eye, found.target, next);
    const to = Cesium.Cartesian3.fromElements(
      moved.x,
      moved.y,
      moved.z,
      scratchMoved,
    );
    // Never under the surface: a step that would end there stops short,
    // where it comes down to the floor (found along the step, the Earth's
    // curve included), checked against the ground under where it stops.
    if (collides()) {
      const end = Cesium.Cartographic.fromCartesian(
        to,
        ellipsoid,
        scratchCarto,
      );
      if (!end) return;
      let floor = floorAt(end);
      if (end.height < floor) {
        const fromHeight = Cesium.Cartographic.fromCartesian(
          eye,
          ellipsoid,
          scratchEyeCarto,
        )?.height;
        const goal = Cesium.Cartesian3.clone(to, scratchGoal);
        let stopped = false;
        for (let tries = 0; tries < FLOOR_TRIES && !stopped; tries++) {
          // A centimetre over it, so rounding never leaves the eye under.
          const aim = floor + 0.01;
          if (!(fromHeight > aim)) return;
          // The farthest point along the step still over the aim.
          let lo = 0;
          let hi = 1;
          for (let i = 0; i < FLOOR_HALVINGS; i++) {
            const mid = (lo + hi) / 2;
            if (heightAlong(eye, goal, mid, to) >= aim) lo = mid;
            else hi = mid;
          }
          if (!(lo > 0)) return;
          const at = heightAlong(eye, goal, lo, to);
          const there = Cesium.Cartographic.fromCartesian(
            to,
            ellipsoid,
            scratchCarto,
          );
          if (!there) return;
          floor = floorAt(there);
          stopped = at >= floor;
        }
        if (!stopped) return;
      }
    }
    camera.position = Cesium.Cartesian3.clone(to, camera.position);
  };

  // Once a frame while a gesture is anchored: the travel of the last event
  // since the last frame, else that event's coast, as Cesium's own zoom
  // moves on the frame after a wheel event and coasts on the ones after
  // that. Cesium's wheel zoom comes back once the wheel has rested and the
  // coast has died out.
  const frame = () => {
    const at = now();
    // The thing the gesture started on, still there and ahead of the eye:
    // once it is let go, replaced by another selection, set behind the Earth
    // or behind the eye, or a camera command has moved the eye, the rest of
    // the gesture moves nothing.
    const found = lost ? null : resolve(camera.positionWC);
    if (
      !found ||
      found.key !== anchorKey ||
      !(
        Cesium.Cartesian3.dot(
          Cesium.Cartesian3.subtract(
            found.target,
            camera.positionWC,
            scratchToTarget,
          ),
          camera.directionWC,
        ) > 0
      )
    )
      lost = true;
    // Nor does one whose wheel binding has been taken out meanwhile, even if
    // it comes back.
    if (lastKeys && !wheelZooms(configuredZoomEventTypes(controller), lastKeys))
      lost = true;
    if (lost) {
      pending = null;
      coast = null;
    }
    if (pending) {
      coast = pending;
      pending = null;
      step(found, coast.arcPx);
    } else if (coast) {
      const travel = cesiumZoomCoastPx(
        coast.arcPx,
        (at - coast.atMs) / 1000,
        controller.inertiaZoom,
      );
      if (travel) step(found, travel);
      else coast = null;
    }
    if (!pending && !coast && at - lastEventMs > ANCHOR_GESTURE_GAP_MS) {
      end();
      return;
    }
    scene.requestRender?.();
  };
  // The gesture over: Cesium gets the wheel back, without the anchored
  // events to coast on.
  const end = () => {
    anchored = false;
    lastKeys = null;
    pending = null;
    coast = null;
    removeFrame?.();
    removeFrame = null;
    if (giveBack) {
      forgetWheelMovements(controller, Cesium.CameraEventType.WHEEL);
      giveBack();
      giveBack = null;
    }
  };

  /** Whether a gesture starting with `event` zooms on the selected thing. */
  const startsOnAnchor = (event) => {
    if (!cameraFree()) return null;
    const eye = camera.positionWC;
    if (!floorOk(eye)) return null;
    const found = resolve(eye);
    if (!found) return null;
    const toTarget = Cesium.Cartesian3.subtract(
      found.target,
      eye,
      scratchToTarget,
    );
    // Within the stop distance too: the gesture is the anchor's, and holds
    // there rather than diving past it.
    const distanceM = Cesium.Cartesian3.magnitude(toTarget);
    if (!(Cesium.Cartesian3.dot(toTarget, camera.directionWC) > 0)) return null;
    const screen = project(scene, found.target, scratchScreen);
    const rect = canvas.getBoundingClientRect();
    const cursor = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
    return cursorOnAnchor(screen, cursor, true)
      ? { ...found, distanceM }
      : null;
  };

  // A wheel event's travel, when it came, and the keys held (whose binding
  // it zooms with).
  const wheelStep = (event, delta, at) => ({
    arcPx: cesiumWheelArcPx(delta),
    atMs: at,
    keys: {
      shiftKey: Boolean(event.shiftKey),
      ctrlKey: Boolean(event.ctrlKey),
      altKey: Boolean(event.altKey),
    },
  });

  const onWheel = (event) => {
    const at = now();
    noteWheel(event);
    if (at - lastEventMs > ANCHOR_GESTURE_GAP_MS) {
      // A new gesture, decided afresh: one that comes while the last
      // anchored one still coasts ends that coast.
      if (anchored) end();
      decided = false;
    }
    lastEventMs = at;
    if (!wheelZooms(configuredZoomEventTypes(controller), event)) return;
    const delta = cesiumWheelDelta(event);
    if (anchored) {
      // The rest of an anchored gesture is the anchor's, either way: a pinch
      // that turns back moves the eye back along the same ray.
      // An event without travel replaces the last one too, as in Cesium.
      event.preventDefault();
      pending = wheelStep(event, delta, at);
      lastKeys = pending.keys;
      scene.requestRender?.();
      return;
    }
    // Events without travel decide nothing, nor do events while the camera
    // is not free (a flight to a clicked thing still under way): the first
    // one after decides. A gesture that starts zooming out is Cesium's.
    if (decided || !delta || !cameraFree()) return;
    decided = true;
    if (delta < 0) return;
    const found = startsOnAnchor(event);
    if (!found) return;
    // Cesium's wheel zoom, and every coast it was running, stop here; the
    // anchored zoom moves from the next frame.
    giveBack = holdWheelZoom(controller, (bindings) => {
      // Bindings that no longer zoom on the gesture's wheel end its moves,
      // even if the wheel comes back before the next frame.
      if (lastKeys && !wheelZooms(bindings, lastKeys)) lost = true;
    });
    if (!giveBack) return;
    stopCameraCoasts(controller);
    anchored = true;
    anchorKey = found.key;
    // A gesture that starts inside the stop may back out to it.
    startDistanceM = Math.max(found.distanceM, anchoredStandoffM(found));
    lost = false;
    event.preventDefault();
    pending = wheelStep(event, delta, at);
    lastKeys = pending.keys;
    coast = null;
    removeFrame = scene.preRender.addEventListener(frame);
    scene.requestRender?.();
  };

  canvas.addEventListener('wheel', onWheel, { capture: true, passive: false });
  const view = canvas.ownerDocument?.defaultView;
  view?.addEventListener?.('wheel', meetWheel, {
    capture: true,
    passive: true,
  });
  // A camera command (a view set, a flight, a follow) takes the camera: the
  // rest of an anchored gesture moves nothing, unless a wheel event is still
  // on its way through its listeners.
  const unsubscribe = subscribeCameraHandoff?.(() => {
    if (!anchored || inWheel()) return;
    lost = true;
    pending = null;
    coast = null;
  });
  return () => {
    unsubscribe?.();
    canvas.removeEventListener('wheel', onWheel, { capture: true });
    end();
    view?.removeEventListener?.('wheel', meetWheel, { capture: true });
    wheels.length = 0;
    met.length = 0;
  };
}
