import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createAisStreamAdapter } from './ais-stream-adapter.js';
import { resolveAisProvider } from './ais-provider.js';
import { createDigitrafficFeed } from './digitraffic.js';
import { parseSilenceTimeoutEnv } from './ais-watchdog.js';
import { clampInt } from '../common/query.js';
import { providerUserAgent } from '../common/userAgent.js';
import {
  AISSTREAM_CACHE_MAX,
  AISSTREAM_STALE_MS,
  ingestAisStreamEnvelope,
  readAisTrack,
  aisStreamRows,
  newestAisPositionAt,
  aisStreamVesselCount,
  pruneAisStreamCache,
  clearAisStreamCache,
} from './ais-store.js';
// ---------------------------------------------------------------------------
// AISStream live vessel cache state
// ---------------------------------------------------------------------------
const AISSTREAM_URL = 'wss://stream.aisstream.io/v0/stream';
const AISSTREAM_DEFAULT_BBOXES = [
  [
    [-90, -180],
    [90, 180],
  ],
];
const AISSTREAM_DEFAULT_MESSAGE_TYPES = [
  'PositionReport',
  'StandardClassBPositionReport',
  'ExtendedClassBPositionReport',
  'ShipStaticData',
  'StaticDataReport',
  // Buoys, beacons and other aids to navigation (AIS message 21).
  'AidsToNavigationReport',
  // Coast and AIS base stations (message 4) and search-and-rescue aircraft (message 9).
  'BaseStationReport',
  'StandardSearchAndRescueAircraftReport',
];
// Watchdog budgets (policy lives in ais-watchdog.js). Silence is
// REPORTED quickly and ACTED ON slowly: a dead feed must read as dead within
// ~2 min, but recycling the socket is throttled so recovery can never become a
// reconnect cycle against AISStream's one-connection-per-key limit.
const AISSTREAM_SILENCE_REPORT_MS = 120_000;
/** Recycle threshold as a multiple of the report threshold. */
const AISSTREAM_RECYCLE_RATIO = 2.5;
const AISSTREAM_BACKOFF_MS = Object.freeze([5_000, 15_000, 60_000, 300_000]);
/** Slow retry cadence once the ladder is spent and the feed reads DOWN. */
const AISSTREAM_DOWN_RETRY_MS = 900_000;
/**
 * Probe cadence while AISStream is rejecting the key. Retrying cannot fix a
 * bad credential, so this exists only to recover from an upstream-side
 * mistake — it must never approach the ladder's pace.
 */
const AISSTREAM_AUTH_PROBE_MS = 3_600_000;
/** How often the watchdog re-evaluates without request traffic. */
const AISSTREAM_TICK_MS = 15_000;
/**
 * Digitraffic is somebody else's bandwidth: it is polled while a client is
 * asking for vessels and for this long after, never for a server nobody is
 * looking at. A socket provider keeps its connection, as it always has.
 */
const DIGITRAFFIC_IDLE_AFTER_MS = 180_000;

/**
 * @type {ReturnType<typeof createAisStreamAdapter>|null}
 * Module-lifetime: it owns the socket-generation namespace, which must never
 * restart across a dev-server reload (see ais-stream-adapter.js ownership rules).
 */
let _aisAdapter = null;
/** The provider this module is running, re-read from the environment on every ensure. */
let _aisProvider = resolveAisProvider({});
/** @type {ReturnType<typeof createDigitrafficFeed>|null} */
let _digitraffic = null;
/** Wall time of the last /api/vessels request, which keeps Digitraffic polling. */
let _aisLastRequestAt = 0;
/** Whether the subscription in use is the default world box. */
let _aisSubscriptionWorldwide = false;
/** When the subscription in use was sent (ms); a reconnect sends it again. */
let _aisSubscribedAt = null;
/** @type {{silenceWatch:boolean,reportMs:number,recycleMs:number,url:string}|null} */
let _aisWatchdogPolicy = null;
/** @type {number|null} */
let _aisStreamTickTimer = null;
/** Set by dispose so the next ensure() re-derives budgets from a reloaded .env. */
let _aisNeedsRearm = false;
/** @type {Function|null|undefined} `ws` constructor; null = unavailable, undefined = not yet probed. */
let _aisWebSocketImpl;

