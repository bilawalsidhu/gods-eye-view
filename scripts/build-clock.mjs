/**
 * The build clock every shipped version is stamped from.
 *
 * A version chosen by hand can sit above everything the CI would publish for a
 * while: a local `1.0.200` outranked every published build until run 200, so
 * the app answered "up to date" against a feed it was already newer than, and
 * an install over the phone's copy was refused as a downgrade.
 *
 * The clock removes the choice:
 *
 *   1.<days since 2026-01-01 UTC>.<minutes into that UTC day>
 *
 * Both components grow with time and `1.<days>` dominates the minutes, so the
 * value is monotone across midnight, month and year boundaries: a build made
 * later is always newer than one made earlier, whoever made it, and older than
 * the next one. Two builds inside the same UTC minute share a version.
 *
 * `clockBuildNumber` is the same instant counted in whole minutes, for the
 * platforms whose second number has to be one rising integer
 * (`CURRENT_PROJECT_VERSION`, `versionCode`).
 */

import { pathToFileURL } from 'node:url';

/** The first instant this scheme can name. */
export const BUILD_CLOCK_EPOCH = Date.UTC(2026, 0, 1);

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const MINUTES_PER_DAY = 1440;

/**
 * The two components of the clock for one instant.
 *
 * @param {Date} [now] - the build time; defaults to the clock.
 * @returns {{days: number, minutes: number}}
 */
export function clockStamp(now = new Date()) {
  const time = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(time)) {
    throw new TypeError('clockStamp needs a valid Date');
  }
  const elapsed = time - BUILD_CLOCK_EPOCH;
  if (elapsed < 0) {
    throw new RangeError(
      `the build clock starts at ${new Date(BUILD_CLOCK_EPOCH).toISOString()}; ` +
        `received ${new Date(time).toISOString()}`,
    );
  }
  const days = Math.floor(elapsed / DAY_MS);
  const minutes = Math.floor((elapsed - days * DAY_MS) / MINUTE_MS);
  return { days, minutes };
}

/**
 * The marketing version for one instant.
 *
 * @param {Date} [now] - the build time; defaults to the clock.
 * @returns {string} `1.<days since the epoch>.<minutes into that UTC day>`.
 */
export function clockVersion(now = new Date()) {
  const { days, minutes } = clockStamp(now);
  return `1.${days}.${minutes}`;
}

/**
 * The same instant as one rising integer, in whole minutes.
 *
 * @param {Date} [now] - the build time; defaults to the clock.
 * @returns {number} `days * 1440 + minutes`.
 */
export function clockBuildNumber(now = new Date()) {
  const { days, minutes } = clockStamp(now);
  return days * MINUTES_PER_DAY + minutes;
}

// Print when run directly, so a workflow can read the version the build will
// stamp without importing the module.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const flag = process.argv[2];
  if (flag === '--version') {
    console.log(clockVersion());
  } else if (flag === '--build-number') {
    console.log(clockBuildNumber());
  } else {
    console.error(
      'usage: node scripts/build-clock.mjs --version|--build-number',
    );
    process.exitCode = 2;
  }
}
