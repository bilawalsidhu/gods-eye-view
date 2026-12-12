import { normalizeSquawk } from '../../data/aircraftEmergency.js';
import {
  admitRecords,
  cleanText,
  coordinates,
  epoch,
  finite,
} from './contract.js';
import {
  isReadsbGroundTransmitter,
  openSkyAircraftId,
  positionedOpenSkyAircraftId,
  readAdsbVerticalRateFpm,
} from '../adsbFields.js';

/** The aircraft (lowercase ICAO) a state-vector snapshot's id list names. */
const idListCache = new WeakMap();
function listedIds(list) {
  if (!Array.isArray(list)) return EMPTY_IDS;
  let ids = idListCache.get(list);
  if (!ids) {
    ids = new Set(list.map((id) => cleanText(id).toLowerCase()));
    idListCache.set(list, ids);
  }
  return ids;
}
const EMPTY_IDS = new Set();

/**
 * A fix a feed that judges positions itself holds back, `{lat, lon, atMs,
 * sinceMs}` (reported at `atMs`, unix ms, held since `sinceMs`), or null when
 * the hint is not one: neither time may be after the snapshot's (`snapshotMs`),
 * and a snapshot of unknown time takes no hint.
 */
function feedHeldFix(hint, snapshotMs) {
  const lat = finite(hint?.lat),
    lon = finite(hint?.lon),
    atMs = finite(hint?.atMs);
  if (!coordinates(lat, lon) || atMs == null || snapshotMs == null) return null;
  const sinceMs = finite(hint.sinceMs) ?? atMs;
  if (atMs > snapshotMs || sinceMs > snapshotMs) return null;
  return { lat, lon, atMs, sinceMs };
}

/** Normalize the OpenSky state-vector route, including its regional fallback. */
export function normalizeOpenSkyAircraft(row) {
  const id = positionedOpenSkyAircraftId(row);
  if (!id) return null;
  return {
    id,
    reference: id,
    latitude: row[6],
    longitude: row[5],
    callsign: cleanText(row[1]),
    originCountry: cleanText(row[2]),
    positionTimeMs: epoch(row[3], 1000),
    contactTimeMs: epoch(row[4], 1000),
    baroAltitudeM: finite(row[7]),
    ellipsoidAltitudeM: finite(row[13]),
    onGround: row[8] === true,
    speedMps: finite(row[9]),
    courseDeg: finite(row[10]),
    verticalRateMps: finite(row[11]),
    category: finite(row[17]),
    typeCode: null,
    registration: null,
    operator: null,
    squawk: normalizeSquawk(row[14]),
    // State vectors carry no ADS-B emergency field; the squawk stands alone.
    emergency: undefined,
  };
}

const readsbId = (row) => cleanText(row?.hex).toLowerCase();

/** Normalize readsb observations. The caller supplies the source snapshot epoch. */
export function normalizeReadsbAircraft(row, snapshotTimeMs) {
  const id = readsbId(row);
  const latitude = finite(row?.lat),
    longitude = finite(row?.lon);
  if (!id || !coordinates(latitude, longitude)) return null;
  const baroFt = finite(row.alt_baro),
    geoFt = finite(row.alt_geom);
  const speedKts = finite(row.gs),
    rateFtMin = readAdsbVerticalRateFpm(row);
  const seen = finite(row.seen),
    seenPos = finite(row.seen_pos);
  return {
    id,
    reference: id,
    latitude,
    longitude,
    callsign: cleanText(row.flight),
    originCountry: null,
    positionTimeMs:
      snapshotTimeMs == null ? null : snapshotTimeMs - (seenPos ?? 0) * 1000,
    contactTimeMs:
      snapshotTimeMs == null || seen == null
        ? null
        : snapshotTimeMs - seen * 1000,
    baroAltitudeM: baroFt == null ? null : baroFt * 0.3048,
    ellipsoidAltitudeM: geoFt == null ? null : geoFt * 0.3048,
    onGround: cleanText(row.alt_baro).toLowerCase() === 'ground',
    speedMps: speedKts == null ? null : speedKts * 0.514444,
    // No track (parked, slow): the true heading, where the nose points.
    courseDeg: finite(row.track) ?? finite(row.true_heading),
    verticalRateMps: rateFtMin == null ? null : rateFtMin * 0.00508,
    category: row.category ?? null,
    typeCode: cleanText(row.t),
    registration: cleanText(row.r),
    operator: cleanText(row.ownOp),
    squawk: normalizeSquawk(row.squawk),
    emergency: cleanText(row.emergency).toLowerCase() || null,
    // A ground transmitter (`isReadsbGroundTransmitter`) says so.
    ...(isReadsbGroundTransmitter(row) && { transmitter: true }),
  };
}

/**
 * OpenSky allows null longitude/latitude for a contact that is still
 * broadcasting. Strict nulls also reject rows truncated before the position.
 */
function openSkyUnpositionedId(row) {
  return Array.isArray(row) && row[5] === null && row[6] === null
    ? openSkyAircraftId(row)
    : '';
}

