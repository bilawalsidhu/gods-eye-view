/**
 * In-memory cache of fetched blobs, keyed by URL, for this page session.
 *
 * - finished blobs are kept LRU, up to `max` entries (compressed JPEG/PNG,
 *   ~15 KB each for Esri, so 2000 ≈ 30 MB);
 * - a URL already in flight is shared: tiles that need the same source image
 *   at once (neighbours overlap) wait on one request;
 * - the shared request is aborted only when every caller has aborted.
 *
 * Nothing is persisted: Esri's terms and Google's forbid offline caching, and
 * the browser's HTTP cache already keeps them on disk for `max-age` (1 day).
 */
export function createBlobCache({ load, max = 2000 }) {
  const done = new Map(); // url → Blob, oldest first
  const pending = new Map(); // url → { promise, ctrl, users }
  const stats = { hits: 0, shared: 0, misses: 0 };

  function remember(url, blob) {
    done.set(url, blob);
    if (done.size > max) done.delete(done.keys().next().value);
  }

  function get(url, signal) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (done.has(url)) {
      const blob = done.get(url);
      done.delete(url); // refresh its LRU position
      done.set(url, blob);
      stats.hits++;
      return Promise.resolve(blob);
    }
    let entry = pending.get(url);
    if (entry) stats.shared++;
    else {
      stats.misses++;
      const ctrl = new AbortController();
      entry = { ctrl, users: 0 };
      entry.promise = load(url, ctrl.signal).then((blob) => {
        remember(url, blob);
        return blob;
      });
      entry.promise
        .catch(() => {}) // callers see the error; this copy only must not go unhandled
        .finally(() => pending.get(url) === entry && pending.delete(url));
      pending.set(url, entry);
    }
    entry.users++;
    return new Promise((resolve, reject) => {
      let settled = false;
      const leave = () => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        leave();
        if (--entry.users === 0) {
          pending.get(url) === entry && pending.delete(url); // a later caller starts afresh
          entry.ctrl.abort();
        }
        reject(signal.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        (b) => (settled ? undefined : (leave(), resolve(b))),
        (e) => (settled ? undefined : (leave(), reject(e))),
      );
    });
  }

  return {
    get,
    stats,
    get size() {
      return done.size;
    },
  };
}
