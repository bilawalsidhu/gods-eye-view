/**
 * Place services backed by the app's own routes. Applications with different
 * providers can supply any objects with the same contracts:
 *
 * - `places.resolve(name, { signal })` turns a name into bounds (`/api/geocode`),
 *   preferring places inside the box `bounds()` gives (the current view), if any.
 * - `placeSearch.search(query, near, { signal })` and
 *   `placeSearch.nearby(near, { signal })` find points of interest
 *   (`/api/google/*`), reporting whether search is configured.
 * - `routing.route(points, profile, { signal })` plans a route (`/api/route`).
 */

import { ToolError } from './catalog.js';

const POINT_RADIUS_DEGREES = 0.25;

/**
 * Resolve place names to `{ name, bounds: { west, south, east, north }, point }`
 * or null. `point` is the place's own location, which can lie far from the
 * middle of its bounds (a region with remote islands, for example).
 */
export function createGeocodePlaceService({
  fetchImpl = (...args) => globalThis.fetch(...args),
  // The box a name is looked up near, as "south,west|north,east" degrees
  // (the current view in a page), or null: a soft preference upstream, so
  // "Zilker Park" seen over Austin is the park, not a street elsewhere.
  bounds = () => null,
  cacheSize = 200,
  cacheMs = 10 * 60_000,
  timeoutMs = 15_000,
  now = () => Date.now(),
  // Asked when the app's route has no geocoder configured: `geocode(name,
  // { bias, signal })` gives `{ place, answered }` (createPhotonGeocoder), and
  // `provisional: true` for a place to answer with but not to cache.
  keylessGeocoder = null,
  // () => the page's language ("sv"); "en" or null sends no `lang`.
  language = () => null,
} = {}) {
  // Recent answers by name, so tools that combine others resolve a place to
  // the same point once instead of once per section. A pending lookup is
  // shared by its callers: it has its own deadline, is cancelled when every
  // caller has given up, and only a successful, final answer stays cached.
  const cache = new Map();
  async function lookup(name, near, lang, signal, forget) {
    const query = new URLSearchParams({ q: name });
    if (near) query.set('bounds', near);
    if (lang) query.set('lang', lang);
    const response = await fetchImpl(`/api/geocode?${query}`, { signal });
    if (keylessGeocoder && (await saysNoGeocoder(response.clone()))) {
      const { place, answered, provisional } = await keylessGeocoder.geocode(
        name,
        { bias: near, signal },
      );
      // An outage is not "no such place": thrown, it is not cached.
      if (!answered) throw new Error('The keyless geocoder did not answer');
      if (provisional) forget();
      return place ? placeFromKeylessResult(place) : null;
    }
    if (!response.ok) throw await geocodeFailure(response);
    const payload = await response.json();
    return placeFromGeocodeResult(payload?.results?.[0]);
  }
  function start(key, name, near, lang) {
    const controller = new AbortController();
    const forget = () => {
      if (cache.get(key) === entry) cache.delete(key);
    };
    const entry = {
      at: now(),
      controller,
      waiters: 0,
      settled: false,
      place: lookup(
        name,
        near,
        lang,
        AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
        forget,
      ),
    };
    entry.place.then(
      () => {
        entry.settled = true;
      },
      () => {
        entry.settled = true;
        forget();
      },
    );
    cache.set(key, entry);
    while (cache.size > cacheSize) cache.delete(cache.keys().next().value);
    return entry;
  }
  function join(key, entry, signal) {
    if (!signal) {
      // A caller that cannot cancel keeps the lookup alive.
      entry.waiters = Infinity;
      return entry.place;
    }
    signal.throwIfAborted();
    entry.waiters += 1;
    return new Promise((resolve, reject) => {
      const leave = () => {
        entry.waiters -= 1;
        reject(signal.reason);
        if (entry.waiters <= 0 && !entry.settled) {
          entry.controller.abort(signal.reason);
          if (cache.get(key) === entry) cache.delete(key);
        }
      };
      signal.addEventListener('abort', leave, { once: true });
      entry.place
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', leave));
    });
  }
  return {
    async resolve(name, { signal } = {}) {
      signal?.throwIfAborted();
      let near = null;
      try {
        near = bounds() || null;
      } catch {
        near = null;
      }
      const value = language();
      const lang = value && value !== 'en' ? value : null;
      const key = `${near || ''}\n${lang || ''}\n${name.trim().toLowerCase()}`;
      let entry = cache.get(key);
      if (entry && now() - entry.at < cacheMs) {
        cache.delete(key);
        cache.set(key, entry);
      } else entry = start(key, name, near, lang);
      return join(key, entry, signal);
    },
  };
}

/** Whether `/api/geocode` answered that the server has no geocoder. */
async function saysNoGeocoder(response) {
  const payload = await response.json().catch(() => null);
  return (
    payload?.configured === false || payload?.code === 'NOMINATIM_DISABLED'
  );
}

/**
 * A failed `/api/geocode` answer as an error that says why: the reason the
 * route put in its body (`code`, `reason` or the geocoder's `status`), also
 * kept as `reason`, with the HTTP `status`.
 */
