import {
  createFixSample,
  createLagReservoir,
  destroyTrack,
  readFix,
  trimTrack,
} from '../../data/contactPlayback.js';
import {
  MAX_VEHICLES_TOTAL,
  TERRAIN_NEED,
  transitVehicleKey,
  withinViewBounds,
} from './policy.js';
import { transitCategoryOfMode } from './categories.js';
import {
  vehicleFix,
  FEED_EVICT_AFTER_MS,
  FEED_STALE_AFTER_MS,
  MISSED_POLLS_TO_DROP,
  isStaleVehicleFix,
  isTimetablePosition,
} from '../../data/transitPolicy.js';
import {
  isDrawnTransitPositionSource,
  transitModeFor,
  transitModeResolved,
  transitModelRouteType,
} from '../../data/transitFeeds.js';
import {
  attachFloorToPlace,
  initializePlayback,
  noteReport,
  recordFix,
  updatePlayback,
  syncPlayback,
} from '../../data/transitMovement.js';

// Worst first. A full heap rejects a less useful record in constant time.
// The map deduplicates vehicle ids and lets survivors keep their own tracks.
function detailCandidates(cap) {
  const heap = [];
  const kept = new Map();
  function worse(a, b) {
    if (a.priority !== b.priority) return a.priority > b.priority;
    if (a.distance !== b.distance) return a.distance > b.distance;
    return a.key > b.key;
  }

  function offer(candidate) {
    if (kept.has(candidate.key)) return;
    let i = heap.length;
    if (i < cap) {
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (!worse(candidate, heap[parent])) break;
        heap[i] = heap[parent];
        i = parent;
      }
    } else {
      if (!cap || !worse(heap[0], candidate)) return;
      kept.delete(heap[0].key);
      i = 0;
      while (2 * i + 1 < cap) {
        let child = 2 * i + 1;
        if (child + 1 < cap && worse(heap[child + 1], heap[child])) child++;
        if (!worse(heap[child], candidate)) break;
        heap[i] = heap[child];
        i = child;
      }
    }
    heap[i] = candidate;
    kept.set(candidate.key, candidate);
  }

  return { kept, offer };
}

/**
 * Fetching feeds through the proxy and turning snapshots into rendered points.
 * @param {object} context
 * @returns {object}
 */
