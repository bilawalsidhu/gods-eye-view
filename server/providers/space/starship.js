import { admitSameSiteKeyless } from '../common/same-site.js';

/**
 * Live Starship flight relay.
 *
 * Reads the public stardash.live feed (`STARSHIP_FEED_URL`; off unless set,
 * `default` = https://stardash.live/api/feed) from the server and gives browsers a small
 * snapshot at `/api/starship`, so any number of tabs cost the feed one
 * poller. The server polls only while someone asked in the last two minutes:
 * every 5 s while a vehicle is reporting, every 60 s otherwise, backing off
 * when the feed fails. It also keeps the flown track so a tab that opens
 * mid-flight sees the whole path. Unset or empty, the route answers
 * `{ configured: false }` and the browser stops asking.
 *
 * It also reads stardash's webcast telemetry (`STARSHIP_WEBCAST_URL`,
 * default https://clouds.stardash.live/webcast/v1/live.json): speed and
 * altitude of ship and booster and every engine's on/off state as read from
 * SpaceX's broadcast. From the engine log it works out the real MECO, hot
 * staging, boostback, landing burn and ship cutoff times. Empty turns it off;
 * a failing webcast feed never affects the position feed.
 */

export const STARSHIP_ROUTE = '/api/starship';
const DEFAULT_FEED_URL = 'https://stardash.live/api/feed';
const DEFAULT_WEBCAST_URL = 'https://clouds.stardash.live/webcast/v1/live.json';
const USER_AGENT = 'Mozilla/5.0 (compatible; GodsEyeView-home/1.0)';

/** GPS seconds to Unix seconds (GPS epoch 1980-01-06, 18 leap seconds). */
const GPS_TO_UNIX = 315964800 - 18;
/** A sample older than this is not live. */
const LIVE_MAX_AGE_S = 120;
const FAST_POLL_MS = 5_000;
const SLOW_POLL_MS = 60_000;
const MAX_BACKOFF_MS = 300_000;
const FETCH_TIMEOUT_MS = 8_000;
const IDLE_MS = 120_000;
const MAX_BODY_BYTES = 512 * 1024;
const MAX_TRAIL = 4_000;
/** Trail points closer than this in time are merged. */
const TRAIL_STEP_S = 2;

/**
 * The position feed's URL, or '' (off). Off unless the operator sets it:
 * stardash.live is one person's unofficial service and publishes no terms,
 * so, as with the ISS telemetry relay, nothing here contacts it by default.
 * `STARSHIP_FEED_URL=default` means https://stardash.live/api/feed.
 */
export function starshipFeedUrl(env = process.env) {
  const raw = String(env.STARSHIP_FEED_URL ?? '').trim();
  return raw === 'default' ? DEFAULT_FEED_URL : raw;
}

