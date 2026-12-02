import { getOpenSkyToken, openSkyRateLimitCooldownMs } from './opensky.js';
import {
  coalesceProxyRequest,
  discardBody,
  readCappedResponseText,
} from '../common/http.js';
import { makeRateLimiter, clientNetworkKey } from '../common/rate-limit.js';
/**
 * Vite plugin: aircraft track-history backfill proxies (PRD WS-F F1/F2).
 *
 * /api/flights/track?icao24=<hex6> — OpenSky GET /tracks/all (experimental;
 *   4 credits per call from the `/tracks/*` bucket, which OpenSky keeps
 *   separate from the `/states/*` one `/api/flights` spends). OAuth via the
 *   shared coalesced token. 60s per-icao cache, and concurrent misses for one
 *   icao24 share one upstream call. A 404 is forwarded so the client can fall
 *   back to its accumulated trail silently; a 429 is not forwarded but starts
 *   a cooldown for the `/tracks/*` bucket, which answers every lookup until
 *   it passes. The cache bounds memory (200 entries of at most 5 MiB each),
 *   not spend, since a different `icao24` is simply a different key; spend is
 *   bounded by a per-client limiter on upstream calls. A client is a socket
 *   peer, with the addresses of one IPv6 /64 counted together, so users who
 *   reach the server through one reverse proxy, or through Docker's default
 *   bridge network, share one budget. A malformed request, one answered from
 *   the cache, and one that joins a call already in flight cost OpenSky
 *   nothing and are not charged.
 * /api/military/track?hex=<hex> — compatibility refusal for the retired,
 *   undocumented ADSB.lol trace route. The standalone military source uses
 *   locally accumulated trails; provider-supplied history remains optional.
 */
