import { timedReadFailures } from '../../time/timedReads.js';
import { ERROR_BACKOFF_INTERVAL, isSimulated } from './recordPolicy.js';

// Marks English the Layers panel translates when it shows the error. Kept
// local: this module stays free of browser globals (package boundaries).
const msg = (text) => text;

/** A live poll that a later-started one, already applied, replaced. */
const SUPERSEDED = Symbol('superseded');

/** Every real aircraft in a snapshot's records; null when it has none. */
function countRecords(snapshot) {
  return Array.isArray(snapshot.records) ? countReal(snapshot.records) : null;
}

/**
 * Own acquisition, cancellation, freshness and backoff independently of
 * rendering.
 *
 * `applySnapshot(snapshot, viewer, options)` applies a snapshot. One at a time
 * that moves on (not `replace`) may be applied over several frames: it then
 * returns a promise, asks `options.wanted()` before each part, and answers null
 * once it was dropped.
 * `applyLive(snapshot, viewer, wanted)`, when given, applies a live poll (not
 * one at a time, nor the handover) in place of `applySnapshot`, and may do so
 * later: it resolves what `applySnapshot` returns, or null when it dropped
 * the poll, which it does when `wanted()` says no once it can apply it.
 * `wanted()` saying yes holds the poll's place until its apply answers: an
 * older poll asked meanwhile is told no, so an older poll never applies over
 * a newer one. A poll that ends up not applied holds no place, but an older
 * poll told no while it held one is not asked again: when callers apply
 * concurrently, that cycle draws nothing, until the next poll.
 * With `applyLive`, the feed's status (source, error, retry time) is only
 * ever replaced by the same or a newer poll's, as it lands, fails or
 * applies, so the newest poll's status stands even where an older poll's
 * used to be left.
 * `countWorldwide(snapshot)` counts a snapshot of every aircraft (the
 * world's count); by default, the real aircraft among its records.
 */
