

import { createRetryableLoader } from './retryableLoad.js';

const CITY_FILES = [
  { id: 'san-francisco', bbox: [-122.55, 37.70, -122.35, 37.84], loader: () => import('./local_data/neighborhoods/san-francisco.json', { with: { type: 'json' } }) },
];

/**
 * city id → memoized loader. Failures are NOT memoized: a transient
 * chunk-load error used to cache an empty array forever, silently demoting
 * every later neighborhood ask to the slow live-Overpass ladder for the rest
 * of the session, indistinguishably from "not in a covered city".
 * @type {Map<string, () => Promise<Array>>}
 */
const _cityLoaders = new Map();

function normalize(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const NAME_ALIASES = new Map([
  ['financial district', 'financial district south beach'],
  ['downtown', 'financial district south beach'],
]);

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0]; const yi = ring[i][1];
    const xj = ring[j][0]; const yj = ring[j][1];
    const intersect = ((yi > lat) !== (yj > lat))
      && (lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function toPolygons(geom) {
  if (!geom) return [];
  if (geom.type === 'Polygon') return [geom.coordinates];
  if (geom.type === 'MultiPolygon') return geom.coordinates;
  return [];
}

function containingOuterRing(feature, lon, lat) {
  for (const poly of toPolygons(feature.geometry)) {
    const outer = poly[0];
    if (!outer || outer.length < 3) continue;
    if (!pointInRing(lon, lat, outer)) continue;
    let inHole = false;
    for (let h = 1; h < poly.length; h++) {
      if (pointInRing(lon, lat, poly[h])) { inHole = true; break; }
    }
    if (!inHole) return outer;
  }
  return null;
}

function largestOuterRing(geom) {
  let best = null;
  for (const poly of toPolygons(geom)) {
    const outer = poly[0];
    if (outer && (!best || outer.length > best.length)) best = outer;
  }
  return best;
}

function cityLoader(city) {
  let loader = _cityLoaders.get(city.id);
  if (!loader) {
    loader = createRetryableLoader(async () => {

      const mod = await city.loader();
      const fc = mod.default || mod;
      return Array.isArray(fc.features) ? fc.features : [];
    });
    _cityLoaders.set(city.id, loader);
  }
  return loader;
}

async function loadCity(city) {
  try {
    return await cityLoader(city)();
  } catch (error) {

    console.warn(`[neighborhoods] ${city.id} pack unavailable:`, error?.message || error);
    return [];
  }
}

/**
 * Look up a bundled neighborhood polygon for a point + name.
 * @param {number} lat
 * @param {number} lon
 * @param {string} matchName - the geocoder's canonical place name (e.g. "Marina District")
 * @returns {Promise<{ring:[number,number][], name:string}|null>} the outer ring + matched
 *   neighborhood name, or null when the point isn't in a covered city / no match.
 */
export async function lookupNeighborhoodRing(lat, lon, matchName) {
  const city = CITY_FILES.find((c) => lon >= c.bbox[0] && lat >= c.bbox[1] && lon <= c.bbox[2] && lat <= c.bbox[3]);
  if (!city) return null;
  const feats = await loadCity(city);
  if (!feats.length) return null;

  const q = normalize(matchName);
  const aliased = NAME_ALIASES.get(q) || q;
  const qWords = new Set(aliased.split(' ').filter(Boolean));
  if (!qWords.size) return null;

  let best = null;
  for (const f of feats) {
    const fname = normalize(f.properties && f.properties.name);
    if (!fname) continue;
    const fWords = fname.split(' ').filter(Boolean);
    if (!fWords.length || !fWords.every((w) => qWords.has(w))) continue;
    const containRing = containingOuterRing(f, lon, lat);
    const ring = containRing || largestOuterRing(f.geometry);
    if (!ring) continue;
    const cand = { ring, name: f.properties.name, contains: !!containRing, fwordCount: fWords.length };

    if (!best
      || (cand.contains && !best.contains)
      || (cand.contains === best.contains && cand.fwordCount > best.fwordCount)) {
      best = cand;
    }
  }
  return best ? { ring: best.ring, name: best.name } : null;
}
