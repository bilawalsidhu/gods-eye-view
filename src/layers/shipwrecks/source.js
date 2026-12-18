import { readResponseJsonCapped } from '../../sources/httpBody.js';
import { SHIPWRECK_SOURCES, normalizeShipwreckSnapshot } from './records.js';

const age = (value) => (Number.isFinite(value) && value >= 0 ? value : null);

/** Same-origin source for the proxy's merged shipwreck snapshot. */
export function createShipwrecksSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl('/api/shipwrecks', { signal });
      if (!response.ok)
        throw new Error(`Shipwrecks unavailable (HTTP ${response.status})`);
      const payload = await readResponseJsonCapped(
        response,
        16 * 1024 * 1024,
        signal,
      );
      signal?.throwIfAborted();
      const records = normalizeShipwreckSnapshot(payload);
      if (!records) throw new Error('Malformed shipwrecks response');
      return {
        records,
        fetchedAt: Number.isFinite(payload.fetchedAt)
          ? payload.fetchedAt
          : null,
        stale: payload.stale === true,
        // Changes whenever any source's data does; null from an older proxy.
        version: typeof payload.version === 'string' ? payload.version : null,
        // Each source's age on the proxy's clock (null when unknown).
        ages: Object.fromEntries(
          SHIPWRECK_SOURCES.map((name) => [name, age(payload.ages?.[name])]),
        ),
        maxAgeMs: age(payload.maxAgeMs),
        // A source an older proxy does not name was not asked: not available.
        sources: Object.fromEntries(
          SHIPWRECK_SOURCES.map((name) => [
            name,
            name === 'emodnet' || name === 'wikidata'
              ? payload.sources?.[name] !== false
              : payload.sources?.[name] === true,
          ]),
        ),
      };
    },
  };
}
