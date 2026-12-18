import { archiveSatellite } from '../../data/archiveSatellites.js';
import { finiteOrNull, isoOrNull, ringOf } from './catalog.js';
import { readResponseJsonCapped } from '../../sources/httpBody.js';
import { requestWithDeadline } from '../../sources/requestDeadline.js';
import {
  CATALOG_DAYS,
  groupGranulesByDay,
  ringBounds,
  utcDay,
  PRODUCTS,
  S2_BAND_ASSETS,
  nonCrossingBoxes,
} from './model.js';
import { imageryExtensions } from '../../data/imageryExtensions.js';

const PAGE_SIZE = 100;
// A busy 200 km box lists about 290 Sentinel-2 scenes in 30 days.
const DEFAULT_MAX_ITEMS = 400;
/** Pages read per search at most, so a server that always links a next page ends. */
const MAX_PAGES = 10;

const SEARCH_TIMEOUT_MESSAGE = 'Sentinel-2 search timed out';
const STAC_PAGE_MAX_BYTES = 8 * 1024 * 1024;
const MAX_RINGS = 8;
const MAX_RING_POINTS = 1000;
/** Search-wide footprint budget. Real scenes use tens of vertices each. */
const MAX_SEARCH_POINTS = 100_000;

/** EPSG number from `proj:epsg` or a `proj:code` such as `EPSG:32639`. */
function epsgOf(properties) {
  const direct = finiteOrNull(properties?.['proj:epsg']);
  if (direct !== null) return direct;
  const match = /^EPSG:(\d+)$/.exec(String(properties?.['proj:code'] ?? ''));
  return match ? Number(match[1]) : null;
}

/** Every outer ring of a Polygon or MultiPolygon, as `[lon, lat]` pairs. */
function footprintsOf(geometry) {
  const rings =
    geometry?.type === 'Polygon'
      ? [geometry.coordinates?.[0]]
      : geometry?.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)
        ? geometry.coordinates.map((polygon) => polygon?.[0])
        : [];
  if (
    rings.length > MAX_RINGS ||
    rings.some((r) => r?.length > MAX_RING_POINTS)
  )
    return [];
  return rings
    .filter(Array.isArray)
    .map((r) => ringOf(r.map((p) => (Array.isArray(p) ? p : [null, null]))))
    .filter(
      (r) => r && r.every(([x, y]) => Math.abs(x) <= 180 && Math.abs(y) <= 90),
    );
}

function gridOf(asset) {
  const transform = asset?.['proj:transform'];
  const t = Array.isArray(transform) ? transform.slice(0, 6) : null;
  const shape = asset?.['proj:shape'];
  if (
    !Array.isArray(t) ||
    t.length !== 6 ||
    !t.every(Number.isFinite) ||
    t[0] <= 0 ||
    t[1] !== 0 ||
    t[3] !== 0 ||
    t[4] >= 0 ||
    !Array.isArray(shape) ||
    shape.length !== 2 ||
    !shape.every((n) => Number.isSafeInteger(n) && n > 0)
  )
    return null;
  return { transform: t, shape };
}

/**
 * One STAC item as a granule shaped like an HLS one; null without an id, time, footprint,
 * EPSG code or a usable visual COG.
 * @param {object} item
 * @param {string} product
 * @returns {object | null}
 */
export function parseStacItem(item, product) {
  const properties = item?.properties;
  const timeStart = isoOrNull(properties?.datetime);
  const footprints = footprintsOf(item?.geometry);
  const footprint = footprints[0];
  const visual = item?.assets?.visual;
  const epsg = epsgOf(visual) ?? epsgOf(properties);
  if (
    !timeStart ||
    !footprint ||
    epsg === null ||
    !(
      (typeof item.id === 'string' && item.id.trim()) ||
      Number.isFinite(item.id)
    )
  )
    return null;
  /** The asset's href when it is a plain URL in this item's own folder. */
  const hrefOf = (name) => {
    const href = item.assets?.[name]?.href;
    if (typeof href !== 'string' || !URL.canParse(href)) return null;
    const url = new URL(href);
    return !url.username &&
      !url.password &&
      url.origin === PRODUCTS[product]?.stac?.assetOrigin &&
      url.pathname.split('/').at(-2) === String(item.id)
      ? href
      : null;
  };
  const assets = {};
  for (const name of ['visual', 'thumbnail', 'scl']) {
    const href = hrefOf(name);
    if (href) assets[name] = href;
  }
  if (PRODUCTS[product]?.cog && !assets.visual) return null;
  // Reflectance bands (DN / 10,000) only where Earth Search has removed the
  // offset ESA adds since processing baseline 04.00, and only all three.
  if (properties['earthsearch:boa_offset_applied'] === true) {
    const bands = ['red', 'green', 'blue'].map((name) => [name, hrefOf(name)]);
    if (bands.every(([, href]) => href))
      Object.assign(assets, Object.fromEntries(bands));
    // The other bands a display preset reads (asked for by stacFields).
    for (const name of ['nir', 'nir08', 'swir16', 'swir22']) {
      const href = hrefOf(name);
      if (href) assets[name] = href;
    }
  }
  return {
    id: String(item.id),
    product,
    timeStart,
    timeEnd: timeStart,
    cloud: finiteOrNull(properties['eo:cloud_cover']),
    satellite: archiveSatellite(properties.platform),
    footprint,
    footprints,
    grid: gridOf(visual),
    epsg,
    assets,
  };
}

