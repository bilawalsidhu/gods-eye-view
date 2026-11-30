import {
  OPENSKY_EMITTER_CATEGORY,
  isReadsbGroundTransmitter,
  readAdsbVerticalRateFpm,
} from '../sources/adsbFields.js';
import { FOOT_M, KNOT_MPS } from './units.js';

const FPM_TO_MPS = 0.00508;

// ADS-B emitter category → OpenSky integer category
const EMITTER_CATEGORY_TO_OPENSKY = Object.freeze(
  Object.fromEntries(
    Object.entries(OPENSKY_EMITTER_CATEGORY).map(([code, category]) => [
      category,
      Number(code),
    ]),
  ),
);

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function emitterCategory(value) {
  const category = String(value || '')
    .trim()
    .toUpperCase();
  return EMITTER_CATEGORY_TO_OPENSKY[category] || 0;
}

/**
 * Convert one adsb.lol v2 aircraft record into the OpenSky state-vector shape
 * consumed by the existing Flights renderer.
 * @param {object} aircraft adsb.lol aircraft record.
 * @param {number} nowSeconds Feed response time in epoch seconds.
 * @returns {Array|null} OpenSky-compatible state vector, or null when invalid.
 */
export function normalizeAdsbLolAircraftState(aircraft, nowSeconds) {
  const hex = String(aircraft?.hex || '')
    .trim()
    .toLowerCase();
  const latitude = finiteNumber(aircraft?.lat);
  const longitude = finiteNumber(aircraft?.lon);
  if (
    !hex ||
    latitude === null ||
    longitude === null ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  )
    return null;

  const seenPosition = Math.max(
    0,
    finiteNumber(aircraft?.seen_pos) ?? finiteNumber(aircraft?.seen) ?? NaN,
  );
  const seen = Math.max(0, finiteNumber(aircraft?.seen) ?? seenPosition);
  const onGround = aircraft?.alt_baro === 'ground';
  const barometricFeet = onGround ? null : finiteNumber(aircraft?.alt_baro);
  const geometricFeet = finiteNumber(aircraft?.alt_geom);
  const groundSpeedKnots = finiteNumber(aircraft?.gs);
  const verticalRateFpm = readAdsbVerticalRateFpm(aircraft);
  // A parked or slow aircraft reports no ground track, but often its true
  // heading (surface messages): the way its nose points, which is what an
  // aircraft standing still is drawn by. Magnetic heading is not true north.
  const track =
    finiteNumber(aircraft?.track) ?? finiteNumber(aircraft?.true_heading);

  return [
    hex,
    String(aircraft?.flight || aircraft?.r || '').trim() || null,
    null,
    Number.isFinite(seenPosition)
      ? Math.max(0, nowSeconds - seenPosition)
      : null,
    Number.isFinite(seen) ? Math.max(0, nowSeconds - seen) : null,
    longitude,
    latitude,
    barometricFeet === null ? null : barometricFeet * FOOT_M,
    onGround,
    groundSpeedKnots === null ? null : groundSpeedKnots * KNOT_MPS,
    track,
    verticalRateFpm === null ? null : verticalRateFpm * FPM_TO_MPS,
    null,
    geometricFeet === null ? null : geometricFeet * FOOT_M,
    aircraft?.squawk || null,
    aircraft?.spi === 1,
    0,
    emitterCategory(aircraft?.category),
  ];
}

/**
 * Normalize an adsb.lol point response to an OpenSky-compatible response.
 * Invalid rows and positionless contacts are intentionally excluded.
 * @param {object} payload adsb.lol v2 response.
 * @returns {{time:number,states:Array[],emergencyByIcao?:object,typeByIcao?:object,transmitterByIcao?:string[]}}
 */
export function normalizeAdsbLolPointResponse(payload) {
  const responseNow = finiteNumber(payload?.now);
  const nowSeconds =
    responseNow === null
      ? Math.floor(Date.now() / 1000)
      : Math.floor(
          responseNow > 10_000_000_000 ? responseNow / 1000 : responseNow,
        );
  const aircraft = Array.isArray(payload?.ac) ? payload.ac : [];
  const states = [];
  // Keep the OpenSky vectors unchanged. The regional fallback's extra readsb
  // status and type travel alongside them, keyed only to admitted aircraft.
  const admitted = new Set();
  const statuses = [];
  const types = [];
  const transmitters = [];
  for (const row of aircraft) {
    const state = normalizeAdsbLolAircraftState(row, nowSeconds);
    if (!state) continue;
    states.push(state);
    // The live contract admits the first valid vector for each ICAO. Its
    // status must come from that same row, never an invalid or later duplicate.
    const id = state[0];
    if (admitted.has(id)) continue;
    admitted.add(id);
    if (typeof row.emergency === 'string')
      statuses.push([id, row.emergency.trim().toLowerCase()]);
    const type = typeof row.t === 'string' ? row.t.trim().toUpperCase() : '';
    if (type) types.push([id, type]);
    if (isReadsbGroundTransmitter(row)) transmitters.push(id);
  }
  const emergencyByIcao = Object.fromEntries(statuses);
  const typeByIcao = Object.fromEntries(types);
  return {
    time: nowSeconds,
    states,
    ...(Object.keys(emergencyByIcao).length ? { emergencyByIcao } : {}),
    // The ICAO type designator (readsb `t`), so the aircraft is classed from
    // its first fix instead of after a lookup.
    ...(types.length ? { typeByIcao } : {}),
    // Ground transmitters (emitter category C0, which the state vector's
    // category cannot carry), so they class as ground stations.
    ...(transmitters.length ? { transmitterByIcao: transmitters } : {}),
  };
}
