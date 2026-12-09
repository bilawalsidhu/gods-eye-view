import { fetchProxyRows } from '../../sources/proxyRows.js';

/** Request a normalized snapshot through the bounded, same-origin FAA proxy. */
export function createDroneAirspaceSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    /** The zone rows with staleness (fetchProxyRows). */
    getSnapshot: ({ signal } = {}) =>
      fetchProxyRows(fetchImpl, '/api/drone-airspace', {
        upstream: 'FAA SUA',
        malformed: 'Malformed drone airspace snapshot',
        signal,
      }),
  };
}
