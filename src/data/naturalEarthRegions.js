/**
 * Natural Earth physical-regions lookup — offline polygons for named natural
 * regions (mountain ranges, deserts, plateaus, peninsulas, islands) and marine
 * areas (seas, gulfs, straits, bays), so voice asks like "outline the Alps"
 * resolve to REAL region geometry instead of failing or matching a tiny meadow.
 *
 * Data: `local_data/natural_earth/{regions,marine}.json` — curated from the
 * Natural Earth 10m physical vectors (public domain; see each file's `meta`
 * header and DATA_SOURCES.md). Curation kept named features only, outer rings
 * only, Douglas-Peucker simplified (~0.01°) with coords rounded to 3 decimals.
 *
 * PURE data module — no Cesium imports, node-testable. The packs are lazy-
 * loaded on first lookup and cached in module scope (bbox/area computed once
 * at load) through `loadBundledJson`, which works in the browser and under
 * node:test. A failed load is retried on the next lookup rather than cached
 * (see `createRetryableLoader`).
 */

import { loadBundledJson } from './bundledJson.js';
import { createRetryableLoader } from './retryableLoad.js';
import { EARTH_RADIUS_KM, greatCircleKm, pointInRing } from '../geoDistance.js';

const toRad = (d) => (d * Math.PI) / 180;

/** Spherical-excess ring area (km²) — same family as turf/geojson-area. */
function ringAreaKm2(ring) {
  const n = ring.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const [lon1, lat1] = ring[i];
    const [lon2, lat2] = ring[(i + 1) % n];
    sum +=
      toRad(lon2 - lon1) * (2 + Math.sin(toRad(lat1)) + Math.sin(toRad(lat2)));
  }
  return Math.abs((sum * EARTH_RADIUS_KM * EARTH_RADIUS_KM) / 2);
}

/**
 * Normalize a query/name for matching: lowercase, strip diacritics and
 * punctuation, collapse whitespace, strip a leading "the ".
 */
