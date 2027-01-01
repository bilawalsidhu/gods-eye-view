import { isRecognizedAisEnvelope } from './ais-stream-adapter.js';
import {
  aidToNavigationTypeName,
  nonVesselKind,
  normalizeMmsi,
} from '../../../src/data/vesselTypes.js';
export const AISSTREAM_CACHE_MAX = 50000;
export const AISSTREAM_STALE_MS = 30 * 60 * 1000;
/** How far ahead of this clock a polled position's time may be: clocks differ. */
export const AIS_MAX_AHEAD_MS = 10 * 60_000;
// A capped snapshot leads with SAR aircraft and distress beacons, up to this
// share of it, so a burst of beacon MMSIs cannot push the ships out.
const AISSTREAM_SAFETY_ROW_SHARE = 0.1;
// Coast and base stations report every few seconds, so they stay the most
// recently updated rows: at most this many are kept. Past the cap the
// station heard longest ago goes, and comes back with its next report.
export const AISSTREAM_STATION_MAX = Math.floor(AISSTREAM_CACHE_MAX / 10);
// Per-MMSI recent-path ring buffers (PRD WS-F F3). Float32 lat/lon (~1m
// precision, fine for 25m thinning) + Uint32 epoch seconds ≈ 12B/sample;
// 64 samples × 50k MMSIs worst case ≈ 38MB. Tracks exist only while the dev
// server runs — this is "recent path", not voyage history.
const AIS_TRACK_SAMPLES = 64;
const AIS_TRACK_MIN_GAP_SEC = 30;
const AIS_TRACK_MIN_MOVE_M = 25;
/** @type {Map<string,object>} */
const _aisStreamVessels = new Map();
/** @type {Map<string,object>} */
const _aisStreamStatic = new Map();
/** @type {Map<string,{lats:Float32Array,lons:Float32Array,times:Uint32Array,head:number,len:number}>} mmsi -> track ring buffer */
const _aisStreamTracks = new Map();
/** @type {Map<string,{lat:number,lon:number,epochSec:number}>} mmsi -> first fix awaiting second (lazy buffer allocation) */
const _aisStreamTrackPending = new Map();
/** @type {Set<string>} The stations' MMSIs, least recently updated first. */
const _aisStreamStations = new Set();

/**
 * Store one parsed AIS envelope.
 *
 * The return value is the feed's ONLY liveness proof, so it is true strictly
 * when the envelope carried a real AIS record. Malformed frames and error
 * envelopes never reach here — the adapter classifies those — and a JSON
 * object without an MMSI proves nothing about the feed.
 *
 * @param {Object} envelope Parsed, non-error AIS envelope.
 * @param {boolean} worldwide Whether the active socket subscribed to the worldwide box.
 * @param {number} [heardAt] When the position was heard (ms), from which its
 *   retention runs. A polled feed passes the fix's own time: its answers
 *   repeat positions that are already old.
 * @returns {boolean} True when an AIS record was recognised.
 */
