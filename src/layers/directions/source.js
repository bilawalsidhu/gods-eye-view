import { msg } from '../../i18n/marker.js';

/**
 * Build the route-proxy query from geographic endpoints. `avoid` (road kinds
 * a drive avoids where it can) is sent for a drive only.
 */
export function directionsRequestUrl(mode, a, b, avoid = []) {
  const coords = `${a.lon.toFixed(6)},${a.lat.toFixed(6)};${b.lon.toFixed(6)},${b.lat.toFixed(6)}`;
  const leaveOut =
    mode === 'car' && avoid?.length
      ? `&avoid=${encodeURIComponent(avoid.join(','))}`
      : '';
  return `/api/route?profile=${encodeURIComponent(mode)}&coords=${encodeURIComponent(coords)}&steps=1${leaveOut}`;
}

/** The route-proxy query for the area within `minutes` of `at`. */
export function areaWithinRequestUrl({ mode, at, minutes, avoid = [] }) {
  const query = new URLSearchParams({
    profile: mode,
    coords: `${at.lon.toFixed(6)},${at.lat.toFixed(6)}`,
    minutes: String(minutes),
  });
  if (mode === 'car' && avoid.length) query.set('avoid', avoid.join(','));
  return `/api/route?${query}`;
}

/**
 * Acquire route records using caller-owned transport. `areaWithin`: the
 * caller's `/api/route` answers `minutes=` too, which gives the source
 * `getAreaWithin` and Directions its Area within.
 */
export function createDirectionsSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  areaWithin = false,
} = {}) {
  const ask = async (url, signal) => {
    signal?.throwIfAborted();
    const response = await fetchImpl(url, {
      signal,
      headers: { Accept: 'application/json' },
    });
    // Proxy error pages may not be JSON.
    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      if (response.ok) throw error;
    }
    signal?.throwIfAborted();
    // Failures keep their English message and carry the HTTP status and the
    // server's refusal text, so the layer can show them in the language.
    if (response.status === 429) {
      const refusal =
        typeof payload?.error === 'string' && payload.error
          ? payload.error
          : null;
      throw Object.assign(
        new Error(
          refusal
            ? `${refusal} — try again in a moment`
            : msg('Routing is rate limited — try again in a moment'),
        ),
        { status: 429, refusal },
      );
    }
    // A 5xx body may mislabel an outage as a route refusal.
    if (response.status >= 500 || (!response.ok && !payload?.error))
      throw Object.assign(
        new Error(`Routing unavailable (HTTP ${response.status})`),
        { status: response.status },
      );
    return payload;
  };
  return {
    getRoute: ({ mode, a, b, avoid }, { signal } = {}) =>
      ask(directionsRequestUrl(mode, a, b, avoid), signal),
    ...(areaWithin && {
      getAreaWithin: (request, { signal } = {}) =>
        ask(areaWithinRequestUrl(request), signal),
    }),
  };
}