/**
 * The `countScope` of a vessels response. A count is certified only for the
 * default world box, heard for the store's whole retention window (the store
 * keeps AISSTREAM_STALE_MS of rows, so only that much listening fills it), and
 * a response nothing was cut from.
 * @param {{worldwide: boolean, truncated: boolean, listeningMs: number,
 *   regional?: boolean}} scope `regional`: the provider covers one region
 *   by nature (Digitraffic), so no count of its vessels is a world count.
 * @returns {'worldwide'|'truncated'|'configured-region'|'warming-up'|'regional'}
 */
export function aisCountScope({
  worldwide,
  truncated,
  listeningMs,
  regional = false,
}) {
  if (regional) return 'regional';
  if (!worldwide) return 'configured-region';
  if (!(listeningMs >= AISSTREAM_STALE_MS)) return 'warming-up';
  return truncated ? 'truncated' : 'worldwide';
}

/**
 * Vite plugin: live vessel cache.
 *
 * The feed is the one AIS_PROVIDER names (see ais-provider.js). AISStream and
 * Open Waters do not support browser CORS and need a private key, so the Vite
 * server keeps one backend websocket open; Digitraffic is polled. Either way
 * the Cesium layer reads a same-origin JSON snapshot.
 */
export function aisLiveProxy() {
  function install(middlewares) {
    middlewares.use('/api/vessels', async (req, res) => {
      try {
        const provider = resolveAisProvider(process.env);
        res.setHeader('X-Feed-Source', provider.label);
        _aisLastRequestAt = Date.now();
        const poll = ensureAisFeed(provider);
        // The first Digitraffic poll is awaited: the client asks once a
        // minute, and an empty first answer would leave it blank until then.
        if (poll && !aisFeedStatusSnapshot(provider).lastMessageAt) await poll;
        const incoming = new URL(req.url || '', 'http://localhost');

        // Track sub-route MUST be handled before the rows snapshot — this
        // mount prefix-matches every subpath, so without this branch
        // /api/vessels/track would be silently answered with vessel rows.
        if (
          incoming.pathname === '/track' ||
          incoming.pathname.startsWith('/track/')
        ) {
          const mmsi = String(incoming.searchParams.get('mmsi') || '').trim();
          res.statusCode = /^\d{5,10}$/.test(mmsi) ? 200 : 400;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          if (res.statusCode !== 200) {
            res.end(
              JSON.stringify({
                error: 'mmsi query param required',
                samples: [],
              }),
            );
            return;
          }
          res.end(
            JSON.stringify({
              mmsi,
              samples: readAisTrack(mmsi),
              source: `${provider.label} (accumulated since server start)`,
              retainedSec: Math.floor(AISSTREAM_STALE_MS / 1000),
            }),
          );
          return;
        }

        const maxRows = clampInt(
          incoming.searchParams.get('maxRows'),
          1,
          AISSTREAM_CACHE_MAX,
          AISSTREAM_CACHE_MAX,
        );
        const now = Date.now();
        const {
          rows,
          truncated,
          worldwideVesselCount,
          worldwideVesselCountAt,
        } = aisStreamRows(maxRows);
        const totalCount =
          truncated && _aisSubscriptionWorldwide ? worldwideVesselCount : null;

        const feed = aisFeedStatusSnapshot(provider);

        res.statusCode = feed.status === 'missing-key' ? 503 : 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(
          JSON.stringify({
            rows,
            source: provider.label,
            truncated,
            totalCount,
            totalCountAt: totalCount ? worldwideVesselCountAt : null,
            now,
            countScope: aisCountScope({
              worldwide: _aisSubscriptionWorldwide,
              truncated,
              listeningMs:
                _aisSubscribedAt === null ? 0 : now - _aisSubscribedAt,
              regional: provider.regional,
            }),
            status: feed.status,
            error: feed.error,
            refreshing: feed.status !== 'live',
            newestPositionAt: newestAisPositionAt(rows),
            lastMessageAt: feed.lastMessageAt,
            // Honest-failure metadata: how long the feed has been quiet, which
            // recovery attempt we are on, and when the next one lands.
            silentForMs: feed.silentForMs,
            reconnectAttempt: feed.reconnectAttempt,
            nextAttemptAt: feed.nextAttemptAt,
            staleAfterMs: feed.staleAfterMs,
            watchdog: feed.watchdog,
          }),
        );
      } catch (error) {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(
          JSON.stringify({
            error: error?.message || 'AIS live stream error',
            rows: [],
          }),
        );
      }
    });
  }

  return {
    name: 'ais-live-proxy',
    api: {
      // Counts only what the store already holds, without opening or resubscribing the stream.
      readLayerCount: () =>
        resolveAisProvider(process.env).id === 'aisstream' &&
        process.env.AISSTREAM_API_KEY
          ? aisStreamVesselCount()
          : null,
    },
    configureServer(server) {
      install(server.middlewares);
      startAisStreamWatchdogTick();
      // Vite restarts the server in-process on a config change while this
      // module's state survives; without teardown each reload stacks another
      // interval and another socket.
      server.httpServer?.on('close', disposeAisStream);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
      startAisStreamWatchdogTick();
      server.httpServer?.on('close', disposeAisStream);
    },
    // Middleware-mode backstop: there is no httpServer to hang 'close' on.
    closeBundle() {
      disposeAisStream();
    },
  };
}

