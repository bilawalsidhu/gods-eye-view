import {
  AIRLINE_CALLSIGN,
  classifyAircraft,
  isStationClass,
  wrongAircraftType,
} from '../../data/aircraftClass.js';
import * as ownHistoryWrites from './historyWrites.js';
import { findCamera } from '../../render/rendererOf.js';
import { frustumPlanes, sphereOutside } from '../../geo/frustum.js';
import { horizonFrom } from '../../geo/horizon.js';
import { distanceSquared, vec } from '../../geo/vector.js';
import { parsePlanespottersPhoto } from '../../data/planespottersPhoto.js';
import {
  ENRICH_AMBIENT_BUDGET_CEIL,
  ENRICH_AMBIENT_REFILL_TOKENS,
  ENRICH_AMBIENT_REFILL_WINDOW_MS,
  ENRICH_AMBIENT_PER_SWEEP,
} from './policy.js';

/** A contact counts as on screen while a sphere this big around it is (m). */
const AMBIENT_CULL_RADIUS_M = 1;
/** Photo or route lookups whose outcome is remembered per session, oldest dropped first. */
const LOOKUP_CACHE_LIMIT = 500;

function rememberLookup(lookups, key, outcome) {
  lookups.delete(key);
  lookups.set(key, outcome);
  if (lookups.size > LOOKUP_CACHE_LIMIT)
    lookups.delete(lookups.keys().next().value);
}

/**
 * The layer's enrichment: lookups that add to a contact's record.
 * @param {object} context The layer's parts context.
 * @param {object} [context.historyWrites] The in-place edits this part makes
 *   to a contact's history (./historyWrites.js's, by default), for a caller
 *   that keeps a copy of the histories.
 */
