import { START_VIEW } from './camera.js';
import {
  EARTH_RADIUS_M,
  greatCircleKm,
  greatCircleMeters,
} from './geoDistance.js';
import {
  cameraDriver,
  decadesBetween,
  globeFlight,
  straightRoute,
  turnToLevel,
} from './globeFlight.js';
import {
  add,
  anglesAt,
  clamp,
  cross,
  dot,
  eastNorthUp,
  framePoint,
  inverseFrameVector,
  magnitude,
  negativePiToPi,
  normalize,
  offsetFromHeadingPitchRange,
  scale,
  smoothstep,
  sub,
  toLonLatH,
  unitVector,
  wrapLongitude,
} from './geo/index.js';
import { canvasOf, cameraOf, findFrame } from './render/rendererOf.js';
import {
  holdContinuousRender,
  releaseContinuousRender,
} from './renderGovernor.js';
import { prefersReducedMotion } from './reducedMotion.js';

/**
 * The jump between far places, a flight over the globe (src/globeFlight.js).
 * Places nearer than `minKm` keep the renderer's own flight.
 */
export const GLOBE_JUMP = Object.freeze({
  minKm: 50,
  /** Cap on the height that fits both places: the whole planet, as the start view shows it. */
  maxCruiseM: START_VIEW.height,
  /** How much wider than both places the view is at the top. */
  fitMargin: 1.2,
  /** Rise time per tenfold change of height, ms, within `riseMs`. */
  risePerDecadeMs: 500,
  riseMs: Object.freeze([600, 1600]),
  /** The rise and close-in last at least this many ms per radian turned,
   * even when that takes them past `riseMs` and `APPROACH.ms`. */
  levelPerRadMs: 600,
  /** Turn time, once the rise has ended: `turnBaseMs` plus `turnPerDegMs` per degree, within `turnMs`. */
  turnBaseMs: 400,
  turnPerDegMs: 14,
  turnMs: Object.freeze([700, 2600]),
});

/**
 * The place `k` of the way from `from` to `to` along the great circle
 * between them; straight in longitude and latitude where there is no single
 * one (the same place, or opposite ones). On the arc, `heading` keeps
 * screen-up at a constant angle to the course, including over a pole, so
 * the view does not turn while the planet does. `onScreen(course0,
 * courseEnd)` gives that angle: where on screen, in radians clockwise from
 * screen-up, the route runs, from the courses (radians from north) it
 * starts and ends on.
 */
function greatCircleRoute(from, to, onScreenFor) {
  const a = unitVector(from.lat, from.lon);
  const b = unitVector(to.lat, to.lon);
  const normal = cross(a, b);
  const angle = Math.atan2(magnitude(normal), dot(a, b));
  if (angle < 1e-9 || Math.PI - angle < 1e-6) return straightRoute(from, to);
  const sin = Math.sin(angle);
  const axis = normalize(normal);
  function courseAt(p, lon, lat) {
    const l = (lon * Math.PI) / 180;
    const f = (lat * Math.PI) / 180;
    const along = cross(axis, p);
    const east = { x: -Math.sin(l), y: Math.cos(l), z: 0 };
    const north = {
      x: -Math.sin(f) * Math.cos(l),
      y: -Math.sin(f) * Math.sin(l),
      z: Math.cos(f),
    };
    return Math.atan2(dot(along, east), dot(along, north));
  }
  const course0 = courseAt(a, from.lon, from.lat);
  const courseEnd = courseAt(b, to.lon, to.lat);
  const onScreen = onScreenFor(course0, courseEnd);
  const headingEnd = courseEnd - onScreen;
  return (k) => {
    if (k <= 0)
      return { lon: from.lon, lat: from.lat, heading: course0 - onScreen };
    if (k >= 1) return { lon: to.lon, lat: to.lat, heading: headingEnd };
    const p = add(
      scale(a, Math.sin((1 - k) * angle) / sin),
      scale(b, Math.sin(k * angle) / sin),
    );
    const lon = (Math.atan2(p.y, p.x) * 180) / Math.PI;
    const lat = (Math.atan2(p.z, Math.hypot(p.x, p.y)) * 180) / Math.PI;
    return { lon, lat, heading: courseAt(p, lon, lat) - onScreen };
  };
}

/**
 * The flight from pose `from` to pose `to` (`{lon, lat}` degrees, `height`
 * metres, angles radians). `fovy` (radians) and `aspectRatio` are the lens
 * the top of it fits both places into.
 */