export function ingestAisStreamEnvelope(
  envelope,
  worldwide = false,
  heardAt = Date.now(),
) {
  // Single shared recognition rule (also used by the adapter's tests), so the
  // liveness predicate that ships is the one under test. An envelope carrying
  // only an MMSI is not proof the feed works.
  if (!isRecognizedAisEnvelope(envelope)) return false;

  const messageType = envelope?.MessageType;
  const message = envelope?.Message?.[messageType] || {};
  const metadata = envelope?.MetaData || envelope?.Metadata || {};
  // AISStream sends the MMSI as a number: a coast station's leading zeros
  // are put back, so its 00 prefix still says what it is.
  const mmsi = normalizeMmsi(
    stringValue(
      metadata.MMSI ?? message.UserID ?? message.UserId ?? message.Mmsi,
    ),
  );
  if (!mmsi) return false;
  // Heard again after the retention window: start afresh, as after a prune.
  const known = _aisStreamVessels.get(mmsi);
  if (known && known._updatedAt < aisExpiryCutoffMs()) dropAisVessel(mmsi);
  // A polled answer can be older than what another one already gave. A time
  // ahead of the clock says only that the clock was set back.
  else if (
    known &&
    known._updatedAt > heardAt &&
    known._updatedAt <= Date.now()
  )
    return true;

  if (messageType === 'ShipStaticData' || messageType === 'StaticDataReport') {
    const previous = _aisStreamStatic.get(mmsi) || {};
    const live = _aisStreamVessels.get(mmsi);
    const liveName = live?.name === `MMSI ${mmsi}` ? '' : live?.name;
    const fields =
      messageType === 'StaticDataReport'
        ? {
            Name:
              message.ReportA?.Valid === false
                ? undefined
                : message.ReportA?.Name,
            Type:
              message.ReportB?.Valid === false
                ? undefined
                : message.ReportB?.ShipType,
            Dimension:
              message.ReportB?.Valid === false
                ? undefined
                : message.ReportB?.Dimension,
          }
        : message;
    const dimensions = aisDimensions(fields.Dimension);
    // Static reports may be partial (including Class B's separate A/B parts).
    // Keep known values in the cache as well as in the current live row.
    const staticData = {
      // The envelope repeats a cached name even on Class B's type-only part.
      // Only an actual static name report replaces a known live name.
      name:
        stringValue(fields.Name ?? fields.ShipName) ||
        liveName ||
        previous.name ||
        stringValue(metadata.ShipName),
      type:
        staticCode(fields.Type ?? fields.ShipType) ||
        staticCode(live?.type) ||
        staticCode(previous.type) ||
        '',
      destination:
        stringValue(fields.Destination) ||
        live?.destination ||
        previous.destination ||
        '',
      imo:
        staticCode(fields.ImoNumber ?? fields.IMO) ||
        staticCode(live?.imo) ||
        staticCode(previous.imo) ||
        '',
      length: dimensions.length ?? live?.length ?? previous.length ?? null,
      beam: dimensions.beam ?? live?.beam ?? previous.beam ?? null,
    };
    _aisStreamStatic.set(mmsi, staticData);
    mergeAisStaticIntoLiveVessel(mmsi, staticData);
    // AISStream repeats the last known position in a static message's
    // MetaData, but the message has no speed, course or heading and is not a
    // new fix. Rebuilding a tracked vessel from it would blank its motion and
    // restamp its position time, so only merge the static fields.
    if (_aisStreamVessels.has(mmsi)) return true;
  }

  const lat = numberValue(
    metadata.latitude ?? metadata.Latitude ?? message.Latitude,
  );
  const lon = numberValue(
    metadata.longitude ?? metadata.Longitude ?? message.Longitude,
  );
  // A positionless but well-formed record (static data, or a transponder
  // without a fix) is still the feed delivering AIS traffic, so it counts as
  // liveness.
  if (!isAvailableAisPosition(lat, lon)) return true;

  const staticData = _aisStreamStatic.get(mmsi) || {};
  const aidReport = messageType === 'AidsToNavigationReport';
  const sarReport = messageType === 'StandardSearchAndRescueAircraftReport';
  // Delete then set: a Map keeps insertion order, so the cap evicts the least
  // recently updated vessel first.
  _aisStreamVessels.delete(mmsi);
  const row = {
    lat,
    lon,
    name:
      (aidReport && aidNameFromAis(message)) ||
      vesselNameFromAis(metadata, message, staticData) ||
      `MMSI ${mmsi}`,
    mmsi,
    imo: stringValue(message.ImoNumber ?? message.IMO ?? staticData.imo),
    // An aid-to-navigation report's type is the kind of aid (0 to 31), not
    // a ship type: it is carried as the aid's name ("Cardinal Mark N").
    type: aidReport
      ? aidToNavigationTypeName(message.Type)
      : vesselTypeFromAis(message, staticData),
    destination: stringValue(message.Destination ?? staticData.destination),
    length: staticData.length ?? null,
    beam: staticData.beam ?? null,
    speed: (sarReport ? aircraftSpeedOverGround : normalizedSpeedOverGround)(
      message.Sog ?? message.SOG,
    ),
    course: normalizedCourseOverGround(message.Cog ?? message.COG),
    heading: normalizedHeading(message.TrueHeading ?? message.Heading),
    last_position_UTC: normalizeAisTimestamp(
      metadata.time_utc ?? metadata.TimeUtc,
    ),
    // Use the AIS message's own report time, not server ingest wall-clock —
    // trail spacing and dead reckoning depend on true fix epochs.
    last_position_epoch: aisEpochSeconds(metadata.time_utc ?? metadata.TimeUtc),
    // A virtual aid is broadcast where nothing physical stands. Only such a
    // row carries the field, so ship rows stay their size.
    ...(aidReport && message.VirtualAtoN === true && { virtual: true }),
    // A Message 9 SAR aircraft report keeps its aircraft identity even when
    // altitude is reported unavailable (4095); only such a row carries it.
    ...(sarReport && { sarAircraft: true }),
    // A SAR aircraft's altitude (metres) and whether its barometer gave it
    // rather than its GNSS receiver; only such a row carries them.
    ...(sarReport && aircraftAltitude(message)),
    _updatedAt: heardAt,
    _worldwide: worldwide,
  };
  row._kind = rowKind(row);
  _aisStreamVessels.set(mmsi, row);
  keepStationsCapped(mmsi, row);

  appendAisTrackSample(
    mmsi,
    lat,
    lon,
    aisEpochSeconds(metadata.time_utc ?? metadata.TimeUtc),
  );

  // A full cache gives up the row heard longest ago, whatever it is.
  while (_aisStreamVessels.size > AISSTREAM_CACHE_MAX)
    evictAisVessel(_aisStreamVessels.keys().next().value);
  return true;
}

