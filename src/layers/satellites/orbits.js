import {
  gstime,
  propagate,
  eciToGeodetic,
  degreesLong,
  degreesLat,
} from 'satellite.js';
import { findNextSatellitePass } from '../../data/satellitePass.js';
import { noradIdFromSatnum, tleLineLaunchYear } from '../../sources/tle.js';
import {
  elementsLaunchYear,
  parseOrbitalElements,
  satrecFromElements,
} from '../../sources/orbitalElements.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { ORBIT_PATH_STEPS, ISS_NORAD } from './policy.js';
import { orbitChevrons } from './orbitChevrons.js';
import { hypot2, hypot3 } from '../../geo/vector.js';

/** The Earth's rotation rate, rad/s (WGS84). */
const EARTH_ROTATION_RAD_S = 7.292115e-5;

/** Below this ground speed a satellite holds still over the ground (GEO), m/s. */
const GROUND_TRACK_MIN_SPEED_MPS = 10;

/** Mean Earth radius used to project horizontal orbital speed to ground speed, m. */
const EARTH_MEAN_RADIUS_M = 6_371_008.8;

/**
 * The ground track's bearing (degrees clockwise from north) and Earth-relative
 * horizontal sub-satellite ground speed (m/s), from one SGP4 state: the
 * inertial velocity turned into the Earth-fixed frame, less the Earth's
 * rotation under the satellite, read in the east/north plane at the
 * sub-satellite point. Null without a velocity, or for a satellite that holds
 * still over the ground (geostationary).
 * @param {{x: number, y: number, z: number}} positionKm TEME position, km.
 * @param {{x: number, y: number, z: number}|null} velocityKmS TEME velocity, km/s.
 * @param {number} gmst Greenwich mean sidereal time, radians.
 * @param {number} latitudeDeg Sub-satellite latitude.
 * @param {number} longitudeDeg Sub-satellite longitude.
 * @returns {{bearingDeg: number, groundSpeedMps: number}|null}
 */
export function groundTrackMotion(
  positionKm,
  velocityKmS,
  gmst,
  latitudeDeg,
  longitudeDeg,
) {
  if (!positionKm || !velocityKmS || !Number.isFinite(gmst)) return null;
  const cosG = Math.cos(gmst);
  const sinG = Math.sin(gmst);
  // TEME to Earth-fixed is a turn about z by GMST.
  const rx = cosG * positionKm.x + sinG * positionKm.y;
  const ry = -sinG * positionKm.x + cosG * positionKm.y;
  const rz = positionKm.z;
  const vx =
    (cosG * velocityKmS.x + sinG * velocityKmS.y + EARTH_ROTATION_RAD_S * ry) *
    1000;
  const vy =
    (-sinG * velocityKmS.x + cosG * velocityKmS.y - EARTH_ROTATION_RAD_S * rx) *
    1000;
  const vz = velocityKmS.z * 1000;
  const φ = (latitudeDeg * Math.PI) / 180;
  const λ = (longitudeDeg * Math.PI) / 180;
  const east = -Math.sin(λ) * vx + Math.cos(λ) * vy;
  const north =
    -Math.sin(φ) * Math.cos(λ) * vx -
    Math.sin(φ) * Math.sin(λ) * vy +
    Math.cos(φ) * vz;
  if (![east, north, rx, ry, rz].every(Number.isFinite)) return null;
  const horizMps = hypot2(east, north);
  if (horizMps < GROUND_TRACK_MIN_SPEED_MPS) return null;
  const radiusM = hypot3(rx, ry, rz) * 1000;
  const groundSpeedMps =
    horizMps * (EARTH_MEAN_RADIUS_M / Math.max(EARTH_MEAN_RADIUS_M, radiusM));
  return {
    bearingDeg: ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360,
    groundSpeedMps,
  };
}

/**
 * The ground track's bearing, degrees clockwise from north, from one SGP4
 * state. Null without a velocity, or for a geostationary satellite.
 * @param {{x: number, y: number, z: number}} positionKm TEME position, km.
 * @param {{x: number, y: number, z: number}|null} velocityKmS TEME velocity, km/s.
 * @param {number} gmst Greenwich mean sidereal time, radians.
 * @param {number} latitudeDeg Sub-satellite latitude.
 * @param {number} longitudeDeg Sub-satellite longitude.
 * @returns {number|null}
 */
