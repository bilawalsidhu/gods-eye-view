import { greatCircleKm } from './geoDistance.js';
import { decadesBetween, globeFlight, smoothstep } from './globeFlight.js';
import {
  eastNorthUp,
  framePoint,
  offsetFromHeadingPitchRange,
  toLonLatH,
  wrapLongitude,
} from './geo/index.js';
import { canvasOf, cameraOf, findFrame } from './render/rendererOf.js';
import {
  holdContinuousRender,
  releaseContinuousRender,
} from './renderGovernor.js';
import { prefersReducedMotion } from './reducedMotion.js';

/**
 * The jump between far places: the camera goes up until both places are in
 * view, the planet turns under it to the new place, and the camera closes in,
 * as the opening does (src/globeFlight.js). Places nearer than `minKm` keep
 * the renderer's own flight.
 */
export const GLOBE_JUMP = Object.freeze({
  minKm: 50,
  /** The highest the camera goes: the whole planet, as the start view shows it. */
  maxCruiseM: 23_000_000,
  /** Height above which both places are in view, per their distance. */
  fitMargin: 1.2,
  /** Rise time per tenfold change of height, ms, within `riseMs`. */
  risePerDecadeMs: 500,
  riseMs: Object.freeze([600, 1600]),
  /** The turn starts this far into the rise. */
  turnFrom: 0.5,
  /**
   * Turn time: `turnBaseMs` plus `turnPerDegMs` per degree, within `turnMs`;
   * at its fastest the planet turns about 110 degrees a second.
   */
  turnBaseMs: 400,
  turnPerDegMs: 14,
  turnMs: Object.freeze([700, 2600]),
  /** The turn ends at least this long after the rise. */
  turnTailMs: 300,
});

const clamp = (x, [lo, hi]) => Math.min(hi, Math.max(lo, x));

/**
 * The flight from pose `from` to pose `to` (`{lon, lat}` degrees, `height`
 * metres, angles radians), or null when the places are nearer than
 * `GLOBE_JUMP.minKm`. `fovy` (radians) is the lens the cruise height fits
 * both places into.
 */
export function globeJumpFlight(from, to, { fovy = Math.PI / 3 } = {}) {
  const km = greatCircleKm(from, to);
  if (!Number.isFinite(km) || km < GLOBE_JUMP.minKm) return null;
  const fit =
    (GLOBE_JUMP.fitMargin * (km * 1000)) /
    2 /
    Math.tan(Math.max(fovy, 0.1) / 2);
  const cruise = Math.max(
    from.height,
    to.height,
    Math.min(GLOBE_JUMP.maxCruiseM, fit),
  );
  const riseMs = clamp(
    decadesBetween(from.height, cruise) * GLOBE_JUMP.risePerDecadeMs,
    GLOBE_JUMP.riseMs,
  );
  const turnFromMs = riseMs * GLOBE_JUMP.turnFrom;
  const degrees = Math.hypot(
    wrapLongitude(to.lon - from.lon),
    to.lat - from.lat,
  );
  const turnMs = Math.max(
    clamp(
      GLOBE_JUMP.turnBaseMs + GLOBE_JUMP.turnPerDegMs * degrees,
      GLOBE_JUMP.turnMs,
    ),
    riseMs - turnFromMs + GLOBE_JUMP.turnTailMs,
  );
  return globeFlight({
    from,
    target: to,
    cruise,
    riseMs,
    turnFromMs,
    turnMs,
    // Low down the planet must start turning slowly, not at once.
    turnEase: smoothstep,
  });
}

/**
 * The pose `view` (a `setView` spec) puts `camera` in, without moving it: the
 * view is set and the camera put back within the call, before any frame.
 */
function viewPose(camera, view) {
  const back = camera.pose();
  camera.setView(view);
  const pose = camera.pose();
  camera.setView({
    destination: back.position,
    orientation: { direction: back.direction, up: back.up },
  });
  return pose;
}

/** The jump in progress, if any. */
let active = null;

/**
 * Whether a jump is moving the camera: it flies by setting views each frame,
 * so the camera port's `flying` stays false through it.
 */
export function globeJumpActive() {
  return active !== null;
}

