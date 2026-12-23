import { normalizeVolcanoSnapshot } from './records.js';
const API = 'https://volcanoes.usgs.gov/hans-public/api/volcano';
const CATALOGUE_URL = `${API}/getUSVolcanoes`;
const MONITORED_URL = `${API}/getMonitoredVolcanoes`;

/** Request and validate the USGS volcano catalogue and its current notices. */
export function createUsgsVolcanoSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  async function read(url, signal) {
    const response = await fetchImpl(url, { signal });
    if (!response.ok) throw new Error(`USGS HTTP ${response.status}`);
    return response.json();
  }
  return {
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      const [catalogue, monitored] = await Promise.all([
        read(CATALOGUE_URL, signal),
        read(MONITORED_URL, signal),
      ]);
      signal?.throwIfAborted();
      const rows = normalizeVolcanoSnapshot(catalogue, monitored);
      if (!rows) throw new Error('Malformed USGS response');
      return rows;
    },
  };
}
