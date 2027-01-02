import { distance } from '../../geo/vector.js';
import { canvasOf, findCamera } from '../../render/rendererOf.js';
import { t, msg } from '../../i18n/index.js';
import { vesselCockpitInfo, vesselRecordFixAgeSec } from './cockpitSubject.js';
import { finiteNumber } from './records.js';
import {
  NON_VESSEL_STYLES,
  VESSEL_OVERLAY_SOURCE_ID,
  vesselTypeCss,
} from '../../data/vesselLabels.js';
import {
  isStationaryMarkKind,
  nonVesselKind,
  normalizeMmsi,
  vesselCategory,
} from '../../data/vesselTypes.js';
import { recordMarkKind } from './rendering.js';
import {
  resolveRecordFlagIso,
  resolveVesselCategoryForRecord,
} from '../../data/spotlight.js';
import { greatCircleMeters } from '../../geoDistance.js';
import {
  AIS_DEGRADED_STATUSES,
  AIS_REFUSED_STATUSES,
  AIS_HEALTHY_STATUSES,
  AIS_STATUS_REASON,
  AIS_ZOOM_IN_HINT,
  AIS_ZOOM_IN_STATUS,
  REFRESH_MS,
  FOCUS_EVIDENCE_DEV,
  VESSEL_LIFT_M,
  followsClock,
} from './policy.js';
import { locateOnTrack } from '../../data/locate.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import { createLightPoints } from '../../data/lightPoints.js';
import { declareDetectionFields } from '../../data/detectionFields.js';
import { IconSizer } from '../../data/iconTrueSize.js';

/**
 * A vessel's detection object, kept across passes. Made with every field a
 * pass writes on it, in the order it writes them, then detection's own
 * (`declareDetectionFields`): every one is one shape, so its numbers (its
 * bracket) are written in place, not boxed. Fields a pass reads before it
 * writes them start undefined, as unwritten.
 */
class DetectableVessel {
  constructor(sourceId, cardSourceId, cardEntryId) {
    this.sourceId = sourceId;
    this.type = 'SEA';
    // Detection hides the callout while this card paints. A record keeps
    // its card identity (an unkeyed one is rebuilt every poll).
    this.cardSourceId = cardSourceId;
    this.cardEntryId = cardEntryId;
    this.position = null;
    this.bracketHalfWidth = 0;
    this.bracketHalfHeight = 0;
    this.skipLabel = false;
    this.shipType = undefined;
    this.typeBroad = undefined;
    this.virtual = false;
    this.sarAircraft = false;
    this.altitudeM = null;
    this.mmsi = undefined;
    this.flagCode = undefined;
    this.flag = undefined;
    this.country = undefined;
    this.name = undefined;
    // Numbers from the first: a field made undefined boxes every number
    // later written into it.
    this.lat = Number.NaN;
    this.lon = Number.NaN;
    this.headingDeg = Number.NaN;
    this.id = undefined;
    this._labelType = undefined;
    this.klass = undefined;
    this._labelSpeed = undefined;
    this.metric = undefined;
    declareDetectionFields(this);
  }
}

// ingestion.js is a portable export (package.json) and writes English labels
// into state; translate the known ones here, pass anything else through.
const FEED_STATE_LABEL_KEYS = Object.freeze({
  'refreshing...': msg('refreshing...'),
  'loading...': msg('loading...'),
  'awaiting first AIS position…': msg('awaiting first AIS position…'),
});

function localizeFeedLabel(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return raw;
  const key = FEED_STATE_LABEL_KEYS[raw.trim()];
  return key ? t(key) : raw;
}

const UUID_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CIVILIAN_CATALOGUE_CATEGORIES = new Set([
  'cargo',
  'tankers',
  'passenger',
  'fishing',
  'leisure',
]);

/** Whether a record is a civilian vessel the Bridge may step to, by category. */
function civilianCatalogueVessel(record) {
  return Boolean(
    record && CIVILIAN_CATALOGUE_CATEGORIES.has(vesselCategory(record)),
  );
}

