// Digitraffic (Fintraffic) AIS: the live feed behind Live Vessels with
// AIS_PROVIDER=digitraffic.
//
// Digitraffic publishes the latest position of each Class A vessel in Finnish
// waters and the Baltic as one GeoJSON collection, and the vessels' static
// data beside it. It is polled, not streamed, so this module turns each poll
// into the AISStream-shaped envelopes `ingestAisStreamEnvelope` already
// reads. The vessel store, its caps and its retention are unchanged.
//
// Coverage is regional and says so (see ais-live.js): no free live AIS feed
// covers the world. Data is CC BY 4.0, credited in src/data/dataCredits.js.
//
// Terms (digitraffic.fi): send a `Digitraffic-User` header, accept gzip, stay
// under 60 requests a minute per IP. One poll here is two requests every 30 s.

import { parseRetryAfterMs } from '../../../src/sources/retryAfter.js';
import { readResponseJsonCapped } from '../../../src/sources/httpBody.js';
import { DEFAULT_CLOCK } from './ais-watchdog.js';
import { AISSTREAM_STALE_MS, AIS_MAX_AHEAD_MS } from './ais-store.js';

export const DIGITRAFFIC_LOCATIONS_URL =
  'https://meri.digitraffic.fi/api/ais/v1/locations';
export const DIGITRAFFIC_VESSELS_URL =
  'https://meri.digitraffic.fi/api/ais/v1/vessels';
/** Positions change every few seconds, but the service caches them for 60 s. */
export const DIGITRAFFIC_POLL_MS = 30_000;
/** Names, types and sizes rarely change; one fetch in ten minutes is plenty. */
export const DIGITRAFFIC_METADATA_MS = 600_000;
/** Shortest wait after a failed one. */
const DIGITRAFFIC_METADATA_RETRY_MS = 60_000;

const DIGITRAFFIC_USER = 'gods-eye-view';
const REQUEST_TIMEOUT_MS = 15_000;
const LOCATIONS_MAX_BYTES = 8 * 1024 * 1024;
const VESSELS_MAX_BYTES = 4 * 1024 * 1024;
/** Wait after the Nth failure in a row; the last rung repeats while down. */
const BACKOFF_MS = Object.freeze([30_000, 60_000, 120_000, 300_000]);

const finite = (value) => {
  const number = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(number) ? number : null;
};

/**
 * A Digitraffic `locations` feature as an AISStream position report, or null
 * when it lacks an MMSI, a position or a fix time. The store reads AIS's own
 * "not available" codes (heading 511, course 360, speed 102.3) as no value.
 * @param {object} feature
 * @returns {object|null}
 */
export function digitrafficPositionEnvelope(feature) {
  const properties = feature?.properties;
  const mmsi = finite(properties?.mmsi ?? feature?.mmsi);
  const [lon, lat] = feature?.geometry?.coordinates ?? [];
  const at = finite(properties?.timestampExternal);
  if (!mmsi || finite(lon) === null || finite(lat) === null || at === null)
    return null;
  return {
    MessageType: 'PositionReport',
    MetaData: {
      MMSI: mmsi,
      latitude: lat,
      longitude: lon,
      time_utc: new Date(at).toISOString(),
    },
    Message: {
      PositionReport: {
        UserID: mmsi,
        Latitude: lat,
        Longitude: lon,
        Sog: properties.sog,
        Cog: properties.cog,
        TrueHeading: properties.heading,
      },
    },
  };
}

/**
 * A Digitraffic `vessels` record as an AISStream static report, or null
 * without an MMSI. Its reference points are AIS's A (bow), B (stern), C
 * (port) and D (starboard) distances to the antenna, which the store sums.
 * @param {object} vessel
 * @returns {object|null}
 */
export function digitrafficStaticEnvelope(vessel) {
  const mmsi = finite(vessel?.mmsi);
  if (!mmsi) return null;
  return {
    MessageType: 'ShipStaticData',
    MetaData: { MMSI: mmsi },
    Message: {
      ShipStaticData: {
        UserID: mmsi,
        Name: vessel.name,
        Type: vessel.shipType,
        ImoNumber: vessel.imo,
        Destination: vessel.destination,
        Dimension: {
          A: vessel.referencePointA,
          B: vessel.referencePointB,
          C: vessel.referencePointC,
          D: vessel.referencePointD,
        },
      },
    },
  };
}

/**
 * Create the Digitraffic poller.
 *
 * It owns no timer: the vessel proxy calls `ensure()` on every request and on
 * its watchdog tick, and a poll starts only when one is due.
 *
 * @param {Object} options
 * @param {(url: string, init: object) => Promise<Response>} [options.fetchImpl]
 * @param {(envelope: object, at?: number) => boolean} options.ingest Hands one
 *   envelope, with its position's time, to the vessel store.
 * @param {{wall: function, mono: function}} [options.clock]
 * @param {(message: string) => void} [options.warn]
 * @param {number} [options.maxAgeMs] Oldest fix still worth storing.
 */
