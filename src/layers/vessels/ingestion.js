import { AIS_FIRST_CONNECT_LABEL } from './recordPolicy.js';
import { timedReadFailures } from '../../time/timedReads.js';
import { viewAreaMovedEnough } from './viewArea.js';
import { KNOT_MPS } from '../../data/units.js';

/**
 * Longest a vessel request may take before it is given up: time for a slow
 * connection to download every vessel, and well inside the 60 s between polls.
 */
const REQUEST_TIMEOUT_MS = 30_000;

// A portable export (package.json): no i18n here. The text stays English data
// and the layer panel shows it translated.
const msg = (text) => text;

/** A snapshot's row limit cut (source contract `capped`, `totalCount`), or null. */
function countCapOf(snapshot) {
  if (snapshot.capped !== true) return null;
  const { totalCount, totalCountAt, totalCountWorldwide } = snapshot;
  return {
    totalCount: Number.isFinite(totalCount) ? totalCount : null,
    ...(Number.isFinite(totalCountAt) && { totalCountAt }),
    ...(typeof totalCountWorldwide === 'boolean' && { totalCountWorldwide }),
  };
}

// A failed refresh hides the cap even if the last records remain.
const visibleCap = (feed) => (feed.error ? null : feed.countCap);

/**
 * `promise`, or a rejection with `signal`'s reason once it aborts first.
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal|null|undefined} signal
 * @returns {Promise<T>}
 */
