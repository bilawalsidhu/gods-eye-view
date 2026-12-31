import { pickRenderAltitudeM } from '../../data/renderAltitude.js';
import { stickyText, stickyNumber } from '../../data/aircraftMeta.js';
import { courseFromFixes } from '../../data/courseFromFixes.js';
import {
  classifyAircraft,
  isJetCategory,
  wrongAircraftType,
} from '../../data/aircraftClass.js';
import { aircraftEmergency } from '../../data/aircraftEmergency.js';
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
} from '../flights/recordPolicy.js';
import { FOOT_M } from '../../data/units.js';

/** Portable military aircraft metadata and bounded missing-poll retention. */
export class MilitaryFlightRecords {
  constructor({
    geoidHeight,
    cachedGroundFloor,
    floorAltitudeM,
    now = () => Date.now(),
  }) {
    this.services = { geoidHeight, cachedGroundFloor, floorAltitudeM };
    /** The time records are judged at: the layer's clock. */
    this.now = now;
    this.data = new Map();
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

  receive(
    aircraft,
    {
      observedAtMs,
      floorWarmPoints: _floorWarmPoints,
      modelOwnsVisual,
      followsClock = false,
      ownFloor = false,
      viewerLatDeg = null,
      viewerLonDeg = null,
      viewerHeightKm = 0,
    },
  ) {
    const { geoidHeight, cachedGroundFloor, floorAltitudeM } = this.services;
    const { id: icao24 } = aircraft;
    this.missingPolls.delete(icao24);
    const prevMeta = this.data.get(icao24);
    const reportedFixMs = aircraft.positionTimeMs ?? observedAtMs;
    // An impossible jump is held at the last accepted position, fix time,
    // speed and track until the next fix decides, as civil records do
    // (data/positionPlausibility); following the clock, the fix is taken as
    // reported and no quadrant flag applies. A feed that judges positions
    // itself is taken at its word (`feedHeld`, `feedJumped`; feedJudgement).
    const fix = {
      lat: aircraft.latitude,
      lon: aircraft.longitude,
      ms: reportedFixMs,
    };
    const judged = followsClock
      ? { accepted: fix, candidate: null, jumped: false }
      : (feedJudgement(fix, {
          held: aircraft.feedHeld,
          jumped: aircraft.feedJumped,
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
    // adsb.lol/readsb reports GROUND traffic as alt_baro === "ground" (no
    // separate boolean). Grounded planes fall back to an altitude they
    // reported while on the ground (field elevation is unknowable here),
    // else 0 m — never the 3 km airborne default, and never the last
    // AIRBORNE altitude: `altitudeFt` is sticky across the landing, so it
    // still holds the approach height, and the icon would hang there while
    // the ground-snapped model sits on the field (a parked plane must not
    // float). `groundAltitudeM` is that ground-only altitude: set by a
    // grounded report that carries one, held while grounded, dropped on
    // takeoff.
    const onGround = aircraft.onGround;
    const altitudeFt =
      aircraft.baroAltitudeM == null ? null : aircraft.baroAltitudeM / FOOT_M;
    const groundAltitudeM = onGround
      ? (aircraft.baroAltitudeM ??
        (prevMeta?.onGround === true ? prevMeta.groundAltitudeM : null) ??
        null)
      : null;
    const altitudeM =
      aircraft.baroAltitudeM ?? (onGround ? (groundAltitudeM ?? 0) : 3048);
    const verticalRateMps = aircraft.verticalRateMps;
    const callsign = aircraft.callsign;
    const type = aircraft.typeCode;
    const registration = aircraft.registration;
    const operator = aircraft.operator;
    const geoAltitudeM = aircraft.ellipsoidAltitudeM;
    const baroAltitudeM = aircraft.baroAltitudeM;

    // geoid undulation N: cached per-aircraft (negligible drift — see
    // task brief) once the geoid grid has loaded; unavailable pre-load
    // just means the baro fallback branch below adds N=0 for a beat.
    let geoidN = this.geoidNCache.get(icao24);
    if (geoidN === undefined && this.geoidReady) {
      geoidN = geoidHeight(lat, lon);
      this.geoidNCache.set(icao24, geoidN);
    }

    // GROUND-SNAP INTERPLAY (brief item 3 — "don't double-correct"): a
    // grounded plane's MODEL already rides groundSnap.js's one-shot tileset
    // sample (_modelDisplayPosition), which is the visual on the ground, and
    // its icon is depth-test-free (the icon set draws on the near plane) so its exact
    // height is cosmetic. Deliberately pass surfaceM=null so
    // pickRenderAltitudeM's on-ground surface branch never fires here:
    //  1. It would be the SECOND correction of the same grounded plane
    //     (model tileset-snap is the first) — the exact double-correct the
    //     brief forbids.
    //  2. Military ground rows carry NO baro ("alt_baro":"ground"), so the
    //     grounded icon sits at 0 m until a surface value warms; letting
    //     surfaceM then jump it 0 -> ~surface (often ~100 m) BETWEEN polls
    //     drags the model's ground-snap input past groundSnap's 50 m
    //     move-invalidation threshold and forces a re-sample every time the
    //     cache warms — breaking the ONE-SHOT-per-(camera,regime) invariant
    //     the track regression locks (qa: sampleHeight count must stay flat).
    // Grounded planes therefore keep the pre-existing `altitudeM` default
    // (last-known baro / 0). The datum fix (alt_geom -> baro+geoidN) is what
    // matters for AIRBORNE military planes — the actual "renders at MSL" bug.
    const pickedAltM = pickRenderAltitudeM({
      geoAltM: geoAltitudeM,
      baroAltM: baroAltitudeM,
      onGround,
      surfaceM: null,
      geoidN,
    });
    // pickRenderAltitudeM returns the sentinel `null` only when NEITHER
    // alt_geom nor alt_baro was ever reported for this aircraft (not even
    // stickily) — fall back to the SAME existing default policy `altitudeM`
    // already uses (which also carries the on-ground 0 m / last-known-baro
    // case), so the two never disagree on the "no data yet" case.
    let renderAltitudeM = pickedAltM != null ? pickedAltM : altitudeM;
    // No altitude for an airborne contact: the height is the airborne
    // default, invented. The tracked trail keeps no point there.
    const renderAltitudeInvented =
      pickedAltM == null && !onGround && aircraft.baroAltitudeM == null;
    // Field-test fix (RS46 heli-in-hillside, 2026-07-06): a baro-only
    // AIRBORNE contact near steep terrain can compute a render height
    // BELOW the local surface (no alt_geom; baro+N carries QNH error
    // larger than the height above ground). Floor it at the coarse-grid
    // ellipsoidal ground (warm-cache read only — the batch warm below
    // fills cells for later polls). Grounded contacts are deliberately
    // NOT touched: their model rides groundSnap's tileset sample and
    // their icon is depth-test-free (see the surfaceM:null block
    // above — same one-shot-invariant reasoning).
    // Floors asked for, the selected contact's as any other's: a flying
    // one's near the camera, its height counted (floorNearEye: from a
    // whole-globe view none, as each poll would ask for a new cell); a parked
    // one's within the radius along the ground from any height, read once
    // and kept warm.
    const floorWanted = floorNearEye(
      viewerLatDeg,
      viewerLonDeg,
      onGround ? 0 : viewerHeightKm,
      lat,
      lon,
    );
    if (!onGround && renderAltitudeM < GROUND_FLOOR_WARM_MAX_ALT_M) {
      // One with its own fixes around the time is placed on them, and they
      // are raised one by one (timelineRecord.js): lifted here, it would lift
      // them all.
      if (!ownFloor)
        renderAltitudeM = floorAltitudeM(
          renderAltitudeM,
          cachedGroundFloor(lat, lon),
        );
      if (floorWanted) _floorWarmPoints.push({ lat, lon });
    } else if (onGround) {
      // Grounded contacts: warm the floor cell, and — round 4 — when NO
      // 3D model owns this contact's visual, lift the icon itself
      // onto the floor (mesh-first): the R20053 heli sat "straight up in
      // the ground" because grounded rows render at the legacy ~0 m.
      // With a model present the icon stays put (it hides behind
      // the tileset-snapped model, and moving it would drag groundSnap's
      // input past its move-invalidation threshold — the T7 one-shot
      // invariant the track regression locks).
      if (floorWanted) _floorWarmPoints.push({ lat, lon });
      if (!modelOwnsVisual) {
        const floor = cachedGroundFloor(lat, lon);
        if (Number.isFinite(floor)) {
          renderAltitudeM = floorAltitudeM(renderAltitudeM, floor);
        }
      }
    }

    // Landing/takeoff transition: the ground flip restyles IN PLACE.
    const groundFlipped =
      !!prevMeta && (prevMeta.onGround === true) !== onGround;
    // Sticky merge — adsb.lol intermittently drops flight/t/r/ownOp; hold
    // last-known-good (bounded by the layer's eviction, which deletes the entry).
    const givenType = stickyText(type, prevMeta?.type);
    // As Flights: a small aircraft's type this one's speed and height prove
    // wrong is dropped for good, and a small aircraft's category with it.
    const wrongType = wrongAircraftType(
      givenType,
      aircraft.speedMps,
      baroAltitudeM ?? geoAltitudeM,
      prevMeta?.wrongType,
    );
    const stickyType = givenType === wrongType ? '' : givenType;
    const heldCategory = aircraft?.category ?? prevMeta?.category ?? null;
    const typeWrong = !stickyType && wrongType !== null;
    const fixEpochMs = positionHeld ? judged.accepted.ms : reportedFixMs;
    const course = positionHeld
      ? { courseDeg: null, anchor: prevMeta?.courseAnchor ?? null }
      : courseFromFixes(prevMeta?.courseAnchor, {
          lat,
          lon,
          ms: fixEpochMs,
          speedMps: aircraft.speedMps,
        });
    const meta = {
      sourceReference: aircraft.reference,
      observedReceiptMs: this.now(),
      newestFixMs: this._noteFix(icao24, prevMeta, fixEpochMs),
      callsign: stickyText(callsign, prevMeta?.callsign),
      type: stickyType,
      wrongType,
      // The emitter category, kept for the fleet model a type-less row draws.
      category: typeWrong && !isJetCategory(heldCategory) ? null : heldCategory,
      // Type outranks category automatically inside classifyAircraft. A
      // ground transmitter or a test transmitter on the ground is a station
      // whatever its type; one reported airborne classes as any other.
      klass: classifyAircraft({
        typeCode: stickyType,
        category: typeWrong ? heldCategory : aircraft?.category,
        // The held callsign, as Flights: a report that omits it keeps the
        // class (and the mast or aircraft model it picks). Beside a wrong type
        // an airline's callsign still says airliner.
        callsign:
          onGround === true || typeWrong
            ? stickyText(callsign, prevMeta?.callsign)
            : null,
        onGround: onGround === true,
        transmitter: onGround === true && aircraft?.transmitter === true,
        wrongType,
      }),
      registration: stickyText(registration, prevMeta?.registration),
      operator: stickyText(operator, prevMeta?.operator),
      altitudeFt: stickyNumber(altitudeFt, prevMeta?.altitudeFt, null),
      groundAltitudeM,
      // geoAltitudeM/renderAltitudeM are ADDITIVE fields alongside the
      // untouched aviation `altitudeFt` — never rename/replace it (labels,
      // the FL readout, and the landed-fast-cull heuristic all still read
      // altitudeFt/baro).
      geoAltitudeM,
      renderAltitudeM,
      renderAltitudeInvented,
      // A poll that omits track/speed holds the last values, like the civil
      // records; 0 only until one is known. A grounded row without a speed
      // reads 0, so a parked plane never coasts at its landing speed.
      // A held fix's speed, track and climb are not the accepted fix's: kept.
      speedMps: keepsPrev
        ? prevMeta.speedMps
        : stickyNumber(aircraft.speedMps, onGround ? 0 : prevMeta?.speedMps, 0),
      // With no reported track or true heading, a moving contact faces the
      // way its fixes went (src/data/courseFromFixes.js); else the last one.
      track: keepsPrev
        ? prevMeta.track
        : stickyNumber(
            aircraft.courseDeg,
            course.courseDeg ?? prevMeta?.track,
            0,
          ),
      courseAnchor: course.anchor,
      // Analyst seam (additive): sticky like the other kinematics.
      verticalRateMps: keepsPrev
        ? prevMeta.verticalRateMps
        : stickyNumber(verticalRateMps, prevMeta?.verticalRateMps, null),
      lastContactEpochMs: stickyNumber(
        aircraft.contactTimeMs,
        prevMeta?.lastContactEpochMs,
        null,
      ),
      turnRateDps: prevMeta?.turnRateDps || 0,
      // Per poll, NOT sticky (mirror of flights): a cleared code clears here.
      squawk: aircraft.squawk ?? null,
      emergency: aircraftEmergency(aircraft),
      onGround,
      // Round 7: sticky airborne history (see _likelyLanded).
      wasAirborne: prevMeta?.wasAirborne === true || !onGround,
      // Raw poll-fix coords (pre-dead-reckon) — the stale-grounded
      // re-floor sweep keys floors off these (mirror of flights.js).
      rawLat: lat,
      rawLon: lon,
      // The position is in doubt: a jump held back, or fewer low neighbours
      // than busy traffic a quadrant away. Drawn faded; its card says so.
      positionUnconfirmed:
        positionHeld || (!followsClock && this.quadrantSuspects.has(icao24)),
      // The fix held back, {lat, lon, ms, heldSinceMs}, until one decides.
      positionCandidate: judged.candidate,
      // This fix confirmed a held jump: the tracked trail lifts the pen here.
      positionJumped: judged.jumped,
      // The feed estimated this position: the next fix is taken at once.
      estimated: aircraft.estimated === true,
    };
    this.data.set(icao24, meta);

    return {
      prevMeta,
      meta,
      groundFlipped,
      fixEpochMs,
    };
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
  /** Forget every observation, as when the world clock jumps to another time. */
  reset() {
    this.data.clear();
    this.missingPolls.clear();
    this.fixRepeated.clear();
    this.lastSnapshotMs = null;
    this.snapshotAdvanced = true;
  }
  forget(id) {
    this.data.delete(id);
    this.missingPolls.delete(id);
    this.fixRepeated.delete(id);
    this.geoidNCache.delete(id);
  }
}
