import { feedProvenanceEnvelope } from '../../../src/data/layerSnapshot.js';
import { discardBody, readResponseJsonCapped } from '../common/http.js';
import {
  CCTV_SOURCE_FETCH_TIMEOUT_MS,
  DEFAULT_WINDY_MAX_SOURCES,
  WINDY_API_KEY_HEADER,
  WINDY_ATTRIBUTION,
  WINDY_DEFAULT_AREAS,
  WINDY_DEFAULT_NEARBY_RADIUS_KM,
  WINDY_FRAME_REFRESH_MS,
  WINDY_IMAGE_ORIGINS,
  WINDY_IMAGE_URL_TTL_MS,
  WINDY_INCLUDE,
  WINDY_MAX_AREAS,
  WINDY_MAX_IDS_PER_REQUEST,
  WINDY_MAX_NEARBY_RADIUS_KM,
  WINDY_MAX_OFFSET,
  WINDY_MAX_RESPONSE_BYTES,
  WINDY_PAGE_LIMIT,
  WINDY_PAGE_ORIGINS,
  WINDY_PLAYER_ORIGIN,
  WINDY_REFRESH_PER_MIN,
  WINDY_WEBCAMS_URL,
} from './constants.js';
import {
  fallbackHeadingFromId,
  pinnedCameraUrl,
  toFiniteNumber,
} from './normalize.js';

/** Catalog `sourceKind` of every Windy camera; the frame route keys on it. */
export const WINDY_SOURCE_KIND = 'windy-webcams';
export const WINDY_PROVIDER = 'Windy.com';
/** Provenance `source` value. */
export const WINDY_PROVENANCE_SOURCE = 'windy';

let windyKeyMissingLogged = false;
let windyUnscopedLogged = false;

/** Fresh image URLs from frame-time refreshes, by camera id (memory only). */
const freshImageUrls = new Map();
const FRESH_IMAGE_URLS_MAX = 4096;
/** Ids waiting for the next batched `webcamIds` refresh. */
let pendingRefresh = null;
/** Start times of recent refresh requests, for the per-minute budget. */
let refreshLog = [];

/** Test hook: forget logged warnings, refreshed URLs and the refresh budget. */
export function _resetWindyStateForTest() {
  windyKeyMissingLogged = false;
  windyUnscopedLogged = false;
  freshImageUrls.clear();
  pendingRefresh = null;
  refreshLog = [];
}

/** The operator's Windy Webcams API key, trimmed. Server-side only. */
export function windyApiKey(env = process.env) {
  return String(env.WINDY_WEBCAMS_KEY ?? '').trim();
}

/** Whether a catalog source is a Windy camera. */
export function isWindySource(source) {
  return source?.sourceKind === WINDY_SOURCE_KIND;
}

/** A URL pinned to one of several directories, or null. */
function pinnedToAny(raw, prefixes) {
  for (const prefix of prefixes) {
    const pinned = pinnedCameraUrl(raw, prefix);
    if (pinned) return pinned;
  }
  return null;
}

/** A Windy image URL on an allowed image host, or null. */
export function windyImageUrl(raw) {
  return pinnedToAny(raw, WINDY_IMAGE_ORIGINS);
}

