/** Playback admission and orientation for Transit vehicles and Rail trains; storage and clocks are contactPlayback.js. */
import {
  createTrack,
  createSample,
  createFixSample,
  insertFix,
  advance,
  readFix,
  correctHeight,
  setTimeOffsetMs,
} from './contactPlayback.js';
import { approxDistanceM } from './approxDistance.js';
const MODE_MAX_SPEED_MPS = Object.freeze({
  bus: 36, // ~130 km/h — a coach on a motorway
  trolleybus: 28, // ~100 km/h — wired to the street
  tram: 28, // ~100 km/h — interurban light rail
  cable_tram: 12, // ~43 km/h — the cable runs at a walking-pace multiple
  subway: 42, // ~150 km/h
  monorail: 42, // ~150 km/h
  rail: 111, // ~400 km/h — high-speed services exist on some feeds
  funicular: 16, // ~58 km/h — the fastest lines
  aerial_lift: 15, // ~54 km/h — the fastest gondolas and trams
  ferry: 25, // ~90 km/h — fast catamarans
  unknown: 56, // ~200 km/h
});

/**
 * The ceiling a fix is judged against. A mode a feed DEFAULTED to is a guess
 * about a fleet, not a fact about a vehicle: TransLink publishes rail in a
 * feed whose default is bus, and a bus ceiling refused its 140 km/h services
 * as impossible and placed them instead of animating them. An inferred mode
 * gets the permissive ceiling; only a mode the route id actually established
 * gets its own.
 * @param {string} mode
 * @param {boolean} [inferred] Whether the mode came from a feed default.
 * @returns {number} m/s
 */
function speedCeilingMps(mode, inferred = false) {
  if (inferred) return MODE_MAX_SPEED_MPS.unknown;
  return MODE_MAX_SPEED_MPS[mode] ?? MODE_MAX_SPEED_MPS.unknown;
}

/**
 * Displacement (m) a glide must cover before its direction is worth believing.
 * Below this the course derived from it is noise; the last good one is held.
 */
const COURSE_MIN_TRAVEL_M = 12;

/** Maximum display-course change per second (deg). A bus is not a gyroscope. */
const COURSE_MAX_RATE_DEG_PER_S = 120;
/**
 * Longest elapsed time (s) one evaluation may spend, measured since the course was last
 * evaluated. Even the first look after a long idle sweeps visibly.
 */
const COURSE_STEP_MAX_S = 0.25;

/**
 * How long after its newest fix a vehicle stops being described as travelling.
 *
 * "En route" means the last two fixes are in different places, which is a fact
 * about the past. A bus that reported movement and then went quiet for three
 * minutes is not en route — we simply do not know what it is doing, and saying
 * otherwise is the same overreach as reading STOPPED off a stale status. Ninety
 * seconds matches the threshold at which a whole feed reads as gone quiet.
 */
const MOTION_UNKNOWN_AFTER_MS = 90_000;

/**
 * Shortest signed difference between two courses, in degrees (-180, 180].
 * @param {number} from
 * @param {number} to
 * @returns {number}
 */
function courseDelta(from, to) {
  let delta = ((to - from + 540) % 360) - 180;
  if (delta === -180) delta = 180;
  return delta;
}

/**
 * Whether a displacement between two fixes could have been travelled.
 * @param {string} mode
 * @param {number} meters
 * @param {number} seconds
 * @param {boolean} [inferred] The mode is a feed default, not a route fact.
 * @returns {boolean} False when the implied speed is impossible for the mode.
 */
export function displacementPlausible(mode, meters, seconds, inferred = false) {
  if (!(meters > 0)) return true;
  const ceiling = speedCeilingMps(mode, inferred);
  // Below a second of separation the implied speed is dominated by clock
  // resolution, so judge those against a flat displacement instead.
  if (!(seconds >= 1)) return meters <= ceiling;
  return meters / seconds <= ceiling;
}