/**
 * Parsed JSON of one STAC search answer; throws on a failed or bad answer. A
 * plain GET with no headers needs no CORS preflight, which a JSON POST does
 * on every search.
 */
async function getJson(url, { fetchImpl, signal }) {
  const response = await fetchImpl(url, { redirect: 'error', signal });
  if (!response?.ok)
    throw new Error(`STAC search failed (HTTP ${response?.status})`);
  let json;
  try {
    json = await readResponseJsonCapped(response, STAC_PAGE_MAX_BYTES, signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === 'RESPONSE_TOO_LARGE')
      throw new Error('STAC search answer too large');
    throw new Error('STAC search returned unreadable data');
  }
  if (!json || typeof json !== 'object')
    throw new Error('STAC search returned unreadable data');
  return json;
}

/** The search URL: `GET endpoint` with the query and a paging cursor. */
function searchUrl(endpoint, query, cursor = {}) {
  const url = new URL(endpoint);
  for (const [key, value] of Object.entries({ ...query, ...cursor }))
    url.searchParams.set(key, String(value));
  return url.href;
}

/**
 * A product's STAC `fields`: its own include and exclude lists, plus the
 * href of each band a registered `bands` display preset reads for it (taken
 * off the exclude list), so a page carries the extra bands only when an app
 * draws them. Null for a product without a fields list.
 * @param {string} product
 * @returns {{ include: string[], exclude: string[] } | null}
 */
export function stacFields(product) {
  const fields = PRODUCTS[product]?.stac?.fields;
  if (!fields) return null;
  const wanted = new Set(
    imageryExtensions()
      .displays.filter(
        (display) =>
          display.recipe.type === 'bands' && display.products.includes(product),
      )
      .flatMap((display) => display.recipe.bands)
      .filter((name) => Object.hasOwn(S2_BAND_ASSETS, name)),
  );
  const include = [...fields.include];
  for (const name of wanted) {
    const field = `assets.${name}.href`;
    if (!include.includes(field)) include.push(field);
  }
  return {
    include,
    exclude: fields.exclude.filter(
      (field) => !wanted.has(field.replace(/^assets\./, '')),
    ),
  };
}

/**
 * Items of one product over a box and time window from a STAC API, newest
 * first, by `GET /search`. A dateline box is searched as its two halves.
 * A next page is read only from a GET link to the same endpoint, by its
 * `next` or `token` parameter with the query kept. Stops at `maxItems` or
 * after `MAX_PAGES` pages. Results go into `collected` as they arrive, so a
 * caller keeps the days listed before a failure. A cap or unusable next link
 * adds the cut half’s oldest kept day to `collected.cutoffs`.
 * @param {{ product: string, box: object, startIso: string, endIso: string, fetchImpl?: Function, signal?: AbortSignal, maxItems?: number, collected: { granules: object[], cutoffs: string[], open: string | null } }} query
 * @returns {Promise<void>}
 */
