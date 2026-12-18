import * as Cesium from 'cesium';
import { lookupNeighborhoodRing } from '../data/neighborhoodPolygons.js';
import { lookupNaturalRegionOutline, findNaturalRegion } from '../data/naturalEarthRegions.js';
import { registerDynamicCredit, NATURAL_EARTH_CREDIT } from '../data/dataCredits.js';
import { isPickedWorldPosition } from '../data/scenePick.js';

const geocodeCache = new Map();
const footprintCache = new Map();
const monumentCache = new Map();
const enclosingAreaCache = new Map();

const NEG_CACHE_TTL_MS = 60_000;

function cacheRead(cache, key) {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.value !== null) return entry.value;
  if (Date.now() - entry.at <= NEG_CACHE_TTL_MS) return null;
  cache.delete(key);
  return undefined;
}

function cacheWrite(cache, key, value) {
  cache.set(key, { value, at: Date.now() });
}

function negCache(cache, key, signal, definitive = true) {
  if (signal?.aborted) return;
  if (!definitive) return;
  cacheWrite(cache, key, null);
}

function linkAbort(controller, externalSignal) {
  if (!externalSignal) return () => {};
  if (externalSignal.aborted) { controller.abort(); return () => {}; }
  const onAbort = () => controller.abort();
  externalSignal.addEventListener('abort', onAbort, { once: true });
  return () => externalSignal.removeEventListener('abort', onAbort);
}

/**
 * Resolve a single annotation target to a normalized world anchor.
 *
 * @param {object} opts
 * @param {Cesium.Viewer} opts.viewer
 * @param {string} [opts.target]      Place name to geocode.
 * @param {number} [opts.latitude]    Explicit latitude (wins over target).
 * @param {number} [opts.longitude]   Explicit longitude.
 * @param {boolean} [opts.footprint]  Try to trace the real OSM outline ring.
 * @param {string} [opts.entityKind]  Voice model's entity FACT ('building'|'compound'|
 *                                    'district'|'street'|'point_feature') — refines scope
 *                                    routing and the point-first contract; never a style choice.
 * @param {boolean} [opts.deferFootprint]  Progressive mode: return the anchor immediately
 *                                    (ring:null) plus a `resolveOutline()` continuation the
 *                                    caller runs AFTER drawing, upgrading the mark in place.
 * @returns {Promise<null | {
 *   lon: number, lat: number, height: number,
 *   ring: Array<[number, number]> | null,
 *   label: string | null, source: string,
 *   viewport: object | null,
 *   resolveOutline?: () => Promise<undefined | null | { rateLimited: true, retryAfterMs: number | null }
 *     | { ring, footprintKind, buildingHeight, synthesized, lat, lon, height }>,
 * }>}
 */
