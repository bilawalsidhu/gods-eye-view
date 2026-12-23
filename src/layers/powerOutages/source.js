import { normalizeOutageSnapshot } from './records.js';
/** The fixed nationwide export, without county outlines. */
export const OUTAGE_URL =
  'https://ornl.opendatasoft.com/api/explore/v2.1/catalog/datasets/odin-real-time-outages-county/exports/json?' +
  new URLSearchParams({
    select:
      'communitydescriptor,metersaffected,name,county,state,centroid,reportedstarttime,cause',
    limit: '-1',
  });

/** Request and validate county power outages from ORNL ODIN. */
export function createOdinOutageSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl(OUTAGE_URL, { signal });
      if (!response.ok) throw new Error(`ODIN HTTP ${response.status}`);
      const payload = await response.json();
      signal?.throwIfAborted();
      const rows = normalizeOutageSnapshot(payload);
      if (!rows) throw new Error('Malformed ODIN response');
      return rows;
    },
  };
}
