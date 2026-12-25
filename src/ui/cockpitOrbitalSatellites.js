/**
 * The orbital panel's Previous, Next and Closest controls and their rides.
 * The satellites layer tracks the new satellite, the Cockpit reclaims the
 * camera, ends any ground focus and hops along the great circle to it.
 */
import { stopFollowing } from '../data/followed.js';
import { replaceTrackSignal } from './cockpitSignals.js';
import { formatCockpitDistance } from './cockpitPresentation.js';
import { zoomTransitionProgress } from '../cockpitOrbital.js';
import {
  ORBITAL_HOP_MS,
  ORBITAL_SATELLITES_MAX,
  hopPosition,
} from '../cockpitOrbitalSatellites.js';
import { prefersReducedMotion } from '../reducedMotion.js';

function inOrbit(controller) {
  return (
    controller.active &&
    !controller.destroyed &&
    controller.subjectKind === 'satellite' &&
    Boolean(controller.orbital)
  );
}

/** The satellites ridden in this orbital visit, oldest first. */
function visits(controller) {
  const state = controller.orbital;
  if (!Array.isArray(state.visits)) state.visits = [];
  const current = controller.subjectId;
  if (current !== null && current !== undefined && !state.visits.length)
    state.visits.push(current);
  return state.visits;
}

/**
 * The satellites nearest the ridden one, nearest first (debris left out):
 * the layer's bounded nearest query, measured from the satellite itself
 * (not the camera, which may still be hopping to it). The entries sharing
 * its place (a station's modules and docked vehicles) are left out too.
 * @returns {Array<object>} As the layer's `getNearestPositions`.
 */
function orbitalNearbySatellites(maxCount, excludeIds, companions) {
  const layer = this.services?.satellitesLayer;
  if (typeof layer?.getNearestPositions !== 'function') return [];
  try {
    const from = layer.getCockpitPosition?.();
    if (!from) return [];
    return (
      layer.getNearestPositions(from, maxCount, {
        excludeIds: [...excludeIds, ...companions],
        excludeClasses: ['debris'],
      }) || []
    );
  } catch {
    return [];
  }
}

/**
 * The closest eligible satellite this forward path has not visited. Called
 * only in orbit, once the hop has settled. A station is one visit: every
 * entry it has (modules, docked vehicles) counts as visited while the
 * visit that rode it is on the path; Previous out of the station drops
 * that visit, and with it its entries. They are kept per visit, so two
 * visits of one station keep their own.
 */
function nextOrbitalSatellite(companions) {
  const state = this.orbital;
  state.visitCompanions ??= [];
  // Stored on the visit itself: a station view can move the ride to another
  // of its entries without a visit of its own.
  const path = visits(this);
  const stored = (state.visitCompanions[path.length - 1] ??= new Set());
  if (companions.length)
    for (const id of [this.subjectId, ...companions]) stored.add(String(id));
  const excluded = [...path, this.subjectId];
  for (const set of state.visitCompanions) if (set) excluded.push(...set);
  return orbitalNearbySatellites.call(this, 1, excluded, companions)[0] ?? null;
}

/**
 * The satellite ridden before this one in this orbital visit, or null.
 * @returns {number|string|null}
 */
function previousOrbitalSatellite() {
  if (!inOrbit(this)) return null;
  const ridden = visits(this);
  return ridden.length > 1 ? ridden[ridden.length - 2] : null;
}

function forgetVisit(controller, index) {
  controller.orbital.visitCompanions?.splice(index, 1);
}

/**
 * Ride the previous satellite or remember a new Next or Closest ride.
 * @param {number|string} noradId
 * @returns {boolean} True when the ridden satellite changed.
 */
export function rideOrbitalSatellite(noradId) {
  if (!inOrbit(this)) return false;
  const ridden = visits(this);
  const back = ridden.length > 1 ? ridden[ridden.length - 2] : null;
  if (back !== null && String(back) === String(noradId)) {
    if (!switchOrbitalSatellite.call(this, back)) {
      // It left the catalogue: forget it, so Previous offers the one before.
      const at = ridden.length - 2;
      ridden.splice(at, 1);
      forgetVisit(this, at);
      this.refreshOrbitalSignals?.();
      return false;
    }
    forgetVisit(this, ridden.length - 1);
    ridden.pop();
  } else {
    if (!switchOrbitalSatellite.call(this, noradId)) return false;
    ridden.push(this.subjectId);
  }
  // The panel's Previous and Next follow the history just changed.
  this.refreshOrbitalSignals?.();
  return true;
}