/**
 * Load the `ws` constructor once.
 *
 * Node's built-in WebSocket cannot be used here: it has no terminate(), and
 * its close() waits forever for a close frame a black-holed peer never sends
 * (verified in ais-watchdog-transport.test.mjs). A socket parked in
 * CLOSING keeps holding AISStream's single per-key connection, which is how
 * the reverted watchdog wedged.
 *
 * Loaded lazily rather than imported at the top of this file so a missing
 * optional dependency degrades the vessel feed honestly instead of breaking
 * the whole dev server and build.
 *
 * @returns {Function|null}
 */
function aisWebSocketImpl() {
  if (_aisWebSocketImpl !== undefined) return _aisWebSocketImpl;
  try {
    _aisWebSocketImpl = createRequire(import.meta.url)('ws');
  } catch (error) {
    _aisWebSocketImpl = null;
    console.warn(
      '[AISStream] `ws` is unavailable; the live vessel feed is off.',
      error?.message || '',
    );
  }
  return _aisWebSocketImpl;
}

/**
 * Resolve the watchdog policy from the environment, once.
 *
 * Read lazily because module evaluation happens before Vite's loadEnv() copies
 * .env into process.env — the reverted watchdog read these at import time and
 * silently ignored every .env value, including its own kill switch.
 *
 * A custom subscription (one harbor, one message type) can be legitimately
 * silent for minutes, so the silence watch only self-arms for the default
 * worldwide subscription. An operator with a narrow filter opts back in by
 * setting AISSTREAM_SILENCE_TIMEOUT_MS to a value sized for that filter; 0 is
 * an explicit kill switch.
 */
function aisWatchdogPolicy() {
  if (_aisWatchdogPolicy) return _aisWatchdogPolicy;
  const customSubscription =
    _aisProvider.id === 'openwaters' ||
    Boolean(
      process.env.AISSTREAM_BOUNDING_BOXES ||
      process.env.AISSTREAM_MESSAGE_TYPES,
    );
  const override = parseSilenceTimeoutEnv(
    process.env.AISSTREAM_SILENCE_TIMEOUT_MS,
    (message) => console.warn(message),
  );
  const reportMs =
    override.kind === 'timeout' ? override.value : AISSTREAM_SILENCE_REPORT_MS;
  _aisWatchdogPolicy = {
    silenceWatch:
      override.kind === 'off'
        ? false
        : override.kind === 'timeout' || !customSubscription,
    reportMs,
    recycleMs: Math.round(reportMs * AISSTREAM_RECYCLE_RATIO),
    // Overridable so the watchdog can be exercised end-to-end against a local
    // stand-in upstream without opening a connection to AISStream (which
    // allows only one per key).
    url:
      _aisProvider.id === 'openwaters'
        ? _aisProvider.url
        : process.env.AISSTREAM_URL || AISSTREAM_URL,
  };
  return _aisWatchdogPolicy;
}

/**
 * The transport adapter, built on first use and kept for the module lifetime.
 *
 * Never rebuilt: it owns the socket-generation namespace, and a restarted
 * namespace would let a pre-disposal handler act on its successor's socket.
 */