async function geocodeFailure(response) {
  const payload = await response.json().catch(() => null);
  const reason =
    [payload?.code, payload?.reason, payload?.status].find(
      (value) => typeof value === 'string' && value.trim(),
    ) || null;
  return Object.assign(
    new Error(`Geocode HTTP ${response.status}${reason ? `: ${reason}` : ''}`),
    { status: response.status, reason },
  );
}

/** A keyless (Photon) answer in the same shape as a geocode result's. */
function placeFromKeylessResult({
  lat,
  lng,
  label,
  name,
  viewport,
  types,
  countryCode,
}) {
  return placeFromGeocodeResult({
    formatted_address: label || name || null,
    geometry: { location: { lat, lng }, ...(viewport ? { viewport } : {}) },
    types,
    ...(countryCode
      ? {
          address_components: [{ short_name: countryCode, types: ['country'] }],
        }
      : {}),
  });
}

/** The ISO code of a result that is a country, or null. */
function countryCodeOf({ types, address_components: components }) {
  if (!Array.isArray(types) || !types.includes('country')) return null;
  const code = (Array.isArray(components) ? components : []).find((component) =>
    component?.types?.includes?.('country'),
  )?.short_name;
  return /^[A-Z]{2}$/.test(code || '') ? code : null;
}

/** Convert one geocode result to a place with bounds, or null. */
export function placeFromGeocodeResult(result) {
  const location = result?.geometry?.location;
  if (!Number.isFinite(location?.lat) || !Number.isFinite(location?.lng))
    return null;
  const viewport = result.geometry.viewport;
  const bounds =
    viewport &&
    [
      viewport.southwest?.lat,
      viewport.southwest?.lng,
      viewport.northeast?.lat,
      viewport.northeast?.lng,
    ].every(Number.isFinite)
      ? {
          west: viewport.southwest.lng,
          south: viewport.southwest.lat,
          east: viewport.northeast.lng,
          north: viewport.northeast.lat,
        }
      : {
          west: Math.max(-180, location.lng - POINT_RADIUS_DEGREES),
          south: Math.max(-90, location.lat - POINT_RADIUS_DEGREES),
          east: Math.min(180, location.lng + POINT_RADIUS_DEGREES),
          north: Math.min(90, location.lat + POINT_RADIUS_DEGREES),
        };
  return {
    name: result.formatted_address || null,
    bounds,
    point: { lat: location.lat, lon: location.lng },
    // What the geocoder says the place is, in Google's type names
    // ("country", "locality"), when it says.
    ...(Array.isArray(result.types) && result.types.length
      ? { types: [...result.types] }
      : {}),
    // Its name in English, when the geocoder answers in another language and
    // gives both: the bundled boundary packs carry English names.
    ...(typeof result.english_name === 'string' && result.english_name.trim()
      ? { englishName: result.english_name.trim() }
      : {}),
    // A country's code, the same whatever language the answer is in.
    ...(countryCodeOf(result) ? { countryCode: countryCodeOf(result) } : {}),
    // Only a partial match for the name asked (Google's mark): a caller
    // acting on it alone may treat it as no match.
    ...(result.partial_match === true ? { partial_match: true } : {}),
  };
}

/** Search points of interest; `configured` is false when the server has no search key. */
export function createPlaceSearchService({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  async function read(path, params, signal) {
    const response = await fetchImpl(`${path}?${new URLSearchParams(params)}`, {
      signal,
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      /* the status below is authoritative */
    }
    if (!response.ok) throw httpFailure(response, 'Place search');
    return {
      configured: payload?.configured !== false,
      places: Array.isArray(payload?.places) ? payload.places : [],
    };
  }
  return {
    search(query, { latitude, longitude, radiusM }, { signal } = {}) {
      return read(
        '/api/google/text-search',
        { q: query, lat: latitude, lon: longitude, radiusM },
        signal,
      );
    },
    nearby({ latitude, longitude, radiusM }, { signal } = {}) {
      return read(
        '/api/google/nearby-places',
        { lat: latitude, lon: longitude, radiusM },
        signal,
      );
    },
  };
}

/** Plan routes between `[{ lat, lon }]` points; resolves `{ ok, ... }`. */
export function createRouteService({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    async route(points, profile, { signal } = {}) {
      const coords = points
        .map((point) => `${point.lon.toFixed(6)},${point.lat.toFixed(6)}`)
        .join(';');
      const response = await fetchImpl(
        `/api/route?${new URLSearchParams({ profile, coords })}`,
        { signal },
      );
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        /* the status below is authoritative */
      }
      // Handle 429 and 5xx before route refusals, regardless of the body.
      if (response.status === 429) throw httpFailure(response, 'Routing');
      if (response.status >= 500)
        throw new ToolError(
          'unavailable',
          `Routing service unavailable (HTTP ${response.status})`,
        );
      if (payload?.ok === false || response.status === 400)
        return { ok: false, error: payload?.error || 'no route found' };
      if (!response.ok) throw httpFailure(response, 'Routing');
      return payload;
    },
  };
}

function httpFailure(response, label) {
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after'));
    return new ToolError('retry_later', `${label} is rate limited`, {
      retryAfterSeconds:
        Number.isFinite(seconds) && seconds > 0 ? seconds : null,
    });
  }
  return new Error(`${label} HTTP ${response.status}`);
}
