import { readResponseJsonCapped } from '../../sources/httpBody.js';

/** Request the joined TFR snapshot through the bounded, same-origin FAA proxy. */
export function createUsTfrSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    /**
     * @returns {Promise<{rows: object[], notFullyShown: number,
     *   stale: boolean, fetchedAt: number}>}
     */
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl('/api/us-tfr', { signal });
      if (!response.ok) throw new Error(`FAA TFR HTTP ${response.status}`);
      const payload = await readResponseJsonCapped(
        response,
        16 * 1024 * 1024,
        signal,
      );
      signal?.throwIfAborted();
      if (
        !Array.isArray(payload?.rows) ||
        !Number.isInteger(payload.notFullyShown) ||
        !Number.isFinite(payload.fetchedAt)
      )
        throw new Error('Malformed TFR snapshot');
      return {
        rows: payload.rows,
        notFullyShown: payload.notFullyShown,
        stale: payload.stale === true,
        fetchedAt: payload.fetchedAt,
      };
    },
  };
}
