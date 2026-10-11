import { AIR_QUALITY_MAX_POINTS, normalizeAirQuality } from './records.js';
const API_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
// The model publishes hourly; a point is not asked for again within this time.
const TTL_MS = 30 * 60_000;
const CACHE_LIMIT = 600;

/** Request modelled current air quality for a set of points from Open-Meteo. */
export function createOpenMeteoAirQualitySource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
} = {}) {
  /** @type {Map<string, {row: object, at: number}>} */
  const cache = new Map();
  return {
    /**
     * @param {{points: Array<{lat: number, lon: number}>, signal?: AbortSignal}} request
     * @returns {Promise<Array<object>>} One row per point, in request order.
     */
    async getPoints({ points, signal } = {}) {
      signal?.throwIfAborted();
      if (!Array.isArray(points) || points.length > AIR_QUALITY_MAX_POINTS)
        throw new RangeError('Too many air quality points');
      const key = ({ lat, lon }) => `${lat},${lon}`;
      const at = now();
      const missing = points.filter((point) => {
        const hit = cache.get(key(point));
        return !hit || at - hit.at >= TTL_MS;
      });
      if (missing.length) {
        const url = `${API_URL}?${new URLSearchParams({
          latitude: missing.map(({ lat }) => lat).join(','),
          longitude: missing.map(({ lon }) => lon).join(','),
          current: 'us_aqi,pm2_5,pm10,ozone',
          timeformat: 'unixtime',
        })}`;
        const response = await fetchImpl(url, { signal });
        if (!response.ok) throw new Error(`Open-Meteo HTTP ${response.status}`);
        const payload = await response.json();
        signal?.throwIfAborted();
        const rows = normalizeAirQuality(payload, missing);
        if (!rows) throw new Error('Malformed Open-Meteo response');
        for (const row of rows) {
          cache.delete(row.stableId);
          cache.set(row.stableId, { row, at });
        }
        while (cache.size > CACHE_LIMIT)
          cache.delete(cache.keys().next().value);
      }
      return points.map((point) => cache.get(key(point))?.row).filter(Boolean);
    },
  };
}
