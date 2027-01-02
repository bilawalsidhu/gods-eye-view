// Open Waters AIS: the live feed behind Live Vessels, read for the area in view.
//
// Open Waters combines open government feeds and volunteer receivers. It
// answers for a limited area at a time (100 square degrees without a token,
// 400 with one), so this module asks for a box around what the user is looking
// at, and only when a client asks: with the layer off, or the view too wide,
// nothing is requested.
//
// Each answer is turned into the AISStream-shaped envelopes
// `ingestAisStreamEnvelope` already reads. Data is credited per source in
// src/data/dataCredits.js.
//
// Limits (openwaters.io/api/ais): 20 area requests a minute per address
// without a token, and a client that keeps asking after a 429 is held for
// longer each time. Here one request is out at a time, they start at least
// OPENWATERS_MIN_GAP_MS apart, a box read in the last OPENWATERS_REFRESH_MS is
// not read again, and a refusal stops every request until it has run out.

import { parseRetryAfterMs } from '../../../src/sources/retryAfter.js';
import { readResponseJsonCapped } from '../../../src/sources/httpBody.js';
import { discardBody } from '../common/http.js';
import { providerUserAgent } from '../common/userAgent.js';
import { DEFAULT_CLOCK } from './ais-watchdog.js';
import { AISSTREAM_STALE_MS, AIS_MAX_AHEAD_MS } from './ais-store.js';

export const OPENWATERS_VESSELS_URL = 'https://ais.openwaters.io/v1/vessels';
/** A view still on screen is read again about once a minute, as the layer asks. */
export const OPENWATERS_REFRESH_MS = 50_000;
/** At most ten requests a minute, half of what is allowed without a token. */
export const OPENWATERS_MIN_GAP_MS = 6_000;

const REQUEST_TIMEOUT_MS = 12_000;
/** No request is started for an answer that has waited this long. */
const MAX_WAIT_MS = 10_000;
const MAX_BYTES = 16 * 1024 * 1024;
/** Wait after the Nth failure in a row; the last one repeats while down. */
const BACKOFF_MS = Object.freeze([30_000, 60_000, 120_000, 300_000]);
/** Wait after a refusal that only a changed setting can fix. */
const REFUSED_MS = 3_600_000;
/** On the sphere the ship tools and the map measure distances on. */
const KM_PER_DEGREE = (6371 * Math.PI) / 180;
/** Aids, stations and aircraft are drawn as what they are; net buoys are left out. */
const KINDS = 'vessel,aton,base,sar';

/** How much shorter a degree of longitude is than one of latitude. */
const lonShrink = (lat) => Math.max(Math.cos((lat * Math.PI) / 180), 0.01);

/** The exact box around a view's circle; all longitudes when it holds a pole. */
function boxAround({ lat, lon, radiusKm }) {
  const halfLat = radiusKm / KM_PER_DEGREE;
  const south = lat - halfLat;
  const north = lat + halfLat;
  const sine =
    Math.sin((halfLat * Math.PI) / 180) / Math.cos((lat * Math.PI) / 180);
  if (south <= -90 || north >= 90 || !(sine < 1))
    return {
      south: Math.max(-90, south),
      west: -180,
      north: Math.min(90, north),
      east: 180,
    };
  const halfLon = (Math.asin(sine) * 180) / Math.PI;
  return { south, west: lon - halfLon, north, east: lon + halfLon };
}

/** A box grown to edges that are whole multiples of `1 / parts` degrees. */
function grown({ south, west, north, east }, parts) {
  const down = (edge) => Math.floor(edge * parts) / parts;
  const up = (edge) => Math.ceil(edge * parts) / parts;
  const box = {
    south: Math.max(-90, down(south)),
    west: down(west),
    north: Math.min(90, up(north)),
    east: up(east),
  };
  return box.east - box.west > 360 ? { ...box, west: -180, east: 180 } : box;
}

/**
 * The box to ask for, covering a view: `{ south, west, north, east }`, where
 * `west` may be below -180 and `east` above 180. Its edges are whole degrees,
 * so small moves ask for the same box, or finer where whole degrees would
 * pass `maxAreaSqDeg`. A view that needs more than that gets the largest box
 * allowed about its centre.
 * @param {{lat: number, lon: number, radiusKm: number}} area
 * @param {number} maxAreaSqDeg
 */
