import { cameraOf } from '../../render/rendererOf.js';
import { satelliteClassText } from '../../data/satelliteClass.js';
import {
  classifySatellite,
  cosparIdFromTleLine1,
  satelliteClassEnterable,
  satelliteOperator,
  satelliteOwner,
  tleEpochMs,
} from './classes.js';
import { vec } from '../../geo/vector.js';
import { ISS_COMPANION_COARSE_M, ISS_NORAD } from './policy.js';
import { pointInto } from './pointInto.js';
import { trackedStation } from './stationModels.js';

/** The layer id a satellite subject carries through Cockpit events and state. */
const SATELLITE_COCKPIT_LAYER_ID = 'satellites';

/**
 * While the Cockpit rides a satellite, every other orbit ring draws at this
 * fraction of its normal alpha, so the rings stay legible without competing
 * with the nadir picture.
 */
export const COCKPIT_ORBIT_DIM_FACTOR = 0.3;

/** The most sub-satellite points one ground-track request returns. */
export const GROUND_TRACK_MAX_POINTS = 512;

/**
 * Who and what a catalog entry is: class, COSPAR id, TLE, owner, operator.
 * Fixed for the entry's life, so it is worked out once and kept on it.
 * @param {number} noradId
 * @param {object} sat Catalog entry.
 */
function satelliteIdentity(noradId, sat) {
  if (sat.cockpitIdentity) return sat.cockpitIdentity;
  const satelliteClass =
    sat.satelliteClass ||
    classifySatellite({ noradId, name: sat.name, group: sat.group });
  const epochMs = tleEpochMs(sat.satrec);
  const identity = Object.freeze({
    satelliteClass,
    cosparId:
      sat.satcat?.cosparId || sat.cosparId || cosparIdFromTleLine1(sat.line1),
    // The epoch comes from the SGP4 record, so an OMM element set has one
    // too; the lines exist only for TLE text, and the TLE disclosure needs both.
    tle:
      epochMs !== null
        ? Object.freeze({
            line1: sat.line1 || null,
            line2: sat.line2 || null,
            epochMs,
          })
        : null,
    owner: freezeOwner(
      satelliteOwner({ ucs: sat.ucs, satcat: sat.satcat, satelliteClass }),
    ),
    operator: satelliteOperator({ ucs: sat.ucs, satelliteClass }),
    // src/layers/satellites/sensors.js entry, or null: the orbital view's sensor swath.
    sensor: sat.sensor ?? null,
  });
  sat.cockpitIdentity = identity;
  return identity;
}

function freezeOwner(owner) {
  return owner
    ? Object.freeze({
        countryCode: owner.countryCode ?? null,
        label: owner.label ?? null,
      })
    : null;
}

/**
 * Normalize the tracked satellite and its per-frame fix into Cockpit subject
 * info, in the shape every Cockpit subject kind shares.
 * @param {number} noradId NORAD catalog number.
 * @param {{name?: string, group?: string}|null} sat Catalog entry.
 * @param {{latitude: number, longitude: number, altitude: number,
 *   speedMps?: number|null, groundTrackDeg?: number|null, atMs?: number}|null}
 *   fix Per-frame SGP4 sample (orbits.js propagatePosition), at `atMs`.
 * @returns {object|null} Subject info, or null without a usable fix.
 */
export function satelliteCockpitInfo(noradId, sat, fix) {
  if (!sat || !fix) return null;
  const { latitude, longitude, altitude } = fix;
  if (![latitude, longitude, altitude].every(Number.isFinite)) return null;
  const isIss = noradId === ISS_NORAD;
  const identity = satelliteIdentity(noradId, sat);
  return {
    kind: 'satellite',
    layerId: SATELLITE_COCKPIT_LAYER_ID,
    id: String(noradId),
    noradId,
    name: sat.name?.trim() || `SAT-${noradId}`,
    // Localized at read time, as the vessel layer's type label is.
    classLabel: satelliteClassText(identity.satelliteClass, sat.group, {
      isIss,
      constellation: sat.constellation ?? null,
    }),
    latitude,
    longitude,
    altitudeM: altitude,
    // SGP4's TEME velocity: the inertial orbital speed, not ground speed.
    velocityMps: Number.isFinite(fix.speedMps) ? fix.speedMps : null,
    // The time the position is at (epoch ms), the satellites' world-clock
    // time; null when the sample does not say.
    atMs: Number.isFinite(fix.atMs) ? fix.atMs : null,
    // Degrees clockwise from north; null for a geostationary satellite.
    groundTrackDeg: Number.isFinite(fix.groundTrackDeg)
      ? fix.groundTrackDeg
      : null,
    // Earth-relative horizontal sub-satellite ground speed, m/s.
    groundSpeedMps: Number.isFinite(fix.groundSpeedMps)
      ? fix.groundSpeedMps
      : null,
    stale: false,
    // src/layers/satellites/classes.js: 'stations'|'imaging'|'telecom'|'starlink'|
    // 'probes'|'debris'|'classified'.
    satelliteClass: identity.satelliteClass,
    // Whether its class may be ridden in the orbital view (debris may not);
    // the Cockpit's entry gate reads it (entryAllowed).
    enterable: satelliteClassEnterable(identity.satelliteClass),
    // International designator, e.g. '1998-067A'.
    cosparId: identity.cosparId,
    tle: identity.tle,
    // { countryCode: ISO 3166-1 alpha-2 or null (organisations, joint
    // owners), label: English name } or null.
    owner: identity.owner,
    operator: identity.operator,
    sensor: identity.sensor,
  };
}

