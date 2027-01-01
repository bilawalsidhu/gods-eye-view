import { stickyNumber, stickyText } from '../../data/aircraftMeta.js';
import { courseFromFixes } from '../../data/courseFromFixes.js';
import {
  geoidSurfaceLastResortM,
  pickRenderAltitudeM,
} from '../../data/renderAltitude.js';
import {
  classifyAircraft,
  isGroundTransmitter,
  isJetCategory,
  wrongAircraftType,
} from '../../data/aircraftClass.js';
import { aircraftEmergency } from '../../data/aircraftEmergency.js';
import {
  aircraftCallsignRule,
  aircraftModelSpec,
  fleetModelSet,
} from '../../data/fleetModels.js';
import {
  feedJudgement,
  judgeFix,
  quadrantSuspects,
} from '../../data/positionPlausibility.js';
import {
  GROUND_FLOOR_WARM_MAX_ALT_M,
  LANDED_MISSING_POLL_LIMIT,
  MISSING_POLL_LIMIT,
  TRACKED_RETENTION_MS,
  floorNearEye,
  isSimulated,
} from './recordPolicy.js';

/** Source-independent aircraft metadata and bounded missing-poll retention. */
export class FlightRecords {
  constructor({
    geoidHeight,
    cachedGroundFloor,
    floorAltitudeM,
    now = () => Date.now(),
    fleetModels = fleetModelSet,
  }) {
    this.services = {
      geoidHeight,
      cachedGroundFloor,
      floorAltitudeM,
    };
    /** The time records are judged at: the layer's clock. */
    this.now = now;
    /** The loaded fleet model set, or null before it loads. */
    this.fleetModels = fleetModels;
    this.data = new Map();
    // Facts about an airframe, not a moment, kept across a reset.
    this.airframes = new Map();
    this.missingPolls = new Map();
    // Contacts whose last poll re-sent a fix no newer than the one before.
    this.fixRepeated = new Set();
    this.lastSnapshotMs = null;
    this.snapshotAdvanced = true;
    // This snapshot's contacts whose position is in doubt (quadrantSuspects).
    this.quadrantSuspects = new Set();
    this.geoidNCache = new Map();
    this.geoidReady = false;
  }

  /**
   * Start reading a snapshot taken at `observedAtMs`. A fix re-sent in a
   * newer snapshot marks its contact as not updated; the same snapshot read
   * again does not. Its observations, when given, are checked once for
   * positions a wrongly resolved surface window put a quadrant away.
   * @param {number} observedAtMs
   * @param {Iterable<object>} [observations]
   */
  beginSnapshot(observedAtMs, observations = null) {
    this.quadrantSuspects = quadrantSuspects(observations);
    this.snapshotAdvanced =
      !Number.isFinite(observedAtMs) ||
      !Number.isFinite(this.lastSnapshotMs) ||
      observedAtMs > this.lastSnapshotMs;
    if (Number.isFinite(observedAtMs))
      this.lastSnapshotMs = Math.max(
        this.lastSnapshotMs ?? -Infinity,
        observedAtMs,
      );
  }

  /** Note a received fix: the newest fix time, and whether it advanced. */
  _noteFix(id, prevMeta, fixEpochMs) {
    const prevFixMs = prevMeta?.newestFixMs;
    // A fix counts as new only when it moves on by a second: feeds that
    // derive fix time from receipt (readsb `now − seen_pos`, 0.1 s) jitter.
    if (!Number.isFinite(prevFixMs) || fixEpochMs >= prevFixMs + 1000) {
      this.fixRepeated.delete(id);
      return fixEpochMs;
    }
    if (this.snapshotAdvanced) this.fixRepeated.add(id);
    return prevFixMs;
  }

