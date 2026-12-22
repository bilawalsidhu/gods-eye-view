/**
 * The satellites' positions worker: it holds the catalog's satrecs and, when
 * asked, propagates some of them to one time, off the main thread.
 *
 * Requests:
 * - `{type: 'catalog', key, packed}`: the satrecs in catalog order
 *   (sgp4Geodetic.js `packSatrecs`), kept until the next catalog.
 * - `{type: 'propagate', id, key, atMs, indices}`: propagate the satrecs at
 *   `indices` (a Uint32Array of catalog positions) to `atMs`.
 *
 * Replies to a propagate: `{id, key, atMs, ok: true, status, lat, lon,
 * altitudeM, speedMps}`, each array one entry per catalog position
 * (`status` from sgp4Geodetic.js: not asked, found, none); or
 * `{id, key, ok: false}` when it holds no catalog under that key.
 */
import {
  POSITION_FOUND,
  POSITION_NONE,
  geodeticState,
  unpackSatrecs,
} from './sgp4Geodetic.js';

/**
 * @param {{post: (message: object, transfer?: Transferable[]) => void}} port
 * @returns {{handle: (message: object) => void}}
 */
export function createPositionsHandler({ post }) {
  let key = null;
  let satrecs = [];

  function propagateAt({ id, key: asked, atMs, indices }) {
    if (asked !== key) {
      post({ id, key: asked, ok: false });
      return;
    }
    const count = satrecs.length;
    const status = new Uint8Array(count);
    const lat = new Float64Array(count).fill(NaN);
    const lon = new Float64Array(count).fill(NaN);
    const altitudeM = new Float64Array(count).fill(NaN);
    const speedMps = new Float64Array(count).fill(NaN);
    const date = new Date(atMs);
    for (const i of indices) {
      const satrec = satrecs[i];
      if (!satrec) continue;
      let state = null;
      try {
        state = geodeticState(satrec, date);
      } catch {
        state = null;
      }
      if (!state) {
        status[i] = POSITION_NONE;
        continue;
      }
      status[i] = POSITION_FOUND;
      lat[i] = state.latitude;
      lon[i] = state.longitude;
      altitudeM[i] = state.altitude;
      // No speed stays NaN; the reader turns it back into null.
      if (state.speedMps !== null) speedMps[i] = state.speedMps;
    }
    post({ id, key, atMs, ok: true, status, lat, lon, altitudeM, speedMps }, [
      status.buffer,
      lat.buffer,
      lon.buffer,
      altitudeM.buffer,
      speedMps.buffer,
    ]);
  }

  return {
    handle(message) {
      if (message?.type === 'catalog') {
        key = message.key;
        satrecs = unpackSatrecs(message.packed);
      } else if (message?.type === 'propagate') {
        propagateAt(message);
      }
    },
  };
}

if (
  typeof WorkerGlobalScope !== 'undefined' &&
  globalThis instanceof WorkerGlobalScope
) {
  const handler = createPositionsHandler({
    post: (message, transfer) => globalThis.postMessage(message, transfer),
  });
  globalThis.onmessage = (event) => handler.handle(event.data);
}
