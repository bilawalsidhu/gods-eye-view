import { findCamera, findFrame, rendererOf } from '../../render/rendererOf.js';
import {
  IconSizer,
  sizeOrientedBracket,
  VIEW_GLYPH_FADE_MAX_PX,
} from '../../data/iconTrueSize.js';
import {
  aircraftRecessionFrame,
  getAircraftRecessionParams,
} from '../../data/aircraftRecession.js';
import { aircraftViewFrame } from '../../data/aircraftViews.js';
import { fleetModelSet } from '../../data/fleetModels.js';
import { headingFrame, modelIsRendering } from '../../data/modelRecord.js';
import {
  AIRCRAFT_ICON_VIEW,
  GLYPH_HALF_EXTENT,
} from '../../data/aircraftIconArt.js';
import { displayedKinematics } from '../../data/motionModel.js';
import { LonLat, toLonLatH, toLonLatInto } from '../../geo/ellipsoid.js';
import {
  clone,
  distance as distanceBetween,
  vec,
  Vec3,
} from '../../geo/vector.js';
import { isExplicitLayerStateOrigin } from '../../data/layerState.js';
import { modelVisualAnchor } from '../../data/modelVisualAnchor.js';
import {
  rankContactMatch,
  contactMatchWins,
  CONTACT_MATCH_TIER,
} from '../../data/contactMatch.js';
import { aircraftIncludedInNearby } from '../../data/aircraftNearbyPolicy.js';
import {
  LANDED_ALT_MAX_M,
  LANDED_SPEED_MAX_MPS,
  FOCUS_EVIDENCE_DEV,
  FLEET_DR_INTERVAL_MS,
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
import { matchesFlightFilter } from './categories.js';
import { isSimulated } from './recordPolicy.js';
import { declareDetectionFields } from '../../data/detectionFields.js';

// An aircraft's degrees, worked out into this one kept LonLat and copied to
// its detection object (see LonLat).
const flightLonLat = new LonLat();

/**
 * Set a pass's sizer: the camera, and how aircraft recede at its height.
 * @param {IconSizer} sizer
 */
function seenSizer(sizer, camPose, camPos, vpHeight) {
  sizer.view(camPose, camPos, vpHeight);
  sizer.recedeBy(
    aircraftRecessionFrame(camPose?.height),
    getAircraftRecessionParams(),
  );
}

/**
 * An aircraft's detection object, kept across passes. Made with every field
 * a pass writes on it, in the order it writes them, then detection's own
 * (`declareDetectionFields`): every one is one shape, so its numbers (its
 * `lon` and `lat`, its bracket) are written in place, not boxed. Fields a
 * pass reads before it writes them start undefined, as unwritten.
 */
class DetectableFlight {
  constructor(icao24) {
    this.sourceId = icao24;
    this.type = 'AIR';
    this._weldPos = new Vec3();
    this._iconPos = new Vec3();
    this.position = null;
    this.tracked = false;
    this.headingDeg = Number.NaN;
    this.bracketHalfWidth = 0;
    this.bracketHalfHeight = 0;
    this.id = undefined;
    this._labelUnnamed = undefined;
    this._labelCallsign = undefined;
    this._labelRegistration = undefined;
    this._labelTypeCode = undefined;
    this._labelOnGround = undefined;
    this.skipLabel = false;
    this.operator = undefined;
    this.aircraftClass = undefined;
    this.icao24 = icao24;
    this.callsign = '';
    this.registration = '';
    this.typeCode = '';
    this.category = undefined;
    this.countryCode = '';
    this.originCountry = '';
    this.military = false;
    this.lon = Number.NaN;
    this.lat = Number.NaN;
    this.altitude = undefined;
    this._altitude = undefined;
    this.metric = undefined;
    this._interestKlass = undefined;
    this._interestOnGround = undefined;
    this._interestStale = undefined;
    this.interest = undefined;
    this.tier = undefined;
    this.salience = undefined;
    declareDetectionFields(this);
  }
}

// Public passenger-airline designators, major scheduled carriers from every
// region. Cargo and charter operators stay out; a mixed carrier's freighter
// flights cannot be told apart by callsign. A generic flight callsign or a
// negative match in the military registry is not civilian identification.
const PASSENGER_AIRLINE_FILTER = Object.freeze({
  airlines: Object.freeze(
    (
      'AAL AAR AAY ABL ABY ACA AEA AEE AFL AFR AIC AIQ AKJ AMX ANA ANZ APJ ARG ' +
      'ASA AUA AVA AWQ AXB AXM AZU BAW BEL BTI BTK CAL CCA CEB CES CFG CHH CMP ' +
      'CPA CQH CSH CSN CSZ CTN CXA DAH DAL DKH DLH EDV EIN EJU ELY ENY ETD ETH ' +
      'EVA EWG EXS EZS EZY FDB FFT FIN GFA GIA GLO HAL HVN IBE IBS ICE IGO ITY ' +
      'JAL JBU JIA JJA JNA JST JZA KAC KAL KLM KNE KQA LAN LNI LOT MAS MSR NAX ' +
      'NKS NOZ OMA PAL PGT POE QFA QTR RAM RJA ROT ROU RPA RUK RYR SAA SAS SEJ ' +
      'SIA SKW SVA SWA SWR SXS TAM TAP TAR TGW THA THY TRA TVF TWB UAE UAL VIR ' +
      'VIV VJC VLG VOE VOI VOZ WJA WUK WZZ XAX'
    ).split(' '),
  ),
  types: Object.freeze([]),
});

/** The feed query around the camera's ground point, or {} with none. */
export function flightQuery(viewer) {
  const pose = viewer ? findCamera(viewer)?.pose() : null;
  // An eye at the earth's centre has no ground point: the pose gives NaN.
  return pose && Number.isFinite(pose.lat) && Number.isFinite(pose.lon)
    ? { latitude: pose.lat, longitude: pose.lon }
    : {};
}

export function createQueries({
  flightState,
  services,
  parts,
  layer,
  resolveAsset,
}) {
  const { isTr3b, tr3bTypeLabel, tr3bAircraftClass } =
    services.aircraftPresentation;
  const { formatFlightLevel } = services.labels;
  const spriteFrame = new Float64Array(16);
  const { isMilitaryIcao } = services.militaryRegistry;
  const {
    setFocusDeemphasisParams,
    getFocusDeemphasisParams,
    setFocusEvidenceNowMs,
    advanceFocusEvidenceNowMs,
  } = services.focus;
  const { setAircraftRecessionParams, getAircraftRecessionParams } =
    services.recession;

  /**
   * Cheap equirectangular distance (km) — plenty accurate for the ~150 km
   * ground-floor clamp gate; runs once per contact per poll, so no trig-heavy
   * haversine needed.
   * @param {number} lat1 @param {number} lon1 @param {number} lat2 @param {number} lon2
   * @returns {number} Approximate great-circle distance in km.
   */

  /**
   * True when the aircraft's latest metadata reads "on or about the runway"
   * (low + slow) — see the landed fast-cull rationale above. Both gates must
   * hold, so a plane missing either datum keeps the normal grace.
   * @param {string} icao24 - ICAO 24-bit transponder address.
   * @returns {boolean}
   */

  function _likelyLanded(icao24) {
    const info = flightState.records.data.get(icao24);
    if (!info) return false;
    // Fast-cull only contacts seen airborne this session. A contact first seen grounded
    // rides the normal MISSING_POLL_LIMIT grace and keeps its identity and warmed floors
    // across ground-coverage flaps.
    if (info.wasAirborne !== true) return false;
    // Was airborne, then grounded, then VANISHED from the poll — landed ghost.
    if (info.onGround) return true;
    return (
      Number.isFinite(info.altitude) &&
      info.altitude < LANDED_ALT_MAX_M &&
      Number.isFinite(info.velocity) &&
      info.velocity < LANDED_SPEED_MAX_MPS
    );
  }

  /**
   * Normalize a value to a trimmed string. A whitespace-only field ("   ") is
   * truthy, so every label chain must trim FIRST and then fall through.
   * @param {*} value - Any value (typically a metadata string or null).
   * @returns {string} Trimmed string, or '' if falsy.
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
   * The layer's ONE label convention: spoken callsign → tail registration → raw
   * ICAO hex. Mirrors militaryFlights.js so the same aircraft reads identically
   * in both layers.
   *
   * Registration is aircraft IDENTITY, not route, so unlike the origin/destination
   * line it is NOT plausibility-gated — an adsbdb tail number describes the
   * airframe itself and cannot go stale the way a leg can.
   *
   * This is a DISPLAY string only. Identity everywhere in this layer is `icao24`
   * (the `_icons`/`_flightData` key, the `sourceId` detection declutter hashes,
   * the `id` that trackById/Context cohorts resolve) — never the label.
   * @param {string} icao24 - ICAO 24-bit transponder address (the identity key).
   * @param {Object|null|undefined} info - `_flightData` record for this aircraft.
   * @returns {string} Display label; never empty.
   */

  function _contactLabel(icao24, info) {
    return (
      _toCleanText(info?.callsign) || _toCleanText(info?.registration) || icao24
    );
  }

  /**
   * The map callout's text: callsign, registration, else the type code
   * (`B738`). Null when only the bare ICAO address is known and the contact
   * is on the ground: an apron full of hex codes says nothing, so its box
   * stays and its label goes. Cards and tracking keep `_contactLabel`.
   * @param {string} icao24
   * @param {object|undefined} info
   * @returns {string|null}
   */
  function _calloutLabel(icao24, info) {
    const named =
      _toCleanText(info?.callsign) ||
      _toCleanText(info?.registration) ||
      _toCleanText(info?.typeCode);
    if (named) return named;
    return info?.onGround ? null : icao24;
  }

  /**
   * Build a public descriptor for one aircraft using its best current position
   * (dead-reckoned when history exists, billboard position otherwise).
   * @param {string} icao24 - ICAO 24-bit transponder address.
   * @returns {{icao24: string, callsign: string|null, position: {x: number, y: number, z: number}, latitude: number, longitude: number, altitudeM: number|null, velocityMps: number|null, track: number|null, verticalRateMps: number|null}|null}
   *   Descriptor with a cloned position, or null if the aircraft is unknown.
   */

  function _describeFlight(icao24) {
    // DATA, NOT PIXELS — deliberately UNFLOORED (2026-08-19). The display floor
    // lifts grounded contacts onto the visible mesh so the sprite you see is not
    // buried; that is a rendering correction, not a measurement. This descriptor
    // feeds query/analyst/subject APIs — `findByQuery` (voice track-by-name),
    // `getTrackedInfo` (cockpit + readout altitude), `getTrackedSubject`
    // (proximity counts and distances) — where the honest answer is what the
    // aircraft REPORTED, not where its icon was nudged to avoid clipping tiles.
    // `altitudeM` is therefore the barometric/aviation value and `renderAltitudeM`
    // the fix-time datum, neither of them the floored display height. No
    // user-visible surface renders `position` as the plane's on-screen location —
    // every visual consumer reads the floored per-frame cache instead (see
    // `_trackedDisplayPosition`). If that ever changes, floor this path too.
    const info = flightState.records.data.get(icao24);
    const basePos =
      parts.motion._deadReckon(icao24) ||
      parts.icons._iconPosition(icao24, vec());
    if (!basePos) return null;
    const displayed = displayedKinematics({
      derivedSpeedMps: flightState._drSpeedMps,
      derivedTrackDeg: flightState._drCourseDeg,
      reportedSpeedMps: info?.velocity,
      derivedFromPlacement: flightState._drSpeedPlaced === true,
      reportedTrackDeg: info?.true_track,
    });
    const carto = toLonLatH(basePos);
    if (!carto) return null;
    return {
      icao24,
      callsign: String(info?.callsign || '').trim() || null,
      position: clone(basePos),
      latitude: carto.lat,
      longitude: carto.lon,
      // Reported barometric altitude in metres, sticky; null until the contact
      // reports one or is seen on the ground.
      altitudeM: Number.isFinite(info?.altitude) ? info.altitude : null,
      renderAltitudeM: Number.isFinite(info?.renderAltitudeM)
        ? info.renderAltitudeM
        : carto.height,
      onGround: info?.onGround === true,
      velocityMps: displayed.speedMps,
      track: displayed.trackDeg,
      // Climb/descent rate, the one kinematic field `mapAnalystRecord` already
      // published (as `verticalRateMps`) but this descriptor did not, so a
      // consumer reading the tracked seam had to reach back into `_flightData`
      // for it. Reported, never derived: `stickyNumber` in records.js keeps the
      // last value across a blank poll, and an absent rate stays null rather
      // than becoming a level-flight 0 the aircraft never transmitted.
      verticalRateMps: Number.isFinite(info?.verticalRate)
        ? info.verticalRate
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
      airline: info?.airline ?? null,
      // CLASS label follows the TR-3B conversion so every downstream card
      // (cockpit, Contacts, analyst) agrees with the triangle on screen.
      typeName: tr3bTypeLabel(icao24, info?.typeName ?? null),
      typeCode: tr3bTypeLabel(icao24, info?.typeCode ?? null),
      // IDENTITY, deliberately NOT converted: registration is the airframe's tail
      // number and feeds `_contactLabel`'s callsign → registration → hex chain, so
      // a converted contact keeps the label convention every other contact uses.
      // Trimmed like `callsign` above so every consumer (cockpit readout, voice
      // narration, getTrackedSubject) can use it as a label link without
      // re-guarding a whitespace-only enrichment value.
      registration: _toCleanText(info?.registration) || null,
      origin:
        info?.route && parts.tracking._routeIsPlausible(icao24, info.route)
          ? info.route.origin.code
          : (info?.ownOrigin ?? null),
      destination:
        info?.route && parts.tracking._routeIsPlausible(icao24, info.route)
          ? info.route.destination.code
          : (info?.ownDestination ?? null),
      route:
        info?.route && parts.tracking._routeIsPlausible(icao24, info.route)
          ? {
              origin: { ...info.route.origin },
              destination: { ...info.route.destination },
            }
          : null,
      // The airframe's Planespotters photo for the Context panel; a military
      // aircraft or a converted TR-3B (it would name the real one) shows none.
      photo:
        info?.photo && !isTr3b(icao24) && !isMilitaryIcao(icao24)
          ? { ...info.photo }
          : null,
    };
  }

  function _normalizeTrackedIcao(candidate) {
    const normalized = String(candidate ?? '')
      .trim()
      .toLowerCase();
    return normalized || null;
  }

  /**
   * Map one aircraft's internal poll record to a plain JSON-safe analyst
   * record (analyst query engine seam). Pure — no Cesium types, no fetches;
   * enrichment fields read the CACHED adsbdb values only. Missing/unknown
   * fields are null, never NaN/undefined. The route-plausibility verdict is
   * computed by the CALLER (it needs the billboard position) and passed in,
   * so an implausible cached route is never surfaced as fact.
   * @param {string} icao24 - ICAO 24-bit transponder address.
   * @param {Object|null|undefined} info - `_flightData` record for this aircraft.
   * @param {{military?: boolean, routeOk?: boolean}} [flags] - Shared-registry
   *   military flag + route-plausibility verdict.
   * @returns {{id: string, icao24: string, callsign: string|null,
   *   registration: string|null, lat: number|null,
   *   lon: number|null, altitudeM: number|null, measuredHeightM: number|null,
   *   renderAltitudeM: number|null, speedMps: number|null, heading: number|null,
   *   verticalRateMps: number|null, onGround: boolean,
   *   military: boolean, aircraftClass: string|null, transmitter: boolean,
   *   stationType: string|null, originCountry: string|null,
   *   operator: string|null, squawk: string|null, emergency: boolean,
   *   emergencyKind: string|null, emergencySource: 'squawk'|'ads-b'|null,
   *   emergencyBroadcast: string|null, lastContactAtMs: number|null, routeOrigin: string|null,
   *   routeDestination: string|null}}
   */

  /** An airport at one end of a route, when it has a position. */
  function routeEnd(airport) {
    const lat = Number(airport?.lat ?? airport?.latitude);
    const lon = Number(airport?.lon ?? airport?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return {
      code: String(airport?.code ?? '').trim() || null,
      name: String(airport?.name ?? airport?.municipality ?? '').trim() || null,
      lat,
      lon,
    };
  }

  function mapAnalystRecord(
    icao24,
    info,
    { military = false, routeOk = false } = {},
  ) {
    const num = (v) => (Number.isFinite(v) ? v : null);
    const text = (v) => {
      const t = String(v ?? '').trim();
      return t || null;
    };
    const callsign = text(info?.callsign);
    return {
      // Display identity for the narration layer. `id` is NOT a queryable field
      // (see ANALYST_LAYERS) and follow-ups carry whole records, so this is a
      // label, not a key — the engine keys on `icao24` below.
      id: callsign || text(info?.registration) || icao24,
      icao24,
      callsign,
      // A looked-up registration, else the record's own.
      registration: text(info?.registration),
      lat: num(info?.rawLat),
      lon: num(info?.rawLon),
      // Barometric/MSL, the aviation field, not the render height. On the
      // ground it reads 0, as the Cockpit does: OpenSky sends no altitude
      // there, so `altitude` still holds the last airborne one.
      altitudeM: info?.onGround === true ? 0 : num(info?.altitude),
      // Overhead uses the reported height (geo, else baro), or null while invented.
      measuredHeightM:
        info?.renderAltitudeInvented === true
          ? null
          : num(info?.renderAltitudeM),
      // Ellipsoid height the aircraft is drawn at; readers use it when
      // `altitudeM` is null.
      renderAltitudeM: num(info?.renderAltitudeM),
      speedMps: num(info?.velocity),
      heading: num(info?.true_track),
      verticalRateMps: num(info?.verticalRate),
      onGround: info?.onGround === true,
      military,
      // A converted contact reports the class it RENDERS as, so an analyst
      // filter/superlative agrees with the triangle on screen.
      aircraftClass: tr3bAircraftClass(icao24, text(info?.klass)),
      // The type as its lookup names it, for the context card's head; a
      // converted contact's is what it renders as, like its class.
      typeName: tr3bTypeLabel(icao24, text(info?.typeName)),
      // What picks its fleet model, for the context card's turning model.
      typeCode: text(info?.typeCode),
      category: info?.category ?? null,
      // What draws it as a fixed station whatever its type, for the card's model.
      transmitter: info?.transmitter === true,
      stationType: text(info?.stationType),
      originCountry: text(info?.originCountry),
      operator: text(info?.airline),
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
      // Not a real aircraft: its card says the track is simulated.
      ...(isSimulated(info) && { trackSource: 'simulated' }),
      // A model of its own the layer draws it with (`contactModels`), for
      // the card's turning model; absent for one drawn by its type.
      ...(parts.rendering?._ownModelSpec?.(info) && {
        ownModel: info.model,
      }),
      // Latest known general aircraft-message contact, retained if a poll
      // has no time. This is not the receipt time of the current status.
      lastContactAtMs: num(info?.lastContactEpochMs),
      // A looked-up route that fits, else the record's own route ends.
      routeOrigin: routeOk
        ? text(info?.route?.origin?.code)
        : text(info?.ownOrigin),
      routeDestination: routeOk
        ? text(info?.route?.destination?.code)
        : text(info?.ownDestination),
      // The airports themselves, for the context card's route globe.
      routeFrom: routeOk ? routeEnd(info?.route?.origin) : null,
      routeTo: routeOk ? routeEnd(info?.route?.destination) : null,
      // The scheduled route when it does not fit where the plane is (often
      // another leg of the same flight number): the card shows it marked
      // unverified, everything else still treats the flight as routeless.
      routeScheduled:
        !routeOk && info?.route?.origin?.code && info?.route?.destination?.code
          ? {
              from: text(info.route.origin.code),
              to: text(info.route.destination.code),
            }
          : null,
    };
  }
  /**
   * How many simulated contacts are drawn, by each one's own record: the
   * count leaves them out. An id no longer drawn, or whose record is no
   * longer simulated, is let go.
   */
  function _simulatedDrawn() {
    const ids = flightState._simulatedIds;
    const icons = flightState._icons;
    if (!ids?.size || !icons) return 0;
    const data = flightState.records.data;
    let drawn = 0;
    for (const id of ids)
      if (icons.has(id) && isSimulated(data.get(id))) drawn++;
      else ids.delete(id);
    return drawn;
  }

  /** What names each loaded aircraft; none while the layer draws nothing. */
  const loadedIds = () =>
    flightState._icons?.show ? flightState.records.data.keys() : [];

  /** A loaded aircraft's record, as `getAnalystRecords` lists it. */
  function loadedRecord(icao24) {
    const info = flightState.records.data.get(icao24);
    const routeOk =
      !!info?.route && parts.tracking._routeIsPlausible(icao24, info.route);
    return mapAnalystRecord(icao24, info, {
      military: isMilitaryIcao(icao24),
      routeOk,
    });
  }

  const methods = {
    mapAnalystRecord,

    id: 'flights',

    name: 'Live Flights',

    icon: 'flight',

    source: flightState.feed._lastSource,

    // Browser-harness seam: isolates synthetic display-floor scenarios without
    // changing any production lifecycle or cache policy.
    _clearDisplayFloorStateForTest:
      parts.testing._clearDisplayFloorStateForTest,

    /** @type {number} Polling interval (ms) between update() calls */
    updateInterval: POLL_INTERVAL_MS,

    /**
     * Live layer params.
     * `models3d` toggles 3D glTF model rendering for the FLEET: when on, aircraft within
     * MODEL_ADD_M (3 km) of the camera become 3D models, drawn at their true size.
     * The TRACKED contact follows the same rule (`_trackedModelRegimeActive`), so selecting
     * a contact never turns its icon into a model or its model into an icon.
     * `models3dMode` is 'proximity' (cap MODEL_MAX) or 'all' (cap MODEL_MAX_ALL); both use the 3 km radius.
     * `airliners`, `regional`, `bizjets`, `light`, `helicopters`, `ground` and `other`
     * show or hide a category; `airlines` (ICAO airline designators, such as DAL) and
     * `types` (ICAO type designators, such as A320) draw only the contacts they name,
     * and an empty list draws every one (categories.js).
     * @param {{models3d?: boolean, models3dMode?: 'proximity'|'all', selectedFlightsTrackingId?: string|null}} params
     */
    setParams(params = {}, { origin = 'programmatic' } = {}) {
      if (
        isExplicitLayerStateOrigin(origin) &&
        !Object.hasOwn(params, 'selectedFlightsTrackingId')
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
        // cold and thermal-reactive variants directly. Bounded by the operator's
        // own conversions, so this never touches the ordinary fleet.
        parts.tracking._refreshTr3bForStyle();
      }
      // A scene holds the layer's whole state: one saved before the airline
      // and type filter had any carries no filter.
      parts.categories.setCategories(
        origin === 'scene' ? { airlines: [], types: [], ...params } : params,
      );
      if (Object.hasOwn(params, 'selectedFlightsTrackingId')) {
        const requested = _normalizeTrackedIcao(
          params.selectedFlightsTrackingId,
        );
        const previousPending = flightState._pendingTrackingRestore?.id ?? null;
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
        // A target it no longer waits for may be in a hidden category.
        if (
          previousPending &&
          previousPending !== flightState._pendingTrackingRestore?.id &&
          previousPending !== flightState._trackedIcao
        )
          parts.categories.refilter(previousPending);
      }
      return true;
    },

    getParams() {
      return {
        models3d: flightState._models3dEnabled,
        models3dMode: flightState._models3dMode,
        irBoost: flightState._irBoost,
        selectedFlightsTrackingId: flightState._trackedIcao,
        ...flightState._categories,
        airlines: [...flightState._flightFilter.airlines],
        types: [...flightState._flightFilter.types],
      };
    },

    /**
     * Whether a widened category or airline/type filter has drawn what it
     * let back in: resolves true once the poll or load it brought forward is
     * applied, false when that failed or never ran.
     * @returns {Promise<boolean>}
     */
    flightFilterRefilled() {
      return parts.categories.refilled();
    },

    /** The row's category chips (categories.js). */
    getRowControls() {
      return parts.categories.rowControls();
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
     * Return a subsample of currently visible aircraft for detection overlay
     * rendering (e.g. bounding boxes drawn on-screen by the CCTV detection layer).
     *
     * Uses a deterministic stride + seed to select a spatially distributed
     * subset without sorting or shuffling.
     *
     * @param {object}  [options]
     * @param {number}  [options.maxCount] - Maximum number of objects to return.
     * @param {number}  [options.seed]     - Deterministic offset into the stride pattern.
     * @returns {Array<{position: {x: number, y: number, z: number}, id: string, type: string, skipLabel: boolean}>}
     */
    /**
     * Compute a camera-independent integer interest score (`0..15`) for one
     * aircraft so high-altitude showcase ranking favors distinctive airframes,
     * active routes, strong climbs/descents, and real callsigns over flat ICAO
     * hashes.
     */
    _flightInterestScore(info) {
      if (!info) return 0;
      let score = 2;
      const klass = String(info.klass || '').toLowerCase();
      if (
        klass === 'quadjet' ||
        klass === 'widebody' ||
        klass === 'fastjet' ||
        klass === 'uav'
      ) {
        score += 5;
      } else if (
        klass === 'helicopter' ||
        klass === 'bizjet' ||
        klass === 'glider'
      ) {
        score += 3;
      } else if (klass === 'airliner') {
        score += 1;
      }
      if (info.routeOrigin || info.routeDestination) score += 2;
      if (
        Number.isFinite(info.verticalRate) &&
        Math.abs(info.verticalRate) > 4.5
      )
        score += 2;
      if (
        !info.onGround &&
        Number.isFinite(info.altitude) &&
        info.altitude >= 9144
      )
        score += 1;
      if (typeof info.callsign === 'string' && info.callsign.length >= 3)
        score += 2;
      if (info.onGround) score -= 4;
      if (info.stale) score -= 4;
      return score < 0 ? 0 : score > 15 ? 15 : score;
    },

    /**
     * Build or refresh the pooled detection object for one live `icao24`.
     * Shared by full-sweep `getDetectableObjects` and O(1) non-solve lookups
     * (`getDetectableObjectById`).
     */
    _buildDetectableFlight(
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
      // Keep planes rendered as a 3D model (icon hidden) so the detection box
      // doesn't vanish on the 2D→3D handoff.
      const record = flightState._models.get(icao24) ?? null;
      const modelOwnsVisual = parts.rendering._modelOwnsVisual(icao24, record);
      if (!isTracked && !icons.shown(icao24) && !modelOwnsVisual) return null;
      const info = flightState.records.data.get(icao24);
      let object = flightState._detectionObjects.get(icao24);
      if (!object) {
        object = new DetectableFlight(icao24);
        flightState._detectionObjects.set(icao24, object);
      }

      // WELD: anchor to whatever actually owns the visual.
      const spec = modelOwnsVisual ? parts.rendering._modelSpec(info) : null;
      const drawnModel =
        modelOwnsVisual &&
        isTracked &&
        modelIsRendering(flightState._trackedModel)
          ? flightState._trackedModel
          : record;
      const modelScale =
        modelOwnsVisual && drawnModel
          ? parts.rendering._modelDrawnScale(
              drawnModel,
              spec,
              (viewHolder.view ??= parts.rendering._drawnScaleView()),
            )
          : 1;
      const pos = isTracked
        ? parts.motion._trackedVisualCached() ||
          icons.position(icao24, t, object._iconPos)
        : modelOwnsVisual
          ? modelVisualAnchor(
              record.matrix,
              spec.visualCenterNative,
              modelScale,
              object._weldPos || (object._weldPos = new Vec3()),
            )
          : icons.position(icao24, t, object._iconPos);
      // An icon past the horizon is not drawn, so it is not detectable.
      if (
        !pos ||
        (!isTracked &&
          !modelOwnsVisual &&
          !parts.icons._aboveHorizon(pos, occluder))
      )
        return null;
      object.position = pos;
      object.tracked = isTracked;
      object.headingDeg = Number.isFinite(info?.true_track)
        ? info.true_track
        : Number.NaN;
      // Renderer-owned tight pixel footprint matching `aircraftIconLayer` GPU sizing.
      const item = icons.item?.(icao24);
      // Sized through the pass's kept sizer: no number is passed to or
      // returned from a call per aircraft (each would be boxed).
      sizer.posX = pos.x;
      sizer.posY = pos.y;
      sizer.posZ = pos.z;
      sizer.measure(item?.scaleByDistance);
      const mpp = sizer.metersPerPixel;
      if (
        modelOwnsVisual &&
        drawnModel &&
        spec?.length > 0 &&
        spec.beam > 0 &&
        mpp > 0 &&
        camPose.right &&
        camPose.up
      ) {
        // minPixelSize can enlarge a model during handoff. Once it owns the
        // visual, the hidden sprite's symbolic minimum no longer applies.
        const drawnMpp = (mpp * spec.scale) / modelScale;
        const height = spec.verticalHalfExtentM ?? 0;
        sizeOrientedBracket(
          object,
          camPose,
          drawnModel.matrix,
          spec.beam,
          spec.length,
          height,
          drawnMpp,
        );
      } else if (item && camPos) {
        let limbScale = 1;
        if (!isTracked) {
          sizer.measureRecede();
          limbScale = sizer.recedeScale;
        }
        sizer.symPx =
          (item.size?.[0] ?? 20) *
          (item.scale ?? 1) *
          sizer.nearFarScale *
          limbScale;
        sizer.trueSizeM = item.trueSizeM > 0 ? item.trueSizeM : 0;
        sizer.drawn();
        const drawnPx = sizer.drawnPx;
        const half =
          Math.ceil((drawnPx * GLYPH_HALF_EXTENT) / AIRCRAFT_ICON_VIEW) + 2;
        object.bracketHalfWidth = object.bracketHalfHeight = half;
        // A large view-sheet sprite shows the airframe at the eye's angle.
        // Its side view occupies a fraction of the transparent square.
        const view =
          drawnPx >= VIEW_GLYPH_FADE_MAX_PX && aircraftViewFrame(item.image);
        const baked = view && fleetModelSet()?.catalog[view.name];
        if (baked && camPose?.right && camPose.up) {
          const course = isTracked
            ? parts.motion._trackedDisplayCourse()
            : icons.course(icao24, t);
          headingFrame(pos, ((course || 0) * Math.PI) / 180, spriteFrame);
          sizeOrientedBracket(
            object,
            camPose,
            spriteFrame,
            baked.beam,
            baked.length,
            Math.max(-baked.min[2], baked.max[2]),
            view.quadM / drawnPx,
          );
        }
      } else {
        object.bracketHalfWidth = 0;
        object.bracketHalfHeight = 0;
      }
      // Card text only — declutter/cohort identity is `object.sourceId` (icao24).
      const callsign = info?.callsign;
      const registration = info?.registration;
      const typeCode = info?.typeCode;
      const onGround = Boolean(info?.onGround);
      if (
        object.id === undefined ||
        object._labelCallsign !== callsign ||
        object._labelRegistration !== registration ||
        object._labelTypeCode !== typeCode ||
        object._labelOnGround !== onGround
      ) {
        const label = _calloutLabel(icao24, info);
        object.id = label ?? icao24;
        object._labelUnnamed = label === null;
        object._labelCallsign = callsign;
        object._labelRegistration = registration;
        object._labelTypeCode = typeCode;
        object._labelOnGround = onGround;
      }
      // A grounded contact known only by its address keeps its box, no label.
      object.skipLabel = isTracked || object._labelUnnamed;
      const operator = info?.airline || '';
      if (object.operator !== operator) object.operator = operator;
      const klass = info?.klass || '';
      if (object.aircraftClass !== klass) object.aircraftClass = klass;
      object.icao24 = icao24;
      object.callsign = callsign || '';
      object.registration = registration || '';
      object.typeCode = typeCode || '';
      object.category = info?.category;
      object.countryCode = info?.countryCode || '';
      object.originCountry = info?.originCountry || '';
      object.military = Boolean(info?.military || isMilitaryIcao?.(icao24));
      flightLonLat.x = pos.x;
      flightLonLat.y = pos.y;
      flightLonLat.z = pos.z;
      toLonLatInto(flightLonLat, flightLonLat);
      object.lon = flightLonLat.lon;
      object.lat = flightLonLat.lat;
      const altitude = info?.onGround ? 0 : info?.altitude;
      object.altitude = altitude;
      const interestDirty =
        object.interest === undefined ||
        object._altitude !== altitude ||
        object._interestKlass !== klass ||
        object._interestOnGround !== Boolean(info?.onGround) ||
        object._interestStale !== Boolean(info?.stale);
      if (object._altitude !== altitude) {
        object._altitude = altitude;
        object.metric = formatFlightLevel(altitude); // altitude is metres
      }
      if (interestDirty) {
        object._interestKlass = klass;
        object._interestOnGround = Boolean(info?.onGround);
        object._interestStale = Boolean(info?.stale);
        object.interest = this._flightInterestScore(info);
      }
      const squawk = info?.squawk;
      const isEmergency =
        info?.emergency?.severity === 'emergency' ||
        info?.emergency === true ||
        squawk === '7500' ||
        squawk === '7600' ||
        squawk === '7700';
      if (isEmergency) {
        object.tier = 'emergency';
        object.salience = 3;
      } else {
        if (object.tier !== undefined) object.tier = undefined;
        if (object.salience !== 0) object.salience = 0;
      }
      return object;
    },

    /**
     * O(1) lookup of a single live aircraft's detectable object by `icao24`,
     * letting detection's non-solve frames refresh only active/fading handles
     * instead of scanning thousands of rows.
     */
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
        seenSizer(seen.sizer, seen.camPose, seen.camPos, seen.vpHeight);
        seen.pass = Number.isInteger(pass) ? pass : Number.NaN;
      }
      return this._buildDetectableFlight(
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

    /** Return the currently tracked aircraft's detectable object if visible. */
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
      seenSizer(sizer, camPose, camPos, vpHeight);
      let count = 0;
      for (let i = start; i < ids.length; i += stride) {
        const object = this._buildDetectableFlight(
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
     * @param {string} query - ICAO24 hex or full/partial callsign.
     * @param {{includeSimulated?: boolean}} [options] `includeSimulated`:
     *   match simulated contacts too (`isSimulated`), left out by default.
     * @returns {{icao24: string, callsign: string|null, position: {x: number, y: number, z: number}, latitude: number, longitude: number, altitudeM: number|null, velocityMps: number|null, track: number|null}|null}
     *   Best match with a cloned, dead-reckoned position, or null if none.
     */
    findByQuery(query, { includeSimulated = false } = {}) {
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
      // very identity the app had just shown. Ranking is shared with the
      // military layer (contactMatch.js) so the two cannot disagree, and it is
      // strictly tiered so a registration can never out-rank a real callsign on
      // feed order alone.
      let best = null;
      for (const [icao24, info] of flightState.records.data) {
        if (!includeSimulated && isSimulated(info)) continue;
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
     * Find aircraft near a given ECEF position, sorted ascending by distance.
     * Return shape mirrors militaryFlightsLayer.getNearby (id/icao24/position/distance).
     * @param {{x: number, y: number, z: number}} center - Reference position in ECEF coordinates.
     * @param {number} range - Maximum distance in meters (Infinity if not finite).
     * @param {number} [maxCount=50] - Maximum number of results to return; Infinity returns every match.
     * @param {object} [options] Query membership options.
     * @param {boolean} [options.includeHidden=false] Include loaded horizon-hidden aircraft.
     * @param {boolean} [options.passengerOnly=false] Only eligible public passenger-airline flights.
     * @param {boolean} [options.includeSimulated=false] Include simulated
     *   contacts (`isSimulated`).
     * @returns {Array<{id: string, icao24: string, callsign: string|null, position: {x: number, y: number, z: number}, distance: number, aircraftClass: string|null, altitudeM: number|null, velocityMps: number|null, track: number|null}>}
     */
    getNearby(
      center,
      range,
      maxCount = 50,
      {
        includeHidden = false,
        passengerOnly = false,
        includeSimulated = false,
      } = {},
    ) {
      const icons = flightState._icons;
      if (!center || !icons || !icons.show) return [];
      const occluder = parts.icons._occluder();
      const t = parts.icons._displayMs();
      const scratch = flightState._scratchNearbyPos;

      // An explicit Infinity asks for every match.
      const limit =
        maxCount === Infinity
          ? Infinity
          : analystRecordLimit(maxCount, { fallback: 50, min: 1 });
      const maxRange =
        Number.isFinite(range) && range > 0 ? range : Number.POSITIVE_INFINITY;

      const nearby = [];

      for (const icao24 of icons.ids()) {
        const info = flightState.records.data.get(icao24);
        if (!includeSimulated && isSimulated(info)) continue;
        if (
          passengerOnly &&
          (!matchesFlightFilter(info, PASSENGER_AIRLINE_FILTER) ||
            isMilitaryIcao(icao24) ||
            isTr3b(icao24) ||
            flightState.records.missingPolls.get(icao24))
        )
          continue;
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
            // Altitude thinning hides far icons visually but never removes the
            // contact from proximity queries (e.g. voice "frame overhead" or
            // cockpit class targeting), matching live vessel `getNearby`.
            billboardShown:
              icons.item(icao24)?.show !== false &&
              !icons.unseen(icao24) &&
              parts.icons._aboveHorizon(drawn, occluder),
            modelRendering: parts.rendering._modelOwnsVisual(icao24),
            includeHidden,
          })
        )
          continue;

        const distance = distanceBetween(center, drawn);
        if (distance > maxRange) continue;
        const pos = trackedPos || clone(drawn);

        const callsign = info?.callsign?.trim() || null;
        nearby.push({
          // Label. Callers that need identity read `icao24` (Context cohorts do).
          id: _contactLabel(icao24, info),
          icao24,
          callsign,
          position: pos,
          distance,
          // Filter surface: the cockpit next/previous path matches on THIS field
          // (aircraftClassMatches), so a converted contact has to report the
          // class it renders as or a `tr3b` filter skips it.
          aircraftClass: tr3bAircraftClass(
            icao24,
            String(info?.klass || '')
              .trim()
              .toLowerCase() || null,
          ),
          altitudeM: info?.altitude ?? null,
          velocityMps: info?.velocity ?? null,
          track: info?.true_track ?? null,
        });
      }

      nearby.sort((a, b) => a.distance - b.distance);
      return nearby.slice(0, limit);
    },

    /**
     * Return id/label/position for up to maxCount currently rendered aircraft.
     * Cheap snapshot for voice-tool framing — drawn icon positions, no
     * extra dead reckoning.
     * @param {number} [maxCount=500] - Maximum number of entries to return.
     * @param {{includeSimulated?: boolean}} [options] `includeSimulated`:
     *   include simulated contacts (`isSimulated`), left out by default.
     * @returns {Array<{id: string, label: string, position: {x: number, y: number, z: number}, latitude: number, longitude: number, altitudeM: number}>}
     */
    /**
     * Whether this layer still carries a contact, in O(1).
     *
     * Presence consumers must not infer absence from `getAllPositions`: it stops
     * at its cap, and this layer routinely carries ~11k contacts against a
     * 1,000-row cap, so "not in the returned rows" is not "gone". Id matching
     * mirrors trackById: exact key first, then lowercase.
     * A disabled layer keeps its records but hides the collection, so it must
     * decline rather than answer from data the user can no longer see —
     * otherwise a preserved subject reads as fresh off stale hidden state.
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

    getAllPositions(maxCount = 500, { includeSimulated = false } = {}) {
      const icons = flightState._icons;
      if (!icons || icons.count === 0) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 500, min: 1 });
      const t = parts.icons._displayMs();

      const result = [];
      for (const icao24 of icons.ids()) {
        const info = flightState.records.data.get(icao24);
        if (!includeSimulated && isSimulated(info)) continue;
        const pos = icons.position(icao24, t, vec());
        const carto = toLonLatH(pos);
        if (!carto) continue;
        result.push({
          id: icao24, // identity (trackById resolves this)
          label: _contactLabel(icao24, info),
          position: pos,
          latitude: carto.lat,
          longitude: carto.lon,
          altitudeM: carto.height,
          airline: info?.airline ?? null,
          typeName: info?.typeName ?? null,
          typeCode: info?.typeCode ?? null,
          registration: info?.registration ?? null,
          origin:
            info?.route && parts.tracking._routeIsPlausible(icao24, info.route)
              ? info.route.origin.code
              : (info?.ownOrigin ?? null),
          destination:
            info?.route && parts.tracking._routeIsPlausible(icao24, info.route)
              ? info.route.destination.code
              : (info?.ownDestination ?? null),
        });
        if (result.length >= limit) break;
      }
      return result;
    },

    /**
     * Snapshot the layer's in-memory records as plain JSON-safe objects for
     * the analyst query engine. On-demand only (called at most once per
     * spoken query) — zero per-frame cost, no listeners, no caching, no
     * enrichment fetches (cached adsbdb values only). Returns [] while the
     * layer is disabled or empty.
     * @param {number} [maxCount=2000] - Maximum records to return (truncation).
     * @param {{includeSimulated?: boolean}} [options] `includeSimulated`:
     *   include simulated contacts (`isSimulated`), left out by default so
     *   no count or answer includes them; a card looking up its own record
     *   asks with it.
     * @returns {Array<Object>} See mapAnalystRecord for the record shape.
     */
    getAnalystRecords(maxCount = 2000, { includeSimulated = false } = {}) {
      if (!flightState._icons?.show || flightState.records.data.size === 0)
        return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      const result = [];
      for (const [icao24, info] of flightState.records.data) {
        if (!includeSimulated && isSimulated(info)) continue;
        const routeOk =
          !!info?.route && parts.tracking._routeIsPlausible(icao24, info.route);
        result.push(
          mapAnalystRecord(icao24, info, {
            military: isMilitaryIcao(icao24),
            routeOk,
          }),
        );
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
        if (
          isSimulated(info) ||
          !Number.isFinite(info?.rawLat) ||
          !Number.isFinite(info.rawLon)
        )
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
        if (isSimulated(info) || !mayCarryWarning(info)) continue;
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
     * Ask for an aircraft's scheduled route (origin and destination airports),
     * as tracking does; it lands on the record when the lookup answers.
     * @param {string} icao24
     */
    requestRoute(icao24) {
      if (icao24)
        parts.enrichment._requestRouteEnrichment(
          String(icao24).trim().toLowerCase(),
        );
    },

    /**
     * Where the lookup of an aircraft's route stands: 'pending', 'found',
     * 'missing' (answered, with no route) or 'failed'; null when it was never
     * asked for or is never looked up.
     * @param {string} icao24
     * @returns {?string}
     */
    getAircraftRouteStatus(icao24) {
      return parts.enrichment._aircraftRouteStatus(icao24);
    },

    /**
     * Ask for an aircraft's type (its name, code and registration), as
     * tracking does; it lands on the record when the lookup answers.
     * @param {string} icao24
     */
    requestType(icao24) {
      if (icao24)
        parts.enrichment._requestTypeEnrichment(
          String(icao24).trim().toLowerCase(),
          true,
        );
    },

    /**
     * Ask for an aircraft's photo, as tracking does: once per aircraft, the
     * answer kept for its card (`getAircraftPhoto`). A military aircraft or a
     * converted TR-3B is never looked up.
     * @param {string} icao24
     */
    requestPhoto(icao24) {
      if (icao24)
        parts.enrichment._requestPhotoEnrichment(
          String(icao24).trim().toLowerCase(),
        );
    },

    /**
     * An aircraft's photo for its card, once its lookup found one, or null.
     * @param {string} icao24
     * @returns {?{src: string, width: ?number, height: ?number,
     *   photographer: string, link: string}}
     */
    getAircraftPhoto(icao24) {
      return parts.enrichment._aircraftPhoto(icao24);
    },

    /**
     * Where an aircraft's photo lookup stands: 'pending', 'found' or
     * 'missing'; null when it was never asked for or is never looked up.
     * @param {string} icao24
     * @returns {?string}
     */
    getAircraftPhotoStatus(icao24) {
      return parts.enrichment._aircraftPhotoStatus(icao24);
    },

    /**
     * The spec of a model a contact brings of its own, by its key
     * (`contactModelSpecs`), as the globe draws it: its GLB bytes (`gltf`),
     * clip (`animation`) and length; null for a key the layer was not given.
     * @param {string} key
     * @returns {?object}
     */
    getContactModelSpec(key) {
      return parts.rendering._ownModelSpec({ model: key });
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
     * Start camera-tracking an aircraft by ICAO24 address.
     * @param {string} icao24 - ICAO 24-bit transponder address.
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

    /** Hold a share link's target drawable through the refresh that looks for it. */
    prepareTrackingRestoreTarget(icao24) {
      const id = _normalizeTrackedIcao(icao24);
      const previous = flightState._restoreCandidate;
      flightState._restoreCandidate = id;
      // The target it replaces goes now when its category is hidden.
      if (previous && previous !== id) parts.categories.refilter(previous);
    },

    /** Let go of a held share target; it goes when its category is hidden. */
    releaseTrackingRestoreTarget(icao24) {
      const id = _normalizeTrackedIcao(icao24);
      if (!id || flightState._restoreCandidate !== id) return;
      flightState._restoreCandidate = null;
      parts.categories.refilter(id);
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
      const id = _normalizeTrackedIcao(icao24);
      if (!id) return { status: 'missing', reason: 'invalid-target' };
      const outcome = flightState.feed._lastTrackingRefreshOutcome;
      if (outcome.status !== 'accepted') {
        return {
          status: 'source-unavailable',
          reason: 'OpenSky snapshot unavailable',
          refreshEpoch: outcome.epoch,
          source: outcome.source,
          coverage: outcome.coverage,
        };
      }
      if (!outcome.ids.has(id)) {
        return {
          status: 'missing',
          reason: 'target-absent-from-snapshot',
          refreshEpoch: outcome.epoch,
          source: outcome.source,
          coverage: outcome.coverage,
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
            coverage: outcome.coverage,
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
     * @returns {{icao24: string, callsign: string|null, latitude: number, longitude: number, altitudeM: number|null, velocityMps: number|null, track: number|null, verticalRateMps: number|null, photo: {src: string, width: number|null, height: number|null, photographer: string, link: string}|null}|null}
     *   Tracked aircraft info, or null when nothing is tracked. `photo` is the
     *   airframe's credited Planespotters photo, or null.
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
          drawn.ground.altitudeM = Number.isFinite(carto.height)
            ? carto.height
            : Number.isFinite(info?.altitude)
              ? info.altitude
              : null;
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
        layerId: 'flights',
        id: described.icao24,
        // Same label chain as getNearby/getDetectableObjects: a callsign-less
        // contact reads as its registration, never as the raw ICAO hex.
        label:
          described.callsign ||
          _toCleanText(described.registration) ||
          described.icao24,
        position: clone(described.position),
        // The airframe's photo for the Context panel, or null.
        photo: described.photo,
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

    ...(FOCUS_EVIDENCE_DEV
      ? {
          __focusEvidence: Object.freeze({
            setAircraft: parts.evidence._setFocusEvidenceAircraft,
            moveAircraft: parts.evidence._moveFocusEvidenceAircraft,
            snapshot: parts.evidence._focusEvidenceSnapshot,
            setTuning({ focus = {}, horizon = {} } = {}) {
              return {
                focus: setFocusDeemphasisParams(focus),
                horizon: setAircraftRecessionParams(horizon),
              };
            },
            getTuning() {
              return {
                focus: { ...getFocusDeemphasisParams() },
                horizon: { ...getAircraftRecessionParams() },
              };
            },
            takeFrameClock(startMs = 1_000_000_000) {
              if (!flightState._viewer || !Number.isFinite(startMs))
                return { ok: false, nowMs: null };
              // The loop stops ticking; evidence frames are drawn by hand.
              findFrame(flightState._viewer)?.suspend(true);
              setFocusEvidenceNowMs(startMs);
              flightState._lastFleetTickMs = startMs - FLEET_DR_INTERVAL_MS;
              // Cross a browser task boundary, so a loop callback already
              // queued has seen the stopped loop before manual renders begin.
              return new Promise((resolve) =>
                setTimeout(() => resolve({ ok: true, nowMs: startMs }), 0),
              );
            },
            advanceFrameClock(deltaMs = FLEET_DR_INTERVAL_MS) {
              return advanceFocusEvidenceNowMs(deltaMs);
            },
            releaseFrameClock() {
              setFocusEvidenceNowMs(null);
              if (flightState._viewer)
                findFrame(flightState._viewer)?.suspend(false);
            },
          }),
        }
      : {}),

    /**
     * Return layer health/status for the HUD stats chip. The count leaves
     * out simulated contacts (`isSimulated`).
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
        count: Math.max(0, flightState.feed._count - _simulatedDrawn()),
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
        coverage: flightState.feed._lastCoverage,
        loadedCountArea: flightState.feed._loadedCountArea,
        // The world's count when the snapshot covers it, before filters.
        worldwideCount: flightState.feed._worldwideCount ?? null,
        // Following the world clock, the snapshot's age is told from its time.
        ...(followsClock(flightState) && { atMs: flightState.now() }),
        // The time the source has data for, so an answer at a time outside
        // it says where the data is instead of waiting for it.
        ...(timeCoverage && { timeCoverage }),
      };
    },
  };

  return {
    _likelyLanded,
    _toCleanText,
    _contactLabel,
    _calloutLabel,
    _describeFlight,
    _normalizeTrackedIcao,
    mapAnalystRecord,
    methods,
  };
}