  /**
   * Take one observation into its record. Its fix is judged for a position
   * jump (`judgeFix`, or the feed's own word, `feedJudgement`) unless the
   * layer follows the world clock or the contact is simulated
   * (`isSimulated`): then it is taken as reported, with no quadrant doubt.
   * @param {object} observation - The contact's normalized observation.
   * @param {object} view - The viewer's subpoint, the tracked id, the floor
   *   cells kept warm, `followsClock` and `ownFloor`.
   * @returns {{icao24: string, prevMeta: object|undefined, meta: object, groundFlipped: boolean, fixEpochMs: number}}
   */
  receive(
    observation,
    {
      viewerLatDeg,
      viewerLonDeg,
      viewerHeightKm = 0,
      trackedId,
      floorWarmPoints,
      followsClock = false,
      ownFloor = false,
    },
  ) {
    const { geoidHeight, cachedGroundFloor, floorAltitudeM } = this.services;
    const {
      id: icao24,
      callsign,
      originCountry: origin_country,
      longitude: reportedLon,
      latitude: reportedLat,
      baroAltitudeM: reportedBaroAlt,
      onGround: on_ground,
      speedMps: velocity,
      courseDeg: true_track,
      ellipsoidAltitudeM: reportedGeoAlt,
      category,
      verticalRateMps: vertical_rate,
    } = observation;

    this.missingPolls.delete(icao24);
    // Sticky merge: OpenSky intermittently drops callsign/velocity/track for
    // aircraft it still positions — hold last-known-good instead of
    // regressing to the ICAO hex / a 0° (north) heading. Bounded by the
    // MISSING_POLL_LIMIT eviction below, which deletes the whole entry.
    const prevMeta = this.data.get(icao24);
    // The airframe's facts: this record's, or those kept across a reset.
    const airframe = prevMeta ?? this.airframes.get(icao24);
    this.airframes.delete(icao24);
    const nextCallsign = stickyText(callsign, airframe?.callsign);
    const reportedFixMs =
      Number.isFinite(observation.positionTimeMs) &&
      observation.positionTimeMs > 0
        ? observation.positionTimeMs
        : this.now();
    // A fix farther and faster than an aircraft flies from the last accepted
    // one is held back until the next fix decides (data/positionPlausibility):
    // meanwhile the contact keeps its accepted position, fix time, speed and
    // track, so its history and trail gain nothing and it coasts on as after
    // a missed poll, never toward the held fix. A contact whose accepted position was
    // itself in doubt (a quadrant flag, or a feed's estimate) takes it.
    // Following the clock, the fix is taken as reported and no quadrant flag
    // applies: the record's own track places the contact, and the clock moves
    // both ways. So is a simulated contact's fix (`isSimulated`): its fixes
    // are generated, not received, and it may fly faster than any aircraft.
    // A feed that judges positions itself by the same rule is taken
    // at its word (`feedHeld`, `feedJumped`; feedJudgement): its held fix is
    // this hold's candidate, and a jump it confirmed is accepted at once.
    const fix = { lat: reportedLat, lon: reportedLon, ms: reportedFixMs };
    const asReported = followsClock || isSimulated(observation);
    const judged = asReported
      ? { accepted: fix, candidate: null, jumped: false }
      : (feedJudgement(fix, {
          held: observation.feedHeld,
          jumped: observation.feedJumped,
          previous:
            Number.isFinite(prevMeta?.rawLat) &&
            Number.isFinite(prevMeta?.rawLon)
              ? {
                  lat: prevMeta.rawLat,
                  lon: prevMeta.rawLon,
                  ms: prevMeta.newestFixMs,
                }
              : null,
          nowMs: this.lastSnapshotMs ?? this.now(),
        }) ??
        judgeFix(
          Number.isFinite(prevMeta?.rawLat) && Number.isFinite(prevMeta?.rawLon)
            ? {
                lat: prevMeta.rawLat,
                lon: prevMeta.rawLon,
                ms: prevMeta.newestFixMs ?? reportedFixMs,
              }
            : null,
          prevMeta?.positionCandidate ?? null,
          fix,
          {
            acceptedInDoubt:
              !prevMeta?.positionCandidate &&
              (prevMeta?.positionUnconfirmed === true ||
                prevMeta?.estimated === true),
            sameSnapshot: !this.snapshotAdvanced,
            nowMs: this.lastSnapshotMs ?? this.now(),
          },
        ));
    const positionHeld = judged.candidate !== null;
    // A fix this layer holds keeps the last record's speed, track and climb; a
    // fix the feed holds takes the record's own, the feed's accepted report
    // (which may be newer than this layer's last record).
    const keepsPrev = positionHeld && !judged.feed && prevMeta != null;
    const { lat, lon } = judged.accepted;
    // The feed's own ICAO type classes the contact and picks its model from
    // the first fix; a looked-up type outranks it once one has answered.
    // A ground vehicle or ground station (a feed's ZVEH or GRND) is known
    // from its feed type alone, which no airframe lookup knows. With no
    // altitude at all, a contact drawn with a model built standing is on the
    // ground, where it is, instead of at the airborne default.
    const groundModel = (typeCode) =>
      drawnAsGroundModel(this.fleetModels(), typeCode, category, nextCallsign);
    const feedType = cleanType(observation.typeCode);
    // A surface category keeps only a feed's ground type: a C1 contact whose
    // feed names an airliner type stays a vehicle.
    // A feed's ground type holds only for a contact that behaves as one: an
    // airport vehicle reported airborne, or faster than a vehicle drives (a
    // test transponder, a drone), is classed as any other aircraft.
    const driving =
      !(Number.isFinite(velocity) && velocity > VEHICLE_MAX_SPEED_MPS) &&
      (on_ground === true ||
        (!Number.isFinite(reportedBaroAlt) &&
          !Number.isFinite(reportedGeoAlt)));
    const keepFeedType =
      Boolean(feedType) &&
      (feedType !== 'ZVEH' || driving) &&
      (!groundCategory(category) || GROUND_FEED_TYPES.has(feedType));
    const typeLookedUp =
      airframe?.typeLookedUp === true && Boolean(airframe.typeCode);
    const givenType = typeLookedUp
      ? airframe.typeCode
      : ((keepFeedType ? feedType : null) ?? airframe?.typeCode ?? null);
    // A small aircraft's type (a glider's) that this one's speed and height
    // prove wrong is dropped for good, so it stays dropped on the approach.
    const wrongType = wrongAircraftType(
      givenType,
      velocity,
      Number.isFinite(reportedBaroAlt) ? reportedBaroAlt : reportedGeoAlt,
      airframe?.wrongType,
    );
    const typeCode = givenType === wrongType ? null : givenType;
    const typeWrong = typeCode === null && wrongType !== null;
    // The feed's own station type (GRND, TWR, GND): what the contact is,
    // whatever a lookup answers; held while the feed sends no type.
    const stationType = feedType
      ? keepFeedType && STATION_FEED_TYPES.has(feedType)
        ? feedType
        : null
      : (airframe?.stationType ?? null);
    // A feed's transmitter flag holds while the contact stays on the ground
    // and still; an airborne or moving report clears it.
    const heldTransmitter =
      airframe?.feedTransmitter === true &&
      on_ground === true &&
      !(Number.isFinite(velocity) && velocity > TRANSMITTER_MAX_SPEED_MPS);
    const feedTransmitter = observation.transmitter === true || heldTransmitter;
    // A ground transmitter (a TXLU callsign, a test transmitter on the
    // ground, a feed's ground transmitter) is one whatever type a feed or a
    // lookup gives it.
    const transmitter = isGroundTransmitter({
      callsign: nextCallsign,
      onGround: on_ground === true,
      transmitter: feedTransmitter,
    });
    // A ground station is fixed: it stands on the ground whatever height its
    // reports carry, as if they carried none; a type a lookup gave too.
    const station =
      transmitter ||
      stationType !== null ||
      STATION_FEED_TYPES.has(typeCode ?? '');
    const baro_alt = station ? null : reportedBaroAlt;
    const geo_alt = station ? null : reportedGeoAlt;
    const onGround =
      on_ground === true ||
      station ||
      (!Number.isFinite(baro_alt) &&
        !Number.isFinite(geo_alt) &&
        groundModel(typeCode));
    // `alt` keeps the last baro reading, also after a landing. With none
    // yet, it is 0 while the contact is seen on the ground and null (unknown)
    // in the air.
    // NOTE (height-datum fix): `alt` stays the AVIATION field — the sticky
    // barometric/MSL altitude used for labels and route plausibility. It is
    // NEVER overwritten or renamed. Where the aircraft actually RENDERS
    // on the ellipsoidal globe is a SEPARATE value (renderAltitudeM,
    // below) — geo_altitude when OpenSky reports it (already WGS84
    // ellipsoidal), else baro+geoid as a visual fallback, else ground
    // surface when parked. `Cartesian3.fromDegrees` gets renderAltitudeM,
    // never `alt` directly.
    // Drop the ground fallback on takeoff, even if no new baro reading arrives.
    const heldAltitude =
      !onGround && prevMeta?.altitudeInvented === true
        ? null
        : prevMeta?.altitude;
    const alt = stickyNumber(baro_alt, heldAltitude, onGround ? 0 : null);
    const altitudeInvented =
      !Number.isFinite(baro_alt) &&
      (Number.isFinite(heldAltitude)
        ? prevMeta?.altitudeInvented === true
        : onGround);

    // geoid undulation N: cached per-aircraft (negligible drift — see
    // task brief) once the geoid grid has loaded; unavailable pre-load
    // just means the baro fallback branch below adds N=0 for a beat.
    let geoidN = this.geoidNCache.get(icao24);
    if (geoidN === undefined && this.geoidReady) {
      geoidN = geoidHeight(lat, lon);
      this.geoidNCache.set(icao24, geoidN);
    }

    // on_ground surface prior: ONLY synchronous warm-cache reads here — never a
    // per-aircraft network fetch inside the poll loop (see the batch resolve
    // call below, which fills this cache for the next poll). The shared floor
    // uses the rendered-mesh cell first, then a real DEM cell. Per-position
    // keys would mint a key on each parked-jitter poll.
    let surfaceM = null;
    if (onGround) {
      surfaceM = cachedGroundFloor(lat, lon); // mesh ?? real DEM (coarse cell)
      // Taxiing crosses into a fresh cold cell every poll — always one
      // step ahead of the warm batch — so fall back to LAST poll's cell
      // (warmed by last poll's batch; aprons are flat across adjacent
      // 111 m cells).
      if (
        surfaceM == null &&
        Number.isFinite(prevMeta?.rawLat) &&
        Number.isFinite(prevMeta?.rawLon)
      ) {
        surfaceM = cachedGroundFloor(prevMeta.rawLat, prevMeta.rawLon);
      }
      // Grounded contacts near the viewer feed the floor warm/sampler
      // (the only ones whose exact height is visible; far contacts are
      // subpixel and always-on-top anyway).
      // A parked contact's cell is read once and stays warm, so it is warmed
      // from any height, ready when the camera comes down to it; the
      // selected one too, only within the radius like the rest.
      if (floorNearEye(viewerLatDeg, viewerLonDeg, 0, lat, lon)) {
        floorWarmPoints.push({ lat, lon });
      }
      // Last synchronous resort for a BRAND-NEW grounded contact with NO
      // altitude data at all (nothing warm yet, not even the coarse
      // cell): the geoid surface. At the sea-level airports where most
      // grounded traffic sits, geoidN IS the local ellipsoidal ground to
      // within metres — instantly right — and at elevated fields it is
      // far less wrong than the raw 0 m ellipsoid default for the one
      // poll until the coarse cell warms. STRICTLY gated on "no geo, no
      // baro": a reported baro already reflects the field elevation, and
      // pickRenderAltitudeM's surfaceM branch would let this crude guess
      // outrank it (caught by the ground-3d track regression).
      //
      // 2026-08-21: the rule moved to geoidSurfaceLastResortM, which adds
      // one more gate — a contact that already HAS a render height keeps
      // it. Leaving surfaceM null routes it through the sentinel path
      // below, which holds that height.
      if (surfaceM == null) {
        surfaceM = geoidSurfaceLastResortM({
          geoAltM: geo_alt,
          baroAltM: baro_alt,
          // Only a height held ON THE GROUND counts as prior: straight after a
          // landing the previous render height is the approach height, and
          // holding it left the plane hanging there until a cell warmed —
          // forever for a contact far from the viewer, whose cell is never
          // queued.
          priorRenderM:
            prevMeta?.onGround === true ? prevMeta.renderAltitudeM : null,
          geoidN,
        });
      }
    }

    const geoAltitudeM = Number.isFinite(geo_alt) ? geo_alt : null;
    const pickedAltM = pickRenderAltitudeM({
      geoAltM: geoAltitudeM,
      baroAltM: Number.isFinite(baro_alt) ? baro_alt : null,
      onGround,
      surfaceM,
      geoidN,
    });
    // pickRenderAltitudeM returns the sentinel `null` only when NEITHER
    // geo_altitude nor baro_altitude was reported THIS poll. Two fallbacks,
    // in priority order:
    //   (1) hold the previous geoid-corrected render height if we have one —
    //       a one-poll baro dropout must NOT snap the plane down by the geoid
    //       undulation N (~46 m in London) and back up next poll. `alt` stays
    //       sticky for labels, so holding the last render height keeps the two
    //       layers consistent through the gap.
    //   (2) otherwise 0 m on the ground, or the 10 km airborne default.
    // Neither altitude this poll nor a held reported height: the height below
    // is the airborne default, invented. The tracked trail keeps no point there.
    const renderAltitudeInvented =
      pickedAltM == null &&
      !onGround &&
      (!Number.isFinite(prevMeta?.renderAltitudeM) ||
        prevMeta.renderAltitudeInvented === true);
    let renderAltitudeM;
    if (pickedAltM != null) {
      renderAltitudeM = pickedAltM;
    } else if (
      Number.isFinite(prevMeta?.renderAltitudeM) &&
      (!onGround || prevMeta.onGround === true)
    ) {
      renderAltitudeM = prevMeta.renderAltitudeM;
    } else {
      renderAltitudeM = onGround ? 0 : 10000;
    }
    // Floor low airborne contacts at the local coarse ground. Baro can read below an
    // elevated field, and rollout traffic still reported airborne renders from it.
    // Clamping every global contact would need unbounded terrain resolution; instead the
    // clamp covers the TRACKED contact (always) plus every low contact
    // within GROUND_FLOOR_CLAMP_RADIUS_KM of the camera, its height counted
    // (floorNearEye) — the only ones whose burial is visible. Cells warm in one batch after the loop.
    // Airborne only (grounded planes keep the surface-cache path above).
    // The ground under the contact in its render height's reference, where
    // the warm cache knows it: the surface it stands on, or the floor under a
    // low contact near the view. A landing is judged above it.
    let groundM = onGround ? surfaceM : null;
    // The selected one reads the floor already known under it wherever it
    // is; only one near the camera, its height counted, asks for a new one:
    // from a whole-globe view none does.
    const nearEye =
      !onGround &&
      renderAltitudeM < GROUND_FLOOR_WARM_MAX_ALT_M &&
      floorNearEye(viewerLatDeg, viewerLonDeg, viewerHeightKm, lat, lon);
    if (
      !onGround &&
      renderAltitudeM < GROUND_FLOOR_WARM_MAX_ALT_M &&
      (nearEye || icao24 === trackedId)
    ) {
      groundM = cachedGroundFloor(lat, lon);
      // A record with its own fixes around the time is placed on them, and
      // they are raised one by one (timelineRecord.js): lifted here, it would
      // lift them all.
      if (!ownFloor) renderAltitudeM = floorAltitudeM(renderAltitudeM, groundM);
      if (nearEye) floorWarmPoints.push({ lat, lon });
    }

    // Landing/takeoff transition: the on_ground flip restyles IN PLACE.
    const groundFlipped =
      !!prevMeta && (prevMeta.onGround === true) !== onGround;
    // Store flight metadata for click-to-track labels
    // OpenSky's integer category, or a feed's ADS-B emitter category ("C1").
    const givenCategory = stickyCategory(category, airframe?.category);
    // Beside a wrong type, a small aircraft's category is no better: without
    // it the model agrees with the class.
    const cat =
      typeWrong && !isJetCategory(givenCategory) ? null : givenCategory;
    // A route (and its airline) belongs to the callsign it was looked up for;
    // a new callsign drops it, so an old flight's route never shows under it.
    const routeHeld =
      Boolean(airframe?.routeCallsign) &&
      airframe.routeCallsign === nextCallsign.toUpperCase();
    const fixEpochMs = positionHeld ? judged.accepted.ms : reportedFixMs;
    // The record's own identity and route ends, held like its callsign: they
    // show until a lookup answers with its own, which then stays (a
    // looked-up route wins in queries.js).
    const ownRegistration =
      stickyText(observation.registration, airframe?.ownRegistration) || null;
    const ownOperator =
      stickyText(observation.operator, airframe?.ownOperator) || null;
    const ownOrigin =
      stickyText(airportCode(observation.origin), airframe?.ownOrigin) || null;
    const ownDestination =
      stickyText(
        airportCode(observation.destination),
        airframe?.ownDestination,
      ) || null;
    // What a lookup wrote: the value carried, unless it is the own one.
    const lookedUpRegistration =
      airframe?.registration &&
      airframe.registration !== airframe.ownRegistration
        ? airframe.registration
        : null;
    const lookedUpAirline =
      routeHeld && airframe.airline && airframe.airline !== airframe.ownOperator
        ? airframe.airline
        : null;
    const course = positionHeld
      ? { courseDeg: null, anchor: prevMeta?.courseAnchor ?? null }
      : courseFromFixes(prevMeta?.courseAnchor, {
          lat,
          lon,
          ms: fixEpochMs,
          speedMps: velocity,
        });
    const meta = {
      sourceReference: observation.reference,
      observedReceiptMs: this.now(),
      newestFixMs: this._noteFix(icao24, prevMeta, fixEpochMs),
      callsign: nextCallsign,
      altitude: alt,
      altitudeInvented,
      // geoAltitudeM/renderAltitudeM are ADDITIVE fields alongside the
      // untouched aviation `altitude` — never rename/replace it (labels,
      // FL readout and route plausibility still read `altitude`/baro).
      geoAltitudeM,
      renderAltitudeM,
      renderAltitudeInvented,
      // The feed estimated this position: it places the aircraft, and stands
      // in on the tracked trail only until the next received report.
      estimated: observation.estimated === true,
      // Not a real aircraft: drawn, but left out of counts and answers
      // (`isSimulated`).
      simulated: observation.simulated === true,
      // A model of its own, by the layer's `contactModels` key: drawn with
      // it instead of its type's (an unknown key draws by its type).
      model:
        typeof observation.model === 'string' && observation.model
          ? observation.model
          : null,
      groundM: Number.isFinite(groundM) ? groundM : null,
      onGround,
      // Sticky airborne history: the landed fast-cull only applies to contacts that flew
      // this session.
      wasAirborne: prevMeta?.wasAirborne === true || !onGround,
      // A held fix's speed, track and climb are not the accepted fix's: kept.
      velocity: keepsPrev
        ? prevMeta.velocity
        : stickyNumber(velocity, prevMeta?.velocity, 0),
      // With no reported track or true heading, a moving contact faces the
      // way its fixes went (src/data/courseFromFixes.js); else the last one.
      true_track: keepsPrev
        ? prevMeta.true_track
        : stickyNumber(true_track, course.courseDeg ?? prevMeta?.true_track, 0),
      courseAnchor: course.anchor,
      category: cat,
      // A type code (the feed's, or a looked-up one) outranks the coarse
      // emitter category, from the first fix; a ground transmitter outranks
      // both.
      klass: classifyAircraft({
        typeCode: stationType ?? typeCode,
        category: cat,
        callsign: nextCallsign,
        onGround: on_ground === true,
        transmitter,
        wrongType,
      }),
      transmitter,
      // The feed's own flag, held while on the ground and still. Without a
      // callsign rule it is what the next report holds.
      feedTransmitter,
      stationType,
      turnRateDps: prevMeta?.turnRateDps || 0,
      verticalRate: keepsPrev
        ? prevMeta.verticalRate
        : stickyNumber(vertical_rate, prevMeta?.verticalRate, null),
      // Analyst seam: OpenSky origin_country (state[2]) — additive, sticky
      // like callsign so a transient blank row doesn't blank the field.
      originCountry:
        stickyText(origin_country, prevMeta?.originCountry) || null,
      // Per poll, NOT sticky: an emergency code clears when the crew resets
      // it, so a blank squawk must not hold a stale 7700 on screen.
      squawk: observation.squawk ?? null,
      // One source-switch omission may retain an ADS-B status, while an
      // explicit clear or changed squawk always takes effect immediately.
      emergency:
        observation.emergency === undefined &&
        observation.squawk === prevMeta?.squawk &&
        prevMeta?.emergency?.source === 'ads-b' &&
        (prevMeta?.missingEmergencyPolls ?? 0) < 1
          ? prevMeta.emergency
          : aircraftEmergency(observation),
      missingEmergencyPolls:
        observation.emergency === undefined
          ? (prevMeta?.missingEmergencyPolls ?? 0) + 1
          : 0,
      // OpenSky distinguishes the last position epoch from the last
      // transponder message. The fleet coast horizon uses this actual
      // contact time so a temporarily old position does not hard-freeze
      // while fresh velocity/track messages are still arriving.
      lastContactEpochMs: stickyNumber(
        observation.contactTimeMs,
        prevMeta?.lastContactEpochMs,
        null,
      ),
      // adsbdb enrichment — written by the enrichment callbacks, carried
      // across polls; the type is the feed's own until a lookup answers:
      typeCode,
      typeLookedUp,
      wrongType,
      typeName: typeWrong
        ? null
        : (airframe?.typeName ?? observation.typeName ?? null),
      typeFromDatabase: feedType
        ? observation.typeFromDatabase === true
        : airframe?.typeFromDatabase === true,
      registration: lookedUpRegistration ?? ownRegistration,
      airline: lookedUpAirline ?? ownOperator,
      ownRegistration,
      ownOperator,
      ownOrigin,
      ownDestination,
      route: routeHeld ? (airframe.route ?? null) : null,
      routeCallsign: routeHeld ? airframe.routeCallsign : null,
      // Planespotters photo of the tracked airframe (Core asks it directly).
      photo: airframe?.photo ?? null,
      // The RAW poll fix lat/lon (this tick's OpenSky state-vector
      // coords, pre-dead-reckon) — kept distinct from the continuously
      // dead-reckoned billboard position for any consumer that needs the
      // actual reported fix.
      rawLat: lat,
      rawLon: lon,
      // The position is in doubt: a jump held back, or fewer low neighbours
      // than busy traffic a quadrant away. Drawn faded; its card says so.
      positionUnconfirmed:
        positionHeld || (!asReported && this.quadrantSuspects.has(icao24)),
      // The fix held back, {lat, lon, ms, heldSinceMs}, until one decides.
      positionCandidate: judged.candidate,
      // This fix confirmed a held jump: the tracked trail lifts the pen here.
      positionJumped: judged.jumped,
    };
    this.data.set(icao24, meta);

    return { icao24, prevMeta, meta, groundFlipped, fixEpochMs };
  }

