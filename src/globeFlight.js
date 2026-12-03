import {
  clamp,
  negativePiToPi,
  smoothstep,
  wrapLongitude,
} from './geo/vector.js';

/** Time to close in per tenfold change of height, ms, within `ms`. */
export const APPROACH = Object.freeze({
  perDecadeMs: 770,
  ms: Object.freeze([840, 2800]),
});

const clamp01 = (x) => clamp(x, 0, 1);
const easeOutCubic = (x) => 1 - (1 - x) ** 3;
export const easeInOutCubic = (x) =>
  x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
const logLerp = (from, to, k) =>
  Math.exp(Math.log(from) + (Math.log(to) - Math.log(from)) * k);
const DOWN = -Math.PI / 2;

/** Largest turn in radians from looking straight down, north up. */
export function turnToLevel({ heading = 0, pitch = DOWN, roll = 0 }) {
  return Math.max(
    Math.abs(negativePiToPi(heading)),
    Math.abs(negativePiToPi(roll)),
    Math.abs(pitch - DOWN),
  );
}

/** Tenfold changes of height between two heights, metres. */
export function decadesBetween(a, b) {
  return Math.abs(Math.log10(Math.max(a, 1) / Math.max(b, 1)));
}

/** The place `k` of the way from `from` to `to`, longitude and latitude evenly. */
export function straightRoute(from, to) {
  const lonBy = wrapLongitude(to.lon - from.lon);
  return (k) =>
    k <= 0
      ? { lon: from.lon, lat: from.lat }
      : k >= 1
        ? { lon: to.lon, lat: to.lat }
        : {
            lon: wrapLongitude(from.lon + lonBy * k),
            lat: from.lat + (to.lat - from.lat) * k,
          };
}

/**
 * The view pose `pose` shows (`{lon, lat}` degrees, `height` metres, angles
 * radians; omitted ones look straight down, north up), as the camera's
 * `setView` and `preloadView` take it.
 */
export function poseView({
  lon,
  lat,
  height,
  heading = 0,
  pitch = DOWN,
  roll = 0,
}) {
  return {
    destination: { lon, lat, height },
    orientation: { heading, pitch, roll },
  };
}

/**
 * A camera driven by setting its view. `place(pose)` sets one; `driving` is
 * true while it does, so a command hook can tell its own commands; `since()`
 * says how the eye stands against the pose last placed: `'kept'`,
 * `'lifted'` (raised on the spot, as the renderer lifts an eye it finds
 * under the ground) or `'moved'` (moved on the renderer's own camera). Neither
 * of the last two sends a command.
 */
export function cameraDriver(camera) {
  let driving = false;
  let placed = null;
  return {
    get driving() {
      return driving;
    },
    place(pose) {
      driving = true;
      try {
        camera.setView(poseView(pose));
      } finally {
        driving = false;
      }
      placed = camera.pose();
    },
    since() {
      if (!placed) return 'kept';
      const now = camera.pose();
      if (
        Math.abs(now.lat - placed.lat) > 1e-6 ||
        Math.abs(wrapLongitude(now.lon - placed.lon)) > 1e-6 ||
        now.height < placed.height - 1
      )
        return 'moved';
      return now.height > placed.height + 1 ? 'lifted' : 'kept';
    },
  };
}

/**
 * A flight over the globe, the opening's (src/app/openingIntro.js) and the
 * jump between far places' (src/globeJump.js), from pose `from` to pose
 * `target` (`{lon, lat}` degrees, `height` metres, `heading`, `pitch`,
 * `roll` radians; omitted angles look straight down, north up). The height
 * goes from `from`'s to `cruise` in `riseMs`, turning to look straight down
 * with screen-up at the route's start heading (north up when it gives none).
 * The planet turns from `turnFromMs` for `turnMs`, the short way round, at
 * `turnEase`, the place under the camera following `route` (`k` of the way
 * there, 0 to 1, to `{lon, lat}`), and ends after the rise. The route may
 * supply a heading that keeps screen-up steady along it (default north up).
 * The camera then closes in on `target`, turning the short way from the
 * route's final heading to the landing angles. The close-in lasts at least
 * `approachPerRadMs` per radian it turns, and is skipped when the height
 * and angles already match. Heights change evenly per tenfold, so the
 * planet's size changes at an even pace.
 * Returns `{ ms, pose(at) }`: its length, and its pose `at` ms into it.
 */
export function globeFlight({
  from,
  target,
  cruise,
  riseMs,
  turnFromMs,
  turnMs,
  turnEase = easeOutCubic,
  approachPerRadMs = 0,
  route = straightRoute(from, target),
}) {
  const headingFrom = negativePiToPi(from.heading ?? 0);
  const rollFrom = negativePiToPi(from.roll ?? 0);
  const pitchFrom = from.pitch ?? DOWN;
  const headingTo = negativePiToPi(target.heading ?? 0);
  const rollTo = negativePiToPi(target.roll ?? 0);
  const pitchTo = target.pitch ?? DOWN;
  const driftStart = route(0).heading ?? 0;
  const riseTurn = negativePiToPi(headingFrom - driftStart);
  const driftEnd = route(1).heading ?? 0;
  const toTarget = negativePiToPi(headingTo - driftEnd);
  const approachTurn = turnToLevel({
    heading: toTarget,
    pitch: pitchTo,
    roll: rollTo,
  });
  const decades = decadesBetween(cruise, target.height);
  const [shortest, longest] = APPROACH.ms;
  const approachMs =
    decades > 0.05 || approachTurn > 1e-3
      ? Math.max(
          Math.min(longest, Math.max(shortest, decades * APPROACH.perDecadeMs)),
          approachTurn * approachPerRadMs,
        )
      : 0;
  const top = approachMs ? cruise : target.height;
  const approachFrom = turnFromMs + turnMs;
  const ms = approachFrom + approachMs;
  return {
    ms,
    pose(at) {
      const t = Math.min(Math.max(at, 0), ms);
      const rise = clamp01(t / riseMs);
      const level = easeInOutCubic(rise);
      const spin = turnEase(clamp01((t - turnFromMs) / turnMs));
      const approach = approachMs
        ? clamp01((t - approachFrom) / approachMs)
        : 0;
      const turning = easeInOutCubic(approach);
      const closing = approach > 0;
      const { lon, lat, heading: drift = 0 } = route(spin);
      return {
        lon,
        lat,
        height: closing
          ? logLerp(top, target.height, smoothstep(0, 1, approach))
          : logLerp(from.height, top, smoothstep(0, 1, rise)),
        heading: closing
          ? headingTo - toTarget * (1 - turning)
          : drift + riseTurn * (1 - level),
        pitch: closing
          ? DOWN + (pitchTo - DOWN) * turning
          : pitchFrom + (DOWN - pitchFrom) * level,
        roll: closing ? rollTo * turning : rollFrom * (1 - level),
      };
    },
  };
}