export function normalizeName(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

/**
 * Common spoken aliases → the pack's canonical (normalized) names.
 * Keys and values are both in normalizeName() form.
 */
const ALIASES = {
  rockies: 'rocky mountains',
  himalaya: 'himalayas',
  'the himalaya': 'himalayas',
  'alps mountains': 'alps',
  'sahara desert': 'sahara',
  gobi: 'gobi desert',
  kalahari: 'kalahari desert',
  atacama: 'desierto de atacama',
  'atacama desert': 'desierto de atacama',
  'tibetan plateau': 'plateau of tibet',
  'tibet plateau': 'plateau of tibet',
  appalachians: 'appalachian mts',
  'appalachian mountains': 'appalachian mts',
  caucasus: 'caucasus mts',
  'caucasus mountains': 'caucasus mts',
  balkans: 'balkan pen',
  'balkan peninsula': 'balkan pen',
  'andes mountains': 'andes',
  urals: 'ural mountains',
  'pyrenees mountains': 'pyrenees',
  'arabian gulf': 'persian gulf',
  'gulf of arabia': 'persian gulf',
  mediterranean: 'mediterranean sea',
  caribbean: 'caribbean sea',
  baja: 'baja california',
  yucatan: 'pen de yucatan',
  'yucatan peninsula': 'pen de yucatan',
  kamchatka: 'kamchatka peninsula',
  'sierra nevada mountains': 'sierra nevada',
  bosphorus: 'bosporus',
  oresund: 'resund',
};

/**
 * What a strait ask names once the strait word is dropped ("Strait of
 * Bosphorus", "Formosa Strait") → the pack's canonical (normalized) name.
 * Only reached through a strait word, so "Taiwan" alone stays the island.
 */
const STRAIT_NAMES = {
  bosporus: 'bosporus',
  bosphorus: 'bosporus',
  istanbul: 'bosporus',
  dardanelles: 'dardanelles',
  canakkale: 'dardanelles',
  formosa: 'taiwan strait',
  tsushima: 'korea strait',
};

/**
 * The name a strait ask carries without its strait word: "strait of x",
 * "straits of x" and "x strait(s)" → "x". Null when the ask has no strait word.
 * @param {string} norm A normalizeName() form.
 */
export function straitCore(norm) {
  const match = /^straits? of (.+)$/.exec(norm) || /^(.+) straits?$/.exec(norm);
  return match ? match[1] : null;
}

/**
 * Every key a normalized ask may be filed under, most specific first: the ask,
 * its alias, its other strait spellings ("Strait of Taiwan" ↔ "Taiwan
 * Strait"), then the generic suffix rewrites.
 */
function nameKeys(norm) {
  const core = straitCore(norm);
  const keys = [norm, ALIASES[norm]];
  if (core)
    keys.push(
      STRAIT_NAMES[core],
      `strait of ${core}`,
      `straits of ${core}`,
      `${core} strait`,
      `${core} straits`,
    );
  keys.push(...suffixVariants(ALIASES[norm] || norm));
  return [...new Set(keys.filter(Boolean))];
}

/** Generic suffix rewrites tried when there is no exact/alias hit. */
function suffixVariants(norm) {
  const v = [];
  // "x mountains" ↔ "x mts" (pack uses "Mts."; normalization strips the dot)
  if (norm.endsWith(' mountains'))
    v.push(
      norm.replace(/ mountains$/, ' mts'),
      norm.replace(/ mountains$/, ''),
    );
  if (norm.endsWith(' mts'))
    v.push(norm.replace(/ mts$/, ' mountains'), norm.replace(/ mts$/, ''));
  // "x desert" ↔ "x"
  if (norm.endsWith(' desert')) v.push(norm.replace(/ desert$/, ''));
  else v.push(norm + ' desert');
  // "x peninsula" ↔ "x pen" (pack uses "Pen.")
  if (norm.endsWith(' peninsula')) v.push(norm.replace(/ peninsula$/, ' pen'));
  if (norm.endsWith(' pen')) v.push(norm.replace(/ pen$/, ' peninsula'));
  // "x range" → "x"
  if (norm.endsWith(' range')) v.push(norm.replace(/ range$/, ''));
  return v;
}

/** @type {Array|null} flat entry list for listRegions() */
let _entries = null;

const PACKS = {
  regions: {
    url: new URL('./local_data/natural_earth/regions.json', import.meta.url),
  },
  marine: {
    url: new URL('./local_data/natural_earth/marine.json', import.meta.url),
  },
};

/**
 * A water shape narrower than this on average (km) is a sliver Natural Earth
 * left along the line where two seas meet, not the water it is named for:
 * its Strait of Gibraltar is 7 km² beside one shore. The narrowest real
 * strait in the pack, the Bosporus, is 4 km wide.
 */
const MIN_WATER_WIDTH_KM = 1.5;

/** The mean width of a shape (km): its area over half its boundary. */
function meanWidthKm(polygons, areaKm2) {
  let boundaryKm = 0;
  for (const ring of polygons)
    for (let i = 0; i < ring.length; i++) {
      const [lon1, lat1] = ring[i];
      const [lon2, lat2] = ring[(i + 1) % ring.length];
      boundaryKm += greatCircleKm(
        { lat: lat1, lon: lon1 },
        { lat: lat2, lon: lon2 },
      );
    }
  return boundaryKm > 0 ? (2 * areaKm2) / boundaryKm : 0;
}

function buildEntries(pack, kind) {
  const out = [];
  for (const ft of pack.features || []) {
    const polygons = ft.polygons || [];
    if (!polygons.length) continue;
    let areaKm2 = 0;
    let minLon = Infinity,
      minLat = Infinity,
      maxLon = -Infinity,
      maxLat = -Infinity;
    for (const ring of polygons) {
      areaKm2 += ringAreaKm2(ring);
      for (const [lon, lat] of ring) {
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }
    // Never handed out as an area: a count inside it would find nothing.
    if (
      kind === 'marine' &&
      meanWidthKm(polygons, areaKm2) < MIN_WATER_WIDTH_KM
    )
      continue;
    out.push({
      name: ft.name,
      namealt: ft.namealt || null,
      featurecla: ft.featurecla || '',
      kind,
      polygons,
      areaKm2,
      bbox: [minLon, minLat, maxLon, maxLat],
      bboxDiagonalKm: greatCircleKm(
        { lat: minLat, lon: minLon },
        { lat: maxLat, lon: maxLon },
      ),
    });
  }
  return out;
}

/**
 * Load + index both packs, once. A failure is NOT memoized: callers
 * `.catch(() => null)` and would otherwise report a broken pack to the user
 * as "no such region" for the rest of the session.
 */
const loadIndex = createRetryableLoader(async () => {
  const [regions, marine] = await Promise.all([
    loadBundledJson(PACKS.regions.url),
    loadBundledJson(PACKS.marine.url),
  ]);
  _entries = [
    ...buildEntries(regions, 'natural'),
    ...buildEntries(marine, 'marine'),
  ];
  const index = new Map();
  for (const entry of _entries) {
    for (const key of new Set([
      normalizeName(entry.name),
      normalizeName(entry.namealt),
    ])) {
      if (!key) continue;
      const list = index.get(key);
      if (list) list.push(entry);
      else index.set(key, [entry]);
    }
  }
  // duplicate names exist in Natural Earth (e.g. two "Cordillera Oriental",
  // a sliver + real "Canadian Shield") — prefer the largest-area match
  for (const list of index.values()) list.sort((a, b) => b.areaKm2 - a.areaKm2);
  return index;
});

/** Same-name parts this close are one feature split by the pack. */
const SAME_PLACE_GAP_KM = 100;

/** Gap between two bboxes in km, measured the short way across 180°. */
function bboxGapKm(a, b) {
  const midLat = (a[1] + a[3] + b[1] + b[3]) / 4;
  const kmPerLon = 111.32 * Math.cos((midLat * Math.PI) / 180);
  let dLon = Infinity;
  for (const shift of [-360, 0, 360]) {
    dLon = Math.min(
      dLon,
      Math.max(0, Math.max(a[0], b[0] + shift) - Math.min(a[2], b[2] + shift)),
    );
  }
  const dLat = Math.max(0, Math.max(a[1], b[1]) - Math.min(a[3], b[3]));
  return Math.hypot(dLon * kmPerLon, dLat * 111.32);
}

/**
 * Distinct places among same-name entries: parts that touch or nearly touch
 * (the Great Rift Valley's two halves, the Lau Group across 180°) merge into
 * one place with every part; distant namesakes (Flores in the Azores and in
 * Indonesia) stay separate. Largest place first.
 */
function groupPlaces(list) {
  const groups = [];
  for (const entry of list) {
    const near = groups.filter((group) =>
      group.some(
        (other) => bboxGapKm(other.bbox, entry.bbox) <= SAME_PLACE_GAP_KM,
      ),
    );
    const merged = [entry, ...near.flat()];
    for (const group of near) groups.splice(groups.indexOf(group), 1);
    groups.push(merged);
  }
  return groups
    .map((group) => {
      const largest = group.reduce((a, b) => (b.areaKm2 > a.areaKm2 ? b : a));
      const [w, s, e, n] = largest.bbox;
      return {
        name: largest.name,
        featurecla: largest.featurecla,
        polygons: group.flatMap((entry) => entry.polygons),
        areaKm2: group.reduce((sum, entry) => sum + entry.areaKm2, 0),
        center: { lat: (s + n) / 2, lon: (w + e) / 2 },
      };
    })
    .sort((a, b) => b.areaKm2 - a.areaKm2);
}

function toResult(entry, candidates = 1, list = [entry]) {
  return {
    name: entry.name,
    featurecla: entry.featurecla,
    kind: entry.kind,
    polygons: entry.polygons,
    bboxDiagonalKm: entry.bboxDiagonalKm,
    areaKm2: entry.areaKm2,
    candidates,
    places: groupPlaces(list),
  };
}

/**
 * Look up a named natural/marine region.
 * Case-insensitive; strips "the"; resolves common aliases ("Rockies" →
 * "Rocky Mountains", "Sahara Desert" → "Sahara") and generic suffix variants
 * ("X Mountains" ↔ "X Mts.", "X Peninsula" ↔ "X Pen.").
 *
 * @param {string} query e.g. "the Alps", "Rockies", "Gulf of Mexico"
 * @returns {Promise<{name:string, featurecla:string, kind:'natural'|'marine',
 *   polygons:Array<Array<[number,number]>>, bboxDiagonalKm:number,
 *   areaKm2:number, candidates:number, places:Array<{name:string,
 *   featurecla:string, polygons:Array, areaKm2:number,
 *   center:{lat:number, lon:number}}>}|null>} largest-area match plus the
 *   number of same-name entries, or null when nothing matches. `places`
 *   groups those entries into distinct places, each with all its parts.
 *   Uniqueness in this pack alone does not establish the user's intended place.
 */
export async function findNaturalRegion(query) {
  const norm = normalizeName(query);
  if (!norm) return null;
  const index = await loadIndex();
  for (const key of nameKeys(norm)) {
    const list = index.get(key);
    if (list && list.length) return toResult(list[0], list.length, list);
  }
  return null;
}

/**
 * Diagnostics: every region in the pack (no geometry).
 * @returns {Promise<Array<{name:string, featurecla:string, kind:string, areaKm2:number, bboxDiagonalKm:number}>>}
 */
export async function listRegions() {
  await loadIndex();
  return _entries.map((e) => ({
    name: e.name,
    featurecla: e.featurecla,
    kind: e.kind,
    areaKm2: e.areaKm2,
    bboxDiagonalKm: e.bboxDiagonalKm,
  }));
}

/**
 * Resolve a natural-region OUTLINE ring for the annotation resolver's first
 * rung. Stricter than `findNaturalRegion`: walks ALL entries sharing the
 * matched name (duplicate names included), trying exact names, aliases and
 * broader suffix variants in that order. Returns a ring only when exactly one
 * entry under the matched name CONTAINS the anchor. Containment is the
 * disambiguator and the
 * wrong-place guard: when no ring contains the anchor this returns null and
 * the resolver's normal ladder continues unchanged.
 *
 * @param {string} query   The user's place ask (aliases/articles handled).
 * @param {number} lat     Geocoded anchor latitude.
 * @param {number} lon     Geocoded anchor longitude.
 * @returns {Promise<{name:string, kind:'natural'|'marine', featurecla:string,
 *   ring:Array<[number,number]>, areaKm2:number}|null>}
 */
export async function lookupNaturalRegionOutline(query, lat, lon) {
  const norm = normalizeName(query);
  if (!norm || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const index = await loadIndex();
  for (const key of nameKeys(norm)) {
    const containing = [];
    for (const entry of index.get(key) || []) {
      const ring = entry.polygons.find((candidate) =>
        pointInRing(candidate, lat, lon),
      );
      if (ring) containing.push({ entry, ring });
    }
    // Specific names win over aliases and broader rewrites. Ambiguity belongs
    // to this name, not the union of every lower-priority candidate name.
    if (containing.length > 1) return null;
    if (containing.length === 0) continue;
    const [{ entry, ring }] = containing;
    return {
      name: entry.name,
      kind: entry.kind,
      featurecla: entry.featurecla,
      ring,
      areaKm2: entry.areaKm2,
    };
  }
  return null;
}

/** Resolve the smallest containing bundled physical region without a network geocoder. */
export async function naturalRegionAtPoint(latitude, longitude) {
  if (
    ![latitude, longitude].every(Number.isFinite) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  )
    return null;
  await loadIndex();
  let best = null;
  for (const entry of _entries) {
    const [west, south, east, north] = entry.bbox;
    if (
      longitude < west ||
      longitude > east ||
      latitude < south ||
      latitude > north
    )
      continue;
    if (best && entry.areaKm2 >= best.areaKm2) continue;
    if (entry.polygons.some((ring) => pointInRing(ring, latitude, longitude)))
      best = entry;
  }
  return best
    ? {
        label: best.name,
        locality: null,
        region: best.name,
        country: null,
        countryCode: null,
        source: 'Natural Earth',
        kind: best.kind,
      }
    : null;
}