export function createDigitrafficFeed({
  fetchImpl = (...args) => globalThis.fetch(...args),
  ingest,
  clock = DEFAULT_CLOCK,
  warn = () => {},
  maxAgeMs = AISSTREAM_STALE_MS,
}) {
  let status = 'idle';
  let error = null;
  let lastMessageWall = 0;
  let reconnectAttempt = 0;
  let nextAttemptMono = 0;
  let nextMetadataMono = 0;
  let metadataWarned = false;
  /** Bumped by dispose(), so a poll that was out cannot touch what follows. */
  let generation = 0;
  let abort = null;
  let inFlight = null;
  /** MMSI -> the newest fix time already handed to the store. */
  const seen = new Map();

  async function get(url, maxBytes, signal) {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'gzip',
          'Digitraffic-User': DIGITRAFFIC_USER,
        },
        redirect: 'manual',
        signal,
      });
    } catch (cause) {
      throw failure(`Digitraffic request failed: ${cause?.message || cause}`);
    }
    if (response.status === 429) {
      await response.body?.cancel?.().catch(() => {});
      throw failure(
        'Digitraffic rate-limited this client (HTTP 429)',
        parseRetryAfterMs(response.headers.get('retry-after'), clock.wall()),
      );
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      throw failure(`Digitraffic answered HTTP ${response.status}`);
    }
    try {
      return await readResponseJsonCapped(response, maxBytes, signal);
    } catch (cause) {
      throw failure(
        `Digitraffic sent an unreadable body: ${cause?.message || cause}`,
      );
    }
  }

  function failure(message, retryAfterMs = 0) {
    return Object.assign(new Error(message), { retryAfterMs });
  }

  /** Hand the poll's positions to the store, skipping what it already has. */
  function ingestPositions(features) {
    const cutoff = clock.wall() - maxAgeMs;
    const listed = new Set();
    for (const feature of features) {
      const envelope = digitrafficPositionEnvelope(feature);
      if (!envelope) continue;
      const { MMSI: mmsi, time_utc: fixTime } = envelope.MetaData;
      const fixAt = Date.parse(fixTime);
      // A time a little ahead of this clock counts as now.
      const at = Math.min(fixAt, clock.wall());
      listed.add(mmsi);
      // Re-ingesting an unchanged fix would restart its retention, so a
      // vessel that went quiet hours ago would never leave the store.
      const last = seen.get(mmsi);
      if (at <= cutoff || fixAt === last?.fixAt || at <= last?.at) continue;
      // No believable time: taken, it would hide every true one after it.
      if (fixAt > clock.wall() + AIS_MAX_AHEAD_MS) continue;
      envelope.MetaData.time_utc = new Date(at).toISOString();
      if (ingest(envelope, at)) seen.set(mmsi, { fixAt, at });
    }
    for (const mmsi of seen.keys()) if (!listed.has(mmsi)) seen.delete(mmsi);
  }

  async function poll(owner, signal) {
    status = status === 'idle' ? 'connecting' : status;
    const wantMetadata = clock.mono() >= nextMetadataMono;
    const [locations, vessels] = await Promise.all([
      get(DIGITRAFFIC_LOCATIONS_URL, LOCATIONS_MAX_BYTES, signal),
      wantMetadata
        ? get(DIGITRAFFIC_VESSELS_URL, VESSELS_MAX_BYTES, signal).catch(
            (cause) => {
              if (owner !== generation) return null;
              if (!metadataWarned)
                warn(
                  `[Digitraffic] vessel metadata unavailable: ${cause.message}`,
                );
              metadataWarned = true;
              nextMetadataMono =
                clock.mono() +
                Math.max(DIGITRAFFIC_METADATA_RETRY_MS, cause.retryAfterMs);
              return null;
            },
          )
        : null,
    ]);
    if (owner !== generation) return;
    if (!Array.isArray(locations?.features))
      throw failure('Digitraffic returned no feature collection');
    if (Array.isArray(vessels)) {
      metadataWarned = false;
      nextMetadataMono = clock.mono() + DIGITRAFFIC_METADATA_MS;
      for (const record of vessels) {
        const envelope = digitrafficStaticEnvelope(record);
        if (envelope) ingest(envelope);
      }
    }
    ingestPositions(locations.features);
    status = 'live';
    error = null;
    reconnectAttempt = 0;
    lastMessageWall = clock.wall();
    nextAttemptMono = clock.mono() + DIGITRAFFIC_POLL_MS;
  }

  function onFailure(cause) {
    reconnectAttempt += 1;
    error = cause?.message || 'Digitraffic poll failed';
    status = reconnectAttempt > BACKOFF_MS.length ? 'down' : 'reconnecting';
    const wait = BACKOFF_MS[Math.min(reconnectAttempt, BACKOFF_MS.length) - 1];
    nextAttemptMono = clock.mono() + Math.max(wait, cause?.retryAfterMs || 0);
  }

  /**
   * Start a poll if one is due and none is out.
   * @returns {Promise<void>|null} The poll in flight, or null when none is due.
   */
  function ensure() {
    if (inFlight) return inFlight;
    if (clock.mono() < nextAttemptMono) return null;
    const owner = generation;
    abort = new AbortController();
    const signal = AbortSignal.any([
      abort.signal,
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ]);
    const run = poll(owner, signal)
      .catch((cause) => {
        if (owner === generation) onFailure(cause);
      })
      .finally(() => {
        if (inFlight === run) inFlight = null;
      });
    inFlight = run;
    return run;
  }

  /** Forget everything; a restarted dev server re-reads its settings. */
  function dispose() {
    generation += 1;
    abort?.abort();
    abort = null;
    inFlight = null;
    status = 'idle';
    error = null;
    lastMessageWall = 0;
    reconnectAttempt = 0;
    nextAttemptMono = 0;
    nextMetadataMono = 0;
    metadataWarned = false;
    seen.clear();
  }

  /** The same fields the socket watchdog reports to /api/vessels. */
  function snapshot() {
    const waitingMs = Math.max(0, nextAttemptMono - clock.mono());
    return {
      status,
      error,
      lastMessageAt: lastMessageWall || null,
      silentForMs: null,
      reconnectAttempt,
      nextAttemptAt:
        status === 'reconnecting' || status === 'down'
          ? clock.wall() + waitingMs
          : null,
      watchdog: 'armed',
      staleAfterMs: DIGITRAFFIC_POLL_MS * 4,
    };
  }

  return { ensure, dispose, snapshot };
}
