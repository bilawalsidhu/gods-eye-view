/**
 * @module hudLocalityFormat
 * @description Formatters for the HUD summary line (locality, altitude) in the
 * active language; `hud.js` hands the locality one to `composeLocalityTag`.
 * Kept apart from `hud.js` (which imports `mgrs`, not loadable under plain
 * Node) so they are unit-testable.
 */
import { formatNumber, getLocale, t } from './i18n/index.js';
import { unitLabel } from './ui/unitLabels.js';
import { METRES_PER_MILE, usesImperial } from './units.js';
import { localizePlaceName } from './ui/placeNames.js';

/**
 * Scripts without letter case keep a space before the unit: `13 km` in
 * Chinese and Japanese, `13 كم` in Arabic, which would otherwise run the
 * digits into the word.
 */
const UNCASED_UNITS = /^(?:zh|ja|ar)(?:-|$)/;

/** An upper-case HUD quantity such as `13KM` / `13КМ`, in the active language. */
export function hudQuantity(value, unit, digits = 0) {
  const number = formatNumber(value, {
    useGrouping: false,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const label = unitLabel(unit);
  if (UNCASED_UNITS.test(getLocale()))
    return label ? `${number} ${label}` : number;
  return `${number}${label.toUpperCase()}`;
}

/** Rounds to the metre before the 1 km check, so 999.6 m reads `1.0KM`, not `1000M`. */
export function hudAltitude(altM) {
  const metres = Math.round(altM);
  return metres >= 1000
    ? hudQuantity(altM / 1000, 'km', 1)
    : hudQuantity(metres, 'm');
}

/** One hemisphere-tagged coordinate, e.g. `21.33N` / `21,33С`. */
function hudCoordinate(value, positive, negative) {
  return `${hudQuantity(Math.abs(value), '', 2)}${value >= 0 ? positive : negative}`;
}

/** The summary's locality line in the active language (see hudLocality.js). */
export const LOCALIZED_LOCALITY = Object.freeze({
  // Translate the catalogued name (`Tokyo`), then upper-case it in the page's
  // language: the place-name table knows `Tokyo`, not `TOKYO`.
  near: ({ poi, city, distKm }) =>
    t('NEAR {poi} ({city}) {distance}', {
      poi: poi.toLocaleUpperCase(getLocale()),
      city: localizePlaceName(city).toLocaleUpperCase(getLocale()),
      distance: usesImperial()
        ? hudQuantity(Math.round((distKm * 1000) / METRES_PER_MILE), 'mi')
        : hudQuantity(Math.round(distKm), 'km'),
    }),
  sector: ({ latDeg, lonDeg }) =>
    t('SECTOR {lat} {lon}', {
      // Hemisphere letters, not compass words: 21.33N, never 21.33北.
      lat: hudCoordinate(
        latDeg,
        t('N', { context: 'hemisphere' }),
        t('S', { context: 'hemisphere' }),
      ),
      lon: hudCoordinate(
        lonDeg,
        t('E', { context: 'hemisphere' }),
        t('W', { context: 'hemisphere' }),
      ),
    }),
});