export function groundTrackBearingDeg(
  positionKm,
  velocityKmS,
  gmst,
  latitudeDeg,
  longitudeDeg,
) {
  return (
    groundTrackMotion(positionKm, velocityKmS, gmst, latitudeDeg, longitudeDeg)
      ?.bearingDeg ?? null
  );
}

export function createOrbits({ state: layerState, services, parts, source }) {
  /**
   * Parse CelesTrak OMM JSON or TLE text into catalog entries.
   */
  const parseTLE = parseOrbitalElements;

  /**
   * Propagate satellite position at a given JS Date.
   * Returns geodetic position plus inertial speed from the same SGP4 propagation
   * epoch, or null on error.
   */

  function propagatePosition(satrec, date) {
    try {
      const posVel = propagate(satrec, date);
      if (!posVel.position || typeof posVel.position === 'boolean') return null;

      const gmst = gstime(date);
      const geo = eciToGeodetic(posVel.position, gmst);
      const velocity =
        posVel.velocity && typeof posVel.velocity !== 'boolean'
          ? posVel.velocity
          : null;
      const speedMps = velocity
        ? hypot3(velocity.x, velocity.y, velocity.z) * 1000
        : null;

      const latitude = degreesLat(geo.latitude);
      const longitude = degreesLong(geo.longitude);
      const trackMotion = groundTrackMotion(
        posVel.position,
        velocity,
        gmst,
        latitude,
        longitude,
      );
      return {
        longitude,
        latitude,
        altitude: geo.height * 1000, // km → meters
        speedMps: Number.isFinite(speedMps) ? speedMps : null,
        groundTrackDeg: trackMotion?.bearingDeg ?? null,
        groundSpeedMps: trackMotion?.groundSpeedMps ?? null,
      };
    } catch {
      return null;
    }
  }

  function orbitalPeriodSeconds(satrec) {
    const meanMotion = satrec.no * (1440 / (2 * Math.PI));
    return 86400 / Math.max(meanMotion, 0.1);
  }

  /**
   * Compute full orbital path as ECEF `{x, y, z}` positions, metres.
   * Local chord refinement uses `<= 0.25 s` steps over `±20 s` (`< 0.07 m`
   * sag, sub-pixel even at 100 m close-up) nested inside `<= 2.5 s` steps over
   * `±220 s` (`< 7 m` sag vs `~260 m` under 1° geodesic steps) so close-up
   * orbit rings stay dead-center through the satellite.
   * When `centered` is true, samples `[-period/2, +period/2]` so the curve
   * passes seamlessly through `t = 0` and places the tiny J2 nodal precession
   * seam on the opposite side of Earth. When false (default, for launch
   * insertion estimates expecting `orbitPath[0]` at `t = 0`), samples
   * `[0, period]`.
   */

  function computeOrbitPath(satrec, referenceDate, { centered = false } = {}) {
    const periodSec = orbitalPeriodSeconds(satrec);
    const halfPeriodSec = periodSec / 2;
    const stepSec = periodSec / ORBIT_PATH_STEPS;
    const nearWindowSec = Math.min(220, halfPeriodSec * 0.4);
    const fineStepSec = Math.min(stepSec, 2.5);
    const ultraFineWindowSec = Math.min(20, nearWindowSec * 0.5);
    const ultraFineStepSec = Math.min(fineStepSec, 0.25);
    const offsets = [];
    if (centered) {
      for (let s = -halfPeriodSec; s < -nearWindowSec; s += stepSec)
        offsets.push(s);
      for (let s = -nearWindowSec; s < -ultraFineWindowSec; s += fineStepSec)
        offsets.push(s);
      for (
        let s = -ultraFineWindowSec;
        s < ultraFineWindowSec;
        s += ultraFineStepSec
      )
        offsets.push(s);
      for (let s = ultraFineWindowSec; s < nearWindowSec; s += fineStepSec)
        offsets.push(s);
      for (let s = nearWindowSec; s < halfPeriodSec; s += stepSec)
        offsets.push(s);
      offsets.push(halfPeriodSec);
    } else {
      for (let s = 0; s < nearWindowSec; s += fineStepSec) offsets.push(s);
      const midEnd = periodSec - nearWindowSec;
      for (let s = nearWindowSec; s < midEnd; s += stepSec) offsets.push(s);
      for (let s = midEnd; s < periodSec; s += fineStepSec) offsets.push(s);
      offsets.push(periodSec);
    }

    const positions = [];
    const baseTime = referenceDate.getTime();
    // Fix GMST to reference time so the orbital ring closes.
    // Without this, Earth rotation during the orbit period (~24° for LEO)
    // shifts the end point west of the start, leaving a visible gap.
    const fixedGmst = gstime(referenceDate);

    for (const offsetSec of offsets) {
      const t = new Date(baseTime + offsetSec * 1000);
      try {
        const posVel = propagate(satrec, t);
        if (!posVel.position || typeof posVel.position === 'boolean') continue;
        const geo = eciToGeodetic(posVel.position, fixedGmst);
        positions.push(
          fromDegrees(
            degreesLong(geo.longitude),
            degreesLat(geo.latitude),
            geo.height * 1000,
          ),
        );
      } catch {
        continue;
      }
    }

    return positions;
  }

  /**
   * Direction chevrons round the ring `computeOrbitPath` bakes at
   * `referenceDate` (`centered`): at uniform steps of orbital time
   * (orbitChevrons.js), in the same frozen-GMST frame, so they turn with the
   * ring. Each is `{atMs, points: [left wing, tip, right wing]}`, ECEF metres.
   * @param {object} satrec
   * @param {Date} referenceDate
   * @returns {Array<{atMs: number, points: Array<{x: number, y: number, z: number}>}>}
   */
  function computeOrbitChevrons(satrec, referenceDate) {
    const fixedGmst = gstime(referenceDate);
    return orbitChevrons({
      referenceMs: referenceDate.getTime(),
      periodSec: orbitalPeriodSeconds(satrec),
      positionAt(atMs) {
        try {
          const posVel = propagate(satrec, new Date(atMs));
          if (!posVel.position || typeof posVel.position === 'boolean')
            return null;
          const geo = eciToGeodetic(posVel.position, fixedGmst);
          return fromDegrees(
            degreesLong(geo.longitude),
            degreesLat(geo.latitude),
            geo.height * 1000,
          );
        } catch {
          return null;
        }
      },
    });
  }

  /**
   * The satellite's ground track around a time: sub-satellite points from
   * `behindSec` before `atMs` to `aheadSec` after it, every `stepSec`, each
   * on the Earth as it turned by then (not the frozen ring's frame). Times
   * SGP4 cannot propagate are left out.
   * @param {object} satrec
   * @param {number} atMs Epoch ms.
   * @param {{behindSec?: number, aheadSec?: number, stepSec?: number}} [options]
   *   Half an orbit behind and one and a quarter ahead, at 160 steps per orbit.
   * @returns {Array<{latitude: number, longitude: number, atMs: number}>}
   */
  function computeGroundTrack(satrec, atMs, options = {}) {
    const periodSec = orbitalPeriodSeconds(satrec);
    const behindSec = options.behindSec ?? periodSec / 2;
    const aheadSec = options.aheadSec ?? periodSec * 1.25;
    const stepSec = options.stepSec ?? periodSec / 160;
    const track = [];
    if (
      ![atMs, stepSec, behindSec, aheadSec].every(Number.isFinite) ||
      stepSec <= 0 ||
      behindSec < 0 ||
      aheadSec < 0
    )
      return track;
    // Anchor the grid to the cursor: one propagation is at exactly atMs.
    const before = Math.ceil(behindSec / stepSec - 1e-9);
    const after = Math.ceil(aheadSec / stepSec - 1e-9);
    for (let i = -before; i <= after; i++) {
      const seconds = Math.max(-behindSec, Math.min(aheadSec, i * stepSec));
      const t = atMs + seconds * 1000;
      const pos = propagatePosition(satrec, new Date(t));
      if (pos)
        track.push({
          latitude: pos.latitude,
          longitude: pos.longitude,
          atMs: t,
        });
    }
    return track;
  }

  /**
   * Next ISS pass for an observer. Requires the catalog to have loaded (the
   * satellites layer enabled at least once this session).
   * @param {Object} options
   * @param {number} options.latDeg Observer latitude
   * @param {number} options.lonDeg Observer longitude
   * @param {number} [options.minElevDeg=10] Elevation that defines rise and set, in degrees
   * @param {boolean} [options.requireVisible=false] Require a naked-eye-visible pass
   * @returns {{status:'no-tle'}|{status:'none'}|{status:'ok', pass:{riseMs:number,setMs:number,maxElevDeg:number,maxElevMs:number,riseAzDeg:number,visible?:boolean,sunlit?:boolean,observerDark?:boolean}}}
   */

  function getNextIssPass({
    latDeg,
    lonDeg,
    minElevDeg = 10,
    requireVisible = false,
    fromMs = layerState.now(),
  }) {
    return getNextSatellitePass(ISS_NORAD, {
      latDeg,
      lonDeg,
      minElevDeg,
      requireVisible,
      fromMs,
    });
  }

  /**
   * Next pass of any catalog satellite for an observer.
   * @param {number} noradId NORAD satellite catalog ID
   * @param {Object} options
   * @param {number} options.latDeg Observer latitude
   * @param {number} options.lonDeg Observer longitude
   * @param {number} [options.minElevDeg=10] Elevation that defines rise and set, in degrees
   * @param {boolean} [options.requireVisible=false] Require a naked-eye-visible pass
   * @param {number} [options.fromMs=Date.now()] Search start time in UTC milliseconds
   * @returns {{status:'no-tle'}|{status:'none'}|{status:'ok', pass:Object}}
   */

  function getNextSatellitePass(
    noradId,
    {
      latDeg,
      lonDeg,
      minElevDeg = 10,
      requireVisible = false,
      fromMs = layerState.now(),
    },
  ) {
    const id = Number(noradId);
    if (!Number.isSafeInteger(id) || id <= 0) return { status: 'no-tle' };
    const sat = layerState._catalog.get(id);
    if (!sat || !sat.satrec) return { status: 'no-tle' };
    const pass = findNextSatellitePass({
      satrec: sat.satrec,
      latDeg,
      lonDeg,
      fromMs,
      minElevDeg,
      requireVisible,
    });
    return pass ? { status: 'ok', pass } : { status: 'none' };
  }

  /** Resolve only loaded catalog identities; ambiguous names never pick a first row. */
  function resolveSatelliteForPass(query) {
    const text = String(query ?? '').trim();
    if (!text || text.length > 120) return { status: 'not-found' };
    const exactId = /^\d+$/.test(text) ? Number(text) : null;
    if (exactId !== null) {
      const sat = layerState._catalog.get(exactId);
      return sat?.satrec
        ? { status: 'ok', noradId: exactId, name: sat.name }
        : { status: 'not-found' };
    }
    const q = text.toLowerCase();
    const rows = [...layerState._catalog].filter(([, sat]) => sat.satrec);
    const exact = rows.filter(
      ([, sat]) => String(sat.name).toLowerCase() === q,
    );
    const matches = exact.length
      ? exact
      : rows.filter(([, sat]) => String(sat.name).toLowerCase().includes(q));
    if (!matches.length) return { status: 'not-found' };
    if (matches.length > 1)
      return {
        status: 'ambiguous',
        candidates: matches
          .slice(0, 8)
          .map(([noradId, sat]) => ({ noradId, name: sat.name })),
        totalMatches: matches.length,
      };
    return { status: 'ok', noradId: matches[0][0], name: matches[0][1].name };
  }

  /**
   * Score a mission-to-catalog name match. Compact identifier containment handles
   * names such as "Sirius SXM-11" → "SXM-11", while weak generic matches such as
   * "Starlink Group 17-40" → an arbitrary "STARLINK-1008" remain below the
   * acceptance threshold.
   * @param {string} query Mission or payload name.
   * @param {string} catalogName Satellite catalog name.
   * @returns {number} Match score; 0 means no useful relationship.
   */

  function scoreSatelliteNameMatch(query, catalogName) {
    const q = String(query || '')
      .trim()
      .toLowerCase();
    const name = String(catalogName || '')
      .trim()
      .toLowerCase();
    if (!q || !name) return 0;
    const qCompact = q.replace(/[^a-z0-9]/g, '');
    const nameCompact = name.replace(/[^a-z0-9]/g, '');
    if (qCompact === nameCompact) return 1000;
    let score = 0;
    if (
      Math.min(qCompact.length, nameCompact.length) >= 5 &&
      (qCompact.includes(nameCompact) || nameCompact.includes(qCompact))
    ) {
      score += 200 + Math.min(qCompact.length, nameCompact.length);
    }
    const ignored = new Set([
      'group',
      'block',
      'mission',
      'launch',
      'falcon',
      'rocket',
    ]);
    const tokens = q
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length >= 4 && !ignored.has(token));
    score += tokens.reduce(
      (total, token) => total + (name.includes(token) ? token.length : 0),
      0,
    );
    return score;
  }

  /**
   * The parsed entries of a whole catalog, for matching mission payloads by
   * name. Held weakly: a roster's lookups in one task share one parse, and
   * the entries (every satellite in the catalog) are not kept after it.
   */
  function lookupTleEntries(tleText) {
    let entries =
      tleText === layerState._lookupTleText
        ? layerState._lookupTleEntries?.deref()
        : undefined;
    if (!entries) {
      entries = parseTLE(tleText);
      layerState._lookupTleText = tleText;
      layerState._lookupTleEntries = new WeakRef(entries);
    }
    return entries;
  }

  function orbitTrackFromRecord(name, satrec) {
    const referenceDate = new Date(layerState.now());
    const current = propagatePosition(satrec, referenceDate);
    if (!current) return null;
    return {
      noradId: noradIdFromSatnum(satrec.satnum),
      name: String(name || '').trim(),
      current,
      periodSec: orbitalPeriodSeconds(satrec),
      // Handed to the renderer's own polylines by the launches layer.
      orbitPath: parts.rendering._rendererPositions(
        computeOrbitPath(satrec, referenceDate),
      ),
      gmstAtBake: gstime(referenceDate),
      positionAt: (date) => propagatePosition(satrec, date),
    };
  }

  /**
   * Find and propagate a mission payload directly from a TLE catalog.
   * This supports newly launched payloads that are present in CelesTrak's active
   * feed but have not yet moved into a narrower operational group.
   * @param {string} tleText CelesTrak OMM JSON or three-line-element catalog text.
   * @param {string} query Mission or payload name.
   * @param {{launchTime?: string|null}} [options] Optional launch epoch for namesake rejection.
   * @returns {{noradId:number,name:string,current:object,periodSec:number,orbitPath:Array<{x:number,y:number,z:number}>,positionAt:function(Date):object|null}|null}
   */

  function findSatelliteOrbitTrackInTle(tleText, query, options = {}) {
    const launchYear = Number.isFinite(Date.parse(options.launchTime))
      ? new Date(options.launchTime).getUTCFullYear()
      : null;
    let bestEntry = null;
    let bestScore = 0;
    const catalogText = String(tleText || '');
    for (const entry of lookupTleEntries(catalogText)) {
      const designatorYear = elementsLaunchYear(entry);
      if (
        launchYear !== null &&
        designatorYear !== null &&
        designatorYear !== launchYear
      )
        continue;
      const score = scoreSatelliteNameMatch(query, entry.name);
      if (score > bestScore) {
        bestEntry = entry;
        bestScore = score;
      }
    }
    if (!bestEntry || bestScore < 12) return null;
    const satrec = satrecFromElements(bestEntry);
    if (!satrec || satrec.error !== 0) return null;
    return orbitTrackFromRecord(bestEntry.name, satrec);
  }

  /**
   * Return the current propagated position and one-orbit path for a catalog satellite.
   * @param {string|number} query NORAD id or mission/payload name.
   * @param {{launchTime?: string|null}} [options] Optional launch epoch used to reject namesakes from another launch year.
   * @returns {{noradId:number,name:string,current:object,periodSec:number,orbitPath:Array<{x:number,y:number,z:number}>,positionAt:function(Date):object|null}|null}
   */

  function getSatelliteOrbitTrack(query, options = {}) {
    if (query === null || query === undefined || !layerState._catalog?.size)
      return null;
    const q = String(query).trim().toLowerCase();
    let noradId = /^\d+$/.test(q) ? Number(q) : null;
    if (noradId === null || !layerState._catalog.has(noradId)) {
      noradId = null;
      const launchYear = Number.isFinite(Date.parse(options.launchTime))
        ? new Date(options.launchTime).getUTCFullYear()
        : null;
      let bestScore = 0;
      for (const [id, sat] of layerState._catalog) {
        const designatorYear = sat.launchYear ?? null;
        if (
          launchYear !== null &&
          designatorYear !== null &&
          designatorYear !== launchYear
        )
          continue;
        const score = scoreSatelliteNameMatch(q, sat.name);
        if (score > bestScore) {
          bestScore = score;
          noradId = id;
        }
      }
      if (bestScore < 12) noradId = null;
    }
    if (noradId === null) return null;
    const sat = layerState._catalog.get(noradId);
    return orbitTrackFromRecord(sat.name, sat.satrec);
  }
  return {
    parseTLE,
    propagatePosition,
    computeOrbitPath,
    computeOrbitChevrons,
    computeGroundTrack,
    getNextIssPass,
    getNextSatellitePass,
    resolveSatelliteForPass,
    scoreSatelliteNameMatch,
    tleLineLaunchYear,
    findSatelliteOrbitTrackInTle,
    getSatelliteOrbitTrack,
  };
}