export function createEnrichment({
  flightState,
  services,
  parts,
  layer,
  resolveAsset,
  historyWrites = ownHistoryWrites,
}) {
  const { stand: standHistory } = historyWrites;
  const { isMilitaryIcao } = services.militaryRegistry;
  const { isTr3b } = services.aircraftPresentation;
  const _enqueueEnrich = flightState._enrich.enqueue;

  /**
   * Put a station on the ground floor under it, when that floor is known: its
   * record and every fix it is drawn from. Whether it moved.
   * @param {string} icao24
   * @returns {boolean}
   */
  function _placeStation(icao24) {
    const grounded = flightState.records.groundStation(icao24);
    if (!grounded) return false;
    flightState._grounded.add(icao24);
    flightState._groundSnap.forget(icao24);
    // A station is fixed: each fix it was drawn from stands on the ground.
    standHistory(flightState._positionHistory, icao24, grounded.toM);
    return true;
  }

  /** Stations waiting for the ground floor under them, by floor cell:
   *  one request per cell, however many stations stand in it. */
  const stationFloorWaits = new Map();

  /**
   * Stand a contact a lookup found to be a ground station on the drawn ground:
   * its record and every fix it is drawn from move to the ground floor under
   * it (`FlightRecords.groundStation`). With that floor not yet known, it is
   * asked for, with no deadline (`resolveGroundFloorCells`), and the station is
   * placed when it lands, however late; until then it stays where it is drawn.
   * The wait ends when the layer stops, whether or not the request ever
   * settles. Whether it moved now.
   * @param {string} icao24
   * @returns {boolean}
   */
  function _groundStation(icao24) {
    if (_placeStation(icao24)) return true;
    const meta = flightState.records.data.get(icao24);
    const ground = services.groundFloor;
    const resolve = ground?.resolveGroundFloorCells;
    if (
      !meta ||
      !resolve ||
      !Number.isFinite(meta.rawLat) ||
      !Number.isFinite(meta.rawLon) ||
      Number.isFinite(ground.cachedGroundFloor?.(meta.rawLat, meta.rawLon))
    )
      return false;
    const cell = ground.coarseFloorCoord?.(meta.rawLat, meta.rawLon) ?? {
      lat: meta.rawLat,
      lon: meta.rawLon,
    };
    const key = `${cell.lat},${cell.lon}`;
    const waiting = stationFloorWaits.get(key);
    if (waiting) {
      waiting.add(icao24);
      return false;
    }
    const stations = new Set([icao24]);
    stationFloorWaits.set(key, stations);
    const lifetime = flightState.lifetime;
    const { signal } = lifetime;
    let onAbort;
    const stopped = new Promise((done) => {
      onAbort = done;
      if (signal.aborted) done();
      else signal.addEventListener('abort', done, { once: true });
    });
    // Not the bounded wait: it gives up while the floor is still on its way.
    const landed = Promise.resolve()
      .then(() => resolve([{ lat: meta.rawLat, lon: meta.rawLon }], { signal }))
      .catch(() => {
        /* unresolved: the next report places it */
      });
    Promise.race([landed, stopped]).then(() => {
      signal.removeEventListener('abort', onAbort);
      if (stationFloorWaits.get(key) === stations)
        stationFloorWaits.delete(key);
      if (signal.aborted || lifetime !== flightState.lifetime) return;
      for (const id of stations) {
        const now = flightState.records.data.get(id);
        if (!now || !isStationClass(now.klass) || !_placeStation(id)) continue;
        if (!flightState._icons?.has(id)) continue;
        parts.icons._applyIconPresentation(id);
        parts.icons._planIcon(id);
        parts.rendering._syncModelToClass(id);
      }
    });
    return false;
  }

  function _requestTypeEnrichment(icao24, priority = false) {
    if (!/^[0-9a-f]{6}$/i.test(icao24)) return;
    _enqueueEnrich(
      `t:${icao24}`,
      { kind: 'type', id: icao24.toLowerCase() },
      (data) => {
        const meta = flightState.records.data.get(icao24);
        if (!meta) {
          // Hidden by its category: its kept airframe takes the answer. Gone
          // altogether: it may be asked again when it is seen.
          if (!flightState.records.keepLookedUpType(icao24, data))
            flightState._enrich.forget(`t:${icao24}`);
          return;
        }
        // A looked-up type outranks the feed's own from now on, unless the
        // aircraft's flight proves it wrong: then neither it nor its name shows.
        const wrongType = wrongAircraftType(
          data.typeCode,
          meta.velocity,
          meta.altitude ?? meta.geoAltitudeM,
          meta.wrongType,
        );
        meta.wrongType ??= wrongType;
        const believed = !data.typeCode || data.typeCode !== wrongType;
        if (data.typeCode && believed) {
          meta.typeCode = data.typeCode;
          meta.typeLookedUp = true;
        }
        if (believed) meta.typeName = data.typeName || meta.typeName;
        meta.registration = data.registration || meta.registration;
        if (meta.typeCode) {
          // A ground transmitter or a feed's station stays one whatever type
          // the lookup gives.
          const klass = classifyAircraft({
            typeCode: meta.stationType ?? meta.typeCode,
            category: meta.category,
            callsign: meta.callsign,
            onGround: meta.onGround,
            transmitter: meta.transmitter,
            wrongType: meta.wrongType,
          });
          if (klass !== meta.klass) {
            const previous = meta.klass;
            meta.klass = klass;
            // Found to be a ground station: it stands on the drawn ground as
            // soon as the floor under it is known, not at the height it was
            // reported at until its next report.
            const grounded = isStationClass(klass) && _groundStation(icao24);
            // Now in a hidden category: it goes, as at the next poll.
            if (
              parts.categories &&
              !parts.categories.reclassified(icao24, meta, previous)
            )
              return;
            parts.icons._applyIconPresentation(icao24);
            if (grounded) parts.icons._planIcon(icao24);
          }
          // A type the airline/type filter leaves out goes too, though its
          // category is shown.
          if (parts.categories?.refilter?.(icao24)) return;
          // The type picks the fleet model and its length — resync the live
          // model, any in-flight load, and the tracked standalone model.
          parts.rendering._syncModelToClass(icao24);
        }
        if (icao24 === flightState._trackedIcao && flightState._trackedEntity)
          parts.tracking._updateTrackedLabelModel(icao24);
      },
      priority,
    );
  }

  /** Callsign → where its route lookup stands (`_aircraftRouteStatus`). */
  const routeLookups = new Map();

  /** The callsign an aircraft's route is looked up by, or '' when it has none:
   *  airline-style only (LLL + digit); GA tails won't resolve. */
  function _routeCallsign(icao24) {
    const cs = String(flightState.records.data.get(icao24)?.callsign || '')
      .trim()
      .toUpperCase();
    return AIRLINE_CALLSIGN.test(cs) ? cs : '';
  }

  function _requestRouteEnrichment(icao24) {
    const cs = _routeCallsign(icao24);
    if (!cs) return;
    const queued = _enqueueEnrich(
      `r:${cs}`,
      { kind: 'route', id: cs },
      (data) => {
        rememberLookup(
          routeLookups,
          cs,
          data.origin && data.destination ? 'found' : 'missing',
        );
        const meta = flightState.records.data.get(icao24);
        if (!meta) return;
        // A late answer for a callsign the plane no longer flies is dropped.
        if (
          String(meta.callsign || '')
            .trim()
            .toUpperCase() !== cs
        )
          return;
        meta.routeCallsign = cs;
        meta.airline = data.airline || meta.airline;
        if (data.origin && data.destination)
          meta.route = { origin: data.origin, destination: data.destination };
        if (icao24 === flightState._trackedIcao && flightState._trackedEntity)
          parts.tracking._updateTrackedLabelModel(icao24);
      },
      true, // only the tracked plane and an open card ask: front of the queue
      null,
      (error) => rememberLookup(routeLookups, cs, error ? 'failed' : 'missing'),
    );
    if (queued) rememberLookup(routeLookups, cs, 'pending');
  }

  /**
   * Where the lookup of an aircraft's route stands: 'pending', 'found',
   * 'missing' (answered, with no route) or 'failed'; null when it was never
   * asked for, or is never looked up (no airline-style callsign).
   * @param {string} icao24
   * @returns {?string}
   */
  function _aircraftRouteStatus(icao24) {
    const cs = _routeCallsign(
      String(icao24 ?? '')
        .trim()
        .toLowerCase(),
    );
    const status = routeLookups.get(cs) ?? null;
    // A lookup the queue dropped (the layer stopped) did not answer.
    return status === 'pending' && !flightState._enrich.held(`r:${cs}`)
      ? 'failed'
      : status;
  }

  /** Hex → `{status, photo?}`: where each aircraft's photo lookup stands
   *  ('pending', 'found' or 'missing') and the photo it found. */
  const photoLookups = new Map();

  /** Whether the aircraft `id` (lower-case hex) is ever looked up for a photo. */
  function _photoLookedUp(id) {
    return /^[0-9a-f]{6}$/.test(id) && !isMilitaryIcao(id) && !isTr3b(id);
  }

  /** An aircraft's photo from Planespotters, asked once per hex at the front
   *  of the queue like its route: for the tracked plane, and for an aircraft
   *  whose card opens. A miss is final; a temporary failure is asked again
   *  after the cool-down. A military aircraft or a converted TR-3B is never
   *  looked up. The answer is read with `parsePlanespottersPhoto` whatever
   *  shape the source returns (the upstream answer, a server's cached shape,
   *  or an already-read photo), so only a checked photo is ever stored. */
  function _requestPhotoEnrichment(icao24) {
    if (!/^[0-9a-f]{6}$/i.test(icao24)) return;
    const id = icao24.toLowerCase();
    if (!_photoLookedUp(id) || photoLookups.get(id)?.status === 'found') return;
    const queued = _enqueueEnrich(
      `p:${id}`,
      { kind: 'photo', id },
      (data) => {
        const { src, width, height, photographer, link } = data;
        const photo = { src, width, height, photographer, link };
        rememberLookup(photoLookups, id, { status: 'found', photo });
        const meta = flightState.records.data.get(id);
        if (meta) meta.photo = { ...photo };
      },
      true,
      parsePlanespottersPhoto,
      () => rememberLookup(photoLookups, id, { status: 'missing' }),
    );
    if (queued) rememberLookup(photoLookups, id, { status: 'pending' });
  }

  /**
   * An aircraft's checked photo, once its lookup found one; null for a
   * military aircraft or a converted TR-3B.
   * @param {string} icao24
   * @returns {?{src: string, width: ?number, height: ?number,
   *   photographer: string, link: string}}
   */
  function _aircraftPhoto(icao24) {
    const id = String(icao24 ?? '')
      .trim()
      .toLowerCase();
    if (!_photoLookedUp(id)) return null;
    const photo =
      photoLookups.get(id)?.photo ?? flightState.records.data.get(id)?.photo;
    return photo ? { ...photo } : null;
  }

  /**
   * Where an aircraft's photo lookup stands: 'pending', 'found' or
   * 'missing'; null when it was never asked for, or is never looked up (a
   * military aircraft, a converted TR-3B).
   * @param {string} icao24
   * @returns {?string}
   */
  function _aircraftPhotoStatus(icao24) {
    const id = String(icao24 ?? '')
      .trim()
      .toLowerCase();
    if (!_photoLookedUp(id)) return null;
    const entry = photoLookups.get(id);
    if (!entry) return flightState.records.data.get(id)?.photo ? 'found' : null;
    // A lookup the queue dropped (the layer stopped) did not answer.
    if (entry.status === 'pending' && !flightState._enrich.held(`p:${id}`))
      return 'missing';
    return entry.status;
  }

  /** QA seam: headless harnesses (scripts/qa-enrich-ambient.mjs) shrink the
   *  bucket knobs via window.__GEV_ENRICH_AMBIENT_QA = {ceil, refillTokens,
   *  windowMs} — they cannot wait out a real 5-minute window. Read lazily each
   *  refill so a pre-boot override (or a mid-run windowMs swap) applies.
   *  Production never sets this; the constants above are the defaults. */

  function _ambientBudgetKnobs() {
    const o =
      (typeof window !== 'undefined' && window.__GEV_ENRICH_AMBIENT_QA) || null;
    return {
      ceil:
        Number.isFinite(o?.ceil) && o.ceil > 0
          ? o.ceil
          : ENRICH_AMBIENT_BUDGET_CEIL,
      refillTokens:
        Number.isFinite(o?.refillTokens) && o.refillTokens > 0
          ? o.refillTokens
          : ENRICH_AMBIENT_REFILL_TOKENS,
      windowMs:
        Number.isFinite(o?.windowMs) && o.windowMs > 0
          ? o.windowMs
          : ENRICH_AMBIENT_REFILL_WINDOW_MS,
    };
  }

  /** Advance the token bucket: add refillTokens per FULLY elapsed window since
   *  the anchor, clamp at the ceiling, and move the anchor forward by the whole
   *  windows consumed (while the bucket sits full this still advances, so idle
   *  time never banks more than one bucket's worth of burst). */

  function _refillAmbientBudget(nowMs) {
    const { ceil, refillTokens, windowMs } = _ambientBudgetKnobs();
    if (!flightState._enrichAmbientRefillAnchorMs) {
      flightState._enrichAmbientRefillAnchorMs = nowMs;
      return;
    }
    const windows = Math.floor(
      (nowMs - flightState._enrichAmbientRefillAnchorMs) / windowMs,
    );
    if (windows <= 0) return;
    flightState._enrichAmbientBudget = Math.min(
      ceil,
      flightState._enrichAmbientBudget + windows * refillTokens,
    );
    flightState._enrichAmbientRefillAnchorMs += windows * windowMs;
  }

  function _sweepAmbientEnrichment() {
    _refillAmbientBudget(Date.now());
    if (
      flightState._enrichAmbientBudget <= 0 ||
      !flightState._viewer ||
      !flightState._icons?.show
    )
      return;
    try {
      // What is on screen, from the camera's pose: past the limb or outside
      // the view frustum is not looked at.
      const pose = findCamera(flightState._viewer)?.pose();
      if (!pose) return;
      const camPos = pose.position;
      const occluder = horizonFrom(camPos);
      const planes = frustumPlanes(pose);
      const position = vec();
      const cand = [];
      const icons = flightState._icons;
      const t = parts.icons._displayMs();
      for (const icao24 of icons.ids()) {
        // Answered, queued, negative this session, or cooling down after a
        // failure: never spend a token on it.
        if (flightState._enrich.held(`t:${icao24}`)) continue;
        const meta = flightState.records.data.get(icao24);
        if (meta?.typeCode && (meta.typeFromDatabase || meta.typeName))
          continue; // database answered, or named
        if (!/^[0-9a-f]{6}$/i.test(icao24)) continue; // adsbdb keys are 6-char hex only
        if (flightState.records.data.get(icao24)?.onGround) continue; // ground traffic never spends ambient budget (click-to-enrich still works)
        if (!icons.position(icao24, t, position)) continue;
        if (!occluder.isPointVisible(position)) continue; // beyond the limb
        if (sphereOutside(planes, position, AMBIENT_CULL_RADIUS_M)) continue; // off-screen
        cand.push([icao24, distanceSquared(camPos, position)]);
      }
      // Untyped contacts a hidden category dropped: a type may move them into
      // a shown one.
      const hidden = [];
      for (const [icao24, hiddenPosition] of flightState._hiddenFixes ?? []) {
        if (flightState._enrich.held(`t:${icao24}`)) continue;
        if (!/^[0-9a-f]{6}$/i.test(icao24)) continue;
        if (!occluder.isPointVisible(hiddenPosition)) continue;
        if (sphereOutside(planes, hiddenPosition, AMBIENT_CULL_RADIUS_M))
          continue;
        hidden.push([icao24, distanceSquared(camPos, hiddenPosition)]);
      }
      cand.sort((a, b) => a[1] - b[1]); // nearest first — what the user is looking at resolves first
      hidden.sort((a, b) => a[1] - b[1]);
      const queue = [...cand, ...hidden];
      const n = Math.min(
        queue.length,
        ENRICH_AMBIENT_PER_SWEEP,
        flightState._enrichAmbientBudget,
      );
      for (let i = 0; i < n; i++) {
        flightState._enrichAmbientBudget -= 1;
        _requestTypeEnrichment(queue[i][0]); // non-priority: fills the back of the queue
      }
    } catch {
      /* ambient enrichment is best-effort — never disturb the poll loop */
    }
  }
  return {
    _enqueueEnrich,
    _requestTypeEnrichment,
    _requestRouteEnrichment,
    _aircraftRouteStatus,
    _requestPhotoEnrichment,
    _aircraftPhoto,
    _aircraftPhotoStatus,
    _ambientBudgetKnobs,
    _sweepAmbientEnrichment,
    /** Stations waiting for their ground floor (tests). */
    _stationFloorWaitCount: () =>
      [...stationFloorWaits.values()].reduce((n, set) => n + set.size, 0),
  };
}