/**
 * ITU-R M.1371 reports "position not available" as latitude 91 and longitude
 * 181. Both are finite, so without a range check a transponder with no fix is
 * drawn near the pole and seeds its trail with that point.
 */
function isAvailableAisPosition(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
  );
}

/** Drop a vessel and everything kept for it. */
function dropAisVessel(mmsi) {
  evictAisVessel(mmsi);
  _aisStreamStatic.delete(mmsi);
}

/** Drop a vessel's row and track, keeping its static entry for its return. */
function evictAisVessel(mmsi) {
  _aisStreamVessels.delete(mmsi);
  _aisStreamStations.delete(mmsi);
  _aisStreamTracks.delete(mmsi);
  _aisStreamTrackPending.delete(mmsi);
}

/** Rows last updated before this moment have expired. */
function aisExpiryCutoffMs() {
  return Date.now() - AISSTREAM_STALE_MS;
}

/**
 * Parses an AISStream UTC timestamp into epoch seconds (fallback: now).
 */
function aisEpochSeconds(value) {
  const ms = Date.parse(normalizeAisTimestamp(value));
  return Number.isFinite(ms)
    ? Math.floor(ms / 1000)
    : Math.floor(Date.now() / 1000);
}

/**
 * Appends a thinned position sample to a vessel's track ring buffer.
 * Buffers allocate lazily on the second fix (most MMSIs are seen once);
 * samples are kept only when >=AIS_TRACK_MIN_GAP_SEC and
 * >=AIS_TRACK_MIN_MOVE_M from the previous stored sample, so anchored
 * vessels collapse to a single point.
 */
function appendAisTrackSample(mmsi, lat, lon, epochSec) {
  let track = _aisStreamTracks.get(mmsi);
  if (!track) {
    const pending = _aisStreamTrackPending.get(mmsi);
    // A first fix older than the retention window must not seed a track.
    const pendingCutoffSec = Math.floor(aisExpiryCutoffMs() / 1000);
    if (!pending || pending.epochSec < pendingCutoffSec) {
      _aisStreamTrackPending.set(mmsi, { lat, lon, epochSec });
      return;
    }
    if (epochSec - pending.epochSec < AIS_TRACK_MIN_GAP_SEC) return;
    if (
      approxMetersBetween(pending.lat, pending.lon, lat, lon) <
      AIS_TRACK_MIN_MOVE_M
    )
      return;
    track = {
      lats: new Float32Array(AIS_TRACK_SAMPLES),
      lons: new Float32Array(AIS_TRACK_SAMPLES),
      times: new Uint32Array(AIS_TRACK_SAMPLES),
      head: 0,
      len: 0,
    };
    _aisStreamTracks.set(mmsi, track);
    _aisStreamTrackPending.delete(mmsi);
    writeAisTrackSample(track, pending.lat, pending.lon, pending.epochSec);
    writeAisTrackSample(track, lat, lon, epochSec);
    return;
  }

  const lastIdx = (track.head - 1 + AIS_TRACK_SAMPLES) % AIS_TRACK_SAMPLES;
  const lastEpoch = track.times[lastIdx];
  if (epochSec - lastEpoch < AIS_TRACK_MIN_GAP_SEC) return;
  if (
    approxMetersBetween(track.lats[lastIdx], track.lons[lastIdx], lat, lon) <
    AIS_TRACK_MIN_MOVE_M
  )
    return;
  writeAisTrackSample(track, lat, lon, epochSec);
}

