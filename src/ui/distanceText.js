import { formatNumber, msg, t } from '../i18n/index.js';
import { distanceParts } from '../data/distanceFormat.js';

// iNaturalist privacy cells and Acartia observations rounded to 0.01°.
export const approximatePosition = (record) =>
  record?.obscured === true || record?.source === 'Acartia';

// The row's wording for each unit distanceParts can return; feet and miles
// in the imperial system (src/units.js).
const DISTANCE_WORDS = Object.freeze({
  m: msg('{n} m'),
  km: msg('{n} km'),
  ft: msg('{n} ft'),
  mi: msg('{n} mi'),
});

/**
 * A distance as a list row shows it: metres under a kilometre, one decimal
 * under ten kilometres, whole kilometres beyond (feet, then miles, in the
 * imperial system).
 * @param {number} km
 * @param {boolean} [approximate] The position is a privacy cell or a rounded observation.
 * @returns {string}
 */
export function distanceText(km, approximate = false) {
  const parts = distanceParts(km * 1000);
  if (!parts) return '';
  const n = formatNumber(parts.value);
  const value = t(DISTANCE_WORDS[parts.unit], { n });
  return approximate ? `${value} (${t('approximate')})` : value;
}
