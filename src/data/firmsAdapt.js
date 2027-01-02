/**
 * Adapter from /api/firms proxy records (src/data/firmsCsv.js shape) to the
 * internal fire-record shape the Active Fires layer (src/layers/firms/)
 * renders. Pure — no Cesium.
 */
import { acquisitionMsUtc } from './firmsCsv.js';

/**
 * Map proxy fire records into internal fire records. Records with missing,
 * non-numeric or out-of-range (WGS84) coordinates are skipped; `index` is the post-skip position
 * (it keys pick ids and context-store ids, so it must stay sequential).
 * `contextEntity`/`position` start null and are lazily filled by the layer,
 * as are the fields declared unset after them.
 * @param {?Array<Object>} records - /api/firms `fires` array.
 * @param {{records: ?Array<Object>, fires: Array<Object>}|null} [before] - The
 *   records adapted last and what they became. Where a source hands the same
 *   record again (the same object, in the same order as before), its fire
 *   takes over what was worked out from the record alone: its fields, detection
 *   key, metric, card id and anchor point.
 * @returns {Array<Object>} Internal fire records.
 */
export function adaptFirmsRecords(records, before = null) {
  const fires = [];
  if (!Array.isArray(records)) return fires;
  const acqCache = new Map();
  // The fires before by their records' places, but where some were skipped.
  // Nor are they of use where a source fills one array again: the records it
  // held before are not known.
  const held =
    before?.records !== records &&
    before?.records?.length === before?.fires?.length
      ? before
      : null;
  // Where the records before go on from: later records follow those held, and
  // earlier ones come before them.
  let next = held ? Math.max(0, held.records.indexOf(records[0])) : 0;
  for (const record of records) {
    // None past the last held, which an empty entry would match.
    const known =
      held && held.records[next] === record ? held.fires[next] : undefined;
    if (known) {
      // Read before: what its record says was worked out then.
      next++;
      fires.push(
        fireOf(
          fires.length,
          known.lat,
          known.lon,
          known.provider,
          known.frp,
          known.confidence,
          known.confidenceIsNumeric,
          known.brightness,
          known.night,
          known.acqMs,
          known.sensor,
          known.satellite,
          known,
        ),
      );
      continue;
    }
    const lat = Number(record?.lat);
    const lon = Number(record?.lon);
    if (
      !hasCoordinateValue(record?.lat) ||
      !hasCoordinateValue(record?.lon) ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    )
      continue;
    const conae = record.provider === 'conae-goes';
    fires.push(
      fireOf(
        fires.length,
        lat,
        lon,
        conae ? 'conae-goes' : 'firms',
        conae ? optionalNumber(record.frp) : finiteNumber(record.frp),
        conae ? null : normalizeConfidence(record.confidence),
        hasCoordinateValue(record.confidence) &&
          Number.isFinite(Number(record.confidence)),
        conae
          ? optionalNumber(record.brightness)
          : finiteNumber(record.brightness),
        record.daynight === 'N',
        conae
          ? Number.isFinite(record.acqMs)
            ? record.acqMs
            : 0
          : parseAcquisitionMs(record.acqDate, record.acqTime, acqCache),
        normalizeSensor(record.instrument),
        typeof record.satellite === 'string' ? record.satellite : '',
        null,
      ),
    );
  }
  return fires;
}

/** One fire, made in one place so that all have one shape. */
function fireOf(
  index,
  lat,
  lon,
  provider,
  frp,
  confidence,
  confidenceIsNumeric,
  brightness,
  night,
  acqMs,
  sensor,
  satellite,
  known,
) {
  return {
    index,
    lat,
    lon,
    provider,
    frp,
    confidence,
    confidenceIsNumeric,
    brightness,
    night,
    acqMs,
    sensor,
    satellite,
    contextEntity: null,
    position: null,
    // The fields the layer fills as it draws and lists the fire, declared
    // here in one order, unset: added as each was first needed, the fires
    // came to differ in which they had and in what order, and a read of a
    // number at code that meets fires of many shapes boxes it.
    positionHeight: undefined,
    cullPosition: undefined,
    _anchorPoint: known?._anchorPoint,
    _anchorPointOf: known?._anchorPointOf,
    // The anchor point pinned while the detection walk lists it.
    _pinnedPoint: undefined,
    _detKey: known?._detKey,
    _detMetric: known?._detMetric,
    _detCardId: known?._detCardId,
    _detSelCardId: undefined,
  };
}

/**
 * Normalize FIRMS confidence to 0..1. VIIRS reports the categorical strings
 * low/nominal/high (`l`/`n`/`h`); MODIS reports 0..100 numeric.
 * @param {*} value - Raw confidence property.
 * @returns {number} Confidence in 0..1.
 */
export function normalizeConfidence(value) {
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'low' || text === 'l') return 0.3;
    if (text === 'nominal' || text === 'n') return 0.6;
    if (text === 'high' || text === 'h') return 0.9;
    const numeric = Number(text);
    return Number.isFinite(numeric) ? clamp01(numeric / 100) : 0;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? clamp01(numeric / 100) : 0;
}

/**
 * Parse acq_date ("YYYY-MM-DD") + acq_time (unpadded "HHMM", UTC) into epoch
 * ms. Memoized per unique date:time pair — granule timestamps repeat heavily.
 * @param {*} date - acq_date property.
 * @param {*} time - acq_time property.
 * @param {Map<string, number>} [cache] - Per-batch memo cache.
 * @returns {number} Epoch milliseconds, or 0 when unparseable.
 */
export function parseAcquisitionMs(date, time, cache = new Map()) {
  const key = `${date}:${time ?? ''}`;
  let ms = cache.get(key);
  if (ms === undefined) {
    ms = acquisitionMsUtc(date, time) || 0;
    cache.set(key, ms);
  }
  return ms;
}

/**
 * Map sensor/instrument strings to a short display sensor name.
 * @param {*} value - Raw instrument property.
 * @returns {string}
 */
export function normalizeSensor(value) {
  const text = String(value || '').toUpperCase();
  if (text.includes('VIIRS')) return 'VIIRS';
  if (text.includes('MODIS')) return 'MODIS';
  return text ? text.slice(0, 12) : '';
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

// Same rule as parseFirmsCsv: a blank or non-numeric value is not a zero.
function hasCoordinateValue(value) {
  return (
    typeof value === 'number' ||
    (typeof value === 'string' && value.trim() !== '')
  );
}

function optionalNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