function writeAisTrackSample(track, lat, lon, epochSec) {
  track.lats[track.head] = lat;
  track.lons[track.head] = lon;
  track.times[track.head] = epochSec;
  track.head = (track.head + 1) % AIS_TRACK_SAMPLES;
  track.len = Math.min(track.len + 1, AIS_TRACK_SAMPLES);
}

/**
 * Reads a vessel's accumulated track in chronological order.
 * @returns {Array<{lat:number,lon:number,t:number}>}
 */
export function readAisTrack(number) {
  const mmsi = normalizeMmsi(number);
  const track = _aisStreamTracks.get(mmsi);
  if (!track || !track.len) return [];
  // Hide an expired vessel's track, as aisStreamRows hides its row.
  const row = _aisStreamVessels.get(mmsi);
  if (!row || row._updatedAt < aisExpiryCutoffMs()) return [];
  const samples = [];
  const start =
    (track.head - track.len + AIS_TRACK_SAMPLES) % AIS_TRACK_SAMPLES;
  for (let i = 0; i < track.len; i++) {
    const idx = (start + i) % AIS_TRACK_SAMPLES;
    samples.push({
      lat: track.lats[idx],
      lon: track.lons[idx],
      t: track.times[idx],
    });
  }
  return samples;
}

/** Equirectangular distance approximation — plenty for 25m thinning. */
function approxMetersBetween(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * 111320;
  const dLon =
    (lon2 - lon1) * 111320 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  return Math.hypot(dLat, dLon);
}

function mergeAisStaticIntoLiveVessel(mmsi, staticData) {
  const existing = _aisStreamVessels.get(mmsi);
  if (!existing) return;
  if (staticData.name) existing.name = staticData.name;
  if (staticData.type) existing.type = staticData.type;
  if (staticData.destination) existing.destination = staticData.destination;
  if (staticData.imo) existing.imo = staticData.imo;
  if (staticData.length) existing.length = staticData.length;
  if (staticData.beam) existing.beam = staticData.beam;
  // A row's _kind is its nonVesselKind, kept with its type, destination and altitude.
  existing._kind = rowKind(existing);
  keepStationsCapped(mmsi, existing);
}

/** Non-vessel kind of a stored AISStream row (`altitude` maps to `altitudeM`). */
function rowKind(row) {
  return nonVesselKind({
    type: row.type,
    typeBroad: row.typeBroad,
    mmsi: row.mmsi,
    destination: row.destination,
    virtual: row.virtual,
    sarAircraft: row.sarAircraft,
    altitudeM: row.altitude,
  });
}

/**
 * Note a row just stored or retyped: a station goes to the back of the
 * stations' queue, and the least recently updated station beyond
 * AISSTREAM_STATION_MAX is dropped.
 */
function keepStationsCapped(mmsi, row) {
  _aisStreamStations.delete(mmsi);
  if (row._kind !== 'station') return;
  _aisStreamStations.add(mmsi);
  while (_aisStreamStations.size > AISSTREAM_STATION_MAX)
    evictAisVessel(_aisStreamStations.values().next().value);
}

/**
 * A static report's hull size from its AIS dimensions: the antenna's
 * distances to bow (A), stern (B), port (C) and starboard (D), in metres.
 * Zero is AIS's "not available", so a side missing its two parts has none.
 * @param {{A?: number, B?: number, C?: number, D?: number}|undefined} dimension
 * @returns {{length: number|null, beam: number|null}}
 */
function aisDimensions(dimension) {
  const part = (value) => {
    const number = numberValue(value);
    return number !== null && number > 0 ? number : 0;
  };
  const length = part(dimension?.A) + part(dimension?.B);
  const beam = part(dimension?.C) + part(dimension?.D);
  return { length: length > 0 ? length : null, beam: beam > 0 ? beam : null };
}

function vesselNameFromAis(metadata, message, staticData = {}) {
  return stringValue(
    metadata.ShipName ??
      message.Name ??
      message.ShipName ??
      message.ReportA?.Name ??
      staticData.name,
  );
}

