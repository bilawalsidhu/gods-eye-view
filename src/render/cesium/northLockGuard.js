/**
 * @module render/cesium/northLockGuard
 * @description Holds heading steady during user tilt and look gestures on
 * Cesium's own ScreenSpaceCameraController: the camera port's
 * `controls.northLocked` (`cameraControls.js`). Yields automatically to
 * flights, non-identity camera frames (`lookAt`/follow), input holds, camera
 * commands, and polar crossings (past `NORTH_LOCK_FREE_LAT`, unlocking so
 * crossing a pole never snaps back).
 */
import * as Cesium from 'cesium';
import { cameraFlightActive } from './internals.js';

/** Latitude (radians) at which user navigation yields into free polar crossings. */
export const NORTH_LOCK_FREE_LAT = Cesium.Math.toRadians(86);

const HEADING_EPSILON_RAD = 1e-5;
const MAX_CORRECTION_STEPS = 6;
const BLOCKED_NOTIFY_COOLDOWN_MS = 600;
const BLOCKED_EVENT_NAME = 'gev:north-lock-blocked';

function dispatchBlockedRotation() {
  try {
    if (
      typeof globalThis.window?.dispatchEvent === 'function' &&
      typeof globalThis.CustomEvent === 'function'
    ) {
      globalThis.window.dispatchEvent(
        new globalThis.CustomEvent(BLOCKED_EVENT_NAME),
      );
    }
  } catch {
    // Headless / test environment without DOM CustomEvent.
  }
}
const INPUT_BINDINGS = Object.values(Cesium.CameraEventType).flatMap((type) =>
  [undefined, ...Object.values(Cesium.KeyboardEventModifier)].map(
    (modifier) => ({
      type,
      modifier,
    }),
  ),
);

function matchesBinding(bindings, type, modifier) {
  if (Array.isArray(bindings))
    return bindings.some((binding) => matchesBinding(binding, type, modifier));
  return typeof bindings === 'number'
    ? bindings === type && modifier === undefined
    : bindings?.eventType === type && bindings?.modifier === modifier;
}

function readGesture(aggregator, controller) {
  let tilt = false;
  let look = false;
  let horizontal = false;
  let vertical = false;
  let zoom = false;
  let anyOther = false;
  for (const { type, modifier } of INPUT_BINDINGS) {
    if (!aggregator.isMoving(type, modifier)) continue;
    const isTilt = matchesBinding(controller.tiltEventTypes, type, modifier);
    const isLook = matchesBinding(controller.lookEventTypes, type, modifier);
    if (!isTilt && !isLook) {
      anyOther = true;
      continue;
    }
    const raw = aggregator.getMovement(type, modifier);
    if (type === Cesium.CameraEventType.PINCH) {
      const dist = raw?.distance;
      if (dist?.startPosition && dist?.endPosition) {
        const ddx = Math.abs(dist.endPosition.x - dist.startPosition.x);
        const ddy = Math.abs(dist.endPosition.y - dist.startPosition.y);
        if (ddx > 0 || ddy > 0) zoom = true;
      }
    }
    const movement =
      type === Cesium.CameraEventType.PINCH ? raw?.angleAndHeight : raw;
    if (!movement?.startPosition || !movement?.endPosition) continue;
    const dx = Math.abs(movement.endPosition.x - movement.startPosition.x);
    const dy = Math.abs(movement.endPosition.y - movement.startPosition.y);
    if (isTilt) tilt = true;
    if (isLook) look = true;
    if (dx > 0) horizontal = true;
    if (dy > 0) vertical = true;
  }
  aggregator.reset();
  return { tilt, look, horizontal, vertical, zoom, anyOther };
}

function pickCentrePivot(camera, canvas) {
  const width = canvas.clientWidth || canvas.width || 0;
  const height = canvas.clientHeight || canvas.height || 0;
  if (!(width > 0 && height > 0) || typeof camera.pickEllipsoid !== 'function')
    return null;
  try {
    return camera.pickEllipsoid(
      new Cesium.Cartesian2(width / 2, height / 2),
      Cesium.Ellipsoid.WGS84,
    );
  } catch {
    return null;
  }
}