/**
 * The tracked satellite as a Cockpit orbital-view subject, and the hold that
 * hides its own marks while the Cockpit camera rides it.
 *
 * While held, the tracked dot is hidden (it would sit on the lens), as are
 * the point primitives of docked companions (they share the position within
 * 2 km) and the subject's orbit ring: a nadir camera on the ring sees its far
 * side, dimmed by the ring's depth-fail appearance, drawn straight across the
 * Earth's disk. The detection overlay skips the subject too. The tracked
 * card needs nothing here: its overlay source already hides in Cockpit mode.
 * Every other orbit ring is dimmed to COCKPIT_ORBIT_DIM_FACTOR of its alpha
 * while a subject is set; other satellites' points and labels stay as they
 * are. Scene clicks and the layer's Escape are ignored while held, so the
 * picture cannot untrack its own subject. Release restores exactly what the
 * hold hid or dimmed.
 */
export function createCockpitSubject({ state: layerState, parts }) {
  /** The station's dot and another's, read for the companions (`pointInto`). */
  const companionStationAt = vec();
  const companionAt = vec();
  /** The subject is held only while it is the tracked satellite. */
  function _cockpitHeld() {
    return (
      layerState._cockpitSubjectNorad !== null &&
      layerState._cockpitSubjectNorad === layerState._trackedNorad
    );
  }

  function _setPointShown(noradId, show) {
    // Released points go back to their class + Spotlight visibility.
    const visible =
      typeof parts.controls._pointVisible === 'function'
        ? parts.controls._pointVisible(noradId)
        : parts.controls._classVisible(noradId);
    parts.rendering._setPointShown(noradId, show && visible);
  }

  /**
   * Apply or release the hold. Idempotent, and cheap enough for the preRender
   * tick, which re-applies it while held so catalog rebuilds, enable and the
   * orbit toggle cannot re-show what the hold hides.
   * @returns {void}
   */
  function _syncCockpitSubjectVisuals() {
    const held = _cockpitHeld();
    const tracked = layerState._trackedNorad;

    if (held) {
      parts.rendering._setTrackedDotShown(false);
      layerState._cockpitHiddenDot = true;
    } else if (layerState._cockpitHiddenDot) {
      parts.rendering._setTrackedDotShown(true);
      layerState._cockpitHiddenDot = false;
    }

    const hiddenPoints = layerState._cockpitHiddenPoints;
    const companions = held ? layerState._dockedCompanions : new Set();
    for (const noradId of [...hiddenPoints]) {
      if (companions.has(noradId)) continue;
      hiddenPoints.delete(noradId);
      // The tracked point stays hidden: the tracked dot draws it.
      if (noradId !== tracked) _setPointShown(noradId, true);
    }
    // Re-applied every sync: a catalog rebuild replaces the points, and the
    // new ones arrive shown.
    for (const noradId of companions) {
      if (noradId === tracked) continue;
      hiddenPoints.add(noradId);
      _setPointShown(noradId, false);
    }
    if (held) parts.rendering._setPointShown(tracked, false);

    const hiddenPath = layerState._cockpitHiddenPath;
    if (hiddenPath !== null && (!held || hiddenPath !== tracked)) {
      const hasPath = layerState._orbitPaths.has(hiddenPath);
      if (hasPath)
        parts.rendering._setOrbitPathShown(
          hiddenPath,
          parts.controls.satelliteVisualsVisible(
            layerState._enabled,
            layerState._params.showOrbits,
          ),
        );
      layerState._cockpitHiddenPath = null;
    }
    if (held && layerState._orbitPaths.has(tracked)) {
      parts.rendering._setOrbitPathShown(tracked, false);
      layerState._cockpitHiddenPath = tracked;
    }

    // Every other ring is dimmed for the whole session and restored on
    // release; rebuilt rings arrive at full alpha and are dimmed again here.
    const subject = layerState._cockpitSubjectNorad;
    for (const noradId of layerState._orbitPaths.keys()) {
      const dim = subject !== null && noradId !== subject;
      parts.rendering._setOrbitPathAlpha(
        noradId,
        dim ? COCKPIT_ORBIT_DIM_FACTOR : 1,
      );
    }
  }

  const methods = {
    /**
     * Whether a satellite in the catalog can be ridden in the orbital view:
     * its class decides (debris never is). Asked before it is tracked, so a
     * card offers the orbital view only where entry would follow.
     * @param {string|number} noradId
     * @returns {boolean} False for a satellite the catalog does not hold.
     */
    cockpitEnterable(noradId) {
      const id = parts.tracking._normalizeTrackedNorad(noradId);
      const sat = id === null ? null : layerState._catalog.get(id);
      if (!sat) return false;
      // Read as satelliteIdentity reads it, without keeping it: the catalog's
      // records may still refine the class before the satellite is ridden.
      return satelliteClassEnterable(
        sat.cockpitIdentity?.satelliteClass ||
          sat.satelliteClass ||
          classifySatellite({ noradId: id, name: sat.name, group: sat.group }),
      );
    },

    /**
     * The tracked satellite as Cockpit subject info, from the same per-frame
     * SGP4 sample the dot and the follow camera use.
     * @returns {{kind: 'satellite', layerId: 'satellites', id: string,
     *   noradId: number, name: string, classLabel: string,
     *   latitude: number, longitude: number, altitudeM: number,
     *   velocityMps: number|null, stale: false,
     *   satelliteClass: 'stations'|'imaging'|'telecom'|'starlink'|'probes'|'debris'|'classified',
     *   cosparId: string|null,
     *   tle: {line1: string|null, line2: string|null, epochMs: number}|null,
     *   owner: {countryCode: string|null, label: string|null}|null,
     *   operator: string|null}|null} Null while the layer is off or nothing
     *   is tracked.
     */
    getCockpitSubject() {
      if (!layerState._enabled || layerState._trackedNorad === null)
        return null;
      const noradId = layerState._trackedNorad;
      // The frame's sample first: it reads the catalog, which would end the
      // entry read for the subject.
      const fix = parts.tracking._getTrackedFramePosition();
      return satelliteCockpitInfo(
        noradId,
        layerState._catalog.get(noradId),
        fix,
      );
    },

    /**
     * The tracked satellite's Earth-fixed position this frame: the per-frame
     * cache the dot and follow camera read, never a separate propagation.
     * @param {{x: number, y: number, z: number}} [result] Receives the
     *   position.
     * @param {{drawnFor: string|number, ground?: object}} [drawn] For a
     *   render overlay, read the dot already drawn for this NORAD id. The
     *   camera cache can already be prepared for the next frame. If supplied,
     *   ground receives lat, lon, altitudeM and headingDeg at the dot's epoch.
     * @returns {{x: number, y: number, z: number}|null} Null while the layer is off, nothing
     *   is tracked or no sample has propagated.
     */
    getCockpitPosition(result, drawn) {
      if (!layerState._enabled || layerState._trackedNorad === null)
        return null;
      let position;
      if (drawn) {
        if (Number(drawn.drawnFor) !== layerState._trackedNorad) return null;
        position = parts.rendering._trackedDrawnPosition(drawn.ground);
        if (!position) return null;
      } else {
        if (!parts.tracking._getTrackedFramePosition()) return null;
        layerState._trackedCameraReadFrame =
          parts.rendering._drawnFrameNumber();
        position = layerState._trackedFrameCartesian;
      }
      const { x, y, z } = position;
      const out = result ?? {};
      out.x = x;
      out.y = y;
      out.z = z;
      return out;
    },

    /**
     * The tracked satellite's ground track: its sub-satellite points from
     * `fromMs` to `toMs` every `stepMs`, propagated as the dot is (SGP4, so
     * the Earth turning under the orbit is in it). The Cockpit draws the
     * imaging sensor's Swath and Reach along it. At most
     * GROUND_TRACK_MAX_POINTS; a time SGP4 cannot propagate (a decayed
     * orbit) is left out, so the points may be fewer than the steps, and
     * each carries its time to show where.
     * @param {{fromMs: number, toMs: number, stepMs: number}} window Epoch ms.
     * @returns {Array<{latitude: number, longitude: number, atMs: number}>|null}
     *   Null while the layer is off, nothing is tracked or the window is not
     *   a range.
     */
    getCockpitGroundTrack({ fromMs, toMs, stepMs } = {}) {
      if (!layerState._enabled || layerState._trackedNorad === null)
        return null;
      const sat = layerState._catalog.get(layerState._trackedNorad);
      if (!sat?.satrec) return null;
      if (
        ![fromMs, toMs, stepMs].every(Number.isFinite) ||
        stepMs <= 0 ||
        toMs < fromMs
      )
        return null;
      const count = Math.min(
        GROUND_TRACK_MAX_POINTS,
        Math.floor((toMs - fromMs) / stepMs) + 1,
      );
      const points = [];
      for (let i = 0; i < count; i += 1) {
        const atMs = fromMs + i * stepMs;
        const pos = parts.orbits.propagatePosition(sat.satrec, new Date(atMs));
        if (
          pos &&
          Number.isFinite(pos.latitude) &&
          Number.isFinite(pos.longitude)
        )
          points.push({
            latitude: pos.latitude,
            longitude: pos.longitude,
            atMs,
          });
      }
      return points;
    },

    /**
     * Where the Cockpit camera sits and looks when the subject is a
     * station: a view from a point on its model (issMounts.js,
     * tiangongMounts.js) in place of the straight-down picture. Each station
     * offers several (on the ISS from Nauka, from Zarya, from a docked
     * vehicle), whichever of its entries is ridden.
     * @param {string|null} [key] The view asked for; the first on offer when
     *   it is not given or not on offer.
     * @returns {{position: object, direction: object, up: object,
     *   right: object, key: string, label: string,
     *   views: Array<{key: string, label: string}>}|null} Earth-fixed
     *   `{x, y, z}` vectors, the view shown and the views on offer; null for
     *   any other satellite, outside the Cockpit, or until the model has
     *   loaded.
     */
    getCockpitMount(key = null) {
      if (!_cockpitHeld()) return null;
      // The station the subject belongs to; until its model has loaded it
      // answers null, and the Cockpit keeps the nadir picture.
      return (
        trackedStation(layerState, parts)?.model?._cockpitMount?.(key) ?? null
      );
    },

    /**
     * Entries sharing a ridden station's place, left out of Next and Closest.
     * Drawn points shortlist candidates within the station model's coarse reach.
     * Tracking compares both orbits at one instant to confirm a companion.
     * @returns {Array<number>} Empty outside the Cockpit or off a station.
     */
    getCockpitCompanions() {
      if (!_cockpitHeld()) return [];
      const station = trackedStation(layerState, parts);
      if (!station) return [];
      const ids = new Set(layerState._dockedCompanions);
      // Its own copies: the station's position is kept while every other
      // dot is read.
      const at = companionStationAt;
      if (pointInto(parts.rendering, station.norad, at)) {
        ids.add(station.norad);
        const reachSq = ISS_COMPANION_COARSE_M ** 2;
        const p = companionAt;
        for (const noradId of layerState._points.keys()) {
          if (noradId === station.norad) continue;
          if (!pointInto(parts.rendering, noradId, p)) continue;
          const dx = p.x - at.x;
          const dy = p.y - at.y;
          const dz = p.z - at.z;
          if (
            dx * dx + dy * dy + dz * dz <= reachSq &&
            parts.tracking._dockedToStation(noradId) === station.norad
          )
            ids.add(noradId);
        }
      }
      ids.delete(layerState._trackedNorad);
      return [...ids];
    },

    /**
     * Mark the satellite whose position the Cockpit camera occupies, or
     * release it. The hold applies while that satellite is tracked.
     * @param {string|number|null} noradId Subject NORAD id, or null to release.
     * @returns {boolean} Always true.
     */
    setCockpitSubject(noradId) {
      const next =
        noradId === null || noradId === undefined
          ? null
          : parts.tracking._normalizeTrackedNorad(noradId);
      if (layerState._cockpitSubjectNorad === next) return true;
      layerState._cockpitSubjectNorad = next;
      _syncCockpitSubjectVisuals();
      return true;
    },

    /**
     * Put the follow camera back on the tracked satellite after the Cockpit
     * released it, without re-tracking (no new selection or context events).
     * @param {string|number} noradId The satellite the Cockpit rode.
     * @returns {boolean} True when that satellite is still tracked and the
     *   follow camera was restored.
     */
    refocusTrackedById(noradId) {
      const id = parts.tracking._normalizeTrackedNorad(noradId);
      const viewer = layerState._viewer;
      if (
        id === null ||
        id !== layerState._trackedNorad ||
        !viewer ||
        !layerState._followTarget
      )
        return false;
      const camera = cameraOf(viewer);
      camera.cancelFlight();
      camera.follow(layerState._followTarget);
      return true;
    },
  };

  return { _cockpitHeld, _syncCockpitSubjectVisuals, methods };
}