/**
 * An aid's whole name: an aid-to-navigation report carries the first 20
 * characters in `Name` and the rest, up to 14 more, in `NameExtension`.
 */
function aidNameFromAis(message) {
  const name = stringValue(message.Name);
  return name ? stringValue(name + stringValue(message.NameExtension)) : '';
}

function vesselTypeFromAis(message, staticData = {}) {
  return stringValue(
    message.Type ??
      message.ShipType ??
      message.ReportB?.ShipType ??
      staticData.type,
  );
}

/**
 * Fresh vessels received under the worldwide subscription and the latest
 * receive time. Excludes what is not a vessel (aids to navigation, stations,
 * aircraft and beacons). Null when there are none.
 * @returns {?{count: number, at: number}}
 */
export function aisStreamVesselCount() {
  const cutoff = Date.now() - AISSTREAM_STALE_MS;
  let count = 0;
  let at = 0;
  for (const row of _aisStreamVessels.values()) {
    if (!row._worldwide || row._updatedAt < cutoff || row._kind !== null)
      continue;
    count++;
    if (row._updatedAt > at) at = row._updatedAt;
  }
  return count ? { count, at } : null;
}

/** Whether a row is within an area, near enough for deciding what to keep. */
function rowWithin(row, { lat, lon, radiusKm }) {
  const dLon = Math.abs(((row.lon - lon + 540) % 360) - 180);
  return (
    Math.hypot(row.lat - lat, dLon * Math.cos((lat * Math.PI) / 180)) *
      111.32 <=
    radiusKm
  );
}

/**
 * The current rows, newest first, in runs: SAR aircraft and distress beacons
 * first, up to a tenth of the request; then every vessel; then the rest of
 * those, then aids to navigation, stations and platforms. A capped request
 * keeps a distress signal and never gives up a ship for a buoy.
 * @param {number} maxRows
 * @param {Array<{lat: number, lon: number, radiusKm: number}>} [areas] Where
 *   the client is looking, and what was read of it: a vessel in more of them
 *   comes first, so a cap never gives it up for a newer one elsewhere.
 * @returns {{rows: Array<object>, truncated: boolean, worldwideVesselCount: ?number,
 *   worldwideVesselCountAt: ?string}}
 *   The worldwide ship total is unknown if any fresh ship was heard regionally.
 */
export function aisStreamRows(maxRows, areas = []) {
  const cutoff = aisExpiryCutoffMs();
  const safety = [];
  const vessels = [];
  const fixed = [];
  let allShipsWorldwide = true;
  for (const row of _aisStreamVessels.values()) {
    if (row._updatedAt < cutoff) continue;
    const kind = row._kind;
    if (kind === null) {
      vessels.push(row);
      allShipsWorldwide &&= row._worldwide;
    } else if (kind === 'aircraft' || kind === 'beacon') safety.push(row);
    else fixed.push(row);
  }
  const newestFirst = (a, b) => b._updatedAt - a._updatedAt;
  safety.sort(newestFirst);
  vessels.sort(newestFirst);
  if (areas.length && safety.length + vessels.length > maxRows) {
    const inAreas = new Map(
      vessels.map((row) => [
        row,
        areas.filter((area) => rowWithin(row, area)).length,
      ]),
    );
    vessels.sort((a, b) => inAreas.get(b) - inAreas.get(a));
  }
  const head = safety.splice(
    0,
    Math.floor(maxRows * AISSTREAM_SAFETY_ROW_SHARE),
  );
  if (head.length + vessels.length + safety.length < maxRows)
    fixed.sort(newestFirst);
  const truncated =
    head.length + vessels.length + safety.length + fixed.length > maxRows;
  const rows = head
    .concat(vessels, safety, fixed)
    .slice(0, maxRows)
    .map(({ _updatedAt, _worldwide, _kind, ...row }) => row);
  const worldwideVesselCount =
    allShipsWorldwide && vessels.length ? vessels.length : null;
  return {
    rows,
    truncated,
    worldwideVesselCount,
    worldwideVesselCountAt:
      truncated && worldwideVesselCount ? newestAisPositionAt(vessels) : null,
  };
}

/**
 * Drop expired vessels, then trim static entries without a vessel row to the
 * cap. This walks every row, so it runs on the AIS watchdog tick (ais-live.js)
 * rather than per message, and it is the only bound on those static entries.
 */
