import { ERROR_BACKOFF_INTERVAL, isSimulated } from './recordPolicy.js';

// Marks English the Layers panel translates when it shows the error. Kept
// local: this module stays free of browser globals (package boundaries).
const msg = (text) => text;

/** A stale snapshot's age, or a note when its time is unknown; null when fresh. */
function snapshotAgeError(snapshot) {
  if (!(snapshot.stale || snapshot.freshness === 'unknown')) return null;
  // i18n-ignore: English data; the panel shows it through FEED_ERROR_PATTERNS (ui/statusText.js)
  return snapshot.ageMs == null
    ? msg('Source snapshot time unavailable')
    : `Source snapshot ${Math.max(2, Math.round(snapshot.ageMs / 60_000))} min old`;
}

/** A live poll that a later-started one, already applied, replaced. */
const SUPERSEDED = Symbol('superseded');

/** Own acquisition, cancellation, freshness and backoff independently of rendering. */
export function createIngestion({
  feed,
  getQuery = () => ({}),
  applySnapshot,
  setSourceLabel,
  applyPendingTrackingRestore,
  followsClock = () => false,
  timedAnswer = () => true,
  label = 'Flights',
  staleError = snapshotAgeError,
}) {
  const methods = {
    async update(viewer, { signal = null } = {}) {
      // Following the world clock, the layer shows the snapshots loadAt
      // applies; polling the live feed would put the live edge among them.
      if (followsClock()) return;
      await acquire(viewer, { signal });
    },

    /**
     * Poll the live feed now, as `update` does, and say whether that drew
     * the layer: true once this poll, or a later one, is applied; false when
     * nothing was polled (the feed is backing off, or the layer follows the
     * clock), the poll failed or it was dropped.
     * @param {object} [viewer]
     * @returns {Promise<boolean>}
     */
    async refill(viewer) {
      if (followsClock()) return false;
      try {
        const result = await acquire(viewer, {});
        return result === true || result === SUPERSEDED;
      } catch {
        return false;
      }
    },

    /**
     * Back at live from another time: poll at once, and let this live
     * snapshot stand in for every contact. Those it has keep their
     * icon and model and move on from where they are drawn; those it lacks
     * go. Resolves true once it is applied, else false (nothing to poll yet,
     * or the poll failed); rejects with an AbortError when it was dropped.
     * @param {object} [viewer]
     * @returns {Promise<boolean>}
     */
    async resumeLive(viewer) {
      return (await acquire(viewer, { handover: true })) === true;
    },

    /**
     * Apply the source's snapshot at world time `atMs` (its timeline says it
     * can answer one), in place of every contact when `replace`. Resolves
     * whether it was applied: `{ reachMs }`, the newest fix its records
     * carry, when they carry fixes; else true, or false when it was not.
     * @param {number} atMs
     * @param {{signal?: AbortSignal|null, replace?: boolean, viewer?: object,
     *   applying?: () => void}} [options] `applying` is called just before
     *   the snapshot's rows replace the drawn ones (snapshotTimeline).
     * @returns {Promise<boolean|{reachMs: number}>}
     */
    async loadAt(
      atMs,
      { signal = null, replace = false, viewer = null, applying = null } = {},
    ) {
      // Whatever polls or loads for another time no longer applies.
      if (replace) abortActiveUpdates();
      return acquire(viewer, { signal, atMs, replace, applying });
    },
  };

  async function acquire(
    viewer,
    { signal = null, atMs, replace = false, handover = false, applying = null },
  ) {
    const nowMs = Date.now();
    const timed = atMs !== undefined;
    const trackingRefreshEpoch = ++feed._trackingRefreshEpoch;
    feed._lastTrackingRefreshOutcome = {
      epoch: trackingRefreshEpoch,
      status: 'source-unavailable',
      ids: new Set(),
      source: feed._lastSource,
      coverage: feed._lastCoverage,
    };
    if (!timed && feed._retryAt && nowMs < feed._retryAt) {
      feed._backoff = true;
      return false;
    }

    const resourceController = new AbortController();
    feed._activeUpdateControllers.add(resourceController);
    const updateSignal = signal
      ? AbortSignal.any([signal, resourceController.signal])
      : resourceController.signal;
    const seq = timed ? 0 : ++feed._acquireSeq;
    // A live poll that a later-started one has already applied over is dropped.
    const superseded = () => !timed && !handover && seq < feed._appliedSeq;
    try {
      updateSignal.throwIfAborted();
      const query = timed ? { ...getQuery(viewer), atMs } : getQuery(viewer);
      const snapshot = await feed._source.getSnapshot(query, {
        signal: updateSignal,
      });
      updateSignal.throwIfAborted();
      // The clock left the live edge while this poll was out.
      if (!timed && followsClock()) return;
      if (superseded()) return SUPERSEDED;
      feed._lastStatus = snapshot.status ?? 200;
      const sourceEpochMs = snapshot.observedAtMs;
      feed._backoff = snapshot.stale || snapshot.freshness === 'unknown';
      feed._retryAt = 0;
      feed._lastError = staleError(snapshot);
      feed._lastSource = snapshot.source;
      feed._lastCoverage = snapshot.coverage;
      setSourceLabel(feed._lastSource);
      if (timed) applying?.();
      const accepted = timed
        ? applySnapshot(snapshot, viewer, { replace })
        : handover
          ? applySnapshot(snapshot, viewer, { handover: true })
          : applySnapshot(snapshot, viewer);
      // Mirror the request (lat/lon to 4 decimals, standalone.js) and the
      // server's 0.25° snap of the ADS-B fallback anchor (opensky.js
      // fetchAdsbLolPointFallback). Read the request, not the camera, which
      // may have moved since. nm to km.
      const regional = /^(\d+)nm regional fallback$/.exec(snapshot.coverage);
      feed._loadedCountArea =
        regional &&
        Number.isFinite(query.latitude) &&
        Number.isFinite(query.longitude)
          ? {
              lat: Math.round(Number(query.latitude.toFixed(4)) * 4) / 4,
              lon: Math.round(Number(query.longitude.toFixed(4)) * 4) / 4,
              radiusKm: Number(regional[1]) * 1.852,
            }
          : // A snapshot of every aircraft says so (null: contract.js).
            snapshot.loadedCountArea === null
            ? null
            : undefined;
      if (!timed) feed._appliedSeq = Math.max(feed._appliedSeq, seq);
      feed._count = accepted.count;
      // Every aircraft in a snapshot of the world, before any category or
      // layer hides one: the world's count (layerCounts ownWorldwideCount).
      feed._worldwideCount =
        feed._loadedCountArea === null && Array.isArray(snapshot.records)
          ? countReal(snapshot.records)
          : null;
      // Freshness belongs to the source snapshot, not the moment this browser
      // received a cached 200 response.
      feed._lastUpdate = sourceEpochMs;
      feed._lastTrackingRefreshOutcome = {
        epoch: trackingRefreshEpoch,
        status: 'accepted',
        ids: accepted.ids,
        source: feed._lastSource,
        coverage: feed._lastCoverage,
      };
      console.log(`[Data:${label}] Updated: ${feed._count} aircraft`);
      applyPendingTrackingRestore();
      // At a time, what the clock's follower is told of it.
      return timed ? timedAnswer(snapshot) : true;
    } catch (e) {
      if (updateSignal.aborted || e?.name === 'AbortError') {
        // `cause` non-enumerable, as the Error constructor defines it
        throw Object.defineProperty(
          new DOMException(`${label} update aborted`, 'AbortError'),
          'cause',
          { value: e, configurable: true, writable: true },
        );
      }
      // An older poll's failure does not mark the fresher data as failed.
      if (superseded()) return SUPERSEDED;
      console.warn(`[Data:${label}] Fetch error:`, e);
      feed._backoff = true;
      // A snapshot at a time is asked again by the clock's follower.
      if (!timed)
        feed._retryAt =
          Date.now() + (e?.retryAfterMs ?? ERROR_BACKOFF_INTERVAL);
      feed._lastStatus = e?.status ?? null;
      if (e?.source) {
        feed._lastSource = e.source;
        setSourceLabel(feed._lastSource);
      }
      feed._lastError =
        e?.name === 'LiveSourceError'
          ? e.message
          : msg('Live data unavailable');
      return false;
    } finally {
      feed._activeUpdateControllers.delete(resourceController);
    }
  }

  function abortActiveUpdates() {
    for (const controller of feed._activeUpdateControllers) controller.abort();
  }

  function abortAll() {
    abortActiveUpdates();
    feed._activeUpdateControllers.clear();
  }

  return { methods, abortAll };
}

/** Construct a fresh source lifetime and its refresh status. */
export function createFlightFeed(source) {
  const feed = {};
  feed._source = source;
  feed._count = 0;
  feed._lastUpdate = null;
  feed._backoff = false;
  feed._retryAt = 0;
  feed._lastError = null;
  feed._activeUpdateControllers = new Set();
  feed._lastStatus = null;
  feed._lastSource = source?.label || 'Aircraft';
  feed._lastCoverage = 'worldwide upstream snapshot';
  feed._worldwideCount = null;
  feed._trackingRefreshEpoch = 0;
  // Live polls in the order they started, and the latest one applied.
  feed._acquireSeq = 0;
  feed._appliedSeq = 0;
  feed._lastTrackingRefreshOutcome = {
    epoch: 0,
    status: 'unavailable',
    ids: new Set(),
    source: feed._lastSource,
    coverage: null,
  };
  return feed;
}

/** Records that are real aircraft: a simulated one is never counted (isSimulated). */
export function countReal(records) {
  let count = 0;
  for (const record of records) if (!isSimulated(record)) count++;
  return count;
}