  /**
   * Stand a contact a lookup has just found to be a ground station (a looked-up
   * TWR, GND or GRND) on the drawn ground under its fix: on the ground, with no
   * reported height, at its cell's ground floor. Only a known floor places it:
   * with none cached it is left where it is drawn, never put at the geoid or
   * 0 m. One already marked on the ground is moved too when its height is not
   * the floor's. Returns the height it was drawn at and the one it stands at,
   * or null when nothing moved (no record, no fix, no floor yet, or already on
   * it).
   * @param {string} icao24
   * @returns {{fromM: number|null, toM: number}|null}
   */
  groundStation(icao24) {
    const meta = this.data.get(icao24);
    if (!meta) return null;
    const { rawLat: lat, rawLon: lon } = meta;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const floorM = this.services.cachedGroundFloor(lat, lon);
    if (!Number.isFinite(floorM)) return null;
    if (meta.onGround === true && meta.renderAltitudeM === floorM) return null;
    const fromM = Number.isFinite(meta.renderAltitudeM)
      ? meta.renderAltitudeM
      : null;
    meta.onGround = true;
    meta.geoAltitudeM = null;
    meta.renderAltitudeM = floorM;
    meta.renderAltitudeInvented = false;
    meta.groundM = floorM;
    return { fromM, toM: floorM };
  }