export async function resolveAnnotationTarget({
  viewer, target, latitude, longitude, footprint = false, intent = 'the_thing',
  entityKind = null, labelHint = null, deferFootprint = false, screenX, screenY, signal,
}) {
  let lon = Number(longitude);
  let lat = Number(latitude);
  let label = null;
  let source = 'coordinate';
  let geocodeTypes = [];
  let geocodePrimary = null;

  let placeViewport = null;

  let placesPrimary = null;
  let placeTypes = [];

  const trace = { query: String(target || '').trim(), places: 'skipped', geocode: 'none', osmSnap: 'skipped' };

  const bypassNearViewGuards = Boolean(adminScopeFromAsk(target, entityKind));

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    const query = String(target || '').trim();
    if (query) {
      const center = pickWorldFromScreen(viewer, 0.5, 0.5) || viewportProximity(viewer);

      if (center && (isMonumentLikeQuery(query) || isGroundsLikeQuery(query) || entityKind === 'point_feature')) {
        const placeHit = await placesTextSearch(query, center.lat, center.lon, 6000, signal);
        if (placeHit) {
          trace.places = `${placeHit.lat.toFixed(5)},${placeHit.lon.toFixed(5)}`;
          if (placeHit.distanceM <= PLACES_MAX_DISTANCE_M) {
            lat = placeHit.lat;
            lon = placeHit.lon;
            label = placeHit.label;
            placeViewport = placeHit.viewport || null;
            placesPrimary = placeHit.label;
            placeTypes = placeHit.types || [];
            source = 'places';
          }
        } else {
          trace.places = 'miss';
        }
      }
      if (source !== 'places') {
        const geocoded = await geocodePlace(query, viewportBias(viewer), signal);
        if (geocoded) {
          lat = geocoded.lat;
          lon = geocoded.lon;
          label = geocoded.label;
          geocodeTypes = geocoded.types || [];
          geocodePrimary = geocoded.primaryName || null;
          placeViewport = geocoded.viewport || null;
          source = 'geocode';
          trace.geocode = `${geocoded.lat.toFixed(5)},${geocoded.lon.toFixed(5)}`;
        }

        if (center && trace.places === 'skipped' && !bypassNearViewGuards) {
          let geocodeFar = source !== 'geocode';
          if (source === 'geocode' && approximateDistanceM(center.lat, center.lon, lat, lon) / 1000 > MIN_DRIFT_FLOOR_KM) {
            geocodeFar = true;
          }
          if (geocodeFar) {
            const placeHit = await placesTextSearch(query, center.lat, center.lon, 6000, signal);
            if (placeHit && placeHit.distanceM <= PLACES_MAX_DISTANCE_M) {
              lat = placeHit.lat;
              lon = placeHit.lon;
              label = placeHit.label;
              placeViewport = placeHit.viewport || null;
              placesPrimary = placeHit.label;
              placeTypes = placeHit.types || [];
              geocodeTypes = [];
              geocodePrimary = null;
              source = 'places';
              trace.places = `${placeHit.lat.toFixed(5)},${placeHit.lon.toFixed(5)} (recovery)`;
            } else {
              trace.places = placeHit ? 'far-ignored' : 'miss';
            }
          }
        }
      }
    }
  }

  if ((!Number.isFinite(lat) || !Number.isFinite(lon))
      && Number.isFinite(Number(screenX)) && Number.isFinite(Number(screenY))) {
    const picked = pickWorldFromScreen(viewer, Number(screenX), Number(screenY));
    if (picked) {
      lat = picked.lat;
      lon = picked.lon;
      source = 'pixel';
    }
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  if (source === 'geocode' && (isMonumentLikeQuery(target) || entityKind === 'point_feature')) {
    const center = pickWorldFromScreen(viewer, 0.5, 0.5) || viewportProximity(viewer);
    if (center) {
      const mon = await fetchLocalMonument(center.lat, center.lon, target, signal);
      if (mon) {
        lat = mon.lat;
        lon = mon.lon;
        label = label || mon.label;
        source = 'osm-local';
        trace.osmSnap = 'hit';
      } else {
        trace.osmSnap = 'miss';
      }
    }
  }

  const fromGeocode = source === 'geocode';

  const vpGate = viewportProximity(viewer);
  const gateDrift = (gLat, gLon) => {
    if (!vpGate) return null;
    const driftKm = approximateDistanceM(vpGate.lat, vpGate.lon, gLat, gLon) / 1000;
    const limitKm = Math.max(VIEWPORT_DRIFT_FACTOR * vpGate.radiusKm, MIN_DRIFT_FLOOR_KM);
    return driftKm > limitKm ? { driftKm, limitKm } : null;
  };
  if (fromGeocode && !bypassNearViewGuards) {
    const drift = gateDrift(lat, lon);
    if (drift) {
      if (trace.query) {
        console.log(
          `[Resolver] "${trace.query}": places=${trace.places} geocode=${trace.geocode} `
          + `osmSnap=${trace.osmSnap} → FINAL source=rejected (proximity gate, ${drift.driftKm.toFixed(0)}km > ${drift.limitKm.toFixed(0)}km)`,
        );
      }
      return null;
    }
  }

  const usablePrimary = geocodePrimary && /[a-z]/i.test(geocodePrimary) ? geocodePrimary : null;
  const usablePlaces = placesPrimary && /[a-z]/i.test(placesPrimary) ? placesPrimary : null;
  const matchName = usablePrimary || usablePlaces || String(target || '').trim();

  const baseScope = refineScope(scopeFromTypes(geocodeTypes), entityKind);

  const pointLike = isPointLikeTarget(target, entityKind, placeTypes, labelHint);

  const groundsLike = isGroundsLikeAsk(target, labelHint, entityKind);

  const resolveOutline = async () => {
    let scope = baseScope;
    const isAdmin = scope === 'country' || scope === 'state' || scope === 'county' || scope === 'city';
    const around = intent === 'around_the_thing';

    if (!isAdmin && scope !== 'street' && !around) {
      const ne = await lookupNaturalRegionOutline(target, lat, lon).catch(() => null);
      if (ne) {
        registerDynamicCredit(viewer, NATURAL_EARTH_CREDIT);
        const neCentroid = ringCentroid(ne.ring);
        return {
          ring: ne.ring,
          footprintKind: 'area',
          buildingHeight: null,
          synthesized: false,
          naturalRegion: ne.name,
          lat: neCentroid?.lat ?? lat,
          lon: neCentroid?.lon ?? lon,
          height: sampleGroundHeight(viewer, neCentroid?.lon ?? lon, neCentroid?.lat ?? lat),
        };
      }
    }
    let fp = null;
    if (around && !groundsLike && !isAdmin && scope !== 'street' && scope !== 'neighborhood') {

      fp = synthesizeBufferedArea(lat, lon, AROUND_LANDMARK_RADIUS_M);
    } else if (isAdmin) {

      fp = await fetchAdminArea(lat, lon, matchName, scope, signal);
    } else if (scope === 'neighborhood') {

      const ext = await lookupNeighborhoodRing(lat, lon, matchName);
      if (ext) fp = { ring: ext.ring, kind: 'area', heightM: null };

      if (!fp) {
        let adminFp = await fetchAdminArea(lat, lon, matchName, scope, signal);

        if (adminFp && exceedsScopeArea(adminFp, scope)) adminFp = null;
        if (adminFp) {
          fp = adminFp;
        } else if (adminFp === null) {

          const footFp = await fetchFootprint(lat, lon, matchName, scope, signal, 'strict');
          if (footFp) {
            fp = footFp;
          } else if (footFp === null) {

            const looseFp = await fetchFootprint(lat, lon, matchName, scope, signal, 'loose');
            if (looseFp && looseFp.kind !== 'building') fp = looseFp;
            else if (looseFp === null) fp = synthesizeBufferedArea(lat, lon, NEIGHBORHOOD_RADIUS_M);
            else if (looseFp === undefined) fp = undefined;

          } else {
            fp = undefined;
          }
        } else {

          fp = undefined;
        }
      }
    } else if (scope === 'street') {

      fp = await fetchStreet(lat, lon, matchName, signal);
    } else {

      fp = await fetchFootprint(lat, lon, matchName, scope, signal, pointLike ? 'point' : 'loose');

      if (groundsLike && (fp === null || fp?.kind === 'building')) {
        const area = await fetchEnclosingArea(lat, lon, signal, matchName);
        if (area) {
          fp = area;

          scope = 'compound';
        } else if (area === null) {

          fp = synthesizeBufferedArea(lat, lon, groundsRadiusFromViewport(placeViewport));
        } else if (fp?.kind === 'building') {

          fp = undefined;
        }
      }
    }

    if (fp && !fp.synthesized && Array.isArray(fp.ring) && fp.ring.length >= 3 && exceedsScopeArea(fp, scope)) {
      fp = null;
    }
    if (isRateLimitedOutcome(fp)) return fp;
    if (fp === undefined) return undefined;
    if (!fp || !Array.isArray(fp.ring) || fp.ring.length < 3) return null;
    const centroid = ringCentroid(fp.ring);
    if (!centroid) return null;

    if (fromGeocode && !bypassNearViewGuards && gateDrift(centroid.lat, centroid.lon)) return null;
    return {
      ring: fp.ring,
      footprintKind: fp.kind,
      buildingHeight: fp.heightM,
      synthesized: Boolean(fp.synthesized),
      lat: centroid.lat,
      lon: centroid.lon,
      height: sampleGroundHeight(viewer, centroid.lon, centroid.lat),
    };
  };

  let ring = null;
  let footprintKind = null;
  let buildingHeight = null;
  let synthesized = false;
  if (footprint && !deferFootprint) {
    const fp = await resolveOutline();
    if (fp && !isRateLimitedOutcome(fp)) {
      ring = fp.ring;
      footprintKind = fp.footprintKind;
      buildingHeight = fp.buildingHeight;
      synthesized = fp.synthesized;

      lat = fp.lat;
      lon = fp.lon;
      source = 'footprint';
    }
  }

  const height = sampleGroundHeight(viewer, lon, lat);

  if (trace.query) {
    console.log(
      `[Resolver] "${trace.query}": places=${trace.places} geocode=${trace.geocode} `
      + `osmSnap=${trace.osmSnap} → FINAL source=${source} ${lat.toFixed(5)},${lon.toFixed(5)}`
      + (footprint && deferFootprint ? ' (outline pending)' : ''),
    );
  }
  return {
    lon,
    lat,
    height,
    ring,
    footprintKind,
    buildingHeight,
    label,
    source,
    synthesized,
    viewport: placeViewport,
    ...(footprint && deferFootprint ? { resolveOutline } : {}),
  };
}

const SCOPE_AREA_CAP_M2 = {
  building: 0.6e6,
  compound: 60e6,
  neighborhood: 80e6,
  city: 9e9,
  county: 1.2e11,
};

const VIEWPORT_DRIFT_FACTOR = 8;
const MIN_DRIFT_FLOOR_KM = 50;

const PLACES_MAX_DISTANCE_M = 8000;

const NEIGHBORHOOD_RADIUS_M = 750;
const AROUND_LANDMARK_RADIUS_M = 400;
const GROUNDS_RADIUS_M = 300;
const GROUNDS_RADIUS_MIN_M = 150;
const GROUNDS_RADIUS_MAX_M = 1200;

/**
 * Synthesize an approximate circular AREA by buffering a label point. Returns a ring
 * marked `synthesized:true` so the renderers draw it "approximate" (dashed/feathered),
 * never as an authoritative boundary (research §8.6 invariant 3). Pure local math — no
 * Overpass call — so it always succeeds and adds no proxy/rate-limit cost.
 * @param {number} lat
 * @param {number} lon
 * @param {number} radiusM
 * @returns {{ring:[number,number][], kind:'area', heightM:null, synthesized:true}}
 */
function synthesizeBufferedArea(lat, lon, radiusM) {
  const mPerDegLat = 111320;
  const mPerDegLon = mPerDegLat * Math.cos((lat * Math.PI) / 180);
  const ring = [];
  const N = 44;
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    ring.push([
      lon + (Math.cos(a) * radiusM) / mPerDegLon,
      lat + (Math.sin(a) * radiusM) / mPerDegLat,
    ]);
  }
  return { ring, kind: 'area', heightM: null, synthesized: true };
}

