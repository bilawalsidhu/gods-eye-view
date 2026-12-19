import { normalizeLiveTvCatalog } from './catalog.js';

export const LIVE_TV_CATALOG_ENDPOINT = '/api/live-tv/catalog';

/** Fetch the server-joined iptv-org catalog; stream playback is browser-direct. */
export function createLiveTvSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    async getCatalog({ signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl(LIVE_TV_CATALOG_ENDPOINT, { signal });
      if (!response.ok)
        throw new Error(`Live TV catalog returned ${response.status}`);
      const catalog = normalizeLiveTvCatalog(await response.json());
      signal?.throwIfAborted();
      return catalog;
    },
  };
}
