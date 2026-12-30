import { normalizeEarthquakeSnapshot } from './records.js';
const FEEDS = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/';
const DAY_MS = 86_400_000;
/** The smallest feed that covers these days. */
const feedFor = (days) =>
  days <= 1
    ? 'all_day.geojson'
    : days <= 7
      ? '2.5_week.geojson'
      : '2.5_month.geojson';
/**
 * Request and validate a complete USGS snapshot before it can replace displayed
 * events: the last 24 hours, or the last `days` (at most 30, the longest feed USGS
 * publishes).
 */
export function createUsgsEarthquakeSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = Date.now,
} = {}) {
  return {
    async getSnapshot({ signal, days = 1 } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl(FEEDS + feedFor(days), { signal });
      if (!response.ok) throw new Error(`USGS HTTP ${response.status}`);
      const payload = await response.json();
      signal?.throwIfAborted();
      const rows = normalizeEarthquakeSnapshot(payload);
      if (!rows) throw new Error('Malformed USGS response');
      if (days <= 1) return rows;
      const since = now() - days * DAY_MS;
      return rows.filter((row) => row.time !== null && row.time >= since);
    },
  };
}
