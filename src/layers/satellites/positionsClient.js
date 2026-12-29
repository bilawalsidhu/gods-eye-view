/**
 * Main-thread side of the satellites' positions worker (positionsWorker.js):
 * one lazily started worker holding the catalog's satrecs, sent again when
 * the catalog changes, and the latest answer it gave. One request is in
 * flight at a time. When the answer arrives the layer's records revision
 * moves (`state._nearbyRevision`) and its panel handle is told, so a reader
 * of the records reads them again.
 *
 * A catalog that grows under one revision (the dense load adds its entries
 * in chunks and moves the revision at the end) is sent again at most once
 * per RESEND_MS; between sends the layer's readers are told to read again
 * once the wait is over, so the answer catches up when the growth stops.
 */
import {
  POSITION_FOUND,
  POSITION_NONE,
  POSITION_NOT_ASKED,
  packSatrecs,
} from './sgp4Geodetic.js';

/** The least time between two sends of one catalog that only grew. */
const RESEND_MS = 1000;

// Vite hosts bundle the worker with its satellite.js imports.
const defaultWorker = () =>
  typeof Worker === 'function'
    ? new Worker(new URL('./positionsWorker.js', import.meta.url), {
        type: 'module',
      })
    : null;

/**
 * @param {object} options
 * @param {object} options.state The layer's state.
 * @param {() => ?Worker} [options.createWorker] Null where there is none.
 */