export async function searchStac({
  product,
  box,
  startIso,
  endIso,
  fetchImpl = globalThis.fetch,
  signal,
  maxItems = DEFAULT_MAX_ITEMS,
  collected,
}) {
  const spec = PRODUCTS[product]?.stac;
  if (!spec) throw new TypeError(`${product} has no STAC collection`);
  if (typeof fetchImpl !== 'function')
    throw new TypeError('A fetch implementation is required');
  const { granules, cutoffs } = collected;
  let points = 0;
  let spent = false;
  const halves = nonCrossingBoxes(box);
  const endpoint = new URL(spec.endpoint);
  const fields = stacFields(product);
  const itemLimit = Math.ceil(maxItems / halves.length);
  const pageLimit = Math.ceil(MAX_PAGES / halves.length);
  for (const half of halves) {
    let count = 0;
    let received = 0;
    // STAC API GET forms: comma lists, `-` for descending order and for an
    // excluded field.
    const query = {
      collections: spec.collection,
      bbox: [half.west, half.south, half.east, half.north].join(','),
      datetime: `${startIso}/${endIso}`,
      limit: PAGE_SIZE,
      sortby: '-properties.datetime',
      ...(fields && {
        fields: [
          ...fields.include,
          ...fields.exclude.map((field) => '-' + field),
        ].join(','),
      }),
    };
    let url = searchUrl(spec.endpoint, query);
    for (let pageIndex = 0; ; pageIndex++) {
      signal?.throwIfAborted();
      const page = await getJson(url, { fetchImpl, signal });
      signal?.throwIfAborted();
      const features = Array.isArray(page.features) ? page.features : [];
      received += features.length;
      let overflow = false;
      for (const feature of features) {
        let granule;
        try {
          granule = parseStacItem(feature, product);
        } catch {
          continue;
        }
        if (
          !granule ||
          (feature.collection != null && feature.collection !== spec.collection)
        )
          continue;
        const time = Date.parse(granule.timeStart);
        if (time < Date.parse(startIso) || time > Date.parse(endIso)) continue;
        if (
          !granule.footprints.some((ring) => {
            const b = ringBounds(ring);
            return (
              b.west <= half.east &&
              b.east >= half.west &&
              b.south <= half.north &&
              b.north >= half.south
            );
          })
        )
          continue;
        if (count === itemLimit) {
          overflow = true;
          break;
        }
        const size = granule.footprints.reduce((n, ring) => n + ring.length, 0);
        if (spent || points + size > MAX_SEARCH_POINTS) {
          spent = true;
          overflow = true;
          break;
        }
        granules.push(granule);
        points += size;
        count++;
        const day = utcDay(granule.timeStart);
        if (!collected.open || day < collected.open) collected.open = day;
      }
      const next =
        Array.isArray(page.links) && page.links.find((l) => l?.rel === 'next');
      const matched =
        finiteOrNull(page.numberMatched) ?? finiteOrNull(page.context?.matched);
      if (
        !overflow &&
        (!next || !features.length || (matched !== null && received >= matched))
      )
        break;
      let target;
      try {
        target = new URL(next?.href ?? spec.endpoint, spec.endpoint);
      } catch {
        target = null;
      }
      const cursor = Object.fromEntries(
        ['next', 'token']
          .map((key) => [key, target?.searchParams.get(key)])
          .filter(([, value]) => value),
      );
      if (
        overflow ||
        count >= itemLimit ||
        pageIndex + 1 >= pageLimit ||
        (next.method ?? 'GET') !== 'GET' ||
        target?.origin !== endpoint.origin ||
        target.pathname !== endpoint.pathname ||
        !Object.keys(cursor).length
      ) {
        if (spent) cutoffs.push(collected.open ?? utcDay(endIso));
        else if (collected.open) cutoffs.push(collected.open);
        break;
      }
      url = searchUrl(spec.endpoint, query, cursor);
    }
    collected.open = null;
  }
}

/**
 * Sentinel-2 days over the box for the `days` up to `now`, newest first,
 * as { candidates, error, cutoff }. Days on or before a cutoff from a failure,
 * timeout or cap are dropped. With none newer, the newest day is kept.
 * A caller abort rejects the search.
 */
export async function searchS2Days({
  box,
  days = CATALOG_DAYS,
  now = new Date(),
  fetchImpl,
  signal,
  deadlineMs,
  maxItems,
  setTimeoutImpl,
  clearTimeoutImpl,
}) {
  const collected = { granules: [], cutoffs: [], open: null };
  const end = new Date(now);
  const start = new Date(end.getTime() - (days - 1) * 86400000);
  const run = (signal) =>
    searchStac({
      product: 'S2',
      box,
      startIso: utcDay(start) + 'T00:00:00Z',
      endIso: end.toISOString(),
      fetchImpl,
      signal,
      maxItems,
      collected,
    });
  let error = null;
  try {
    if (deadlineMs > 0)
      await requestWithDeadline(run, {
        signal,
        timeoutMs: deadlineMs,
        setTimeoutImpl,
        clearTimeoutImpl,
      });
    else await run(signal);
  } catch (cause) {
    signal?.throwIfAborted();
    // Transport errors are reported verbatim in catalog diagnostics.
    error =
      cause.name === 'TimeoutError'
        ? SEARCH_TIMEOUT_MESSAGE
        : String(cause.message || cause);
    if (collected.open) collected.cutoffs.push(collected.open);
  }
  const cutoff = collected.cutoffs.sort().at(-1);
  const candidates = groupGranulesByDay(collected.granules);
  const complete = cutoff
    ? candidates.filter((c) => c.day > cutoff)
    : candidates;
  return {
    candidates: complete.length ? complete : candidates.slice(0, 1),
    error,
    cutoff: cutoff ?? null,
  };
}