/**
 * Jump the camera of `viewer` to `landing`, unless motion is reduced or the
 * places are near: then it returns null and moves nothing. `landing` is a
 * pose as `globeJumpFlight` takes, or `{view, place}`: the pose `view` (a
 * `setView` spec, such as a rectangle) puts the camera in, `place`
 * (`{lat, lon}` degrees) standing for it until the jump is sure to run.
 * Otherwise the camera leaves the renderer's flight and any `lookAt` frame,
 * and the jump runs; it returns `{ ms }`, its length. User camera input is
 * held as during a renderer's flight. `onComplete` runs once the camera
 * stands at the landing. `onCancel` runs when it stops short: any camera
 * command not its own (a new flight, `cancelFlight`, a view set elsewhere),
 * a press, touch or wheel on the canvas, or a move made on the renderer's
 * own camera.
 * @param {object} viewer
 * @param {{lon: number, lat: number, height: number, heading?: number,
 *   pitch?: number, roll?: number}|{view: object, place: {lat: number,
 *   lon: number}}} landing
 * @param {{onComplete?: Function, onCancel?: Function, win?: Window}} [options]
 * @returns {{ms: number}|null}
 */
export function startGlobeJump(
  viewer,
  landing,
  { onComplete = null, onCancel = null, win = globalThis.window } = {},
) {
  if (prefersReducedMotion(win)) return null;
  const camera = cameraOf(viewer);
  const frames = findFrame(viewer);
  if (!camera || !frames) return null;
  const from = camera.pose();
  if (![from.lon, from.lat, from.height].every(Number.isFinite)) return null;
  const spot = landing.view ? landing.place : landing;
  const km = greatCircleKm(from, spot);
  if (!Number.isFinite(km) || km < GLOBE_JUMP.minKm) return null;

  // Leave the renderer's flight and any lookAt frame before listening, so
  // these commands do not stop the jump they start.
  camera.cancelFlight();
  camera.release();
  const to = landing.view ? viewPose(camera, landing.view) : landing;
  const flight = globeJumpFlight(camera.pose(), to, { fovy: from.fovy });
  if (!flight) return null;

  let driving = false;
  let placed = null;
  const place = ({ lon, lat, height, heading, pitch, roll = 0 }) => {
    driving = true;
    try {
      camera.setView({
        destination: { lon, lat, height },
        orientation: { heading, pitch, roll },
      });
    } finally {
      driving = false;
    }
    placed = camera.pose();
  };
  // A move made on the renderer's own camera sends no command.
  const movedElsewhere = () => {
    const now = camera.pose();
    return (
      Math.abs(now.lat - placed.lat) > 1e-6 ||
      Math.abs(wrapLongitude(now.lon - placed.lon)) > 1e-6 ||
      Math.abs(now.height - placed.height) > 1
    );
  };

  const owner = {};
  const releaseInput = camera.controls?.suspend?.('globe-jump');
  holdContinuousRender('globe-jump');
  const stopCommands = camera.onCommand(() => {
    if (!driving) finish(false);
  });
  const canvas = canvasOf(viewer);
  const inputs = ['pointerdown', 'touchstart', 'wheel'];
  const onInput = () => finish(false);
  for (const type of inputs)
    canvas?.addEventListener(type, onInput, { passive: true });
  let stopFrames = null;

  function finish(completed) {
    if (active !== owner) return;
    active = null;
    stopFrames?.();
    stopCommands();
    for (const type of inputs) canvas?.removeEventListener(type, onInput);
    releaseContinuousRender('globe-jump');
    releaseInput?.();
    const callback = completed ? onComplete : onCancel;
    callback?.();
  }

  const start = win?.performance?.now?.() ?? performance.now();
  const now = () => (win?.performance?.now?.() ?? performance.now()) - start;
  active = owner;
  place(flight.pose(0));
  stopFrames = frames.on('preUpdate', () => {
    if (active !== owner) return;
    if (movedElsewhere()) {
      finish(false);
      return;
    }
    const at = now();
    if (at >= flight.ms) {
      place(to);
      finish(true);
      return;
    }
    place(flight.pose(at));
  });
  return { ms: flight.ms };
}

/**
 * The pose `lookAt(target, {heading, pitch, range})` puts the eye at:
 * `target` an ECEF point, angles radians, range metres. The angles are kept
 * as at the target: over a landmark's range they differ from the eye's own
 * by far less than a pixel, and the landing's `lookAt` settles them.
 */
export function lookAtPose(target, { heading, pitch, range }) {
  const eye = framePoint(
    eastNorthUp(target),
    offsetFromHeadingPitchRange(heading, pitch, range),
  );
  const at = toLonLatH(eye);
  return at && { ...at, heading, pitch, roll: 0 };
}