  absence(
    id,
    {
      complete,
      retainIds,
      likelyLanded,
      tracked = false,
      nowMs = this.now(),
      polls = 1,
      keepMissingMs = 300000,
    },
  ) {
    // A snapshot that stands for several polls (`polls`: a fast play passes
    // over the steps between) counts for them all, but never alone takes one
    // in flight away.
    const misses =
      (this.missingPolls.get(id) || 0) +
      Math.min(polls, MISSING_POLL_LIMIT - 1);
    // The tracked contact has missed an update: it is stale from the first
    // one, and kept (so the camera keeps its target) until ten minutes after
    // its newest fix, whatever the snapshot says. With no fix time known it
    // takes the ordinary limits below.
    const meta = this.data.get(id);
    const fixMs = meta?.newestFixMs ?? meta?.observedReceiptMs;
    if (tracked && Number.isFinite(fixMs)) {
      if (nowMs - fixMs < TRACKED_RETENTION_MS) {
        this.missingPolls.set(id, misses);
        return 'stale';
      }
      this.missingPolls.delete(id);
      return 'remove';
    }
    // Partial admissions and position-less rows do not prove absence, but
    // retention remains bounded; a likely-landed position-less contact
    // still takes the landed limit.
    if (
      (!complete || (retainIds?.has(id) && !likelyLanded)) &&
      nowMs - (this.data.get(id)?.observedReceiptMs ?? 0) < keepMissingMs
    )
      return 'retain';
    const limit = likelyLanded ? LANDED_MISSING_POLL_LIMIT : MISSING_POLL_LIMIT;
    if (misses < limit) {
      this.missingPolls.set(id, misses);
      return 'stale';
    }
    this.missingPolls.delete(id);
    return 'remove';
  }