export function openSkySnapshot(
  payload,
  {
    source = 'OpenSky Network',
    coverage = 'worldwide upstream snapshot',
    now = Date.now(),
    stale = false,
  } = {},
) {
  const admitted = admitRecords(
    payload?.states,
    (row) => {
      const record = normalizeOpenSkyAircraft(row);
      const statuses = payload?.emergencyByIcao;
      if (record && statuses && Object.hasOwn(statuses, record.id))
        record.emergency = cleanText(statuses[record.id]).toLowerCase() || null;
      // A state vector has no type field; a feed that knows the airframe's
      // ICAO type designator sends it alongside, by ICAO address.
      const types = payload?.typeByIcao;
      if (record && types && Object.hasOwn(types, record.id))
        record.typeCode = cleanText(types[record.id]).toUpperCase() || null;
      // Nor a position source; a feed that estimates some positions (carried
      // on the last course out of receiver range) names those aircraft.
      if (record && listedIds(payload?.estimatedByIcao).has(record.id))
        record.estimated = true;
      // Nor what emits it; a feed names the ground transmitters it hears.
      if (record && listedIds(payload?.transmitterByIcao).has(record.id))
        record.transmitter = true;
      // A feed that judges positions itself names the fix it holds back (the
      // vector is its accepted position) and the jumps it confirmed.
      const holds = payload?.heldByIcao;
      const held =
        record && holds && typeof holds === 'object'
          ? feedHeldFix(
              Object.hasOwn(holds, record.id)
                ? holds[record.id]
                : holds[record.id.toUpperCase()],
              epoch(payload?.time, 1000),
            )
          : null;
      if (held) record.feedHeld = held;
      else if (record && listedIds(payload?.jumpedByIcao).has(record.id))
        record.feedJumped = true;
      return record;
    },
    'OpenSky',
    openSkyUnpositionedId,
  );
  const observedAtMs = epoch(payload?.time, 1000);
  const ageMs = observedAtMs == null ? null : Math.max(0, now - observedAtMs);
  return {
    ...admitted,
    source,
    coverage,
    observedAtMs,
    ageMs,
    stale: stale || (ageMs != null && ageMs > 120000),
    freshness:
      observedAtMs == null
        ? 'unknown'
        : stale || ageMs > 120000
          ? 'stale'
          : 'current',
  };
}

/**
 * readsb omits lat/lon for a contact heard without a current position. Both
 * must be absent; a half or unreadable position still marks the row malformed.
 */
function readsbUnpositionedId(row) {
  return row?.lat == null && row?.lon == null ? readsbId(row) : '';
}

export function readsbSnapshot(
  payload,
  {
    observedAtMs,
    source = 'adsb.lol',
    coverage = 'military upstream snapshot',
    now = Date.now(),
    stale = false,
  } = {},
) {
  const admitted = admitRecords(
    payload?.ac,
    (row) => {
      const record = normalizeReadsbAircraft(row, observedAtMs);
      // A row whose position the feed estimated rather than received.
      if (record && row.estimated === true) record.estimated = true;
      // A feed that judges positions itself: the fix it holds back (the row
      // is its accepted position), or a jump it confirmed.
      const held = record ? feedHeldFix(row.held, observedAtMs) : null;
      if (held) record.feedHeld = held;
      else if (record && row.jumped === true) record.feedJumped = true;
      return record;
    },
    'adsb.lol',
    readsbUnpositionedId,
  );
  const ageMs = observedAtMs == null ? null : Math.max(0, now - observedAtMs);
  return {
    ...admitted,
    source,
    coverage,
    observedAtMs,
    ageMs,
    stale,
    freshness: observedAtMs == null ? 'unknown' : stale ? 'stale' : 'current',
  };
}

/** Track altitude remains barometric; renderers choose a visual ground fallback. */
export function normalizeAircraftTrack(
  rows,
  { baseTimeMs = 0, readsb = false } = {},
) {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    if (!Array.isArray(row)) return [];
    const latitude = finite(row[1]),
      longitude = finite(row[2]);
    const offset = finite(row[0]);
    const observedAtMs =
      offset == null ? null : epoch(baseTimeMs + offset * 1000);
    if (
      !coordinates(latitude, longitude) ||
      observedAtMs == null ||
      observedAtMs <= 0
    )
      return [];
    const altitude = finite(row[3]);
    return [
      {
        latitude,
        longitude,
        observedAtMs,
        baroAltitudeM:
          altitude == null ? null : altitude * (readsb ? 0.3048 : 1),
        ellipsoidAltitudeM: null,
        onGround: readsb
          ? cleanText(row[3]).toLowerCase() === 'ground'
          : row[5] === true,
        // The reported track over the ground: the trail's curve between two
        // points leaves one and reaches the next along it.
        courseDeg: finite(row[readsb ? 5 : 4]),
      },
    ];
  });
}

/** Known source identities are useful for classification even without positions. */
export function readsbIdentities(payload) {
  const admitted = admitRecords(
    payload?.ac,
    (row) => {
      const id = cleanText(row?.hex).toLowerCase();
      return id ? { id } : null;
    },
    'aircraft identities',
  );
  return admitted.records.map((record) => record.id);
}
