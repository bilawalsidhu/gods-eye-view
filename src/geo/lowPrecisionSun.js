// USNO low-precision solar coordinates: about 1′ within two centuries of 2000.
import { norm360, RADIANS_PER_DEGREE } from './vector.js';

/**
 * The Sun's apparent ecliptic longitude, the obliquity of the ecliptic and the
 * Sun's declination at a UTC epoch time in milliseconds, all in radians.
 * @param {number} dateMs
 * @returns {{ eclipticLongitudeRad: number, obliquityRad: number, declinationRad: number }}
 */
export function lowPrecisionSun(dateMs) {
  const D = dateMs / 86400000 + 2440587.5 - 2451545.0; // days since J2000.0
  const g = norm360(357.529 + 0.98560028 * D) * RADIANS_PER_DEGREE;
  const q = norm360(280.459 + 0.98564736 * D);
  const eclipticLongitudeRad =
    norm360(q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) *
    RADIANS_PER_DEGREE;
  const obliquityRad = (23.439 - 0.00000036 * D) * RADIANS_PER_DEGREE;
  return {
    eclipticLongitudeRad,
    obliquityRad,
    declinationRad: Math.asin(
      Math.sin(obliquityRad) * Math.sin(eclipticLongitudeRad),
    ),
  };
}
