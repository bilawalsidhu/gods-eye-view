/**
 * @module data/satelliteViews
 * @description Maps satellite classes and stations to their block of
 * `SATELLITE_VIEWS` and registers the sheet on a draw port.
 * Built from `satelliteViews.json`, the manifest that ships with
 * `public/sprites/satellite-views.webp` (18 rings 0°–170° covering
 * both orbital views from above and ground/Cockpit views looking up).
 */
import manifest from './satelliteViews.json' with { type: 'json' };
import { SATELLITE_DOT_SVG } from './satelliteDotArt.js';

const ISS_NORAD = 25544;
const TIANGONG_NORAD = 48274;
const ROCKET_BODY_NAME = /\bR\/B\b|ROCKET BODY/i;
const TIANGONG_NAME = /^(TIANGONG|TIANHE|WENTIAN|MENGTIAN|CSS\b)/i;
const ISS_NAME = /^ISS\b/i;

const SUBJECT_NAMES = Object.keys(manifest.subjects);
const SHEET = Object.freeze({
  image: `/sprites/${manifest.image}?v=${manifest.revision}`,
  halfImage: `/sprites/${manifest.halfImage}?v=${manifest.revision}`,
  cellPx: manifest.cellPx,
  columns: manifest.columns,
  rows: manifest.rows,
  ringStepDeg: manifest.ringStepDeg,
  rings: Object.freeze([...manifest.rings]),
});
const FRAMES = SHEET.rings.reduce((sum, n) => sum + n, 0);

export const SATELLITE_VIEWS = Object.freeze({
  id: 'satellite-views',
  sheet: SHEET,
  frames: FRAMES,
  fill: manifest.fill,
  subjects: Object.freeze(
    Object.fromEntries(
      SUBJECT_NAMES.map((name) => [name, manifest.subjects[name].first]),
    ),
  ),
  meta: Object.freeze(
    Object.fromEntries(
      SUBJECT_NAMES.map((name) => [
        name,
        Object.freeze({ ...manifest.subjects[name] }),
      ]),
    ),
  ),
});

/**
 * Neutral circular dot fallback drawn only while the WebP view sheet is still
 * loading (or if it fails to fetch), matching the PointPrimitive dot size
 * rather than showing a flat aircraft-style glyph or going invisible.
 */
const _b64 = (s) =>
  typeof btoa === 'function'
    ? btoa(s)
    : Buffer.from(s, 'utf8').toString('base64');

export const SATELLITE_DOT_FALLBACK = `data:image/svg+xml;base64,${_b64(SATELLITE_DOT_SVG)}`;

/** Nominal base CSS px size per satellite view subject. */
export const SATELLITE_SUBJECT_BASE_PX = Object.freeze({
  iss: 28,
  tiangong: 26,
  telecom: 42,
  imaging: 40,
  probes: 40,
  starlink: 16,
  debrisRB: 14,
  debrisFrag: 14,
});

/** One frozen image ref per subject, so equal refs share object identity. */
const refs = new Map();

/**
 * Resolve which satellite view-sheet subject draws a catalog entry.
 * @param {{noradId?: number, satelliteClass?: string|null, name?: string|null,
 *   satcat?: {objectType?: string|null}|null}} entry
 * @returns {'iss'|'tiangong'|'imaging'|'telecom'|'starlink'|'probes'|'debrisRB'|'debrisFrag'}
 */
export function satelliteViewSubject({
  noradId,
  satelliteClass,
  name = '',
  satcat = null,
} = {}) {
  if (noradId === ISS_NORAD) return 'iss';
  if (noradId === TIANGONG_NORAD) return 'tiangong';
  const label = String(name || '').trim();
  if (satelliteClass === 'stations') {
    if (TIANGONG_NAME.test(label)) return 'tiangong';
    if (ISS_NAME.test(label)) return 'iss';
    return 'probes';
  }
  // Most classified satellites are reconnaissance: drawn as imaging ones.
  if (satelliteClass === 'imaging' || satelliteClass === 'classified')
    return 'imaging';
  if (satelliteClass === 'telecom' || satelliteClass === 'nav')
    return 'telecom';
  if (satelliteClass === 'starlink') return 'starlink';
  if (satelliteClass === 'debris') {
    if (satcat?.objectType === 'R/B' || ROCKET_BODY_NAME.test(label))
      return 'debrisRB';
    return 'debrisFrag';
  }
  return 'probes';
}

/**
 * The view image ref `{views, first, fallback}` for a satellite subject,
 * or null for an unknown subject.
 * @param {string} subject
 * @returns {{views: string, first: number, fallback: string}|null}
 */
export function satelliteViewRef(subject) {
  const first = SATELLITE_VIEWS.subjects[subject];
  if (first === undefined) return null;
  let ref = refs.get(subject);
  if (!ref) {
    ref = Object.freeze({
      views: SATELLITE_VIEWS.id,
      first,
      fallback: SATELLITE_DOT_FALLBACK,
    });
    refs.set(subject, ref);
  }
  return ref;
}

/** Manifest metadata (`first`, `spanM`, `radiusM`, `renderRadiusM`) for a subject. */
export function satelliteViewMeta(subject) {
  return SATELLITE_VIEWS.meta[subject] ?? null;
}

/** Draw ports the satellite view sheet is registered on. */
const registered = new WeakSet();

/**
 * Register the satellite view sheet on a draw port, once per port, when its
 * renderer advertises the `viewSheets` capability. Safe to call repeatedly.
 * @param {{views?: Function}|null} drawPort
 * @param {ReadonlySet<string>|null} [capabilities]
 * @param {(url: string) => string} [resolveAsset]
 * @returns {boolean} Whether icons on this port can draw satellite views.
 */
export function registerSatelliteViews(
  drawPort,
  capabilities,
  resolveAsset = (url) => url,
) {
  if (!drawPort || typeof drawPort.views !== 'function') return false;
  if (!capabilities?.has?.('viewSheets')) return false;
  if (!registered.has(drawPort)) {
    const sheet = SATELLITE_VIEWS.sheet;
    drawPort.views(SATELLITE_VIEWS.id, {
      ...sheet,
      image: resolveAsset(sheet.image),
      halfImage: resolveAsset(sheet.halfImage),
    });
    registered.add(drawPort);
  }
  return true;
}