export function initializePlayback(entry, budget, feedLag) {
  entry.track = createTrack({
    budget,
    policy: {
      feedLag,
      courseMinTravelM: COURSE_MIN_TRAVEL_M,
      staleMs: MOTION_UNKNOWN_AFTER_MS,
      accept: (a, b) =>
        displacementPlausible(
          b.admissionMode ?? entry.mode,
          approxDistanceM(a, b),
          (b.t - a.t) / 1000,
          b.admissionModeInferred ?? entry.modeInferred,
        ),
    },
  });
  entry.sample = createSample();
  entry.segment = {
    from: createFixSample(),
    to: createFixSample(),
    fraction: NaN,
  };
  entry.clocks = { wallNowMs: NaN, monoNowMs: NaN };
  // Inspection only. Scene animation reads the typed store into owned scratch.
  Object.defineProperty(entry, 'playT', {
    configurable: true,
    get: () => entry.sample.displayT,
  });
  Object.defineProperty(entry, 'lagTarget', {
    configurable: true,
    get: () => entry.track.targetDelayMs,
  });
  Object.defineProperty(entry, 'fixes', {
    configurable: true,
    get() {
      return Array.from({ length: entry.track.count }, (_, i) =>
        readFix(entry.track, i),
      );
    },
  });
}
export function recordFix(entry, fix, observation = {}) {
  const context = observation.context;
  let epoch = entry.currentEpoch || 1;
  if (context) {
    const previous = entry.track.epochs.get(epoch);
    if (
      previous &&
      (previous.trip !== context.trip ||
        previous.route !== context.route ||
        previous.mode !== context.mode)
    )
      epoch = Math.max(0, ...entry.track.epochs.keys()) + 1;
  }
  const result = insertFix(
    entry.track,
    {
      ...fix,
      epoch,
      admissionMode: context?.mode,
      admissionModeInferred: observation.modeInferred,
    },
    observation,
  );
  if (result.accepted) {
    const latest = readFix(
      entry.track,
      entry.track.count - 1,
      entry.track.latest,
    );
    entry.currentEpoch = latest.epoch;
    if (context) entry.track.epochs.set(latest.epoch, context);
    entry.placement?.observe(entry.key, {
      timeMs: fix.t,
      lat: fix.lat,
      lon: fix.lon,
      altitudeM: NaN,
      speedMps: NaN,
      courseDeg: Number.isFinite(fix.bearingDeg) ? fix.bearingDeg : NaN,
      headingDeg: NaN,
      feedId: entry.feedId,
    });
  }
  return result;
}
/**
 * How often a vehicle a host-supplied placement holds still is asked again
 * whether it moves, so it resumes without the frame loop running for it.
 */
export const PLACED_WAKE_MS = 1000;

/**
 * Advance a vehicle's playback to now. With a host-supplied placement
 * (`entry.placement`, ./placementProvider.js) that places it, it is
 * drawn there, its course and speed the placement's (`entry.placed`); the
 * playback's own phase, motion and segment stand. `entry.placedMoving` says
 * whether the placed position changed since the placement was last asked at
 * an earlier time (true for its first answer, so one more frame can tell).
 */
export function updatePlayback(entry, wallNowMs, monoNowMs) {
  samplePlayback(entry, wallNowMs, monoNowMs);
  measureDrawnSpeed(entry, wallNowMs);
  return entry.sample;
}

/** How long a drawn speed is measured over, ms: at least, and at most. */
const DRAWN_SPEED_MS = Object.freeze([400, 3_000]);

/**
 * Keep how fast a placed vehicle is drawn moving, `entry.drawnSpeedMps`: the
 * placement's own speed is the vehicle's report, which can say 20 km/h of one
 * it draws standing. NaN until it is measured.
 */