/**
 * Radius (m) for a synthesized grounds disc, sized to the place's Google Places
 * `viewport` (a lat/lng box) when one is available: half its diagonal, clamped to
 * a sane band. Google never returns a polygon, but the viewport frames the real
 * feature, so this is far better than a blind constant. Falls back to
 * GROUNDS_RADIUS_M when there is no viewport.
 * @param {{low:{latitude:number,longitude:number},high:{latitude:number,longitude:number}}|null} viewport
 */
function groundsRadiusFromViewport(viewport) {
  const lo = viewport?.low;
  const hi = viewport?.high;
  if (!lo || !hi
    || ![lo.latitude, lo.longitude, hi.latitude, hi.longitude].every(Number.isFinite)) {
    return GROUNDS_RADIUS_M;
  }
  const diagM = approximateDistanceM(lo.latitude, lo.longitude, hi.latitude, hi.longitude);
  const r = diagM / 2;
  if (!Number.isFinite(r) || r <= 0) return GROUNDS_RADIUS_M;
  return Math.max(GROUNDS_RADIUS_MIN_M, Math.min(GROUNDS_RADIUS_MAX_M, r));
}

function exceedsScopeArea(fp, scope) {
  const cap = SCOPE_AREA_CAP_M2[scope];
  if (!cap) return false;
  return ringAreaM2(fp.ring) > cap;
}

function ringAreaM2(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return 0;
  const mLat = 111_320;
  const mLon = mLat * Math.cos(Cesium.Math.toRadians(ring[0][1]));
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0] * mLon;
    const yi = ring[i][1] * mLat;
    const xj = ring[j][0] * mLon;
    const yj = ring[j][1] * mLat;
    area += xj * yi - xi * yj;
  }
  return Math.abs(area) / 2;
}