export function trackBackfillProxies() {
  const TRACK_CACHE_MS = 60000;
  const TRACK_CACHE_MAX = 200;
  /**
   * Oldest cached track served while the `/tracks/*` bucket is cooling,
   * counted from when it was fetched. Past this a trail is too old to stand
   * in for the current one, so the request is refused like any other.
   */
  const TRACK_COOLDOWN_REPLAY_MS = 15 * 60_000;
  const RESPONSE_CAP_BYTES = 5 * 1024 * 1024;
  /**
   * Upstream calls/min per client (a socket peer; an IPv6 /64 counts as
   * one). The per-icao cache below bounds MEMORY, not request volume: every
   * distinct `icao24` is a fresh key, and `icao24` is 6 hex digits, so
   * varying it walks straight past the cache into a live call.
   *
   * Sized against demand, not guessed: a backfill is issued once per aircraft
   * the operator SELECTS (`_backfillTrail`, fired from the tracked-contact
   * path in the flights layer), and re-selecting the
   * same aircraft inside a minute is served from cache. The assistant's
   * `get_aircraft_track` tool asks once per call, a handful per turn. 30/min
   * is a target switch every two seconds, sustained — well clear of either,
   * and the same band `/api/geocode` and `/api/regional-brief` already use.
   */
  const TRACK_RATE_PER_MIN = 30;
  const TRACK_RATE_WINDOW_MS = 60_000;
  const allowOpenSky = makeRateLimiter({
    windowMs: TRACK_RATE_WINDOW_MS,
    max: TRACK_RATE_PER_MIN,
    globalMax: TRACK_RATE_PER_MIN * 3,
  });
  /**
   * `/tracks/*` credit governor: a 429 from /tracks/all means that bucket is
   * empty for every `icao24`, so no upstream call is made until OpenSky's
   * retry-after passes. The `/states/*` cooldown in opensky.js is a different
   * bucket and does not apply here.
   */
  let openSkyTracksCooldownUntil = 0;
  const openSkyTracksGovernor = {
    remainingMs: () => Math.max(0, openSkyTracksCooldownUntil - Date.now()),
    arm(upstream) {
      // Calls already in flight can answer 429 with different retry-after
      // values, in any order: a later, shorter one must not reopen the
      // bucket before the longest deadline OpenSky has named.
      openSkyTracksCooldownUntil = Math.max(
        openSkyTracksCooldownUntil,
        Date.now() + openSkyRateLimitCooldownMs(upstream),
      );
    },
  };
  /** @type {Map<string, {at:number,status:number,body:string}>} */
  const cache = new Map();
  /**
   * Upstream calls on their way, by cache key: concurrent misses for one
   * `icao24` share a single call instead of each spending credits.
   * @type {Map<string,
   *   Promise<{rateLimited:true}|{status:number,body:string}>>}
   */
  const inFlight = new Map();

  /**
   * Shared refusal shape, matching the other rate-limited proxies. Like every
   * other answer on this route it is `no-store`: a stored refusal would
   * outlive the window or cooldown it names.
   */
  function refuse(res, retryAfterSeconds) {
    res.writeHead(429, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))),
    });
    res.end(JSON.stringify({ error: 'Rate limit exceeded' }));
  }

  function cachePut(key, entry) {
    cache.set(key, entry);
    if (cache.size > TRACK_CACHE_MAX) {
      const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) cache.delete(oldest[0]);
    }
  }

  /**
   * @param {object} [options]
   * @param {() => Promise<object>|object} [options.headers] Request headers,
   *   resolved only when the upstream is actually called.
   * @param {{remainingMs: () => number, arm: (upstream: Response) => void}} [options.governor]
   *   Credit cooldown for a metered upstream. While it is cooling the upstream
   *   is not called, though a track fetched in the last 15 minutes may still
   *   be served (it costs nothing further); an upstream 429 arms it.
   * @param {() => boolean} [options.admit] Asked once, immediately before an
   *   upstream call is started (not when the request joins one already in
   *   flight for its key); false refuses the request with a 429.
   */
  async function proxyJson(
    res,
    key,
    upstreamUrl,
    { headers = () => ({}), governor, admit } = {},
  ) {
    const blockedMs = governor?.remainingMs() ?? 0;
    const cached = cache.get(key);
    const age = cached ? Date.now() - cached.at : Infinity;
    const fresh = age < TRACK_CACHE_MS;
    // Serve-stale while the account is cooling, the way `/api/flights` does:
    // a recent trail beats no trail, and replaying a cached body spends no
    // credits. Only a track is worth replaying past its window, and only for
    // TRACK_COOLDOWN_REPLAY_MS: an old error says nothing about now, and
    // neither does an old track, so both give way to the cooldown refusal.
    const replayable =
      cached &&
      (fresh ||
        (blockedMs > 0 &&
          cached.status === 200 &&
          age <= TRACK_COOLDOWN_REPLAY_MS));
    if (replayable) {
      res.statusCode = cached.status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(cached.body);
      return;
    }
    if (blockedMs > 0) {
      refuse(res, blockedMs / 1000);
      return;
    }
    // A miss that joins a call already on its way for this key spends no
    // credits, so only the request that starts the call is charged.
    if (!inFlight.has(key) && admit && !admit()) {
      refuse(res, TRACK_RATE_WINDOW_MS / 1000);
      return;
    }
    const { promise } = coalesceProxyRequest(inFlight, key, () =>
      fetchTrack(key, upstreamUrl, headers, governor),
    );
    const result = await promise;
    if (result.rateLimited) {
      refuse(res, governor.remainingMs() / 1000);
      return;
    }
    res.statusCode = result.status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(result.body);
  }

  /**
   * One upstream call for `key`, shared by every request that misses on it
   * while it runs. A 429 arms the governor and is not cached: the cooldown
   * now answers for every key, with the time left, and a cached 429 would be
   * replayed for the key without one.
   */
  async function fetchTrack(key, upstreamUrl, headers, governor) {
    const upstream = await fetch(upstreamUrl, {
      headers: await headers(),
      signal: AbortSignal.timeout(12000),
    });
    if (upstream.status === 429 && governor) {
      governor.arm(upstream);
      await discardBody(upstream);
      return { rateLimited: true };
    }
    const { tooLarge, text } = await readCappedResponseText(
      upstream,
      RESPONSE_CAP_BYTES,
    );
    let body;
    let status = upstream.status;
    if (tooLarge) {
      status = 502;
      body = JSON.stringify({ error: 'Upstream track response too large' });
    } else if (!upstream.ok) {
      // Sanitize upstream error surface; status code is signal enough
      body = JSON.stringify({ error: `Track source HTTP ${upstream.status}` });
    } else {
      body = text;
    }
    // Cache the 502 like any upstream error: /tracks/all costs OpenSky
    // credits, so a retry inside the window must not re-download the body.
    cachePut(key, { at: Date.now(), status, body });
    return { status, body };
  }

  function install(middlewares) {
    middlewares.use('/api/flights/track', async (req, res) => {
      try {
        const incoming = new URL(req.url || '', 'http://localhost');
        const icao24 = String(incoming.searchParams.get('icao24') || '')
          .trim()
          .toLowerCase();
        if (!/^[0-9a-f]{6}$/.test(icao24)) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(
            JSON.stringify({ error: 'icao24 must be a 6-char hex string' }),
          );
          return;
        }
        await proxyJson(
          res,
          `osky:${icao24}`,
          `https://opensky-network.org/api/tracks/all?icao24=${icao24}&time=0`,
          {
            // Resolved only for a live call: no token is minted for a cached
            // answer, a refusal, or while the /tracks bucket is cooling.
            headers: async () => {
              const token = await getOpenSkyToken();
              return token ? { Authorization: `Bearer ${token}` } : {};
            },
            governor: openSkyTracksGovernor,
            // An IPv6 host is one client across its /64, so rotating
            // addresses inside it cannot mint fresh quota.
            admit: () => allowOpenSky(clientNetworkKey(req)),
          },
        );
      } catch (error) {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ error: 'OpenSky track fetch failed' }));
      }
    });

    middlewares.use('/api/military/track', async (req, res) => {
      try {
        const incoming = new URL(req.url || '', 'http://localhost');
        const hex = String(incoming.searchParams.get('hex') || '')
          .trim()
          .toLowerCase();
        if (!/^[0-9a-f~]{6,7}$/.test(hex)) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({ error: 'hex must be a 6-7 char hex string' }),
          );
          return;
        }
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Retry-After', '1800');
        res.end(
          JSON.stringify({
            error:
              'Military history unavailable; locally accumulated trails remain available',
            code: 'history_unavailable',
          }),
        );
      } catch (error) {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'adsb.lol trace fetch failed' }));
      }
    });
  }

  return {
    name: 'track-backfill-proxies',
    configureServer(server) {
      install(server.middlewares);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
    },
  };
}
