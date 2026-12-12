/**
 * Cloud over the box for Recent Imagery's 10 m days: one measurement per
 * day (see sclCloud.js), queued by priority (a lower number first, then the
 * order asked) and run a few at a time. Results hold for one box; the layer
 * resets the loader when the box changes.
 */

const UNKNOWN = Object.freeze({
  status: 'unknown',
  cloudPct: null,
  snowPct: null,
});

/**
 * @param {{ measure: (candidate: object, box: object, options: { signal: AbortSignal }) => Promise<{ cloudPct: number | null, snowPct: number | null, validPx: number }>, maxInFlight?: number }} options
 */
export function createSiteCloudLoader({ measure, maxInFlight = 2 }) {
  const limit = Math.max(1, Math.trunc(maxInFlight) || 1);
  /** key → { candidate, box, priority, order, status, cloudPct, snowPct, controller } */
  const entries = new Map();
  const listeners = new Set();
  let inFlight = 0;
  let order = 0;
  let generation = 0;
  let destroyed = false;

  function notify(key) {
    for (const listener of [...listeners]) {
      try {
        listener(key);
      } catch (error) {
        console.warn('[Data:RecentImagery] site cloud listener failed:', error);
      }
    }
  }

  function next() {
    let best = null;
    for (const entry of entries.values())
      if (
        entry.status === 'queued' &&
        (!best ||
          entry.priority < best.priority ||
          (entry.priority === best.priority && entry.order < best.order))
      )
        best = entry;
    return best;
  }

  function pump() {
    while (!destroyed && inFlight < limit) {
      const entry = next();
      if (!entry) return;
      run(entry);
    }
  }

  function run(entry) {
    const own = generation;
    const controller = new AbortController();
    entry.controller = controller;
    entry.status = 'loading';
    inFlight += 1;
    let promise;
    try {
      promise = Promise.resolve(
        measure(entry.candidate, entry.box, { signal: controller.signal }),
      );
    } catch (error) {
      promise = Promise.reject(error);
    }
    promise
      .then(
        (result) => {
          if (own !== generation) return;
          const cloudPct = Number.isFinite(result?.cloudPct)
            ? result.cloudPct
            : null;
          entry.status = cloudPct === null ? 'none' : 'measured';
          entry.cloudPct = cloudPct;
          entry.snowPct = Number.isFinite(result?.snowPct)
            ? result.snowPct
            : null;
          entry.mask = cloudPct === null ? null : (result.mask ?? null);
        },
        () => {
          if (own !== generation) return;
          // Not retried: a mask that failed once is read by the tile figure.
          entry.status = 'error';
        },
      )
      .finally(() => {
        if (own !== generation) return;
        inFlight -= 1;
        entry.controller = null;
        notify(entry.candidate.key);
        pump();
      });
  }

  return {
    /**
     * The day's measurement state; `none` is measured without a valid point.
     * A measured day also carries the grid of cloud cells it was counted
     * from (`mask`, see cloudMask) when the worker sent one.
     */
    get(key) {
      const entry = entries.get(key);
      if (!entry || entry.status === 'queued') return UNKNOWN;
      return {
        status: entry.status,
        cloudPct: entry.cloudPct ?? null,
        snowPct: entry.snowPct ?? null,
        ...(entry.mask && { mask: entry.mask }),
      };
    },
    /** Queue a day; one queued already moves up to the lower number. */
    request(candidate, box, priority = 1) {
      if (destroyed || !candidate?.key) return;
      const entry = entries.get(candidate.key);
      if (entry) {
        if (entry.status === 'queued')
          entry.priority = Math.min(entry.priority, priority);
      } else
        entries.set(candidate.key, {
          candidate,
          box,
          priority,
          order: ++order,
          status: 'queued',
          cloudPct: null,
          snowPct: null,
          controller: null,
        });
      pump();
    },
    /** Queued days outside `keys` leave the queue; running ones finish. */
    retain(keys) {
      for (const [key, entry] of entries)
        if (entry.status === 'queued' && !keys.has(key)) entries.delete(key);
    },
    /** Abort every measurement and forget every result (a new box). */
    reset() {
      generation += 1;
      for (const entry of entries.values()) entry.controller?.abort();
      entries.clear();
      inFlight = 0;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {
      destroyed = true;
      this.reset();
      listeners.clear();
    },
  };
}