  /**
   * Forget every observation, as when the world clock jumps to another time:
   * what an airframe is (its type, registration, route and photo) is kept for
   * when it is seen again; where it was and when is not. An airframe kept for
   * a hidden contact loses its callsign, category and transmitter flag too.
   */
  reset() {
    for (const [id, facts] of this.airframes)
      this.airframes.set(id, airframeFacts(facts));
    for (const [id, meta] of this.data)
      this.airframes.set(id, airframeFacts(meta));
    this.data.clear();
    this.missingPolls.clear();
    this.fixRepeated.clear();
    this.lastSnapshotMs = null;
    this.snapshotAdvanced = true;
  }

  /**
   * What the airframe of a held contact is, for {@link FlightRecords#keepAirframe},
   * with the callsign, category and feed's transmitter flag it last had, so a
   * hidden contact keeps them through a report that omits them. A reset keeps
   * only the airframe's facts, so a time jump carries no callsign over.
   * Without a reset they stay with the kept airframe, which has no missed-poll
   * limit, until the contact is seen again or the oldest airframes are
   * dropped.
   * @param {string} id
   * @returns {object|null}
   */
  airframeOf(id) {
    const meta = this.data.get(id);
    return meta
      ? {
          ...airframeFacts(meta),
          callsign: meta.callsign,
          category: meta.category,
          feedTransmitter: meta.feedTransmitter,
        }
      : null;
  }

