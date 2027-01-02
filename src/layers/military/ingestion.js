import { createIngestion as createAircraftIngestion } from '../flights/ingestion.js';
import { timedReadFailures } from '../../time/timedReads.js';

/** The reason the source gives for a snapshot (never only its age). */
function snapshotReason(snapshot) {
  return snapshot.reason || null;
}

/** The aircraft ingestion under the Military label, with the reason the
 *  source gives for a snapshot as its error unless a `snapshotError` is
 *  given. Every other option (`applyLive`, `countWorldwide`, ...) is the
 *  aircraft ingestion's. */
export function createIngestion(options) {
  return createAircraftIngestion({
    ...options,
    // i18n-ignore: names the feed in console lines and the abort error
    label: 'Military',
    snapshotError: options.snapshotError ?? snapshotReason,
  });
}

/** Construct an independent military source lifetime and status. */
export function createMilitaryFeed(source) {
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
  feed._trackingRefreshEpoch = 0;
  // Live polls in the order they started, and the latest one applied.
  feed._acquireSeq = 0;
  feed._appliedSeq = 0;
  feed._lastTrackingRefreshOutcome = {
    epoch: 0,
    status: 'unavailable',
    ids: new Set(),
    source: feed._lastSource,
  };
  return feed;
}
