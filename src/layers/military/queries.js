import { findCamera, rendererOf } from '../../render/rendererOf.js';
import { IconSizer } from '../../data/iconTrueSize.js';
import { displayedKinematics } from '../../data/motionModel.js';
import { t } from '../../i18n/index.js';
import { LonLat, toLonLatH, toLonLatInto } from '../../geo/ellipsoid.js';
import {
  clone,
  distance as distanceBetween,
  vec,
  Vec3,
} from '../../geo/vector.js';
import { isExplicitLayerStateOrigin } from '../../data/layerState.js';
import { aircraftIncludedInNearby } from '../../data/aircraftNearbyPolicy.js';
import { modelVisualAnchor } from '../../data/modelVisualAnchor.js';
import {
  rankContactMatch,
  contactMatchWins,
  CONTACT_MATCH_TIER,
} from '../../data/contactMatch.js';
import {
  LANDED_ALT_MAX_FT,
  LANDED_SPEED_MAX_MPS,
  POLL_INTERVAL_MS,
  followsClock,
} from './policy.js';
import {
  emergencyBroadcastPhrase,
  mayCarryWarning,
} from '../../data/aircraftEmergency.js';
import { createLightPoints } from '../../data/lightPoints.js';
import { locateOnTrack } from '../../data/locate.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import { FOOT_M } from '../../data/units.js';
import { declareDetectionFields } from '../../data/detectionFields.js';

// A contact's degrees, worked out into this one kept LonLat and copied to
// its detection object (see LonLat).
const militaryLonLat = new LonLat();

/**
 * A military contact's detection object, kept across passes. Made with
 * every field a pass writes on it, in the order it writes them, then
 * detection's own (`declareDetectionFields`): every one is one shape, so its
 * numbers (its `lon` and `lat`, its bracket, its altitude) are written in
 * place, not boxed. Fields a pass reads before it writes them start
 * undefined, as unwritten.
 */
class DetectableMilitary {
  constructor(icao24) {
    this.sourceId = icao24;
    this.type = 'AIR';
    this.tier = 'military';
    this._weldPos = new Vec3();
    this._iconPos = new Vec3();
    this.position = null;
    this.skipLabel = false;
    this.headingDeg = Number.NaN;
    this.bracketHalfWidth = 0;
    this.bracketHalfHeight = 0;
    this.id = undefined;
    this.klass = undefined;
    this.icao24 = icao24;
    this.callsign = '';
    this.registration = '';
    this.typeCode = '';
    this.category = undefined;
    this.operator = '';
    this.countryCode = '';
    this.originCountry = '';
    this.aircraftClass = '';
    this.military = true;
    this.lon = Number.NaN;
    this.lat = Number.NaN;
    this.altitude = 0;
    this._altitudeFt = undefined;
    this.metric = undefined;
    this.salience = 0;
    declareDetectionFields(this);
  }
}

/**
 * Reported baro altitude in metres, or null. `altitudeFt` keeps the approach
 * altitude after a landing, so a grounded contact uses only `groundAltitudeM`.
 */
function aviationAltitudeM(info) {
  if (info?.onGround) return info.groundAltitudeM ?? null;
  return Number.isFinite(info?.altitudeFt) ? info.altitudeFt * FOOT_M : null;
}