export function openWatersBox(area, maxAreaSqDeg) {
  const exact = boxAround(area);
  for (const parts of [1, 10, 100]) {
    const box = grown(exact, parts);
    if ((box.north - box.south) * (box.east - box.west) <= maxAreaSqDeg)
      return box;
  }
  const lat = Math.round(area.lat * 10) / 10;
  const lon = Math.round(area.lon * 10) / 10;
  // As wide as it is tall on the ground, and rounded inwards so it never
  // passes the limit.
  const cos = lonShrink(lat);
  const spanLat = Math.floor(Math.sqrt(maxAreaSqDeg * cos) * 50) / 100;
  const spanLon = Math.floor(Math.sqrt(maxAreaSqDeg / cos) * 50) / 100;
  return {
    south: Math.max(-90, lat - spanLat),
    west: lon - spanLon,
    north: Math.min(90, lat + spanLat),
    east: lon + spanLon,
  };
}

/**
 * How much of a view its box holds: the view's circle, with a smaller radius
 * where the box was cut to the area allowed.
 */
export function openWatersAreaRead(area, maxAreaSqDeg) {
  const { lat, lon, radiusKm } = area;
  const box = openWatersBox(area, maxAreaSqDeg);
  const south = box.south === -90 ? Infinity : lat - box.south;
  const north = box.north === 90 ? Infinity : box.north - lat;
  const radians = Math.PI / 180;
  const side = Math.min(lon - box.west, box.east - lon);
  // The distance from the centre to the meridian the box ends at: a box that
  // holds a pole but not every longitude has no circle around the pole.
  const across =
    box.east - box.west >= 360
      ? Infinity
      : Math.asin(
          Math.sin(Math.min(side, 90) * radians) * Math.cos(lat * radians),
        ) / radians;
  const reachKm = Math.max(0, Math.min(south, north, across)) * KM_PER_DEGREE;
  return { lat, lon, radiusKm: Math.min(radiusKm, reachKm) };
}

/** The box as `bbox` parameters, in two parts where it crosses 180 degrees. */
export function openWatersBboxes({ south, west, north, east }) {
  const part = (from, to) =>
    [south, from, north, to].map((edge) => Number(edge.toFixed(2))).join(',');
  if (west < -180) return [part(west + 360, 180), part(-180, east)];
  if (east > 180) return [part(west, 180), part(-180, east - 360)];
  return [part(west, east)];
}

/** Whether a box holds another, which may be written a turn of the globe away. */
const contains = (outer, inner) =>
  outer.south <= inner.south &&
  outer.north >= inner.north &&
  [-360, 0, 360].some(
    (turn) =>
      outer.west <= inner.west + turn && outer.east >= inner.east + turn,
  );

const finite = (value) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** The AIS message a station of this kind reports its position with. */
function positionMessageType({ kind, mmsi }) {
  if (kind === 'aton') return 'AidsToNavigationReport';
  if (kind === 'base') return 'BaseStationReport';
  // `sar` is also an active distress beacon, which its MMSI tells.
  if (kind === 'sar' && String(mmsi).startsWith('111'))
    return 'StandardSearchAndRescueAircraftReport';
  return 'PositionReport';
}

/**
 * A feature as AISStream envelopes: a vessel's static data, when it has any,
 * then its position. Null without an MMSI, a position or a believable time.
 * @param {object} feature
 * @param {number} [now] The wall clock.
 * @returns {{at: number, envelopes: object[]}|null}
 */
export function openWatersEnvelopes(feature, now = Date.now()) {
  const properties = feature?.properties ?? {};
  const mmsi = finite(properties.mmsi);
  const [lon, lat] = feature?.geometry?.coordinates ?? [];
  // A time a little ahead of this clock counts as now.
  const fixAt = Date.parse(properties.position_at);
  const at = Math.min(fixAt, now);
  if (!mmsi || finite(lon) === null || finite(lat) === null) return null;
  if (!(fixAt <= now + AIS_MAX_AHEAD_MS)) return null;
  const messageType = positionMessageType(properties);
  const envelopes = [];
  const aid = messageType === 'AidsToNavigationReport';
  if (!aid) {
    envelopes.push({
      MessageType: 'ShipStaticData',
      MetaData: { MMSI: mmsi },
      Message: {
        ShipStaticData: {
          UserID: mmsi,
          Name: properties.name,
          Type: properties.type,
          ImoNumber: properties.imo,
          Destination: properties.destination,
          Dimension: { A: properties.length, C: properties.beam },
        },
      },
    });
  }
  envelopes.push({
    MessageType: messageType,
    MetaData: {
      MMSI: mmsi,
      latitude: lat,
      longitude: lon,
      time_utc: new Date(at).toISOString(),
    },
    Message: {
      [messageType]: {
        UserID: mmsi,
        Latitude: lat,
        Longitude: lon,
        Sog: properties.sog,
        Cog: properties.cog,
        TrueHeading: properties.heading,
        ...(aid && { Name: properties.name, Type: properties.type }),
      },
    },
  });
  return { at, envelopes };
}

