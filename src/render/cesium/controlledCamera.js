/**
 * @module render/cesium/controlledCamera
 * @description The Cesium renderer's camera port on a camera controller the
 * application hands in (`CameraControllerFactory`, the shared one a renderer
 * without a camera of its own is built on), in place of the port over
 * Cesium's own camera (`camera.js`).
 *
 * The controller does the poses, flights, `lookAt`, follows, events and the
 * user's drags, zooms and keys; it is given a native camera over Cesium's:
 * - `pose()` reads Cesium's camera in world coordinates, `setPose(eye)`
 *   writes it exactly (out of any `lookAt` transform), its vertical field
 *   of view as Cesium's `fov`, which spans the wider side of the canvas;
 * - `viewport()` is the canvas's CSS size, `pickPosition` and
 *   `sampleHeightNow` the query port's, `requestRender` the frame port's,
 *   `itemPosition` where the draw port draws an item it moves itself.
 *
 * Cesium's own camera controls are kept off for as long as the port lives
 * (a hold on its `ScreenSpaceCameraController`'s input, which Cesium's own
 * flights ending cannot lift), and so is its collision: the controller hears
 * the input port's pointer events and the page's keys. The input port's
 * camera holds are the controller's (`controls.suspend`), through
 * `suspendCamera`, which the renderer hands its input port.
 *
 * The renderer runs `before(tick)` before its `preUpdate` listeners and
 * `after(tick)` after them, each scene tick, drawn or not; what they throw
 * is reported, never left to stop Cesium's render loop.
 */
import * as Cesium from 'cesium';
import { acquireCameraInput } from './cameraInput.js';
import { sameEye } from './common.js';
import { reuseEyeGroundHeight } from './eyeGroundHeight.js';

/**
 * The input port's events for a controller made before the port: listeners
 * taken now, delivered once `attach` hands the port over.
 */
function inputRelay() {
  const wanted = [];
  let port = null;
  return {
    on(type, cb) {
      const entry = { type, cb, off: null, gone: false };
      wanted.push(entry);
      if (port) entry.off = port.on(type, cb);
      return () => {
        entry.gone = true;
        entry.off?.();
        entry.off = null;
      };
    },
    attach(input) {
      port = input;
      for (const entry of wanted)
        if (!entry.gone && !entry.off)
          entry.off = input.on(entry.type, entry.cb);
    },
  };
}

const plain = (v) => ({ x: v.x, y: v.y, z: v.z });

/**
 * @param {{
 *   scene: object,
 *   controller: import('../contract/camera').CameraControllerFactory,
 *   query: {pickPosition?: Function, sampleHeightNow?: Function},
 *   itemPosition?: (item: {set: string, id: string|number}, aheadMs?: number) => object|null,
 *   requestRender: (reason: string) => void,
 *   report: (error: unknown) => void,
 *   thresholds: boolean,
 *   followFrame: boolean,
 *   keepEarthFramed?: boolean,
 *   northLock?: boolean,
 *   eyeHeight?: boolean,
 *   keyTarget?: EventTarget,
 * }} options
 * @returns {{
 *   port: import('../contract/camera').CameraPort,
 *   before: (tick: {now: number, time: number}) => void,
 *   after: (tick: {now: number, time: number}) => void,
 *   attachInput: (input: {on: Function}) => void,
 *   suspendCamera: (reason: string) => () => void,
 *   dispose: () => void,
 * }}
 */