export function createQueries({
  vesselState,
  services,
  parts: components,
  layer,
}) {
  const { state } = vesselState;
  const { formatKnots } = services.labels;

  /** Whether the map shows `record`: its category is not hidden by the row's toggles. */
  const shown = (record) => components.rendering.categoryShown(record);
  // A station whose ground has not arrived is not drawn anywhere yet.
  const groundPending = (record) =>
    components.rendering.getVisual?.(record)?.groundUnknown === true;

  /** A radar contact's colour: what it is when it is not a vessel, else its ship type's. */
  function radarColor(record) {
    const mark = nonVesselKind(record);
    return mark ? NON_VESSEL_STYLES[mark].css : vesselTypeCss(record.type);
  }

  const radarName = (record) => String(record.name || record.mmsi || '');

  /** A record as a radar row; a ship with no id still needs a key of its own. */
  function radarContact(record, index) {
    const stale = (record.missedRefreshes || 0) > 0;
    return {
      id: record.id ? String(record.id) : `unkeyed:${index}`,
      name: radarName(record),
      latitude: record.lat,
      longitude: record.lon,
      course: finiteNumber(record.course),
      heading: finiteNumber(record.heading),
      type: String(record.type || ''),
      color: radarColor(record),
      stale,
      // How old the fix of a vessel missing from recent refreshes is.
      ...(stale
        ? { fixAgeSec: vesselRecordFixAgeSec(record, vesselState.recordsNow()) }
        : {}),
    };
  }

  /**
   * The vessel keyed `id`, else the first whose MMSI is `id`, both read as
   * nine digits (`normalizeMmsi`): a link or a caller that names a vessel by
   * its MMSI still finds it. A share link
   * carries a UUID key in lowercase, so a UUID matches in any case.
   * @param {string} id
   * @returns {object|null}
   */
  function recordFor(id) {
    const record = state.records.byId?.get(id);
    if (record) return record;
    if (UUID_KEY.test(id)) {
      const wanted = id.toLowerCase();
      for (const candidate of state.records.byId?.values() ?? [])
        if (candidate.id.toLowerCase() === wanted) return candidate;
      return null;
    }
    if (!/^\d{1,10}$/.test(id)) return null;
    // A link made before MMSIs were padded names a coast station or group by
    // its seven or eight digits.
    const wanted = normalizeMmsi(id);
    for (const candidate of state.records.byId?.values() ?? [])
      if (normalizeMmsi(candidate.mmsi) === wanted) return candidate;
    return null;
  }

  /**
   * Each vessel's detection object, reused while its record is (made anew
   * when the layer is switched off, `forgetDetection`).
   */
  let detectionObjects = new WeakMap();

  /** Camera pose and viewport height for true-size bracket sizing, read once per sweep. */
  const view = { pose: null, viewportHeight: 0 };
  // Sizes each vessel's bracket against the camera a pass reads once.
  const sizer = new IconSizer();

  function readCameraPosition() {
    if (!state.viewer) return null;
    const cam = findCamera(state.viewer);
    view.pose = cam?.pose?.() ?? null;
    view.viewportHeight = Number(canvasOf(state.viewer)?.clientHeight) || 0;
    return view.pose?.position ?? cam?.position ?? null;
  }

  /**
   * Whether the bridge can select this vessel right now. Shared by the
   * Previous button's state and the step itself.
   * @param {string} id Vessel id.
   * @returns {boolean}
   */
  function bridgeSelectable(id) {
    const target = recordFor(String(id));
    return Boolean(
      civilianBridge() &&
      String(target?.id) !== state.cockpitSubjectId &&
      bridgeTarget(target),
    );
  }

  /**
   * Whether the ridden ship is a civilian vessel whose bridge may step to
   * others: the feed is on and the subject's category qualifies.
   * @returns {boolean}
   */
  function civilianBridge() {
    const subject = state.cockpitSubjectId;
    return Boolean(
      state.feed.enabled &&
      subject &&
      civilianCatalogueVessel(recordFor(subject)),
    );
  }

  /**
   * Whether a record is a vessel the bridge may step to: keyed, civilian,
   * fresh, shown and drawn on known ground.
   * @param {object|null} record
   * @returns {boolean}
   */
  function bridgeTarget(record) {
    return Boolean(
      record?.id &&
      civilianCatalogueVessel(record) &&
      !(record.missedRefreshes > 0) &&
      shown(record) &&
      !groundPending(record),
    );
  }

  /**
   * A vessel's detection object where it is drawn now (its icon, or its
   * model on the water), or null when it is not drawn: past the horizon, not
   * there yet at the time drawn, or the ship the bridge camera rides with
   * its icon hidden (drawn as its model, it still counts).
   * @param {Object} record
   * @param {{x: number, y: number, z: number}|null} [camPos]
   * @returns {Object|null}
   */
  function detectableObject(record, camPos = undefined) {
    const visual = components.rendering.getVisual(record);
    if (!visual.visible) return null;
    if (
      state.cockpitSubjectId &&
      record.id === state.cockpitSubjectId &&
      !visual.modelOwnsVisual
    )
      return null;
    components.rendering.readVesselNow(record);
    const position = visual.position;
    if (!position) return null;
    let object = detectionObjects.get(record);
    if (!object) {
      object = new DetectableVessel(
        record.id,
        VESSEL_OVERLAY_SOURCE_ID,
        components.cards.vesselOverlayEntryId(record),
      );
      detectionObjects.set(record, object);
    }
    // A lone lookup reads the camera itself; a pass has set the sizer.
    if (camPos === undefined) {
      const eye = readCameraPosition();
      sizer.view(view.pose, eye, view.viewportHeight);
    }
    object.position = position;
    components.rendering.sizeDetectionBracket(
      object,
      record,
      position,
      view.pose,
      sizer,
    );
    object.skipLabel = record === state.selectedRecord;
    object.shipType = record.type;
    object.typeBroad = record.typeBroad;
    object.virtual = Boolean(record.virtual);
    object.sarAircraft = Boolean(record.sarAircraft);
    object.altitudeM =
      typeof record.altitudeM === 'number' &&
      Number.isFinite(record.altitudeM) &&
      record.altitudeM >= 0 &&
      record.altitudeM < 4095
        ? record.altitudeM
        : null;
    object.mmsi = record.mmsi;
    object.flagCode = record.flagCode;
    object.flag = record.flag;
    object.country = record.country;
    object.name = record.name;
    object.lat = Number.isFinite(visual.drawnLat)
      ? visual.drawnLat
      : record.lat;
    object.lon = Number.isFinite(visual.drawnLon)
      ? visual.drawnLon
      : record.lon;
    object.headingDeg = Number.isFinite(record.heading)
      ? record.heading
      : Number.isFinite(record.course)
        ? record.course
        : Number.NaN;
    // Text is rebuilt only when what it shows changes in place.
    const name = record.name || record.mmsi || 'VESSEL';
    if (object.id !== name) object.id = name;
    if (object._labelType !== record.type) {
      object._labelType = record.type;
      object.klass = record.type
        ? String(record.type).toUpperCase().slice(0, 14)
        : undefined;
    }
    if (object._labelSpeed !== record.speed) {
      object._labelSpeed = record.speed;
      object.metric = formatKnots(record.speed); // record.speed is knots
    }
    return object;
  }

  /**
   * The layer's count: the feed's, less the records of hidden categories
   * (the row's toggles), which the map does not show, but with the selected
   * vessel and the one the bridge rides, which it does. Read from the last
   * visibility pass's tally; records it did not count are walked.
   * @returns {number}
   */
  function shownCount() {
    const categories = vesselState.categories;
    if (!Object.values(categories).includes(false)) return state.feed.count;
    let count = 0;
    let tallied = 0;
    for (const [category, n] of vesselState.categoryCounts) {
      tallied += n;
      if (categories[category] !== false) count += n;
    }
    for (const id of new Set([
      state.selectedRecord?.id,
      state.cockpitSubjectId,
    ])) {
      const record = id ? state.records.byId.get(id) : null;
      if (
        record &&
        categories[components.rendering.categoryOf(record)] === false
      )
        count += 1;
    }
    if (tallied !== state.records.all.length) {
      count = 0;
      for (const record of state.records.all)
        if (components.rendering.categoryShown(record)) count += 1;
    }
    return Math.min(count, state.feed.count);
  }

  /**
   * Seconds until the server's next reconnect attempt, or 0 when none is
   * scheduled. Mirrors the flights layer's `retryInSec` chip affordance.
   * @returns {number}
   */

  function aisRetryInSec() {
    // A rejected key is terminal until someone changes it; an hour-long
    // countdown would imply waiting is the fix.
    if (AIS_REFUSED_STATUSES.has(state.feed.transportStatus)) return 0;
    const at = Number(state.feed.nextAttemptAt);
    if (!Number.isFinite(at) || at <= 0) return 0;
    return Math.max(0, Math.ceil((at - vesselState._aisRuntime.now()) / 1000));
  }

  /**
   * Chip text for a feed the server has reported as not delivering, as English
   * data: voice, the analyst and the HUD summary read it, and the Layers panel
   * shows it in the UI language (translateFeedError, ui/statusText.js).
   * @param {string} status - 'stale' | 'reconnecting' | 'down'
   * @param {Object} payload - Parsed /api/vessels JSON.
   * @returns {string}
   */

  function describeDegradedAisFeed(status, payload) {
    if (status === 'auth-failed') {
      // Actionable, not a countdown: retrying cannot fix a rejected credential,
      // so the chip asks the operator to do the one thing that can.
      return msg('API key rejected — check AISSTREAM_API_KEY');
    }
    if (status === 'config-error') {
      // The server's own sentence names the setting to change.
      return t('feed settings rejected — {detail}', {
        detail: String(payload?.error ?? '').trim(),
      });
    }
    if (status === 'stale') {
      const silentSec = Math.round(Number(payload?.silentForMs) / 1000);
      return Number.isFinite(silentSec) && silentSec > 0
        ? `feed silent ${silentSec}s — no AIS data`
        : msg('feed silent — no AIS data');
    }
    const attempt = Number(payload?.reconnectAttempt);
    if (Number.isFinite(attempt) && attempt >= 1)
      return status === 'down'
        ? `feed down — retrying slowly (attempt ${attempt})`
        : `reconnecting to feed… (attempt ${attempt})`;
    return status === 'down'
      ? msg('feed down — retrying slowly')
      : msg('reconnecting to feed…');
  }

  /**
   * Derive a surfaced error string from an /api/vessels payload, or null when the
   * feed has accepted product data. Socket transport, message receipt, and usable
   * vessel positions are separate health stages: an open socket with no message
   * or no accepted positions must not read as a fresh successful update.
   *
   * @param {Object|null|undefined} payload - Parsed /api/vessels JSON.
   * @param {number} acceptedRowCount - Number of rows accepted by vessel normalization.
   * @returns {string|null} A short reason for the chip, or null if healthy.
   */

  function deriveAisFeedError(payload, acceptedRowCount) {
    const status =
      payload && typeof payload.status === 'string' ? payload.status : null;
    // A feed the server reports as not delivering outranks the row count: the
    // cached vessels on screen are exactly what makes an outage invisible.
    if (status && AIS_DEGRADED_STATUSES.has(status)) {
      return describeDegradedAisFeed(status, payload);
    }
    if (acceptedRowCount > 0) return null; // accepted rows may be stale while reconnecting, but remain usable
    if (AIS_HEALTHY_STATUSES.has(status)) {
      return payload?.lastMessageAt
        ? msg('awaiting usable AIS positions…')
        : msg('awaiting first AIS message…');
    }
    if (!status) return null;
    const detail =
      typeof payload.error === 'string' && payload.error.trim()
        ? payload.error.trim()
        : '';
    // The reasons are English in policy.js (msg) and stay English here; the
    // Layers panel shows them in the UI language.
    const reason = AIS_STATUS_REASON[status] || msg('feed unavailable');
    return detail && !AIS_STATUS_REASON[status]
      ? `${reason} (${detail})`
      : reason;
  }

  /** True when a raw AIS row can enter the production vessel normalizer. */

  function hasUsableVesselCoordinates(row) {
    const lat = Number(row?.lat);
    const lon = Number(row?.lon);
    return (
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      Math.abs(lat) <= 90 &&
      Math.abs(lon) <= 180
    );
  }

  /**
   * Classify one server snapshot before any destructive reconciliation.
   * @param {Object|null|undefined} payload - Parsed /api/vessels payload.
   * @returns {{emptyCoverage: boolean, transportStatus: string|null, lastMessageAt: number|string|null,
   *   rawRows: Array<Object>, acceptedRows: Array<Object>, rawRowCount: number,
   *   acceptedRowCount: number, error: string|null}}
   */

  function classifyAisFeedSnapshot(payload) {
    const rawRows = Array.isArray(payload?.rows) ? payload.rows : [];
    const acceptedRows = rawRows.filter(hasUsableVesselCoordinates);
    const transportStatus =
      typeof payload?.status === 'string' ? payload.status : null;
    const lastMessageAt = payload?.lastMessageAt ?? null;
    const acceptedRowCount = acceptedRows.length;
    // No vessels is an answer, not a feed still to deliver: an area read with
    // none in it, or a view too wide to be read.
    const emptyCoverage =
      rawRows.length === 0 &&
      (transportStatus === AIS_ZOOM_IN_STATUS ||
        (payload?.rawRowCount === 0 &&
          payload?.complete === true &&
          payload?.freshness === 'current' &&
          AIS_HEALTHY_STATUSES.has(transportStatus) &&
          Number.isFinite(Number(lastMessageAt)) &&
          Number(lastMessageAt) > 0));
    return {
      emptyCoverage,
      transportStatus,
      lastMessageAt,
      rawRows,
      acceptedRows,
      rawRowCount:
        Number.isInteger(payload?.rawRowCount) &&
        payload.rawRowCount >= rawRows.length
          ? payload.rawRowCount
          : rawRows.length,
      acceptedRowCount,
      error: emptyCoverage
        ? null
        : deriveAisFeedError(payload, acceptedRowCount) ||
          (acceptedRowCount === 0
            ? msg('awaiting usable AIS positions…')
            : null),
    };
  }

  /**
   * Map one internal vessel record to a plain JSON-safe analyst record
   * (analyst query engine seam). Pure — no renderer types. Missing/unknown
   * fields are null, never NaN/undefined. navStatus is always null: the
   * /api/vessels proxy does not surface AIS NavigationalStatus, so it
   * cannot be derived client-side.
   * @param {Object|null|undefined} record - `state.records.byId`/`state.records.all` entry.
   * @returns {{id: string|null, vesselId: string|null, mmsi: string|null,
   *   imo?: string, name: string|null,
   *   lat: number|null, lon: number|null, speedKts: number|null,
   *   courseDeg: number|null, shipType: string|null, typeBroad: string|null,
   *   length: number|null, beam: number|null, destination: string|null,
   *   virtual: boolean, sarAircraft?: boolean, altitudeM?: number,
   *   navStatus: null}}
   */

  function mapAnalystRecord(record) {
    const num = (v) => (Number.isFinite(v) ? v : null);
    const text = (v) => {
      const t = String(v ?? '').trim();
      return t || null;
    };
    const vesselId = text(record?.id);
    const mmsi = text(record?.mmsi);
    const name = text(record?.name);
    const imo = text(record?.imo);
    return {
      // A display label, as every layer's analyst `id` is; `vesselId` is the
      // key and `mmsi` the vessel's MMSI when known.
      id: name || mmsi || vesselId,
      vesselId,
      mmsi,
      ...(imo && { imo }),
      name,
      lat: num(record?.lat),
      lon: num(record?.lon),
      speedKts: num(record?.speed),
      courseDeg: num(record?.course),
      shipType: text(record?.type),
      vesselCategory: resolveVesselCategoryForRecord(record),
      flag: resolveRecordFlagIso('ais-live-vessels', record),
      // With the MMSI and destination, what its category is read from.
      typeBroad: text(record?.typeBroad),
      length: num(record?.length),
      beam: num(record?.beam),
      destination: text(record?.destination),
      virtual: record?.virtual === true,
      ...(record?.sarAircraft === true && { sarAircraft: true }),
      ...(num(record?.altitudeM) !== null &&
        num(record?.altitudeM) >= 0 &&
        num(record?.altitudeM) < 4095 && {
          altitudeM: num(record?.altitudeM),
        }),
      navStatus: null,
    };
  }

  /**
   * Ellipsoidal render height (m) for a water-surface object: the surface's
   * ellipsoidal height plus a small lift. At sea that is the local geoid
   * undulation N: the sea surface ≈ the geoid, which sits −106…+85 m off the
   * WGS84 ellipsoid worldwide (Rotterdam ≈ +45 m — at height 0 the tile sea
   * mesh occludes every chevron; Houston ≈ −27 m). Inland it is the lake's or
   * river's own level (tracking.currentWaterSurfaceM).
   * Pure seam, exported for unit tests.
   * @param {number|null|undefined} surfaceM - Surface height (m), or null/undefined while the geoid grid is cold.
   * @param {number} liftM - Lift above the water surface (m).
   * @returns {number} Ellipsoidal height h = surface + lift (surface treated as 0 when absent).
   */

  function vesselDatumHeightM(surfaceM, liftM) {
    return (Number.isFinite(surfaceM) ? surfaceM : 0) + liftM;
  }

  function normalizeSelectionId(value) {
    if (value === null || value === undefined) return null;
    const text = String(value).trim();
    return text || null;
  }
  const methods = {
    id: 'ais-live-vessels',

    name: 'Live AIS Vessels',

    icon: 'directions_boat',

    source: 'AIS',

    updateInterval: REFRESH_MS,

    /**
     * Find a vessel by id (UUIDs case-insensitively), MMSI (1–10 digits; the
     * first vessel with it) or else a case-insensitive name substring. A
     * vessel of a hidden category is not found.
     * @param {string|number} query Vessel id, MMSI or partial vessel name.
     * @returns {{ id: string, mmsi: string, name: string, position: {x: number, y: number, z: number}, latitude: number, longitude: number, speedKt: number|null, course: number|null, type: string }|null}
     */
    findByQuery(query) {
      if (query === null || query === undefined) return null;
      const records = state.records.all;
      if (!Array.isArray(records) || !records.length) return null;
      const q = String(query).trim();
      if (!q) return null;

      let record = recordFor(q);
      if (record && !shown(record)) record = null;
      if (!record && /^\d{1,10}$/.test(q)) {
        const wanted = normalizeMmsi(q);
        record =
          records.find((r) => normalizeMmsi(r.mmsi) === wanted && shown(r)) ||
          null;
      }
      if (!record) {
        const lower = q.toLowerCase();
        record =
          records.find(
            (r) =>
              shown(r) &&
              String(r.name || '')
                .toLowerCase()
                .includes(lower),
          ) || null;
      }
      if (!record) return null;

      const position = components.rendering.iconPosition(record);
      if (!position) return null;
      return {
        id: record.id,
        mmsi: record.mmsi,
        name: record.name,
        position,
        latitude: record.lat,
        longitude: record.lon,
        speedKt: record.speed,
        course: record.course,
        type: record.type,
      };
    },

    /**
     * Get vessels within a range of a point, sorted nearest-first.
     * @param {{x: number, y: number, z: number}} centerCartesian ECEF centre of the search.
     * @param {number} rangeM Max distance in meters (non-finite = unbounded).
     * @param {number} [maxCount=25] Maximum entries to return.
     * @returns {Array<{ id: string, mmsi: string, name: string, position: {x: number, y: number, z: number}, distanceM: number }>}
     */
    getNearby(centerCartesian, rangeM, maxCount = 25) {
      const records = state.records.all;
      if (!centerCartesian || !Array.isArray(records) || !records.length)
        return [];
      const range = Number.isFinite(rangeM) && rangeM > 0 ? rangeM : Infinity;
      const cap =
        Number.isFinite(maxCount) && maxCount > 0 ? Math.floor(maxCount) : 25;

      const entries = [];
      for (const record of records) {
        if (!Number.isFinite(record.lat) || !Number.isFinite(record.lon))
          continue;
        if (!components.rendering.categoryShown(record)) continue;
        const position = components.rendering.drawnPositionNow(record);
        if (!position) continue;
        const distanceM = distance(centerCartesian, position);
        if (!Number.isFinite(distanceM) || distanceM > range) continue;
        entries.push({
          id: record.id,
          mmsi: record.mmsi,
          name: record.name,
          position,
          distanceM,
        });
      }
      entries.sort((a, b) => a.distanceM - b.distanceM);
      return entries.slice(0, cap);
    },

    /**
     * Vessels the map shows around a point for the Cockpit bridge radar,
     * nearest first.
     * The ship whose bridge the Cockpit occupies is left out. Distances are
     * great-circle from the AIS positions, so no rendered visual is needed.
     * @param {number} lat Latitude of the centre, degrees.
     * @param {number} lon Longitude of the centre, degrees.
     * @param {number} rangeM Max distance in metres.
     * @param {number} [maxCount=60] Maximum entries to return.
     * @returns {Array<{ id: string, name: string, latitude: number,
     *   longitude: number, course: number|null, heading: number|null,
     *   type: string, color: string, stale: boolean }>} Empty while the
     *   layer is off. A ship with no id has an `unkeyed:` id.
     */
    getRadarContacts(lat, lon, rangeM, maxCount = 60) {
      const records = state.records.all;
      if (!state.feed.enabled || !Array.isArray(records) || !records.length)
        return [];
      if (!Number.isFinite(rangeM) || rangeM <= 0) return [];
      const cap =
        Number.isFinite(maxCount) && maxCount > 0 ? Math.floor(maxCount) : 60;
      const center = { lat, lon };
      const subject = state.cockpitSubjectId;
      const entries = [];
      records.forEach((record, index) => {
        if (subject && String(record.id) === subject) return;
        if (!shown(record)) return;
        const distanceM = greatCircleMeters(center, {
          lat: record.lat,
          lon: record.lon,
        });
        if (!Number.isFinite(distanceM) || distanceM > rangeM) return;
        entries.push({ record, index, distanceM });
      });
      entries.sort((a, b) => a.distanceM - b.distanceM);
      return entries
        .slice(0, cap)
        .map(({ record, index }) => radarContact(record, index));
    },

    /** One pass for the nearest unvisited bridge target and the nearest
     * shown civilian vessels beyond the radar range. */
    bridgeNeighbours(
      lat,
      lon,
      { excludeIds = [], beyondM = null, beyondLimit = 0 } = {},
    ) {
      const records = state.records.all;
      if (!Array.isArray(records) || !civilianBridge())
        return { next: null, beyond: [] };
      const cap = Math.floor(beyondLimit);
      const wantBeyond = cap > 0 && Number.isFinite(beyondM);
      const excluded = new Set(excludeIds.map(String));
      const center = { lat, lon };
      const entries = [];
      let next = null;
      records.forEach((record, index) => {
        if (String(record.id) === state.cockpitSubjectId) return;
        const target = !excluded.has(String(record.id)) && bridgeTarget(record);
        const listed =
          wantBeyond && shown(record) && civilianCatalogueVessel(record);
        if (!target && !listed) return;
        const distanceM = greatCircleMeters(center, {
          lat: record.lat,
          lon: record.lon,
        });
        if (!Number.isFinite(distanceM)) return;
        if (target && (!next || distanceM < next.distanceM))
          next = { record, index, distanceM };
        if (!listed || distanceM <= beyondM) return;
        if (entries.length === cap && distanceM >= entries[cap - 1].distanceM)
          return;
        let at = entries.length;
        while (at > 0 && distanceM < entries[at - 1].distanceM) at -= 1;
        entries.splice(at, 0, { record, index, distanceM });
        if (entries.length > cap) entries.pop();
      });
      const contact = ({ record, index, distanceM }) => ({
        ...radarContact(record, index),
        distanceM,
      });
      return { next: next && contact(next), beyond: entries.map(contact) };
    },

    /** See bridgeSelectable above. */
    bridgeSelectable,

    /**
     * A loaded vessel's name as the radar shows it (else its MMSI), or ''.
     * @param {string} id Vessel id.
     * @returns {string}
     */
    vesselName(id) {
      const record = recordFor(String(id));
      return record ? radarName(record) : '';
    },

    /** Select an eligible civilian vessel without letting the map take over the bridge camera. */
    selectBridgeVessel(id) {
      if (!bridgeSelectable(id)) return false;
      components.selection.selectVessel(recordFor(String(id)));
      return true;
    },

    /**
     * Whether this layer still carries a vessel, in O(1).
     *
     * Mirror of `flights.hasContact`: presence consumers must not infer absence
     * from the capped `getAllPositions` rows. Records are keyed by id.
     * A disabled layer keeps its records, so it must decline rather than answer
     * from data the user can no longer see.
     * @param {string} id Vessel id.
     * @returns {boolean|null} Presence, or null when the layer is disabled or
     *   holds no data and therefore cannot answer.
     */
    hasContact(id) {
      if (
        !state.feed.enabled ||
        !state.records.byId ||
        state.records.byId.size === 0
      )
        return null;
      if (!id) return false;
      return Boolean(recordFor(String(id).trim()));
    },

    /**
     * Drawn positions of up to `maxCount` loaded vessels; vessels not drawn
     * now are skipped.
     * @param {number} [maxCount=800] Maximum entries to return.
     * @returns {Array<{ id: string, label: string, position: {x: number, y: number, z: number}, latitude: number, longitude: number }>}
     */
    getAllPositions(maxCount = 800) {
      const result = [];
      const records = state.records.all;
      if (!Array.isArray(records)) return result;
      const cap =
        Number.isFinite(maxCount) && maxCount > 0 ? Math.floor(maxCount) : 800;

      for (const record of records) {
        if (result.length >= cap) break;
        if (!components.rendering.categoryShown(record)) continue;
        const position = components.rendering.drawnPositionNow(record);
        if (!position) continue;
        result.push({
          id: record.id,
          label: record.name || record.mmsi || record.id,
          position,
          latitude: record.lat,
          longitude: record.lon,
        });
      }
      return result;
    },

    /**
     * Snapshot the layer's in-memory vessel records as plain JSON-safe
     * objects for the analyst query engine. On-demand only (called at most
     * once per spoken query) — zero per-frame cost, no listeners, no caching.
     * Returns [] while the layer is disabled or empty.
     * @param {number} [maxCount=2000] - Maximum records to return (truncation).
     * @returns {Array<Object>} See mapAnalystRecord for the record shape.
     */
    getAnalystRecords(maxCount = 2000) {
      if (!state.feed.enabled) return [];
      const records = state.records.all;
      if (!Array.isArray(records) || !records.length) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      const result = [];
      for (const record of records) {
        if (result.length >= limit) break;
        // The vessels the map shows: a hidden category is left out.
        if (!components.rendering.categoryShown(record)) continue;
        result.push(mapAnalystRecord(record));
      }
      return result;
    },

    /**
     * Where each vessel `getAnalystRecords` lists is, its record built only
     * when asked for (src/data/lightPoints.js).
     */
    getNearbyRecords: createLightPoints({
      ids: () => (state.feed.enabled && state.records.all) || [],
      place(record, point) {
        if (
          !Number.isFinite(record?.lat) ||
          !Number.isFinite(record.lon) ||
          !components.rendering.categoryShown(record)
        )
          return false;
        point.lat = record.lat;
        point.lon = record.lon;
        return true;
      },
      record: mapAnalystRecord,
    }),

    // A Context card refresh names a specific source vessel. A bare legacy
    // lookup can still try the MMSI when the key does not identify a row.
    getContextRecord(key, { exact = false } = {}) {
      if (!state.feed.enabled) return null;
      const record = state.records.byId.get(key);
      // The card also shows when the position was fixed.
      if (record)
        return {
          ...mapAnalystRecord(record),
          positionEpochSec: Number.isFinite(record.lastPositionEpoch)
            ? record.lastPositionEpoch
            : null,
        };
      return exact ? null : undefined;
    },

    /**
     * Select a vessel by id as a click on it does: selected with its trail
     * and card, and centred once (src/data/clickSelect.js).
     * @param {string|number} id Vessel id.
     * @param {{center?: boolean}} [options] `center: false` selects it and
     *   leaves the camera to the caller (a pick from a list frames it).
     * @returns {boolean} True if a matching vessel was selected; false for a
     *   vessel of a hidden category.
     */
    pickById(id, { center = true } = {}) {
      if (id === null || id === undefined) return false;
      const record = recordFor(String(id).trim());
      if (!record || !state.feed.enabled) return false;
      // A station whose ground is not known yet (from a whole-globe view, none
      // is asked for) is picked all the same unless its category is hidden:
      // selecting it asks for its ground, and it is drawn once that lands.
      if (
        groundPending(record)
          ? vesselState.categories[components.rendering.categoryOf(record)] ===
            false
          : !shown(record)
      )
        return false;
      if (center) return components.selection.selectAndFocusVessel(record);
      if (state.selectedRecord?.id !== record.id)
        components.selection.selectVessel(record);
      return true;
    },

    /**
     * Select a vessel by id via the same path as a map click
     * (highlight + HUD update). An AIS feed's vessels are keyed by MMSI.
     * @param {string|number} id Vessel id.
     * @param {{origin?: string}} [options] `origin: 'share-restore'`: a share
     *   link's vessel, selected even when its category is hidden, as the
     *   vessel it was made with stays drawn.
     * @returns {boolean} True if a matching vessel was selected; false for a
     *   vessel of a hidden category otherwise, and for a station whose
     *   ground is not known yet (a share link's restore asks again).
     */
    selectById(id, { origin = 'programmatic' } = {}) {
      if (id === null || id === undefined) return false;
      const target = String(id).trim();
      if (!target) return false;
      const record = recordFor(target);
      if (!record) return false;
      // A station whose ground is not known is hidden: its ground is asked
      // for, so a later try (a share link's restore asks again) finds it drawn.
      if (groundPending(record)) {
        components.rendering.warmStationGround?.([record]);
        return false;
      }
      if (!shown(record) && origin !== 'share-restore') return false;
      components.selection.selectVessel(record);
      return true;
    },

    /**
     * Follow a vessel by id with the camera (the card's Follow, a spoken
     * "track"): selected as a click selects it, then followed where the
     * layer draws it. The one already followed stays followed.
     * @param {string|number} id Vessel id.
     * @param {{origin?: string}} [options] `origin: 'share-restore'`: a share
     *   link's vessel, followed even when its category is hidden.
     * @returns {boolean} True if the camera follows the vessel; false for a
     *   vessel of a hidden category otherwise, and for what never moves (an
     *   aid to navigation, station or platform), which is left unselected.
     */
    trackById(id, { origin = 'programmatic' } = {}) {
      if (id === null || id === undefined || !state.feed.enabled) return false;
      const record = recordFor(String(id).trim());
      if (!record) return false;
      if (isStationaryMarkKind(nonVesselKind(record))) return false;
      if (!shown(record) && origin !== 'share-restore') return false;
      if (state.selectedRecord?.id !== record.id)
        components.selection.selectVessel(record);
      return components.selection.followSelected();
    },

    /** Whether the camera follows the selected vessel now. */
    isFollowed() {
      return components.selection.isSelectedFollowed();
    },

    /**
     * Release follow-camera ownership without clearing the selected vessel,
     * its trail, or its Context card.
     * @returns {boolean} Whether a vessel remains selected.
     */
    releaseCameraOwnership() {
      return components.selection.releaseCameraOwnership();
    },

    /**
     * Clear the current vessel selection and reset the HUD readout.
     * @returns {boolean} Always true.
     */
    clearSelection() {
      components.selection.clearVesselInspection();
      return true;
    },

    /**
     * Get info about the currently selected vessel.
     * @returns {{ id: string, mmsi: string, name: string, latitude: number, longitude: number, speedKt: number|null, course: number|null, type: string }|null}
     */
    getSelectedInfo() {
      const record = state.selectedRecord;
      if (!record) return null;
      return {
        id: record.id,
        mmsi: record.mmsi,
        name: record.name,
        latitude: record.lat,
        longitude: record.lon,
        speedKt: record.speed,
        course: record.course,
        type: record.type,
      };
    },

    /**
     * Where the selected vessel is drawn now, for a share link that names it:
     * its id, its drawn position and the time that position stands for (the
     * world time while the layer follows the clock, else its fix's time).
     * @returns {{ id: string, position: {x: number, y: number, z: number}, observedAtMs: number|null }|null}
     *   Null when the layer is off, nothing is selected or it is not drawn.
     */
    getSelectedFix() {
      if (!state.feed.enabled) return null;
      const record = state.selectedRecord;
      if (!record?.id) return null;
      const position = components.rendering.iconPosition(record);
      if (!position) return null;
      const fixEpoch = record.lastPositionEpoch;
      const observedAtMs = followsClock(vesselState)
        ? vesselState.worldNow()
        : Number.isFinite(fixEpoch)
          ? fixEpoch * 1000
          : (record.fixReceivedAtMs ?? null);
      return {
        id: record.id,
        position,
        observedAtMs: Number.isFinite(observedAtMs) ? observedAtMs : null,
      };
    },

    /**
     * Describe the selected vessel for the Cockpit bridge view.
     * @returns {object|null} `vesselCockpitInfo` fields plus `seaSurfaceHeightM`
     *   (the bridge's floor, which it raises onto the water it reads off the
     *   scene: the local geoid, or the water the ship is drawn on where that
     *   lies lower, as on a flat globe or the Caspian; a station's ground; a
     *   SAR aircraft's altitude) and `markHeightM` (the height the sprite is
     *   drawn at: on a lake or river, the water's own level), or null when
     *   the layer is off, nothing is selected or it is a station whose ground
     *   is not known yet.
     */
    getCockpitSubject() {
      if (!state.feed.enabled) return null;
      const record = state.selectedRecord;
      // What it is, from the layer's cached classification: this runs on
      // every bridge frame.
      const info = vesselCockpitInfo(
        record,
        record ? recordMarkKind(record) : null,
      );
      if (!info || groundPending(record)) return null;
      // The time its fix's age counts to: the world's while following the
      // clock.
      info.fixAgeNowMs = vesselState.recordsNow();
      // The surface under it and its mark's height as the layer draws it: a
      // station's ground, a SAR aircraft's reported altitude, else the water
      // (read without moving the level the drawing keeps for the ship).
      const heightM = (liftM) =>
        components.rendering.anchorHeightM(
          info.latitude,
          info.longitude,
          liftM,
          record,
          false,
        );
      let seaSurfaceHeightM = heightM(0);
      // A ship's bridge floor: the sea, or the water it is drawn on where
      // that lies lower (a flat globe's 0, the Caspian). Raised water above
      // it the bridge reads off the scene itself.
      const geoidN = components.tracking.currentGeoidN(
        info.latitude,
        info.longitude,
      );
      if (!components.rendering.overGround(record) && Number.isFinite(geoidN))
        seaSurfaceHeightM = Math.min(seaSurfaceHeightM, geoidN);
      return {
        ...info,
        seaSurfaceHeightM,
        markHeightM: heightM(VESSEL_LIFT_M),
      };
    },

    /**
     * Mark the vessel whose bridge the Cockpit camera occupies, or release it.
     * Its sprite, card and detection bracket stay hidden while it is held.
     * @param {string|number|null} id Subject vessel id, or null to release.
     * @returns {boolean} Always true.
     */
    setCockpitSubject(id) {
      const next = normalizeSelectionId(id);
      if (state.cockpitSubjectId === next) return true;
      state.cockpitSubjectId = next;
      // The ridden ship's trail runs from under the eye: hidden, its history
      // kept, while the bridge holds the ship it belongs to.
      state.trail?.setVisible?.(!next || next !== state.trailId);
      components.rendering.updateVisibility(true);
      return true;
    },

    /**
     * Return the camera to the selected vessel's map view, as a click on it does.
     * @returns {boolean} True when a selected vessel took the camera.
     */
    focusSelectedVessel() {
      const record = state.selectedRecord;
      if (!record || !state.feed.enabled) return false;
      return components.selection.selectAndFocusVessel(record);
    },

    /**
     * The track reference of a loaded vessel, so it can be looked up again
     * once it has left the feed (see locate).
     * @param {string} id
     * @returns {string|null}
     */
    referenceOf(id) {
      if (id === null || id === undefined) return null;
      return recordFor(String(id).trim())?.reference ?? null;
    },

    /**
     * Where a vessel is at the layer's time (the world clock's while the
     * layer follows it, else now), from its own track: for a vessel that has
     * left the feed, so it can be found again.
     * @param {string} id
     * @param {{reference?: string, signal?: AbortSignal}} [options]
     * @returns {Promise<{status: 'found', lat: number, lon: number,
     *   altitudeM: ?number, observedAtMs: number}|{status: 'none'}>}
     */
    locate(id, { reference, signal } = {}) {
      const atMs = followsClock(vesselState)
        ? vesselState.worldNow()
        : undefined;
      return locateOnTrack(
        vesselState._source,
        reference ??
          recordFor(String(id ?? '').trim())?.reference ??
          String(id ?? ''),
        { atMs, signal },
      );
    },

    /**
     * Return the vessels drawn now, for the universal detection overlay: the
     * selected vessel first, then the others in list order. A `maxCount`
     * below the drawn count samples the list with a deterministic stride;
     * the selected vessel is never the one left out.
     * @param {Object} [options={}] - Options from the detection system.
     * @param {number} [options.maxCount] - Maximum objects to return (defaults to all).
     * @param {number} [options.seed] - Seed offset for stride sampling.
     * @returns {Array<{position: {x: number, y: number, z: number}, id: string, type: string, skipLabel: boolean, cardSourceId: string, cardEntryId: string}>}
     */
    getDetectableObjectById(id) {
      if (!state.feed.enabled || !state.icons?.show || id == null) return null;
      const record = state.records.byId?.get(id);
      return record ? detectableObject(record) : null;
    },

    getTrackedDetectableObject() {
      if (!state.feed.enabled || !state.icons?.show || !state.selectedRecord)
        return null;
      return detectableObject(state.selectedRecord);
    },

    getDetectableObjects(options = {}) {
      // Refilled by index and cut to length once at the end: emptying it
      // first (`length = 0`) drops its storage, which then grows back as
      // every pass fills it.
      const result = (state._detectionResult ??= []);
      const records = state.records.all;
      if (
        !state.feed.enabled ||
        !state.icons?.show ||
        !Array.isArray(records) ||
        !records.length
      ) {
        result.length = 0;
        return result;
      }

      const maxCount = Number.isFinite(options.maxCount)
        ? Math.max(1, Math.floor(options.maxCount))
        : records.length;
      const seed = Number.isFinite(options.seed) ? Math.floor(options.seed) : 0;
      // Deterministic stride: evenly space selections across the record list
      const stride = Math.max(1, Math.ceil(records.length / maxCount));
      const start = seed % stride;

      const camPos = readCameraPosition();
      sizer.view(view.pose, camPos, view.viewportHeight);
      const selected = state.selectedRecord;
      const selectedObject = selected
        ? detectableObject(selected, camPos)
        : null;
      let count = 0;
      if (selectedObject) result[count++] = selectedObject;
      for (let idx = 0; idx < records.length; idx += 1) {
        if (count >= maxCount) break;
        if ((idx - start) % stride !== 0) continue;
        const record = records[idx];
        if (record === selected) continue;
        const object = detectableObject(record, camPos);
        if (object) result[count++] = object;
      }
      if (result.length !== count) result.length = count;
      return result;
    },

    ...(FOCUS_EVIDENCE_DEV
      ? {
          __focusEvidence: Object.freeze({
            setVessels: components.evidence._setFocusEvidenceVessels,
            snapshot: components.evidence._focusEvidenceVesselSnapshot,
          }),
        }
      : {}),

    getStats() {
      const timeCoverage = vesselState.timeline?.coverage?.() ?? null;
      // Its read of the time shown failed, or play ran past the positions
      // applied after a read failed (timedReadFailures): what it holds is
      // not of that time.
      const timedFailed =
        followsClock(vesselState) &&
        state.feed.timedReads?.failed(
          () =>
            vesselState.timeline?.reachesAt?.(vesselState.worldNow()) === true,
        ) === true;
      const waitingForFirstPosition =
        state.feed.firstConnectPhase === 'loading';
      const zoomIn =
        !followsClock(vesselState) &&
        state.feed.transportStatus === AIS_ZOOM_IN_STATUS;
      return {
        count: shownCount(),
        lastUpdate: state.feed.lastUpdate,
        loadedCountArea: state.feed.loadedCountArea,
        capped: Boolean(state.feed.countCap),
        ...(state.feed.countCap
          ? {
              cappedShownCount: vesselState.shownShipCount,
              ...state.feed.countCap,
            }
          : { totalCount: null }),
        loading: state.feed.loading || waitingForFirstPosition,
        loadingLabel: waitingForFirstPosition
          ? t('awaiting first AIS position…')
          : localizeFeedLabel(state.feed.loadingLabel),
        error: state.feed.error,
        stale: state.feed.stale,
        partial: state.feed.partial,
        status:
          timedFailed || state.feed.firstConnectPhase === 'unavailable'
            ? 'unavailable'
            : zoomIn
              ? AIS_ZOOM_IN_STATUS
              : undefined,
        ...(zoomIn && { statusMessage: AIS_ZOOM_IN_HINT }),
        ...(timedFailed && { timedReadFailed: true }),
        transportStatus: state.feed.transportStatus,
        keyRequired: state.feed.transportStatus === 'missing-key',
        lastMessageAt: state.feed.lastMessageAt,
        rawRowCount: state.feed.rawRowCount,
        acceptedRowCount: state.feed.acceptedRowCount,
        // Same chip affordance the flights layer uses: when the server is
        // backing off, say how long until the next attempt instead of leaving
        // the user to guess whether anything is still happening.
        retryInSec: aisRetryInSec(),
        // Same field as flights and military, so Contacts names the provider.
        source: layer.source,
        // Applied snapshot footprint/clock generation for viewport readiness checks.
        ...(state.feed.appliedArea !== undefined && {
          appliedArea: state.feed.appliedArea,
        }),
        appliedAtMs: state.feed.appliedAtMs ?? null,
        appliedGeneration: state.feed.appliedGeneration || 0,
        ...(vesselState.timeline?.knowsAt && {
          timelineKnowsAt: (timeMs) => vesselState.timeline.knowsAt(timeMs),
        }),
        // Following the world clock, the snapshot's age is told from its time.
        ...(followsClock(vesselState) && { atMs: vesselState.worldNow() }),
        // The time the source has data for, so an answer at a time outside
        // it says where the data is instead of waiting for it.
        ...(timeCoverage && { timeCoverage }),
      };
    },
  };

  /**
   * Let go of what is kept for detection (the vessels' objects and the last
   * list handed it): off, the layer is never asked, and the next ask once it
   * is on makes them again.
   */
  function forgetDetection() {
    detectionObjects = new WeakMap();
    if (state._detectionResult) state._detectionResult.length = 0;
  }

  return {
    forgetDetection,
    deriveAisFeedError,
    classifyAisFeedSnapshot,
    mapAnalystRecord,
    vesselDatumHeightM,
    methods,
  };
}
