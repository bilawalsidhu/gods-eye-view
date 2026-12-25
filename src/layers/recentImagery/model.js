import { gibsTileTemplate } from '../../maps/gibs.js';
import { msg } from '../../i18n/marker.js';

/**
 * Pure domain model for the Recent Imagery layer: products, the selection box,
 * per-day candidates, ranking and the keyless URL builders. No DOM, no Cesium,
 * no network.
 */

/** How far back the catalog looks, in UTC days. */
export const CATALOG_DAYS = 30;
/** How far back a box with no clear day in CATALOG_DAYS looks for one. */
export const LOOKBACK_DAYS = 90;
/** At most this many clear days from before CATALOG_DAYS join the list. */
export const LOOKBACK_KEEP = 3;

export const MAX_BOX_SIDE_KM = 1000;
/** ZOOM IN lands where the top-down view is this wide, well inside the cap. */
const FIT_VIEW_KM = 400;
const FIT_HEIGHT_KM = Object.freeze({ min: 5, max: 400 });
/** GIBS EPSG:3857 tiles do not exist beyond the Web-Mercator limit. */
export const MERCATOR_LAT_LIMIT = 85.0511;
const MAX_CLOUD_FOR_CLEAR = 20;
/** A pin's box side, in kilometres. */
export const PIN_BOX_SIDE_KM = 15;
/** A site's box reaches past its outline by this share of its span a side. */
export const SITE_PADDING = 0.075;
/**
 * A site's box grows to at least this side. The layer has no minimum of its
 * own; at 30 m a pixel, 1 km is about 33 pixels, enough to show a building
 * and what is round it.
 */
const MIN_SITE_SIDE_KM = 1;
const WVS_ENDPOINT = 'https://wvs.earthdata.nasa.gov/api/v1/snapshot';
export const KM_PER_DEG_LAT = 111.32;
const QUANTUM = 100000;
const DAY_MS = 86_400_000;

/** Longest box side the 10 m Sentinel-2 product serves. */
export const TEN_M_MAX_SIDE_KM = 200;

/** The two imagery slots a comparison drapes. */
export const SLOT_IDS = ['a', 'b'];

/** `value` clamped to 0..1, or `fallback` when it is not a number. */
export function clampUnit(value, fallback = 1) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : fallback;
}

/**
 * The Sentinel-2 band assets a `bands` display preset may name (Earth Search
 * asset names), with each one's pixel size in metres.
 */
export const S2_BAND_ASSETS = Object.freeze({
  red: 10,
  green: 10,
  blue: 10,
  nir: 10,
  nir08: 20,
  swir16: 20,
  swir22: 20,
});

/**
 * Keyless, browser-direct imagery products. HLS products are searched via
 * CMR; the VIIRS overview is a daily global mosaic with no granule catalog.
 * `source` is the on/off group the row chips toggle. Core's four are optical
 * with a cloud figure; an app may add more (extensions.js, addProducts),
 * each frozen, after Core's in this record.
 */
export const PRODUCTS = {
  S2: Object.freeze({
    label: 'S2 L2A', // i18n-ignore: product code
    name: msg('Sentinel-2'),
    source: 's2',
    sensor: msg('Sentinel-2 L2A'),
    resolutionM: 10,
    gibsLayer: null,
    maxLevel: 16,
    format: 'png',
    cmrCollection: null,
    cog: true,
    stac: Object.freeze({
      endpoint: 'https://earth-search.aws.element84.com/v1/search',
      collection: 'sentinel-2-l2a',
      assetOrigin: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com',
      // Only what a granule reads: a 100-item page drops from about 2 MB to
      // 155 kB. Earth Search keeps every asset an include does not name, so
      // the unused ones are excluded by name.
      fields: Object.freeze({
        include: Object.freeze([
          'id',
          'geometry',
          'collection',
          'properties.datetime',
          'properties.eo:cloud_cover',
          'properties.platform',
          'properties.proj:epsg',
          'properties.proj:code',
          'assets.visual.href',
          'assets.visual.proj:transform',
          'assets.visual.proj:shape',
          'assets.visual.proj:epsg',
          'assets.visual.proj:code',
          'assets.thumbnail.href',
          // The reflectance bands, read instead of the TCI where it clips
          // (see tone.js).
          'properties.earthsearch:boa_offset_applied',
          'assets.red.href',
          'assets.green.href',
          'assets.blue.href',
          // The scene classification, for cloud over the box (sclCloud.js).
          'assets.scl.href',
        ]),
        exclude: Object.freeze([
          'links',
          ...[
            'aot',
            'cloud',
            'coastal',
            'granule_metadata',
            'nir',
            'nir08',
            'nir09',
            'product_metadata',
            'rededge1',
            'rededge2',
            'rededge3',
            'snow',
            'swir16',
            'swir22',
            'tileinfo_metadata',
            'wvp',
          ].map((name) => `assets.${name}`),
          ...[
            'aot',
            'blue',
            'coastal',
            'green',
            'nir',
            'nir08',
            'nir09',
            'red',
            'rededge1',
            'rededge2',
            'rededge3',
            'scl',
            'swir16',
            'swir22',
            'visual',
            'wvp',
          ].map((name) => `assets.${name}-jp2`),
        ]),
      }),
    }),
    overview: false,
  }),
  S30: Object.freeze({
    label: 'HLS S30', // i18n-ignore: product code
    name: msg('Sentinel-2'),
    source: 'hls',
    sensor: msg('Sentinel-2 via HLS'),
    resolutionM: 30,
    gibsLayer: 'HLS_S30_Nadir_BRDF_Adjusted_Reflectance',
    maxLevel: 12,
    format: 'png',
    cmrCollection: 'C2021957295-LPCLOUD',
    overview: false,
    // The same Sentinel-2 overpass: its 10 m day's cloud over the box holds.
    sameOverpass: 'S2',
  }),
  L30: Object.freeze({
    label: 'HLS L30', // i18n-ignore: product code
    name: msg('Landsat 8/9'),
    source: 'hls',
    sensor: msg('Landsat 8/9 via HLS'),
    resolutionM: 30,
    gibsLayer: 'HLS_L30_Nadir_BRDF_Adjusted_Reflectance',
    maxLevel: 12,
    format: 'png',
    cmrCollection: 'C2021957657-LPCLOUD',
    overview: false,
  }),
  VIIRS: Object.freeze({
    label: 'VIIRS', // i18n-ignore: product code
    name: msg('Daily overview'),
    source: 'viirs',
    sensor: 'VIIRS NOAA-21',
    resolutionM: 250,
    gibsLayer: 'VIIRS_NOAA21_CorrectedReflectance_TrueColor',
    maxLevel: 9,
    format: 'jpg',
    cmrCollection: null,
    overview: true,
  }),
};
const BUILT_IN_PRODUCTS = Object.freeze(Object.keys(PRODUCTS));

/**
 * Product keys in list order: Core's, then the registered ones; only those
 * of `kind` when given.
 * @param {string} [kind]
 * @returns {string[]}
 */
export function productKeys(kind) {
  const keys = Object.keys(PRODUCTS);
  return kind ? keys.filter((key) => kindOf(key) === kind) : keys;
}

/** A product's kind: `'optical'` for Core's own. */
export function kindOf(key) {
  return PRODUCTS[key]?.kind ?? 'optical';
}

/** Whether a product's days carry a cloud figure (Core's all do). */
export function hasCloudFigure(key) {
  return PRODUCTS[key]?.cloud !== false;
}

/** Whether the key is one of Core's own products. */
export function isBuiltInProduct(key) {
  return BUILT_IN_PRODUCTS.includes(key);
}