export function createIngestion({ state, services, parts, source }) {
  const { governorRequestRender } = services.render;
  const { registerDynamicCredit, transitFeedCredit } = services.credits;
  const newestFix = createFixSample();

  function feedStatus(feedId) {
    let status = state._feedStatus.get(feedId);
    if (!status) {
      status = {
        count: 0,
        lastUpdate: null,
        upstreamAt: null,
        receivedAt: null,
        error: null,
        retryInSec: null,
        stale: false,
        pollSeq: 0,
        loading: false,
      };
      state._feedStatus.set(feedId, status);
    }
    return status;
  }

  function removeVehicle(key) {
    const entry = state._vehicles.get(key);
    if (!entry) return;
    // A first-person view on it loses its subject (cockpitSubject.js).
    if (state._cockpitSubjectKey === key) state._cockpitSubjectKey = null;
    if (state._selectedKey === key) parts.selection.clearSelection();
    parts.rendering.removeMarker(entry);
    // The current detection pass may still hold this entry. A later camera
    // frame must not read its position after its marker was removed.
    state._detectCache = null;
    entry.marker = null;
    entry.detectContact = null;
    state._visible.delete(entry);
    // A vehicle removed mid-glide takes its share of the hold with it, so the
    // set stays true without waiting for a frame that may never be requested.
    state._moving.delete(entry);
    state._heightDirty.delete(entry);
    parts.rendering.cancelWake(entry);
    destroyTrack(entry.track);
    entry.placement?.forget(key);
    state._vehicles.delete(key);
    state._detectRevision += 1;
  }

  function removeFeedVehicles(feedId) {
    let removed = 0;
    for (const [key, entry] of state._vehicles) {
      if (entry.feedId === feedId) {
        removeVehicle(key);
        removed += 1;
      }
    }
    if (removed > 0) parts.rendering.syncRenderHold();
    return removed;
  }

  function expiredFeeds(nowMs) {
    const deadFeeds = new Set();
    for (const [feedId, status] of state._feedStatus) {
      // `upstreamAt` records when the operator last answered. The proxy can
      // re-serve its cached copy during an outage.
      if (
        Number.isFinite(status.upstreamAt) &&
        nowMs - status.upstreamAt > FEED_EVICT_AFTER_MS
      ) {
        deadFeeds.add(feedId);
        status.count = 0;
        status.stale = true;
      }
    }
    return deadFeeds;
  }

  /**
   * Drop what has aged out, whatever the reason.
   *
   * A vehicle can go quiet inside a healthy feed, and a whole feed can stop
   * answering while its last snapshot is on the globe. Both end in removal.
   *
   * @param {number} nowMs
   * @returns {number} Vehicles removed.
   */
  function sweepAgedVehicles(nowMs) {
    let removed = 0;
    const deadFeeds = expiredFeeds(nowMs);
    for (const [key, entry] of state._vehicles) {
      if (
        deadFeeds.has(entry.feedId) ||
        isStaleVehicleFix(entry.record, nowMs, entry.fetchedAt)
      ) {
        removeVehicle(key);
        removed += 1;
      }
    }
    if (removed > 0) {
      // Removing the last vehicle is the moment the layer stops having work.
      // Nothing else would notice: the per-frame pass returns early on an empty
      // fleet, so the hold would sit there held by a fleet that no longer exists.
      parts.rendering.syncRenderHold();
      governorRequestRender('transit-evict');
      state._panel?.invalidate();
    }
    return removed;
  }

  // The incoming feed competes for the same slots as every resident feed.
  // Keep only a cap's worth of candidates, before creating tracks or reading
  // heights. No snapshot, camera work or ranking survives into the frame loop.
  function prioritizeDetail(
    cap,
    now,
    feed = null,
    records = [],
    fetchedAt = now,
  ) {
    const { bounds, center } = parts.viewport.detailView();
    const scale = center ? Math.cos((center.lat * Math.PI) / 180) : 1;
    const { kept, offer } = detailCandidates(cap);
    const updates = new Map();
    const filtered = Object.values(state._categories).includes(false);

    function consider(key, record, entry) {
      // Use the last accepted position for a resident. A rejected jump must
      // not evict the track that would have rejected it.
      const at = entry?.record ?? record;
      const dy = center ? at.lat - center.lat : 0;
      const lon = center ? Math.abs(at.lon - center.lon) : 0;
      const dx = Math.min(lon, 360 - lon) * scale;
      let priority = withinViewBounds(bounds, at) ? 1 : 2;
      if (key === state._selectedKey || key === state._cockpitSubjectKey) {
        priority = 0;
      } else if (filtered) {
        const mode =
          entry?.mode ?? transitModeFor(feed, at.routeId, at.id, at.routeType);
        if (state._categories[transitCategoryOfMode(mode)] === false)
          priority = 3;
      }
      offer({ key, record, priority, distance: dx * dx + dy * dy });
    }

    for (const record of records) {
      if (
        !record ||
        !isDrawnTransitPositionSource(record) ||
        isStaleVehicleFix(record, now, fetchedAt) ||
        !Number.isFinite(record.lat) ||
        Math.abs(record.lat) > 90 ||
        !Number.isFinite(record.lon) ||
        Math.abs(record.lon) > 180
      )
        continue;
      const key = transitVehicleKey(feed.id, record.id);
      if (state._vehicles.has(key)) updates.set(key, record);
      else if (!state._volumeCap?.summaryOnly) consider(key, record, null);
    }

    // A steady feed often contains only updates. No slot is contested.
    if (feed && !kept.size && state._vehicles.size <= cap)
      return updates.values();

    const deadFeeds = expiredFeeds(now);
    const pollSeq = state._feedStatus.get(feed?.id)?.pollSeq;
    for (const [key, entry] of state._vehicles) {
      const record = updates.get(key);
      if (!record) {
        if (
          entry.feedId === feed?.id &&
          pollSeq - entry.pollSeq >= MISSED_POLLS_TO_DROP
        )
          continue;
        if (
          deadFeeds.has(entry.feedId) ||
          isStaleVehicleFix(entry.record, now, entry.fetchedAt)
        )
          continue;
      }
      consider(key, record, entry);
    }

    for (const [key, entry] of state._vehicles) {
      if (kept.has(key)) continue;
      const status = state._feedStatus.get(entry.feedId);
      if (status && status.pollSeq === entry.pollSeq && status.count > 0) {
        status.count--;
        if (kept.size === cap) status.clippedNear ??= center;
      }
      removeVehicle(key);
    }
    if (!feed) return;
    const admitted = [];
    for (const candidate of kept.values())
      if (candidate.record) admitted.push(candidate.record);
    if (kept.size === cap && admitted.length < records.length)
      feedStatus(feed.id).clippedNear = center;
    return admitted;
  }

  function applySnapshot(feed, snapshot, { stale, contactedAt = null }) {
    const now = Date.now();
    // When the OPERATOR produced these positions, not when we received the
    // bytes. A snapshot replayed from the proxy's cache carries its original
    // fetch time, and that is the only honest clock for "how old are these
    // buses".
    const fetchedAt = Math.min(
      Number.isFinite(snapshot?.fetchedAt) ? snapshot.fetchedAt : now,
      now,
    );
    // Use the proxy's contact header when available. A 304 keeps the same
    // body and fetch time even though the operator answered. Without the
    // header, use the fetch time.
    const contacted = Math.min(
      Number.isFinite(contactedAt) ? contactedAt : fetchedAt,
      now,
    );
    const status = feedStatus(feed.id);
    const upstreamAgeMs = now - Math.max(contacted, fetchedAt);
    status.upstreamAt = Math.max(contacted, fetchedAt);
    status.receivedAt = now;
    status.loading = false;
    status.error = null;
    status.retryInSec = null;
    status.stale = stale === true || upstreamAgeMs > FEED_STALE_AFTER_MS;

    // Past the eviction window the answer is bytes, not news. Drawing them
    // would put a five-minute-old fleet on the globe with a fresh-looking row.
    if (upstreamAgeMs > FEED_EVICT_AFTER_MS) {
      removeFeedVehicles(feed.id);
      status.count = 0;
      parts.rendering.syncRenderHold();
      governorRequestRender('transit-stale-refused');
      state._panel?.invalidate();
      return;
    }

    status.clippedNear = null;
    status.pollSeq += 1;
    const pollSeq = status.pollSeq;
    let seen = 0;
    let rejectedFixes = 0;

    const vehicles = snapshot.vehicles || [];
    const vehicleCap = effectiveVehicleCap();
    const records =
      vehicleCap < MAX_VEHICLES_TOTAL &&
      vehicles.length + state._vehicles.size > vehicleCap
        ? prioritizeDetail(vehicleCap, now, feed, vehicles, fetchedAt)
        : vehicles;
    if (!status.lag) status.lag = createLagReservoir();
    const replayed = status.snapshotAt === fetchedAt || stale === true;
    status.snapshotAt = fetchedAt;
    const monoNow = performance.now();
    // Under pressure, release hidden retention before visible histories.
    if (
      state._historyBudget.allocatedBytes >
      state._historyBudget.maxBytes * 0.9
    ) {
      for (const vehicle of state._vehicles.values()) {
        if (!vehicle.marker?.show && vehicle.key !== state._selectedKey)
          trimTrack(vehicle.track, now, 2);
      }
    }

    for (const record of records) {
      // A position from a source this layer does not know is not drawn.
      if (!isDrawnTransitPositionSource(record)) continue;
      if (isStaleVehicleFix(record, now, fetchedAt)) continue;
      const timetable = isTimetablePosition(record);
      const key = transitVehicleKey(feed.id, record.id);
      const mode = transitModeFor(
        feed,
        record.routeId,
        record.id,
        record.routeType,
      );
      const modeInferred = !transitModeResolved(
        feed,
        record.routeId,
        record.id,
        record.routeType,
      );
      const routeType = transitModelRouteType(mode, record.routeType);
      const fix = vehicleFix(record, fetchedAt);
      const observation = {
        receivedAt: now,
        monoNowMs: monoNow,
        wallNowMs: now,
        replayed,
        modeInferred,
        context: {
          trip: record.tripId || '',
          route: record.routeId || '',
          mode,
        },
      };
      let entry = state._vehicles.get(key);
      if (entry) {
        const heard = recordFix(entry, fix, observation);
        if (!heard.accepted) {
          entry.pollSeq = pollSeq;
          seen += 1;
          if (heard.reason !== 'repeat') rejectedFixes += 1;
          continue;
        }
        // The route type picks the vehicle's model, and with it its view:
        // set before the mode repaints it, and repainted when only it changed.
        const routeTypeChanged = entry.routeType !== routeType;
        entry.routeType = routeType;
        // A vehicle placed from its timetable is drawn apart (rendering.js).
        const timetableChanged = entry.timetable !== timetable;
        entry.timetable = timetable;
        if (entry.mode !== mode) parts.rendering.paintMode(entry, mode);
        else if (routeTypeChanged || timetableChanged)
          parts.rendering.applySpriteStyle(entry);
        entry.modeInferred = modeInferred;
        updatePlayback(entry, now, monoNow);
        parts.rendering.schedulePlayback(entry);
        // Ground follows the vehicle, every poll: a mesh floor landing over a
        // DEM one, or a change of map regime, moves a parked vehicle too. A
        // cell still cold takes the lowest neighbour as a prior.
        const priorHeightM = entry.heightM;
        const height = parts.height.requestHeight(
          record.lat,
          record.lon,
          null,
          TERRAIN_NEED.MARKER,
        );
        if (height.height !== null) {
          entry.heightCell = height.cell;
          entry.heightM = height.height;
          entry.heightResolved = true;
          entry.heightPending = false;
        } else if (height.cell !== entry.heightCell || !entry.heightResolved) {
          entry.heightCell = height.cell;
          entry.heightResolved = false;
          if (height.prior !== null) {
            entry.heightM = height.prior;
            entry.heightPending = false;
          }
        }
        // The floor belongs to the FIX it was asked for: the display may still
        // be drawing an older fix on lower ground, and lifting that one onto
        // the newest fix's surface is the flew-up-then-travelled jump. The
        // frame pass owns the move, for a moving vehicle and a parked one
        // alike.
        const newest = readFix(entry.track, entry.track.count - 1, newestFix);
        // Attaching updates the track. A fix that lacked a floor still needs
        // a placement pass even when the vehicle's height stayed the same.
        const missingFloor = Number.isNaN(newest.h);
        if (height.height !== null) {
          attachFloorToPlace(entry, newest, height.height);
        }
        if (entry.heightM !== priorHeightM || missingFloor) {
          state._heightDirty.add(entry);
        }
      } else {
        if (state._vehicles.size >= vehicleCap) {
          if (!state._limitWarned) {
            state._limitWarned = true;
            console.warn(
              `[Data:Transit] vehicle cap ${vehicleCap} reached — extra vehicles are not rendered`,
            );
          }
          continue;
        }
        const height = parts.height.requestHeight(
          record.lat,
          record.lon,
          null,
          TERRAIN_NEED.MARKER,
        );
        // Keep the local prior separate from resolved historical floors.
        // A neighbouring cell is not a guaranteed lower bound.
        const prior = height.height === null ? height.prior : height.height;
        entry = {
          key,
          feedId: feed.id,
          // A host-supplied placement, if any, draws it while live.
          placement: services.placement ?? null,
          marker: null,
          mode,
          // The GTFS route type its model is chosen by, when it has one.
          routeType,
          // Placed from its timetable by the server, not reported.
          timetable,
          modeInferred,
          heightM: prior === null ? 0 : prior,
          heightCell: height.cell,
          heightResolved: height.height !== null,
          // Nothing trustworthy to stand on and no prior to borrow: the
          // vehicle waits one sample rather than floating.
          heightPending: height.height === null && prior === null,
          from: null,
          to: null,
          fromCart: null,
          toCart: null,
          playT: NaN,
          resets: 0,
          courseDeg: Number.isFinite(record.bearing) ? record.bearing : null,
          courseAt: now,
          courseEvalAt: monoNow,
          record,
          fetchedAt,
          pollSeq,
        };
        initializePlayback(entry, state._historyBudget, status.lag);
        const first = recordFix(entry, fix, observation);
        if (!first.accepted) {
          destroyTrack(entry.track);
          continue;
        }
        if (height.height !== null)
          attachFloorToPlace(entry, fix, height.height);
        // A new vehicle holds at its only fix; its clock starts a full lag
        // behind, so by the time playback reaches the fix the next one has
        // arrived and the segment can be drawn at 1x.
        syncPlayback(entry, now, monoNow);
        entry.from = entry.segment.from;
        entry.to = entry.segment.to;
        parts.rendering.refreshEndpoints(entry);
        entry.marker = parts.rendering.addMarker(key, entry);
        state._vehicles.set(key, entry);
        parts.rendering.schedulePlayback(entry);
        if (entry.courseDeg !== null) state._rotationDirty = true;
      }
      entry.record = record;
      noteReport(entry, record);
      entry.fetchedAt = fetchedAt;
      entry.pollSeq = pollSeq;
      seen += 1;
    }

    // Drop vehicles this feed stopped reporting.
    for (const [key, entry] of state._vehicles) {
      if (
        entry.feedId === feed.id &&
        pollSeq - entry.pollSeq >= MISSED_POLLS_TO_DROP
      ) {
        removeVehicle(key);
      }
    }
    sweepAgedVehicles(now);

    // Give a source with its own motion data only this poll's survivors.
    // A repeat or rejected jump keeps the last accepted record. Reading the
    // map also deduplicates ids without retaining the incoming snapshot.
    if (typeof source.onVehiclesApplied === 'function') {
      const admitted = [];
      for (const entry of state._vehicles.values())
        if (entry.feedId === feed.id && entry.pollSeq === pollSeq)
          admitted.push(entry.record);
      try {
        source.onVehiclesApplied(feed.id, admitted, transitVehicleKey);
      } catch {
        // Optional placement must never prevent a poll or its attribution.
      }
    }

    status.count = seen;
    status.lastUpdate = fetchedAt;
    status.receivedAt = now;
    // The layer-level timestamp is the freshest UPSTREAM time across feeds, so
    // the panel's "just now" means the positions are from just now.
    state._lastUpdate =
      Math.max(state._lastUpdate || 0, fetchedAt) || fetchedAt;
    state._error = null;
    if (rejectedFixes > 0 && !state._jumpWarned) {
      state._jumpWarned = true;
      console.warn(
        `[Data:Transit] ${feed.id}: ${rejectedFixes} fix(es) implied impossible travel and were not animated`,
      );
    }
    if (state._viewer)
      registerDynamicCredit(
        state._viewer,
        transitFeedCredit(feed, {
          feedTimestamp: snapshot?.feedTimestamp,
          fetchedAt,
        }),
      );
    if (
      state._selectedKey &&
      state._vehicles.get(state._selectedKey)?.feedId === feed.id
    ) {
      parts.selection.refreshSelectedCard(true);
    }
    // Records changed hands this poll, so DETECT's list is rebuilt once —
    // the visibility sweep below bumps the revision.
    // One floor cycle per poll, on its own timer: warming is a network round
    // trip and must never sit on the render path.
    parts.height.anchorFloors();
    state._detectRevision++;
    // New markers are drawn now, hidden until the visibility sweep shows them.
    parts.rendering.flushMarkers();
    parts.rendering.requestVisibility();
    parts.rendering.syncRenderHold();
    governorRequestRender('transit-poll');
    state._panel?.invalidate();
  }

  /**
   * Poll one feed. A request already in flight is younger than one poll
   * interval, so a second caller (enable() and the manager's first update()
   * both ask within the same tick) awaits that request instead of aborting it —
   * the manager's first update then settles with data on the globe.
   * @param {object} feed Registry entry.
   * @param {number} generation Enable generation the poll belongs to.
   * @returns {Promise<void>}
   */
  function pollFeed(feed, generation) {
    if (!state._enabled || generation !== state._generation)
      return Promise.resolve();
    const existing = state._inFlight.get(feed.id);
    if (existing) return existing.promise;
    const controller = new AbortController();
    const status = feedStatus(feed.id);
    status.loading = status.count === 0;
    const promise = (async () => {
      try {
        const response = await source.requestSnapshot(feed.id, {
          signal: controller.signal,
        });
        if (!response.ok) {
          // The proxy says when it will next try the operator; carrying that
          // through means the row can offer a time instead of just a shrug.
          const detail = await response.json().catch(() => null);
          const error = new Error(`transit proxy HTTP ${response.status}`);
          if (Number.isFinite(detail?.retryInSec)) {
            error.retryInSec = detail.retryInSec;
          }
          throw error;
        }
        const snapshot = await response.json();
        if (
          !state._enabled ||
          generation !== state._generation ||
          controller.signal.aborted ||
          !state._activeFeeds.has(feed.id)
        ) {
          return;
        }
        const contactHeader = Number.parseInt(
          response.headers.get('x-transit-contact') || '',
          10,
        );
        applySnapshot(feed, snapshot, {
          stale: response.headers.get('x-gev-cache') === 'STALE-ERROR',
          contactedAt: Number.isFinite(contactHeader) ? contactHeader : null,
        });
      } catch (error) {
        if (controller.signal.aborted || error?.name === 'AbortError') return;
        if (generation !== state._generation) return;
        console.warn(
          `[Data:Transit] ${feed.id} poll failed:`,
          error?.message || error,
        );
        // i18n-ignore: English data, translated on display (ui/statusText.js)
        status.error = `${feed.name} feed unavailable`;
        status.retryInSec = Number.isFinite(error?.retryInSec)
          ? error.retryInSec
          : null;
        status.loading = false;
        state._error = status.error;
        // A failed poll is exactly when old vehicles must be re-examined:
        // nothing else will tell the globe this feed has gone quiet.
        sweepAgedVehicles(Date.now());
        state._panel?.invalidate();
      } finally {
        if (state._inFlight.get(feed.id)?.controller === controller) {
          state._inFlight.delete(feed.id);
        }
      }
    })();
    state._inFlight.set(feed.id, { controller, promise });
    return promise;
  }

  function effectiveVehicleCap() {
    // A selection or a ride can outlive the fleet reservation. Keep its
    // existing track, without letting a missing limit open the full fleet.
    if (state._volumeCap?.summaryOnly) {
      return (
        Number(state._vehicles.has(state._selectedKey)) +
        Number(
          state._cockpitSubjectKey !== state._selectedKey &&
            state._vehicles.has(state._cockpitSubjectKey),
        )
      );
    }
    return Number.isFinite(state._volumeCap?.maxVehicles) &&
      state._volumeCap.maxVehicles > 0
      ? Math.min(MAX_VEHICLES_TOTAL, Math.floor(state._volumeCap.maxVehicles))
      : MAX_VEHICLES_TOTAL;
  }

  function reconcileVolumeCap() {
    const cap = effectiveVehicleCap();
    if (state._vehicles.size <= cap) return 0;
    const before = state._vehicles.size;
    prioritizeDetail(cap, Date.now());
    const removed = before - state._vehicles.size;
    if (removed > 0) {
      parts.rendering.flushMarkers();
      parts.rendering.requestVisibility();
      parts.rendering.syncRenderHold();
      governorRequestRender('transit-cap');
      state._panel?.invalidate();
    }
    return removed;
  }

  function abortAllInFlight() {
    for (const { controller } of state._inFlight.values()) controller.abort();
    state._inFlight.clear();
  }

  return {
    feedStatus,
    removeVehicle,
    removeFeedVehicles,
    sweepAgedVehicles,
    applySnapshot,
    pollFeed,
    abortAllInFlight,
    effectiveVehicleCap,
    reconcileVolumeCap,
  };
}