export function createControlledCamera({
  scene,
  controller: factory,
  query,
  itemPosition,
  requestRender,
  report,
  thresholds,
  followFrame,
  keepEarthFramed = true,
  northLock = true,
  eyeHeight = true,
  keyTarget = globalThis.document,
}) {
  const camera = scene.camera;
  const canvas = scene.canvas;
  // The canvas's CSS size. Read once a frame, at its first step, and kept
  // until the frame's task ends: the eye's aspect is asked for with every
  // pose, many times a frame, and each read of clientWidth has the browser
  // check its layout. Cesium sized its drawing buffer from the same read at
  // the frame's start. Between frames it is read as asked.
  const readSize = () =>
    Object.freeze({
      width: canvas.clientWidth || canvas.width,
      height: canvas.clientHeight || canvas.height,
    });
  let frameSize = null;
  const forgetFrameSize = () => {
    frameSize = null;
  };
  /** The eye last written, while Cesium's camera still stands there. */
  let written = null;
  /** The vertical field of view last written, and the aspect it was for. */
  let fovy = null;
  let fovAspect = null;
  /** Cesium's `fov` for vertical `fovy`: it spans the wider side. */
  function applyFov(frustum) {
    const aspect = frustum.aspectRatio;
    const fov = aspect > 1 ? 2 * Math.atan(Math.tan(fovy / 2) * aspect) : fovy;
    if (frustum.fov !== fov) frustum.fov = fov;
    fovAspect = aspect;
  }
  /**
   * The pose last answered and what it was read from: asked again while the
   * camera stands where it stood (layers ask several times a frame), the
   * same pose is answered, none made. Once the camera moves a new one is
   * made: a pose handed out is never written again.
   */
  let kept = null;
  const keptFor = (p, d, u, frustum) =>
    kept !== null &&
    kept.written === written &&
    kept.near === frustum.near &&
    kept.far === frustum.far &&
    kept.px === p.x &&
    kept.py === p.y &&
    kept.pz === p.z &&
    kept.dx === d.x &&
    kept.dy === d.y &&
    kept.dz === d.z &&
    kept.ux === u.x &&
    kept.uy === u.y &&
    kept.uz === u.z;
  const native = {
    pose() {
      const frustum = camera.frustum;
      const p = camera.positionWC;
      const d = camera.directionWC;
      const u = camera.upWC;
      if (keptFor(p, d, u, frustum)) return kept.pose;
      const world = {
        position: plain(camera.positionWC),
        direction: plain(camera.directionWC),
        up: plain(camera.upWC),
      };
      // Within rounding of the eye written, it is that eye; anything that
      // moved Cesium's camera since is read as it stands.
      const eye = written && sameEye(world, written) ? written : world;
      if (eye !== written) written = null;
      const pose = {
        position: { ...eye.position },
        direction: { ...eye.direction },
        up: { ...eye.up },
        near: frustum.near,
        far: frustum.far,
      };
      kept = {
        written,
        near: frustum.near,
        far: frustum.far,
        px: p.x,
        py: p.y,
        pz: p.z,
        dx: d.x,
        dy: d.y,
        dz: d.z,
        ux: u.x,
        uy: u.y,
        uz: u.z,
        pose,
      };
      return pose;
    },
    setPose(eye) {
      if (!Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY))
        camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      camera.position = new Cesium.Cartesian3(
        eye.position.x,
        eye.position.y,
        eye.position.z,
      );
      camera.direction = new Cesium.Cartesian3(
        eye.direction.x,
        eye.direction.y,
        eye.direction.z,
      );
      camera.up = new Cesium.Cartesian3(eye.up.x, eye.up.y, eye.up.z);
      camera.right = new Cesium.Cartesian3(
        eye.right.x,
        eye.right.y,
        eye.right.z,
      );
      const frustum = camera.frustum;
      if (Number.isFinite(eye.fovy) && 'fov' in frustum) {
        fovy = eye.fovy;
        applyFov(frustum);
      }
      written = {
        position: plain(eye.position),
        direction: plain(eye.direction),
        up: plain(eye.up),
      };
    },
    viewport: () => frameSize ?? readSize(),
    requestRender,
    ...(query.pickPosition
      ? { pickPosition: (x, y) => query.pickPosition(x, y) }
      : {}),
    ...(query.sampleHeightNow
      ? {
          sampleHeightNow: (point, options) =>
            query.sampleHeightNow(point, options),
        }
      : {}),
    ...(itemPosition ? { itemPosition } : {}),
  };
  const relay = inputRelay();
  const made = factory({
    native,
    input: relay,
    report,
    thresholds,
    ...(keyTarget ? { keyTarget } : {}),
  });
  const port = made.port;
  if (!followFrame) delete port.followFrame;
  if (!keepEarthFramed) delete port.controls.keepEarthFramed;
  if (!northLock) delete port.controls.northLocked;
  if (!eyeHeight) delete port.eyeHeight;

  // Cesium's own controls stay off while the controller drives the camera.
  const ownInput = acquireCameraInput(scene);
  ownInput.suspend('camera controller');
  // Its collision too, which runs every frame with input off and would lift
  // the eye under the controller's own (the controller keeps it above the
  // ground through `sampleHeightNow`).
  const own = scene.screenSpaceCameraController;
  const ownCollision = own?.enableCollisionDetection;
  if (own && ownCollision !== undefined) own.enableCollisionDetection = false;
  // With it off, Cesium need not read the ground under the eye every frame.
  const giveBackGroundHeight = reuseEyeGroundHeight(scene);

  let disposed = false;
  return {
    port,
    before(tick) {
      if (disposed) return;
      if (frameSize === null) queueMicrotask(forgetFrameSize);
      frameSize = readSize();
      try {
        // A canvas resized since: the same vertical field of view on it.
        const frustum = camera.frustum;
        if (fovy !== null && frustum.aspectRatio !== fovAspect)
          applyFov(frustum);
        made.frame.beforeUpdate(tick);
      } catch (error) {
        report(error);
      }
    },
    after(tick) {
      if (disposed) return;
      try {
        made.frame.afterUpdate(tick);
      } catch (error) {
        report(error);
      }
    },
    attachInput: (input) => relay.attach(input),
    suspendCamera: (reason) => port.controls.suspend(reason),
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        made.destroy();
      } finally {
        ownInput.release();
        if (!scene.isDestroyed?.()) giveBackGroundHeight();
        if (own && ownCollision !== undefined && !scene.isDestroyed?.())
          own.enableCollisionDetection = ownCollision;
      }
    },
  };
}