/**
 * Adds products an app registered (extensions.js validates them first).
 * @param {Record<string, object>} specs Complete product entries.
 */
export function addProducts(specs) {
  for (const [key, spec] of Object.entries(specs)) {
    if (Object.hasOwn(PRODUCTS, key))
      throw new TypeError(`Product ${key} already exists`);
    PRODUCTS[key] = Object.freeze({ ...spec });
  }
}

/** Back to Core's own products; for tests. */
export function resetProductsForTests() {
  for (const key of Object.keys(PRODUCTS))
    if (!BUILT_IN_PRODUCTS.includes(key)) delete PRODUCTS[key];
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const toRadians = (degrees) => (degrees * Math.PI) / 180;
/** A longitude brought back into ±180 after one step past it. */
const wrapLon = (value) =>
  value > 180 ? value - 360 : value < -180 ? value + 360 : value;
const pad2 = (value) => String(value).padStart(2, '0');

/** A box edge as a number, or null when it is missing, blank or not numeric. */
function edgeNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * Coerce a box to `{ west, south, east, north }` with south ≤ north. West and
 * east are not swapped: west > east is the short arc across the dateline.
 * Null when any edge is nonfinite.
 */
function normalizeBox(box) {
  if (!box || typeof box !== 'object') return null;
  const [west, south, east, north] = [
    box.west,
    box.south,
    box.east,
    box.north,
  ].map(edgeNumber);
  if ([west, south, east, north].some((edge) => edge == null)) return null;
  return {
    west,
    south: Math.min(south, north),
    east,
    north: Math.max(south, north),
  };
}

/**
 * Degrees of longitude going east from `west` to `east`. A west > east pair
 * wraps across the antimeridian (`lonSpanDeg(170, -170)` is 20 and
 * `lonSpanDeg(10, -10)` is 340). A west <= east pair is `east - west`,
 * even the long way round.
 * @param {number} west Degrees.
 * @param {number} east Degrees.
 * @returns {number}
 */
export function lonSpanDeg(west, east) {
  return east >= west ? east - west : east + 360 - west;
}

/** A comparable key for a degrees box. */
export const boxKey = (box) =>
  [box.west, box.south, box.east, box.north].map(Number).join(',');

/**
 * One or two boxes with west <= east that cover the same area. A dateline
 * box is split at ±180 so each side is a plain rectangle for a draped layer
 * or a Worldview request. A box with a missing or nonfinite edge is [].
 * So is a dateline box of zero width (west 180, east -180).
 * @param {object} box Degrees box.
 * @returns {Array<object>}
 */
export function nonCrossingBoxes(box) {
  const normalized = normalizeBox(box);
  if (!normalized) return [];
  const { west, south, east, north } = normalized;
  if (!(west > east)) return [normalized];
  const parts = [];
  if (west < 180) parts.push({ west, south, east: 180, north });
  if (east > -180) parts.push({ west: -180, south, east, north });
  return parts;
}

/**
 * Whether two boxes share any ground, edges included. Either may cross the
 * dateline. A box with a missing or nonfinite edge overlaps nothing.
 * @param {object} first Degrees box.
 * @param {object} second Degrees box.
 * @returns {boolean}
 */
export function boxesOverlap(first, second) {
  const others = nonCrossingBoxes(second);
  return nonCrossingBoxes(first).some((a) =>
    others.some(
      (b) =>
        a.west <= b.east &&
        b.west <= a.east &&
        a.south <= b.north &&
        b.south <= a.north,
    ),
  );
}

/**
 * Side lengths of a box in km: the longitude span at its mid-latitude (the
 * short arc when the box crosses the dateline; a west <= east box is not
 * shortened), and its latitude span.
 * @param {object} box Degrees box.
 * @returns {{ width: number, height: number }}
 */
export function boxSideKm(box) {
  const normalized = normalizeBox(box);
  if (!normalized) return { width: NaN, height: NaN };
  const midLat = (normalized.south + normalized.north) / 2;
  return {
    width:
      lonSpanDeg(normalized.west, normalized.east) *
      KM_PER_DEG_LAT *
      Math.cos(toRadians(midLat)),
    height: (normalized.north - normalized.south) * KM_PER_DEG_LAT,
  };
}

const refuse = (reason, message) => ({ ok: false, reason, message });

/**
 * Validate a selection box for the catalog and the tile providers. A box
 * with west > east is the short arc across the dateline and is accepted
 * when that arc is under the size cap.
 * @param {object} box Degrees box.
 * @returns {{ ok: true, box: object } | { ok: false, reason: 'polar' | 'degenerate' | 'too-large' | 'invalid', message: string }}
 */
export function validateBox(box) {
  const normalized = normalizeBox(box);
  if (!normalized) return refuse('invalid', msg('Box edges must be finite'));
  const { west, south, east, north } = normalized;
  if (Math.abs(west) > 180 || Math.abs(east) > 180)
    return refuse('invalid', msg('Longitudes must be within ±180°'));
  // Size first: a whole-globe view should offer ZOOM IN, not the ±85° refusal.
  const { width, height } = boxSideKm(normalized);
  if (width > MAX_BOX_SIDE_KM || height > MAX_BOX_SIDE_KM)
    return refuse('too-large', sizeRefusal('Box', Math.max(width, height)));
  if (
    Math.abs(south) > MERCATOR_LAT_LIMIT ||
    Math.abs(north) > MERCATOR_LAT_LIMIT
  )
    return refuse(
      'polar',
      `Imagery stops at ±${MERCATOR_LAT_LIMIT.toFixed(2)}° latitude`,
    );
  if (lonSpanDeg(west, east) === 0 || north === south)
    return refuse('degenerate', msg('Box must enclose an area'));
  return { ok: true, box: normalized };
}

const formatKm = (km) => Math.round(Number(km) || 0).toLocaleString('en-US');

/**
 * One short line; the panel's hint says what to do about it. `noun` is 'Box'
 * or 'View' (USE VIEW) or 'Area' (a workflow's drawn shape, placeArea.js), as
 * src/ui/recentImagery/notices.js reads it back.
 */
export function sizeRefusal(noun, sideKm) {
  return `${noun} is ${formatKm(sideKm)} km wide · limit ${formatKm(MAX_BOX_SIDE_KM)} km`;
}

/**
 * The camera height, in metres, at which a top-down view is `FIT_VIEW_KM`
 * wide: the horizontal half-angle is atan(tan(fovy / 2) · width / height).
 * Clamped to 5–400 km; without a canvas or FOV, a square 60° view.
 * @param {{ width?: number, height?: number, fovy?: number }} view Canvas size in px, vertical FOV in radians.
 * @returns {number}
 */
export function fitViewHeightM({ width, height, fovy } = {}) {
  const aspect = Number(width) / Number(height);
  const valid =
    Number.isFinite(aspect) && aspect > 0 && fovy > 0 && fovy < Math.PI;
  const halfWidth = valid ? Math.tan(fovy / 2) * aspect : Math.tan(Math.PI / 6);
  const km = FIT_VIEW_KM / (2 * halfWidth);
  return Math.min(FIT_HEIGHT_KM.max, Math.max(FIT_HEIGHT_KM.min, km)) * 1000;
}

/** A box's view leaves this much room round it. */
const BOX_VIEW_MARGIN = 1.2;
/** No lower than this over a small site. */
const BOX_VIEW_MIN_KM = 1;

/**
 * The camera height, in metres, at which a top-down view shows all of `box`
 * with a little room round it: the box's ground width and height against
 * the view's half-angles (as `fitViewHeightM`), at least 1 km. `share` is
 * the part of the view's width and height the box must fit in (1 = all).
 * @param {object} box Degrees box (west > east across the dateline).
 * @param {{ width?: number, height?: number, fovy?: number, share?: number[] }} view Canvas size in px, vertical FOV in radians.
 * @returns {number | null} Null without a valid box.
 */
export function boxViewHeightM(box, { width, height, fovy, share } = {}) {
  const normalized = normalizeBox(box);
  if (!normalized) return null;
  const aspect = Number(width) / Number(height);
  const valid =
    Number.isFinite(aspect) && aspect > 0 && fovy > 0 && fovy < Math.PI;
  const [shareW, shareH] = Array.isArray(share) ? share : [];
  const halfTall =
    (valid ? Math.tan(fovy / 2) : Math.tan(Math.PI / 6)) *
    (shareH > 0 ? Math.min(1, shareH) : 1);
  const halfWide =
    (valid ? Math.tan(fovy / 2) * aspect : Math.tan(Math.PI / 6)) *
    (shareW > 0 ? Math.min(1, shareW) : 1);
  const lat = ((normalized.south + normalized.north) / 2) * (Math.PI / 180);
  const wideKm =
    lonSpanDeg(normalized.west, normalized.east) *
    KM_PER_DEG_LAT *
    Math.cos(lat);
  const tallKm = (normalized.north - normalized.south) * KM_PER_DEG_LAT;
  const km =
    Math.max(wideKm / (2 * halfWide), tallKm / (2 * halfTall)) *
    BOX_VIEW_MARGIN;
  return Math.max(BOX_VIEW_MIN_KM, km) * 1000;
}

/** Panels covering more than this share of the view on one axis are ignored. */
const MIN_FREE_SHARE = 0.25;

/**
 * Where a top-down camera goes to show all of `box` inside the part of the
 * view the panels leave clear: its height above the ground and the point
 * under it, shifted so the box sits in the middle of that part. `insets` are
 * the CSS pixels covered on each side. An axis the panels leave less than a
 * quarter of is framed as if they were not there (a phone sheet over the map).
 * @param {object} box Degrees box (west > east across the dateline).
 * @param {{ width?: number, height?: number, fovy?: number,
 *   insets?: { left?: number, right?: number, top?: number, bottom?: number } }} view
 * @returns {{ viewM: number, lon: number, lat: number, x: number } | null}
 *   `x` is where the box's centre lands across the view (0..1, to 0.01).
 *   Null without a valid box.
 */
export function boxViewFrame(box, { width, height, fovy, insets } = {}) {
  const centre = boxCentre(box);
  const w = Number(width);
  const h = Number(height);
  const sized = w > 0 && h > 0;
  const side = (value) => (sized && Number(value) > 0 ? Number(value) : 0);
  let left = side(insets?.left);
  let right = side(insets?.right);
  let top = side(insets?.top);
  let bottom = side(insets?.bottom);
  if (sized && (w - left - right) / w < MIN_FREE_SHARE) left = right = 0;
  if (sized && (h - top - bottom) / h < MIN_FREE_SHARE) top = bottom = 0;
  const share = sized ? [(w - left - right) / w, (h - top - bottom) / h] : null;
  const viewM = boxViewHeightM(box, { width, height, fovy, share });
  if (viewM === null || !centre) return null;
  if (!left && !right && !top && !bottom)
    return { viewM, lon: centre.lon, lat: centre.lat, x: 0.5 };
  const halfTall =
    fovy > 0 && fovy < Math.PI ? Math.tan(fovy / 2) : Math.tan(Math.PI / 6);
  // Ground metres per CSS pixel at the view's centre, looking straight down.
  const mPerPx = (viewM * halfTall) / (h / 2);
  // The clear part's centre sits (dx, dy) px right of and below the view's;
  // the camera looks that far the other way from the box's centre.
  const eastM = ((right - left) / 2) * mPerPx;
  const northM = ((top - bottom) / 2) * mPerPx;
  const cosLat = Math.max(0.01, Math.cos(centre.lat * (Math.PI / 180)));
  let lon = centre.lon + eastM / 1000 / (KM_PER_DEG_LAT * cosLat);
  if (lon > 180) lon -= 360;
  else if (lon < -180) lon += 360;
  const lat = centre.lat + northM / 1000 / KM_PER_DEG_LAT;
  return {
    viewM,
    lon,
    lat: Math.max(-89.9, Math.min(89.9, lat)),
    x: Math.round(((left + (w - left - right) / 2) / w) * 100) / 100,
  };
}

/**
 * The latitude ZOOM IN centres on: the target's, moved towards the equator
 * until the top-down view at `heightM` stays inside ±85.05°, where boxes
 * are accepted. The view's half-height is the arc a ray at half the
 * vertical FOV reaches on a sphere (without a FOV, a 60° view).
 * @param {number} lat Target latitude in degrees.
 * @param {number} heightM Camera height in metres.
 * @param {number} [fovy] Vertical FOV in radians.
 * @returns {number}
 */
export function fitCentreLat(lat, heightM, fovy) {
  const halfAngle = fovy > 0 && fovy < Math.PI ? fovy / 2 : Math.PI / 6;
  const radiusKm = (KM_PER_DEG_LAT * 180) / Math.PI;
  const ratio = (radiusKm + heightM / 1000) / radiusKm;
  const halfArcDeg =
    ((Math.asin(Math.min(1, ratio * Math.sin(halfAngle))) - halfAngle) * 180) /
    Math.PI;
  const limit = MERCATOR_LAT_LIMIT - halfArcDeg;
  return Math.max(-limit, Math.min(limit, lat));
}

/**
 * The centre of a box, in degrees. A dateline box (west > east) is centred
 * on the short arc, not the arithmetic mean, which would be the other side
 * of the globe.
 * @param {object} box Degrees box.
 * @returns {{ lon: number, lat: number } | null}
 */
export function boxCentre(box) {
  const normalized = normalizeBox(box);
  if (!normalized) return null;
  return {
    lon: wrapLon(
      normalized.west + lonSpanDeg(normalized.west, normalized.east) / 2,
    ),
    lat: (normalized.south + normalized.north) / 2,
  };
}

/**
 * A square box centred on a pin, `sideKm` on the ground (the east–west extent
 * widens by 1/cos(lat)); null when the result would not validate. A pin whose
 * box passes ±180 gets the short-arc box (west > east), the same convention
 * as a dragged dateline box, with edges wrapped into ±180.
 * @param {number} lon Degrees.
 * @param {number} lat Degrees.
 * @param {number} [sideKm]
 * @returns {object | null}
 */
export function boxFromPin(lon, lat, sideKm = PIN_BOX_SIDE_KM) {
  if (!finite(lon) || !finite(lat) || !finite(sideKm) || sideKm <= 0)
    return null;
  if (Math.abs(lon) > 180) return null;
  const cosLat = Math.cos(toRadians(lat));
  if (cosLat <= 0) return null;
  const halfLat = sideKm / 2 / KM_PER_DEG_LAT;
  const halfLon = sideKm / 2 / (KM_PER_DEG_LAT * cosLat);
  // A half-width of 90° or more is not a short arc; refuse rather than wrap.
  if (halfLon >= 90) return null;
  const clampLat = (value) =>
    Math.max(-MERCATOR_LAT_LIMIT, Math.min(MERCATOR_LAT_LIMIT, value));
  const result = validateBox({
    west: wrapLon(lon - halfLon),
    south: clampLat(lat - halfLat),
    east: wrapLon(lon + halfLon),
    north: clampLat(lat + halfLat),
  });
  return result.ok ? result.box : null;
}

/**
 * The box for a site from its outline's degrees box (west > east across the
 * dateline): padded `SITE_PADDING` a side, each side grown about the centre
 * to at least `MIN_SITE_SIDE_KM`. A site over the size cap gets the largest
 * box allowed, centred on it (`centred: true`). A box the layer cannot show
 * (beyond the latitude limit) is returned for the layer to refuse.
 * @param {object} outline Degrees box.
 * @returns {{ box: object, centred: boolean } | null} Null for a nonfinite outline.
 */
export function boxForSite(outline) {
  const site = normalizeBox(outline);
  if (!site) return null;
  const centre = boxCentre(site);
  const cosLat = Math.cos(toRadians(centre.lat));
  const halfLonSpan =
    (lonSpanDeg(site.west, site.east) / 2) * (1 + 2 * SITE_PADDING);
  const halfLatSpan = ((site.north - site.south) / 2) * (1 + 2 * SITE_PADDING);
  if (
    2 * halfLonSpan * KM_PER_DEG_LAT * cosLat > MAX_BOX_SIDE_KM ||
    2 * halfLatSpan * KM_PER_DEG_LAT > MAX_BOX_SIDE_KM
  ) {
    // 5 m under the cap: a share link rounds edges to 1e-5° (about 1 m),
    // which can put the cap itself over it.
    const box = boxFromPin(centre.lon, centre.lat, MAX_BOX_SIDE_KM - 0.005);
    if (box) return { box, centred: true };
  }
  const minHalfDeg = MIN_SITE_SIDE_KM / 2 / KM_PER_DEG_LAT;
  const halfLon = Math.max(halfLonSpan, cosLat > 0 ? minHalfDeg / cosLat : 0);
  const halfLat = Math.max(halfLatSpan, minHalfDeg);
  // Padding never carries a site inside the latitude limit beyond it.
  const inside =
    Math.abs(site.south) <= MERCATOR_LAT_LIMIT &&
    Math.abs(site.north) <= MERCATOR_LAT_LIMIT;
  const clampLat = (value) =>
    inside
      ? Math.max(-MERCATOR_LAT_LIMIT, Math.min(MERCATOR_LAT_LIMIT, value))
      : value;
  return {
    box: {
      west: wrapLon(centre.lon - halfLon),
      south: clampLat(centre.lat - halfLat),
      east: wrapLon(centre.lon + halfLon),
      north: clampLat(centre.lat + halfLat),
    },
    centred: false,
  };
}

function mapBox(box, fn) {
  if (!box || typeof box !== 'object') return null;
  // Converting first would turn a blank edge into 0 before normalizeBox sees it.
  const edge = (value) => {
    const number = edgeNumber(value);
    return number == null ? null : fn(number);
  };
  return normalizeBox({
    west: edge(box.west),
    south: edge(box.south),
    east: edge(box.east),
    north: edge(box.north),
  });
}

/** Degrees box from a degrees rectangle (the camera port's `viewRectangle`). */
export function boxFromDegrees(rectangle) {
  return mapBox(rectangle, (degrees) => degrees);
}

/** Degrees box → signed integers at degrees × 100000 (the share-link form). */
export function quantizeBox(box) {
  return mapBox(normalizeBox(box), (value) => Math.round(value * QUANTUM));
}

/** Inverse of `quantizeBox`. */
export function dequantizeBox(ints) {
  return mapBox(ints, (value) => Number(value) / QUANTUM);
}

/**
 * Whether the 10 m product serves a box: its longer side is at most `TEN_M_MAX_SIDE_KM`.
 * Measured on the share-link rounding of the box, so a shared link gives the
 * same answer as the box it came from.
 * @param {object} box Degrees box.
 * @returns {boolean}
 */
export function tenMetreAllowed(box) {
  const ints = quantizeBox(box);
  if (!ints) return false;
  const { width, height } = boxSideKm(dequantizeBox(ints));
  return Math.max(width, height) <= TEN_M_MAX_SIDE_KM;
}

/**
 * The credit of a candidate's imagery. Licence and provider names stay
 * as written, like the GIBS credit.
 * @param {{ product?: string, day?: string }} candidate
 * @returns {string}
 */
export function creditFor(candidate) {
  const product = candidate?.product;
  const year = String(candidate?.day ?? '').slice(0, 4);
  // A registered product names its own credit; `{year}` in it is the day's.
  const credit =
    product && !isBuiltInProduct(product) ? PRODUCTS[product]?.credit : null;
  if (credit)
    return typeof credit === 'string'
      ? credit.replaceAll('{year}', year)
      : credit;
  if (product === 'S2')
    return `Contains modified Copernicus Sentinel data ${year} · Earth Search`;
  return 'NASA GIBS';
}

/** A day's scene ids in order. The same key with other scenes draws other pixels. */
export function sceneKey(candidate) {
  return (candidate?.granules ?? [])
    .map((granule) => granule?.id ?? '')
    .join('\n');
}

function isValidDay(day) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day));
  if (!match) return false;
  const time = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  );
  return (
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day
  );
}