  /**
   * Keep what an airframe is after its contact is forgotten (its category is
   * hidden), so it classes the same when it is drawn again. At most
   * MAX_KEPT_AIRFRAMES are kept, the oldest dropped first.
   * @param {string} id
   * @param {object|null} facts From {@link FlightRecords#airframeOf}.
   */
  keepAirframe(id, facts) {
    if (!facts) return;
    this.airframes.delete(id);
    this.airframes.set(id, facts);
    if (this.airframes.size > MAX_KEPT_AIRFRAMES)
      this.airframes.delete(this.airframes.keys().next().value);
  }

  /**
   * Note a looked-up type for a contact whose category is hidden, on the
   * airframe kept for it, so it classes by it when it is drawn again.
   * @param {string} id
   * @param {{typeCode?: string, typeName?: string, registration?: string}} [data]
   * @returns {boolean} Whether an airframe was kept for it.
   */
  keepLookedUpType(id, { typeCode, typeName, registration } = {}) {
    const facts = this.airframes.get(id);
    if (!facts) return false;
    // Beside a type found wrong, no small aircraft's is taken.
    const wrongType = wrongAircraftType(typeCode, null, null, facts.wrongType);
    const believed = !typeCode || typeCode !== wrongType;
    if (typeCode && believed) {
      facts.typeCode = typeCode;
      facts.typeLookedUp = true;
    }
    if (believed) facts.typeName = typeName || facts.typeName;
    facts.registration = registration || facts.registration;
    return true;
  }

