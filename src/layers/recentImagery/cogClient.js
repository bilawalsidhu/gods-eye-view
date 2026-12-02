/**
 * Main-thread client of the COG worker (`cogWorker.js`): one lazily started
 * worker; every call is a request answered by id.
 */

const abortError = () =>
  new DOMException('The request was aborted', 'AbortError');

const defaultWorker = () =>
  new Worker(new URL('./cogWorker.js', import.meta.url), { type: 'module' });

/**
 * @param {object} [options]
 * @param {() => Worker} [options.createWorker]
 * @returns {{
 *   tile: (req: object, signal?: AbortSignal) => Promise<{ bytes: ArrayBuffer | null, drawn: boolean }>,
 *   thumbnail: (req: object, signal?: AbortSignal) => Promise<{ bytes: ArrayBuffer | null, drawn: boolean }>,
 *   exportImage: (req: object, signal?: AbortSignal) => Promise<{ bytes: ArrayBuffer | null, drawn: boolean, metresPerPixel?: number }>,
 *   destroy: () => void,
 * }}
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
    try {
      current.terminate();
    } catch {
      /* already gone */
    }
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
        const { bytes = null, drawn = false, metresPerPixel } = data;
        entry.resolve(
          metresPerPixel === undefined
            ? { bytes, drawn }
            : { bytes, drawn, metresPerPixel },
        );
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
    const target = ensureWorker();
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
      target.postMessage({ ...req, id, type });
    });
  };

  return {
    /** One 256 px Web Mercator tile as PNG bytes; null bytes when empty. */
    tile: (req, signal) => request('tile', req, signal),
    /** A thumbnail of a box as PNG bytes. */
    thumbnail: (req, signal) => request('thumbnail', req, signal),
    /** A full-resolution image of a box as PNG bytes. */
    exportImage: (req, signal) => request('export', req, signal),
    /** Stops the worker; pending and later calls reject. */
    destroy() {
      destroyed = true;
      discard();
      rejectAll(new Error('COG client destroyed'));
    },
  };
}
