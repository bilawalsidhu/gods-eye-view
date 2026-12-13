import {
  TRANSIT_DETECT_MAX_ALTITUDE_M,
  transitDetectBracketAlpha,
  transitDetectionClass,
  transitDetectionId,
  transitDetectionMetric,
  transitDistanceScale,
  transitInPipBand,
} from './policy.js';
import { hypot3 } from '../../geo/vector.js';
import { canvasOf, findCamera } from '../../render/rendererOf.js';
import { cssMetersPerPixel, iconDrawnPx } from '../../data/iconTrueSize.js';
import {
  TRANSIT_ENABLED_FEEDS,
  getRegisteredTransitFeed,
  transitRouteLabel,
} from '../../data/transitFeeds.js';
import { transitModeTier } from '../../data/transitPresetStyle.js';
import { displayMotion } from '../../data/transitMovement.js';
import {
  ACTIVATION_ENTER_ALTITUDE_M,
  FEED_STALE_AFTER_MS,
  aggregateTransitFeedHealth,
  vehicleReportTimeMs,
} from '../../data/transitPolicy.js';

/** The display's motion word as a record field for the Context card. */
const MOTION_FIELD = Object.freeze({
  'EN ROUTE': 'moving',
  STOPPED: 'stopped',
  WAITING: 'waiting',
  'NO FIX': 'no-fix',
});

/** Regions, not feeds: one region can carry several feeds (Rio has two). */
const TRANSIT_REGION_COUNT = new Set(
  TRANSIT_ENABLED_FEEDS.map((feed) => feed.region),
).size;

/**
 * The registry entry behind a vehicle. Live feeds answer first so a feed the
 * session disabled stops supplying vocabulary; the registry is the fallback,
 * because a vehicle can outlive the poll that brought it.
 * @param {object} state Layer state.
 * @param {object} entry Vehicle entry.
 * @returns {object|null}
 */
function feedForEntry(state, entry) {
  const id = entry?.feedId;
  if (!id) return null;
  return state._activeFeeds.get(id) || getRegisteredTransitFeed(id) || null;
}

/**
 * The layer row's answer to "what is on screen and is it honest?".
 * @param {object} context
 * @returns {object}
 */