  forget(id) {
    this.data.delete(id);
    this.airframes.delete(id);
    this.missingPolls.delete(id);
    this.fixRepeated.delete(id);
    this.geoidNCache.delete(id);
  }
}

/** The most airframes {@link FlightRecords#keepAirframe} keeps. */
const MAX_KEPT_AIRFRAMES = 20000;

/** What an airframe is, kept across a reset or a hidden category. */
function airframeFacts(meta) {
  return {
    typeCode: meta.typeCode,
    typeLookedUp: meta.typeLookedUp,
    wrongType: meta.wrongType,
    typeFromDatabase: meta.typeFromDatabase,
    typeName: meta.typeName,
    registration: meta.registration,
    airline: meta.airline,
    ownRegistration: meta.ownRegistration,
    ownOperator: meta.ownOperator,
    ownOrigin: meta.ownOrigin,
    ownDestination: meta.ownDestination,
    route: meta.route,
    routeCallsign: meta.routeCallsign,
    photo: meta.photo,
    // A station is fixed: its feed's station type is kept across a reset too.
    stationType: meta.stationType ?? null,
  };
}

/** An airport as a record gives it, a code or `{code}`, by its code. */
function airportCode(airport) {
  return typeof airport === 'string' ? airport : airport?.code;
}

/** An ADS-B emitter category as a feed gives it ("A3", "C1"). */
const EMITTER_CATEGORY = /^[A-D][0-7]$/;