export function createIngestion({
  feed,
  getQuery = () => ({}),
  applySnapshot,
  setSourceLabel,
  applyPendingTrackingRestore,
  followsClock = () => false,
  timedAnswer = () => true,
  label = 'Flights',
  // Its earlier name, still taken.
  staleError,
  snapshotError = staleError ?? (() => null),
  applyLive = null,
  countWorldwide = countRecords,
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
     * @param {{signal?: AbortSignal|null, replace?: boolean, quiet?: boolean,
     *   viewer?: object, applying?: () => void}} [options] `applying` is
     *   called just before the snapshot's rows replace the drawn ones
     *   (snapshotTimeline). Whether reads at the time failed is kept in
     *   the feed's `_timedReads` (timedReadFailures) for its stats.
     * @returns {Promise<boolean|{reachMs: number}>}
     */
    async loadAt(
      atMs,
      {
        signal = null,
        replace = false,
        quiet = false,
        viewer = null,
        applying = null,
      } = {},
    ) {
      // Whatever polls or loads for another time no longer applies.
      if (replace) abortActiveUpdates();
      const read = { signal, replace, quiet };
      feed._timedReads ??= timedReadFailures();
      feed._timedReads.starting(atMs, read);
      const applied = await acquire(viewer, {
        signal,
        atMs,
        replace,
        applying,
      });
      feed._timedReads.settled(atMs, read, applied);
      return applied;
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
      const sourceEpochMs = holdsStatus(seq)
        ? takeStatus(snapshot, seq)
        : snapshot.observedAtMs;
      if (timed) applying?.();
      const live = !timed && !handover ? applyLive : null;
      const accepted = timed
        ? await applySnapshot(
            snapshot,
            viewer,
            replace
              ? { replace }
              : { replace, wanted: () => !updateSignal.aborted },
          )
        : handover
          ? applySnapshot(snapshot, viewer, { handover: true })
          : live
            ? await live(snapshot, viewer, () => {
                if (
                  updateSignal.aborted ||
                  superseded() ||
                  followsClock() ||
                  seq < newestClaim()
                )
                  return false;
                // A yes holds this poll's place while it applies: an older
                // poll is not wanted meanwhile, so it never applies over it.
                if (newestClaim() !== seq) claims.push(seq);
                return true;
              })
            : applySnapshot(snapshot, viewer);
      // A snapshot at a time may be applied over several frames; one dropped
      // meanwhile answers nothing, and its time is asked for again.
      if (timed && !accepted) throw new DOMException('Dropped', 'AbortError');
      if (live) {
        // Applied later, a poll can be dropped meanwhile: aborted, a
        // later-started one applied first, or the clock left the live edge.
        if (!accepted) {
          updateSignal.throwIfAborted();
          return superseded() ? SUPERSEDED : undefined;
        }
        // A later-started poll applied after this one: its numbers stand.
        if (superseded()) return SUPERSEDED;
        // An older poll's status landed while this one was applied: this
        // poll's stands instead. A newer poll's, a failure with its retry
        // time included, is never replaced by an older one's.
        if (statusPoll < seq) takeStatus(snapshot, seq);
      }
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
        feed._loadedCountArea === null ? countWorldwide(snapshot) : null;
      // Freshness belongs to the source snapshot, not the moment this browser
      // received a cached 200 response.
      // A snapshot of unknown time keeps the last known one; its own age
      // is unknown (`_timeUnknown`), so the row reads Cached.
      feed._timeUnknown = !Number.isFinite(sourceEpochMs);
      if (!feed._timeUnknown) feed._lastUpdate = sourceEpochMs;
      feed._lastTrackingRefreshOutcome = {
        epoch: trackingRefreshEpoch,
        status: 'accepted',
        ids: accepted.ids,
        // Applied live, a newer poll's status may be the one shown: the
        // outcome names the snapshot whose ids these are.
        source: live ? snapshot.source : feed._lastSource,
        coverage: live ? snapshot.coverage : feed._lastCoverage,
      };
      console.log(`[Data:${label}] Updated: ${feed._count} aircraft`);
      applyPendingTrackingRestore();
      // At a time, what the clock's follower is told of it.
      return timed ? timedAnswer(snapshot) : true;
    } catch (e) {
      if (updateSignal.aborted || e?.name === 'AbortError') {
        throw new DOMException(`${label} update aborted`, 'AbortError');
      }
      // An older poll's failure does not mark the fresher data as failed.
      if (superseded()) return SUPERSEDED;
      console.warn(`[Data:${label}] Fetch error:`, e);
      // A newer poll's status stands over an older poll's failure.
      if (!holdsStatus(seq)) return false;
      statusPoll = seq;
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
      // Applied, dropped or failed, this poll's place is no longer held.
      if (applyLive && seq) releaseClaim(seq);
    }
  }

  // Live polls whose applyLive was told they are wanted and has not
  // answered yet, oldest first: only these, and polls applied
  // (`_appliedSeq`), turn an older poll away.
  const claims = [];

  function newestClaim() {
    return claims.length ? claims[claims.length - 1] : 0;
  }

  function releaseClaim(seq) {
    const at = claims.indexOf(seq);
    if (at < 0) return;
    for (let i = at + 1; i < claims.length; i++) claims[i - 1] = claims[i];
    claims.length--;
  }

  // The poll whose status the feed shows (0: one at a time).
  let statusPoll = 0;

  /**
   * Whether poll `seq` may write the feed's status. With `applyLive`, polls
   * apply out of order, so only the same or a newer poll's status replaces
   * the one shown; a snapshot at a time always writes. Without it, every
   * poll writes as it lands.
   */
  function holdsStatus(seq) {
    return !applyLive || seq === 0 || statusPoll <= seq;
  }

  /**
   * A landed snapshot's status: how it was answered, its age and source.
   * Returns the snapshot's own time.
   */
  function takeStatus(snapshot, seq) {
    statusPoll = seq;
    feed._lastStatus = snapshot.status ?? 200;
    const sourceEpochMs = snapshot.observedAtMs;
    feed._backoff = snapshot.stale || snapshot.freshness === 'unknown';
    feed._retryAt = 0;
    // An old snapshot, or one of unknown time, is no failed refresh: the
    // row says how old it is (or Cached). Only a reason the source gives
    // (`snapshotError`) or a failed request is an error.
    feed._lastError = snapshotError(snapshot);
    feed._lastSource = snapshot.source;
    feed._lastCoverage = snapshot.coverage;
    setSourceLabel(feed._lastSource);
    return sourceEpochMs;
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
  // Whether its reads at the world clock's time failed (timedReadFailures).
  feed._timedReads = timedReadFailures();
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