function untilAborted(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

/** The layer's row for a source record: keyed by its id, MMSI shown when known. */
function vesselDisplayRow(record) {
  return {
    id: record.id,
    mmsi: String(record.mmsi ?? '').trim(),
    imo: String(record.imo ?? '').trim(),
    reference: record.reference,
    lat: record.latitude,
    lon: record.longitude,
    fixes: record.fixes,
    name: record.name,
    type: record.type,
    typeBroad: record.typeBroad ?? '',
    destination: record.destination,
    length: record.lengthM ?? null,
    beam: record.beamM ?? null,
    speed: record.speedMps == null ? null : record.speedMps / KNOT_MPS,
    course: record.courseDeg,
    heading: record.headingDeg,
    virtual: record.virtual === true,
    sarAircraft: record.sarAircraft === true,
    altitudeM: record.altitudeM ?? null,
    altitudeDatum: record.altitudeDatum ?? 'sea-surface',
    last_position_epoch:
      record.observedAtMs == null ? null : record.observedAtMs / 1000,
  };
}

/** The layer's rows for a snapshot: one per source record. */
function recordDisplayRows(snapshot) {
  return snapshot.records.map(vesselDisplayRow);
}

/**
 * Own source requests and classified feed state through explicit operations.
 *
 * `displayRows(snapshot)` turns a snapshot into the rows `classifySnapshot`
 * takes; by default, one row per record (`vesselDisplayRow`).
 * `prepareRows(rows, {complete, replace, handover}, {signal})`, when given,
 * works out a snapshot's accepted rows before they are applied, and may take
 * its time: what it resolves goes to `applyRows` as `prepared`. While it
 * works the poll can be dropped (aborted, the layer turned off or on again,
 * or the clock left the live edge), and a live poll the layer came back to
 * live for meanwhile (`resumeLive`) takes over.
 */
export function createIngestion({
  feed,
  readSource,
  readViewer,
  readArea = () => null,
  getRowLimit,
  readCount,
  applyRows,
  classifySnapshot,
  isDefinitiveTransportFailure,
  isGraceEligibleTransport,
  markUnavailable,
  settleFirstConnect,
  now,
  setSourceLabel,
  invalidatePanel = () => {},
  followsClock = () => false,
  reloadAtClock = () => {},
  timedAnswer = () => true,
  displayRows = recordDisplayRows,
  prepareRows = null,
}) {
  // The live load in flight: its result, and its request, whose `handover`
  // may still be set while it loads (see resumeLive).
  let liveLoad = null;

  /**
   * Poll the live vessels (or take the live poll already out). Resolves
   * when it is done, with nothing: a feed that fails is shown on the layer,
   * and turning the layer on still succeeds.
   * @param {object} viewer
   * @returns {Promise<void>}
   */
  async function loadLivePositions(viewer) {
    await pollLive(viewer);
  }

  /**
   * The live poll: resolves what loadPositions answers (false when it could
   * not be had), or that of the live poll already out.
   */
  async function pollLive(viewer, { handover = false } = {}) {
    // Following the world clock, the layer shows the snapshots loadAt applies.
    if (followsClock()) return false;
    // Back at live, a snapshot at a time still loading no longer applies:
    // it would hold the live poll back until the next refresh.
    if (feed.loading && feed.loadingAtTime) dropLoad();
    // A live load already out answers this one too.
    if (feed.loading && liveLoad) {
      if (handover) liveLoad.request.handover = true;
      return liveLoad.promise;
    }
    const request = { handover };
    const promise = loadPositions(viewer, { request });
    const load = { request, promise };
    liveLoad = load;
    try {
      return await promise;
    } finally {
      if (liveLoad === load) liveLoad = null;
    }
  }

  /**
   * Back at live from another time: poll at once (or take the live poll
   * already out), and let its snapshot stand in for every vessel. Those it has keep their
   * icon and model and move on from where they are; those it lacks go.
   * Resolves true once it is applied, else false (it could not be had).
   * @param {object} [viewer]
   * @returns {Promise<boolean>}
   */
  async function resumeLive(viewer) {
    const applied = await pollLive(viewer || readViewer(), {
      handover: true,
    });
    return applied === true;
  }

  /** Let go of the load in flight, so another can start now. */
  function dropLoad() {
    feed.abort?.abort();
    feed.loading = false;
    feed.loadingAtTime = false;
    feed.abort = null;
    pendingMoveRefresh = false;
    pendingMoveViewer = null;
    pendingMoveSessionId = null;
  }

  let pendingMoveRefresh = false;
  let pendingMoveViewer = null;
  let pendingMoveSessionId = null;

  /**
   * Apply the source's snapshot at world time `atMs` (its timeline says it
   * can answer one), in place of every vessel when `replace`. Resolves
   * whether it was applied: `{ reachMs }`, the newest fix its records carry,
   * when they carry fixes; else true, or false when it was not.
   * @param {number} atMs
   * @param {{signal?: AbortSignal|null, replace?: boolean, quiet?: boolean,
   *   applying?: () => void}} [options] `applying` is called just before
   *   the snapshot's rows replace the drawn ones (snapshotTimeline).
   *   Whether reads at the time failed is kept in the feed's `timedReads`
   *   (timedReadFailures) for its stats.
   * @returns {Promise<boolean|{reachMs: number}>}
   */
  async function loadAt(
    atMs,
    { signal = null, replace = false, quiet = false, applying = null } = {},
  ) {
    // Whatever polls or loads for another time no longer applies: the
    // timeline asks for one time at a time.
    pendingMoveRefresh = false;
    pendingMoveViewer = null;
    if (feed.loading) dropLoad();
    const read = { signal, replace, quiet };
    feed.timedReads ??= timedReadFailures();
    feed.timedReads.starting(atMs, read);
    const applied = await loadPositions(readViewer(), {
      atMs,
      replace,
      signal,
      applying,
    });
    feed.timedReads.settled(atMs, read, applied);
    return applied;
  }

  async function loadPositions(
    viewer,
    { atMs, replace = false, signal, request = null, applying = null } = {},
  ) {
    const timed = atMs !== undefined;
    if (!viewer || feed.loading) return false;
    const previousCap = visibleCap(feed);
    const previousStatus = feed.transportStatus;
    const wasReplay = Number.isFinite(feed.appliedAtMs);
    const wasRegional = feed.loadedCountArea != null;
    feed.loading = true;
    feed.loadingAtTime = timed;
    feed.loadingLabel = feed.loaded ? 'refreshing...' : 'loading...';
    const requestController = new AbortController();
    const requestSessionId = feed.sessionId;
    feed.abort = requestController;
    let timeout = null;

    try {
      // Combine the layer's teardown-abort with a hard timeout so a hung upstream
      // can't wedge the poll indefinitely (parity with the track fetch + flights).
      let requestSignal;
      if (typeof AbortSignal.any === 'function')
        requestSignal = AbortSignal.any([
          requestController.signal,
          AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          ...(signal ? [signal] : []),
        ]);
      else {
        // Without it, the request's own controller takes the timeout and
        // the caller's abort.
        timeout = setTimeout(
          () =>
            requestController.abort(
              new DOMException('Vessel request timed out', 'TimeoutError'),
            ),
          REQUEST_TIMEOUT_MS,
        );
        signal?.addEventListener(
          'abort',
          () => requestController.abort(signal.reason),
          { once: true },
        );
        requestSignal = requestController.signal;
      }
      // Ask for the vessels in view; a wide view asks for every vessel.
      const area = readArea(viewer);
      feed.lastArea = area;
      const snapshot = await readSource().getSnapshot(
        {
          maxRows: getRowLimit(),
          ...(area ? { area } : {}),
          ...(timed ? { atMs } : {}),
        },
        { signal: requestSignal },
      );
      if (!ownsAisRequest(requestController, requestSessionId)) return false;
      if (signal?.aborted) return false;
      // The clock left the live edge while this poll was out.
      if (!timed && followsClock()) return false;
      let takesOver = !timed && request?.handover === true;
      setSourceLabel(snapshot.source);
      // Map observations into the existing display store; source fields stop here.
      const payload = {
        rows: displayRows(snapshot),
        observedAtMs: snapshot.observedAtMs,
        freshness: snapshot.freshness,
        complete: snapshot.complete,
        rawRowCount: snapshot.rawRowCount,
        reason: snapshot.reason,
        status: snapshot.transportStatus,
        lastMessageAt: snapshot.lastMessageAt,
        nextAttemptAt: snapshot.nextAttemptAt,
        refreshing: snapshot.stale,
        newestPositionAt:
          snapshot.observedAtMs == null
            ? null
            : new Date(snapshot.observedAtMs).toISOString(),
        silentForMs: snapshot.silentForMs,
        reconnectAttempt: snapshot.reconnectAttempt,
        countScope: snapshot.countScope,
        error: snapshot.feedError,
        ...(replace && { replace }),
        ...(takesOver && { handover: true }),
      };
      // Classified once, here: a snapshot that cannot be read or classified
      // throws before `applying` tells the timeline it is applied.
      const classified = classifySnapshot(payload);
      let prepared = null;
      if (prepareRows) {
        if (classified.acceptedRowCount > 0) {
          prepared = await untilAborted(
            prepareRows(
              classified.acceptedRows,
              {
                complete: payload.complete !== false,
                replace,
                handover: takesOver,
              },
              { signal: requestSignal },
            ),
            requestSignal,
          );
          // What it waited for is judged again.
          if (!ownsAisRequest(requestController, requestSessionId))
            return false;
          if (signal?.aborted) return false;
          if (!timed && followsClock()) return false;
          // Back at live while it waited (resumeLive): this poll takes over.
          if (!takesOver && !timed && request?.handover === true) {
            takesOver = true;
            payload.handover = true;
          }
        }
      }
      if (timed) applying?.();
      let applied = applyAisFeedSnapshot(viewer, payload, {
        classified,
        prepared,
      });
      if (typeof applied.then === 'function') {
        applied = await applied;
        // Dropped meanwhile: its time is asked for again.
        if (
          !applied ||
          signal?.aborted ||
          !ownsAisRequest(requestController, requestSessionId)
        )
          return false;
      }
      if (applied.reconciled || (replace && applied.acceptedRowCount === 0)) {
        // Track the footprint and clock that actually landed in records, never
        // the pre-fetch `lastArea`, so callers waiting on a destination move
        // cannot treat an older viewport's completion as the new area.
        // A feed read by area says what it read, which is less than asked for
        // when the view is wide, and nothing (undefined) when it was too wide.
        feed.appliedArea =
          snapshot.areaRead === undefined
            ? (area ?? null)
            : (snapshot.areaRead ?? undefined);
        feed.appliedAtMs = timed ? atMs : null;
        feed.appliedGeneration = (feed.appliedGeneration || 0) + 1;
      }
      if (applied.reconciled) {
        feed.loadedCountArea = snapshot.loadedCountArea;
      } else if (replace && applied.acceptedRowCount === 0) {
        // An empty replay replacement cleared the previous snapshot's records.
        feed.loadedCountArea = undefined;
      }
      // Only a reconciled snapshot carries a current cap; any unapplied response clears it.
      feed.countCap = applied.reconciled ? countCapOf(snapshot) : null;
      // Back at live, a snapshot that placed no vessel could not take over.
      if (takesOver) return applied.reconciled;
      // At a time, what the clock's follower is told of it.
      return timed ? timedAnswer(snapshot) : true;
    } catch (error) {
      // A snapshot at a time the source dropped for a newer one is no failure.
      if (timed && error?.name === 'AbortError') throw error;
      if (
        ownsAisRequest(requestController, requestSessionId) &&
        error?.name !== 'AbortError'
      ) {
        // The key is missing only while the source says so; any other
        // failure is an outage, not a key to add.
        feed.transportStatus =
          error?.code === 'key-required' ? 'missing-key' : null;
        feed.countCap = null;
        markUnavailable(error?.message || msg('AIS live load failed'));
        console.warn('[Data:ais-live-vessels]', feed.error, error);
      }
      return false;
    } finally {
      if (timeout !== null) clearTimeout(timeout);
      let followUpViewer = null;
      if (
        feed.abort === requestController &&
        feed.sessionId === requestSessionId
      ) {
        feed.loading = false;
        feed.loadingAtTime = false;
        feed.loadingLabel =
          feed.firstConnectPhase === 'loading' ? AIS_FIRST_CONNECT_LABEL : '';
        feed.abort = null;
        const cap = visibleCap(feed);
        if (
          // The row says what the feed waits for, such as a closer view.
          previousStatus !== feed.transportStatus ||
          previousCap?.totalCount !== cap?.totalCount ||
          previousCap?.totalCountAt !== cap?.totalCountAt ||
          previousCap?.totalCountWorldwide !== cap?.totalCountWorldwide ||
          (cap &&
            (wasReplay !== Number.isFinite(feed.appliedAtMs) ||
              wasRegional !== (feed.loadedCountArea != null)))
        )
          invalidatePanel();
        if (pendingMoveRefresh) {
          const matchesSession = pendingMoveSessionId === requestSessionId;
          pendingMoveRefresh = false;
          const active = pendingMoveViewer || readViewer();
          pendingMoveViewer = null;
          pendingMoveSessionId = null;
          if (
            matchesSession &&
            !timed &&
            feed.enabled &&
            !followsClock() &&
            active &&
            viewAreaMovedEnough(feed.lastArea ?? null, readArea(active))
          ) {
            followUpViewer = active;
          }
        }
      } else if (!feed.enabled) {
        pendingMoveRefresh = false;
        pendingMoveViewer = null;
        pendingMoveSessionId = null;
      }
      if (followUpViewer) void loadLivePositions(followUpViewer);
    }
  }

  /** True while a request still owns this enabled layer lifecycle. */

  function ownsAisRequest(controller, sessionId) {
    return (
      feed.enabled &&
      feed.sessionId === sessionId &&
      feed.abort === controller &&
      !controller.signal.aborted
    );
  }

  /**
   * Apply a classified snapshot while preserving warm state on zero accepted
   * rows. `classified`: the payload already classified (`classifySnapshot`);
   * `prepared`: its accepted rows worked out by `prepareRows`, passed on to
   * `applyRows`. Where `applyRows` answers a promise, the rows applied over
   * several frames, so does this: of the same, once they are, or null when
   * they were dropped (it resolved false), which changes nothing more.
   */
  function applyAisFeedSnapshot(viewer, payload, options) {
    const snapshot = options?.classified ?? classifySnapshot(payload);
    const prepared = options?.prepared ?? null;
    feed.loaded = true;
    feed.loadingLabel = '';
    feed.transportStatus = snapshot.transportStatus;
    feed.countScope = payload?.countScope ?? null;
    feed.nextAttemptAt = Number(payload?.nextAttemptAt) || null;
    feed.lastMessageAt = snapshot.lastMessageAt;
    feed.rawRowCount = snapshot.rawRowCount;
    feed.acceptedRowCount = snapshot.acceptedRowCount;
    feed.partial = payload?.complete === false;

    // At another time, a snapshot with no vessels shows none, not the last.
    if (payload?.replace && snapshot.acceptedRowCount === 0)
      applyRows(viewer, [], { complete: true, replace: true });
    if (snapshot.acceptedRowCount === 0 && !snapshot.emptyCoverage) {
      feed.count = readCount();
      feed.stale = feed.count > 0 || Boolean(payload?.refreshing);
      if (isDefinitiveTransportFailure(snapshot.transportStatus)) {
        markUnavailable(snapshot.error);
        return { reconciled: false, ...snapshot };
      }
      if (
        feed.firstConnectPhase === 'loading' &&
        isGraceEligibleTransport(snapshot.transportStatus)
      ) {
        feed.error = null;
        feed.loadingLabel = AIS_FIRST_CONNECT_LABEL;
        return { reconciled: false, ...snapshot };
      }
      if (feed.firstConnectPhase === 'loading') {
        markUnavailable(snapshot.error);
        return { reconciled: false, ...snapshot };
      }
      feed.error = snapshot.error;
      return { reconciled: false, ...snapshot };
    }

    settleFirstConnect('ready');
    const applying = applyRows(viewer, snapshot.acceptedRows, {
      complete: payload?.complete !== false,
      ...(payload?.replace && { replace: true }),
      ...(payload?.handover && { handover: true }),
      ...(prepared && { prepared }),
    });
    return typeof applying?.then === 'function'
      ? applying.then((applied) =>
          applied === false ? null : snapshotApplied(payload, snapshot),
        )
      : snapshotApplied(payload, snapshot);
  }

  /** What the feed says of a snapshot whose rows were applied. */
  function snapshotApplied(payload, snapshot) {
    feed.count = readCount();
    feed.stale =
      Boolean(payload?.refreshing) ||
      payload?.freshness === 'stale' ||
      snapshot.transportStatus === 'stale' ||
      payload?.freshness === 'unknown';
    feed.newestPositionAt = payload?.newestPositionAt || null;
    // Not unconditionally null: a degraded feed keeps its reason even though the
    // cached vessels are still drawable, so the chip cannot go quiet on an
    // outage the user is still looking at.
    feed.error = snapshot.error || payload?.reason || null;
    // A view read with no vessels in it has no position to date it: its read
    // does.
    const emptyView =
      payload?.countScope === 'view' &&
      snapshot.emptyCoverage &&
      payload.observedAtMs === null;
    feed.lastUpdate = emptyView
      ? snapshot.lastMessageAt
      : Object.hasOwn(payload, 'observedAtMs')
        ? payload.observedAtMs
        : now();
    return { reconciled: true, ...snapshot };
  }

  /** Ask again when the view moved away from the last area asked for. */
  function refreshIfMoved(viewer) {
    const following = followsClock();
    if (!feed.enabled) {
      pendingMoveRefresh = false;
      pendingMoveViewer = null;
      pendingMoveSessionId = null;
      return Promise.resolve();
    }
    if (feed.loading && !following) {
      pendingMoveRefresh = true;
      pendingMoveViewer = viewer || null;
      pendingMoveSessionId = feed.sessionId;
      return Promise.resolve();
    }
    const active = viewer || readViewer();
    if (!viewAreaMovedEnough(feed.lastArea ?? null, readArea(active)))
      return Promise.resolve();
    // Following the world clock, the new area is asked for at the same time.
    if (following) {
      reloadAtClock();
      return Promise.resolve();
    }
    return loadLivePositions(active);
  }

  const methods = {
    update(viewer) {
      if (!feed.enabled) return Promise.resolve();
      return loadLivePositions(viewer || readViewer());
    },
  };

  return {
    loadLivePositions,
    resumeLive,
    loadAt,
    refreshIfMoved,
    ownsAisRequest,
    applyAisFeedSnapshot,
    vesselDisplayRow,
    methods,
  };
}

/** Construct request admission and first-position status for one vessel layer. */
export function createVesselFeed() {
  return {
    enabled: false,
    loading: false,
    /** Whether the load in flight is a snapshot at a time, not a poll. */
    loadingAtTime: false,
    loaded: false,
    stale: false,
    partial: false,
    error: null,
    loadingLabel: '',
    lastUpdate: null,
    count: 0,
    newestPositionAt: null,
    transportStatus: null,
    /** The server's statement of how far its feed reaches: 'regional' for Digitraffic, 'view' for Open Waters. */
    countScope: null,
    nextAttemptAt: null,
    lastMessageAt: null,
    rawRowCount: 0,
    acceptedRowCount: 0,
    sessionId: 0,
    firstConnectPhase: 'idle',
    /** Whether its reads at the world clock's time failed (timedReadFailures). */
    timedReads: timedReadFailures(),
    firstConnectStartedAt: null,
    firstConnectDeadline: null,
    firstConnectTimer: null,
    abort: null,
    /** The area last asked for, null for every vessel. */
    lastArea: null,
    /** The area whose snapshot has actually been applied (`undefined` before any lands, `null` for global). */
    appliedArea: undefined,
    /** World clock timestamp (ms) of the last applied snapshot, or `null` for live. */
    appliedAtMs: null,
    /** Monotonic counter bumped only when a snapshot is applied to records. */
    appliedGeneration: 0,
    /** Count coverage of the applied snapshot: null for worldwide, undefined when unknown (Context counts then show Unavailable). */
    loadedCountArea: undefined,
    /** The applied snapshot's row limit cut: `{totalCount}` (null when unknown), or null when nothing was cut. */
    countCap: null,
    /** Stops listening for camera moves. */
    removeViewListener: null,
  };
}
