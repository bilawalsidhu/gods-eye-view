/**
 * @file Direction chevrons along a satellite's orbit ring: small V marks,
 * pointing the way it flies, placed at uniform steps of orbital time (not
 * of the ring's vertices, which crowd within seconds of the satellite), so
 * prograde and retrograde orbits read at a glance.
 *
 * Each chevron's time is a whole multiple of its step since the Unix epoch,
 * so a rebake (or a scrub of the clock) puts every chevron back where it was
 * in the orbit's frame: they never crawl along the ring. Positions are in
 * the same frozen-GMST Earth-fixed frame as the ring they mark
 * (`computeOrbitPath`), and are turned with it (`rendering.js`); straight 3D
 * segments, so the antimeridian means nothing to them.
 *
 * Pure: no renderer, no SGP4 (the caller propagates).
 *
 * @module satellites/orbitChevrons
 */

import { hypot3 } from '../../geo/vector.js';

/** Chevrons round one orbit. */
export const ORBIT_CHEVRON_COUNT = 12;

/**
 * A chevron closer to the satellite than this share of the step, in time,
 * is hidden: the satellite itself shows the way there.
 */
export const CHEVRON_NEAR_SHARE = 0.35;

/** Each wing's length as a share of the orbit's radius at the chevron. */
export const CHEVRON_WING_SHARE = 0.03;

/** Each wing's angle from straight back along the track, degrees. */
export const CHEVRON_WING_DEG = 32;

/** Seconds before a chevron's time sampled for its direction. */
const DIRECTION_LEAD_SEC = 10;

/**
 * The chevrons' times over the ring's span: whole multiples of
 * `period / count` since the epoch within `[reference − period/2,
 * reference + period/2)`, so exactly `count` of them, in time order.
 * @param {number} referenceMs The ring's bake time, epoch ms.
 * @param {number} periodSec The orbit's period.
 * @param {number} [count]
 * @returns {number[]} Epoch ms.
 */
export function chevronTimesMs(
  referenceMs,
  periodSec,
  count = ORBIT_CHEVRON_COUNT,
) {
  if (!Number.isFinite(referenceMs) || !(periodSec > 0) || !(count > 0))
    return [];
  const stepMs = (periodSec * 1000) / count;
  const startMs = referenceMs - (periodSec * 1000) / 2;
  const first = Math.ceil(startMs / stepMs);
  return Array.from({ length: count }, (_, k) => (first + k) * stepMs);
}

/** Whether a chevron at `atMs` is too near the satellite at `nowMs` to show. */
export function chevronNear(
  atMs,
  nowMs,
  periodSec,
  count = ORBIT_CHEVRON_COUNT,
) {
  const stepMs = (periodSec * 1000) / count;
  const periodMs = periodSec * 1000;
  // The ring is one orbit: a chevron a period away is the same place.
  let apart = Math.abs(atMs - nowMs) % periodMs;
  if (apart > periodMs / 2) apart = periodMs - apart;
  return apart < CHEVRON_NEAR_SHARE * stepMs;
}

const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const norm = (v) => hypot3(v.x, v.y, v.z);
const scale = (v, k) => ({ x: v.x * k, y: v.y * k, z: v.z * k });
const unit = (v) => {
  const n = norm(v);
  return n > 0 ? scale(v, 1 / n) : null;
};
const cross = (a, b) => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});

/**
 * One chevron: its tip at `tip`, its two wings back along the direction of
 * travel (from `before` to `tip`), spread level with the ground below
 * (square to the radius), so it reads as an arrowhead seen from above.
 * @param {{x: number, y: number, z: number}} tip
 * @param {{x: number, y: number, z: number}} before A point just behind it.
 * @param {{wingShare?: number, wingDeg?: number}} [options]
 * @returns {?Array<{x: number, y: number, z: number}>} `[left wing, tip,
 *   right wing]`; null where the points give no direction.
 */
export function chevronAt(
  tip,
  before,
  { wingShare = CHEVRON_WING_SHARE, wingDeg = CHEVRON_WING_DEG } = {},
) {
  const radius = norm(tip);
  const up = unit(tip);
  const ahead = unit(sub(tip, before));
  if (!up || !ahead) return null;
  // Level with the ground: the direction of travel less its radial part.
  const along = unit(
    sub(ahead, scale(up, up.x * ahead.x + up.y * ahead.y + up.z * ahead.z)),
  );
  if (!along) return null;
  const side = unit(cross(along, up));
  const wing = radius * wingShare;
  const angle = (wingDeg * Math.PI) / 180;
  const back = wing * Math.cos(angle);
  const out = wing * Math.sin(angle);
  const wingPoint = (sign) => ({
    x: tip.x - along.x * back + sign * side.x * out,
    y: tip.y - along.y * back + sign * side.y * out,
    z: tip.z - along.z * back + sign * side.z * out,
  });
  return [wingPoint(-1), { x: tip.x, y: tip.y, z: tip.z }, wingPoint(1)];
}

/**
 * The chevrons round one orbit.
 * @param {{positionAt: (atMs: number) => ?{x: number, y: number, z: number},
 *   referenceMs: number, periodSec: number, count?: number}} options
 *   `positionAt` gives the satellite's position at a time in the ring's
 *   frame (frozen GMST), or null where it cannot be propagated.
 * @returns {Array<{atMs: number, points: Array<{x: number, y: number,
 *   z: number}>}>} In time order; a time that could not be propagated is
 *   left out.
 */
export function orbitChevrons({
  positionAt,
  referenceMs,
  periodSec,
  count = ORBIT_CHEVRON_COUNT,
}) {
  const chevrons = [];
  for (const atMs of chevronTimesMs(referenceMs, periodSec, count)) {
    const tip = positionAt(atMs);
    const before = tip ? positionAt(atMs - DIRECTION_LEAD_SEC * 1000) : null;
    const points = before ? chevronAt(tip, before) : null;
    if (points) chevrons.push({ atMs, points });
  }
  return chevrons;
}