/**
 * Ride another satellite without leaving orbit. The satellites layer tracks
 * it (as a click on its point would); the Cockpit takes the camera back at
 * once, ends any ground focus with the view back at nadir, and starts the
 * hop from where the camera is.
 * @param {number|string} noradId
 * @returns {boolean} True when the ridden satellite changed.
 */
export function switchOrbitalSatellite(noradId) {
  if (!inOrbit(this)) return false;
  if (String(noradId) === String(this.subjectId)) return false;
  const layer = this.services?.satellitesLayer;
  const state = this.orbital;
  const from = state.focusFrame?.position ?? null;
  let tracked = false;
  try {
    tracked = Boolean(layer?.trackById?.(noradId, { origin: 'user' }));
  } catch {
    tracked = false;
  }
  // Tracking hands the camera to the follow; the orbital view keeps it.
  stopFollowing(this.viewer);
  const info = tracked ? this.readSatelliteInfo() : null;
  if (!info || String(info.noradId) !== String(noradId)) {
    // Nothing changed hands, or the layer could not take it: the view ends
    // on the next frame rather than ride something it did not ask for.
    return false;
  }
  layer.setCockpitSubject?.(info.noradId);
  this.subjectId = info.noradId;
  state.focus = null;
  state.focusReleasing = !prefersReducedMotion(globalThis);
  state.lookTarget = { yawDeg: 0, pitchDeg: 0 };
  if (!state.focusReleasing) state.lookView = { yawDeg: 0, pitchDeg: 0 };
  state.hop =
    from && !prefersReducedMotion(globalThis)
      ? { from: { ...from }, startMs: performance.now() }
      : null;
  // Site rows, Next and Closest wait for the camera's frame to reach the new satellite.
  state.awaitingFrame = true;
  state.navigation = {
    previous: null,
    next: null,
    closest: [],
    pending: true,
  };
  state.previousUp = null;
  state.place = undefined;
  state.placeTracker?.reset?.();
  if (state.geo) {
    state.geo.landfall = null;
    state.geo.landfallAt = null;
    state.geo.landfallAtMs = -Infinity;
  }
  this.lastHudUpdateMs = 0;
  this.lastContextUpdateMs = 0;
  this.dispatchCockpitModeChanged(true, info);
  replaceTrackSignal.call(this, this.orbitalViewSignal(info));
  this.updateOrbitalHud(info);
  this.refreshOrbitalSignals?.();
  return true;
}

/**
 * Where the camera is this frame: on the satellite, or part-way along a hop
 * to it, eased like a zoom step. The hop ends when it lands.
 * @param {object} state The orbital session.
 * @param {{x: number, y: number, z: number}} position The ridden
 *   satellite this frame (ECEF).
 * @param {number} nowMs
 * @returns {{x: number, y: number, z: number}}
 */
export function orbitalEyePosition(state, position, nowMs) {
  const hop = state.hop;
  if (!hop) return position;
  const progress = zoomTransitionProgress(nowMs - hop.startMs, {
    durationMs: ORBITAL_HOP_MS,
  });
  if (progress >= 1) {
    state.hop = null;
    return position;
  }
  const eye = hopPosition(hop.from, position, progress);
  if (!eye) {
    state.hop = null;
    return position;
  }
  return { x: eye.x, y: eye.y, z: eye.z };
}

/** Remember satellite names for the orbital panel's navigation titles. */
function rememberSatelliteNames(info, nearby) {
  const state = this.orbital;
  state.satelliteNames ??= new Map();
  state.satelliteNames.set(String(info.noradId), info.name);
  for (const satellite of nearby)
    state.satelliteNames.set(
      String(satellite.id),
      String(satellite.label ?? satellite.id),
    );
}

export function orbitalNavigation(info, { settled }) {
  const companions = settled
    ? (this.services?.satellitesLayer?.getCockpitCompanions?.() ?? [])
    : [];
  const nearby = settled
    ? orbitalNearbySatellites.call(
        this,
        ORBITAL_SATELLITES_MAX,
        [this.subjectId],
        companions,
      )
    : [];
  rememberSatelliteNames.call(this, info, nearby);
  const previousId = previousOrbitalSatellite.call(this);
  // Mid-hop there is no frame to measure Next from.
  const next = settled ? nextOrbitalSatellite.call(this, companions) : null;
  return {
    pending: !settled,
    previous:
      previousId === null
        ? null
        : {
            id: previousId,
            label:
              this.orbital.satelliteNames.get(String(previousId)) ??
              String(previousId),
          },
    next: next ? { id: next.id, label: next.label } : null,
    closest: nearby.slice(0, 3).map(({ id, label, distanceM }) => ({
      id,
      label,
      distance: formatCockpitDistance(distanceM),
    })),
  };
}
