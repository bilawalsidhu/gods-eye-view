import {
  CCTV_SOURCE_FETCH_TIMEOUT_MS,
  DEFAULT_WISCONSIN_MAX_SOURCES,
  WISCONSIN_511_CAMERAS_URL,
  WISCONSIN_511_IMAGE_ORIGIN,
  WISCONSIN_ANCHORS,
} from './constants.js';
import {
  fallbackHeadingFromId,
  prioritizeSources,
  toFiniteNumber,
} from './normalize.js';
import { directionToHeading } from '../../../src/data/directionText.js';

/**
 * Wisconsin 511 (511WI, WisDOT) runs the same CARS/511 platform as Ontario 511:
 * the same documented `/api/v2/get/cameras` catalog behind a free developer
 * key, and still frames at `/map/Cctv/<viewId>`. The key is read from
 * WISCONSIN_511_API_KEY on the server only and is added at fetch time, never
 * to a catalog or frame URL and never to a log line. The API throttles to 10
 * calls a minute; the shared catalog cache (15 min) makes one call per refresh.
 */

let wisconsinKeyMissingLogged = false;

/** Test seam: let the next keyless call log the missing-key line again. */
export function _resetWisconsinKeyWarningForTest() {
  wisconsinKeyMissingLogged = false;
}

/**
 * Bounding-box sanity check for Wisconsin rows (state extent plus a little
 * slack at each edge).
 *
 * @param {number} lat
 * @param {number} lon
 * @returns {boolean}
 */
export function isLikelyWisconsinCoordinate(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  return lat >= 42.3 && lat <= 47.4 && lon >= -93.0 && lon <= -86.5;
}

/**
 * Pin a Wisconsin 511 camera view URL to the official still-image host. Only
 * `https://511wi.gov/map/Cctv/<viewId>` is accepted (no other host, port or
 * credentials), and the result is rebuilt from the registered origin.
 *
 * @param {string} value - Upstream view URL.
 * @returns {string} Canonical 511wi.gov still URL, or '' if not accepted.
 */
export function normalizeWisconsinCctvUrl(value) {
  try {
    const parsed = new URL(String(value || '').trim());
    const match = /^\/map\/Cctv\/([^/?#]+)$/.exec(parsed.pathname);
    if (!match) return '';
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname.toLowerCase() !== '511wi.gov' ||
      parsed.port ||
      parsed.username ||
      parsed.password
    ) {
      return '';
    }
    const viewId = decodeURIComponent(match[1]);
    if (!/^[A-Za-z0-9_.-]+$/.test(viewId)) return '';
    return `${WISCONSIN_511_IMAGE_ORIGIN}${encodeURIComponent(viewId)}`;
  } catch {
    return '';
  }
}

/**
 * Select the best Wisconsin 511 still view for a camera.
 *
 * @param {Array<object>} views
 * @returns {{url:string,description:string}|null}
 */
function pickWisconsinCctvView(views) {
  const enabled = (Array.isArray(views) ? views : [])
    .filter(
      (view) =>
        String(view?.Status || view?.status || '')
          .trim()
          .toLowerCase() === 'enabled',
    )
    .map((view) => ({
      url: normalizeWisconsinCctvUrl(view?.Url || view?.url),
      description: String(view?.Description || view?.description || '').trim(),
    }))
    .filter((view) => view.url);
  if (!enabled.length) return null;
  return (
    enabled.find((view) => !/\bdown\b/i.test(view.description)) || enabled[0]
  );
}

/**
 * What failed in a Wisconsin download, without upstream text: the error class,
 * plus the system code (`ENOTFOUND`) or a refused redirect when there is one.
 * @param {unknown} error
 * @returns {string}
 */
function wisconsinFailureKind(error) {
  const name = /^[A-Za-z]{1,40}$/.test(error?.name) ? error.name : 'Error';
  if (error?.cause?.message === 'unexpected redirect')
    return `${name}, redirect refused`;
  const code = error?.cause?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code)
    ? `${name} ${code}`
    : name;
}

/**
 * Fetch Wisconsin 511 CCTV cameras from the documented 511WI API
 * (511wi.gov/developers/doc), which needs a free developer key read from
 * WISCONSIN_511_API_KEY. Without one the pack is skipped with a single log line
 * and no request. Frame URLs are stable still-image endpoints under
 * 511wi.gov/map/Cctv/. Only rows with finite Wisconsin coords and at least one
 * enabled official still view are kept.
 *
 * @param {object} [_options] The catalog's loader options (unused).
 * @param {object} [env] Environment to read the key and the source cap from.
 * @returns {Promise<Array<object>>} Normalized camera source objects.
 */