async function geocodePlace(query, biasRect, signal) {
  const apiKey = window.__GOOGLE_MAPS_API_KEY__ || import.meta.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) return null;

  const cacheKey = `${query.toLowerCase()}|${biasRect || ''}`;
  const cached = cacheRead(geocodeCache, cacheKey);
  if (cached !== undefined) return cached;

  let url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&key=${apiKey}`;
  if (biasRect) url += `&bounds=${biasRect}`;

  try {
    const response = await fetch(url, { signal });
    const data = await response.json();
    if (data.status !== 'OK' || !data.results?.length) {

      negCache(geocodeCache, cacheKey, signal, data?.status === 'ZERO_RESULTS');
      return null;
    }
    const result = data.results[0];
    const place = {
      lat: result.geometry.location.lat,
      lon: result.geometry.location.lng,
      label: shortLabel(result.formatted_address),

      primaryName: extractPrimaryName(result),
      types: result.types || [],

      viewport: normalizeGeocodeViewport(result.geometry?.bounds || result.geometry?.viewport),
    };
    cacheWrite(geocodeCache, cacheKey, place);
    return place;
  } catch {
    negCache(geocodeCache, cacheKey, signal, false);
    return null;
  }
}

function normalizeGeocodeViewport(vp) {
  const sw = vp?.southwest;
  const ne = vp?.northeast;
  if (![sw?.lat, sw?.lng, ne?.lat, ne?.lng].every(Number.isFinite)) return null;
  return {
    low: { latitude: sw.lat, longitude: sw.lng },
    high: { latitude: ne.lat, longitude: ne.lng },
  };
}

const placesCache = new Map();

/**
 * View-biased Google Places TEXT SEARCH for a named landmark/POI. Geocoding
 * scatters obscure monument/POI names across the city; a Text Search biased to
 * the view centre lands on the ACTUAL feature near what the user is looking at.
 * Goes through the `/api/google/text-search` proxy (key stays server-side) and
 * returns the closest result, or null on no-match / transient failure. The
 * `viewport` (a lat/lng bounding box framing the place, or null) is carried
 * through so the resolver can SIZE a fallback grounds disc to the real feature.
 * @returns {Promise<null | { lat:number, lon:number, label:string|null, distanceM:number,
 *   viewport:{low:{latitude:number,longitude:number},high:{latitude:number,longitude:number}}|null }>}
 */
async function placesTextSearch(query, centerLat, centerLon, radiusM, signal) {
  const q = String(query || '').trim();
  if (!q || !Number.isFinite(centerLat) || !Number.isFinite(centerLon)) return null;

  const cacheKey = `${q.toLowerCase()}|${centerLat.toFixed(3)},${centerLon.toFixed(3)}|${radiusM}`;
  const cached = cacheRead(placesCache, cacheKey);
  if (cached !== undefined) return cached;

  const params = new URLSearchParams({
    q,
    lat: String(centerLat),
    lon: String(centerLon),
    radiusM: String(radiusM),
  });
  try {
    const response = await fetch(`/api/google/text-search?${params}`, { signal });
    if (!response.ok) { negCache(placesCache, cacheKey, signal, false); return null; }
    const data = await response.json();
    const hit = Array.isArray(data?.places)
      ? data.places.find((p) => Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude))
      : null;
    if (!hit) { negCache(placesCache, cacheKey, signal, true); return null; }
    const place = {
      lat: hit.latitude,
      lon: hit.longitude,
      label: hit.name || null,
      distanceM: approximateDistanceM(centerLat, centerLon, hit.latitude, hit.longitude),
      viewport: hit.viewport || null,

      id: hit.id || null,
      primaryType: hit.primaryType || null,
      types: Array.isArray(hit.types) ? hit.types : [],
    };
    cacheWrite(placesCache, cacheKey, place);
    return place;
  } catch {
    negCache(placesCache, cacheKey, signal, false);
    return null;
  }
}

function extractPrimaryName(result) {
  const resultTypes = new Set((result.types || []).map((t) => String(t).toLowerCase()));
  const comps = Array.isArray(result.address_components) ? result.address_components : [];
  for (const c of comps) {
    const ct = (c.types || []).map((t) => String(t).toLowerCase());
    if (ct.some((t) => t !== 'political' && resultTypes.has(t))) return c.long_name;
  }
  if (comps[0]?.long_name) return comps[0].long_name;
  return String(result.formatted_address || '').split(',')[0].trim() || null;
}

function scopeFromTypes(types) {
  const t = new Set((types || []).map((s) => String(s).toLowerCase()));
  if (t.has('country')) return 'country';
  if (t.has('administrative_area_level_1')) return 'state';
  if (t.has('administrative_area_level_2') || t.has('administrative_area_level_3')) return 'county';
  if (t.has('locality') || t.has('postal_town')) return 'city';
  if (t.has('sublocality') || t.has('sublocality_level_1') || t.has('neighborhood')) return 'neighborhood';
  if (t.has('route') || t.has('intersection')) return 'street';
  if (t.has('premise') || t.has('subpremise') || t.has('street_address')) return 'building';
  if (t.has('shopping_mall') || t.has('university') || t.has('hospital') || t.has('airport')
      || t.has('park') || t.has('stadium') || t.has('amusement_park') || t.has('campus')
      || t.has('zoo') || t.has('cemetery') || t.has('tourist_attraction')) return 'compound';

  if (t.has('natural_feature')) return 'compound';
  return 'auto';
}

function adminScopeFromAsk(target, entityKind) {
  if (typeof entityKind === 'string' && entityKind.trim()) {
    const kind = entityKind.trim().toLowerCase();
    return kind === 'country' || kind === 'state' || kind === 'county' ? kind : null;
  }

  const ask = String(target || '').trim().toLowerCase();
  if (/\b(?:country|nation)\s+of\s+\S/.test(ask)) return 'country';
  if (/^(?:the\s+)?state\s+of\s+\S/.test(ask)) return 'state';
  if (/\bcounty\s+of\s+\S/.test(ask) || /\bcounty$/.test(ask)) return 'county';
  return null;
}

export function refineScope(scope, entityKind) {
  if (scope !== 'auto') return scope;
  if (entityKind === 'building') return 'building';
  if (entityKind === 'compound') return 'compound';
  if (entityKind === 'district') return 'neighborhood';
  if (entityKind === 'street') return 'street';
  return scope;
}

function overpassHasError(data) {
  const remark = String(data?.remark || '').toLowerCase();
  return remark.includes('runtime error') || remark.includes('timed out') || remark.includes('out of memory');
}

export function isRateLimitedOutcome(value) {
  return value?.rateLimited === true;
}

function parseRetryAfterMs(value) {
  if (value == null || String(value).trim() === '') return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const at = Date.parse(String(value));
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

async function overpassJson(query, timeoutMs = 14000, signal) {
  const controller = new AbortController();
  const detach = linkAbort(controller, signal);
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch('/api/overpass', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });
    const retryAfter = res.headers?.get?.('Retry-After');
    if (res.status === 429 || (res.status === 503 && retryAfter != null)) {
      return { rateLimited: true, retryAfterMs: parseRetryAfterMs(retryAfter) };
    }
    if (!res.ok) return null;
    const data = await res.json();
    if (overpassHasError(data)) return null;
    return Array.isArray(data?.elements) ? data.elements : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    detach();
  }
}

async function fetchAdminArea(lat, lon, query, scope, signal) {

  const cacheKey = `admin|${scope}|${lat.toFixed(4)},${lon.toFixed(4)}|${query.toLowerCase()}`;
  const cachedFp = cacheRead(footprintCache, cacheKey);
  if (cachedFp !== undefined) return cachedFp;

  const candidates = await overpassJson(
    `[out:json][timeout:25];is_in(${lat},${lon})->.a;area.a["boundary"="administrative"]["admin_level"];out tags;`,
    14000,
    signal,
  );
  if (isRateLimitedOutcome(candidates)) return candidates;
  if (!candidates) return undefined;

  const queryWords = normalizedWords(query);
  const scored = [];
  for (const el of candidates) {
    if (el.type !== 'area' || !el.tags) continue;

    const coreWords = normalizedWords([el.tags.name, el.tags['name:en']].filter(Boolean).join(' '));
    const fullWords = normalizedWords([el.tags.name, el.tags['name:en'], el.tags.official_name].filter(Boolean).join(' '));
    const overlap = wordOverlap(queryWords, fullWords);
    if (!overlap) continue;
    const intentCoverage = queryWords.size ? overlap / queryWords.size : 0;

    if (intentCoverage < 0.5) continue;
    const coreOverlap = wordOverlap(queryWords, coreWords);
    const completeness = coreWords.size ? coreOverlap / coreWords.size : 0;

    const exactName = coreWords.size === queryWords.size && coreOverlap === queryWords.size;
    const level = Number(el.tags.admin_level) || 99;

    let levelBias;
    if (scope === 'city' || scope === 'neighborhood') levelBias = level * 14;
    else if (scope === 'county') levelBias = -Math.abs(level - 6) * 14;
    else levelBias = -level * 14;
    const score = intentCoverage * 1200 + completeness * 500 + (exactName ? 900 : 0) + levelBias;
    scored.push({ el, score, coverage: intentCoverage });
  }

  scored.sort((a, b) => (b.score - a.score) || (a.el.id - b.el.id));

  const best = scored.length ? scored[0].el : null;
  const bestCoverage = scored.length ? scored[0].coverage : 0;

  if (scope === 'neighborhood' && (!best || bestCoverage < 0.8)) {
    const place = await fetchPlaceArea(lat, lon, query, signal);
    if (isRateLimitedOutcome(place)) return place;
    if (place) { cacheWrite(footprintCache, cacheKey, place); return place; }
    if (place === undefined) return undefined;

    negCache(footprintCache, cacheKey, signal, true);
    return null;
  }
  if (!best) {
    negCache(footprintCache, cacheKey, signal, true);
    return null;
  }

  let transient = false;
  for (const cand of scored.slice(0, 4)) {

    const relEls = await overpassJson(`[out:json][timeout:25];area(${cand.el.id})->.x;rel(pivot.x);out geom;`, 28000, signal);
    if (isRateLimitedOutcome(relEls)) return relEls;
    if (relEls === null) { transient = true; break; }
    const relEl = relEls.find((e) => e.type === 'relation');
    if (!relEl) continue;
    const coords = elementCoordinates(relEl);
    if (coords.length < 3) continue;

    let ring = closeRing(coords.map((p) => [p.lon, p.lat]));

    const tolM = scope === 'neighborhood' ? 6 : scope === 'city' ? 12 : scope === 'county' ? 40 : 120;
    ring = simplifyRing(ring, tolM);
    const fp = { ring, kind: 'area', heightM: null };

    if (exceedsScopeArea(fp, scope)) {
      if (scope === 'neighborhood') {
        const place = await fetchPlaceArea(lat, lon, query, signal);
        if (isRateLimitedOutcome(place)) return place;
        if (place) { cacheWrite(footprintCache, cacheKey, place); return place; }
        if (place === undefined) return undefined;
        negCache(footprintCache, cacheKey, signal, true);
        return null;
      }
      continue;
    }

    cacheWrite(footprintCache, cacheKey, fp);
    return fp;
  }

  if (transient) return undefined;

  if (scope === 'neighborhood') {
    const place = await fetchPlaceArea(lat, lon, query, signal);
    if (isRateLimitedOutcome(place)) return place;
    if (place) { cacheWrite(footprintCache, cacheKey, place); return place; }
    if (place === undefined) return undefined;
  }
  negCache(footprintCache, cacheKey, signal, true);
  return null;
}

async function fetchPlaceArea(lat, lon, query, signal) {
  const queryWords = normalizedWords(query);
  const els = await overpassJson(
    `[out:json][timeout:20];(`
    + `way(around:1500,${lat},${lon})["place"~"neighbourhood|suburb|quarter|borough"]["name"];`
    + `relation(around:1500,${lat},${lon})["place"~"neighbourhood|suburb|quarter|borough"]["name"];`
    + `relation(around:1500,${lat},${lon})["boundary"="place"]["name"];`
    + `);out tags geom;`,
    14000,
    signal,
  );
  if (isRateLimitedOutcome(els)) return els;
  if (els === null) return undefined;
  let bestRing = null;
  let bestScore = 0;
  for (const el of els) {
    const coords = elementCoordinates(el);
    if (coords.length < 3) continue;
    const tags = el.tags || {};
    const nameWords = normalizedWords([tags.name, tags['name:en']].filter(Boolean).join(' '));
    const overlap = wordOverlap(queryWords, nameWords);
    if (!overlap) continue;

    const nameCoverage = nameWords.size ? overlap / nameWords.size : 0;
    if (nameCoverage < 0.6) continue;
    if (approximateAreaM2(coords) > 80_000_000) continue;
    const score = nameCoverage * 1000 + (pointInPolygon(lon, lat, coords) ? 400 : 0) + overlap * 50;
    if (score > bestScore) { bestScore = score; bestRing = closeRing(coords.map((p) => [p.lon, p.lat])); }
  }
  return bestRing ? { ring: bestRing, kind: 'area', heightM: null } : null;
}

async function fetchStreet(lat, lon, query, signal) {
  const cacheKey = `street|${lat.toFixed(4)},${lon.toFixed(4)}|${query.toLowerCase()}`;
  const cachedFp = cacheRead(footprintCache, cacheKey);
  if (cachedFp !== undefined) return cachedFp;
  const queryWords = normalizedWords(query);

  const areaEls = await overpassJson(
    `[out:json][timeout:20];(`
    + `way(around:450,${lat},${lon})["place"~"quarter|neighbourhood|suburb|city_block"];`
    + `relation(around:450,${lat},${lon})["place"~"quarter|neighbourhood|suburb"];`
    + `way(around:450,${lat},${lon})["landuse"~"commercial|retail"]["name"];`
    + `relation(around:450,${lat},${lon})["landuse"~"commercial|retail"]["name"]["type"="multipolygon"];`
    + `);out tags geom;`,
    14000,
    signal,
  );
  if (isRateLimitedOutcome(areaEls)) return areaEls;
  if (areaEls) {
    let bestRing = null;
    let bestScore = 0;
    for (const el of areaEls) {
      const coords = elementCoordinates(el);
      if (coords.length < 3) continue;
      const tags = el.tags || {};
      const nameWords = normalizedWords([tags.name, tags['name:en']].filter(Boolean).join(' '));
      const overlap = wordOverlap(queryWords, nameWords);
      if (!overlap) continue;
      if (approximateAreaM2(coords) > 2_000_000) continue;
      const score = overlap * 1000 + (pointInPolygon(lon, lat, coords) ? 300 : 0);
      if (score > bestScore) { bestScore = score; bestRing = closeRing(coords.map((p) => [p.lon, p.lat])); }
    }
    if (bestRing) {
      const fp = { ring: bestRing, kind: 'area', heightM: null };
      cacheWrite(footprintCache, cacheKey, fp);
      return fp;
    }
  }

  const wayEls = await overpassJson(`[out:json][timeout:20];way(around:320,${lat},${lon})["highway"]["name"];out geom;`, 14000, signal);
  if (isRateLimitedOutcome(wayEls)) return wayEls;
  if (wayEls) {
    const segments = [];
    for (const el of wayEls) {
      const tags = el.tags || {};
      const nameWords = normalizedWords([tags.name, tags['name:en']].filter(Boolean).join(' '));
      if (!wordOverlap(queryWords, nameWords)) continue;
      const geom = (el.geometry || []).filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon));
      if (geom.length >= 2) segments.push(geom.map((p) => [p.lon, p.lat]));
    }
    if (segments.length) {
      const line = stitchLine(segments);
      if (line.length >= 2) {
        const fp = { ring: bufferCorridor(line, 11), kind: 'area', heightM: null };
        cacheWrite(footprintCache, cacheKey, fp);
        return fp;
      }
    }
  }

  const definitive = areaEls !== null && wayEls !== null;
  negCache(footprintCache, cacheKey, signal, definitive);
  return definitive ? null : undefined;
}

function stitchLine(segments) {
  const same = (a, b) => approximateDistanceM(a[1], a[0], b[1], b[0]) < 2;
  const remaining = segments.map((s) => s.slice());
  let line = remaining.shift();
  let advanced = true;
  while (advanced && remaining.length) {
    advanced = false;
    for (let i = 0; i < remaining.length; i++) {
      const s = remaining[i];
      if (same(line[line.length - 1], s[0])) line = line.concat(s.slice(1));
      else if (same(line[line.length - 1], s[s.length - 1])) line = line.concat(s.slice(0, -1).reverse());
      else if (same(line[0], s[s.length - 1])) line = s.slice(0, -1).concat(line);
      else if (same(line[0], s[0])) line = s.slice(1).reverse().concat(line);
      else continue;
      remaining.splice(i, 1);
      advanced = true;
      break;
    }
  }
  return line;
}

function bufferCorridor(line, halfWidthM) {
  const lat0 = line[0][1];
  const mLon = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const mLat = 111320;
  const P = line.map(([lon, lat]) => [lon * mLon, lat * mLat]);
  const left = [];
  const right = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[Math.max(0, i - 1)];
    const b = P[Math.min(P.length - 1, i + 1)];
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    const nx = -dy;
    const ny = dx;
    left.push([P[i][0] + nx * halfWidthM, P[i][1] + ny * halfWidthM]);
    right.push([P[i][0] - nx * halfWidthM, P[i][1] - ny * halfWidthM]);
  }
  const ring = [...left, ...right.reverse(), left[0]];
  return ring.map(([x, y]) => [x / mLon, y / mLat]);
}

function simplifyRing(ring, tolM) {
  if (ring.length <= 24) return ring;
  let pts = ring;

  if (pts.length > 4000) {
    const step = Math.ceil(pts.length / 4000);
    pts = pts.filter((_, i) => i % step === 0 || i === ring.length - 1);
  }
  const lat0 = pts[0][1];
  const tol = tolM / (111320 * Math.cos((lat0 * Math.PI) / 180));
  const out = douglasPeucker(pts, tol);
  return out.length >= 4 ? out : ring;
}

function douglasPeucker(points, tol) {
  const n = points.length;
  if (n < 3) return points.slice();

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const seg = stack.pop();
    const first = seg[0];
    const last = seg[1];
    let index = -1;
    let maxD = 0;
    const a = points[first];
    const b = points[last];
    for (let i = first + 1; i < last; i += 1) {
      const dist = perpDistance(points[i], a, b);
      if (dist > maxD) { maxD = dist; index = i; }
    }
    if (maxD > tol && index > first) {
      keep[index] = 1;
      stack.push([first, index]);
      stack.push([index, last]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i += 1) if (keep[i]) out.push(points[i]);
  return out;
}

function perpDistance(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * Fetch the best-matching OSM polygon near a point and classify it as a single
 * `building` (small footprint, gets extruded into a volume) or an `area` (a
 * named district / campus / compound / park, draped as a flat outline).
 *
 * Buildings are searched in a tight radius; areas use a wide radius because a
 * named compound like the Presidio (~6 km²) has its boundary nodes well over a
 * kilometre from the geocoded centroid. `out geom` returns full geometry for any
 * way/relation with a node inside the radius. NAMED water bodies (lakes /
 * reservoirs, `natural=water`) are first-class candidates: without them the true
 * feature for "Lady Bird Lake" is never in the set and a shoreline park NAMED
 * AFTER the lake wins on word overlap instead (field test 9).
 *
 * Selection `mode`:
 *   'loose'  — default word-overlap scoring (generic POIs/compounds).
 *   'strict' — named, non-building, district-sized areas only (neighborhood fallback).
 *   'point'  — point-like targets: (almost) exactly-named, monument-scale polygons only.
 *
 * @returns {Promise<null | { ring: Array<[number,number]>, kind: 'building'|'area', heightM: number|null }>}
 */
async function fetchFootprint(lat, lon, query, scope, signal, mode = 'loose') {

  const cacheKey = `fp|${mode}|${lat.toFixed(5)},${lon.toFixed(5)}|${query.toLowerCase()}`;
  const cachedFp = cacheRead(footprintCache, cacheKey);
  if (cachedFp !== undefined) return cachedFp;

  const overpassQuery = `
    [out:json][timeout:25];
    (
      way(around:320,${lat},${lon})["building"];
      relation(around:320,${lat},${lon})["building"];
      way(around:1800,${lat},${lon})["landuse"];
      relation(around:1800,${lat},${lon})["landuse"];
      way(around:1800,${lat},${lon})["leisure"];
      relation(around:1800,${lat},${lon})["leisure"];
      way(around:1800,${lat},${lon})["aeroway"="aerodrome"];
      relation(around:1800,${lat},${lon})["aeroway"="aerodrome"];
      way(around:1800,${lat},${lon})["natural"="water"]["name"];
      relation(around:1800,${lat},${lon})["natural"="water"]["name"]["type"="multipolygon"];
      way(around:1200,${lat},${lon})["shop"="mall"];
      relation(around:1200,${lat},${lon})["shop"="mall"];
      way(around:800,${lat},${lon})["amenity"];
      way(around:800,${lat},${lon})["tourism"];
    );
    out geom;
  `;

  const elements = await overpassJson(overpassQuery, 12000, signal);
  if (isRateLimitedOutcome(elements)) return elements;
  if (elements === null || signal?.aborted) return undefined;
  const fp = selectFootprint(elements, lat, lon, query, mode);
  if (fp) {
    cacheWrite(footprintCache, cacheKey, fp);
    return fp;
  }
  negCache(footprintCache, cacheKey, signal, true);
  return null;
}

const ENCLOSING_RADIUS_M = 600;

/**
 * Find the REAL enclosing "grounds / compound / campus" polygon containing a point
 * — the smallest NAMED, NON-building `leisure` / `landuse` / `boundary` / `amenity`
 * / `natural=water` polygon that geometrically CONTAINS it. (Water is in the sweep
 * because a lake asked for as a compound — "Lady Bird Lake", entityKind:compound —
 * anchors IN the water; without the tag it could never match.) This is "one level
 * up" the spatial
 * hierarchy from a building (e.g. the Texas Capitol dome → "Capitol Square",
 * leisure=park). OSM has no deterministic "parent polygon" call and the canonical
 * compound name is rarely what the user utters ("grounds", not "Capitol Square"),
 * so SELECTION is by containment → smallest area, with a name-match only as a
 * tiebreak BONUS (never a filter). See docs/compound-containment-research.md §1.4–1.5.
 *
 * Modeled on fetchLocalMonument: a 12 s fail-fast (an enrichment, not worth blocking
 * narration — and narration no longer waits on it since outlines went progressive, so
 * the budget can absorb a slow Overpass mirror instead of stranding the mark a point),
 * and the result cached by ~1 km coord bucket so a whole grounds batch costs ONE
 * query. Follows the file's tri-state convention:
 *   - `{ ring, kind:'area', heightM:null }` (synthesized:false — a REAL footprint),
 *   - `null` on a DEFINITIVE no-enclosing-polygon (got a response, nothing contained), or
 *   - `undefined` on a TRANSIENT Overpass failure (timeout / network — a retry may yet find it).
 *
 * @returns {Promise<undefined | null | { ring: Array<[number,number]>, kind: 'area', heightM: null }>}
 */
async function fetchEnclosingArea(lat, lon, signal, query = '') {
  const cacheKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cached = cacheRead(enclosingAreaCache, cacheKey);
  if (cached !== undefined) return cached;

  const q = `
    [out:json][timeout:25];
    (
      way(around:${ENCLOSING_RADIUS_M},${lat},${lon})["leisure"]["name"];
      relation(around:${ENCLOSING_RADIUS_M},${lat},${lon})["leisure"]["name"]["type"="multipolygon"];
      way(around:${ENCLOSING_RADIUS_M},${lat},${lon})["landuse"]["name"];
      relation(around:${ENCLOSING_RADIUS_M},${lat},${lon})["landuse"]["name"]["type"="multipolygon"];
      way(around:${ENCLOSING_RADIUS_M},${lat},${lon})["boundary"]["name"];
      relation(around:${ENCLOSING_RADIUS_M},${lat},${lon})["boundary"]["name"];
      way(around:${ENCLOSING_RADIUS_M},${lat},${lon})["amenity"]["name"];
      relation(around:${ENCLOSING_RADIUS_M},${lat},${lon})["amenity"]["name"]["type"="multipolygon"];
      way(around:${ENCLOSING_RADIUS_M},${lat},${lon})["natural"="water"]["name"];
      relation(around:${ENCLOSING_RADIUS_M},${lat},${lon})["natural"="water"]["name"]["type"="multipolygon"];
    );
    out geom;
  `;

  const elements = await overpassJson(q, 12000, signal);
  if (isRateLimitedOutcome(elements)) return elements;
  if (elements === null) return undefined;

  const queryWords = normalizedWords(query);
  let best = null;
  let bestArea = Infinity;
  let bestNameMatch = false;
  for (const el of elements) {
    if (el.tags?.building) continue;
    const coords = elementCoordinates(el);
    if (coords.length < 3) continue;
    if (!pointInPolygon(lon, lat, coords)) continue;
    const ringLonLat = closeRing(coords.map((p) => [p.lon, p.lat]));
    const areaM2 = ringAreaM2(ringLonLat);
    if (areaM2 <= 0) continue;
    if (areaM2 > SCOPE_AREA_CAP_M2.compound) continue;

    const nameWords = normalizedWords([
      el.tags?.name, el.tags?.['name:en'], el.tags?.official_name, el.tags?.alt_name,
    ].filter(Boolean).join(' '));
    const nameMatch = wordOverlap(queryWords, nameWords) > 0;
    const better = areaM2 < bestArea * 0.999
      || (areaM2 <= bestArea * 1.05 && nameMatch && !bestNameMatch);
    if (better) {
      best = { ring: ringLonLat, kind: 'area', heightM: null };
      bestArea = areaM2;
      bestNameMatch = nameMatch;
    }
  }

  if (best) { cacheWrite(enclosingAreaCache, cacheKey, best); return best; }
  negCache(enclosingAreaCache, cacheKey, signal, true);
  return null;
}

const MONUMENT_RADIUS_M = 2500;

function isMonumentLikeQuery(query) {
  return /\b(monument|memorial|statue|sculpture|fountain|cenotaph|obelisk|plaque|bust)\b/i.test(String(query || ''));
}

function isGroundsLikeQuery(query) {
  return /\b(grounds|compound|campus|complex|quad|plaza)\b/i.test(String(query || ''));
}

function isPointLikeTarget(target, entityKind, placeTypes, label) {
  if (entityKind === 'point_feature') return true;
  if (entityKind) return false;
  if (isGroundsLikeQuery(target) || isGroundsLikeQuery(label)) return false;
  if (isMonumentLikeQuery(target)) return true;
  const t = new Set((placeTypes || []).map((s) => String(s).toLowerCase()));
  return t.has('monument') || t.has('sculpture');
}

export function isGroundsLikeAsk(target, label, entityKind) {
  if (entityKind) return entityKind === 'compound';
  return isGroundsLikeQuery(target) || isGroundsLikeQuery(label);
}

const monumentInflight = new Map();

async function fetchLocalMonument(lat, lon, query, signal) {
  const centerKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  let features = cacheRead(monumentCache, centerKey);
  if (features === undefined) {

    let pending = monumentInflight.get(centerKey);
    if (!pending) {
      const q = `
        [out:json][timeout:20];
        (
          nwr(around:${MONUMENT_RADIUS_M},${lat},${lon})["historic"~"memorial|monument|statue|tomb"];
          nwr(around:${MONUMENT_RADIUS_M},${lat},${lon})["tourism"="artwork"]["name"];
          nwr(around:${MONUMENT_RADIUS_M},${lat},${lon})["memorial"]["name"];
        );
        out center tags;
      `;

      pending = overpassJson(q, 6000)
        .then((elements) => {
          if (elements === null || isRateLimitedOutcome(elements)) return null;

          const feats = [];
          for (const el of elements) {
            const name = el.tags?.name || el.tags?.['name:en'] || el.tags?.official_name || el.tags?.alt_name;
            if (!name) continue;
            const p = Number.isFinite(el.lat) ? { lat: el.lat, lon: el.lon }
              : (el.center ? { lat: el.center.lat, lon: el.center.lon } : null);
            if (!p) continue;
            feats.push({ name, lat: p.lat, lon: p.lon, words: normalizedWords(name) });
          }

          cacheWrite(monumentCache, centerKey, feats);
          return feats;
        })
        .finally(() => monumentInflight.delete(centerKey));
      monumentInflight.set(centerKey, pending);
    }
    features = await pending;
    if (features === null) return null;
  }
  if (!features.length) return null;
  const qWords = normalizedWords(query);
  if (!qWords.size) return null;

  let best = null;
  let bestScore = 0;
  for (const f of features) {
    const overlap = wordOverlap(f.words, qWords);
    if (!overlap) continue;
    const completeness = f.words.size ? overlap / f.words.size : 0;
    if (completeness < 0.6) continue;
    const score = overlap * 10 + completeness;
    if (score > bestScore) { bestScore = score; best = f; }
  }
  return best ? { lat: best.lat, lon: best.lon, label: best.name } : null;
}

const POINTLIKE_AREA_CAP_M2 = 60_000;

export function selectFootprint(elements, targetLat, targetLon, query, mode = 'loose') {
  const requireName = mode === 'strict';
  const queryWords = normalizedWords(query);
  let best = null;
  let bestScore = -Infinity;

  for (const element of elements) {
    const coords = elementCoordinates(element);
    if (coords.length < 3) continue;

    const tags = element.tags || {};
    const isBuilding = Boolean(tags.building);
    const areaM2 = approximateAreaM2(coords);

    const nameWords = normalizedWords([
      tags.name, tags['name:en'], tags.official_name, tags.alt_name, tags.short_name,
    ].filter(Boolean).join(' '));
    const nameOverlap = wordOverlap(queryWords, nameWords);

    const completeness = nameWords.size ? nameOverlap / nameWords.size : 0;
    const named = nameOverlap > 0;

    if (requireName && (!named || isBuilding || areaM2 < 300_000)) continue;

    if (mode === 'point') {
      const intentCoverage = queryWords.size ? nameOverlap / queryWords.size : 0;
      if (!named || intentCoverage < 0.5 || completeness < 0.6) continue;
      if (areaM2 > POINTLIKE_AREA_CAP_M2) continue;
    }

    if (isBuilding) {
      if (areaM2 < 40 || areaM2 > 400_000) continue;
    } else {
      if (areaM2 < 200) continue;
      if (!named && areaM2 > 600_000) continue;
      if (named && areaM2 > 80_000_000) continue;
    }

    const contains = pointInPolygon(targetLon, targetLat, coords);
    const centroid = ringCentroid(coords.map((p) => [p.lon, p.lat]));
    const distanceM = centroid
      ? approximateDistanceM(targetLat, targetLon, centroid.lat, centroid.lon)
      : 9999;

    let score = nameOverlap * 1000
      + completeness * 600
      + (contains ? 450 : 0)
      - distanceM * 0.25
      - Math.sqrt(areaM2) * 0.05;

    if (!named && isBuilding && contains) score += 250;

    if (score > bestScore) {
      bestScore = score;
      best = {
        ring: closeRing(coords.map((p) => [p.lon, p.lat])),
        kind: isBuilding ? 'building' : 'area',
        heightM: isBuilding ? buildingHeightFromTags(tags, areaM2) : null,
      };
    }
  }

  return best;
}

function buildingHeightFromTags(tags, areaM2) {
  const explicit = parseMeters(tags.height || tags['building:height']);
  if (explicit) return explicit;
  const levels = Number.parseFloat(tags['building:levels']);
  const roof = parseMeters(tags['roof:height']) || 0;
  if (Number.isFinite(levels) && levels > 0) return levels * 3.3 + roof;
  const side = Math.sqrt(Math.max(1, areaM2));
  return Math.max(10, Math.min(70, side * 0.6));
}

function parseMeters(value) {
  if (value == null) return 0;
  const n = Number.parseFloat(String(value).replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return /\b(ft|feet|foot)\b/i.test(String(value)) ? n * 0.3048 : n;
}

function elementCoordinates(element) {
  if (Array.isArray(element.geometry)) {
    return element.geometry.filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon));
  }
  if (!Array.isArray(element.members)) return [];

  const outerWays = element.members
    .filter((m) => (m.role === 'outer' || !m.role) && Array.isArray(m.geometry))
    .map((m) => m.geometry.filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon)))
    .filter((w) => w.length >= 2);
  return stitchRing(outerWays);
}

function stitchRing(ways) {
  if (!ways.length) return [];
  const components = buildRingComponents(ways);
  if (!components.length) return [];

  const CLOSE_TOL_M = 30;
  const closed = components.filter((c) => endpointGapM(c) <= CLOSE_TOL_M);
  if (closed.length) {

    return largestByArea(closed);
  }

  const largest = largestByArea(components);
  const allow = Math.min(ringSpanM(largest) * 0.15, 1200);
  return endpointGapM(largest) <= allow ? largest : [];
}

function largestByArea(components) {
  let best = components[0];
  let bestArea = approximateAreaM2(best);
  for (let i = 1; i < components.length; i += 1) {
    const area = approximateAreaM2(components[i]);
    if (area > bestArea) { bestArea = area; best = components[i]; }
  }
  return best;
}

function ringSpanM(chain) {
  let minLat = Infinity; let maxLat = -Infinity; let minLon = Infinity; let maxLon = -Infinity;
  for (const p of chain) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }
  return approximateDistanceM(minLat, minLon, maxLat, maxLon);
}

function buildRingComponents(ways) {
  const same = (a, b) => Math.abs(a.lon - b.lon) < 1e-7 && Math.abs(a.lat - b.lat) < 1e-7;
  const remaining = ways.map((w) => w.slice());
  const components = [];
  while (remaining.length) {
    let chain = remaining.shift();
    let grew = true;
    while (grew) {
      grew = false;
      const head = chain[0];
      const tail = chain[chain.length - 1];
      for (let i = 0; i < remaining.length; i += 1) {
        const w = remaining[i];
        const ws = w[0];
        const we = w[w.length - 1];
        if (same(tail, ws)) chain = chain.concat(w.slice(1));
        else if (same(tail, we)) chain = chain.concat(w.slice(0, -1).reverse());
        else if (same(head, we)) chain = w.slice(0, -1).concat(chain);
        else if (same(head, ws)) chain = w.slice(1).reverse().concat(chain);
        else continue;
        remaining.splice(i, 1);
        grew = true;
        break;
      }
    }
    components.push(chain);
  }
  return components;
}

function endpointGapM(chain) {
  if (!chain || chain.length < 2) return Infinity;
  const a = chain[0];
  const b = chain[chain.length - 1];
  return approximateDistanceM(a.lat, a.lon, b.lat, b.lon);
}

function closeRing(ring) {
  if (ring.length < 3) return ring;
  const [fx, fy] = ring[0];
  const [lx, ly] = ring[ring.length - 1];
  if (fx !== lx || fy !== ly) ring.push([fx, fy]);
  return ring;
}

function ringCentroid(ring) {
  if (!ring || ring.length < 3) return null;
  let sumLat = 0;
  let sumLon = 0;
  for (const [lon, lat] of ring) {
    sumLat += lat;
    sumLon += lon;
  }
  return { lat: sumLat / ring.length, lon: sumLon / ring.length };
}

function approximateAreaM2(coords) {

  if (coords.length < 3) return 0;
  const lat0 = coords[0].lat;
  const mPerDegLat = 111_320;
  const mPerDegLon = mPerDegLat * Math.cos(Cesium.Math.toRadians(lat0));
  let area = 0;
  for (let i = 0, j = coords.length - 1; i < coords.length; j = i++) {
    const xi = coords[i].lon * mPerDegLon;
    const yi = coords[i].lat * mPerDegLat;
    const xj = coords[j].lon * mPerDegLon;
    const yj = coords[j].lat * mPerDegLat;
    area += xj * yi - xi * yj;
  }
  return Math.abs(area) / 2;
}

function approximateDistanceM(latA, lonA, latB, lonB) {
  const latScale = 111_320;
  const lonScale = latScale * Math.cos(Cesium.Math.toRadians((latA + latB) / 2));
  return Math.hypot((latB - latA) * latScale, (lonB - lonA) * lonScale);
}

function pointInPolygon(lon, lat, coords) {
  let inside = false;
  for (let i = 0, j = coords.length - 1; i < coords.length; j = i++) {
    const a = coords[i];
    const b = coords[j];
    const intersects = ((a.lat > lat) !== (b.lat > lat))
      && (lon < (b.lon - a.lon) * (lat - a.lat) / ((b.lat - a.lat) || Number.EPSILON) + a.lon);
    if (intersects) inside = !inside;
  }
  return inside;
}

function normalizedWords(value) {
  return new Set(String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 2));
}

function wordOverlap(left, right) {
  let matches = 0;
  for (const word of left) {
    if (right.has(word)) matches++;
  }
  return matches;
}

function viewportProximity(viewer) {
  try {
    const carto = viewer?.camera?.positionCartographic;
    if (!carto) return null;
    const lat = Cesium.Math.toDegrees(carto.latitude);
    const lon = Cesium.Math.toDegrees(carto.longitude);
    const radiusKm = Math.max((carto.height / 1000) * 3, 5);
    if (![lat, lon, radiusKm].every(Number.isFinite)) return null;
    return { lat, lon, radiusKm };
  } catch {
    return null;
  }
}

export function viewportBias(viewer) {
  try {
    const rect = viewer?.camera?.computeViewRectangle?.();
    if (!rect) return null;
    const swLat = Cesium.Math.toDegrees(rect.south).toFixed(4);
    const swLng = Cesium.Math.toDegrees(rect.west).toFixed(4);
    const neLat = Cesium.Math.toDegrees(rect.north).toFixed(4);
    const neLng = Cesium.Math.toDegrees(rect.east).toFixed(4);
    if ([swLat, swLng, neLat, neLng].some((v) => v === 'NaN')) return null;
    return `${swLat},${swLng}|${neLat},${neLng}`;
  } catch {
    return null;
  }
}

export async function placesNearViewRecovery(viewer, query, geocoded = null, signal = undefined) {
  const center = pickWorldFromScreen(viewer, 0.5, 0.5) || viewportProximity(viewer);
  if (!center) return null;
  const geocodeFar = !geocoded
    || approximateDistanceM(center.lat, center.lon, geocoded.lat, geocoded.lon) / 1000 > MIN_DRIFT_FLOOR_KM;
  if (!geocodeFar) return null;
  const hit = await placesTextSearch(query, center.lat, center.lon, 6000, signal);
  return (hit && hit.distanceM <= PLACES_MAX_DISTANCE_M) ? hit : null;
}

function pickWorldFromScreen(viewer, nx, ny) {
  const scene = viewer?.scene;
  if (!scene) return null;
  const canvas = scene.canvas;
  const w = canvas.clientWidth || canvas.width || 0;
  const h = canvas.clientHeight || canvas.height || 0;
  if (!w || !h) return null;
  const px = Math.max(0, Math.min(1, nx)) * w;
  const py = Math.max(0, Math.min(1, ny)) * h;
  const pos = new Cesium.Cartesian2(px, py);

  let cart = null;
  if (scene.pickPositionSupported && typeof scene.pickPosition === 'function') {
    try { cart = scene.pickPosition(pos); } catch { cart = null; }
  }
  if (!isPickedWorldPosition(cart) && typeof viewer.camera.pickEllipsoid === 'function') {
    try { cart = viewer.camera.pickEllipsoid(pos, Cesium.Ellipsoid.WGS84); } catch { cart = null; }
  }
  if (!isPickedWorldPosition(cart) && typeof viewer.camera.getPickRay === 'function') {
    try {
      const ray = viewer.camera.getPickRay(pos);
      cart = ray ? (scene.globe?.pick(ray, scene) || null) : null;
    } catch { cart = null; }
  }
  if (!isPickedWorldPosition(cart)) return null;
  const carto = Cesium.Cartographic.fromCartesian(cart);
  if (!carto) return null;
  return {
    lat: Cesium.Math.toDegrees(carto.latitude),
    lon: Cesium.Math.toDegrees(carto.longitude),
  };
}

function sampleGroundHeight(viewer, lon, lat) {
  const scene = viewer?.scene;
  if (!scene) return 0;
  try {
    if (scene.clampToHeightSupported && typeof scene.clampToHeight === 'function') {
      const carto = Cesium.Cartographic.fromDegrees(lon, lat);
      const surface = Cesium.Cartographic.toCartesian(carto);
      const clamped = scene.clampToHeight(surface);
      if (clamped) {
        const h = Cesium.Cartographic.fromCartesian(clamped).height;
        if (Number.isFinite(h)) return h;
      }
    }
  } catch {

  }
  const globeHeight = scene.globe?.getHeight?.(Cesium.Cartographic.fromDegrees(lon, lat));
  return Number.isFinite(globeHeight) && globeHeight > 0 ? globeHeight : 0;
}

function shortLabel(formattedAddress) {
  if (!formattedAddress) return null;
  return String(formattedAddress).split(',')[0].trim() || null;
}

/**
 * Region ring for ANALYST queries ("how many flights over Texas / the Alps") —
 * a name-only entry point that reuses this module's boundary machinery
 * without the annotation pipeline. Natural Earth pack first (offline,
 * instant; largest-area match is correct for a global name-only ask), then
 * geocode + admin boundary for states/countries/counties (Tier A disk-cached
 * Overpass, so repeat asks are instant). Returns null when the name doesn't
 * resolve to a region-like boundary — the analyst engine reports that
 * honestly rather than silently scoping to nothing.
 *
 * @param {string} name  e.g. "Texas", "the Alps", "France", "Gulf of Mexico"
 * @param {AbortSignal} [signal]
 * @returns {Promise<{name:string, ring:Array<[number,number]>}|null>}
 */
export async function resolveRegionRingForQuery(name, signal) {
  const q = String(name || '').trim();
  if (!q) return null;
  const ne = await findNaturalRegion(q).catch(() => null);
  if (ne?.polygons?.length) {

    const ring = [...ne.polygons].sort((a, b) => b.length - a.length)[0];
    if (ring?.length >= 3) return { name: ne.name, ring };
  }
  const geo = await geocodePlace(q, null, signal).catch(() => null);
  if (!geo) return null;
  const scope = scopeFromTypes(geo.types);
  if (!['country', 'state', 'county', 'city'].includes(scope)) return null;
  const fp = await fetchAdminArea(geo.lat, geo.lon, q, scope, signal).catch(() => null);
  if (fp?.ring?.length >= 3) return { name: q, ring: fp.ring };
  return null;
}