export function pruneAisStreamCache() {
  const cutoff = aisExpiryCutoffMs();
  for (const [mmsi, row] of _aisStreamVessels) {
    if (row._updatedAt < cutoff) dropAisVessel(mmsi);
  }
  // Static data ahead of a first position, or kept for a vessel the cap
  // evicted, waits for a position, up to the cap, in order of first arrival.
  for (const mmsi of _aisStreamStatic.keys()) {
    if (_aisStreamStatic.size <= AISSTREAM_CACHE_MAX) break;
    if (!_aisStreamVessels.has(mmsi)) _aisStreamStatic.delete(mmsi);
  }
}

/** Forget every vessel, for a feed whose coverage replaces the last one's. */
export function clearAisStreamCache() {
  _aisStreamVessels.clear();
  _aisStreamStatic.clear();
  _aisStreamTracks.clear();
  _aisStreamTrackPending.clear();
  _aisStreamStations.clear();
}

/** Map sizes, for tests. */
export function aisStreamCacheStats() {
  return {
    vessels: _aisStreamVessels.size,
    statics: _aisStreamStatic.size,
    tracks: _aisStreamTracks.size,
    pendingTracks: _aisStreamTrackPending.size,
    stations: _aisStreamStations.size,
  };
}

export function newestAisPositionAt(rows) {
  // Rows are not in time order: the safety run of aircraft and beacons leads.
  // A row's epoch is its fix time in whole seconds, never below it, so a row
  // whole seconds behind the newest needs no parsing.
  let newest = null;
  let newestMs = -Infinity;
  let newestSec = -Infinity;
  for (const { last_position_UTC: at, last_position_epoch: epoch } of rows) {
    if (!at || epoch < newestSec) continue;
    const ms = Date.parse(at);
    if (newest === null || ms > newestMs) {
      newest = at;
      newestMs = ms;
      newestSec = Math.floor(ms / 1000);
    }
  }
  return newest;
}

function stringValue(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

// AIS uses zero for unavailable ship type and IMO, not as a replacement value.
function staticCode(value) {
  const number = numberValue(value);
  return Number.isInteger(number) && number > 0 ? String(number) : '';
}

function numberValue(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizedHeading(value) {
  const heading = numberValue(value);
  return heading !== null && heading >= 0 && heading <= 360 ? heading : null;
}

/**
 * Speed over ground in knots, or null when the report carries AIS's "not
 * available" code. ITU-R M.1371 encodes SOG in 0.1-knot units where 1022 means
 * "102.2 knots or higher" and 1023 means unavailable, so 102.3 is a sentinel
 * and not a reading. It is finite, so every consumer would otherwise treat it
 * as a genuine speed.
 */
function normalizedSpeedOverGround(value) {
  const speed = numberValue(value);
  return speed !== null && speed >= 0 && speed < 102.3 ? speed : null;
}

// A SAR aircraft report (message 9) gives SOG in whole knots, where 1022
// means "1022 knots or higher" and 1023 is "not available".
function aircraftSpeedOverGround(value) {
  const speed = numberValue(value);
  return speed !== null && speed >= 0 && speed < 1023 ? speed : null;
}

/**
 * A SAR aircraft report's (message 9) altitude, as `{altitude,
 * altitude_source}`: metres, where 4095 is "not available" and 4094 means
 * "4094 m or higher", and `barometric` when `AltFromBaro` is set, else
 * `gnss`. Empty when it gives none.
 */
function aircraftAltitude(message) {
  const altitude = numberValue(message.Altitude);
  if (altitude === null || altitude < 0 || altitude >= 4095) return {};
  return {
    altitude,
    altitude_source: message.AltFromBaro === true ? 'barometric' : 'gnss',
  };
}

/**
 * Course over ground in degrees, or null when the report carries AIS's "not
 * available" code (3600 in 0.1-degree units, i.e. 360). Valid courses stop at
 * 359.9; heading keeps its own separate sentinel of 511.
 */
function normalizedCourseOverGround(value) {
  const course = numberValue(value);
  return course !== null && course >= 0 && course < 360 ? course : null;
}

function normalizeAisTimestamp(value) {
  const text = stringValue(value);
  if (!text) return new Date().toISOString();
  const normalized = text.replace(' +0000 UTC', 'Z').replace(' UTC', 'Z');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime())
    ? new Date().toISOString()
    : date.toISOString();
}
