import { msg } from '../../i18n/marker.js';
/**
 * Night-time lights imagery products served keyless by NASA GIBS.
 * `day` is fixed for the composite and derived from the clock for the nightly
 * product.
 */
export const NIGHT_LIGHT_MODES = Object.freeze({
  composite: Object.freeze({
    label: msg('2016 composite'),
    title: msg(
      'Black Marble 2016: a cloud-free composite of city lights. It does not show last night',
    ),
    gibsLayer: 'VIIRS_Black_Marble',
    day: '2016-01-01',
    maxLevel: 8,
  }),
  nightly: Object.freeze({
    label: msg('Recent night'),
    title: msg(
      'VIIRS day/night band radiance from two nights ago: real, with clouds, moonlight and gaps',
    ),
    gibsLayer: 'VIIRS_NOAA20_DayNightBand_At_Sensor_Radiance',
    day: null,
    maxLevel: 8,
  }),
});
export const DEFAULT_NIGHT_LIGHT_MODE = 'composite';
/** GIBS publishes a night's mosaic within about a day; two days back is safe. */
export const NIGHTLY_LAG_DAYS = 2;
const DAY_MS = 86_400_000;

/** The UTC day (YYYY-MM-DD) a mode's tiles are requested for. */
export function nightLightsDay(mode, nowMs) {
  const spec = NIGHT_LIGHT_MODES[mode];
  if (!spec) return null;
  return (
    spec.day ??
    new Date(nowMs - NIGHTLY_LAG_DAYS * DAY_MS).toISOString().slice(0, 10)
  );
}

/**
 * GIBS WMTS REST template with `{s}`, `{z}`, `{y}`, `{x}` placeholders.
 * @param {string} mode A key of NIGHT_LIGHT_MODES.
 * @param {number} nowMs
 * @returns {string|null}
 */
export function nightLightsTemplate(mode, nowMs) {
  const spec = NIGHT_LIGHT_MODES[mode];
  const day = nightLightsDay(mode, nowMs);
  if (!spec || !day) return null;
  return `https://gibs-{s}.earthdata.nasa.gov/wmts/epsg3857/best/${spec.gibsLayer}/default/${day}/GoogleMapsCompatible_Level${spec.maxLevel}/{z}/{y}/{x}.png`;
}
