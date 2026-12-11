import { readResponseJsonCapped } from '../../sources/httpBody.js';
import { normalizeHistoricSnapshot } from './records.js';

/** Same-origin source for one day of historic storms. */
export function createHistoricWeatherSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    async getSnapshot({ date, end = '', kinds, name = '', signal } = {}) {
      signal?.throwIfAborted();
      const on = Object.entries(kinds || {})
        .filter(([, value]) => value)
        .map(([key]) => key);
      const params = new URLSearchParams({
        date: date || '',
        kinds: on.length ? on.join(',') : 'none',
        name,
      });
      if (end && end !== date) params.set('end', end);
      const response = await fetchImpl(`/api/historic-weather?${params}`, {
        signal,
      });
      if (!response.ok)
        throw new Error(
          `Historic weather unavailable (HTTP ${response.status})`,
        );
      const payload = await readResponseJsonCapped(
        response,
        16 * 1024 * 1024,
        signal,
      );
      signal?.throwIfAborted();
      return normalizeHistoricSnapshot(payload);
    },
  };
}
