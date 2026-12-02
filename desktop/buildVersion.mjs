/**
 * The desktop build's version, stamped from the build clock.
 *
 * The workflow used to hand every build `1.0.<run_number>`, and a local build
 * could pass any number it liked. A local `1.0.200` then outranked every CI
 * build until run 200, so the in-app updater kept answering "up to date"
 * against a feed it was actually newer than.
 *
 * The scheme removes the choice: the version is the moment of the build.
 *
 *   1.<days since 2026-01-01 UTC>.<minutes since 00:00 UTC>
 *
 * Both numbers only grow with time, and `1.<days>` dominates the minutes, so
 * the result is monotone across midnight, month and year boundaries. A build
 * made now is newer than every build made earlier — whoever made it — and
 * older than every build made later, which is exactly what an updater needs.
 * Two builds inside the same UTC minute share a version; the later one is the
 * one the rolling release keeps.
 *
 * Both components stay below 65535 (days for 179 years, minutes by
 * construction), because Windows VERSIONINFO stores each version number in
 * 16 bits and electron-builder writes this string into the installer.
 */

import { pathToFileURL } from 'node:url';

/** The first instant this scheme can name. */
export const DESKTOP_VERSION_EPOCH = Date.UTC(2026, 0, 1);

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const VERSIONINFO_MAX = 65_535;

/**
 * The version for one instant.
 *
 * @param {Date} [now] - the build time; defaults to the clock.
 * @returns {string} `1.<days since the epoch>.<minutes into that UTC day>`.
 */
export function desktopVersion(now = new Date()) {
  const time = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(time)) {
    throw new TypeError('desktopVersion needs a valid Date');
  }
  const elapsed = time - DESKTOP_VERSION_EPOCH;
  if (elapsed < 0) {
    throw new RangeError(
      `desktopVersion starts at ${new Date(DESKTOP_VERSION_EPOCH).toISOString()}; ` +
        `received ${new Date(time).toISOString()}`,
    );
  }
  const days = Math.floor(elapsed / DAY_MS);
  if (days > VERSIONINFO_MAX) {
    throw new RangeError(
      `desktopVersion cannot encode ${days} days in a Windows version field`,
    );
  }
  const minutes = Math.floor((elapsed - days * DAY_MS) / MINUTE_MS);
  return `1.${days}.${minutes}`;
}

// Print when run directly, so a caller can read the version the build will
// stamp without importing it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(desktopVersion());
}
