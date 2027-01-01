import { readResponseJsonCapped } from '../../sources/httpBody.js';
import { normalizeUfoSnapshot, UFO115_FEED_URL } from './records.js';

/** Runtime CORS source for the UFO115 Evidence Timeline open-attribution JSON feed. */
export function createUfoEncountersSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  feedUrl = UFO115_FEED_URL,
} = {}) {
  return {
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl(feedUrl, {
        signal,
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        throw new Error(
          `UFO / UAP Encounters unavailable (HTTP ${response.status})`,
        );
      }
      const payload = await readResponseJsonCapped(
        response,
        4 * 1024 * 1024,
        signal,
      );
      signal?.throwIfAborted();
      const records = normalizeUfoSnapshot(payload);
      if (!records) {
        throw new Error('Malformed UFO / UAP Encounters response');
      }
      return {
        records,
        fetchedAt: Date.now(),
        generated: typeof payload.generated === 'string' ? payload.generated : null,
        license: typeof payload.license === 'string' ? payload.license : 'CC-BY-4.0',
      };
    },
  };
}