/** The webcast telemetry URL, or '' (off); `default` as for the feed. */
export function starshipWebcastUrl(env = process.env) {
  const raw = String(env.STARSHIP_WEBCAST_URL ?? '').trim();
  return raw === 'default' ? DEFAULT_WEBCAST_URL : raw;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Unix seconds a sample was true at, or null. */
export function sampleUnixTime(sample) {
  const gps = num(sample?.gps);
  if (gps !== null) return gps + GPS_TO_UNIX;
  return num(sample?.wall);
}

/**
 * Reduce the raw feed to what the globe draws. Unknown or malformed fields
 * are dropped, so a changed feed degrades to "no flight" instead of errors.
 */
export function normalizeFeed(raw, nowS) {
  const names =
    raw?.names && typeof raw.names === 'object' && !Array.isArray(raw.names)
      ? raw.names
      : {};
  const status =
    raw?.status && typeof raw.status === 'object' ? raw.status : {};
  const vehicles = [];
  for (const s of Array.isArray(raw?.samples) ? raw.samples.slice(0, 8) : []) {
    const lat = num(s?.lat);
    const lon = num(s?.lon);
    const at = sampleUnixTime(s);
    if (lat === null || lon === null || at === null) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const plan = [];
    for (const p of Array.isArray(s.traj) ? s.traj.slice(0, 2000) : []) {
      if (!Array.isArray(p)) continue;
      const [plat, plon, palt] = p.map(num);
      if (plat === null || plon === null) continue;
      // The feed pads the plan with below-ground points after splashdown.
      if (palt !== null && palt < 0) break;
      plan.push([plat, plon, palt ?? 0]);
    }
    const veh = String(s.veh ?? '').slice(0, 40);
    vehicles.push({
      veh,
      name: String(s.name ?? names[veh] ?? 'Starship').slice(0, 80),
      at,
      age: Math.max(0, nowS - at),
      live: nowS - at <= LIVE_MAX_AGE_S,
      lat,
      lon,
      alt: num(s.alt),
      spd: num(s.spd),
      met: num(s.met),
      tver: num(s.tver),
      plan,
    });
  }
  const t0 = num(status.t0);
  return {
    vehicles,
    t0: t0 !== null && !status.t0_paused ? t0 : null,
    focus: typeof raw?.focus === 'string' ? raw.focus.slice(0, 40) : null,
    focusName:
      typeof raw?.focus === 'string' && typeof names[raw.focus] === 'string'
        ? names[raw.focus].slice(0, 80)
        : null,
  };
}

const lit = (bits) =>
  typeof bits === 'string' ? (bits.match(/1/g) ?? []).length : null;

/** An engine log `[[met, bits|'.'], ...]`, checked, in time order. */
function engineLog(raw, width) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const row of raw.slice(0, 5000)) {
    if (!Array.isArray(row) || row.length !== 2) continue;
    const met = num(row[0]);
    const bits = row[1];
    if (met === null || typeof bits !== 'string') continue;
    if (bits !== '.' && !new RegExp(`^[01]{${width}}$`).test(bits)) continue;
    out.push([met, bits]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * Real flight events from the engine logs: booster (33 engines) and ship (6).
 * Each is `{ key, label, met }`; only the ones that happened are listed.
 */
export function engineEvents(b, s) {
  const events = [];
  const add = (key, label, met) =>
    met !== null && events.push({ key, label, met });
  const shown = (log) => log.filter(([, bits]) => bits !== '.');
  const bl = shown(b);
  const sl = shown(s);
  const find = (log, from, test) => {
    for (const [met, bits] of log)
      if (met > from && test(lit(bits))) return met;
    return null;
  };
  const liftoff = find(bl, -60, (n) => n >= 20);
  const meco = liftoff === null ? null : find(bl, liftoff + 30, (n) => n <= 13);
  const staging = find(sl, Math.max(30, meco ?? 30), (n) => n >= 1);
  const boostback = staging === null ? null : find(bl, staging, (n) => n >= 5);
  const boostbackEnd =
    boostback === null ? null : find(bl, boostback, (n) => n === 0);
  const landing =
    boostbackEnd === null ? null : find(bl, boostbackEnd + 30, (n) => n >= 1);
  const landingEnd =
    landing === null ? null : find(bl, landing, (n) => n === 0);
  const seco = staging === null ? null : find(sl, staging + 30, (n) => n === 0);
  add('liftoff', 'Liftoff', liftoff);
  add('meco', 'Booster engine cutoff (MECO)', meco);
  add('staging', 'Hot staging', staging);
  add('boostback', 'Boostback burn', boostback);
  add('boostbackEnd', 'Boostback burn ends', boostbackEnd);
  add('landing', 'Booster landing burn', landing);
  add('landingEnd', 'Booster landing burn ends', landingEnd);
  add('seco', 'Ship engine cutoff (SECO)', seco);
  let after = seco;
  while (after !== null && events.length < 20) {
    const relight = find(sl, after, (n) => n >= 1);
    if (relight === null) break;
    add('relight', 'Ship engine relight', relight);
    after = find(sl, relight, (n) => n === 0);
    add('relightEnd', 'Ship relight ends', after);
  }
  return events;
}

/** The latest engine state at or before `met`, or null when not shown. */
function engineStateAt(log, met) {
  let state = null;
  for (const [t, bits] of log) {
    if (t > met) break;
    state = bits === '.' ? null : bits;
  }
  return state;
}

/** The webcast telemetry, reduced to what the HUD and models use. */
export function normalizeWebcast(raw, nowS) {
  if (!raw || typeof raw !== 'object' || raw.v !== 1) return null;
  const t0 = num(raw.t0);
  const at = num(raw.at);
  const met = num(raw.met);
  if (t0 === null || at === null) return null;
  const pair = (o) =>
    o && typeof o === 'object'
      ? { spd: num(o.spd), alt: num(o.alt) }
      : { spd: null, alt: null };
  const b = engineLog(raw.eng?.b, 33);
  const s = engineLog(raw.eng?.s, 6);
  const nowMet = met === null ? null : met + Math.max(0, nowS - at);
  return {
    flight: num(raw.flight),
    t0,
    at,
    age: Math.max(0, nowS - at),
    on: raw.on === true && nowS - at < 120,
    met,
    // Speeds in km/h and altitudes in km, as the broadcast shows them.
    ship: pair(raw.ship),
    booster: pair(raw.boo),
    engines: {
      booster: nowMet === null ? null : engineStateAt(b, nowMet),
      ship: nowMet === null ? null : engineStateAt(s, nowMet),
    },
    events: engineEvents(b, s),
  };
}

export function createStarshipRelay({
  fetchImpl = globalThis.fetch,
  now = Date.now,
  feedUrl,
  webcastUrl = '',
}) {
  let snapshot = null;
  let webcast = null;
  let lastOkAt = null;
  let lastError = null;
  let failures = 0;
  let nextPollAt = 0;
  let inFlight = null;
  let lastDemandAt = null;
  /** Flown track per vehicle and trajectory version: key -> [[lat,lon,alt,t]]. */
  const trails = new Map();

  function remember(v) {
    const key = `${v.veh}|${v.name}`;
    let trail = trails.get(key);
    if (!trail) {
      trail = [];
      trails.set(key, trail);
      if (trails.size > 6) trails.delete(trails.keys().next().value);
    }
    const last = trail[trail.length - 1];
    if (last && v.at - last[3] < TRAIL_STEP_S) return trail;
    if (last && v.at < last[3]) trail.length = 0; // feed restarted
    trail.push([v.lat, v.lon, v.alt ?? 0, v.at]);
    if (trail.length > MAX_TRAIL) trail.splice(0, trail.length - MAX_TRAIL);
    return trail;
  }

  async function getJson(url, signal) {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal,
    });
    if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES) throw new Error('feed too large');
    return JSON.parse(text);
  }

  async function pollWebcast(signal, nowS) {
    if (!webcastUrl) return;
    try {
      webcast = normalizeWebcast(await getJson(webcastUrl, signal), nowS);
    } catch {
      // The webcast feed is extra: without it the layer uses the plan.
      webcast = null;
    }
  }

  async function poll() {
    const nowS = now() / 1000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const side = pollWebcast(controller.signal, nowS);
    try {
      const feed = normalizeFeed(
        await getJson(feedUrl, controller.signal),
        nowS,
      );
      for (const v of feed.vehicles) {
        const trail = v.live ? remember(v) : trails.get(`${v.veh}|${v.name}`);
        v.trail = trail ? trail.map(([a, b, c, t]) => [a, b, c, t]) : [];
      }
      snapshot = feed;
      lastOkAt = now();
      lastError = null;
      failures = 0;
      await side;
      const anyLive = feed.vehicles.some((v) => v.live) || webcast?.on;
      const soon = feed.t0 !== null && Math.abs(feed.t0 - nowS) < 3600;
      nextPollAt = now() + (anyLive || soon ? FAST_POLL_MS : SLOW_POLL_MS);
    } catch (error) {
      await side;
      failures += 1;
      lastError = String(error?.message ?? error).slice(0, 120);
      nextPollAt =
        now() + Math.min(MAX_BACKOFF_MS, SLOW_POLL_MS * 2 ** (failures - 1));
    } finally {
      clearTimeout(timer);
      inFlight = null;
    }
  }

  function demand() {
    lastDemandAt = now();
    if (!inFlight && now() >= nextPollAt) inFlight = poll();
    return inFlight;
  }

  function wanted() {
    return lastDemandAt !== null && now() - lastDemandAt < IDLE_MS;
  }

  function tick() {
    if (!wanted()) return false;
    if (!inFlight && now() >= nextPollAt) inFlight = poll();
    return true;
  }

  function body() {
    const nowS = now() / 1000;
    const vehicles = (snapshot?.vehicles ?? []).map((v) => ({
      ...v,
      age: Math.max(0, nowS - v.at),
      live: nowS - v.at <= LIVE_MAX_AGE_S,
    }));
    return {
      configured: true,
      ok: lastError === null && snapshot !== null,
      error: lastError,
      fetchedAt: lastOkAt,
      serverTime: nowS,
      live: vehicles.some((v) => v.live),
      t0: snapshot?.t0 ?? null,
      focus: snapshot?.focus ?? null,
      focusName: snapshot?.focusName ?? null,
      vehicles,
      webcast:
        webcast &&
        (snapshot?.t0 == null || Math.abs(webcast.t0 - snapshot.t0) < 3 * 3600)
          ? {
              ...webcast,
              age: Math.max(0, nowS - webcast.at),
              on: webcast.on && nowS - webcast.at < 120,
            }
          : null,
    };
  }

  return { demand, tick, body };
}

