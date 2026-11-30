import { wrapLongitude } from './geo/vector.js';

/**
 * A flight over the globe, the opening's (src/app/openingIntro.js) and the
 * jump between far places' (src/globeJump.js): the camera goes to `cruise`
 * height, the planet turns under it to a stop over the place it ends at, and
 * only then does it close in, turning to that place's heading, pitch and roll
 * on the way. Heights change evenly per tenfold, so the planet's size changes
 * at an even pace.
 */
export const APPROACH = Object.freeze({
  /** Time to close in per tenfold change of height, ms. */
  perDecadeMs: 770,
  /** The shortest and longest closing in, ms. */
  ms: Object.freeze([840, 2800]),
});

const clamp01 = (x) => Math.min(1, Math.max(0, x));
export const easeOutCubic = (x) => 1 - (1 - x) ** 3;
export const easeInOutCubic = (x) =>
  x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
export const smoothstep = (x) => x * x * (3 - 2 * x);
/** An angle, radians, the short way round. */
const shortWay = (angle) =>
  angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI));
const logLerp = (from, to, k) =>
  Math.exp(Math.log(from) + (Math.log(to) - Math.log(from)) * k);
const DOWN = -Math.PI / 2;

/** Tenfold changes of height between two heights, metres. */
export function decadesBetween(a, b) {
  return Math.abs(Math.log10(Math.max(a, 1) / Math.max(b, 1)));
}

/**
 * The flight from pose `from` to pose `target` (`{lon, lat}` degrees,
 * `height` metres, `heading`, `pitch`, `roll` radians; omitted angles look
 * straight down, north up). The height goes from `from`'s to `cruise` in
 * `riseMs`, turning to look straight down. The planet turns from
 * `turnFromMs` for `turnMs`, the short way round, at `turnEase`. Then the
 * camera closes in on `target`, unless it is at `cruise` already looking
 * straight down (`cruise` is then `target`'s height).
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
}) {
  const headingFrom = shortWay(from.heading ?? 0);
  const rollFrom = shortWay(from.roll ?? 0);
  const pitchFrom = from.pitch ?? DOWN;
  const headingTo = shortWay(target.heading ?? 0);
  const rollTo = shortWay(target.roll ?? 0);
  const pitchTo = target.pitch ?? DOWN;
  const turns =
    Math.abs(headingTo) > 1e-3 ||
    Math.abs(rollTo) > 1e-3 ||
    Math.abs(pitchTo - DOWN) > 1e-3;
  const decades = decadesBetween(cruise, target.height);
  const [shortest, longest] = APPROACH.ms;
  const approachMs =
    decades > 0.05 || turns
      ? Math.min(longest, Math.max(shortest, decades * APPROACH.perDecadeMs))
      : 0;
  const top = approachMs ? cruise : target.height;
  const approachFrom = Math.max(riseMs, turnFromMs + turnMs);
  const ms = approachFrom + approachMs;
  const lonBy = wrapLongitude(target.lon - from.lon);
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
      return {
        lon: wrapLongitude(from.lon + lonBy * spin),
        lat: from.lat + (target.lat - from.lat) * spin,
        height: closing
          ? logLerp(top, target.height, smoothstep(approach))
          : logLerp(from.height, top, smoothstep(rise)),
        heading: closing ? headingTo * turning : headingFrom * (1 - level),
        pitch: closing
          ? DOWN + (pitchTo - DOWN) * turning
          : pitchFrom + (DOWN - pitchFrom) * level,
        roll: closing ? rollTo * turning : rollFrom * (1 - level),
      };
    },
  };
}