export function createPositionsClient({ state, createWorker = defaultWorker }) {
  let worker = null;
  let failed = false;
  /**
   * The catalog the worker holds: `{key, catalog, revision, size, ids,
   * index, sentAtMs}`.
   */
  let sent = null;
  /** The timer that has the readers read again after a held resend. */
  let recheck = null;
  let nextKey = 1;
  let nextId = 1;
  let pendingId = null;
  let latest = null;

  /** The layer's readers read the records again. */
  function notify() {
    state._nearbyRevision = (state._nearbyRevision ?? 0) + 1;
    state._panel?.invalidate?.();
  }

  function discard() {
    if (recheck !== null) clearTimeout(recheck);
    recheck = null;
    const current = worker;
    worker = null;
    sent = null;
    pendingId = null;
    if (!current) return;
    current.onmessage = null;
    current.onerror = null;
    current.onmessageerror = null;
    current.terminate?.();
  }

  /**
   * The worker is gone for good: readers read on the main thread from now on
   * (`available()` is false), and none starts again.
   * @param {boolean} [tell] Have the readers read again (an asynchronous
   *   failure, after a read that found the worker running).
   */
  function fail(tell = false) {
    if (failed) return;
    failed = true;
    latest = null;
    discard();
    if (tell) notify();
  }

  function ensureWorker() {
    if (worker || failed) return worker;
    let created = null;
    try {
      created = createWorker();
    } catch {
      created = null;
    }
    if (!created) {
      failed = true;
      return null;
    }
    worker = created;
    created.onmessage = (event) => {
      if (worker === created) receive(event?.data);
    };
    created.onerror = () => {
      if (worker === created) fail(true);
    };
    created.onmessageerror = created.onerror;
    return created;
  }

  /**
   * Whether the catalog the worker holds is the layer's, grown since it was
   * sent less than RESEND_MS ago: sending it again now is held back.
   */
  function resendHeld() {
    return (
      sent !== null &&
      sent.catalog === state._catalog &&
      sent.revision === state._catalogRevision &&
      sent.size !== state._catalog.size &&
      Date.now() - sent.sentAtMs < RESEND_MS
    );
  }

  /** Have the readers read again once a held resend may go. */
  function recheckLater() {
    if (recheck !== null) return;
    const wait = Math.max(0, sent.sentAtMs + RESEND_MS - Date.now());
    recheck = setTimeout(() => {
      recheck = null;
      if (worker && !failed) notify();
    }, wait);
  }

  function catalogIsSent() {
    return (
      sent !== null &&
      sent.catalog === state._catalog &&
      sent.revision === state._catalogRevision &&
      sent.size === state._catalog.size
    );
  }

  function sendCatalog() {
    const ids = [];
    const satrecs = [];
    for (const [noradId, sat] of state._catalog) {
      ids.push(noradId);
      satrecs.push(sat?.satrec ?? null);
    }
    const packed = packSatrecs(satrecs);
    const key = nextKey++;
    worker.postMessage({ type: 'catalog', key, packed }, [
      packed.numbers.buffer,
      packed.present.buffer,
    ]);
    sent = {
      key,
      catalog: state._catalog,
      revision: state._catalogRevision,
      size: state._catalog.size,
      ids,
      index: new Map(ids.map((noradId, i) => [noradId, i])),
      sentAtMs: Date.now(),
    };
  }

  function receive(data) {
    if (!data || data.id !== pendingId) return;
    pendingId = null;
    const asked = sent;
    if (!data.ok) {
      // The worker lost the catalog it was just sent: it cannot be trusted
      // to keep the next one.
      fail(true);
      return;
    }
    if (asked?.key !== data.key) {
      // The worker held another catalog; the next read asks again.
      sent = null;
      return;
    }
    latest = {
      atMs: data.atMs,
      receivedAtMs: Date.now(),
      key: data.key,
      index: asked.index,
      status: data.status,
      lat: data.lat,
      lon: data.lon,
      altitudeM: data.altitudeM,
      speedMps: data.speedMps,
    };
    notify();
  }

  return {
    /** Whether a worker can answer (false where none can start). */
    available() {
      return !failed;
    },

    /** The latest answer, or null. */
    latest() {
      return latest;
    },

    /** Whether an answer is for the catalog the layer holds now. */
    isCurrent(answer) {
      return Boolean(answer) && catalogIsSent() && answer.key === sent.key;
    },

    /** Whether a request is waiting for its answer. */
    pending() {
      return pendingId !== null;
    },

    /**
     * Ask for the positions of the satellites `select` keeps, at `atMs`.
     * Sends the catalog first when it changed. Nothing while a request is in
     * flight, or where no worker starts; nothing either while the catalog
     * only grew since a send less than RESEND_MS ago, when the readers are
     * told to read again once it may be sent.
     * @param {number} atMs Epoch milliseconds.
     * @param {(noradId: number, sat: object) => boolean} select
     */
    request(atMs, select) {
      if (pendingId !== null || !ensureWorker()) return;
      if (resendHeld()) {
        recheckLater();
        return;
      }
      try {
        if (!catalogIsSent()) sendCatalog();
        const indices = [];
        sent.ids.forEach((noradId, i) => {
          const sat = state._catalog.get(noradId);
          if (sat?.satrec && select(noradId, sat)) indices.push(i);
        });
        const id = nextId++;
        const asked = Uint32Array.from(indices);
        worker.postMessage(
          { type: 'propagate', id, key: sent.key, atMs, indices: asked },
          [asked.buffer],
        );
        pendingId = id;
      } catch {
        fail();
      }
    },

    /** Stop the worker and forget its answer (layer off or gone). */
    close() {
      latest = null;
      discard();
    },
  };
}

/**
 * Where a satellite's position is in an answer's arrays (`lat`, `lon`,
 * `altitudeM`, `speedMps`, which hold what `propagatePosition` gives): its
 * index; -1 when SGP4 had none; undefined when the answer did not ask for it.
 * @param {object} answer From the client's `latest()`.
 * @param {number} noradId
 * @returns {number|undefined}
 */
export function answerIndex(answer, noradId) {
  const i = answer.index.get(noradId);
  const status = i === undefined ? POSITION_NOT_ASKED : answer.status[i];
  if (status === POSITION_NONE) return -1;
  if (status !== POSITION_FOUND) return undefined;
  return i;
}