/**
 * A contact's category, kept across polls that omit it: OpenSky's integer
 * category or an ADS-B emitter category string, else the last one, else null.
 * @param {*} next
 * @param {*} prev
 * @returns {number|string|null}
 */
function stickyCategory(next, prev) {
  if (Number.isFinite(next)) return next;
  const text = typeof next === 'string' ? next.trim().toUpperCase() : '';
  if (EMITTER_CATEGORY.test(text)) return text;
  return prev ?? null;
}

/** A feed's ICAO type designator, upper case, or null. */
function cleanType(value) {
  const text = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return text || null;
}

/** The types a feed gives ground stations: GRND, and TWR or GND for a fixed transmitter. */
const STATION_FEED_TYPES = new Set(['GRND', 'TWR', 'GND']);
/** The types a feed gives airport vehicles (ZVEH) and ground stations. */
const GROUND_FEED_TYPES = new Set(['ZVEH', ...STATION_FEED_TYPES]);
/** The fastest an airport vehicle drives, m/s (144 km/h); faster, it is no vehicle. */
const VEHICLE_MAX_SPEED_MPS = 40;
/** The fastest a fixed transmitter's reports may say it moves, m/s (about 2 kt). */
const TRANSMITTER_MAX_SPEED_MPS = 1;

/** Per loaded fleet model set: whether a type, category and callsign rule draw a ground model. */
const groundModelCaches = new WeakMap();

/**
 * Whether an emitter category is a surface one: a vehicle or an obstacle
 * (ADS-B C1 to C5, OpenSky 16 to 20).
 * @param {string|number|null} category
 * @returns {boolean}
 */
function groundCategory(category) {
  if (Number.isInteger(category)) return category >= 16 && category <= 20;
  return typeof category === 'string' && /^C[1-5]$/i.test(category.trim());
}

/**
 * Whether an aircraft of this type, emitter category and callsign is drawn
 * with a model built standing on the ground (catalog category `other`: an
 * airport vehicle, a ground station's mast). A surface emitter category
 * (C1 to C5, OpenSky 16 to 20) always is. Otherwise, before the set loads,
 * whether the type is one a feed gives ground vehicles and stations.
 * Answered once per type, category and callsign rule matched.
 * @param {object|null} set The loaded fleet model set.
 * @param {string|null} typeCode
 * @param {string|number|null} category
 * @param {string|null} callsign
 * @returns {boolean}
 */
function drawnAsGroundModel(set, typeCode, category, callsign) {
  if (groundCategory(category)) return true;
  if (!typeCode) return false;
  // Before the set loads, the feed's own ground types: an airport vehicle
  // must not be drawn as an aircraft until the set says what it is.
  if (!set) return GROUND_FEED_TYPES.has(typeCode.trim().toUpperCase());
  let cache = groundModelCaches.get(set);
  if (!cache) groundModelCaches.set(set, (cache = new Map()));
  const rule = aircraftCallsignRule(set.types, typeCode, callsign);
  const key = `${typeCode}|${category ?? ''}|${rule}`;
  let ground = cache.get(key);
  if (ground === undefined) {
    ground =
      aircraftModelSpec(set, { typeCode, category, callsign }).category ===
      'other';
    cache.set(key, ground);
  }
  return ground;
}