function measureDrawnSpeed(entry, wallNowMs) {
  const from = entry.drawnFrom;
  const { lat, lon } = entry.sample;
  if (entry.placed !== true) {
    entry.drawnFrom = null;
    entry.drawnSpeedMps = NaN;
    return;
  }
  const elapsed = from ? wallNowMs - from.wallMs : NaN;
  if (elapsed >= 0 && elapsed < DRAWN_SPEED_MS[0]) return;
  entry.drawnSpeedMps =
    elapsed > 0 && elapsed <= DRAWN_SPEED_MS[1]
      ? (approxDistanceM(from, entry.sample) * 1000) / elapsed
      : NaN;
  if (from) {
    from.lat = lat;
    from.lon = lon;
    from.wallMs = wallNowMs;
  } else entry.drawnFrom = { lat, lon, wallMs: wallNowMs };
}

/** How many places a vehicle keeps: more than it reports while it is drawn the longest behind. */
const PLACES_KEPT = 24;
/** How near a reported stop it stands at that stop, m. */
const AT_STOP_M = 30;

/**
 * Note where a vehicle reports itself, and whether stopped at a stop. It is
 * drawn behind its reports, so it stands there later than the report says it
 * does, and has gone on by then.
 * @param {object} entry
 * @param {{status?: string|null, lat: number, lon: number}} record
 */
export function noteReport(entry, record) {
  const { lat, lon } = record;
  const stopped = record.status === 'STOPPED_AT';
  const places = (entry.reportedPlaces ??= []);
  const last = places.at(-1);
  if (last && last.lat === lat && last.lon === lon) {
    last.stopped ||= stopped;
    return;
  }
  places.push({ lat, lon, stopped });
  if (places.length > PLACES_KEPT) places.shift();
}

/**
 * Whether a vehicle is drawn at a stop it reported: the place it reported
 * nearest there is one, and near enough. One standing a little past its stop
 * (a red light) reported itself there too, under way.
 */
function drawnAtStop(entry) {
  let nearestM = Infinity;
  let stopped = false;
  for (const place of entry?.reportedPlaces ?? []) {
    const metres = approxDistanceM(place, entry.sample);
    if (metres >= nearestM) continue;
    nearestM = metres;
    stopped = place.stopped;
  }
  return stopped && nearestM <= AT_STOP_M;
}

/**
 * What a vehicle's moving parts follow: how fast it is drawn moving (else its
 * reported speed), and whether it is drawn at a stop it reported.
 * @param {object} entry
 * @returns {{speedMps: number|null, atStop: boolean}}
 */
export function drawnVehicle(entry) {
  const sample = entry?.sample;
  const speed = [
    entry?.drawnSpeedMps,
    sample?.segmentSpeedMps,
    entry?.record?.speedMps,
  ].find(Number.isFinite);
  return { speedMps: speed ?? null, atStop: drawnAtStop(entry) };
}

function samplePlayback(entry, wallNowMs, monoNowMs) {
  entry.clocks.wallNowMs = wallNowMs;
  entry.clocks.monoNowMs = monoNowMs;
  advance(entry.track, entry.clocks, entry.sample);
  const placed = entry.placement?.place(entry.key, wallNowMs) ?? null;
  const wasPlaced = entry.placed === true;
  entry.placed = placed !== null;
  if (!placed) entry.placedMoving = false;
  else if (!wasPlaced) entry.placedMoving = true;
  else if (wallNowMs !== entry.placedAtWallMs)
    entry.placedMoving =
      placed.lat !== entry.placedLat || placed.lon !== entry.placedLon;
  if (placed) {
    entry.placedLat = placed.lat;
    entry.placedLon = placed.lon;
    entry.placedAtWallMs = wallNowMs;
    const sample = entry.sample;
    sample.lat = placed.lat;
    sample.lon = placed.lon;
    if (Number.isFinite(placed.courseDeg))
      sample.segmentCourseDeg = placed.courseDeg;
    if (Number.isFinite(placed.speedMps))
      sample.segmentSpeedMps = placed.speedMps;
  }
  entry.resets = entry.track.resets;
  const segment = entry.segment;
  readFix(
    entry.track,
    entry.sample.fromSeq - entry.track.baseSeq,
    segment.from,
  );
  readFix(entry.track, entry.sample.toSeq - entry.track.baseSeq, segment.to);
  segment.fraction = entry.sample.fraction;
}
export function syncPlayback(entry, wallNowMs, monoNowMs = performance.now()) {
  entry.clocks.wallNowMs = wallNowMs;
  entry.clocks.monoNowMs = monoNowMs;
  const resets = entry.track.resets;
  const reason = entry.track.resetReason;
  setTimeOffsetMs(entry.track, 0, entry.clocks);
  if (entry.hasRendered) entry.track.resetReason = 're-entry';
  else {
    entry.track.resets = resets;
    entry.track.resetReason = reason;
  }
  updatePlayback(entry, wallNowMs, monoNowMs);
}
/**
 * Whether a vehicle's drawn position changes on its own: a vehicle a
 * host-supplied placement draws moves while that placement's position
 * changes; any other while its playback glides along a segment.
 */
