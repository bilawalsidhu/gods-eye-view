import { coordinates, epoch, finite, LiveSourceError } from './contract.js';
import { KNOT_MPS } from '../../data/units.js';

/** An MMSI is up to ten digits (AIS carries it in 30 bits); anything else a
 * row names it is not one. */
const MMSI_PATTERN = /^\d{1,10}$/;

/** The row's MMSI when it carries one that looks like an MMSI, else ''. */
function vesselMmsi(row) {
  const text = String(row?.mmsi ?? '').trim();
  return MMSI_PATTERN.test(text) ? text : '';
}

/** A positive measurement, else null. */
function positive(value) {
  const number = finite(value);
  return number !== null && number > 0 ? number : null;
}

/** A row's stable id when its source names none: its MMSI or identifier. */
function defaultVesselId(row) {
  return String(row?.mmsi || row?.input_identifier || '');
}

/** AIS Message 9 unavailable-altitude sentinel (ITU-R M.1371-5: 4095 m; 4094 = 4094 m or higher). */
const AIS_ALTITUDE_UNAVAILABLE_M = 4095;

/** The altitude fields of a row: its own when it reports one, else the sea surface. */
function observationAltitude(row) {
  const altitudeM = finite(row?.altitude);
  if (
    altitudeM === null ||
    altitudeM < 0 ||
    altitudeM >= AIS_ALTITUDE_UNAVAILABLE_M
  )
    return { altitudeM: null, altitudeDatum: 'sea-surface' };
  return {
    altitudeM,
    altitudeDatum: row.altitude_source === 'barometric' ? 'barometric' : 'gnss',
  };
}

/**
 * AIS positions are sea-surface observations, except a search-and-rescue
 * aircraft's that reports its altitude; heading and course are distinct.
 * `id` is the vessel's key; an MMSI is not one (vessels share numbers and a
 * number can move to another hull), so `mmsi` is an attribute, '' when the
 * row has none. A row with no id of its own is keyed by its MMSI.
 */
export function normalizeVesselObservation(row, reference = null, id = null) {
  const key = String(id ?? defaultVesselId(row)).trim();
  const latitude = finite(row?.lat),
    longitude = finite(row?.lon);
  if (!key || !coordinates(latitude, longitude)) return null;
  const mmsi = vesselMmsi(row);
  const speedKts = finite(row.speed);
  return {
    id: key,
    mmsi,
    reference: reference ?? key,
    latitude,
    longitude,
    // A source's own id is not a name: a vessel with none is unnamed.
    name: String(row.name || row.input_name || mmsi || defaultVesselId(row)),
    imo: String(row.imo || ''),
    type: String(row.type_specific || row.type || ''),
    // The broad type beside a detailed one ("Cargo" beside "Oil Products
    // Tanker"), '' when the row names one type only.
    typeBroad: row.type_specific && row.type ? String(row.type) : '',
    destination: String(row.destination || ''),
    // Hull length and beam (metres) when the source reports them.
    lengthM: positive(row.length),
    beamM: positive(row.beam),
    speedMps: speedKts == null ? null : speedKts * KNOT_MPS,
    courseDeg: finite(row.course),
    headingDeg: finite(row.heading),
    observedAtMs:
      epoch(row.last_position_epoch, 1000) ??
      epoch(Date.parse(row.last_position_UTC)),
    // A search-and-rescue aircraft's reported altitude (metres above the sea
    // surface) and what gave it (`gnss` or `barometric`); every other row
    // is on the sea surface.
    ...observationAltitude(row),
    // A virtual aid to navigation: a mark broadcast with nothing there.
    virtual: row.virtual === true,
    // A Message 9 SAR aircraft report, independent of whether altitude is available.
    ...(row.sarAircraft === true && { sarAircraft: true }),
  };
}

/** A `{ lat, lon, radiusKm }` circle, or null when it is not one. */
function areaCircle(area) {
  const lat = finite(area?.lat),
    lon = finite(area?.lon),
    radiusKm = positive(area?.radiusKm);
  return coordinates(lat, lon) && radiusKm ? { lat, lon, radiusKm } : null;
}

/**
 * A vessel snapshot from a `{ rows }` payload. `idFor(row)` gives a row's
 * stable id (its MMSI or identifier by default); rows are deduped by that id,
 * so two vessels sharing an MMSI stay two vessels. A source whose rows carry
 * an id of their own passes it, such as `idFor: (row) => row.uuid || row.mmsi`.
 * `referenceFor(row)` gives the reference its track is asked for by; the id
 * by default.
 */
export function vesselSnapshot(
  payload,
  {
    source = 'AIS',
    coverage = 'received AIS positions',
    idFor = defaultVesselId,
    referenceFor = null,
  } = {},
) {
  if (!Array.isArray(payload?.rows))
    throw new LiveSourceError('malformed', 'Malformed vessel response');
  const rows = payload.rows;
  const records = [],
    ids = new Set();
  for (const row of rows) {
    const record = normalizeVesselObservation(
      row,
      null,
      row && typeof row === 'object' ? idFor(row) : null,
    );
    // A row's track is asked for by its id unless the source says otherwise.
    if (record && referenceFor) record.reference = referenceFor(row);
    if (record && !ids.has(record.id)) {
      records.push(record);
      ids.add(record.id);
    }
  }
  const observedAtMs =
    epoch(payload?.newestPositionAt) ??
    epoch(Date.parse(payload?.newestPositionAt)) ??
    records.reduce(
      (newest, row) => Math.max(newest || 0, row.observedAtMs || 0) || null,
      null,
    );
  return {
    records,
    source,
    coverage,
    complete: records.length === rows.length && !payload?.refreshing,
    rejectedCount: rows.length - records.length,
    observedAtMs,
    // An area read with no vessels in it is as current as one with some.
    freshness: payload?.refreshing
      ? 'stale'
      : observedAtMs == null &&
          !(rows.length === 0 && payload?.countScope === 'view')
        ? 'unknown'
        : 'current',
    stale: Boolean(payload?.refreshing),
    // Connection state is distinct from receipt of a usable position.
    transportStatus:
      typeof payload?.status === 'string' ? payload.status : null,
    lastMessageAt: payload?.lastMessageAt ?? null,
    nextAttemptAt: finite(payload?.nextAttemptAt),
    silentForMs: finite(payload?.silentForMs),
    reconnectAttempt: finite(payload?.reconnectAttempt),
    rawRowCount: rows.length,
    // Why the feed is not delivering, in the server's words.
    feedError: typeof payload?.error === 'string' ? payload.error : null,
    // How far the feed's own coverage reaches, as the server states it.
    countScope:
      typeof payload?.countScope === 'string' ? payload.countScope : null,
    // A feed read for the area asked about: the circle it read, null when it
    // read none. Left out by a feed that holds all of its coverage.
    ...(payload?.areaRead !== undefined && {
      areaRead: areaCircle(payload.areaRead),
    }),
  };
}

export function normalizeVesselTrack(samples) {
  if (!Array.isArray(samples)) return [];
  return samples.flatMap((sample) => {
    const latitude = finite(sample?.lat),
      longitude = finite(sample?.lon);
    if (!coordinates(latitude, longitude)) return [];
    return [
      {
        latitude,
        longitude,
        observedAtMs: epoch(sample?.t, 1000),
        altitudeDatum: 'sea-surface',
      },
    ];
  });
}