/**
 * Orbit the camera about the surface normal through `pivot` until its ENU
 * heading matches `targetHeading`. Iterates with a damped secant gain because
 * meridian convergence between the pivot and a high-altitude eye makes a
 * single-step rotation leave several degrees of residual at high latitudes.
 */
function undoOrbitHeading(camera, pivot, targetHeading) {
  const axis = Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(
    pivot,
    new Cesium.Cartesian3(),
  );
  if (!axis) return false;
  const errorNow = () =>
    Cesium.Math.negativePiToPi(camera.heading - targetHeading);
  let err = errorNow();
  if (!Number.isFinite(err)) return false;
  let gain = 1;
  for (
    let i = 0;
    i < MAX_CORRECTION_STEPS && Math.abs(err) > HEADING_EPSILON_RAD;
    i++
  ) {
    const beforePos = Cesium.Cartesian3.clone(camera.positionWC);
    const beforeDir = Cesium.Cartesian3.clone(camera.directionWC);
    const beforeUp = Cesium.Cartesian3.clone(camera.upWC);
    const step = Cesium.Math.clamp(err / gain, -Math.PI / 2, Math.PI / 2);
    const rot = Cesium.Matrix3.fromQuaternion(
      Cesium.Quaternion.fromAxisAngle(axis, step),
    );
    const rel = Cesium.Cartesian3.subtract(
      camera.positionWC,
      pivot,
      new Cesium.Cartesian3(),
    );
    const position = Cesium.Cartesian3.add(
      pivot,
      Cesium.Matrix3.multiplyByVector(rot, rel, new Cesium.Cartesian3()),
      new Cesium.Cartesian3(),
    );
    const direction = Cesium.Cartesian3.normalize(
      Cesium.Matrix3.multiplyByVector(
        rot,
        camera.directionWC,
        new Cesium.Cartesian3(),
      ),
      new Cesium.Cartesian3(),
    );
    const up = Cesium.Cartesian3.normalize(
      Cesium.Matrix3.multiplyByVector(
        rot,
        camera.upWC,
        new Cesium.Cartesian3(),
      ),
      new Cesium.Cartesian3(),
    );
    camera.setView({
      destination: position,
      orientation: { direction, up },
    });
    const next = errorNow();
    const held = (err - next) / step;
    if (!Number.isFinite(next) || Math.abs(next) >= Math.abs(err)) {
      camera.setView({
        destination: beforePos,
        orientation: { direction: beforeDir, up: beforeUp },
      });
      // Across a pole, orbiting about the pivot's normal can have negative gain
      // with respect to the eye's ENU heading: learn the sign on the probe step
      // and retry instead of aborting.
      if (
        i === 0 &&
        Number.isFinite(held) &&
        Math.abs(held) > 0.1 &&
        Math.sign(held) !== Math.sign(gain)
      ) {
        gain = held;
        continue;
      }
      break;
    }
    if (Number.isFinite(held) && Math.abs(held) > 0.1) gain = held;
    err = next;
  }
  return true;
}

/**
 * Constrain Cesium's own tilt/look gestures to keep heading steady while
 * `controls.northLocked` is enabled. Returns an idempotent disposer.
 */