function json(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

export function starshipProxy({ env, fetchImpl, now = Date.now } = {}) {
  let relay = null;
  let relayUrl = null;
  let timer = null;

  function relayFor(url, webcastUrl) {
    const key = `${url} ${webcastUrl}`;
    if (!relay || relayUrl !== key) {
      relay = createStarshipRelay({ fetchImpl, now, feedUrl: url, webcastUrl });
      relayUrl = key;
    }
    return relay;
  }

  function watch() {
    if (timer) return;
    timer = setInterval(() => {
      if (relay?.tick()) return;
      clearInterval(timer);
      timer = null;
    }, 1_000);
    timer.unref?.();
  }

  async function handle(req, res) {
    if (admitSameSiteKeyless(req, res)) return;
    const path = String(req.url ?? '/').split('?')[0];
    if (path !== '/' && path !== '')
      return json(res, 404, { error: 'Not Found' });
    if (req.method !== 'GET' && req.method !== 'HEAD')
      return json(res, 405, { error: 'Method Not Allowed' });
    const url = starshipFeedUrl(env ?? process.env);
    if (!url) return json(res, 200, { configured: false });
    const r = relayFor(url, starshipWebcastUrl(env ?? process.env));
    const first = r.demand();
    // The very first request waits for the first fetch; later ones never do.
    if (first && r.body().fetchedAt === null && r.body().error === null)
      await first;
    watch();
    json(res, 200, r.body());
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  function install(server) {
    server.middlewares.use(STARSHIP_ROUTE, (req, res) => {
      handle(req, res).catch(() => json(res, 500, { error: 'starship relay' }));
    });
    server.httpServer?.on('close', stop);
  }

  return {
    name: 'starship-live-proxy',
    configureServer: install,
    configurePreviewServer: install,
    closeBundle: stop,
  };
}
