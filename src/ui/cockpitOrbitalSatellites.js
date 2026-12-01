/**
 * The satellites around the one the Cockpit's orbital view rides: the
 * nearest ones for the Live Signals rows, and riding one of them (or going
 * back to the one before) from its row. The view stays in orbit: the
 * satellites layer tracks the
 * new satellite, the Cockpit takes the camera straight back, any ground
 * focus ends, and the camera hops along the great circle to the new
 * satellite. Bound to the Cockpit controller like the orbital view itself.
 */
import { stopFollowing } from '../data/followed.js';
import { t } from '../i18n/index.js';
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
export function orbitalNearbySatellites(
  maxCount = ORBITAL_SATELLITES_MAX,
  excludeIds = [this.subjectId],
) {
  const layer = this.services?.satellitesLayer;
  if (typeof layer?.getNearestPositions !== 'function') return [];
  try {
    const from = layer.getCockpitPosition?.();
    if (!from) return [];
    return (
      layer.getNearestPositions(from, maxCount, {
        excludeIds: [...excludeIds, ...(layer.getCockpitCompanions?.() ?? [])],
        excludeClasses: ['debris'],
      }) || []
    );
  } catch {
    return [];
  }
}

/** Find the closest eligible satellite that this forward path has not visited. */
export function nextOrbitalSatellite() {
  if (!inOrbit(this) || this.orbital.hop || this.orbital.awaitingFrame)
    return null;
  // A station is one visit: every entry it has (modules, docked vehicles)
  // counts as visited while the visit that rode it is on the path. Previous
  // back out of the station drops that visit, and with it its entries.
  const state = this.orbital;
  if (!(state.companionsByVisit instanceof Map))
    state.companionsByVisit = new Map();
  const companions =
    this.services?.satellitesLayer?.getCockpitCompanions?.() ?? [];
  // Stored on the visit itself: a station view can move the ride to another
  // of its entries without a visit of its own.
  const path = visits(this);
  const visit = String(path[path.length - 1] ?? this.subjectId);
  const stored = state.companionsByVisit.get(visit) ?? new Set();
  if (companions.length)
    for (const id of [this.subjectId, ...companions]) stored.add(String(id));
  state.companionsByVisit.set(visit, stored);
  const excluded = [...path, this.subjectId];
  for (const id of path)
    excluded.push(...(state.companionsByVisit.get(String(id)) ?? []));
  return orbitalNearbySatellites.call(this, 1, excluded)[0] ?? null;
}

/**
 * The satellite ridden before this one in this orbital visit, or null.
 * @returns {number|string|null}
 */
export function previousOrbitalSatellite() {
  if (!inOrbit(this)) return null;
  const ridden = visits(this);
  return ridden.length > 1 ? ridden[ridden.length - 2] : null;
}

/**
 * Ride the satellite a Live Signals row names: back to the one ridden before
 * (its RETURN row), or on to another, remembered so RETURN can come back.
 * @param {number|string} noradId
 * @returns {boolean} True when the ridden satellite changed.
 */
export function rideOrbitalSatellite(noradId) {
  if (!inOrbit(this)) return false;
  const ridden = visits(this);
  const back = ridden.length > 1 ? ridden[ridden.length - 2] : null;
  if (back !== null && String(back) === String(noradId)) {
    if (!switchOrbitalSatellite.call(this, back)) {
      // It left the catalogue: forget it, so RETURN offers the one before.
      ridden.splice(ridden.length - 2, 1);
      this.refreshOrbitalSignals?.();
      return false;
    }
    ridden.pop();
  } else {
    if (!switchOrbitalSatellite.call(this, noradId)) return false;
    ridden.push(this.subjectId);
  }
  // The RETURN row follows the history just changed.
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
  // The rows measure from the camera's frame, still the old satellite's:
  // until the camera is on the new one, they list no sites or satellites.
  state.awaitingFrame = true;
  state.navigation = null;
  state.previousUp = null;
  state.place = undefined;
  state.placeTracker?.reset?.();
  this.lastHudUpdateMs = 0;
  this.lastContextUpdateMs = 0;
  this.dispatchCockpitModeChanged(true, info);
  // The new satellite's TRACK ACQUIRED replaces the old one, time and all.
  this.signalItems = this.signalItems.filter((item) => item.key !== 'track');
  this.signalSignatures.delete('track');
  this.pushCockpitSignal(
    'track',
    'track',
    t('TRACK ACQUIRED'),
    this.orbitalViewSignal(info),
  );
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
