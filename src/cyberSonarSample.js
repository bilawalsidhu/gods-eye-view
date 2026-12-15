/**
 * The Cyber contact sweep's sample as arithmetic only: where the sweep is
 * at a time, and how lit it leaves a screen point. It imports nothing that
 * touches the page, the clock or the motion preference, so a worker can
 * import it too; `cyberSonar.js` reads the settings and wraps these.
 */

export const CYBER_SONAR_PERIOD_MS = 5_200;
/** The sector's soft leading edge, degrees at most. */
export const CYBER_SONAR_FEATHER_DEG = 10;

const normalizedPhaseMs = (nowMs) => {
  if (!Number.isFinite(nowMs)) return 0;
  return (
    ((nowMs % CYBER_SONAR_PERIOD_MS) + CYBER_SONAR_PERIOD_MS) %
    CYBER_SONAR_PERIOD_MS
  );
};

/** Where the sweep's phase is at `nowMs`, ms into its period. */
export function cyberSonarPhaseMs(nowMs) {
  return normalizedPhaseMs(nowMs);
}

/** Clockwise sweep heading, where 0 degrees is the top of the keyhole. */
export function cyberSonarAngleDeg(nowMs) {
  return (normalizedPhaseMs(nowMs) / CYBER_SONAR_PERIOD_MS) * 360;
}

/**
 * One paint's sweep, in numbers: written once a paint by
 * `cyberSonarSampleInto`, read per contact by `cyberSonarAt`.
 */
export class CyberSonarSample {
  constructor() {
    this.width = 0;
    this.height = 0;
    this.floor = 1;
    this.neutral = 1;
    this.radiusSquared = 0;
    this.angle = 0;
    this.sector = 0;
    this.feather = 0;
  }
}

/**
 * Fill `out` with the sweep over a `width` x `height` CSS-pixel map at
 * `now`, by the settings' `opacity`, `range` and `sector` (as
 * `readCyberSonarSettings` gives them).
 * @param {CyberSonarSample} out
 * @param {{opacity: number, range: number, sector: number}} settings
 * @param {number} width
 * @param {number} height
 * @param {number} now
 * @returns {CyberSonarSample}
 */
export function cyberSonarSampleInto(out, settings, width, height, now) {
  const floor = settings.opacity / 100;
  const radius = (Math.min(width * 0.4, height * 0.52) * settings.range) / 100;
  out.width = width;
  out.height = height;
  out.floor = floor;
  out.neutral = floor + (1 - floor) * 0.46;
  out.radiusSquared = radius * radius;
  out.angle = cyberSonarAngleDeg(now);
  out.sector = settings.sector;
  out.feather = Math.min(CYBER_SONAR_FEATHER_DEG, settings.sector * 0.42);
  return out;
}

/**
 * How lit the sweep `sample` leaves the screen point (`x`, `y`): 1 at the
 * centre and in the sector's body, fading over its leading edge to the
 * floor, the floor past its radius and behind it; 1 for a point that is not
 * a number or a map with no area.
 * @param {CyberSonarSample} sample
 * @param {number} x
 * @param {number} y
 * @returns {number}
 */
export function cyberSonarAt(sample, x, y) {
  const width = sample.width;
  const height = sample.height;
  if (!Number.isFinite(x) || !Number.isFinite(y) || width <= 0 || height <= 0)
    return 1;
  const floor = sample.floor;
  const radiusSquared = sample.radiusSquared;
  const dx = x - width / 2,
    dy = y - height / 2;
  const distanceSquared = dx * dx + dy * dy;
  if (distanceSquared > radiusSquared) return floor;
  if (distanceSquared < radiusSquared * 0.000625) return 1;
  const delta =
    ((((Math.atan2(dx, -dy) * 180) / Math.PI - sample.angle) % 360) + 360) %
    360;
  if (delta > sample.sector) return floor;
  return (
    floor + (1 - floor) * Math.min(1, (sample.sector - delta) / sample.feather)
  );
}

/** A label's share of the sweep's light `factor`: half lit at the floor. */
export function cyberSonarLabel(factor) {
  return (1 + factor) * 0.5;
}
