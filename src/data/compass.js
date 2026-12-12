/** The eight compass points, for bearings shown in words. */
import { msg } from '../i18n/marker.js';

const COMPASS = [
  msg('N'),
  msg('NE'),
  msg('E'),
  msg('SE'),
  msg('S'),
  msg('SW'),
  msg('W'),
  msg('NW'),
];

/** The compass point for a bearing in degrees. */
export function compassName(deg) {
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}
