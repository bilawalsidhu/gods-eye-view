import { readResponseJsonCapped } from '../../sources/httpBody.js';

/** Request one country's drone zones through the bounded, same-origin proxy. */
export function createDroneZonesSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    /**
     * @param {{country: string, signal?: AbortSignal}} options `country` is
     *   the id of one of `DRONE_ZONE_COUNTRIES`.
     * @returns {Promise<{rows: object[], notShown: number, version: string,
     *   stale: boolean, fetchedAt: number}>}
     */
    async getSnapshot({ country, signal }) {
      signal?.throwIfAborted();
      const response = await fetchImpl(
        `/api/drone-zones/${encodeURIComponent(country)}`,
        { signal },
      );
      if (!response.ok) throw new Error(`Drone zones HTTP ${response.status}`);
      const payload = await readResponseJsonCapped(
        response,
        16 * 1024 * 1024,
        signal,
      );
      signal?.throwIfAborted();
      if (
        !Array.isArray(payload?.rows) ||
        !Number.isInteger(payload.notShown) ||
        !Number.isFinite(payload.fetchedAt) ||
        typeof payload.version !== 'string'
      )
        throw new Error('Malformed drone zone snapshot');
      return {
        rows: payload.rows,
        notShown: payload.notShown,
        version: payload.version,
        stale: response.headers.get('X-Data-Stale') === 'true',
        fetchedAt: payload.fetchedAt,
      };
    },
  };
}
