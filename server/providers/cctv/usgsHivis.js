import {
  CCTV_SOURCE_FETCH_TIMEOUT_MS,
  DEFAULT_USGS_HIVIS_MAX_SOURCES,
  USGS_HIVIS_CAMERAS_URL,
  USGS_HIVIS_IMAGE_ORIGIN,
  USGS_HIVIS_MAX_CATALOG_BYTES,
  USGS_HIVIS_MAX_IMAGE_AGE_MS,
} from './constants.js';
import {
  cameraDisplayCode,
  fallbackHeadingFromId,
  isPlausibleLatLon,
} from './normalize.js';
import { discardBody, readResponseJsonCapped } from '../common/http.js';

export const USGS_HIVIS_SOURCE_KIND = 'usgs-hivis';

/** A camera id that is one plain path segment, so the frame URL built from it
 * stays inside the camera's own folder of the 720 px directory. */
const CAMERA_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,200}$/;

/** Parse a decimal-degree string the catalog gives as text, else NaN. */
function degrees(value) {
  return typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())
    ? Number(value)
    : NaN;
}

/**
 * One camera of the NIMS list -> one catalog source, or null. A camera HIVIS
 * hides, or one with no image in the last day, is left out. The frame URL is
 * built from the id rather than taken from the row's directory fields, so a
 * catalog edit cannot point the proxy elsewhere.
 *
 * @param {object} row
 * @param {number} nowMs
 * @returns {?object}
 */
export function usgsHivisCameraToSource(row, nowMs) {
  const camId = row?.camId;
  if (typeof camId !== 'string' || !CAMERA_ID_RE.test(camId)) return null;
  if (row.hideCam !== false) return null;
  const imageAgeMs = nowMs - Date.parse(row.newestImageDT);
  if (!(imageAgeMs <= USGS_HIVIS_MAX_IMAGE_AGE_MS)) return null;
  const lat = degrees(row.lat);
  const lon = degrees(row.lng);
  if (!isPlausibleLatLon(lat, lon)) return null;
  const id = `usgs-hivis-${camId}`;
  const name =
    String(row.camName ?? '')
      .replace(/\s+/g, ' ')
      .trim() || camId;
  const state = String(row.stateAbrv ?? '').trim();
  const url = `${USGS_HIVIS_IMAGE_ORIGIN}${camId}/${camId}_newest.jpg`;
  return {
    id,
    name,
    city: state ? `${state}, United States` : 'United States',
    cityId: 'usgs-hivis',
    provider: 'U.S. Geological Survey (HIVIS)',
    lat,
    lon,
    headingDeg: fallbackHeadingFromId(id),
    headingConfidence: 'low',
    pitchDeg: -18,
    fovDeg: 44,
    rangeM: 145,
    mountHeightM: 8,
    feedType: 'image',
    url,
    snapshotUrl: url,
    sourceKind: USGS_HIVIS_SOURCE_KIND,
    license: 'U.S. Geological Survey, public domain',
    code: cameraDisplayCode(name.toUpperCase()),
  };
}

/**
 * Take one camera from each state in turn (states in name order, cameras in
 * catalog order) until `maxCount`, so the cap, and the shared catalog cap that
 * thins a pack from its end, keep every state instead of the densest few.
 */
function interleaveByState(cameras, maxCount) {
  const byState = new Map();
  for (const camera of cameras) {
    const state = camera.city;
    if (!byState.has(state)) byState.set(state, []);
    byState.get(state).push(camera);
  }
  const queues = [...byState.keys()].sort().map((state) => byState.get(state));
  const out = [];
  for (let turn = 0; out.length < maxCount; turn += 1) {
    const before = out.length;
    for (const queue of queues) {
      if (turn < queue.length && out.length < maxCount) out.push(queue[turn]);
    }
    if (out.length === before) break;
  }
  return out;
}

/**
 * Fetch the USGS stream and river cameras (HIVIS), keyless: one request for
 * the NIMS camera list, over https with redirects refused and the body capped,
 * since the list decides ids and coordinates.
 *
 * @returns {Promise<Array<object>>} Normalized camera source objects.
 */
export async function loadUsgsHivisSources() {
  try {
    const resp = await fetch(USGS_HIVIS_CAMERAS_URL, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'gods-eye-view-cctv-proxy/1.0',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(CCTV_SOURCE_FETCH_TIMEOUT_MS),
    });
    if (resp.status >= 300 && resp.status < 400) {
      console.warn(
        '[CCTV] USGS camera list redirected; redirects are not followed',
      );
      await discardBody(resp);
      return [];
    }
    if (!resp.ok) {
      console.warn('[CCTV] USGS camera download failed:', resp.status);
      await discardBody(resp);
      return [];
    }
    const rows = await readResponseJsonCapped(
      resp,
      USGS_HIVIS_MAX_CATALOG_BYTES,
    );
    if (!Array.isArray(rows)) {
      console.warn('[CCTV] USGS camera list is not an array');
      return [];
    }
    const now = Date.now();
    const cameras = new Map();
    for (const row of rows) {
      const camera = usgsHivisCameraToSource(row, now);
      if (camera) {
        cameras.delete(camera.id);
        cameras.set(camera.id, camera);
      }
    }
    const maxRaw = Number(
      process.env.CCTV_USGS_HIVIS_MAX_SOURCES || DEFAULT_USGS_HIVIS_MAX_SOURCES,
    );
    const maxCount = Number.isFinite(maxRaw)
      ? Math.max(8, Math.min(1500, Math.floor(maxRaw)))
      : DEFAULT_USGS_HIVIS_MAX_SOURCES;
    const kept = interleaveByState([...cameras.values()], maxCount);
    console.log(
      `[CCTV] Loaded USGS camera sources: ${cameras.size} (using ${kept.length}, spread across states)`,
    );
    return kept;
  } catch (error) {
    console.warn('[CCTV] USGS camera download error:', error?.message || error);
    return [];
  }
}
