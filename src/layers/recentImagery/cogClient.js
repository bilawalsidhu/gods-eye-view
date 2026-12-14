/**
 * Main-thread client of the COG worker (`cogWorker.js`): one lazily started
 * worker; every call is a request answered by id.
 */

const abortError = () =>
  new DOMException('The request was aborted', 'AbortError');

// Vite hosts use ES workers or inline dynamic imports for the GeoTIFF decoders.
const defaultWorker = () =>
  new Worker(new URL('./cogWorker.js', import.meta.url), { type: 'module' });

/**
 * @param {object} [options]
 * @param {() => Worker} [options.createWorker]
 * @returns {{ tile: Function, thumbnail: Function, cloud: Function,
 *   exportImage: Function, close: Function, destroy: Function }} each request
 *   `(req, signal?)` resolves `{ bytes: ArrayBuffer | null, drawn: boolean }`,
 *   and `cloud` also `result`; a `tile` request may carry a `bands` preset as
 *   `display: { bands, op, ramp? }` (see cogWorker.js)
 */
export function createCogClient({ createWorker = defaultWorker } = {}) {
  let worker = null;
  let destroyed = false;
  let nextId = 1;
  /** id → { resolve, reject, release } */
  const pending = new Map();

  const settle = (id) => {
    const entry = pending.get(id);
    if (!entry) return null;
    pending.delete(id);
    entry.release();
    return entry;
  };

  const rejectAll = (error) => {
    for (const id of [...pending.keys()]) settle(id).reject(error);
  };

  const discard = () => {
    const current = worker;
    worker = null;
    if (!current) return;
    current.onmessage = null;
    current.onerror = null;
    current.terminate();
  };

  const ensureWorker = () => {
    if (worker) return worker;
    const created = createWorker();
    created.onmessage = (event) => {
      if (worker !== created) return;
      const data = event?.data;
      const entry = settle(data?.id);
      if (!entry) return;
      if (data.ok) {
        const { bytes = null, drawn = false, result } = data;
        entry.resolve({ bytes, drawn, ...(result && { result }) });
      } else if (data.cancelled) entry.reject(abortError());
      else entry.reject(new Error(data.error || 'COG worker request failed'));
    };
    created.onerror = (event) => {
      if (worker !== created) return;
      // A worker that failed (for example its module did not load) is
      // replaced on the next request.
      discard();
      rejectAll(
        new Error(`COG worker failed: ${event?.message || 'unknown error'}`),
      );
    };
    worker = created;
    return created;
  };

  const request = (type, req, signal) => {
    if (destroyed) return Promise.reject(new Error('COG client destroyed'));
    if (signal?.aborted) return Promise.reject(abortError());
    let target;
    try {
      target = ensureWorker();
    } catch (error) {
      return Promise.reject(error);
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (!settle(id)) return;
        if (worker === target) target.postMessage({ id, type: 'cancel' });
        reject(abortError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      pending.set(id, {
        resolve,
        reject,
        release: () => signal?.removeEventListener('abort', onAbort),
      });
      try {
        target.postMessage({ ...req, id, type });
      } catch (error) {
        settle(id).reject(error);
      }
    });
  };

  return {
    tile: (req, signal) => request('tile', req, signal),
    thumbnail: (req, signal) => request('thumbnail', req, signal),
    /** Cloud over the box from the day's SCL files: resolves `{ result: { cloudPct, snowPct, validPx, mask } }`. */
    cloud: (req, signal) => request('cloud', req, signal),
    /** The box at native 10 m, up to about 4,000 px a side (see exportGeometry), with its credit footer, as PNG bytes. */
    exportImage: (req, signal) => request('export', req, signal),
    /** Stops the worker and aborts pending calls. A later call starts a new worker. */
    close() {
      discard();
      rejectAll(abortError());
    },
    /** Stops the worker; pending and later calls reject. */
    destroy() {
      destroyed = true;
      discard();
      rejectAll(new Error('COG client destroyed'));
    },
  };
}
