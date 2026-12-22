/**
 * @file Imaging sensors: which Earth-observation platform a satellite is, and
 * the swath its sensor images. The orbital view draws that swath to scale and
 * lets a satellite zoom past 8x only as far as its sensor's narrowest
 * standard swath (src/cockpitOrbital.js `orbitalMaxZoom`).
 *
 * Pure: no Cesium, no fetches; the bundled pack is loaded by
 * src/data/imagingSensors.js.
 *
 * @module imagingSensors
 */

/**
 * One sensor-pack entry as the app uses it. How it images (the pack's
 * README has the rules): `imagingMode`; `maxOffNadirDeg`, the furthest it
 * points from straight down in routine collection; for a radar, the sides
 * it can look to (`lookSide`), the one it usually looks to when it can look
 * both ways (`usualLookSide`), and the incidence range it uses
 * (`incidenceDeg`, near then far); the mode its strip is drawn from
 * (`standardMode`, an index into `modes`, optionally with its own
 * `incidenceDeg`); the limits it usually keeps to, short of those
 * (`usualOffNadirDeg`; a radar's `usualIncidenceDeg`); whether it images
 * only where it is tasked (`tasked`); whether its standard mode needs
 * daylight (`needsDaylight`); and the constellation it belongs to
 * (`constellation`, a short name that may span entries, as COSMO-SkyMed's
 * two generations do). A missing or invalid value is null.
 * @typedef {{id: string, label: string, operator: string|null,
 *   sensor: string, type: string, altitudeKm: number|null,
 *   modes: Array<{name: string, swathKm: number|null, gsdM: number|null,
 *     incidenceDeg?: number[]}>,
 *   narrowestSwathKm: number|null, swathConfirmed: boolean,
 *   imagingMode: ImagingMode|null, maxOffNadirDeg: number|null,
 *   lookSide: 'right'|'left'|'both'|null, usualLookSide: 'right'|'left'|null,
 *   incidenceDeg: readonly number[]|null, standardMode: number|null,
 *   usualOffNadirDeg: number|null, usualIncidenceDeg: readonly number[]|null,
 *   tasked: boolean|null, needsDaylight: boolean|null,
 *   constellation: string|null,
 *   sources: string[], unverified: string[]}} ImagingSensor
 */

/**
 * @typedef {'continuous_pushbroom'|'tasked_agile'|'side_looking_sar'|
 *   'geostationary'} ImagingMode
 */

const IMAGING_MODES = new Set([
  'continuous_pushbroom',
  'tasked_agile',
  'side_looking_sar',
  'geostationary',
]);
const LOOK_SIDES = new Set(['right', 'left', 'both']);
const USUAL_LOOK_SIDES = new Set(['right', 'left']);

const oneOf = (allowed, value) => (allowed.has(value) ? value : null);
const flag = (value) => (typeof value === 'boolean' ? value : null);

/** Degrees off nadir, 0 up to (not including) 90; else null. */
const offNadirDeg = (value) =>
  Number.isFinite(value) && value >= 0 && value < 90 ? value : null;

/**
 * An incidence range `[near, far]`, degrees, frozen: two finite numbers,
 * near below far, both within 0..90; else null.
 */
export function incidenceRange(value) {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [near, far] = value;
  if (!Number.isFinite(near) || !Number.isFinite(far)) return null;
  if (near < 0 || far >= 90 || near >= far) return null;
  return Object.freeze([near, far]);
}

/** An index into `modes`, or null. */
const modeIndex = (value, modes) =>
  Number.isInteger(value) && value >= 0 && value < modes.length ? value : null;

/**
 * Index the pack for matching: exact NORAD numbers first, then name patterns
 * in pack order. A malformed pattern is skipped, not fatal.
 * @param {{entries?: Array<object>}} pack Parsed `imaging_sensors.json`.
 * @returns {{byNorad: Map<number, ImagingSensor>,
 *   patterns: Array<{pattern: RegExp, sensor: ImagingSensor}>}}
 */
