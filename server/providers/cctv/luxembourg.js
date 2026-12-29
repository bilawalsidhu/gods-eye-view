import { createHash } from 'node:crypto';
import {
  CCTV_SOURCE_FETCH_TIMEOUT_MS,
  DEFAULT_LUXEMBOURG_MAX_SOURCES,
  LUXEMBOURG_ANCHORS,
  LUXEMBOURG_CAMERAS_URL,
  LUXEMBOURG_GROUND_ELEVATION_M,
  LUXEMBOURG_IMAGE_ORIGIN,
  LUXEMBOURG_MAX_CATALOG_BYTES,
} from './constants.js';
import {
  cameraDisplayCode,
  decodeNumericEntities,
  fallbackHeadingFromId,
  isLikelyLuxembourgCoordinate,
  pinnedCameraUrl,
  prioritizeSources,
} from './normalize.js';
import { discardBody, readResponseTextCapped } from '../common/http.js';

export const LUXEMBOURG_SOURCE_KIND = 'luxembourg-cita';

// CITA serves this fixed 159x119 JPEG ("Cette caméra est momentanément
// indisponible") in place of a camera that is offline. It was the answer for
// 5 of the 94 cameras on 2026-12-13.
const CITA_UNAVAILABLE_IMAGE_SHA256 =
  '8aafed3f2412f087a21f2901a35e5add3bdc63ccff6534096e2e4da3d0d9b2b7';

export function isLuxembourgUnavailableImage(image) {
  return (
    image?.ok === true &&
    Buffer.isBuffer(image.body) &&
    createHash('sha256').update(image.body).digest('hex') ===
      CITA_UNAVAILABLE_IMAGE_SHA256
  );
}

/**
 * Placemarks of the CITA camera KML: `<Placemark id="camera_3">` with a name
 * and a `lon,lat,alt` point. No XML dependency, as with the Hong Kong list.
 *
 * @param {string} kml
 * @returns {Array<{id: string, name: string, coordinates: string}>}
 */
export function parseLuxembourgKml(kml) {
  const rows = [];
  const blockRe =
    /<Placemark\s+id="camera_([^"]*)"[^>]*>([\s\S]*?)<\/Placemark>/gi;
  const tag = (body, name) =>
    new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`, 'i').exec(body)?.[1] ??
    '';
  let match;
  // The list keeps retired cameras as commented-out placemarks.
  const live = String(kml || '').replace(/<!--[\s\S]*?-->/g, '');
  while ((match = blockRe.exec(live)) !== null) {
    rows.push({
      id: match[1],
      name: tag(match[2], 'name'),
      coordinates: tag(match[2], 'coordinates'),
    });
  }
  return rows;
}

/**
 * One KML placemark -> one catalog source, or null. The frame URL is rebuilt
 * from the numeric camera id, never taken from the list, so an edit to the
 * list cannot steer the proxy off its directory. The list publishes no camera
 * facing, so the heading is the low-confidence id-hash pose.
 *
 * @param {{id?: string, name?: string, coordinates?: string}} row
 * @returns {?object}
 */
export function luxembourgCameraToSource(row) {
  const id = String(row?.id ?? '');
  if (!/^[1-9]\d{0,5}$/.test(id)) return null;
  const url = pinnedCameraUrl(
    `${LUXEMBOURG_IMAGE_ORIGIN}cccam_${id}.jpg`,
    LUXEMBOURG_IMAGE_ORIGIN,
  );
  if (!url) return null;
  // KML order is lon,lat[,alt]. Each part must be a number on its own:
  // Number('') is 0.
  const parts = String(row?.coordinates ?? '')
    .split(',')
    .map((part) => part.trim());
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !part))
    return null;
  const lon = Number(parts[0]);
  const lat = Number(parts[1]);
  if (!isLikelyLuxembourgCoordinate(lat, lon)) return null;
  const cameraId = `lu-cita-${id}`;
  const name =
    decodeNumericEntities(row?.name).replace(/\s+/g, ' ').trim() ||
    `CITA camera ${id}`;
  return {
    id: cameraId,
    name,
    city: 'Luxembourg',
    cityId: 'luxembourg',
    provider: 'CITA (Administration des ponts et chaussées)',
    lat,
    lon,
    headingDeg: fallbackHeadingFromId(cameraId),
    headingConfidence: 'low',
    pitchDeg: -18,
    fovDeg: 44,
    rangeM: 145,
    mountHeightM: 8,
    groundElevationM: LUXEMBOURG_GROUND_ELEVATION_M,
    feedType: 'image',
    url,
    snapshotUrl: url,
    sourceKind: LUXEMBOURG_SOURCE_KIND,
    license:
      'CITA, Administration des ponts et chaussées (Luxembourg) — open data, CC0',
    code: cameraDisplayCode(name.toUpperCase()),
  };
}

/**
 * Fetch the Luxembourg motorway cameras (CITA), keyless: one KML list. Frames
 * are stills in one directory on the CITA host and only that directory is
 * registered. The list decides ids, coordinates and labels, so it is fetched
 * over https, redirects are refused and the body read is capped at
 * LUXEMBOURG_MAX_CATALOG_BYTES.
 *
 * @returns {Promise<Array<object>>} Normalized camera source objects.
 */
export async function loadLuxembourgSources() {
  try {
    const resp = await fetch(LUXEMBOURG_CAMERAS_URL, {
      headers: {
        Accept: 'application/vnd.google-earth.kml+xml,application/xml,*/*',
        'User-Agent': 'gods-eye-view-cctv-proxy/1.0',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(CCTV_SOURCE_FETCH_TIMEOUT_MS),
    });
    if (resp.status >= 300 && resp.status < 400) {
      console.warn(
        '[CCTV] Luxembourg catalog redirected; redirects are not followed',
      );
      await discardBody(resp);
      return [];
    }
    if (!resp.ok) {
      console.warn('[CCTV] Luxembourg camera download failed:', resp.status);
      await discardBody(resp);
      return [];
    }
    let kml;
    try {
      kml = await readResponseTextCapped(resp, LUXEMBOURG_MAX_CATALOG_BYTES);
    } catch (error) {
      if (error?.code === 'RESPONSE_TOO_LARGE') {
        console.warn('[CCTV] Luxembourg catalog body exceeded byte ceiling');
        return [];
      }
      throw error;
    }
    const cameras = parseLuxembourgKml(kml)
      .map(luxembourgCameraToSource)
      .filter(Boolean);
    const unique = Array.from(
      new Map(cameras.map((camera) => [camera.id, camera])).values(),
    );
    const maxRaw = Number(
      process.env.CCTV_LUXEMBOURG_MAX_SOURCES || DEFAULT_LUXEMBOURG_MAX_SOURCES,
    );
    const maxCount = Number.isFinite(maxRaw)
      ? Math.max(8, Math.min(300, Math.floor(maxRaw)))
      : DEFAULT_LUXEMBOURG_MAX_SOURCES;
    const prioritized = prioritizeSources(unique, maxCount, LUXEMBOURG_ANCHORS);
    console.log(
      `[CCTV] Loaded Luxembourg camera sources: ${unique.length} (using nearest ${prioritized.length})`,
    );
    return prioritized;
  } catch (error) {
    console.warn(
      '[CCTV] Luxembourg camera download error:',
      error?.message || error,
    );
    return [];
  }
}
