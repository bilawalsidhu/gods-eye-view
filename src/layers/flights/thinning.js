import {
  createThinningState,
  thinAircraft,
} from '../../data/aircraftThinning.js';
import {
  AIRCRAFT_CATEGORIES,
  aircraftCategory,
} from '../../data/aircraftClass.js';
import { isEmergency } from '../../data/aircraftEmergency.js';
import { metresPerPixelPerMetre } from '../../geo/viewCells.js';
import { horizonFrom } from '../../geo/horizon.js';
import { poseMoved, toDegrees, vec } from '../../geo/vector.js';
import { canvasOf, findCamera } from '../../render/rendererOf.js';
import { keptForTracking } from './categories.js';
import {
  THIN_CELL_PX,
  THIN_HIDDEN_CATEGORIES,
  THIN_HIDDEN_CLASSES,
  THIN_LEVEL_MARGIN,
  THIN_MIN_CELL_M,
  THIN_MOVED_FRACTION,
  THIN_MOVING_MS,
  THIN_PER_CELL,
  THIN_STILL_MS,
  THIN_TURNED_COS,
  THIN_TYPE_HIDE_CELL_M,
} from './policy.js';

const OPTIONS = Object.freeze({
  perCell: THIN_PER_CELL,
  minCellM: THIN_MIN_CELL_M,
  typeHideCellM: THIN_TYPE_HIDE_CELL_M,
  levelMargin: THIN_LEVEL_MARGIN,
});

/** A square seen at a slant is at most this many times larger. */
const MAX_SLANT = 5;

/**
 * A contact's square scales with its distance from the eye, divided by how
 * squarely the ground faces the eye from above or below. Slanted squares
 * near the horizon grow by up to MAX_SLANT to cover the same screen width.
 * @param {{x: number, y: number, z: number}} eye
 * @param {{x: number, y: number, z: number}} position
 * @param {number} cellPerMetre Metres of square per metre of distance.
 * @returns {number}
 */
export function groundCellM(eye, position, cellPerMetre) {
  const dx = eye.x - position.x;
  const dy = eye.y - position.y;
  const dz = eye.z - position.z;
  const range = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const radius = Math.sqrt(
    position.x * position.x + position.y * position.y + position.z * position.z,
  );
  // The cosine between the ground's up (a sphere's, near enough) and the eye.
  const facing =
    range > 0 && radius > 0
      ? (dx * position.x + dy * position.y + dz * position.z) / (range * radius)
      : 1;
  return (cellPerMetre * range) / Math.max(1 / MAX_SLANT, Math.abs(facing));
}

/**
 * Hide crowded Flights icons through the thinned mask, which works like
 * `unseen`. Tracked and pending tracking contacts, emergencies and modelled
 * contacts are pinned (`_pinned`) and always draw.
 * Cockpit shows the whole fleet. `refresh` runs immediately after a snapshot
 * and `tick` repeats it at THIN_MOVING_MS or THIN_STILL_MS.
 */
export function createThinning({
  flightState,
  parts,
  cameraPose = () =>
    flightState._viewer ? findCamera(flightState._viewer)?.pose() : null,
  viewHeightPx = () => Number(canvasOf(flightState._viewer)?.clientHeight) || 0,
}) {
  let state = createThinningState();
  let lastMs = -Infinity;
  let lastPose = null;
  const scratch = vec();

  function _pinned(icao24, meta) {
    return (
      keptForTracking(flightState, icao24) ||
      flightState._models.has(icao24) ||
      isEmergency(meta?.emergency)
    );
  }

  /** Helicopters, light aircraft, ground vehicles and gliders (in Other) yield
   *  while Airliners, Regional or Business is shown and no airline or type
   *  filter is set. */
  function _yields(icao24, meta, largerShown) {
    if (!largerShown) return false;
    const klass = parts.categories.classOf(icao24, meta);
    return (
      THIN_HIDDEN_CLASSES.has(klass) ||
      THIN_HIDDEN_CATEGORIES.has(aircraftCategory(klass))
    );
  }

  /** Draw every icon again, and forget what was shown. */
  function _unthinAll() {
    const icons = flightState._icons;
    if (icons) for (const id of icons.idList()) icons.setThinned(id, false);
    state = createThinningState();
  }

  /**
   * Thin the fleet now.
   * @param {number} nowMs
   */
  function refresh(nowMs = Date.now()) {
    const icons = flightState._icons;
    const pose = cameraPose();
    if (!icons || !pose?.position) return;
    lastMs = nowMs;
    lastPose = pose;
    if (flightState._cockpitContactMode) {
      _unthinAll();
      return;
    }
    const heightPx = viewHeightPx();
    if (!(heightPx > 0)) {
      lastMs = -Infinity;
      return;
    }
    const fovy = Number.isFinite(pose.fovy) ? pose.fovy : Math.PI / 3;
    const cellPerMetre = THIN_CELL_PX * metresPerPixelPerMetre(fovy, heightPx);
    const t = parts.icons._displayMs();
    const data = flightState.records.data;
    const horizon = horizonFrom(pose.position);
    const shownCategory = (category) =>
      flightState._categories[category] !== false;
    // What an airline or type filter lets through is not left out by type,
    // so a filter for one light type draws it zoomed out.
    const filter = flightState._flightFilter;
    const largerShown =
      !(filter?.airlines.length > 0 || filter?.types.length > 0) &&
      AIRCRAFT_CATEGORIES.some(
        (category) =>
          category !== 'other' &&
          !THIN_HIDDEN_CATEGORIES.has(category) &&
          shownCategory(category),
      );
    const contacts = [];
    for (const id of icons.idList()) {
      // Contacts beyond the horizon or unseen at the display time keep their
      // mask but leave the selection, so they rejoin as newcomers.
      if (icons.unseen(id)) continue;
      const position = icons.position(id, t, scratch);
      if (!position) {
        contacts.push({ id, pinned: true });
        continue;
      }
      if (!parts.icons._aboveHorizon(position, horizon)) continue;
      const meta = data.get(id);
      // Geocentric coordinates key the drawn position to a ground-fixed square.
      contacts.push({
        id,
        lat: toDegrees(
          Math.atan2(position.z, Math.hypot(position.x, position.y)),
        ),
        lon: toDegrees(Math.atan2(position.y, position.x)),
        cellM: groundCellM(pose.position, position, cellPerMetre),
        airborne: meta?.onGround !== true,
        altitudeM:
          meta?.renderAltitudeInvented === true ? NaN : meta?.renderAltitudeM,
        pinned: _pinned(id, meta),
        smallType: _yields(id, meta, largerShown),
      });
    }
    const hidden = thinAircraft(contacts, state, OPTIONS);
    for (const contact of contacts)
      icons.setThinned(contact.id, hidden.has(contact.id));
  }

  /**
   * From the fleet pass: thin the fleet again when it is time.
   * @param {number} nowMs
   */
  function tick(nowMs = Date.now()) {
    const pose = cameraPose();
    if (!pose?.position) return;
    const wait = poseMoved(lastPose, pose, THIN_MOVED_FRACTION, THIN_TURNED_COS)
      ? THIN_MOVING_MS
      : THIN_STILL_MS;
    if (nowMs - lastMs >= wait) refresh(nowMs);
  }

  return { tick, refresh };
}