export function indexImagingSensors(pack) {
  const byNorad = new Map();
  const patterns = [];
  for (const entry of pack?.entries || []) {
    if (!entry?.id) continue;
    const sensor = Object.freeze({
      id: entry.id,
      label: entry.label || entry.id,
      operator: entry.operator ?? null,
      sensor: entry.sensor || '',
      type: entry.type || '',
      altitudeKm: Number.isFinite(entry.altitudeKm) ? entry.altitudeKm : null,
      modes: Object.freeze(
        (entry.modes || []).map((mode) =>
          Object.freeze(
            'incidenceDeg' in mode
              ? { ...mode, incidenceDeg: incidenceRange(mode.incidenceDeg) }
              : { ...mode },
          ),
        ),
      ),
      narrowestSwathKm: Number.isFinite(entry.narrowestSwathKm)
        ? entry.narrowestSwathKm
        : null,
      swathConfirmed: entry.swathConfirmed === true,
      imagingMode: oneOf(IMAGING_MODES, entry.imagingMode),
      maxOffNadirDeg: offNadirDeg(entry.maxOffNadirDeg),
      lookSide: oneOf(LOOK_SIDES, entry.lookSide),
      usualLookSide: oneOf(USUAL_LOOK_SIDES, entry.usualLookSide),
      incidenceDeg: incidenceRange(entry.incidenceDeg),
      standardMode: modeIndex(entry.standardMode, entry.modes || []),
      usualOffNadirDeg: offNadirDeg(entry.usualOffNadirDeg),
      usualIncidenceDeg: incidenceRange(entry.usualIncidenceDeg),
      tasked: flag(entry.tasked),
      needsDaylight: flag(entry.needsDaylight),
      constellation:
        typeof entry.constellation === 'string' && entry.constellation.trim()
          ? entry.constellation.trim()
          : null,
      sources: Object.freeze([...(entry.sources || [])]),
      unverified: Object.freeze([...(entry.unverified || [])]),
    });
    for (const noradId of entry.match?.norad || []) {
      if (Number.isInteger(noradId) && !byNorad.has(noradId))
        byNorad.set(noradId, sensor);
    }
    if (entry.match?.nameRegex) {
      try {
        patterns.push({ pattern: new RegExp(entry.match.nameRegex), sensor });
      } catch {
        // A bad pattern only loses its name match; NORAD ids still work.
      }
    }
  }
  return { byNorad, patterns };
}

/**
 * The sensor entry for a satellite: by NORAD number, else by its CelesTrak
 * name (upper-cased, trimmed).
 * @param {ReturnType<typeof indexImagingSensors>|null|undefined} index
 * @param {{noradId?: number, name?: string}} satellite
 * @returns {ImagingSensor|null}
 */
export function matchImagingSensor(index, { noradId, name } = {}) {
  if (!index) return null;
  const byId = index.byNorad?.get(noradId);
  if (byId) return byId;
  const text = String(name || '')
    .trim()
    .toUpperCase();
  if (!text) return null;
  for (const { pattern, sensor } of index.patterns || [])
    if (pattern.test(text)) return sensor;
  return null;
}

/**
 * The swath the orbital view may zoom to: the narrowest standard swath, only
 * when it was confirmed on a cited page. An unconfirmed swath keeps the
 * satellite at the base zoom steps.
 * @param {ImagingSensor|null|undefined} sensor
 * @returns {number|null} Kilometres.
 */
export function zoomableSwathKm(sensor) {
  const swathKm = sensor?.narrowestSwathKm;
  return sensor?.swathConfirmed === true &&
    Number.isFinite(swathKm) &&
    swathKm > 0
    ? swathKm
    : null;
}

/**
 * The swath of the sensor's standard mode, the strip the orbital view draws
 * on the ground: that mode's width when it has one, else the narrowest
 * standard swath.
 * @param {ImagingSensor|null|undefined} sensor
 * @returns {number|null} Kilometres.
 */
export function standardSwathKm(sensor) {
  const mode = Number.isInteger(sensor?.standardMode)
    ? sensor.modes?.[sensor.standardMode]
    : null;
  if (Number.isFinite(mode?.swathKm) && mode.swathKm > 0) return mode.swathKm;
  const swathKm = sensor?.narrowestSwathKm;
  return Number.isFinite(swathKm) && swathKm > 0 ? swathKm : null;
}