export function installNorthLockGuard(
  viewer,
  {
    requestRender = () => viewer?.scene?.requestRender?.(),
    subscribeCameraHandoff,
    onPolarUnlock,
    createAggregator = (canvas) => new Cesium.CameraEventAggregator(canvas),
  } = {},
) {
  const scene = viewer?.scene;
  const controller = scene?.screenSpaceCameraController;
  const camera = viewer?.camera;
  const canvas = viewer?.canvas;
  if (
    !controller ||
    !camera ||
    !canvas ||
    !scene.preRender ||
    !scene.postUpdate
  )
    throw new TypeError('A complete Cesium viewer is required');

  const aggregator = createAggregator(canvas);
  let lastPosition = Cesium.Cartesian3.clone(
    camera.positionWC ?? camera.position,
  );
  let lastDirection = Cesium.Cartesian3.clone(
    camera.directionWC ?? camera.direction,
  );
  let lastUp = Cesium.Cartesian3.clone(camera.upWC ?? camera.up);
  let lastHeading = camera.heading;
  let activeMode = null;
  let gestureHeading = null;
  let gesturePivot = null;
  let handedOff = false;
  let lastBlockedNotifyMs = -Infinity;

  const notifyBlocked = () => {
    const now = performance.now();
    if (now - lastBlockedNotifyMs < BLOCKED_NOTIFY_COOLDOWN_MS) return;
    lastBlockedNotifyMs = now;
    dispatchBlockedRotation();
  };

  const snapshot = () => {
    lastPosition = Cesium.Cartesian3.clone(
      camera.positionWC ?? camera.position,
      lastPosition,
    );
    lastDirection = Cesium.Cartesian3.clone(
      camera.directionWC ?? camera.direction,
      lastDirection,
    );
    lastUp = Cesium.Cartesian3.clone(camera.upWC ?? camera.up, lastUp);
    lastHeading = camera.heading;
  };

  const resetGesture = () => {
    activeMode = null;
    gestureHeading = null;
    gesturePivot = null;
  };

  const guard = () => {
    const input = readGesture(aggregator, controller);
    try {
      if (handedOff) {
        // Command handoffs fire before setView applies the new pose: let this
        // frame snapshot the post-command pose instead of rolling back to the
        // pre-command snapshot.
        handedOff = false;
        resetGesture();
        return;
      }
      if (
        scene.mode !== Cesium.SceneMode.SCENE3D ||
        controller.enableInputs === false ||
        !Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY) ||
        cameraFlightActive(camera)
      ) {
        resetGesture();
        return;
      }

      const lat = camera.positionCartographic?.latitude;
      if (Number.isFinite(lat) && Math.abs(lat) >= NORTH_LOCK_FREE_LAT) {
        resetGesture();
        if (input.tilt || input.look || input.zoom || input.anyOther)
          onPolarUnlock?.();
        return;
      }

      if (input.anyOther && !input.tilt && !input.look) {
        resetGesture();
        return;
      }

      if (input.tilt || input.look) {
        const mode = input.tilt ? 'tilt' : 'look';
        if (activeMode !== mode) {
          activeMode = mode;
          gestureHeading = lastHeading;
          gesturePivot =
            mode === 'tilt' ? pickCentrePivot(camera, canvas) : null;
        }
        if (
          input.horizontal &&
          !input.vertical &&
          !input.zoom &&
          !input.anyOther
        ) {
          // Pure horizontal orbit/look: leave both position and orientation untouched.
          notifyBlocked();
          camera.setView({
            destination: Cesium.Cartesian3.clone(lastPosition),
            orientation: {
              direction: Cesium.Cartesian3.clone(lastDirection),
              up: Cesium.Cartesian3.clone(lastUp),
            },
          });
          return;
        }
      }

      if (!activeMode || gestureHeading === null) return;
      const headingError = Cesium.Math.negativePiToPi(
        camera.heading - gestureHeading,
      );
      if (Math.abs(headingError) <= HEADING_EPSILON_RAD) {
        if (!input.tilt && !input.look) resetGesture();
        return;
      }
      if (input.horizontal) notifyBlocked();
      if (activeMode === 'tilt' && gesturePivot) {
        undoOrbitHeading(camera, gesturePivot, gestureHeading);
      } else {
        camera.setView({
          orientation: {
            heading: gestureHeading,
            pitch: camera.pitch,
            roll: 0,
          },
        });
      }
      if (input.tilt || input.look) requestRender('north-lock-guard');
    } finally {
      snapshot();
    }
  };

  const removePreRender = scene.preRender.addEventListener(guard);
  const removePostUpdate = scene.postUpdate.addEventListener(() => {
    if (
      INPUT_BINDINGS.some(({ type, modifier }) =>
        aggregator.isMoving(type, modifier),
      )
    )
      requestRender('north-lock-guard');
  });
  const removeCameraHandoff = subscribeCameraHandoff?.(() => {
    handedOff = true;
    resetGesture();
    aggregator.reset();
  });

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    removeCameraHandoff?.();
    removePreRender?.();
    removePostUpdate?.();
    aggregator.destroy();
  };
}