/**
 * UTC calendar day (`YYYY-MM-DD`) of an ISO timestamp, Date or day string;
 * null when unparseable or not a real day.
 * @param {string | number | Date} value
 * @returns {string | null}
 */
export function utcDay(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value))
    return isValidDay(value) ? value : null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time)
    ? new Date(time).toISOString().slice(0, 10)
    : null;
}

/** UTC midnight of a `YYYY-MM-DD` day in epoch ms, for locale formatting; null otherwise. */
export function dayTime(day) {
  return isValidDay(day) ? Date.parse(`${day}T00:00:00Z`) : null;
}

/** `17:12` (UTC) for an ISO timestamp; '' when unparseable. */
export function hhmm(iso) {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  const date = new Date(time);
  return `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
}

/** Candidate key: `PRODUCT:YYYY-MM-DD`, or `PRODUCT:YYYY-MM-DDTHH` for an hour of frames. */
function candidateKey(product, day, hour) {
  return hour === undefined
    ? `${product}:${day}`
    : `${product}:${day}T${pad2(hour)}`;
}

/**
 * Split a candidate key; null when the product is unknown or the day (or
 * hour) invalid. An hour key also gives `hour`.
 */
export function parseCandidateKey(key) {
  const match = /^([A-Z0-9]{2,6}):(\d{4}-\d{2}-\d{2})(?:T(\d{2}))?$/.exec(
    String(key),
  );
  if (!match || !Object.hasOwn(PRODUCTS, match[1]) || !isValidDay(match[2]))
    return null;
  if (match[3] === undefined) return { product: match[1], day: match[2] };
  const hour = Number(match[3]);
  return hour <= 23 ? { product: match[1], day: match[2], hour } : null;
}

/**
 * The time a request asks for: the day of a day candidate, or the instant
 * `minute` minutes into the hour of a frames candidate.
 * @param {{ day: string, hour?: number }} candidate
 * @param {number} [minute]
 * @returns {string}
 */
export function timeOf(candidate, minute = 0) {
  if (!Number.isInteger(candidate?.hour)) return candidate?.day;
  const clamped = Math.min(59, Math.max(0, Math.trunc(Number(minute) || 0)));
  return `${candidate.day}T${pad2(candidate.hour)}:${pad2(clamped)}:00Z`;
}

/**
 * The file name EXPORT saves a candidate under; an hour of frames carries
 * its open step: `recent-imagery-GX-2026-12-14T1720.png`.
 */
export function exportName(candidate) {
  const time = timeOf(candidate, candidate?.minute);
  const stamp = Number.isInteger(candidate?.hour)
    ? time.slice(0, 13) + time.slice(14, 16)
    : time;
  return `recent-imagery-${candidate?.product}-${stamp}.png`;
}

const HOUR_MS = 3_600_000;

/**
 * The last hours of a frames product, one an hour, newest first; the newest
 * is the UTC hour of `nowIso` less the product's latency, and its
 * `lastMinute` the last step published by then (59 less a step for the rest).
 * @param {string} product
 * @param {string | Date} nowIso
 * @returns {Array<object>}
 */
export function frameCandidates(product, nowIso) {
  const spec = PRODUCTS[product];
  const now = nowIso instanceof Date ? nowIso.getTime() : Date.parse(nowIso);
  if (!spec?.frames || !Number.isFinite(now)) return [];
  const { stepMinutes, hours, latencyMinutes } = spec.frames;
  const published = now - latencyMinutes * 60_000;
  const newest = Math.floor(published / HOUR_MS) * HOUR_MS;
  const fullHour = 60 - stepMinutes;
  const newestLast =
    Math.floor((published - newest) / 60_000 / stepMinutes) * stepMinutes;
  const out = [];
  for (let i = 0; i < hours; i += 1) {
    const start = new Date(newest - i * HOUR_MS);
    const day = start.toISOString().slice(0, 10);
    const hour = start.getUTCHours();
    out.push({
      key: candidateKey(product, day, hour),
      product,
      day,
      hour,
      stepMinutes,
      lastMinute: i === 0 ? newestLast : fullHour,
      granules: [],
      satellites: [...(spec.satellites ?? [])],
      cloud: null,
      timeRange: null,
      availability: 'unknown',
      coverage: 'full',
    });
  }
  return out;
}

/** Degrees of arc from the point under a geostationary satellite to a point. */
function arcFromSubpoint(subLon, lon, lat) {
  const rad = Math.PI / 180;
  const cos = Math.cos(lat * rad) * Math.cos((lon - subLon) * rad);
  return Math.acos(Math.max(-1, Math.min(1, cos))) / rad;
}

/**
 * Product keys a search over `box` lists: every key that is not a frames
 * product with a footprint, and of those, only the one whose satellite is
 * nearest the box's centre, if its disc holds it.
 * @param {string[]} keys
 * @param {object} box
 * @returns {string[]}
 */
export function framesInView(keys, box) {
  const normalized = normalizeBox(box);
  const placed = (key) => PRODUCTS[key]?.frames && PRODUCTS[key]?.footprint;
  if (!normalized) return keys.filter((key) => !placed(key));
  const east =
    normalized.east < normalized.west ? normalized.east + 360 : normalized.east;
  let lon = (normalized.west + east) / 2;
  if (lon > 180) lon -= 360;
  const lat = (normalized.south + normalized.north) / 2;
  let nearest = null;
  let nearestArc = Infinity;
  for (const key of keys.filter(placed)) {
    const { lon: subLon, maxDeg } = PRODUCTS[key].footprint;
    const arc = arcFromSubpoint(subLon, lon, lat);
    if (arc <= maxDeg && arc < nearestArc) {
      nearest = key;
      nearestArc = arc;
    }
  }
  return keys.filter((key) => !placed(key) || key === nearest);
}

const cloudOf = (granule) => (finite(granule?.cloud) ? granule.cloud : null);

function buildCandidate(product, day, granules) {
  const clouds = granules.map(cloudOf).filter((value) => value !== null);
  const starts = granules
    .map((granule) => Date.parse(granule.timeStart))
    .filter(Number.isFinite);
  const ends = granules
    .map((granule) => Date.parse(granule.timeEnd ?? granule.timeStart))
    .filter(Number.isFinite);
  return {
    key: candidateKey(product, day),
    product,
    day,
    granules,
    // The satellites that took the day's granules (ARCHIVE_SATELLITES ids).
    satellites: [
      ...new Set(granules.map((granule) => granule.satellite).filter(Boolean)),
    ].sort(),
    cloud: clouds.length
      ? { min: Math.min(...clouds), max: Math.max(...clouds) }
      : null,
    timeRange:
      starts.length && ends.length
        ? {
            start: new Date(Math.min(...starts)).toISOString(),
            end: new Date(Math.max(...ends)).toISOString(),
          }
        : null,
    availability: granules.length ? 'present' : 'empty',
    coverage: 'unknown',
  };
}

/**
 * Group granules into one candidate per product and UTC day of `timeStart`,
 * newest first. Granules without a known product or start time are dropped.
 * @param {Array<object>} granules
 * @returns {Array<object>}
 */
export function groupGranulesByDay(granules) {
  const buckets = new Map();
  for (const granule of Array.isArray(granules) ? granules : []) {
    const day = utcDay(granule?.timeStart);
    if (!PRODUCTS[granule?.product] || !day) continue;
    const key = candidateKey(granule.product, day);
    if (!buckets.has(key))
      buckets.set(key, { product: granule.product, day, granules: [] });
    buckets.get(key).granules.push(granule);
  }
  return mergeCandidates([
    [...buckets.values()].map(({ product, day, granules: list }) =>
      buildCandidate(product, day, list),
    ),
  ]);
}

/**
 * One candidate per UTC day for the last `days` days, today first, for a
 * daily global mosaic (a product marked `overview` with no catalog: Core's
 * VIIRS overview, or one an app registered). Availability stays unknown until
 * the thumbnail probe answers; coverage is full because the mosaic is global.
 * @param {string} product
 * @param {string | Date} todayIso
 * @param {number} [days]
 * @returns {Array<object>}
 */
export function overviewCandidates(product, todayIso, days = CATALOG_DAYS) {
  if (PRODUCTS[product]?.frames) return frameCandidates(product, todayIso);
  const today = utcDay(todayIso);
  if (!today) return [];
  const satellites =
    PRODUCTS[product]?.satellites ?? (product === 'VIIRS' ? ['N21'] : []);
  let start = Date.parse(`${today}T00:00:00Z`);
  const wms = PRODUCTS[product]?.wms;
  if (wms?.time) {
    // A day waits for its own instant and the server's delay.
    const now =
      todayIso instanceof Date ? todayIso.getTime() : Date.parse(todayIso);
    const [hours, minutes] = wms.time.split(':').map(Number);
    const wait = (hours * 60 + minutes + wms.latencyMinutes) * 60_000;
    start = Math.floor((now - wait) / DAY_MS) * DAY_MS;
  }
  const out = [];
  for (let i = 0; i < Math.max(0, Math.trunc(days)); i += 1) {
    const day = new Date(start - i * DAY_MS).toISOString().slice(0, 10);
    out.push({
      key: candidateKey(product, day),
      product,
      day,
      granules: [],
      satellites: [...satellites],
      cloud: null,
      timeRange: null,
      availability: 'unknown',
      coverage: 'full',
    });
  }
  return out;
}

/** Core's VIIRS overview days (overviewCandidates for 'VIIRS'). */
export function viirsCandidates(todayIso, days = CATALOG_DAYS) {
  return overviewCandidates('VIIRS', todayIso, days);
}

/** Lon/lat bounds of a ring. */
export function ringBounds(ring) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lon, lat] of ring) {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return { west, south, east, north };
}

/**
 * Merge candidate lists newest day first (newest hour first within a day),
 * then S2, S30, L30, VIIRS; the first
 * occurrence of a key wins.
 * @param {Array<Array<object>>} lists
 * @returns {Array<object>}
 */
export function mergeCandidates(lists) {
  const byKey = new Map();
  for (const list of lists) {
    for (const candidate of list || []) {
      if (candidate?.key && !byKey.has(candidate.key))
        byKey.set(candidate.key, candidate);
    }
  }
  return [...byKey.values()].sort((a, b) =>
    a.day !== b.day
      ? a.day < b.day
        ? 1
        : -1
      : (b.hour ?? -1) - (a.hour ?? -1) ||
        productOrder(a.product) - productOrder(b.product),
  );
}

function productOrder(key) {
  const index = productKeys().indexOf(key);
  return index < 0 ? Infinity : index;
}

export function pointInPolygon(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const crosses =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi || Number.EPSILON) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

// Return the point in each intersecting search box's longitude coordinates.
export function pointBoxMatches(box, lon, lat) {
  if (!Number.isFinite(lon) || Math.abs(lon) > 180 || !Number.isFinite(lat))
    return [];
  const matches = [];
  for (const part of nonCrossingBoxes(box)) {
    if (lat < part.south || lat > part.north) continue;
    for (const x of [lon + 360, lon, lon - 360]) {
      if (x >= part.west && x <= part.east)
        matches.push({ lon: x, key: boxKey(part) });
    }
  }
  return matches;
}

/** A granule's known footprint rings: one on each side of ±180° when it is split there. */
const ringsOf = (granule) =>
  (granule?.footprints?.length
    ? granule.footprints
    : [granule?.footprint]
  ).filter((ring) => Array.isArray(ring) && ring.length >= 3);

/**
 * The part of a day candidate whose known footprints contain the point.
 * @param {object} candidate
 * @param {number} lon
 * @param {number} lat
 * @returns {?object}
 */
export function candidateAtPoint(candidate, lon, lat) {
  const holds = (ring) => {
    const crossesDateline = ring.some(
      ([x], i) => Math.abs(x - ring[(i + 1) % ring.length][0]) > 180,
    );
    if (!crossesDateline) return pointInPolygon(lon, lat, ring);
    // Shift the cut to Greenwich so a granule around ±180° stays together.
    const shift = (value) => (value < 0 ? value + 360 : value);
    const unwrapped = ring.map(([x, y]) => [shift(x), y]);
    return pointInPolygon(shift(lon), lat, unwrapped);
  };
  const granules = (candidate?.granules || []).filter((granule) =>
    ringsOf(granule).some(holds),
  );
  return granules.length
    ? buildCandidate(candidate.product, candidate.day, granules)
    : null;
}

/**
 * How much of the box a candidate's granule footprints cover, sampled at the
 * four corners and the centre: `full`, `partial`, or `unknown` without
 * footprints.
 * @param {object} candidate
 * @param {object} box Degrees box.
 * @returns {'full' | 'partial' | 'unknown'}
 */
export function coverageFor(candidate, box) {
  const normalized = normalizeBox(box);
  const footprints = (candidate?.granules || []).flatMap(ringsOf);
  if (!normalized || !footprints.length) return 'unknown';
  const { west, south, east, north } = normalized;
  const centre = boxCentre(normalized);
  // A dateline box is one continuous range starting at its west edge. A
  // longitude on the east side (at or past ±180) shifts by 360. One just
  // outside the west corner stays put: shifting every value below west would
  // send that corner the long way round and miss a footprint that covers it.
  const crossing = west > east;
  const project = (lon) =>
    crossing && lon < west && (lon <= east || lon - east < west - lon)
      ? lon + 360
      : lon;
  const samples = [
    [project(west), south],
    [project(east), south],
    [project(east), north],
    [project(west), north],
    [project(centre.lon), centre.lat],
  ];
  return samples.every(([lon, lat]) =>
    footprints.some((ring) =>
      pointInPolygon(
        lon,
        lat,
        crossing ? ring.map(([x, y]) => [project(x), y]) : ring,
      ),
    ),
  )
    ? 'full'
    : 'partial';
}

// Clip the segment's parameter interval [0, 1] against the four box edges.
function segmentMeetsBox([x0, y0], [x1, y1], { west, south, east, north }) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [
    [-dx, x0 - west],
    [dx, east - x0],
    [-dy, y0 - south],
    [dy, north - y0],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return false;
  }
  return true;
}

function ringMeetsBox(ring, part) {
  return (
    ring.some((point, i) =>
      segmentMeetsBox(point, ring[(i + 1) % ring.length], part),
    ) || pointInPolygon(part.west, part.south, ring)
  );
}

// Check the footprint's bounds first, then its polygon. An unknown footprint
// or one across the dateline counts as touching.
function footprintTouches(ring, box) {
  if (!Array.isArray(ring) || ring.length < 3) return true;
  if (ring.some(([x], i) => Math.abs(x - ring[(i + 1) % ring.length][0]) > 180))
    return true;
  const lons = ring.map(([x]) => x);
  const lats = ring.map(([, y]) => y);
  const [west, east] = [Math.min(...lons), Math.max(...lons)];
  const [south, north] = [Math.min(...lats), Math.max(...lats)];
  return nonCrossingBoxes(box).some(
    (part) =>
      west <= part.east &&
      east >= part.west &&
      south <= part.north &&
      north >= part.south &&
      ringMeetsBox(ring, part),
  );
}

/**
 * The HLS days of a catalog answer read for a larger box, as a search of
 * `box` would list them: the granules whose footprint touches `box`,
 * coverage scored against `box`. A collection in `truncatedProducts` can hold
 * only part of its oldest day read and none before it, so only its days newer
 * than that day are kept; a collection read whole keeps all its days. Without
 * that list, `truncated` caps both collections.
 * @param {{ candidates?: Array<object>, truncated?: boolean, truncatedProducts?: string[] }} answer
 * @param {object} box Degrees box.
 * @returns {Array<object>}
 */
export function hlsDaysOver(
  { candidates = [], truncated = false, truncatedProducts },
  box,
) {
  const hls = candidates.filter((c) => c.granules?.length);
  const capped = Array.isArray(truncatedProducts)
    ? truncatedProducts
    : truncated
      ? ['S30', 'L30']
      : [];
  const cutoffs = new Map();
  for (const product of capped) {
    const days = hls.filter((c) => c.product === product).map((c) => c.day);
    cutoffs.set(
      product,
      days.reduce((a, b) => (b < a ? b : a), days[0] ?? ''),
    );
  }
  const granules = hls
    .filter((c) => c.day > (cutoffs.get(c.product) ?? ''))
    .flatMap((c) =>
      c.granules.filter((g) => footprintTouches(g.footprint, box)),
    );
  return groupGranulesByDay(granules).map((c) => ({
    ...c,
    coverage: coverageFor(c, box),
  }));
}

/** The Max cloud stops, Any first; a share link stores one of these. */
export const MAX_CLOUD_STEPS = Object.freeze(['any', '50', '20', '10']);

/**
 * The percent a Max cloud value stands for: null for Any or anything that is
 * not one of the stops.
 * @param {string | number | null | undefined} value
 * @returns {number | null}
 */
export function maxCloudPercent(value) {
  const step = String(value ?? '');
  return step !== 'any' && MAX_CLOUD_STEPS.includes(step) ? Number(step) : null;
}

/** Look-back 10 m days this cloudy on every scene are not measured at the site. */
export const SITE_SKIP_TILE_CLOUD = 99;

/**
 * The key of the 10 m day whose measurement stands for this day: its own,
 * or the same overpass's for an HLS S30 day; null for other products.
 * @param {object} candidate
 * @returns {string | null}
 */
export function siteKeyOf(candidate) {
  const product = PRODUCTS[candidate?.product];
  if (product?.cog) return candidate.key;
  return product?.sameOverpass
    ? candidateKey(product.sameOverpass, candidate.day)
    : null;
}

/**
 * A day's cloud over the box, measured from its 10 m scenes'
 * classification (`siteCloud`), or null when it has none.
 * @param {object} candidate
 * @returns {number | null}
 */
export function siteCloudPct(candidate) {
  const value = candidate?.siteCloud?.cloudPct;
  return siteKeyOf(candidate) && finite(value) ? value : null;
}

/**
 * Whether a day stays listed under a cloud limit: its cloud over the box
 * when measured, else its cloudiest scene, in the whole percent its card
 * shows, is at or under it. The daily overview
 * has no cloud figure and always stays; an optical day with no figure does
 * not, as it cannot be said to be under.
 * @param {object} candidate
 * @param {number | null} limit Percent, or null for Any.
 * @returns {boolean}
 */
export function withinMaxCloud(candidate, limit) {
  if (limit === null || limit === undefined) return true;
  if (PRODUCTS[candidate?.product]?.overview) return true;
  // A day with no cloud figure (radar, say) is never hidden by it.
  if (!hasCloudFigure(candidate?.product)) return true;
  const here = siteCloudPct(candidate);
  if (here !== null) return Math.round(here) <= limit;
  const max = candidate?.cloud?.max;
  return Number.isFinite(max) && Math.round(max) <= limit;
}

/** A present day with a cloud figure (not the overview) and a scene. */
function isOpticalDay(candidate) {
  const product = PRODUCTS[candidate?.product];
  return Boolean(
    product &&
    !product.overview &&
    product.cloud !== false &&
    candidate.availability !== 'empty' &&
    candidate.granules?.length > 0,
  );
}

/**
 * The day's cloud over the box is at or under `maxCloud` when measured;
 * else every scene has a known cloud figure at or under it.
 */
function isClearSky(candidate, maxCloud) {
  const here = siteCloudPct(candidate);
  if (here !== null) return here <= maxCloud;
  return candidate.granules.every((granule) => {
    const cloud = cloudOf(granule);
    return cloud !== null && cloud <= maxCloud;
  });
}

/**
 * The `clear` tier of `rankLatest`: a present optical day covering the box
 * whose every scene is at or under `maxCloud` percent.
 * @param {object} candidate
 * @param {number} [maxCloud]
 * @returns {boolean}
 */
export function isClearDay(candidate, maxCloud = MAX_CLOUD_FOR_CLEAR) {
  return (
    isOpticalDay(candidate) &&
    candidate.coverage !== 'partial' &&
    isClearSky(candidate, maxCloud)
  );
}

/**
 * The catalog window before the CATALOG_DAYS one, out to LOOKBACK_DAYS, as
 * the `now` and `days` of a search. It ends 1 ms before the first UTC
 * midnight of the CATALOG_DAYS window, so no hour falls between the two.
 * @param {Date} now
 * @returns {{ now: Date, days: number }}
 */
export function lookbackWindow(now) {
  const firstDay = Math.floor(
    (new Date(now).getTime() - (CATALOG_DAYS - 1) * DAY_MS) / DAY_MS,
  );
  return {
    now: new Date(firstDay * DAY_MS - 1),
    days: LOOKBACK_DAYS - CATALOG_DAYS,
  };
}

/**
 * A 10 m day not yet measured at the site. One whose measurement failed
 * (`siteFailed`) is read by its tile figure, as window days are.
 */
const unmeasuredTenMetre = (candidate, siteFailed = () => false) =>
  Boolean(PRODUCTS[candidate?.product]?.cog) &&
  siteCloudPct(candidate) === null &&
  !siteFailed(candidate);

/**
 * The newest `keep` clear optical days of a look-back answer, newest first,
 * each copied with `older: true`. With `siteRequired`, a 10 m day counts
 * only once measured clear at the site, or by its tile figure once its
 * measurement failed (`siteFailed`).
 * @param {object[]} candidates
 * @param {{ maxCloud?: number, keep?: number, siteRequired?: boolean,
 *   siteFailed?: (candidate: object) => boolean }} [options]
 * @returns {object[]}
 */
export function olderClearDays(
  candidates,
  {
    maxCloud = MAX_CLOUD_FOR_CLEAR,
    keep = LOOKBACK_KEEP,
    siteRequired = false,
    siteFailed,
  } = {},
) {
  return mergeCandidates([candidates])
    .filter(
      (candidate) =>
        !(siteRequired && unmeasuredTenMetre(candidate, siteFailed)) &&
        isClearDay(candidate, maxCloud),
    )
    .slice(0, keep)
    .map((candidate) => ({ ...candidate, older: true }));
}

/**
 * The look-back's 10 m days to measure at the site, newest first: those
 * not yet measured whose scenes are under SITE_SKIP_TILE_CLOUD, down to
 * where `keep` days are clear by the rule of olderClearDays with
 * `siteRequired`.
 * @param {object[]} candidates
 * @param {{ maxCloud?: number, keep?: number,
 *   siteFailed?: (candidate: object) => boolean }} [options]
 * @returns {string[]} keys
 */
export function olderDaysToMeasure(
  candidates,
  { maxCloud = MAX_CLOUD_FOR_CLEAR, keep = LOOKBACK_KEEP, siteFailed } = {},
) {
  const keys = [];
  let clear = 0;
  for (const candidate of mergeCandidates([candidates])) {
    if (clear >= keep) break;
    if (!unmeasuredTenMetre(candidate, siteFailed)) {
      if (isClearDay(candidate, maxCloud)) clear += 1;
      continue;
    }
    if (
      isOpticalDay(candidate) &&
      candidate.coverage !== 'partial' &&
      candidate.granules.some((granule) => {
        const cloud = cloudOf(granule);
        return cloud === null || cloud < SITE_SKIP_TILE_CLOUD;
      })
    )
      keys.push(candidate.key);
  }
  return keys;
}

/**
 * Pick the START HERE day. Coverage first: a present optical day (Sentinel-2
 * 10 m or HLS, with S2 first on the same day) that covers the
 * whole box (`full`, or `unknown` without footprints) beats a newer sliver at
 * the box edge, which changes none of the frame when draped. Within a tier
 * the newest day whose granules ALL have known cloud ≤ `maxCloud` wins
 * (`clear`), else the newest (`cloudy`); only slivers left → `partial`; else
 * the newest non-empty daily-mosaic day (`overview`). `certain` is false when the
 * catalog was truncated. Within a tier, 'prefer' selects its newest 10 m
 * day, and 'near' selects that day if it is at most one day older than the
 * tier's newest acquisition. `finer` is true only when that 10 m day
 * replaced a newer coarser one.
 * @param {Array<object>} candidates
 * @param {{ maxCloud?: number, truncated?: boolean, tenMetre?: 'near' | 'prefer' }} [options]
 * @returns {{ candidate: object | null, reason: 'clear' | 'cloudy' | 'partial' | 'overview' | 'latest' | null, certain: boolean, finer?: true }}
 */
export function rankLatest(
  candidates,
  { maxCloud = MAX_CLOUD_FOR_CLEAR, truncated = false, tenMetre = 'near' } = {},
) {
  const sorted = mergeCandidates([candidates]);
  const certain = !truncated;
  const opticalDay = isOpticalDay;
  const coversBox = (c) => c.coverage !== 'partial';
  const clearSky = (c) => isClearSky(c, maxCloud);
  const present = (c) => c.availability !== 'empty';
  const tiers = [
    [(c) => isClearDay(c, maxCloud), 'clear'],
    [(c) => opticalDay(c) && coversBox(c), 'cloudy'],
    [(c) => opticalDay(c) && clearSky(c), 'partial'],
    [opticalDay, 'partial'],
    [(c) => Boolean(PRODUCTS[c.product]?.overview) && present(c), 'overview'],
    // Days without a cloud figure are only ever the latest, never clear.
    [
      (c) => !hasCloudFigure(c.product) && present(c) && c.granules?.length > 0,
      'latest',
    ],
  ];
  for (const [matches, reason] of tiers) {
    const first = sorted.find(matches);
    if (!first) continue;
    const finer =
      PRODUCTS[first.product].resolutionM > 10 &&
      sorted.find(
        (c) =>
          matches(c) &&
          PRODUCTS[c.product].resolutionM <= 10 &&
          (tenMetre === 'prefer' ||
            dayTime(first.day) - dayTime(c.day) <= DAY_MS),
      );
    return finer
      ? { candidate: finer, reason, certain, finer: true }
      : { candidate: first, reason, certain };
  }
  return { candidate: null, reason: null, certain };
}

/** Whole UTC days from `day` to the day of `now`; null when either is invalid. */
export function daysBetween(day, now) {
  const today = utcDay(now);
  if (!today) return null;
  return Math.round(
    (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) /
      DAY_MS,
  );
}

/**
 * One-line UTC readout, e.g.
 * `Sep 18, 2026 17:12Z · 3 days ago · Sentinel-2 via HLS · 30 m · 12% scene cloud`.
 * The page passes its words; this module stays free of i18n because AI tool
 * services import it outside the browser.
 * @param {object} candidate
 * @param {string | number | Date} [now]
 * @param {object} words the page's localized words (display.js READOUT_WORDS)
 * @returns {string}
 */
export function formatCandidateReadout(candidate, now = new Date(), words) {
  const product = PRODUCTS[candidate?.product];
  if (!product || !isValidDay(candidate?.day)) return '';
  let when = words.date(candidate.day);
  if (candidate.timeRange?.start) {
    const start = hhmm(candidate.timeRange.start);
    const end = candidate.timeRange.end ? hhmm(candidate.timeRange.end) : start;
    when +=
      (candidate.granules?.length || 0) > 1 && end !== start
        ? ` ${start}–${end}Z`
        : ` ${start}Z`;
  }
  const parts = [when];
  const delta = daysBetween(candidate.day, now);
  if (delta !== null) parts.push(words.daysAgo(delta));
  parts.push(words.sensor(product.sensor), words.metres(product.resolutionM));
  if (product.overview) parts.push(words.overview());
  // A product without a cloud figure (radar) gets no cloud word.
  if (product.cloud !== false)
    parts.push(
      words.cloud(candidate.cloud, {
        here: siteCloudPct(candidate),
        tile: Boolean(product.cog),
      }),
    );
  return parts.join(' · ');
}

/**
 * GIBS WMTS REST template with `{s}`, `{z}`, `{y}`, `{x}` placeholders (y
 * precedes x in the GIBS path).
 * @param {string} product
 * @param {string} day `YYYY-MM-DD`
 * @param {string} [layer] another GIBS layer of the day
 * @param {number} [level] that layer's grid level, when not the product's
 * @returns {string}
 */
export function gibsTemplate(product, day, layer, level) {
  const spec = PRODUCTS[product];
  if (!spec) throw new TypeError(`Unknown imagery product: ${product}`);
  if (spec.wms)
    // Cesium fills each tile's corners in web mercator metres.
    return wmsGetMap(spec, layer, {
      crs: 'EPSG:3857',
      bbox: '{westProjected},{southProjected},{eastProjected},{northProjected}',
      width: 256,
      height: 256,
      day,
    });
  // A `layer` display recipe draws another GIBS layer at the product's grid.
  return gibsTileTemplate({
    layer: layer || spec.gibsLayer,
    date: day,
    maxLevel: level ?? spec.maxLevel,
    format: spec.format,
    sharded: true,
  });
}

/**
 * A WMS 1.3.0 GetMap address for a day of a WMS product: the bare date, or
 * the product's instant of that day (`wms.time`).
 */
function wmsGetMap(spec, layer, { crs, bbox, width, height, day, format }) {
  const type = format ?? (spec.format === 'jpg' ? 'image/jpeg' : 'image/png');
  const joiner = spec.wms.url.includes('?') ? '&' : '?';
  const time =
    spec.wms.time && /^\d{4}-\d{2}-\d{2}$/.test(day)
      ? `${day}T${spec.wms.time}:00Z`
      : day;
  return (
    `${spec.wms.url}${joiner}SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap` +
    `&LAYERS=${encodeURIComponent(layer || spec.wms.layer)}&STYLES=` +
    `&CRS=${crs}&BBOX=${bbox}&WIDTH=${width}&HEIGHT=${height}` +
    `&FORMAT=${encodeURIComponent(type)}&TRANSPARENT=true&TIME=${time}`
  );
}

/**
 * Worldview Snapshots URL for a thumbnail or export. EPSG:4326 BBOX order is
 * lat,lon: `south,west,north,east`. `layer` asks for another GIBS layer of
 * the day (a `layer` display recipe's), else the product's own.
 * @param {{ product: string, day: string, box: object, width: number, height: number, format?: string, layer?: string }} request
 * @returns {string}
 */
export function wvsSnapshotUrl({
  product,
  day,
  box,
  width,
  height,
  format = 'image/png',
  layer,
}) {
  const spec = PRODUCTS[product];
  const normalized = normalizeBox(box);
  if (!spec) throw new TypeError(`Unknown imagery product: ${product}`);
  if (!normalized) throw new TypeError('A finite box is required');
  // Worldview Snapshots rejects a BBOX whose west is greater than its east
  // (HTTP 200, XML "Invalid value for BBOX"). Callers split or refuse.
  if (normalized.west > normalized.east)
    throw new TypeError('A snapshot cannot cross the dateline');
  const bbox = [
    normalized.south,
    normalized.west,
    normalized.north,
    normalized.east,
  ]
    .map((value) => String(Number(value.toFixed(6))))
    .join(',');
  // WMS 1.3.0 in EPSG:4326 also takes latitude first.
  if (spec.wms)
    return wmsGetMap(spec, layer, {
      crs: 'EPSG:4326',
      bbox,
      width: Math.round(width),
      height: Math.round(height),
      day,
      format,
    });
  return (
    `${WVS_ENDPOINT}?REQUEST=GetSnapshot&LAYERS=${layer || spec.gibsLayer}` +
    `&CRS=EPSG:4326&TIME=${day}&BBOX=${bbox}` +
    `&WIDTH=${Math.round(width)}&HEIGHT=${Math.round(height)}&FORMAT=${format}`
  );
}

/**
 * Thumbnail load order: the focused card (clamped into the visible range),
 * the visible cards outward from it, then `extra` cards beyond each edge.
 * @param {number} focusIndex
 * @param {number} firstVisible
 * @param {number} lastVisible
 * @param {number} total
 * @param {number} [extra]
 * @returns {number[]}
 */
export function thumbnailOrder(
  focusIndex,
  firstVisible,
  lastVisible,
  total,
  extra = 2,
) {
  const count = Math.max(0, Math.trunc(total));
  if (!count) return [];
  const clamp = (value) => Math.max(0, Math.min(count - 1, Math.trunc(value)));
  const first = clamp(Math.min(firstVisible, lastVisible));
  const last = clamp(Math.max(firstVisible, lastVisible));
  const focus = Math.max(first, Math.min(last, clamp(focusIndex)));
  const order = [];
  const push = (index) => {
    if (index >= 0 && index < count && !order.includes(index))
      order.push(index);
  };
  push(focus);
  for (let step = 1; step <= last - first; step += 1) {
    if (focus + step <= last) push(focus + step);
    if (focus - step >= first) push(focus - step);
  }
  for (let step = 1; step <= Math.max(0, Math.trunc(extra)); step += 1) {
    push(last + step);
    push(first - step);
  }
  return order;
}
