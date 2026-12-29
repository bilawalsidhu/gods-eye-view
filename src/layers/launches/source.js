// A portable export (package.json): no i18n here. Failures stay English data;
// the Layers panel shows them translated.
const msg = (text) => text;

/** Read launch records and their optional active-orbit catalog with explicit cancellation. */
export function createLaunchSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  async function readLaunches(path, signal) {
    signal?.throwIfAborted();
    const response = await fetchImpl(path, { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    signal?.throwIfAborted();
    if (!Array.isArray(payload) && !Array.isArray(payload?.results))
      throw new Error(msg('Malformed launch snapshot'));
    return {
      payload,
      stale: response.headers?.get?.('x-gev-cache') === 'STALE-ERROR',
    };
  }
  /** The launch payload, and whether the proxy served it from a stale cache. */
  const getLaunchSnapshot = ({ signal } = {}) =>
    readLaunches('/api/launches', signal);
  return {
    getLaunchSnapshot,
    /** The same for the launches planned for the next 30 days. */
    getUpcomingSnapshot: ({ signal } = {}) =>
      readLaunches('/api/launches/upcoming', signal),
    async getLaunches(options) {
      return (await getLaunchSnapshot(options)).payload;
    },
    async getActiveTle({ signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl('/api/celestrak/active', { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      signal?.throwIfAborted();
      return text;
    },
  };
}