export function createQueries({
  flightState,
  services,
  parts,
  layer,
  resolveAsset,
}) {
  const { tr3bAircraftClass, tr3bTypeLabel } = services.aircraftPresentation;
  const { formatFlightLevel } = services.labels;

  /**
   * Coerce a value to a finite number, returning null if not possible.
   * Handles both numeric and string inputs (e.g. API fields that may arrive as strings).
   * @param {*} value - Raw value from the API response
   * @returns {number|null} Finite number or null
   */

  function _toFiniteNumber(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const n = Number.parseFloat(value.trim());
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  /**
   * Safely convert a value to a trimmed string, defaulting to '' for falsy inputs.
   * @param {*} value - Raw value to stringify
   * @returns {string} Trimmed string
   */

  /** How old a tracked plane's newest report is on the layer's clock, ms. */
  function trackedReportAgeMs(icao24) {
    const at = parts.motion._lastReportEpochMs?.(icao24);
    return Number.isFinite(at) ? Math.max(0, flightState.now() - at) : null;
  }

  function _toCleanText(value) {
    return String(value || '').trim();
  }

  /**
   * Format an altitude value in feet for display, with fallback text.
   * @param {number|null|undefined} altitudeFt - Barometric altitude in feet
   * @returns {string} Formatted altitude string (e.g. "35000 ft" or "Alt unknown")
   */

  function _formatAltitude(altitudeFt) {
    if (!Number.isFinite(altitudeFt)) return t('Alt unknown');
    return `${Math.round(altitudeFt)} ft`;
  }

  /**
   * True when the aircraft's latest metadata reads "on or about the runway"
   * (low + slow) — see the landed fast-cull rationale above. Both gates must
   * hold, so a plane missing either datum keeps the normal grace.
   * @param {string} icao24 - ICAO hex identifier of the aircraft
   * @returns {boolean}
   */

  function _likelyLanded(icao24) {
    const info = flightState.records.data.get(icao24);
    if (!info) return false;
    // Round 7 (mirror of flights.js): fast cull only for contacts seen
    // AIRBORNE this session — parked contacts ride the normal grace so feed
    // flaps don't churn their identity/floor state.
    if (info.wasAirborne !== true) return false;
    if (info.onGround) return true;
    return (
      Number.isFinite(info.altitudeFt) &&
      info.altitudeFt < LANDED_ALT_MAX_FT &&
      Number.isFinite(info.speedMps) &&
      info.speedMps < LANDED_SPEED_MAX_MPS
    );
  }

  /**
   * Build a public descriptor for one aircraft using its best current position
   * (dead-reckoned when history exists, icon position otherwise).
   * @param {string} icao24 - ICAO hex identifier of the aircraft.
   * @returns {{icao24: string, callsign: string|null, position: {x: number, y: number, z: number}, latitude: number, longitude: number, altitudeM: number|null, velocityMps: number|null, track: number|null, verticalRateMps: number|null}|null}
   *   Descriptor with a cloned position, or null if the aircraft is unknown.
   */

  function _describeFlight(icao24) {
    const info = flightState.records.data.get(icao24);
    const basePos =
      parts.motion._deadReckon(icao24) ||
      parts.icons._iconPosition(icao24, vec());
    if (!basePos) return null;
    const displayed = displayedKinematics({
      derivedSpeedMps: flightState._drSpeedMps,
      derivedTrackDeg: flightState._drCourseDeg,
      reportedSpeedMps: info?.speedMps,
      derivedFromPlacement: flightState._drSpeedPlaced === true,
      reportedTrackDeg: info?.track,
    });
    const carto = toLonLatH(basePos);
    if (!carto) return null;
    return {
      icao24,
      callsign: _toCleanText(info?.callsign) || null,
      // Additive: the label chain's middle link, trimmed like `callsign`, so
      // getTrackedSubject and the voice narration can read it straight off the
      // descriptor instead of reaching back into `_flightData`.
      registration: _toCleanText(info?.registration) || null,
      position: clone(basePos),
      latitude: carto.lat,
      longitude: carto.lon,
      altitudeM: aviationAltitudeM(info),
      renderAltitudeM: Number.isFinite(info?.renderAltitudeM)
        ? info.renderAltitudeM
        : carto.height,
      onGround: info?.onGround === true,
      velocityMps: displayed.speedMps,
      track: displayed.trackDeg,
      // Same field, same name, same null-when-absent rule as the civil
      // descriptor — the two layers store the record under different keys
      // (`verticalRateMps` here, `verticalRate` there), so only the mapping
      // makes `resolveTrackedAircraftInfo` hand back one shape for both.
      verticalRateMps: Number.isFinite(info?.verticalRateMps)
        ? info.verticalRateMps
        : null,
      stale: Boolean(
        flightState.records.missingPolls.get(icao24) ||
        flightState.feed._backoff,
      ),
      // How old its newest position report (else its last contact) is on
      // the layer's own clock, ms; null when neither is known.
      reportAgeMs: trackedReportAgeMs(icao24),
      // This poll's transponder broadcast (not sticky; see records.js).
      squawk: info?.squawk ?? null,
      emergency: info?.emergency ? { ...info.emergency } : null,
      emergencyBroadcast: emergencyBroadcastPhrase(info?.emergency),
    };
  }

  function _normalizeTrackedIcao(candidate) {
    const normalized = String(candidate ?? '')
      .trim()
      .toLowerCase();
    return normalized || null;
  }

  /**
   * Map one military aircraft's internal poll record to a plain JSON-safe
   * analyst record (analyst query engine seam) — same shape as the flights
   * layer's mapAnalystRecord, with `military` always true. Pure — no Cesium
   * types, no fetches. Missing/unknown fields are null, never NaN/undefined.
   * adsb.lol carries no origin-country field and this layer has no route
   * enrichment, so originCountry/routeOrigin/routeDestination are always null.
   * @param {string} icao24 - ICAO hex identifier of the aircraft.
   * @param {Object|null|undefined} info - `_flightData` record for this aircraft.
   * @returns {{id: string, icao24: string, callsign: string|null, lat: number|null,
   *   lon: number|null, altitudeM: number|null, renderAltitudeM: number|null, speedMps: number|null,
   *   heading: number|null, verticalRateMps: number|null, onGround: boolean,
   *   military: boolean, aircraftClass: string|null, originCountry: null,
   *   operator: string|null, squawk: string|null, emergency: boolean,
   *   emergencyKind: string|null, emergencySource: 'squawk'|'ads-b'|null,
   *   emergencyBroadcast: string|null, lastContactAtMs: number|null, routeOrigin: null, routeDestination: null}}
   */

  function mapAnalystRecord(icao24, info) {
    const num = (v) => (Number.isFinite(v) ? v : null);
    const text = (v) => {
      const t = String(v ?? '').trim();
      return t || null;
    };
    const callsign = text(info?.callsign);
    return {
      id: callsign || text(info?.registration) || icao24,
      icao24,
      callsign,
      lat: num(info?.rawLat),
      lon: num(info?.rawLon),
      altitudeM: aviationAltitudeM(info),
      // Ellipsoid height the aircraft is drawn at; readers use it when
      // `altitudeM` is null.
      renderAltitudeM: num(info?.renderAltitudeM),
      speedMps: num(info?.speedMps),
      heading: num(info?.track),
      verticalRateMps: num(info?.verticalRateMps),
      onGround: info?.onGround === true,
      military: true,
      // A converted contact reports the class it RENDERS as (mirror of
      // flights.js), so an analyst filter/superlative agrees with the triangle.
      aircraftClass: tr3bAircraftClass(icao24, text(info?.klass)),
      ...(text(info?.type) ? { typeCode: text(info?.type) } : {}),
      originCountry: null,
      operator: text(info?.operator),
      squawk: text(info?.squawk),
      // True while this poll broadcast an emergency (7500/7600/7700 or the
      // ADS-B status); priority statuses (lifeguard, minfuel) report the kind
      // without the flag.
      emergency: info?.emergency?.severity === 'emergency',
      emergencyKind: text(info?.emergency?.kind),
      // Provenance, so a summary can say "broadcasting squawk 7700" rather
      // than "ADS-B reports general emergency" (or flatten both): 'squawk'
      // when the Mode A code names the status, 'ads-b' for the readsb field.
      emergencySource: text(info?.emergency?.source),
      emergencyBroadcast: emergencyBroadcastPhrase(info?.emergency),
      // Its position is in doubt (records.js): the card says so and withholds it.
      ...(info?.positionUnconfirmed === true && { positionUnconfirmed: true }),
      // Latest known general aircraft-message contact, retained if a poll
      // has no time. This is not the receipt time of the current status.
      lastContactAtMs: num(info?.lastContactEpochMs),
      routeOrigin: null,
      routeDestination: null,
    };
  }
  /** What names each loaded aircraft; none while the layer draws nothing. */
  const loadedIds = () =>
    flightState._icons?.show ? flightState.records.data.keys() : [];

  /** A loaded aircraft's record, as `getAnalystRecords` lists it. */
  function loadedRecord(icao24) {
    const info = flightState.records.data.get(icao24);
    return mapAnalystRecord(icao24, info);
  }

  const methods = {
    mapAnalystRecord,

    id: 'military',

    name: 'Military Flights',

    icon: 'military_tech',

    source: flightState.feed._lastSource,

    /** @type {number} Polling interval in ms between API fetches */
    updateInterval: POLL_INTERVAL_MS,

    /**
     * Live layer params.
     * `models3d` toggles 3D glTF jet-model rendering for the FLEET: when on, military
     * aircraft within MODEL_ADD_M (3 km) of the camera become 3D models, drawn at their true
     * size. The TRACKED contact follows the same rule (`_trackedModelRegimeActive`),
     * so selecting a contact never turns its icon into a model or its model into an icon.
     * `models3dMode` is 'proximity' (cap MODEL_MAX) or 'all' (cap MODEL_MAX_ALL); both use the 3 km radius.
     * @param {{models3d?: boolean, models3dMode?: 'proximity'|'all', selectedMilitaryTrackingId?: string|null}} params
     */
    setParams(params = {}, { origin = 'programmatic' } = {}) {
      if (
        isExplicitLayerStateOrigin(origin) &&
        !Object.hasOwn(params, 'selectedMilitaryTrackingId')
      ) {
        parts.tracking._cancelPendingTrackingRestore();
      }
      if (
        typeof params.models3d === 'boolean' &&
        params.models3d !== flightState._models3dEnabled
      ) {
        flightState._models3dEnabled = params.models3d;
        if (!flightState._models3dEnabled) {
          parts.rendering._releaseModels();
          parts.tracking._syncTracked2dRotation();
          // (Releasing the models handed each fleet contact back to its icon, never
          // the tracked plane's own — its tracked entity is the visual.)
        }
      }
      if (
        (params.models3dMode === 'proximity' ||
          params.models3dMode === 'all') &&
        params.models3dMode !== flightState._models3dMode
      ) {
        // The next fleet tick re-derives the eligible set under the new cap and releases the overflow.
        flightState._models3dMode = params.models3dMode;
        if (flightState._cockpitContactMode) {
          parts.tracking._refreshCockpitNearContacts();
          flightState._lastFleetTickMs = 0;
        }
      }
      if (
        typeof params.irBoost === 'boolean' &&
        params.irBoost !== flightState._irBoost
      ) {
        flightState._irBoost = params.irBoost;
        parts.rendering._reloadModelsForIrBoost();
        // Sprites don't reload with the models — swap the TR-3B glyph between its
        // cold and thermal-reactive variants directly (mirror of flights.js).
        parts.tracking._refreshTr3bForStyle();
      }
      if (Object.hasOwn(params, 'selectedMilitaryTrackingId')) {
        const requested = _normalizeTrackedIcao(
          params.selectedMilitaryTrackingId,
        );
        if (requested === flightState._trackedIcao) {
          flightState._pendingTrackingRestore = null;
        } else if (requested === null) {
          parts.tracking._cancelPendingTrackingRestore();
          if (flightState._trackedIcao)
            parts.tracking._clearTracking(false, { origin });
        } else {
          const generation = ++flightState._trackingIntentGeneration;
          flightState._pendingTrackingRestore = {
            id: requested,
            generation,
            origin,
          };
          if (flightState._trackedIcao)
            parts.tracking._clearTracking(false, { origin });
          parts.tracking._applyPendingTrackingRestore();
        }
      }
      return true;
    },

    getParams() {
      return {
        models3d: flightState._models3dEnabled,
        models3dMode: flightState._models3dMode,
        irBoost: flightState._irBoost,
        selectedMilitaryTrackingId: flightState._trackedIcao,
      };
    },

    /**
     * Re-render a contact whose TR-3B conversion just flipped (Easter egg).
     * Callers own the registry write; this only re-derives what renders.
     * @param {string} icao24 - ICAO 24-bit address.
     * @returns {boolean} True when this layer owns the contact.
     */
    refreshTr3b(icao24) {
      return parts.tracking._refreshTr3bContact(icao24);
    },

    /**
     * Find military aircraft near a given ECEF position, sorted by distance.
     * Used by proximity-based features (e.g. detection overlay, spatial queries).
     * @param {{x: number, y: number, z: number}} center - Reference position in ECEF coordinates
     * @param {number} range - Maximum distance in meters (Infinity if not specified)
     * @param {number} [maxCount=50] - Maximum number of results to return
     * @param {object} [options] Query membership options.
     * @param {boolean} [options.includeHidden=false] Include loaded horizon-hidden aircraft.
     * @returns {Array<Object>} Sorted array of nearby aircraft descriptors
     */
    getNearby(center, range, maxCount = 50, { includeHidden = false } = {}) {
      const icons = flightState._icons;
      if (!center || !icons || !icons.show) return [];
      const occluder = parts.icons._occluder();
      const t = parts.icons._displayMs();
      const scratch = flightState._scratchNearbyPos;

      const limit = analystRecordLimit(maxCount, { fallback: 50, min: 1 });
      const maxRange =
        Number.isFinite(range) && range > 0 ? range : Number.POSITIVE_INFINITY;

      const nearby = [];

      for (const icao24 of icons.ids()) {
        const isTracked = icao24 === flightState._trackedIcao;
        const trackedPos = isTracked
          ? parts.motion._trackedDisplayCached()
          : null; // cached, no recompute (anti-jitter)
        const drawn = trackedPos || icons.position(icao24, t, scratch);
        // Keep planes rendered as a 3D model (icon hidden) so proximity counts
        // don't drop to zero on the 2D→3D handoff.
        if (
          !aircraftIncludedInNearby({
            isTracked,
            billboardShown:
              icons.shown(icao24) && parts.icons._aboveHorizon(drawn, occluder),
            modelRendering: parts.rendering._modelOwnsVisual(icao24),
            includeHidden,
          })
        )
          continue;

        const distance = distanceBetween(center, drawn);
        if (distance > maxRange) continue;
        const pos = trackedPos || clone(drawn);

        const info = flightState.records.data.get(icao24);
        nearby.push({
          id: info?.callsign?.trim() || info?.registration?.trim() || icao24,
          icao24,
          position: pos,
          distance,
          // Filter surface (mirror of flights.js): the cockpit next/previous path
          // matches on this field, so it follows the conversion.
          aircraftClass: tr3bAircraftClass(
            icao24,
            String(info?.klass || info?.type || '')
              .trim()
              .toLowerCase() || null,
          ),
          track: info?.track ?? null,
          // Display type — converted too, so a Contacts row can't still name the
          // airframe the triangle replaced (the filter matcher reads this as a
          // fallback candidate as well).
          type: tr3bTypeLabel(icao24, info?.type || null),
          registration: info?.registration || null,
          operator: info?.operator || null,
          altitudeFt: info?.altitudeFt ?? null,
        });
      }

      nearby.sort((a, b) => a.distance - b.distance);
      return nearby.slice(0, limit);
    },

    /**
     * Return a subset of aircraft suitable for the detection overlay system.
     * Uses a deterministic stride-based sampling to keep the count manageable
     * while distributing selections evenly across the collection.
     * @param {Object} [options={}] - Options
     * @param {number} [options.maxCount] - Maximum objects to return (defaults to all)
     * @param {number} [options.seed] - Seed offset for stride sampling (for frame variation)
     * @returns {Array<{position: {x: number, y: number, z: number}, id: string, type: string, skipLabel: boolean}>}
     */
    _buildDetectableMilitary(
      icao24,
      icons,
      occluder,
      t,
      camPos,
      camPose,
      vpHeight,
      viewHolder,
      sizer,
    ) {
      if (
        flightState._cockpitContactMode &&
        icao24.toLowerCase() === flightState._cockpitSubjectId
      )
        return null;
      const isTracked = icao24 === flightState._trackedIcao;
      const record = flightState._models.get(icao24);
      const modelOwnsVisual = parts.rendering._modelOwnsVisual(icao24);
      if (!isTracked && !icons.shown(icao24) && !modelOwnsVisual) return null;
      const info = flightState.records.data.get(icao24);
      const callsign = info?.callsign?.trim();
      const registration = info?.registration?.trim();
      let object = flightState._detectionObjects.get(icao24);
      if (!object) {
        object = new DetectableMilitary(icao24);
        flightState._detectionObjects.set(icao24, object);
      }
      const spec = modelOwnsVisual ? parts.rendering._modelSpec(info) : null;
      const pos = isTracked
        ? parts.motion._trackedVisualCached() ||
          icons.position(icao24, t, object._iconPos)
        : modelOwnsVisual
          ? modelVisualAnchor(
              record.matrix,
              spec.visualCenterNative,
              parts.rendering._modelDrawnScale(
                record,
                spec,
                (viewHolder.view ??= parts.rendering._drawnScaleView()),
              ),
              object._weldPos || (object._weldPos = new Vec3()),
            )
          : icons.position(icao24, t, object._iconPos);
      if (
        !pos ||
        (!isTracked &&
          !modelOwnsVisual &&
          !parts.icons._aboveHorizon(pos, occluder))
      )
        return null;
      object.position = pos;
      object.skipLabel = isTracked;
      object.headingDeg = Number.isFinite(info?.track)
        ? info.track
        : Number.NaN;
      const item = icons.item?.(icao24);
      if (item && camPos) {
        // Sized through the pass's kept sizer: no number is passed to or
        // returned from a call per contact (each would be boxed).
        sizer.posX = pos.x;
        sizer.posY = pos.y;
        sizer.posZ = pos.z;
        sizer.measure(item.scaleByDistance);
        const symPx =
          (item.size?.[0] ?? 20) * (item.scale ?? 1) * sizer.nearFarScale;
        let drawnPx = symPx;
        if (item.trueSizeM > 0 && sizer.metersPerPixel > 0) {
          sizer.symPx = symPx;
          sizer.trueSizeM = item.trueSizeM;
          sizer.drawn();
          drawnPx = sizer.drawnPx;
        }
        const half = Math.max(6, Math.min(44, Math.ceil(drawnPx * 0.46) + 2));
        object.bracketHalfWidth = half;
        object.bracketHalfHeight = half;
      } else {
        object.bracketHalfWidth = 0;
        object.bracketHalfHeight = 0;
      }
      const id = callsign || registration || icao24;
      if (object.id !== id) object.id = id;
      const klass = tr3bTypeLabel(icao24, info?.type || 'MIL');
      if (object.klass !== klass) object.klass = klass;
      object.icao24 = icao24;
      object.callsign = callsign || '';
      object.registration = registration || '';
      object.typeCode = info?.type || info?.typeCode || '';
      object.category = info?.category;
      object.operator = info?.operator || info?.airline || '';
      object.countryCode = info?.countryCode || '';
      object.originCountry = info?.originCountry || '';
      object.aircraftClass = info?.klass || '';
      object.military = true;
      militaryLonLat.x = pos.x;
      militaryLonLat.y = pos.y;
      militaryLonLat.z = pos.z;
      toLonLatInto(militaryLonLat, militaryLonLat);
      object.lon = militaryLonLat.lon;
      object.lat = militaryLonLat.lat;
      const altitudeFt = info?.onGround ? 0 : (info?.altitudeFt ?? 0);
      object.altitude = altitudeFt * FOOT_M;
      if (object._altitudeFt !== altitudeFt) {
        object._altitudeFt = altitudeFt;
        object.metric = formatFlightLevel(altitudeFt * FOOT_M);
      }
      const squawk = info?.squawk;
      const isEmergency =
        info?.emergency?.severity === 'emergency' ||
        info?.emergency === true ||
        squawk === '7500' ||
        squawk === '7600' ||
        squawk === '7700';
      object.tier = isEmergency ? 'emergency' : 'military';
      object.salience = isEmergency ? 3 : 0;
      return object;
    },

    getDetectableObjectById(icao24, pass) {
      const icons = flightState._icons;
      if (!icons || !icons.show || !icao24) return null;
      // The camera is read once per detection pass (`pass`, a number the
      // pass gives every lookup it makes), not once per aircraft: it does not
      // move within a pass, and each read builds a pose (and a horizon) of
      // its own.
      const seen = (flightState._passView ??= {
        pass: Number.NaN,
        camPose: null,
        camPos: null,
        vpHeight: 0,
        occluder: null,
        holder: { view: null },
        sizer: new IconSizer(),
      });
      if (!Number.isInteger(pass) || seen.pass !== pass) {
        const viewer = flightState._viewer;
        const cam = viewer ? findCamera(viewer) : null;
        seen.camPose = cam?.pose?.() ?? null;
        seen.camPos = seen.camPose?.position ?? cam?.position ?? null;
        seen.vpHeight = viewer
          ? Number(rendererOf(viewer)?.canvas?.clientHeight) || 0
          : 0;
        seen.occluder = parts.icons._occluder();
        seen.holder.view = null;
        seen.sizer.view(seen.camPose, seen.camPos, seen.vpHeight);
        seen.pass = Number.isInteger(pass) ? pass : Number.NaN;
      }
      return this._buildDetectableMilitary(
        icao24,
        icons,
        seen.occluder,
        parts.icons._displayMs(),
        seen.camPos,
        seen.camPose,
        seen.vpHeight,
        seen.holder,
        seen.sizer,
      );
    },

    getTrackedDetectableObject(pass) {
      const tracked = flightState._trackedIcao;
      return tracked ? this.getDetectableObjectById(tracked, pass) : null;
    },

    getDetectableObjects(options = {}) {
      const icons = flightState._icons;
      // Refilled by index and cut to length once at the end: emptying it
      // first (`length = 0`) drops its storage, which then grows back as
      // every pass fills it.
      const result = (flightState._detectionResult ??= []);
      if (!icons || !icons.show) {
        result.length = 0;
        return result;
      }
      const maxCount = Number.isFinite(options.maxCount)
        ? Math.max(1, Math.floor(options.maxCount))
        : icons.count;
      const seed = Number.isFinite(options.seed) ? Math.floor(options.seed) : 0;
      const stride = Math.max(1, Math.ceil(icons.count / maxCount));
      const start = seed % stride;
      const occluder = parts.icons._occluder();
      const t = parts.icons._displayMs();
      const viewer = flightState._viewer;
      const cam = viewer ? findCamera(viewer) : null;
      const camPose = cam?.pose?.() ?? null;
      const camPos = camPose?.position ?? cam?.position ?? null;
      const vpHeight = viewer
        ? Number(rendererOf(viewer)?.canvas?.clientHeight) || 0
        : 0;

      const ids = icons.idList ? icons.idList() : icons.ids();
      const holder = (flightState._viewScratch ??= { view: null });
      holder.view = null;
      const sizer = (flightState._iconSizer ??= new IconSizer());
      sizer.view(camPose, camPos, vpHeight);
      let count = 0;
      for (let i = start; i < ids.length; i += stride) {
        const object = this._buildDetectableMilitary(
          ids[i],
          icons,
          occluder,
          t,
          camPos,
          camPose,
          vpHeight,
          holder,
          sizer,
        );
        if (!object) continue;
        result[count++] = object;
        if (count >= maxCount) break;
      }
      if (result.length !== count) result.length = count;
      if (flightState._detectionObjects.size > icons.count + 512) {
        for (const icao24 of flightState._detectionObjects.keys()) {
          if (!icons.has(icao24)) flightState._detectionObjects.delete(icao24);
        }
      }
      return result;
    },

    /**
     * Find a single aircraft by free-text query.
     * Match priority: exact icao24 hex, exact callsign, callsign prefix,
     * then callsign substring (all case-insensitive, trimmed).
     * @param {string} query - ICAO hex or full/partial callsign.
     * @returns {{icao24: string, callsign: string|null, position: {x: number, y: number, z: number}, latitude: number, longitude: number, altitudeM: number|null, velocityMps: number|null, track: number|null}|null}
     *   Best match with a cloned, dead-reckoned position, or null if none.
     */
    findByQuery(query) {
      if (!flightState.records.data || flightState.records.data.size === 0)
        return null;
      const q = String(query || '')
        .trim()
        .toLowerCase();
      if (!q) return null;

      // Registration is searched alongside callsign because it is what the
      // operator SEES: a callsign-less contact reads as its tail number on the
      // card, in the analyst's answer, and in the Contacts list. Matching only
      // callsigns meant "follow 6606" — and the analyst → track_entity handoff
      // the tool instructions prescribe — answered "nothing matched" for the
      // very identity the app had just shown (owner field session 2026-08-21,
      // 23:48: three failed track_entity retries before a fallback stuck).
      // Ranking is shared with the flights layer (contactMatch.js) so the two
      // cannot disagree, and it is strictly tiered so a registration can never
      // out-rank a real callsign on feed order alone.
      let best = null;
      for (const [icao24, info] of flightState.records.data) {
        const candidate = {
          tier: rankContactMatch({
            query: q,
            hex: icao24,
            callsign: info?.callsign,
            registration: info?.registration,
          }),
          id: icao24,
        };
        if (!contactMatchWins(candidate, best)) continue;
        best = candidate;
        if (candidate.tier === CONTACT_MATCH_TIER.HEX_EXACT) break;
      }
      return best ? _describeFlight(best.id) : null;
    },

    /**
     * Return id/label/position for up to maxCount currently rendered aircraft.
     * Cheap snapshot for voice-tool framing — drawn icon positions, no
     * extra dead reckoning.
     * @param {number} [maxCount=500] - Maximum number of entries to return.
     * @returns {Array<{id: string, label: string, position: {x: number, y: number, z: number}, latitude: number, longitude: number, altitudeM: number}>}
     */
    /**
     * Whether this layer still carries a contact, in O(1).
     *
     * Mirror of `flights.hasContact`: presence consumers must not infer absence
     * from the capped `getAllPositions` rows. Id matching follows trackById —
     * exact key first, then lowercase.
     * A disabled layer keeps its records but hides the collection, so it must
     * decline rather than answer from data the user can no longer see.
     * @param {string} icao24 Contact identifier.
     * @returns {boolean|null} Presence, or null when the layer is disabled or
     *   holds no data and therefore cannot answer.
     */
    hasContact(icao24) {
      const icons = flightState._icons;
      if (!icons || !icons.show || icons.count === 0) return null;
      if (!icao24) return false;
      const id = String(icao24).trim();
      return icons.has(id) || icons.has(id.toLowerCase());
    },

    getAllPositions(maxCount = 500) {
      const icons = flightState._icons;
      if (!icons || icons.count === 0) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 500, min: 1 });
      const t = parts.icons._displayMs();

      const result = [];
      for (const icao24 of icons.ids()) {
        const pos = icons.position(icao24, t, vec());
        const carto = toLonLatH(pos);
        if (!carto) continue;
        const info = flightState.records.data.get(icao24);
        result.push({
          id: icao24, // identity (trackById/Context resolve this)
          // Last surface still reading as the raw hex for a callsign-less
          // contact — same chain as getNearby/getDetectableObjects/getTrackedSubject.
          label:
            _toCleanText(info?.callsign) ||
            _toCleanText(info?.registration) ||
            icao24,
          position: pos,
          latitude: carto.lat,
          longitude: carto.lon,
          altitudeM: carto.height,
        });
        if (result.length >= limit) break;
      }
      return result;
    },

    /**
     * Snapshot the layer's in-memory records as plain JSON-safe objects for
     * the analyst query engine. On-demand only (called at most once per
     * spoken query) — zero per-frame cost, no listeners, no caching. Returns
     * [] while the layer is disabled or empty.
     * @param {number} [maxCount=2000] - Maximum records to return (truncation).
     * @returns {Array<Object>} See mapAnalystRecord for the record shape.
     */
    getAnalystRecords(maxCount = 2000) {
      if (!flightState._icons?.show || flightState.records.data.size === 0)
        return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      const result = [];
      for (const [icao24, info] of flightState.records.data) {
        result.push(mapAnalystRecord(icao24, info));
        if (result.length >= limit) break;
      }
      return result;
    },

    /**
     * Where each aircraft `getAnalystRecords` lists by default is, its record
     * built only when asked for (src/data/lightPoints.js).
     */
    getNearbyRecords: createLightPoints({
      ids: loadedIds,
      place(icao24, point) {
        const info = flightState.records.data.get(icao24);
        if (!Number.isFinite(info?.rawLat) || !Number.isFinite(info.rawLon))
          return false;
        point.lat = info.rawLat;
        point.lon = info.rawLon;
        return true;
      },
      record: loadedRecord,
    }),

    /** The records `getAnalystRecords` lists by default that may carry a warning. */
    getWarningRecords() {
      const result = [];
      for (const icao24 of loadedIds()) {
        const info = flightState.records.data.get(icao24);
        if (!mayCarryWarning(info)) continue;
        result.push(loadedRecord(icao24));
      }
      return result;
    },

    /**
     * The track reference of a loaded aircraft, so it can be looked up again
     * once it has left the feed (see locate).
     * @param {string} icao24
     * @returns {string|null}
     */
    referenceOf(icao24) {
      const id = String(icao24 ?? '')
        .trim()
        .toLowerCase();
      if (!id) return null;
      return flightState.records.data.get(id)?.sourceReference ?? id;
    },

    /**
     * Where an aircraft is at the layer's time (the world clock's while the
     * layer follows it, else now), from its own track: for an aircraft that
     * has left the feed, so it can be found again.
     * @param {string} icao24
     * @param {{reference?: string, signal?: AbortSignal}} [options]
     * @returns {Promise<{status: 'found', lat: number, lon: number,
     *   altitudeM: ?number, observedAtMs: number}|{status: 'none'}>}
     */
    locate(icao24, { reference, signal } = {}) {
      const atMs = followsClock(flightState) ? flightState.now() : undefined;
      return locateOnTrack(
        flightState.feed._source,
        reference ??
          flightState.records.data.get(
            String(icao24 ?? '')
              .trim()
              .toLowerCase(),
          )?.sourceReference ??
          String(icao24 ?? '')
            .trim()
            .toLowerCase(),
        { atMs, signal },
      );
    },

    /**
     * Select an aircraft by ICAO24 address as a click on it does: selected
     * with its trail and card, centred once, not followed
     * (src/data/clickSelect.js). A click on the selected one centres it
     * again, unless the camera follows it.
     * @param {string} icao24
     * @param {{origin?: string, center?: boolean}} [options] `center: false`
     *   selects it and leaves the camera to the caller (a pick from a list
     *   frames it).
     * @returns {boolean} True if the aircraft exists and was selected.
     */
    pickById(icao24, { origin = 'user', center = true } = {}) {
      if (!icao24) return false;
      let id = String(icao24).trim();
      if (!flightState._icons?.has(id)) id = id.toLowerCase();
      if (!flightState._icons?.has(id)) return false;
      parts.tracking._cancelPendingTrackingRestore();
      if (flightState._trackedIcao === id) {
        if (center && !parts.tracking._trackedIsFollowed())
          parts.tracking._centerTracked();
        return true;
      }
      parts.tracking._trackFlight(id, { origin, follow: false, center });
      return flightState._trackedIcao === id;
    },

    /**
     * Start camera-tracking an aircraft by ICAO hex identifier.
     * @param {string} icao24 - ICAO hex identifier of the aircraft.
     * @returns {boolean} True if the aircraft exists and tracking started.
     */
    trackById(icao24, { origin = 'programmatic' } = {}) {
      if (!icao24) return false;
      let id = String(icao24).trim();
      if (!flightState._icons?.has(id)) id = id.toLowerCase();
      if (!flightState._icons?.has(id)) return false;
      if (parts.tracking._isExplicitTrackingOrigin(origin))
        parts.tracking._cancelPendingTrackingRestore();
      if (flightState._trackedIcao === id) {
        // Selected by a click, which does not follow: following is asked
        // for now.
        if (!parts.tracking._trackedIsFollowed())
          parts.tracking._followTracked();
        return parts.tracking._publishTrackedSelection(id, origin);
      }
      parts.tracking._trackFlight(id, { origin });
      return true;
    },

    /** Resolve a shared Follow target only against the latest accepted refresh. */
    async resolveTrackingRestoreTarget(
      icao24,
      { signal = null, origin = 'share-restore' } = {},
    ) {
      if (signal?.aborted)
        return {
          status: 'cancelled',
          reason: String(signal.reason || 'aborted'),
        };
      const id = String(icao24 ?? '')
        .trim()
        .toLowerCase();
      if (!id) return { status: 'missing', reason: 'invalid-target' };
      const outcome = flightState.feed._lastTrackingRefreshOutcome;
      if (outcome.status !== 'accepted') {
        return {
          status: 'source-unavailable',
          reason: `${flightState.feed._lastSource} snapshot unavailable`,
          refreshEpoch: outcome.epoch,
          source: outcome.source,
        };
      }
      if (!outcome.ids.has(id)) {
        return {
          status: 'missing',
          reason: 'target-absent-from-snapshot',
          refreshEpoch: outcome.epoch,
          source: outcome.source,
        };
      }
      if (signal?.aborted)
        return {
          status: 'cancelled',
          reason: String(signal.reason || 'aborted'),
        };
      const followed = this.trackById(id, { origin });
      return followed
        ? {
            status: 'found',
            refreshEpoch: outcome.epoch,
            source: outcome.source,
          }
        : {
            status: 'source-unavailable',
            reason: 'target-not-renderable',
            refreshEpoch: outcome.epoch,
          };
    },

    /** Reapply the canonical follow frame without recreating the selected flight. */
    refocusTrackedById(icao24, { origin = 'programmatic' } = {}) {
      if (
        !icao24 ||
        flightState._cockpitContactMode ||
        !flightState._viewer ||
        !flightState._trackedEntity
      )
        return false;
      let id = String(icao24).trim();
      if (!flightState._icons?.has(id)) id = id.toLowerCase();
      if (id !== flightState._trackedIcao || !flightState._followTarget)
        return false;
      // Following the same target again frames it afresh; one a click
      // selected (not followed) is followed from here.
      parts.tracking._followTracked();
      parts.tracking._publishTrackedSelection(id, origin);
      return true;
    },

    /**
     * Stop tracking the currently followed aircraft (no-op if none).
     * @returns {boolean} Always true.
     */
    stopTracking({ origin = 'programmatic' } = {}) {
      parts.tracking._cancelPendingTrackingRestore();
      parts.tracking._clearTracking(false, { origin });
      return true;
    },

    /**
     * Release follow-camera ownership without clearing the selected aircraft,
     * its trail, or its Context subject.
     * @returns {boolean} Whether an aircraft remains selected.
     */
    releaseCameraOwnership() {
      return parts.tracking._releaseCameraOwnership();
    },

    cancelPendingTrackingRestore() {
      parts.tracking._cancelPendingTrackingRestore();
    },

    /**
     * Describe the currently tracked aircraft at its dead-reckoned position.
     * @returns {{icao24: string, callsign: string|null, latitude: number, longitude: number, altitudeM: number|null, velocityMps: number|null, track: number|null, verticalRateMps: number|null}|null}
     *   Tracked aircraft info, or null when nothing is tracked.
     */
    getTrackedInfo() {
      if (!flightState._trackedIcao) return null;
      const described = _describeFlight(flightState._trackedIcao);
      if (!described) return null;
      const { position, ...rest } = described;
      return rest;
    },

    /**
     * The tracked aircraft's Earth-fixed drawn position this frame: the
     * per-frame display cache shared by the tracked billboard, 3D model and
     * follow camera, never a separate dead-reckoning pass.
     * @param {{x: number, y: number, z: number}} [result] Receives the position.
     * @param {{drawnFor?: string, onGround?: boolean, ground?: object}} [drawn]
     *   Optional identity check (`drawnFor` must match the tracked ICAO24).
     *   Sets `drawn.onGround`; if `drawn.ground` is provided, populates `lat`,
     *   `lon`, `altitudeM`, `renderAltitudeM` and `onGround`.
     * @returns {{x: number, y: number, z: number}|null} Drawn ECEF position,
     *   or null when nothing is tracked or `drawnFor` does not match.
     */
    getTrackedDrawnPosition(result, drawn) {
      const icao24 = flightState._trackedIcao;
      if (!icao24) return null;
      if (drawn?.drawnFor !== undefined) {
        const expected = String(drawn.drawnFor).trim().toLowerCase();
        if (!expected || expected !== icao24.toLowerCase()) return null;
      }
      // Establish or reuse this frame's single cached display position
      // (idempotent within one rendered frame via renderedFrames).
      const display =
        parts.motion._trackedDisplayPosition(icao24) ||
        parts.icons._iconPosition(icao24, flightState._scratchTrackedDrawn);
      const pos =
        (parts.rendering._modelOwnsVisual(icao24)
          ? parts.motion._trackedVisualCached()
          : null) || display;
      if (!pos) return null;
      const out = result ?? {};
      out.x = pos.x;
      out.y = pos.y;
      out.z = pos.z;
      const info = flightState.records.data.get(icao24);
      const onGround = info?.onGround === true;
      if (drawn) {
        drawn.onGround = onGround;
        if (drawn.ground) {
          const carto = toLonLatH(pos);
          if (!carto) return null;
          drawn.ground.lat = carto.lat;
          drawn.ground.lon = carto.lon;
          const reportedAlt = aviationAltitudeM(info);
          drawn.ground.altitudeM = Number.isFinite(carto.height)
            ? carto.height
            : reportedAlt;
          drawn.ground.renderAltitudeM = carto.height;
          drawn.ground.onGround = onGround;
        }
      }
      return out;
    },

    /**
     * Return the current aircraft as a Context subject without changing
     * tracking or camera ownership.
     * @returns {{layerId: string, id: string, label: string, position: {x: number, y: number, z: number}}|null}
     *   Detached subject descriptor, or null when no aircraft is tracked.
     */
    getTrackedSubject() {
      if (!flightState._trackedIcao) return null;
      const described = _describeFlight(flightState._trackedIcao);
      if (!described?.position) return null;
      return {
        layerId: 'military',
        id: described.icao24,
        // Same label chain as getNearby/getDetectableObjects: a callsign-less
        // contact reads as its registration, never as the raw ICAO hex.
        label: described.callsign || described.registration || described.icao24,
        position: clone(described.position),
      };
    },

    /**
     * Publish the currently tracked aircraft to Contacts and the shared
     * selection slot without changing camera ownership.
     * @param {string} [origin='programmatic'] Selection origin.
     * @returns {boolean} True when a tracked aircraft was published.
     */
    publishTrackedSelection(origin = 'programmatic') {
      if (!flightState._trackedIcao) return false;
      return parts.tracking._publishTrackedSelection(
        flightState._trackedIcao,
        origin,
      );
    },

    /**
     * Return current layer health/status for the HUD status chip.
     * @returns {{count: number, lastUpdate: number|null, stale: boolean, error: string|null, status: number|'unavailable'|null, timedReadFailed?: true, retryInSec: number}}
     */
    getStats() {
      const timeCoverage = flightState.timeline?.coverage?.() ?? null;
      // Its read of the time shown failed, or play ran past the rows
      // applied after a read failed (timedReadFailures).
      const timedFailed =
        followsClock(flightState) &&
        flightState.feed._timedReads?.failed(
          () => flightState.timeline?.reachesAt?.(flightState.now()) === true,
        ) === true;
      const retryInSec = flightState.feed._retryAt
        ? Math.max(
            0,
            Math.ceil((flightState.feed._retryAt - Date.now()) / 1000),
          )
        : 0;
      return {
        count: flightState.feed._count,
        lastUpdate: flightState.feed._lastUpdate,
        stale: flightState.feed._backoff,
        // A snapshot of unknown time: its age is unknown.
        ...(flightState.feed._timeUnknown && { dataAt: null }),
        error: flightState.feed._lastError,
        // Following the clock, a failed read of the time shown is said
        // plainly: the layer is unavailable at that time, not loading, and
        // what it still holds is not of that time (`timedReadFailed`).
        ...(timedFailed
          ? { status: 'unavailable', timedReadFailed: true }
          : { status: flightState.feed._lastStatus }),
        retryInSec,
        source: flightState.feed._lastSource,
        fallback: false,
        // Following the world clock, the snapshot's age is told from its time.
        ...(followsClock(flightState) && { atMs: flightState.now() }),
        // The time the source has data for, so an answer at a time outside
        // it says where the data is instead of waiting for it.
        ...(timeCoverage && { timeCoverage }),
      };
    },
  };

  return {
    _toFiniteNumber,
    _toCleanText,
    _formatAltitude,
    _likelyLanded,
    _describeFlight,
    _normalizeTrackedIcao,
    mapAnalystRecord,
    methods,
  };
}