function aisAdapter() {
  if (_aisAdapter) return _aisAdapter;
  _aisAdapter = createAisStreamAdapter({
    createSocket: (url) => {
      const WebSocketCtor = aisWebSocketImpl();
      if (!WebSocketCtor) throw new Error('ws transport unavailable');
      // Open Waters asks every client to identify itself.
      return new WebSocketCtor(url, {
        headers: { 'User-Agent': providerUserAgent('ais') },
      });
    },
    resolveUrl: () => aisWatchdogPolicy().url,
    buildSubscription: () => {
      const subscription = aisStreamSubscription();
      // A reload may change the box while earlier positions remain in the store.
      _aisSubscriptionWorldwide = aisSubscriptionIsWorldwide(
        subscription.BoundingBoxes,
      );
      _aisSubscribedAt = Date.now();
      return subscription;
    },
    ingestEnvelope: (envelope) =>
      ingestAisStreamEnvelope(envelope, _aisSubscriptionWorldwide),
    warn: (message) => console.warn(message),
  });
  _aisAdapter.setWatchdogOptions(aisWatchdogBudgets());
  return _aisAdapter;
}

/** Watchdog budgets derived from the resolved environment policy. */
function aisWatchdogBudgets() {
  const policy = aisWatchdogPolicy();
  return {
    staleMs: policy.reportMs,
    recycleAfterMs: policy.recycleMs,
    backoffMs: [...AISSTREAM_BACKOFF_MS],
    downRetryMs: AISSTREAM_DOWN_RETRY_MS,
    authProbeMs: AISSTREAM_AUTH_PROBE_MS,
  };
}

/**
 * Fingerprint the credential so a key change can clear the terminal
 * auth-failed state. Only a truncated digest is kept — never the key.
 */
function aisKeyFingerprint() {
  const key = aisStreamCredential();
  if (!key) return null;
  return createHash('sha256').update(String(key)).digest('hex').slice(0, 12);
}

/** The key or token the socket provider in use subscribes with. */
function aisStreamCredential() {
  return _aisProvider.id === 'openwaters'
    ? _aisProvider.apiKey
    : process.env.AISSTREAM_API_KEY;
}

/** The Digitraffic poller, built on first use. */
function digitrafficFeed() {
  _digitraffic ||= createDigitrafficFeed({
    ingest: (envelope) => ingestAisStreamEnvelope(envelope, false),
    warn: (message) => console.warn(message),
  });
  return _digitraffic;
}

/** Which feed, over which Open Waters boxes, the store's vessels came from. */
function aisCoverageKey({ id, boundingBoxes }) {
  return JSON.stringify([id, boundingBoxes]);
}

/**
 * Drive the selected provider once. Called on every /api/vessels request and
 * on the background interval, so recovery does not depend on browser traffic.
 * @param {ReturnType<typeof resolveAisProvider>} provider
 * @returns {Promise<void>|null} A Digitraffic poll that is out, if any.
 */
function ensureAisFeed(provider) {
  // A different provider, or none that can run, retires whatever was running:
  // a key removed from .env must hang up its socket, not leave it open.
  // Vessels of another provider or box go with it: the new one's coverage note
  // would be wrong about them.
  const replaced = aisCoverageKey(provider) !== aisCoverageKey(_aisProvider);
  if (replaced || provider.configError) retireAisFeeds();
  if (replaced) clearAisStreamCache();
  _aisProvider = provider;
  if (provider.configError) return null;
  if (provider.id !== 'digitraffic') {
    ensureAisStreamConnection();
    return null;
  }
  return Date.now() - _aisLastRequestAt <= DIGITRAFFIC_IDLE_AFTER_MS
    ? digitrafficFeed().ensure()
    : null;
}

/**
 * Drive the watchdog once.
 */
function ensureAisStreamConnection() {
  const adapter = aisAdapter();
  if (_aisNeedsRearm) {
    // Post-dispose re-arm, now that the restarted server's .env is loaded. The
    // adapter keeps its generation namespace across this.
    _aisNeedsRearm = false;
    adapter.setWatchdogOptions(aisWatchdogBudgets());
  }
  const policy = aisWatchdogPolicy();
  adapter.ensure({
    hasKey: Boolean(aisStreamCredential()),
    hasTransport: Boolean(aisWebSocketImpl()),
    silenceWatch: policy.silenceWatch,
    keyFingerprint: aisKeyFingerprint(),
  });
}
/**
 * Status metadata for /api/vessels, from whichever feed is running. A provider
 * that cannot run reads config-error with the reason, and connects nothing.
 */
