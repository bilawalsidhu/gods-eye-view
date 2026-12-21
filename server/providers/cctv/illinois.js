import { createHash } from 'node:crypto';
import {
  CCTV_SOURCE_FETCH_TIMEOUT_MS,
  DEFAULT_ILLINOIS_MAX_SOURCES,
  ILLINOIS_ANCHORS,
  ILLINOIS_CAMERAS_URL,
  ILLINOIS_GROUND_ELEVATION_M,
  ILLINOIS_IMAGE_ORIGIN,
  ILLINOIS_MAX_CATALOG_BYTES,
  ILLINOIS_MAX_CATALOG_PAGES,
} from './constants.js';
import {
  cameraDisplayCode,
  fallbackHeadingFromId,
  isLikelyIllinoisCoordinate,
  pinnedCameraUrl,
  prioritizeSources,
} from './normalize.js';
import { discardBody, readResponseJsonCapped } from '../common/http.js';

export const ILLINOIS_SOURCE_KIND = 'illinois-gateway';

// Travel Midwest serves this fixed 360x240 JPEG ("Snapshots Unavailable") in
// place of a camera that is offline. It was the answer for 4 of 240 sampled
// frames on 2026-12-13.
const GATEWAY_UNAVAILABLE_IMAGE_SHA256 =
  'f6966300e3b0121376e52ba4012ac32002f13b9a483cd443144e84779294dbe5';

export function isIllinoisUnavailableImage(image) {
  return (
    image?.ok === true &&
    Buffer.isBuffer(image.body) &&
    createHash('sha256').update(image.body).digest('hex') ===
      GATEWAY_UNAVAILABLE_IMAGE_SHA256
  );
}

/** The layer's `CameraDirection` (the way the camera faces) in degrees. */
const FACING_DEG = Object.freeze({
  N: 0,
  NE: 45,
  E: 90,
  SE: 135,
  S: 180,
  SW: 225,
  W: 270,
  NW: 315,
});

const SNAPSHOT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,200}\.jpg$/;

/**
 * The frame URL when it is a plain JPEG directly inside IDOT's snapshot
 * directory, else null. Views hosted by other agencies drop out here.
 *
 * @param {unknown} raw
 * @returns {?{url: string, stem: string}}
 */
function illinoisSnapshot(raw) {
  const pinned = pinnedCameraUrl(raw, ILLINOIS_IMAGE_ORIGIN);
  if (!pinned) return null;
  const url = new URL(pinned);
  const name = url.pathname.slice(
    new URL(ILLINOIS_IMAGE_ORIGIN).pathname.length,
  );
  if (url.search || url.hash || !SNAPSHOT_NAME_RE.test(name)) return null;
  return { url: `${ILLINOIS_IMAGE_ORIGIN}${name}`, stem: name.slice(0, -4) };
}

/**
 * One layer row (`attributes` of an ArcGIS feature) -> one catalog source, or
 * null. Each row is one view of a camera, so the id is the snapshot file name,
 * which the layer keeps unique per view. A stated facing gives a confident
 * heading; `NONE` falls back to the low-confidence id-hash pose.
 *
 * @param {object} row
 * @returns {?object}
 */
export function illinoisCameraToSource(row) {
  const snapshot = illinoisSnapshot(row?.SnapShot);
  if (!snapshot) return null;
  const lat = typeof row.y === 'number' ? row.y : NaN;
  const lon = typeof row.x === 'number' ? row.x : NaN;
  if (!isLikelyIllinoisCoordinate(lat, lon)) return null;
  const id = `il-gateway-${snapshot.stem}`;
  const facing = String(row.CameraDirection ?? '')
    .trim()
    .toUpperCase();
  const facingDeg = FACING_DEG[facing];
  const confident = facingDeg !== undefined;
  const place =
    String(row.CameraLocation ?? '')
      .replace(/\s+/g, ' ')
      .trim() || 'Illinois camera';
  const name = confident ? `${place} (${facing})` : place;
  return {
    id,
    name,
    city: 'Illinois',
    cityId: 'illinois',
    provider: 'Illinois DOT (Gateway Traveler Information)',
    lat,
    lon,
    headingDeg: confident ? facingDeg : fallbackHeadingFromId(id),
    headingConfidence: confident ? 'high' : 'low',
    pitchDeg: confident ? -24 : -18,
    fovDeg: confident ? 56 : 44,
    rangeM: confident ? 210 : 145,
    mountHeightM: confident ? 10 : 8,
    groundElevationM: ILLINOIS_GROUND_ELEVATION_M,
    feedType: 'image',
    url: snapshot.url,
    snapshotUrl: snapshot.url,
    sourceKind: ILLINOIS_SOURCE_KIND,
    license: 'Illinois Department of Transportation, CC BY-SA 2.0',
    code: cameraDisplayCode(name.toUpperCase()),
  };
}

