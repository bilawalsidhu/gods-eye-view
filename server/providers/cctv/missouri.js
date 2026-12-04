import {
  CCTV_SOURCE_FETCH_TIMEOUT_MS,
  DEFAULT_MISSOURI_MAX_SOURCES,
  MISSOURI_DEFAULT_GROUND_ELEVATION_M,
  MISSOURI_METRO_RADIUS_KM,
  MISSOURI_METROS,
  MISSOURI_SNAPSHOT_CAMERAS_URL,
  MISSOURI_SNAPSHOT_IMAGE_ORIGIN,
  MISSOURI_SNAPSHOT_MAX_CATALOG_BYTES,
  MISSOURI_STREAM_HOSTS,
  MISSOURI_STREAM_PATH_RE,
  MISSOURI_STREAMING_CAMERAS_URL,
  MISSOURI_STREAMING_MAX_CATALOG_BYTES,
} from './constants.js';
import {
  cameraDisplayCode,
  fallbackHeadingFromId,
  isLikelyMissouriCoordinate,
  pinnedCameraUrl,
  prioritizeSources,
  toFiniteNumber,
} from './normalize.js';
import { haversineKm } from '../common/geo.js';
import { discardBody, readResponseJsonCapped } from '../common/http.js';

const OPERATORS = Object.freeze({
  modot: { provider: 'MoDOT', idPrefix: 'modot', sourceKind: 'modot-traveler' },
  ozarks: {
    provider: 'Ozarks Traffic',
    idPrefix: 'ozarks',
    sourceKind: 'ozarks-traffic',
  },
});

const LICENSE =
  'MoDOT Traveler Information Map camera; reuse terms unconfirmed';

/**
 * The metro a Missouri camera belongs to, or null outside every metro radius.
 *
 * @param {number} lat
 * @param {number} lon
 * @returns {?{cityId: string, city: string, elevationM: number}}
 */
export function missouriMetroFor(lat, lon) {
  let best = null;
  let bestKm = MISSOURI_METRO_RADIUS_KM;
  for (const metro of MISSOURI_METROS) {
    const km = haversineKm(lat, lon, metro.lat, metro.lon);
    if (km <= bestKm) {
      best = metro;
      bestKm = km;
    }
  }
  return best;
}

/**
 * A catalog `html` value as a registered stream URL, or null. Only HTTPS
 * `/rtplive/<camera>/playlist.m3u8` on a known operator host is accepted, and
 * the URL is rebuilt from its parts so no query, port or credentials survive.
 *
 * @param {unknown} raw
 * @returns {?{url: string, operator: string, key: string}}
 */
export function missouriStreamUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  )
    return null;
  const operator = MISSOURI_STREAM_HOSTS.find(({ host }) =>
    host.test(url.hostname),
  )?.operator;
  const match = MISSOURI_STREAM_PATH_RE.exec(url.pathname);
  if (!operator || !match) return null;
  return {
    url: `https://${url.hostname}${url.pathname}`,
    operator,
    key: match[1],
  };
}

function poseFor(cameraId, lat, lon) {
  const metro = missouriMetroFor(lat, lon);
  return {
    city: metro?.city || 'Missouri',
    cityId: metro?.cityId || 'missouri',
    headingDeg: fallbackHeadingFromId(cameraId),
    headingConfidence: 'low',
    pitchDeg: -18,
    fovDeg: 44,
    rangeM: 145,
    mountHeightM: 8,
    groundElevationM: metro?.elevationM ?? MISSOURI_DEFAULT_GROUND_ELEVATION_M,
  };
}