export async function loadWisconsinSourcesFromOpenData(
  _options = {},
  env = process.env,
) {
  const key = String(env.WISCONSIN_511_API_KEY ?? '').trim();
  if (!key) {
    if (!wisconsinKeyMissingLogged) {
      wisconsinKeyMissingLogged = true;
      console.warn(
        '[CCTV] Wisconsin 511 cameras skipped: the 511wi.gov API needs a free developer key (set WISCONSIN_511_API_KEY)',
      );
    }
    return [];
  }
  try {
    const url = new URL(WISCONSIN_511_CAMERAS_URL);
    url.searchParams.set('key', key);
    const resp = await fetch(url, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(CCTV_SOURCE_FETCH_TIMEOUT_MS),
    });
    if (!resp.ok) {
      const keyHint =
        resp.status === 400 || resp.status === 401 || resp.status === 403
          ? ' (check WISCONSIN_511_API_KEY)'
          : '';
      console.warn(
        `[CCTV] Wisconsin 511 camera download failed: ${resp.status}${keyHint}`,
      );
      await resp.body?.cancel().catch(() => {});
      return [];
    }
    const rows = await resp.json();
    if (!Array.isArray(rows)) return [];

    const cameras = [];
    for (const row of rows) {
      const rawId = String(row?.Id ?? row?.id ?? '').trim();
      if (!rawId) continue;
      const lat = toFiniteNumber(row?.Latitude ?? row?.latitude);
      const lon = toFiniteNumber(row?.Longitude ?? row?.longitude);
      if (!isLikelyWisconsinCoordinate(lat, lon)) continue;

      const view = pickWisconsinCctvView(row?.Views || row?.views);
      if (!view) continue;

      const cameraId = `wi-${rawId}`;
      const location = String(row?.Location || row?.location || '').trim();
      const roadway = String(row?.Roadway || row?.roadway || '').trim();
      const viewLabel =
        view.description && !/\bdown\b/i.test(view.description)
          ? view.description
          : '';
      const label = [
        location || roadway || `Wisconsin 511 Camera ${rawId}`,
        viewLabel,
      ]
        .filter(Boolean)
        .join(' - ');
      let heading = directionToHeading(row?.Direction ?? row?.direction, true);
      if (!Number.isFinite(heading)) {
        heading = directionToHeading(view.description, true);
      }
      const hasHeading = Number.isFinite(heading);

      cameras.push({
        id: cameraId,
        name: label,
        city: location || roadway || 'Wisconsin',
        cityId: 'wisconsin',
        provider: 'Wisconsin 511',
        lat,
        lon,
        headingDeg: hasHeading ? heading : fallbackHeadingFromId(cameraId),
        headingConfidence: hasHeading ? 'high' : 'low',
        pitchDeg: hasHeading ? -24 : -18,
        fovDeg: hasHeading ? 56 : 44,
        rangeM: hasHeading ? 210 : 145,
        mountHeightM: hasHeading ? 10 : 8,
        groundElevationM: 280,
        feedType: 'image',
        url: view.url,
        snapshotUrl: view.url,
        sourceKind: 'wisconsin-511',
        license: '511WI / Wisconsin Department of Transportation',
      });
    }

    const unique = Array.from(
      new Map(cameras.map((camera) => [camera.id, camera])).values(),
    );
    const maxRaw = Number(
      env.CCTV_WISCONSIN_MAX_SOURCES || DEFAULT_WISCONSIN_MAX_SOURCES,
    );
    const maxCount = Number.isFinite(maxRaw)
      ? Math.max(8, Math.min(1000, Math.floor(maxRaw)))
      : DEFAULT_WISCONSIN_MAX_SOURCES;
    const prioritized = prioritizeSources(unique, maxCount, WISCONSIN_ANCHORS);
    console.log(
      `[CCTV] Loaded Wisconsin 511 camera sources: ${unique.length} enabled (using nearest ${prioritized.length})`,
    );
    return prioritized;
  } catch (error) {
    // Transport and JSON errors may reflect the credential-bearing request,
    // so only the error class and a system code are logged, never the text.
    console.warn(
      `[CCTV] Wisconsin 511 camera download error (${wisconsinFailureKind(error)})`,
    );
    return [];
  }
}