const finiteIn = (value, min, max) => {
  const n = toFiniteNumber(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

/**
 * Parse the configured query areas. `WINDY_WEBCAMS_NEARBY` holds
 * `lat,lon[,radiusKm]` entries and `WINDY_WEBCAMS_BBOX` holds
 * `north,east,south,west` entries, each list separated by `;`. Malformed
 * entries are dropped; radii are clamped to the API's 250 km.
 *
 * @param {Record<string,string|undefined>} [env]
 * @returns {{areas: Array<{nearby?: string, bbox?: string}>, configured: boolean}}
 */
export function windyAreas(env = process.env) {
  const nearbyRaw = String(env.WINDY_WEBCAMS_NEARBY ?? '').trim();
  const bboxRaw = String(env.WINDY_WEBCAMS_BBOX ?? '').trim();
  const configured = Boolean(nearbyRaw || bboxRaw);
  const areas = [];
  const split = (raw) =>
    raw
      .split(';')
      .map((entry) => entry.split(',').map((part) => part.trim()))
      .filter((parts) => parts.some(Boolean));
  const addNearby = (lat, lon, radius) => {
    const radiusKm = Math.min(
      WINDY_MAX_NEARBY_RADIUS_KM,
      Math.max(1, Math.round(radius)),
    );
    areas.push({ nearby: `${lat},${lon},${radiusKm}` });
  };
  if (configured) {
    for (const parts of split(nearbyRaw)) {
      const lat = finiteIn(parts[0], -90, 90);
      const lon = finiteIn(parts[1], -180, 180);
      if (lat === null || lon === null || parts.length > 3) continue;
      const radius =
        parts[2] === undefined || parts[2] === ''
          ? WINDY_DEFAULT_NEARBY_RADIUS_KM
          : finiteIn(parts[2], 0.001, 100000);
      if (radius === null) continue;
      addNearby(lat, lon, radius);
    }
    for (const parts of split(bboxRaw)) {
      if (parts.length !== 4) continue;
      const north = finiteIn(parts[0], -90, 90);
      const east = finiteIn(parts[1], -180, 180);
      const south = finiteIn(parts[2], -90, 90);
      const west = finiteIn(parts[3], -180, 180);
      if ([north, east, south, west].includes(null) || north <= south) continue;
      areas.push({ bbox: `${north},${east},${south},${west}` });
    }
  } else {
    for (const area of WINDY_DEFAULT_AREAS)
      addNearby(area.lat, area.lon, area.radiusKm);
  }
  return { areas: areas.slice(0, WINDY_MAX_AREAS), configured };
}

/**
 * The one URL shape this pack requests: the v3 listing, always scoped by a
 * `nearby` or `bbox` filter or by explicit `webcamIds`. Returns '' for any
 * request without one of them, or an offset past the free-tier cap, so an
 * unscoped global pull can never be built.
 *
 * @param {{nearby?: string, bbox?: string, webcamIds?: Array<number>, offset?: number, limit?: number}} query
 * @returns {string}
 */
export function windyListUrl({
  nearby,
  bbox,
  webcamIds,
  offset = 0,
  limit = WINDY_PAGE_LIMIT,
} = {}) {
  const url = new URL(WINDY_WEBCAMS_URL);
  if (Array.isArray(webcamIds) && webcamIds.length) {
    const ids = webcamIds.filter((id) => Number.isSafeInteger(id) && id > 0);
    if (!ids.length || ids.length > WINDY_MAX_IDS_PER_REQUEST) return '';
    url.searchParams.set('webcamIds', ids.join(','));
    url.searchParams.set('limit', String(ids.length));
  } else {
    if (!nearby && !bbox) return '';
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > WINDY_MAX_OFFSET
    )
      return '';
    if (nearby) url.searchParams.set('nearby', nearby);
    else url.searchParams.set('bbox', bbox);
    url.searchParams.set(
      'limit',
      String(Math.max(1, Math.min(WINDY_PAGE_LIMIT, Math.floor(limit)))),
    );
    url.searchParams.set('offset', String(offset));
    url.searchParams.set('sortKey', 'popularity');
    url.searchParams.set('sortDirection', 'desc');
  }
  url.searchParams.set('include', WINDY_INCLUDE);
  url.searchParams.set('lang', 'en');
  return url.href;
}

/**
 * GET one Windy API URL with the key in its header, a timeout, no redirects
 * and a byte cap on the body.
 *
 * @returns {Promise<{ok: true, payload: object}|{ok: false, status: number|null, error: string}>}
 */
async function windyGet(url, key, fetchImpl = fetch) {
  if (!url || !url.startsWith(`${WINDY_WEBCAMS_URL}?`) || !key)
    return { ok: false, status: null, error: 'refused' };
  let resp;
  try {
    resp = await fetchImpl(url, {
      headers: { Accept: 'application/json', [WINDY_API_KEY_HEADER]: key },
      redirect: 'error',
      signal: AbortSignal.timeout(CCTV_SOURCE_FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    return { ok: false, status: null, error: error?.message || String(error) };
  }
  if (!resp.ok) {
    await discardBody(resp);
    return { ok: false, status: resp.status, error: `HTTP ${resp.status}` };
  }
  try {
    const payload = await readResponseJsonCapped(
      resp,
      WINDY_MAX_RESPONSE_BYTES,
    );
    return payload && typeof payload === 'object'
      ? { ok: true, payload }
      : { ok: false, status: resp.status, error: 'bad payload' };
  } catch (error) {
    return {
      ok: false,
      status: resp.status,
      error: error?.message || 'bad payload',
    };
  }
}

const words = (value) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

/** The camera's capture/update time as ISO, or null. */
function captureTime(value) {
  const ms = Date.parse(words(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** The webcam's id as a positive safe integer, or null. */
function webcamIdOf(row) {
  const raw = row?.webcamId ?? row?.id;
  const id =
    typeof raw === 'string' && /^\d{1,16}$/.test(raw) ? Number(raw) : raw;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Best still on an allowed host: the free tier's preview, then thumbnail. */
function currentImageUrl(row) {
  const current = row?.images?.current || {};
  return windyImageUrl(current.preview) || windyImageUrl(current.thumbnail);
}

/**
 * Provenance envelope for one Windy camera, built from the shared
 * `feedProvenanceEnvelope` so it reads like every other feed's.
 *
 * @param {object} fields
 * @param {number} fields.webcamId
 * @param {string} fields.title
 * @param {string} fields.webcamUrl - The Windy webcam page.
 * @param {string} fields.playerUrl - The embeddable player ('' when none).
 * @param {string|null} fields.capturedAt - ISO capture/update time.
 * @param {'ok'|'expired'|'unavailable'} [fields.health]
 * @param {string|null} [fields.error]
 * @param {number} [fields.now]
 */
export function windyProvenance({
  webcamId,
  title,
  webcamUrl,
  playerUrl,
  capturedAt,
  health = 'ok',
  error = null,
  now = Date.now(),
}) {
  const lastUpdate = capturedAt ? Date.parse(capturedAt) : null;
  const envelope = feedProvenanceEnvelope(
    [
      {
        id: `windy:${webcamId}`,
        name: title,
        enabled: true,
        stats: {
          source: WINDY_PROVENANCE_SOURCE,
          count: 1,
          lastUpdate,
          status: health === 'unavailable' ? 'unavailable' : '',
          stale: health === 'expired',
          error:
            error ||
            (health === 'expired' ? 'Windy image URL expired' : null) ||
            (health === 'unavailable' ? 'Windy webcam unavailable' : null),
        },
      },
    ],
    { now },
  );
  return {
    ...envelope,
    source: WINDY_PROVENANCE_SOURCE,
    webcamUrl,
    playerUrl,
    capturedAt,
    health,
  };
}

/**
 * Map one v3 webcam onto the catalog source shape, or null when it is not an
 * active, placed webcam with a still on an allowed image host.
 *
 * @param {object} row - One entry of the API's `webcams` array.
 * @param {{now?: number}} [options]
 * @returns {object|null}
 */
export function normalizeWindyWebcam(row, { now = Date.now() } = {}) {
  const webcamId = webcamIdOf(row);
  if (!webcamId) return null;
  if (words(row?.status).toLowerCase() !== 'active') return null;
  const lat = finiteIn(row?.location?.latitude, -90, 90);
  const lon = finiteIn(row?.location?.longitude, -180, 180);
  if (lat === null || lon === null || (lat === 0 && lon === 0)) return null;
  const imageUrl = currentImageUrl(row);
  if (!imageUrl) return null;

  const id = `windy-${webcamId}`;
  const title = words(row?.title) || `Windy webcam ${webcamId}`;
  const webcamUrl =
    pinnedToAny(row?.urls?.detail, WINDY_PAGE_ORIGINS) ||
    `https://webcams.windy.com/webcams/${webcamId}`;
  const playerUrl =
    pinnedCameraUrl(row?.player?.live, WINDY_PLAYER_ORIGIN) ||
    pinnedCameraUrl(row?.player?.day, WINDY_PLAYER_ORIGIN) ||
    '';
  const capturedAt = captureTime(row?.lastUpdatedOn);
  const location = row?.location || {};
  const city =
    words(location.city) ||
    words(location.region) ||
    words(location.country) ||
    'Windy webcams';
  return {
    id,
    name: title,
    city,
    cityId: city
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, ''),
    provider: WINDY_PROVIDER,
    lat,
    lon,
    headingDeg: fallbackHeadingFromId(id),
    headingConfidence: 'low',
    pitchDeg: -10,
    fovDeg: 60,
    rangeM: 400,
    mountHeightM: 10,
    groundElevationM: 0,
    feedType: 'image',
    url: imageUrl,
    snapshotUrl: imageUrl,
    frameRefreshMs: WINDY_FRAME_REFRESH_MS,
    sourceUrl: webcamUrl,
    playerUrl,
    capturedAt,
    imageUrlFetchedAt: now,
    sourceKind: WINDY_SOURCE_KIND,
    license:
      'Windy Webcams API, free tier: link or embed with attribution; images as is',
    credit: WINDY_ATTRIBUTION,
    provenance: windyProvenance({
      webcamId,
      title,
      webcamUrl,
      playerUrl,
      capturedAt,
      now,
    }),
  };
}

/**
 * Load Windy webcams for the configured areas.
 *
 * Without WINDY_WEBCAMS_KEY the pack makes no request, logs once and returns
 * [] (unavailable), like the Ontario 511 and Ottawa packs. Every request is
 * scoped by `nearby` or `bbox`; an empty or malformed area list is refused
 * rather than widened to a global listing. Pages advance by 50 and stop at
 * the free tier's offset cap of 1000, the reported total, or the pack cap.
 *
 * @param {object} [_options]
 * @param {Record<string,string|undefined>} [env]
 * @param {{fetchImpl?: typeof fetch, now?: number}} [deps]
 * @returns {Promise<Array<object>>}
 */
export async function loadWindySourcesFromApi(
  _options = {},
  env = process.env,
  { fetchImpl = fetch, now = Date.now() } = {},
) {
  const key = windyApiKey(env);
  if (!key) {
    if (!windyKeyMissingLogged) {
      windyKeyMissingLogged = true;
      console.warn(
        '[CCTV] Windy webcams skipped: the Windy Webcams API needs a key (set WINDY_WEBCAMS_KEY)',
      );
    }
    return [];
  }
  const { areas, configured } = windyAreas(env);
  if (!areas.length) {
    if (!windyUnscopedLogged) {
      windyUnscopedLogged = true;
      console.warn(
        `[CCTV] Windy webcams skipped: no valid area${configured ? ' in WINDY_WEBCAMS_NEARBY / WINDY_WEBCAMS_BBOX' : ''}; unscoped global listings are refused`,
      );
    }
    return [];
  }
  const maxRaw = Number(
    env.CCTV_WINDY_MAX_SOURCES || DEFAULT_WINDY_MAX_SOURCES,
  );
  const maxCount = Number.isFinite(maxRaw)
    ? Math.max(1, Math.min(1000, Math.floor(maxRaw)))
    : DEFAULT_WINDY_MAX_SOURCES;
  const perArea = Math.max(1, Math.ceil(maxCount / areas.length));

  const cameras = [];
  const seen = new Set();
  let available = 0;
  let failures = 0;
  for (const area of areas) {
    let taken = 0;
    let offset = 0;
    // The free tier refuses an offset past 1000: the loop never builds one.
    while (offset <= WINDY_MAX_OFFSET && taken < perArea) {
      const limit = Math.min(WINDY_PAGE_LIMIT, perArea - taken);
      const result = await windyGet(
        windyListUrl({ ...area, offset, limit }),
        key,
        fetchImpl,
      );
      if (!result.ok) {
        failures += 1;
        console.warn('[CCTV] Windy webcam listing failed:', result.error);
        break;
      }
      const rows = Array.isArray(result.payload.webcams)
        ? result.payload.webcams
        : [];
      const total = toFiniteNumber(result.payload.total);
      if (offset === 0 && Number.isFinite(total))
        available += Math.min(total, WINDY_MAX_OFFSET + WINDY_PAGE_LIMIT);
      for (const row of rows) {
        const camera = normalizeWindyWebcam(row, { now });
        if (!camera || seen.has(camera.id)) continue;
        seen.add(camera.id);
        cameras.push(camera);
        taken += 1;
        if (taken >= perArea) break;
      }
      if (
        rows.length < limit ||
        !Number.isFinite(total) ||
        offset + rows.length >= total
      )
        break;
      offset += limit;
    }
  }
  const served = cameras.slice(0, maxCount);
  served.available = Math.max(available, served.length);
  console.log(
    `[CCTV] Loaded Windy webcams: ${served.length} from ${areas.length} area(s)${failures ? `, ${failures} failed request(s)` : ''}`,
  );
  return served;
}

function rememberFresh(id, entry) {
  freshImageUrls.delete(id);
  freshImageUrls.set(id, entry);
  while (freshImageUrls.size > FRESH_IMAGE_URLS_MAX)
    freshImageUrls.delete(freshImageUrls.keys().next().value);
}

/** Whether one more refresh request fits this minute's budget. */
function takeRefreshBudget(now) {
  refreshLog = refreshLog.filter((at) => now - at < 60 * 1000);
  if (refreshLog.length >= WINDY_REFRESH_PER_MIN) return false;
  refreshLog.push(now);
  return true;
}

/**
 * Ask the API for fresh image URLs of the queued webcams, at most 50 per
 * request. Callers queued in the same short window share one request.
 */
function queueRefresh(webcamId, key, fetchImpl) {
  if (!pendingRefresh || pendingRefresh.ids.size >= WINDY_MAX_IDS_PER_REQUEST) {
    const batch = { ids: new Set(), promise: null };
    batch.promise = new Promise((resolve) => setTimeout(resolve, 20)).then(
      async () => {
        if (pendingRefresh === batch) pendingRefresh = null;
        const now = Date.now();
        if (!takeRefreshBudget(now))
          return { ok: false, error: 'Windy refresh budget reached' };
        const result = await windyGet(
          windyListUrl({ webcamIds: [...batch.ids] }),
          key,
          fetchImpl,
        );
        if (!result.ok) return result;
        const rows = Array.isArray(result.payload.webcams)
          ? result.payload.webcams
          : [];
        const fetchedAt = Date.now();
        for (const row of rows) {
          const id = webcamIdOf(row);
          if (!id) continue;
          const active = words(row?.status).toLowerCase() === 'active';
          const url = active ? currentImageUrl(row) : null;
          rememberFresh(`windy-${id}`, {
            url: url || '',
            fetchedAt,
            capturedAt: captureTime(row?.lastUpdatedOn),
          });
        }
        return { ok: true };
      },
    );
    pendingRefresh = batch;
  }
  pendingRefresh.ids.add(webcamId);
  return pendingRefresh.promise;
}

/**
 * A current, non-expired image URL for a Windy camera, fetched fresh from the
 * API when the catalog's (or the last refreshed) URL is older than the
 * free-tier lifetime, or when `force` is set after a broken frame. An expired
 * URL is never handed back: the caller reports the health failure instead of
 * showing a frozen frame.
 *
 * @param {object} source - Catalog source (sourceKind 'windy-webcams').
 * @param {{env?: object, now?: number, force?: boolean, fetchImpl?: typeof fetch}} [options]
 * @returns {Promise<{ok: true, url: string, fetchedAt: number, refreshed: boolean}|{ok: false, health: 'expired'|'unavailable', message: string}>}
 */
export async function resolveWindyFrameUrl(
  source,
  {
    env = process.env,
    now = Date.now(),
    force = false,
    fetchImpl = fetch,
  } = {},
) {
  const id = String(source?.id || '');
  const webcamId = Number(id.replace(/^windy-/, ''));
  if (
    !isWindySource(source) ||
    !Number.isSafeInteger(webcamId) ||
    webcamId <= 0
  )
    return { ok: false, health: 'unavailable', message: 'Not a Windy webcam' };
  const fresh = freshImageUrls.get(id);
  const candidates = [
    fresh,
    { url: source.snapshotUrl, fetchedAt: Number(source.imageUrlFetchedAt) },
  ];
  if (!force) {
    for (const entry of candidates) {
      const url = windyImageUrl(entry?.url);
      if (
        url &&
        Number.isFinite(entry.fetchedAt) &&
        now - entry.fetchedAt < WINDY_IMAGE_URL_TTL_MS
      )
        return { ok: true, url, fetchedAt: entry.fetchedAt, refreshed: false };
    }
  }
  const key = windyApiKey(env);
  if (!key)
    return {
      ok: false,
      health: 'expired',
      message: 'Windy image URL expired; no WINDY_WEBCAMS_KEY to refresh it',
    };
  const result = await queueRefresh(webcamId, key, fetchImpl);
  const after = freshImageUrls.get(id);
  const url = windyImageUrl(after?.url);
  const updated = Boolean(after) && after !== fresh;
  if (result.ok && updated && url)
    return { ok: true, url, fetchedAt: after.fetchedAt, refreshed: true };
  if (result.ok && updated && !url)
    return {
      ok: false,
      health: 'unavailable',
      message: 'Windy webcam inactive or has no current image',
    };
  return {
    ok: false,
    health: 'expired',
    message: `Windy image URL expired; refresh failed (${result.error || 'no image'})`,
  };
}
