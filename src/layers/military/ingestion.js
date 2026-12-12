import { msg } from '../../i18n/marker.js';
import { createIngestion as createAircraftIngestion } from '../flights/ingestion.js';

/** A military snapshot's own reason, or a note when its time is unknown. */
function militaryStaleError(snapshot) {
  return (
    snapshot.reason ||
    (snapshot.freshness === 'unknown'
      ? msg('Source snapshot time unavailable')
      : null)
  );
}

/** The aircraft ingestion under the Military label, with the snapshot's own reason as its error. */
export function createIngestion(options) {
  return createAircraftIngestion({
    ...options,
    // i18n-ignore: names the feed in console lines and the abort error
    label: 'Military',
    staleError: militaryStaleError,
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
