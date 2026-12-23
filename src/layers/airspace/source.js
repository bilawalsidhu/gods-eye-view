import { readResponseJsonCapped } from '../../sources/httpBody.js';
import { normalizeAirspaceSnapshot } from './records.js';

/** Request a validated TFR snapshot through the bounded, same-origin route. */
export function createFaaAirspaceSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl('/api/airspace', { signal });
      if (!response.ok) throw new Error(`Airspace HTTP ${response.status}`);
      const payload = await readResponseJsonCapped(
        response,
        16 * 1024 * 1024,
        signal,
      );
      signal?.throwIfAborted();
      const rows = normalizeAirspaceSnapshot(payload);
      if (!rows) throw new Error('Malformed airspace snapshot');
      return rows;
    },
  };
}