export function playbackMoving(entry) {
  if (entry.placed === true) return entry.placedMoving === true;
  const sample = entry.sample;
  return sample?.phase === 'playing' && sample.segmentSpeedMps > 0;
}
export function attachFloorToPlace(entry, fix, heightM) {
  if (!entry.track || !Number.isFinite(heightM)) return;
  const scratch = {};
  for (let i = 0; i < entry.track.count; i++) {
    readFix(entry.track, i, scratch);
    if (scratch.lat === fix.lat && scratch.lon === fix.lon)
      correctHeight(entry.track, scratch.seq, heightM);
  }
}
function displayCourse(entry, nowMs) {
  if (!entry) return null;
  const target = Number.isFinite(entry.sample?.segmentCourseDeg)
    ? entry.sample.segmentCourseDeg
    : null;
  if (target === null) {
    if (Number.isFinite(entry.courseDeg)) return entry.courseDeg;
    return Number.isFinite(entry.record?.bearing) ? entry.record.bearing : null;
  }
  if (entry.courseDeg === null || !Number.isFinite(entry.courseEvalAt)) {
    return target;
  }

  // Rate-limit, the way the aircraft display course does: a fix arriving from
  // around a corner should sweep, not snap. Time since the last EVALUATION,
  // capped, so idle time is never banked into one big turn.
  const elapsedS = Math.min(
    COURSE_STEP_MAX_S,
    Math.max(0, (nowMs - entry.courseEvalAt) / 1000),
  );
  const allowed = COURSE_MAX_RATE_DEG_PER_S * elapsedS;
  const delta = courseDelta(entry.courseDeg, target);
  if (Math.abs(delta) <= allowed) return target;
  return (entry.courseDeg + Math.sign(delta) * allowed + 360) % 360;
}

/**
 * Evaluate the display course and write it back — the ONE writer both the
 * poll and the rotation pass go through, so the limiter sees every look.
 * @param {object} entry
 * @param {number} nowMs
 * @returns {boolean} Whether the course changed.
 */
export function applyDisplayCourse(entry, nowMs) {
  const course = displayCourse(entry, nowMs);
  entry.courseEvalAt = nowMs;
  if (course === entry.courseDeg) return false;
  entry.courseDeg = course;
  entry.courseAt = nowMs;
  return true;
}

export function displayMotion(entry, nowMs) {
  if (!entry) return { moving: false, word: '' };
  const sample = entry.sample;
  if (!sample) return { moving: false, word: 'WAITING' };
  if (sample.latestReportAgeMs > MOTION_UNKNOWN_AFTER_MS)
    return { moving: false, word: 'NO FIX' };
  if (sample.phase !== 'playing') return { moving: false, word: 'WAITING' };
  if (sample.motion === 'stopped') return { moving: false, word: 'STOPPED' };
  return {
    moving: sample.motion === 'moving',
    word: sample.motion === 'moving' ? 'EN ROUTE' : 'WAITING',
  };
}
