import { readResponseJsonCapped } from '../../sources/httpBody.js';
import { normalizeTsunamiSnapshot } from './records.js';

/** Request validated tsunami bulletins through the bounded, same-origin route. */
export function createTsunamiSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl('/api/tsunami', { signal });
      if (!response.ok) throw new Error(`Tsunami HTTP ${response.status}`);
      const payload = await readResponseJsonCapped(
        response,
        2 * 1024 * 1024,
        signal,
      );
      signal?.throwIfAborted();
      const rows = normalizeTsunamiSnapshot(payload);
      if (!rows) throw new Error('Malformed tsunami snapshot');
      return rows;
    },
  };
}