function cleanName(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * One `StreamingCams2.json` row -> one live HLS source, or null. Rows MoDOT
 * flags with `err: true` are dropped. The feed has no bearing, so the heading
 * is the shared low-confidence id-hash fallback.
 *
 * @param {object} row - `{location, x, y, html, err}`; x is longitude.
 * @returns {?object}
 */
export function missouriStreamToSource(row) {
  if (!row || typeof row !== 'object' || row.err === true) return null;
  const lat = toFiniteNumber(row.y);
  const lon = toFiniteNumber(row.x);
  if (!isLikelyMissouriCoordinate(lat, lon)) return null;
  const stream = missouriStreamUrl(row.html);
  if (!stream) return null;
  const operator = OPERATORS[stream.operator];
  const key = stream.key.replace(/^MODOT_/i, '').toLowerCase();
  const id = `${operator.idPrefix}-${key.replace(/_/g, '-')}`;
  const name = cleanName(row.location) || `${operator.provider} ${stream.key}`;
  return {
    id,
    name,
    provider: operator.provider,
    lat,
    lon,
    ...poseFor(id, lat, lon),
    feedType: 'hls',
    url: stream.url,
    snapshotUrl: '',
    sourceKind: operator.sourceKind,
    license: LICENSE,
    code: cameraDisplayCode(name.toUpperCase()),
  };
}

/**
 * One `snapshot.json` camera -> one still source, or null. The frame path is
 * resolved against the map's host and must stay inside the pinned snapshot
 * directory as a `.jpg`.
 *
 * @param {object} row - `{id, caption, url, location: {x, y}}`.
 * @returns {?object}
 */
export function missouriSnapshotToSource(row) {
  if (!row || typeof row !== 'object') return null;
  const number = toFiniteNumber(row.id);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  const lat = toFiniteNumber(row.location?.y);
  const lon = toFiniteNumber(row.location?.x);
  if (!isLikelyMissouriCoordinate(lat, lon)) return null;
  let resolved;
  try {
    resolved = new URL(String(row.url ?? ''), MISSOURI_SNAPSHOT_IMAGE_ORIGIN);
  } catch {
    return null;
  }
  const url = pinnedCameraUrl(resolved.href, MISSOURI_SNAPSHOT_IMAGE_ORIGIN);
  if (!url || !/\.jpe?g$/i.test(new URL(url).pathname)) return null;
  const id = `modot-still-${number}`;
  const name = cleanName(row.caption) || `MoDOT camera ${number}`;
  return {
    id,
    name,
    provider: 'MoDOT',
    lat,
    lon,
    ...poseFor(id, lat, lon),
    feedType: 'image',
    url,
    snapshotUrl: url,
    sourceKind: 'modot-traveler',
    license: LICENSE,
    code: cameraDisplayCode(name.toUpperCase()),
  };
}

async function fetchCatalog(url, maxBytes, label) {
  const resp = await fetch(url, {
    headers: { Accept: 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(CCTV_SOURCE_FETCH_TIMEOUT_MS),
  });
  if (resp.status >= 300 && resp.status < 400) {
    console.warn(`[CCTV] Missouri ${label} catalog redirected; not followed`);
    await discardBody(resp);
    return null;
  }
  if (!resp.ok) {
    console.warn(`[CCTV] Missouri ${label} catalog failed:`, resp.status);
    await discardBody(resp);
    return null;
  }
  return readResponseJsonCapped(resp, maxBytes);
}

async function loadCatalog({ url, maxBytes, label, rows, toSource }) {
  try {
    const payload = await fetchCatalog(url, maxBytes, label);
    const cameras = [];
    const seen = new Set();
    for (const row of rows(payload)) {
      const camera = toSource(row);
      if (!camera || seen.has(camera.id)) continue;
      seen.add(camera.id);
      cameras.push(camera);
    }
    return cameras;
  } catch (error) {
    console.warn(
      `[CCTV] Missouri ${label} catalog error:`,
      error?.message || error,
    );
    return [];
  }
}

/** MoDOT and Ozarks Traffic live cameras; [] on any upstream failure. */
export function loadMissouriStreamingCameras() {
  return loadCatalog({
    url: MISSOURI_STREAMING_CAMERAS_URL,
    maxBytes: MISSOURI_STREAMING_MAX_CATALOG_BYTES,
    label: 'live',
    rows: (payload) => (Array.isArray(payload) ? payload : []),
    toSource: missouriStreamToSource,
  });
}

/** MoDOT rural still cameras; [] on any upstream failure. */
export function loadMissouriSnapshotCameras() {
  return loadCatalog({
    url: MISSOURI_SNAPSHOT_CAMERAS_URL,
    maxBytes: MISSOURI_SNAPSHOT_MAX_CATALOG_BYTES,
    label: 'still',
    rows: (payload) => (Array.isArray(payload?.cameras) ? payload.cameras : []),
    toSource: missouriSnapshotToSource,
  });
}

/**
 * Missouri's live and still cameras from the MoDOT Traveler Information Map,
 * capped (CCTV_MISSOURI_MAX_SOURCES) nearest the metro anchors. Each catalog
 * fails on its own.
 *
 * @returns {Promise<Array<object>>}
 */
export async function loadMissouriSources() {
  const [live, stills] = await Promise.all([
    loadMissouriStreamingCameras(),
    loadMissouriSnapshotCameras(),
  ]);
  const cameras = [...live, ...stills];
  const maxRaw = Number(
    process.env.CCTV_MISSOURI_MAX_SOURCES || DEFAULT_MISSOURI_MAX_SOURCES,
  );
  const maxCount = Number.isFinite(maxRaw)
    ? Math.max(8, Math.min(400, Math.floor(maxRaw)))
    : DEFAULT_MISSOURI_MAX_SOURCES;
  const prioritized = prioritizeSources(cameras, maxCount, MISSOURI_METROS);
  console.log(
    `[CCTV] Loaded Missouri camera sources: ${live.length} live, ${stills.length} still (using nearest ${prioritized.length})`,
  );
  return prioritized;
}
