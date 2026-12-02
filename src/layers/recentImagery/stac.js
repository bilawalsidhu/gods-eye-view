import { PRODUCTS, nonCrossingBoxes } from './model.js';

const PAGE_SIZE = 100;
// A busy 200 km box lists about 290 Sentinel-2 scenes in 30 days.
const DEFAULT_MAX_ITEMS = 400;
/** Pages read per search at most, so a server that always links a next page ends. */
const MAX_PAGES = 10;

const finiteOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

/** EPSG number from `proj:epsg` or a `proj:code` such as `EPSG:32639`. */
function epsgOf(properties) {
  const direct = finiteOrNull(properties?.['proj:epsg']);
  if (direct !== null) return direct;
  const match = /^EPSG:(\d+)$/.exec(String(properties?.['proj:code'] ?? ''));
  return match ? Number(match[1]) : null;
}

/** An outer ring as `[lon, lat]` pairs; null when unusable. */
function ringOf(ring) {
  if (!Array.isArray(ring)) return null;
  const points = ring
    .map((p) => [finiteOrNull(p?.[0]), finiteOrNull(p?.[1])])
    .filter(([lon, lat]) => lon !== null && lat !== null);
  return points.length >= 3 ? points : null;
}

/** Every outer ring of a Polygon or MultiPolygon, as `[lon, lat]` pairs. */
function footprintsOf(geometry) {
  const rings =
    geometry?.type === 'Polygon'
      ? [geometry.coordinates?.[0]]
      : geometry?.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)
        ? geometry.coordinates.map((polygon) => polygon?.[0])
        : [];
  return rings.map(ringOf).filter(Boolean);
}

/**
 * One STAC item as a granule shaped like an HLS one; null when it has no
 * time, footprint or EPSG code.
 * @param {object} item
 * @param {string} product
 * @returns {object | null}
 */
export function parseStacItem(item, product) {
  const properties = item?.properties;
  const time = properties?.datetime;
  const timeStart =
    typeof time === 'string' && Number.isFinite(Date.parse(time)) ? time : null;
  const footprints = footprintsOf(item?.geometry);
  const footprint = footprints[0];
  const epsg = epsgOf(properties);
  if (!timeStart || !footprint || epsg === null || !item?.id) return null;
  const assets = {};
  for (const name of ['visual', 'thumbnail', 'vv', 'vh']) {
    const href = item.assets?.[name]?.href;
    if (typeof href === 'string') assets[name] = href;
  }
  const bbox =
    Array.isArray(item.bbox) && item.bbox.length >= 4
      ? item.bbox.slice(0, 4).map(Number)
      : null;
  return {
    id: String(item.id),
    product,
    timeStart,
    timeEnd: timeStart,
    cloud: finiteOrNull(properties['eo:cloud_cover']),
    footprint,
    footprints,
    bbox,
    epsg,
    assets,
  };
}

/** Parsed JSON of one STAC search answer; throws on a failed or bad answer. */
async function postJson(url, body, { fetchImpl, signal }) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response?.ok)
    throw new Error(`STAC search failed (HTTP ${response?.status})`);
  let json;
  try {
    json = await response.json();
  } catch {
    throw new Error('STAC search returned unreadable data');
  }
  if (!json || typeof json !== 'object')
    throw new Error('STAC search returned unreadable data');
  return json;
}

/**
 * Items of one product over a box and time window from a STAC API, newest
 * first. A dateline box is searched as its two halves. Stops at `maxItems`
 * or after 10 pages.
 * @param {{ product: string, box: object, startIso: string, endIso: string, fetchImpl?: Function, signal?: AbortSignal, maxItems?: number }} query
 * @returns {Promise<{ granules: object[], truncated: boolean }>}
 */
export async function searchStac({
  product,
  box,
  startIso,
  endIso,
  fetchImpl = globalThis.fetch,
  signal,
  maxItems = DEFAULT_MAX_ITEMS,
}) {
  const spec = PRODUCTS[product]?.stac;
  if (!spec) throw new TypeError(`${product} has no STAC collection`);
  if (typeof fetchImpl !== 'function')
    throw new TypeError('A fetch implementation is required');
  const granules = [];
  let truncated = false;
  let pages = 0;
  const halves = nonCrossingBoxes(box);
  for (const [index, half] of halves.entries()) {
    if (pages >= MAX_PAGES) {
      truncated = true;
      break;
    }
    let url = spec.endpoint;
    let body = {
      collections: [spec.collection],
      bbox: [half.west, half.south, half.east, half.north],
      datetime: `${startIso}/${endIso}`,
      limit: PAGE_SIZE,
      sortby: [{ field: 'properties.datetime', direction: 'desc' }],
      ...(spec.fields && { fields: spec.fields }),
    };
    for (;;) {
      signal?.throwIfAborted();
      const page = await postJson(url, body, { fetchImpl, signal });
      pages += 1;
      for (const feature of Array.isArray(page.features) ? page.features : []) {
        const granule = parseStacItem(feature, product);
        if (granule) granules.push(granule);
      }
      const next = (Array.isArray(page.links) ? page.links : []).find(
        (link) => link?.rel === 'next',
      );
      if (!next) break;
      if (granules.length >= maxItems || pages >= MAX_PAGES) {
        truncated = true;
        break;
      }
      url = next.href || spec.endpoint;
      body = next.merge ? { ...body, ...next.body } : (next.body ?? body);
    }
    if (granules.length >= maxItems) {
      truncated ||= granules.length > maxItems || index < halves.length - 1;
      granules.length = maxItems;
      break;
    }
  }
  return { granules, truncated };
}