export function globeJumpFlight(
  from,
  to,
  { fovy = Math.PI / 3, aspectRatio = 1 } = {},
) {
  const angle = greatCircleMeters(from, to) / EARTH_RADIUS_M;
  const wideFov = 2 * Math.atan(Math.tan(fovy / 2) * aspectRatio);
  // The camera rises straight up over `from`, looking down, until `to` is
  // in view with a margin: within `fov` of the view's centre and above the
  // horizon. Places a quarter of the way round the planet or more never are.
  const R = EARTH_RADIUS_M;
  const margin = GLOBE_JUMP.fitMargin;
  const heightToSee = (fov) =>
    angle < Math.PI / 2
      ? Math.max(
          R * (Math.cos(angle) - 1) +
            (margin * R * Math.sin(angle)) / Math.tan(fov / 2),
          margin * (R / Math.cos(angle) - R),
        )
      : Infinity;
  // The route at the top runs along the narrower side of the view when the
  // place fits it there, and along the wider side when it does not.
  const narrow = heightToSee(Math.min(fovy, wideFov));
  const across = narrow > GLOBE_JUMP.maxCruiseM;
  const cruise = Math.max(
    from.height,
    to.height,
    Math.min(
      GLOBE_JUMP.maxCruiseM,
      across ? heightToSee(Math.max(fovy, wideFov)) : narrow,
    ),
  );
  // The view turns at most twice, both times the same way: on the way up
  // (only when the route must run along the wider side) and on the way down,
  // to the landing's heading.
  const headingFrom = from.heading ?? 0;
  const headingTo = to.heading ?? 0;
  const route = greatCircleRoute(from, to, (course0, courseEnd) => {
    // As the camera already looks: the only turn is then on the way down.
    const kept = course0 - headingFrom;
    if (!across) return kept;
    // The wider side, when the view can reach it turning the same way as it
    // turns on the way down; otherwise it is kept.
    const along = aspectRatio >= 1 ? Math.PI / 2 : 0;
    const oneWay = [along, along + Math.PI].filter((onScreen) => {
      const up = negativePiToPi(course0 - onScreen - headingFrom);
      const down = negativePiToPi(headingTo - (courseEnd - onScreen));
      return up * down >= 0;
    });
    if (!oneWay.length) return kept;
    const upTurn = (onScreen) =>
      Math.abs(negativePiToPi(course0 - onScreen - headingFrom));
    return oneWay.reduce((a, b) => (upTurn(b) < upTurn(a) ? b : a));
  });
  const riseMs = Math.max(
    clamp(
      decadesBetween(from.height, cruise) * GLOBE_JUMP.risePerDecadeMs,
      ...GLOBE_JUMP.riseMs,
    ),
    turnToLevel({
      ...from,
      heading: (from.heading ?? 0) - (route(0).heading ?? 0),
    }) * GLOBE_JUMP.levelPerRadMs,
  );
  // One after another: up, then the turn at the top, then down.
  const turnMs = clamp(
    GLOBE_JUMP.turnBaseMs + (GLOBE_JUMP.turnPerDegMs * angle * 180) / Math.PI,
    ...GLOBE_JUMP.turnMs,
  );
  return globeFlight({
    from,
    target: to,
    cruise,
    riseMs,
    turnFromMs: riseMs,
    turnMs,
    // Low down the planet must start turning slowly, not at once.
    turnEase: (k) => smoothstep(0, 1, k),
    approachPerRadMs: GLOBE_JUMP.levelPerRadMs,
    route,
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

/** The jump in progress, if any: its `stop()`. */
let active = null;
let landed = false;

/** Whether the last jump to end reached its landing. */
export function globeJumpLanded() {
  return landed;
}

/**
 * Whether a jump is moving the camera: it flies by setting views each frame,
 * so the camera port's `flying` stays false through it.
 */
export function globeJumpActive() {
  return active !== null;
}

/** Stop the jump in progress, if any, as a cancel: for the application's teardown. */
export function stopGlobeJump() {
  active?.stop();
}

/**
 * Jump the camera of `viewer` to `landing`: a pose as `globeJumpFlight`
 * takes, or `{view, place}`, the pose the `setView` spec `view` (such as a
 * rectangle) puts the camera in. The place it is to, `landing.place`
 * (`{lat, lon}` degrees) or the pose's own, decides: nearer than
 * `GLOBE_JUMP.minKm`, with reduced motion, or with the camera or the landing
 * at or below the ellipsoid it returns null, and the caller flies with the
 * renderer. Else it returns `{ms}`, the jump's length, holding camera input
 * meanwhile. `onComplete` runs at the landing. `onCancel` runs when a camera
 * command other than a bare `release`, a press, touch or wheel on the canvas,
 * or a move on the renderer's own camera stops the jump.
 * @param {object} viewer
 * @param {{lon: number, lat: number, height: number, heading?: number,
 *   pitch?: number, roll?: number, place?: {lat: number, lon: number}}|
 *   {view: object, place: {lat: number, lon: number}}} landing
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
  if (!frames) return null;
  const from = camera.pose();
  if (!(from.height > 0)) return null;
  const km = greatCircleKm(from, landing.place ?? landing);
  if (!Number.isFinite(km) || km < GLOBE_JUMP.minKm) return null;

  // Leave the renderer's flight and any lookAt frame before listening, so
  // these commands do not stop the jump they start.
  camera.cancelFlight();
  camera.release();
  const to = landing.view ? viewPose(camera, landing.view) : landing;
  if (!(to.height > 0)) return null;
  const now = camera.pose();
  const start = { ...now, ...anglesAt(now.position, now.direction, now.up) };
  const flight = globeJumpFlight(start, to, {
    fovy: start.fovy,
    aspectRatio: start.aspectRatio,
  });

  const driver = cameraDriver(camera);
  // Where the renderer lifted the eye off the ground: the rest of the
  // descent there keeps above it.
  let floor = null;
  const owner = { stop: () => finish(false) };
  const releaseInput = camera.controls.suspend('globe-jump');
  holdContinuousRender('globe-jump');
  const stopCommands = camera.onCommand(({ kind }) => {
    // `release` leaves a lookAt frame; the jump flies in the world's.
    if (!driver.driving && kind !== 'release') finish(false);
  });
  const canvas = canvasOf(viewer);
  const inputs = ['pointerdown', 'touchstart', 'wheel'];
  const onInput = () => finish(false);
  for (const type of inputs)
    canvas.addEventListener(type, onInput, { passive: true });
  let stopFrames = null;

  function finish(completed) {
    if (active !== owner) return;
    active = null;
    landed = completed;
    stopFrames?.();
    stopCommands();
    for (const type of inputs) canvas.removeEventListener(type, onInput);
    releaseContinuousRender('globe-jump');
    releaseInput();
    const callback = completed ? onComplete : onCancel;
    callback?.();
  }

  active = owner;
  driver.place(flight.pose(0));
  let startedAt = null;
  stopFrames = frames.on('preUpdate', ({ now }) => {
    if (active !== owner) return;
    const since = driver.since();
    if (since === 'moved') {
      finish(false);
      return;
    }
    if (since === 'lifted') floor = camera.pose();
    startedAt ??= now;
    const at = now - startedAt;
    if (at >= flight.ms) {
      driver.place(to);
      finish(true);
      return;
    }
    const pose = flight.pose(at);
    const onFloor =
      floor &&
      Math.abs(pose.lat - floor.lat) <= 1e-6 &&
      Math.abs(wrapLongitude(pose.lon - floor.lon)) <= 1e-6;
    driver.place(
      onFloor ? { ...pose, height: Math.max(pose.height, floor.height) } : pose,
    );
  });
  return { ms: flight.ms };
}

/**
 * The pose `lookAt(target, {heading, pitch, range})` puts the eye at:
 * `target` an ECEF point, angles radians, range metres; its heading and
 * pitch are the eye's own, toward the target.
 */
export function lookAtPose(target, { heading, pitch, range }) {
  const eye = framePoint(
    eastNorthUp(target),
    offsetFromHeadingPitchRange(heading, pitch, range),
  );
  const at = toLonLatH(eye);
  const look = inverseFrameVector(
    eastNorthUp(eye),
    normalize(sub(target, eye)),
  );
  return {
    ...at,
    // At nadir the horizontal component comes from ellipsoid-normal rounding.
    heading:
      Math.abs(pitch + Math.PI / 2) < 1e-9
        ? heading
        : Math.atan2(look.x, look.y),
    pitch: Math.asin(clamp(look.z, -1, 1)),
    roll: 0,
  };
}
