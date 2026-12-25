/**
 * @file Read-only local Cursor-on-Target (CoT) tap.
 *
 * The operator names one local address in `LOCAL_COT_TAP` (`host:port`, the
 * same loopback / RFC1918 / `.local` rule as the other receiver taps). The
 * server opens a plain TCP connection, reads CoT `<event>` documents, keeps
 * the latest report per uid until its CoT `stale` time, and serves the live
 * tracks at `/api/local-cot/tracks`. It never writes to the socket, never
 * publishes anything back, and never takes an address from the browser.
 *
 * Out of scope on purpose: TLS and client certificates (put a local relay in
 * front of a TAK Server), publishing CoT, and persistent server bridges.
 * @module server/providers/cotTap
 */
import net from 'node:net';
import { parseTapAddress } from './tapAddress.js';

export const COT_TAP_ROUTE = '/api/local-cot/tracks';
const COT_TAP_ENV = 'LOCAL_COT_TAP';
const MAX_BUFFER_BYTES = 1024 * 1024;
const MAX_EVENT_BYTES = 64 * 1024;
const DEFAULT_MAX_TRACKS = 2000;
/** Used when an event carries no usable `stale`: keep it this long after receipt. */
const NO_STALE_KEEP_MS = 5 * 60 * 1000;
const RECONNECT_MIN_MS = 2_000;
const RECONNECT_MAX_MS = 60_000;
const LOG_PREFIX = '[local-cot]';
const EVENT_OPEN = '<event';
const EVENT_CLOSE = '</event>';

/**
 * Pull complete `<event>` documents out of a stream buffer. A chunk may end
 * anywhere, including inside the opening `<event` tag, so any trailing prefix
 * of `<event` is kept in `rest` for the next chunk.
 * @param {string} buffer
 * @returns {{events: string[], rest: string}}
 */
export function extractCotEvents(buffer) {
  const events = [];
  let text = String(buffer ?? '');
  for (;;) {
    const open = text.indexOf(EVENT_OPEN);
    if (open === -1) {
      return { events, rest: trailingEventPrefix(text) };
    }
    const next = text.charAt(open + EVENT_OPEN.length);
    if (next && !/[\s>/]/.test(next)) {
      // `<eventfoo`: not an event element; skip past this marker.
      text = text.slice(open + EVENT_OPEN.length);
      continue;
    }
    const close = text.indexOf(EVENT_CLOSE, open);
    const selfClose = findSelfClosingEnd(text, open);
    let end = -1;
    if (selfClose !== -1 && (close === -1 || selfClose < close))
      end = selfClose;
    else if (close !== -1) end = close + EVENT_CLOSE.length;
    if (end === -1) return { events, rest: text.slice(open) };
    const xml = text.slice(open, end);
    if (xml.length <= MAX_EVENT_BYTES) events.push(xml);
    text = text.slice(end);
  }
}

function trailingEventPrefix(text) {
  for (
    let len = Math.min(EVENT_OPEN.length - 1, text.length);
    len > 0;
    len -= 1
  ) {
    if (EVENT_OPEN.startsWith(text.slice(text.length - len)))
      return text.slice(text.length - len);
  }
  return '';
}

/** End index of `<event .../>` when the opening tag is self-closing, else -1. */
function findSelfClosingEnd(text, open) {
  const gt = text.indexOf('>', open);
  if (gt === -1) return -1;
  return text.charAt(gt - 1) === '/' ? gt + 1 : -1;
}

const ENTITIES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
};
function decodeEntities(value) {
  return String(value).replace(
    /&(?:amp|lt|gt|quot|apos);/g,
    (m) => ENTITIES[m],
  );
}

function attributes(tag) {
  const out = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tag))) out[m[1]] = decodeEntities(m[2] ?? m[3] ?? '');
  return out;
}

function tagOf(xml, name) {
  const m = new RegExp(`<${name}(?=[\\s/>])[^>]*>`).exec(xml);
  return m ? attributes(m[0]) : null;
}