export function createQueries({ state, parts }) {
  const empty = [];
  const defaults = {};
  let requestedMax = Infinity,
    requestedSeed = 0;
  /**
   * A stable 32-bit hash of a vehicle key, mixed with the caller's seed.
   *
   * Ranking by a hash of the key preserves every other vehicle's standing
   * when one is removed.
   *
   * @param {string} key
   * @param {number} seed
   * @returns {number} Unsigned 32-bit.
   */
  function selectionRank(key, seed) {
    // FNV-1a, seeded. Cheap, no allocation, and well spread for short ids.
    let hash = (2166136261 ^ seed) >>> 0;
    for (let i = 0; i < key.length; i += 1) {
      hash ^= key.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    return hash >>> 0;
  }

  /**
   * The vehicles the detection overlay may box and label this frame.
   *
   * Detection PULLS this on every paint, not only on label solves, so it must
   * not be a fleet scan: the answer is CACHED and rebuilt only when something
   * that could change it has happened — a poll, a visibility sweep, a
   * removal, a selection — which the rest of the layer signals by bumping
   * `state._detectRevision`. Between those, every paint gets the same array
   * back. Positions inside it are the markers' own Cartesians, which the frame
   * pass writes in place, so they are live without a copy; only the motion
   * word is re-read per paint, and only for the entries actually handed over.
   *
   * Apply visibility before sampling so a visible vehicle is never lost to a
   * sample of the whole fleet. Select among visible vehicles by hash so the
   * labelled set stays stable as vehicles come and go. The selected vehicle
   * is handed over with `skipLabel` — it has its own fuller card.
   *
   * @param {{maxCount?: number, seed?: number}} [options]
   * @returns {Array<object>}
   */
  /** Minimum camera travel (m) before re-admitting slant-range-filtered vehicles. */
  const SLANT_CACHE_REFRESH_M = 100;
  /** Per-layer scratch camera snapshot for the per-paint detection path. */
  const detectCamera = {
    camPose: null,
    camHeightM: undefined,
    pipOnly: false,
    camX: null,
    camY: null,
    camZ: null,
    camH: null,
  };

  function currentDetectCamera() {
    const camera = state._viewer ? findCamera(state._viewer) : null;
    const camPose = camera?.pose?.() ?? null;
    const camHeightM = camPose?.height;
    const camPos = camPose?.position;
    const camX = Number.isFinite(camPos?.x) ? camPos.x : null;
    const camY = Number.isFinite(camPos?.y) ? camPos.y : null;
    const camZ = Number.isFinite(camPos?.z) ? camPos.z : null;
    const camH = Number.isFinite(camHeightM) ? camHeightM : null;
    detectCamera.camPose = camPose;
    detectCamera.camHeightM = camHeightM;
    detectCamera.pipOnly =
      camH !== null && camH > TRANSIT_DETECT_MAX_ALTITUDE_M;
    detectCamera.camX = camX;
    detectCamera.camY = camY;
    detectCamera.camZ = camZ;
    detectCamera.camH = camH;
    return detectCamera;
  }

  function slantRangeM(camPose, camHeightM, pos) {
    const camPos = camPose?.position;
    if (camPos && Number.isFinite(camPos.x) && Number.isFinite(pos?.x)) {
      return hypot3(camPos.x - pos.x, camPos.y - pos.y, camPos.z - pos.z);
    }
    return camHeightM;
  }

  function cameraMovedM(ax, ay, az, ah, bx, by, bz, bh) {
    if (ax !== null && bx !== null) {
      return hypot3(ax - bx, ay - by, az - bz);
    }
    if (ax !== bx || ay !== by || az !== bz) return Infinity;
    if (ah !== null && bh !== null) return Math.abs(ah - bh);
    return ah === bh ? 0 : Infinity;
  }

  function syncContactPresentation(
    contact,
    entry,
    isSelected,
    camPose,
    camHeightM,
    viewportHeight,
  ) {
    if (entry.marker?.position) contact.position = entry.marker.position;
    // The box hugs the sprite as drawn: scaled by GPU `scaleByDistance` for
    // unselected vehicles, and grown to the vehicle's true size up close (#1993, #2026).
    let distM = camHeightM;
    let distScale = 1;
    if (!isSelected && camPose) {
      distM = slantRangeM(camPose, camHeightM, entry.marker.position);
      distScale = transitDistanceScale(distM);
    }
    let drawnW = entry.marker.width * distScale;
    let drawnH = entry.marker.height * distScale;
    const trueSizeM = entry.marker.trueSizeM;
    if (
      trueSizeM > 0 &&
      camPose &&
      viewportHeight > 0 &&
      entry.marker.position
    ) {
      const mpp = cssMetersPerPixel(
        camPose,
        entry.marker.position,
        viewportHeight,
      );
      if (mpp > 0) {
        drawnW = iconDrawnPx(drawnW, trueSizeM, mpp);
        drawnH = iconDrawnPx(drawnH, trueSizeM, mpp);
      }
    }
    contact.bracketHalfWidth = Math.max(6, Math.ceil(drawnW / 2) + 2);
    contact.bracketHalfHeight = Math.max(6, Math.ceil(drawnH / 2) + 2);
    contact.bracketAlpha = isSelected ? 1 : transitDetectBracketAlpha(distM);
  }

  function collectDetectableVehicles(options = defaults) {
    if (!state._enabled || !state._markersShown) return empty;
    if (state._vehicles.size === 0) return empty;
    const maxCount = Number.isFinite(options.maxCount)
      ? Math.max(1, Math.floor(options.maxCount))
      : Infinity;
    const seed = Number.isFinite(options.seed) ? Math.floor(options.seed) : 0;

    requestedMax = maxCount;
    requestedSeed = seed;
    const cam = currentDetectCamera();
    const cache = state._detectCache;
    if (!cache || cache.pipOnly !== cam.pipOnly) {
      refreshDetectCache(true, cam);
      return state._detectCache?.contacts || empty;
    }
    if (
      !cam.pipOnly &&
      (cache.syncCamX !== cam.camX ||
        cache.syncCamY !== cam.camY ||
        cache.syncCamZ !== cam.camZ ||
        cache.syncCamH !== cam.camH)
    ) {
      for (const contact of cache.contacts) {
        if (contact.sourceId === state._selectedKey) continue;
        const marker = contact._entry.marker;
        const distM = slantRangeM(cam.camPose, cam.camHeightM, marker.position);
        if (transitInPipBand(distM, marker.width)) {
          refreshDetectCache(true, cam);
          return state._detectCache?.contacts || empty;
        }
      }
      if (
        cache.hasSlantFiltered &&
        cameraMovedM(
          cache.buildCamX,
          cache.buildCamY,
          cache.buildCamZ,
          cache.buildCamH,
          cam.camX,
          cam.camY,
          cam.camZ,
          cam.camH,
        ) >= SLANT_CACHE_REFRESH_M
      ) {
        refreshDetectCache(true, cam);
        return state._detectCache?.contacts || empty;
      }
      const viewportHeight = Number(canvasOf(state._viewer)?.clientHeight) || 0;
      for (const contact of cache.contacts) {
        syncContactPresentation(
          contact,
          contact._entry,
          contact.sourceId === state._selectedKey,
          cam.camPose,
          cam.camHeightM,
          viewportHeight,
        );
      }
      cache.syncCamX = cam.camX;
      cache.syncCamY = cam.camY;
      cache.syncCamZ = cam.camZ;
      cache.syncCamH = cam.camH;
    }
    return state._detectCache?.contacts || empty;
  }
  function refreshDetectCache(force = false, cam = null) {
    if (!state._enabled) return;
    const cache = state._detectCache;
    const now = Date.now();
    const maxCount = requestedMax,
      seed = requestedSeed;
    const current = cam ?? currentDetectCamera();
    const { camPose, camHeightM, pipOnly, camX, camY, camZ, camH } = current;
    const tierChanged = !cache || cache.pipOnly !== pipOnly;
    if (!force && !tierChanged && now - state._detectBuiltAt < 250) return;
    state._detectBuiltAt = now;
    const buildMoved =
      !cache ||
      cameraMovedM(
        cache.buildCamX,
        cache.buildCamY,
        cache.buildCamZ,
        cache.buildCamH,
        camX,
        camY,
        camZ,
        camH,
      ) >= SLANT_CACHE_REFRESH_M;
    const canReuseCache =
      !force &&
      cache &&
      cache.revision === state._detectRevision &&
      cache.maxCount === maxCount &&
      cache.seed === seed &&
      cache.pipOnly === pipOnly &&
      !buildMoved &&
      (pipOnly || !cache.hasSlantFiltered);
    if (canReuseCache) {
      let crossedPip = false;
      if (!pipOnly) {
        for (const contact of cache.contacts) {
          if (contact.sourceId === state._selectedKey) continue;
          const marker = contact._entry.marker;
          const distM = slantRangeM(camPose, camHeightM, marker.position);
          if (transitInPipBand(distM, marker.width)) {
            crossedPip = true;
            break;
          }
        }
      }
      if (!crossedPip) {
        const viewportHeight =
          Number(canvasOf(state._viewer)?.clientHeight) || 0;
        for (const contact of cache.contacts) {
          contact.metric = transitDetectionMetric(
            contact._entry,
            contact._entry.mode,
            now,
            feedForEntry(state, contact._entry),
          );
          syncContactPresentation(
            contact,
            contact._entry,
            contact.sourceId === state._selectedKey,
            camPose,
            camHeightM,
            viewportHeight,
          );
        }
        cache.syncCamX = camX;
        cache.syncCamY = camY;
        cache.syncCamZ = camZ;
        cache.syncCamH = camH;
        return;
      }
    }
    if (cache)
      for (const contact of cache.contacts) contact._entry.detectContact = null;
    const viewportHeight = Number(canvasOf(state._viewer)?.clientHeight) || 0;
    const visible = [];
    let hasSlantFiltered = false;
    for (const entry of state._visible) {
      const marker = entry.marker;
      // A vehicle drawn as its 3D model is present though its marker is hidden.
      if (!marker?.position) continue;
      if (marker.show === false && entry.modelOwnsVisual !== true) continue;
      const isSelected = entry.key === state._selectedKey;
      // Exclude unselected vehicles whose eye height or 3D slant range leaves
      // them in the corridor glow-pip band so brackets and route labels only
      // ever appear around full elongated vehicle icons.
      if (!isSelected) {
        if (pipOnly) continue;
        const distM = slantRangeM(camPose, camHeightM, marker.position);
        if (transitInPipBand(distM, marker.width)) {
          hasSlantFiltered = true;
          continue;
        }
      }
      visible.push(entry);
    }
    let chosen = visible;
    if (visible.length > maxCount) {
      // Take the lowest-ranked keys. Removing an unselected vehicle cannot
      // change this set at all, and removing a selected one promotes exactly
      // one replacement instead of reshuffling everybody.
      chosen = visible
        .map((entry) => ({ entry, rank: selectionRank(entry.key, seed) }))
        .sort((a, b) => a.rank - b.rank || (a.entry.key < b.entry.key ? -1 : 1))
        .slice(0, maxCount)
        .map((scored) => scored.entry);
    }
    const contacts = [];
    for (const entry of chosen) {
      // Route and operator text change with the record and the mode, both of
      // which arrive on polls — the same events that rebuild this list.
      if (!entry.labelId || entry.labelRecord !== entry.record) {
        entry.labelId = transitDetectionId(
          entry.record,
          feedForEntry(state, entry),
        );
        entry.labelRecord = entry.record;
      }
      if (!entry.labelClass || entry.labelMode !== entry.mode) {
        entry.labelClass = transitDetectionClass(
          entry.mode,
          feedForEntry(state, entry),
        );
        entry.labelMode = entry.mode;
      }
      const isSelected = entry.key === state._selectedKey;
      const contact = {
        position: entry.marker.position,
        bracketHalfWidth: 6,
        bracketHalfHeight: 6,
        bracketAlpha: 1,
        sourceId: entry.key,
        id: entry.labelId,
        type: 'VEH',
        klass: entry.labelClass,
        metric: transitDetectionMetric(
          entry,
          entry.mode,
          now,
          feedForEntry(state, entry),
        ),
        // The bracket carries the mode colour in every preset: the detection
        // canvas sits above the post-FX chain, where the sprites' own colour
        // is lost under NVG and FLIR. Keyless too — the feeds are keyless.
        tier: transitModeTier(entry.mode),
        headingDeg: Number.isFinite(entry.courseDeg)
          ? entry.courseDeg
          : Number.isFinite(entry.record?.bearing)
            ? entry.record.bearing
            : Number.NaN,
        pipLod: false,
        skipLabel: isSelected || pipOnly,
        _entry: entry,
      };
      syncContactPresentation(
        contact,
        entry,
        isSelected,
        camPose,
        camHeightM,
        viewportHeight,
      );
      entry.detectContact = contact;
      contacts.push(contact);
    }
    state._detectCache = {
      revision: state._detectRevision,
      maxCount,
      seed,
      pipOnly,
      hasSlantFiltered,
      buildCamX: camX,
      buildCamY: camY,
      buildCamZ: camZ,
      buildCamH: camH,
      syncCamX: camX,
      syncCamY: camY,
      syncCamZ: camZ,
      syncCamH: camH,
      contacts,
    };
    return contacts;
  }

  const methods = {
    /**
     * Detection contract: buses, trams and trains are contacts like any other.
     * @param {{maxCount?: number, seed?: number}} [options]
     * @returns {Array<object>}
     */
    getDetectableObjects(options = defaults) {
      return collectDetectableVehicles(options);
    },

    /**
     * Snapshot loaded transit vehicles (last reported fix) as plain JSON-safe records for the analyst
     * query engine. On demand only (once per spoken query); [] while the
     * layer is off.
     * @param {number} [maxCount=Infinity] Most records to return.
     * @returns {Array<Object>} {id, label, routeId, mode, lat, lon, speedMps, courseDeg, status, occupancy},
     *   plus `key` (the layer's own vehicle key, which a map click carries),
     *   `route`, `operator`, `place`, `observedMs` and `motion` (what the
     *   display shows: moving, stopped, waiting or no-fix) for the Context card.
     *   A vehicle of a hidden category is left out (controls.js).
     */
    getAnalystRecords(maxCount = Infinity) {
      if (!state._enabled) return [];
      const now = Date.now();
      const num = (v) => (Number.isFinite(v) ? v : null);
      const result = [];
      for (const entry of state._vehicles.values()) {
        if (result.length >= maxCount) break;
        if (parts.rendering?.categoryShown(entry) === false) continue;
        const record = entry.record || {};
        if (!Number.isFinite(record.lat) || !Number.isFinite(record.lon))
          continue;
        const feed = feedForEntry(state, entry);
        const reportedMs = vehicleReportTimeMs(record, entry.fetchedAt);
        result.push({
          id: record.label || record.id || entry.key,
          label: record.label || null,
          routeId: record.routeId || null,
          mode: entry.mode || null,
          routeType: entry.routeType ?? null,
          lat: record.lat,
          lon: record.lon,
          speedMps: num(record.speedMps),
          courseDeg: num(entry.courseDeg ?? record.bearing),
          status: record.status || null,
          occupancy: record.occupancy || null,
          key: entry.key,
          route:
            record.routeId && feed
              ? transitRouteLabel(feed, record.routeId)
              : record.routeId || null,
          operator: feed?.name || null,
          place: feed?.region || null,
          observedMs: Number.isFinite(reportedMs) ? reportedMs : null,
          motion: MOTION_FIELD[displayMotion(entry, now).word] || null,
        });
      }
      return result;
    },

    getStats() {
      const activity = parts.activity?.stats();
      if (activity) return activity;
      const active = [...state._activeFeeds.values()];
      const statuses = active.map((feed) =>
        parts.ingestion.feedStatus(feed.id),
      );
      const now = Date.now();
      const health = aggregateTransitFeedHealth(statuses, now);
      if (state._enabled && active.length === 0) {
        // English: the analyst's empty note and the row's prompt, both shown
        // through translateStatusMessage (ui/statusText.js).
        const note = state._altitudeGateOpen
          ? `No feed here yet · ${TRANSIT_REGION_COUNT} regions available`
          : `Fly below ${Math.round(ACTIVATION_ENTER_ALTITUDE_M / 1000).toLocaleString('en-US')} km to a covered region`;
        return {
          count: 0,
          lastUpdate: state._lastUpdate,
          error: null,
          source: 'GTFS-RT',
          status: 'zoom-in',
          statusMessage: note,
          coverage: note,
        };
      }
      // The count and each feed's number are the vehicles the map shows
      // (controls.js), held ones included.
      const shown = parts.controls.shownCounts();
      const count = shown.total;
      // Age is shown by the same rule the row state uses, so the text and the
      // chip can never disagree about which feed has gone quiet.
      const coverage = active
        .map((feed) => {
          const status = parts.ingestion.feedStatus(feed.id);
          const quiet =
            status.stale === true ||
            (Number.isFinite(status.upstreamAt) &&
              now - status.upstreamAt > FEED_STALE_AFTER_MS);
          const aged =
            quiet && Number.isFinite(status.upstreamAt)
              ? ` (${Math.round((now - status.upstreamAt) / 1000)}s old)`
              : '';
          const number = shown.byFeed.get(feed.id) || 0;
          return `${feed.name} ${number}${aged}`;
        })
        .join(' · ');
      return {
        count,
        lastUpdate: state._lastUpdate,
        error: count === 0 ? health.error : null,
        ...(count === 0 && Number.isFinite(health.retryInSec)
          ? { retryInSec: health.retryInSec }
          : {}),
        degraded: count > 0 && health.degraded,
        loading: health.loading && count === 0,
        loadingLabel:
          // i18n-ignore: English data, translated on display (ui/statusText.js)
          health.loading && count === 0
            ? `Loading ${active.map((feed) => feed.name).join(', ')}`
            : undefined,
        stale: health.stale,
        source: 'GTFS-RT',
        coverage,
        feeds: active.map((feed) => feed.id),
      };
    },
  };

  return { methods, refreshDetectCache };
}