/**
 * Fetch the Illinois cameras (IDOT Gateway), keyless: one ArcGIS layer read a
 * page at a time in object-id order, following `exceededTransferLimit`. The
 * layer decides ids, coordinates and frame URLs, so each page is fetched over
 * https with redirects refused and its body capped; a redirect drops the pack,
 * any other failed page keeps the rows already read.
 *
 * @returns {Promise<Array<object>>} Normalized camera source objects.
 */
export async function loadIllinoisSources() {
  try {
    const cameras = new Map();
    let offset = 0;
    for (let page = 0; ; page += 1) {
      if (page >= ILLINOIS_MAX_CATALOG_PAGES) {
        console.warn(
          `[CCTV] Illinois catalog stopped at the ${ILLINOIS_MAX_CATALOG_PAGES}-page ceiling; the catalog may be incomplete`,
        );
        break;
      }
      const query = new URLSearchParams({
        where: '1=1',
        outFields: 'OBJECTID,CameraLocation,CameraDirection,x,y,SnapShot',
        returnGeometry: 'false',
        orderByFields: 'OBJECTID',
        resultOffset: String(offset),
        resultRecordCount: '1000',
        f: 'json',
      });
      const resp = await fetch(`${ILLINOIS_CAMERAS_URL}?${query}`, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'gods-eye-view-cctv-proxy/1.0',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(CCTV_SOURCE_FETCH_TIMEOUT_MS),
      });
      if (resp.status >= 300 && resp.status < 400) {
        console.warn(
          '[CCTV] Illinois catalog redirected; redirects are not followed',
        );
        await discardBody(resp);
        return [];
      }
      if (!resp.ok) {
        console.warn('[CCTV] Illinois camera download failed:', resp.status);
        await discardBody(resp);
        break;
      }
      let body;
      try {
        body = await readResponseJsonCapped(resp, ILLINOIS_MAX_CATALOG_BYTES);
      } catch (error) {
        console.warn(
          '[CCTV] Illinois catalog page unreadable:',
          error?.message || error,
        );
        break;
      }
      const features = Array.isArray(body?.features) ? body.features : [];
      for (const feature of features) {
        const camera = illinoisCameraToSource(feature?.attributes);
        if (camera) cameras.set(camera.id, camera);
      }
      if (body?.exceededTransferLimit !== true || features.length === 0) break;
      offset += features.length;
    }
    const unique = [...cameras.values()];
    const maxRaw = Number(
      process.env.CCTV_ILLINOIS_MAX_SOURCES || DEFAULT_ILLINOIS_MAX_SOURCES,
    );
    const maxCount = Number.isFinite(maxRaw)
      ? Math.max(8, Math.min(2500, Math.floor(maxRaw)))
      : DEFAULT_ILLINOIS_MAX_SOURCES;
    const prioritized = prioritizeSources(unique, maxCount, ILLINOIS_ANCHORS);
    console.log(
      `[CCTV] Loaded Illinois camera sources: ${unique.length} (using nearest ${prioritized.length})`,
    );
    return prioritized;
  } catch (error) {
    console.warn(
      '[CCTV] Illinois camera download error:',
      error?.message || error,
    );
    return [];
  }
}