const SLOW_DOWN_ERROR = 'Open Waters asked this client to slow down (HTTP 429)';
const GATE = Symbol.for('gods-eye-view.openwaters.gate');
const newGate = () => ({
  nextRequestMono: 0,
  slowDownUntilMono: 0,
  slowDownError: null,
});

/**
 * Create the Open Waters reader. It owns no timer and no connection: each
 * `/api/vessels` request calls `load()` with the area it shows.
 *
 * @param {Object} options
 * @param {(url: string, init: object) => Promise<Response>} [options.fetchImpl]
 * @param {(envelope: object, at: number) => boolean} options.ingest Hands one
 *   envelope, with its position's time, to the vessel store.
 * @param {{wall: function, mono: function}} [options.clock]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {{nextRequestMono: number, slowDownUntilMono: number, slowDownError: ?string}} [options.gate]
 *   When the service may be asked next. The process has one, which outlives
 *   the dev server's restarts: Open Waters counts requests by address, and
 *   holds a client longer that asks again after a 429.
 */
export function createOpenWatersFeed({
  fetchImpl = (...args) => globalThis.fetch(...args),
  ingest,
  clock = DEFAULT_CLOCK,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  gate = (globalThis[GATE] ??= newGate()),
}) {
  let status = 'idle';
  let error = null;
  let lastMessageWall = 0;
  let failures = 0;
  /** No request starts before this, after a failure. */
  let refusedUntilMono = 0;
  /** Bumped by dispose(), so a request that was out cannot touch what follows. */
  let generation = 0;
  let abort = null;
  let inFlight = null;
  /** Boxes read lately: `{ box, at, wall }`, `at` on the monotonic clock. */
  let recent = [];

  function failure(
    message,
    { retryAfterMs = 0, refused = false, slowDown = false } = {},
  ) {
    return Object.assign(new Error(message), {
      retryAfterMs,
      refused,
      slowDown,
    });
  }

  async function read(box, token, signal) {
    const url = new URL(OPENWATERS_VESSELS_URL);
    for (const bbox of openWatersBboxes(box))
      url.searchParams.append('bbox', bbox);
    url.searchParams.set('max_age', `${AISSTREAM_STALE_MS / 1000}`);
    url.searchParams.set('kind', KINDS);
    let response;
    try {
      response = await fetchImpl(url.toString(), {
        headers: {
          Accept: 'application/json',
          'User-Agent': providerUserAgent('ais'),
          ...(token && { Authorization: `Bearer ${token}` }),
        },
        redirect: 'manual',
        signal,
      });
    } catch {
      // The cause can quote a header, so it never reaches a page.
      throw failure('Open Waters could not be reached');
    }
    if (!response.ok) {
      const code = response.status;
      const retryAfterMs = parseRetryAfterMs(
        response.headers.get('retry-after'),
        clock.wall(),
      );
      // Noted at once: it holds for the address, whatever becomes of this
      // reader while the body is dropped.
      if (code === 429) slowDown(Math.max(BACKOFF_MS[0], retryAfterMs || 0));
      await discardBody(response);
      if (code === 429)
        throw failure(SLOW_DOWN_ERROR, {
          retryAfterMs,
          slowDown: true,
        });
      if (code === 401)
        throw failure(
          'Open Waters refused the token. Check OPENWATERS_API_TOKEN.',
          { refused: true },
        );
      throw failure(`Open Waters answered HTTP ${code}`, {
        refused: code === 400 || code === 403,
      });
    }
    let payload;
    try {
      payload = await readResponseJsonCapped(response, MAX_BYTES, signal);
    } catch (cause) {
      throw failure(
        `Open Waters sent an unreadable body: ${cause?.message || cause}`,
      );
    }
    if (!Array.isArray(payload?.features))
      throw failure('Open Waters returned no feature collection');
    return payload.features;
  }

  /** Hold every reader for this long, or for as long as one is held already. */
  function slowDown(waitMs) {
    gate.slowDownUntilMono = Math.max(
      gate.slowDownUntilMono,
      clock.mono() + waitMs,
    );
    gate.slowDownError = SLOW_DOWN_ERROR;
  }

  function onFailure(cause) {
    failures += 1;
    error = cause?.message || 'Open Waters request failed';
    const wait = cause?.refused
      ? REFUSED_MS
      : Math.max(
          BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1],
          cause?.retryAfterMs || 0,
        );
    status = cause?.refused
      ? 'config-error'
      : failures > BACKOFF_MS.length
        ? 'down'
        : 'reconnecting';
    refusedUntilMono = clock.mono() + wait;
    if (cause?.slowDown) slowDown(wait);
  }

  async function request(box, token) {
    const owner = generation;
    if (status === 'idle') status = 'connecting';
    abort = new AbortController();
    const signal = AbortSignal.any([
      abort.signal,
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ]);
    gate.nextRequestMono = clock.mono() + OPENWATERS_MIN_GAP_MS;
    try {
      const features = await read(box, token, signal);
      if (owner !== generation) return;
      const cutoff = clock.wall() - AISSTREAM_STALE_MS;
      for (const feature of features) {
        const report = openWatersEnvelopes(feature, clock.wall());
        if (!report || report.at <= cutoff) continue;
        for (const envelope of report.envelopes) ingest(envelope, report.at);
      }
      status = 'live';
      error = null;
      failures = 0;
      lastMessageWall = clock.wall();
      recent.push({ box, at: clock.mono(), wall: lastMessageWall });
    } catch (cause) {
      if (owner === generation) onFailure(cause);
    }
  }

  /** When a box covering this one was last read (wall clock), or null. */
  function covered(box) {
    const since = clock.mono() - OPENWATERS_REFRESH_MS;
    recent = recent.filter(({ at }) => at > since);
    return recent.findLast((entry) => contains(entry.box, box))?.wall ?? null;
  }

  /**
   * Have the ships of an area in the store, asking for them when they were not
   * read lately. Requests take turns; one that would wait too long, or comes
   * during a refusal, is not made.
   * @param {{area: {lat: number, lon: number, radiusKm: number},
   *   token?: string, maxAreaSqDeg: number, signal?: AbortSignal}} wanted
   *   `signal` ends the wait of a client that has gone; no request is made
   *   for it.
   * @returns {Promise<number|null>} When the area's ships were read (wall
   *   clock), or null when they are not in.
   */
  async function load({ area, token = '', maxAreaSqDeg, signal }) {
    const owner = generation;
    const box = openWatersBox(area, maxAreaSqDeg);
    const deadline = clock.mono() + MAX_WAIT_MS;
    while (owner === generation) {
      const readAt = covered(box);
      if (readAt !== null) return readAt;
      const now = clock.mono();
      if (signal?.aborted || now >= deadline) return null;
      if (now < Math.max(refusedUntilMono, gate.slowDownUntilMono)) return null;
      if (inFlight) await inFlight;
      else if (now < gate.nextRequestMono)
        await sleep(gate.nextRequestMono - now);
      else {
        const run = request(box, token).finally(() => {
          if (inFlight === run) inFlight = null;
        });
        inFlight = run;
        await run;
        return owner === generation ? covered(box) : null;
      }
    }
    return null;
  }

  /**
   * Forget everything but the gate; a changed setting or a restarted server
   * starts afresh, and no sooner than the service allows.
   */
  function dispose() {
    generation += 1;
    abort?.abort();
    abort = null;
    inFlight = null;
    status = 'idle';
    error = null;
    lastMessageWall = 0;
    failures = 0;
    refusedUntilMono = 0;
    recent = [];
  }

  /** The same fields the socket watchdog reports to /api/vessels. */
  function snapshot() {
    const now = clock.mono();
    // A new reader under a 429 the one before it was given.
    const held = status === 'idle' && now < gate.slowDownUntilMono;
    const shown = held ? 'reconnecting' : status;
    const waitingMs = Math.max(
      0,
      Math.max(refusedUntilMono, gate.slowDownUntilMono) - now,
    );
    return {
      status: shown,
      error: held ? gate.slowDownError : error,
      lastMessageAt: lastMessageWall || null,
      silentForMs: null,
      reconnectAttempt: failures,
      nextAttemptAt:
        shown === 'reconnecting' || shown === 'down'
          ? clock.wall() + waitingMs
          : null,
      watchdog: 'armed',
      staleAfterMs: OPENWATERS_REFRESH_MS * 3,
    };
  }

  return { load, dispose, snapshot };
}