function finite(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseTime(value) {
  const ms = Date.parse(String(value ?? ''));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Decode one CoT event into a track, or null for anything unusable: no uid,
 * no valid position, the null island placeholder, or a tasking/ping (`t-…`).
 * @param {string} xml
 * @returns {object|null}
 */
export function decodeCotEvent(xml) {
  const ev = tagOf(String(xml ?? ''), 'event');
  if (!ev || !ev.uid || ev.uid.length > 128) return null;
  const type = String(ev.type ?? '');
  if (!type || type.startsWith('t-')) return null;
  const point = tagOf(xml, 'point');
  if (!point) return null;
  const lat = finite(point.lat);
  const lon = finite(point.lon);
  if (lat === null || lon === null) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  if (lat === 0 && lon === 0) return null;
  const contact = tagOf(xml, 'contact');
  const track = tagOf(xml, 'track');
  const hae = finite(point.hae);
  return {
    uid: ev.uid,
    type: type.slice(0, 48),
    callsign: String(contact?.callsign ?? ev.uid).slice(0, 64),
    lat,
    lon,
    altM: hae !== null && Math.abs(hae) < 9_999_999 ? hae : null,
    courseDeg: finite(track?.course),
    speedMps: finite(track?.speed),
    timeMs: parseTime(ev.time),
    staleMs: parseTime(ev.stale),
  };
}

/**
 * Whether a track is past its CoT stale time. A track with no usable `stale`
 * is kept for five minutes from when it was received, not forever.
 * @param {{staleMs: number|null, receivedMs?: number}} track
 * @param {number} nowMs
 */
export function cotIsExpired(track, nowMs) {
  if (track.staleMs !== null && track.staleMs !== undefined)
    return nowMs >= track.staleMs;
  return nowMs - (track.receivedMs ?? nowMs) >= NO_STALE_KEEP_MS;
}

/** In-memory latest-report-per-uid store with stale expiry and a hard cap. */
export function createCotTrackStore({
  maxTracks = DEFAULT_MAX_TRACKS,
  now = Date.now,
} = {}) {
  const tracks = new Map();
  return {
    upsert(track) {
      const receivedMs = now();
      const entry = { ...track, receivedMs };
      if (cotIsExpired(entry, receivedMs)) {
        tracks.delete(track.uid);
        return false;
      }
      tracks.delete(track.uid);
      tracks.set(track.uid, entry);
      while (tracks.size > maxTracks) tracks.delete(tracks.keys().next().value);
      return true;
    },
    snapshot() {
      const nowMs = now();
      for (const [uid, t] of tracks)
        if (cotIsExpired(t, nowMs)) tracks.delete(uid);
      return [...tracks.values()];
    },
    get size() {
      return tracks.size;
    },
  };
}

/**
 * Start the read-only tap. Returns `{ store, status, stop }`; `status()` is
 * `{configured, state, error?, lastEventMs}`. `connect` is injectable for tests.
 */
export function startCotTap({
  address = process.env[COT_TAP_ENV],
  connect = net.connect,
  store = createCotTrackStore(),
  logger = console,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const raw = String(address ?? '').trim();
  const parsed = raw ? parseTapAddress(raw) : null;
  const state = {
    configured: Boolean(raw),
    state: 'idle',
    error: null,
    lastEventMs: null,
  };
  if (raw && !parsed) {
    state.state = 'rejected';
    state.error =
      'address must be local (loopback, private IPv4, localhost or .local) as host:port';
    logger.warn?.(
      `${LOG_PREFIX} ${COT_TAP_ENV} rejected: ${state.error}. It will not be opened.`,
    );
    return { store, status: () => ({ ...state }), stop() {} };
  }
  if (!parsed) return { store, status: () => ({ ...state }), stop() {} };

  let socket = null;
  let timer = null;
  let stopped = false;
  let backoff = RECONNECT_MIN_MS;
  let buffer = '';

  const schedule = () => {
    if (stopped) return;
    state.state = 'reconnecting';
    timer = setTimer(open, backoff);
    backoff = Math.min(backoff * 2, RECONNECT_MAX_MS);
  };
  const onData = (chunk) => {
    buffer += chunk.toString('utf8');
    if (buffer.length > MAX_BUFFER_BYTES)
      buffer = buffer.slice(-MAX_EVENT_BYTES);
    const { events, rest } = extractCotEvents(buffer);
    buffer = rest;
    for (const xml of events) {
      const track = decodeCotEvent(xml);
      if (track && store.upsert(track)) state.lastEventMs = now();
    }
  };
  function open() {
    if (stopped) return;
    buffer = '';
    state.state = 'connecting';
    socket = connect({ host: parsed.host, port: parsed.port });
    socket.setTimeout?.(120_000, () => socket.destroy());
    socket.on('connect', () => {
      state.state = 'live';
      state.error = null;
      backoff = RECONNECT_MIN_MS;
    });
    socket.on('data', onData);
    socket.on('error', (err) => {
      state.error = String(err?.code || err?.message || 'error').slice(0, 80);
    });
    socket.on('close', schedule);
  }
  open();
  return {
    store,
    status: () => ({ ...state }),
    stop() {
      stopped = true;
      clearTimer(timer);
      socket?.destroy?.();
    },
  };
}

/** HTTP handler: GET only, JSON, no caching, nothing taken from the request. */
export function createCotTapHandler(tap) {
  return {
    handle(req, res) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Allow', 'GET, HEAD');
        res.end();
        return;
      }
      const status = tap.status();
      const tracks = tap.store.snapshot().map((t) => ({
        uid: t.uid,
        type: t.type,
        callsign: t.callsign,
        lat: t.lat,
        lon: t.lon,
        altM: t.altM,
        courseDeg: t.courseDeg,
        speedMps: t.speedMps,
        timeMs: t.timeMs,
        staleMs: t.staleMs,
      }));
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(
        req.method === 'HEAD'
          ? undefined
          : JSON.stringify({ ...status, generatedAt: Date.now(), tracks }),
      );
    },
  };
}

/** Vite plugin for the dev and preview servers. Reads configuration once. */
export function localCotTapProxy(options = {}) {
  let handler = null;
  const install = (server) => {
    const tap = startCotTap(options);
    handler = createCotTapHandler(tap);
    server.httpServer?.once?.('close', () => tap.stop());
    server.middlewares.use(COT_TAP_ROUTE, (req, res, next) => {
      const path = new URL(req.url || '/', 'http://localhost').pathname;
      if (path !== '/' && path !== '')
        return typeof next === 'function' ? next() : undefined;
      return handler.handle(req, res);
    });
  };
  return {
    name: 'local-cot-tap-proxy',
    configureServer: install,
    configurePreviewServer: install,
  };
}