function aisFeedStatusSnapshot(provider) {
  if (provider.configError) {
    return {
      status: 'config-error',
      error: provider.configError,
      lastMessageAt: null,
      silentForMs: null,
      reconnectAttempt: 0,
      nextAttemptAt: null,
      watchdog: 'armed',
      staleAfterMs: AISSTREAM_SILENCE_REPORT_MS,
    };
  }
  return provider.id === 'digitraffic'
    ? digitrafficFeed().snapshot()
    : aisStreamStatusSnapshot();
}

/** Status metadata for a socket feed, safe to call before the first connect. */
function aisStreamStatusSnapshot() {
  const snapshot = _aisAdapter ? _aisAdapter.snapshot() : null;
  if (snapshot) return snapshot;
  return {
    status: process.env.AISSTREAM_API_KEY ? 'idle' : 'missing-key',
    error: process.env.AISSTREAM_API_KEY
      ? null
      : 'AISSTREAM_API_KEY is not set',
    lastMessageAt: null,
    silentForMs: null,
    reconnectAttempt: 0,
    nextAttemptAt: null,
    watchdog: 'armed',
    staleAfterMs: AISSTREAM_SILENCE_REPORT_MS,
  };
}

/**
 * Start the background watchdog tick. Unref'd so it never holds the dev server
 * open, and idempotent so a Vite in-process restart cannot stack intervals.
 */
function startAisStreamWatchdogTick() {
  if (_aisStreamTickTimer) return;
  _aisStreamTickTimer = setInterval(() => {
    try {
      ensureAisFeed(resolveAisProvider(process.env));
    } catch (error) {
      console.warn('[AISStream] watchdog tick failed', error?.message || '');
    }
    // The store's expiry runs here, so a silent feed still frees its vessels.
    pruneAisStreamCache();
  }, AISSTREAM_TICK_MS);
  _aisStreamTickTimer.unref?.();
}

/**
 * Tear down every timer and socket this module owns.
 *
 * Vite restarts the dev server in-process on a config change while module
 * state survives, so without this each reload stacked another interval and
 * another reconnect chain. The cached policy is dropped too, so a restart
 * re-reads .env.
 *
 * The adapter instance itself is deliberately KEPT: it owns the socket
 * generation namespace, which must stay monotonic across restarts so a
 * pre-disposal handler can never collide with a post-disposal socket.
 */
function disposeAisStream() {
  if (_aisStreamTickTimer) {
    clearInterval(_aisStreamTickTimer);
    _aisStreamTickTimer = null;
  }
  retireAisFeeds();
}

/** Hang up the socket and stop the poller; the next ensure starts afresh. */
function retireAisFeeds() {
  _digitraffic?.dispose();
  if (_aisAdapter) _aisAdapter.dispose();
  _aisSubscriptionWorldwide = false;
  _aisSubscribedAt = null;
  // Drop the cached policy and re-arm LAZILY. Re-deriving budgets here would
  // read process.env before the restarted server's loadEnv() has repopulated
  // it, caching the outgoing configuration; the next ensure() runs after that.
  _aisWatchdogPolicy = null;
  _aisNeedsRearm = true;
}

function aisStreamSubscription() {
  if (_aisProvider.id === 'openwaters') {
    return {
      APIKey: _aisProvider.apiKey,
      BoundingBoxes: _aisProvider.boundingBoxes,
      FilterMessageTypes: AISSTREAM_DEFAULT_MESSAGE_TYPES,
    };
  }
  return {
    APIKey: process.env.AISSTREAM_API_KEY,
    BoundingBoxes: parseJsonEnv(
      'AISSTREAM_BOUNDING_BOXES',
      AISSTREAM_DEFAULT_BBOXES,
    ),
    FilterMessageTypes: parseCsvOrJsonEnv(
      'AISSTREAM_MESSAGE_TYPES',
      AISSTREAM_DEFAULT_MESSAGE_TYPES,
    ),
  };
}

/**
 * Whether the stream subscribes to the default worldwide box. Unset or
 * unreadable AISSTREAM_BOUNDING_BOXES falls back to that box.
 */
function aisSubscriptionIsWorldwide(boxes) {
  return JSON.stringify(boxes) === JSON.stringify(AISSTREAM_DEFAULT_BBOXES);
}

function parseJsonEnv(key, fallback, { warn = true } = {}) {
  const value = process.env[key];
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    if (warn) console.warn(`[AISStream] Invalid ${key}; using default.`);
    return fallback;
  }
}

function parseCsvOrJsonEnv(key, fallback) {
  const value = process.env[key];
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
}
