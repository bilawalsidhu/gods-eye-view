import {
  createThinningState,
  thinAircraft,
} from '../../data/aircraftThinning.js';
import { isEmergency } from '../../data/aircraftEmergency.js';
import { metresPerPixelPerMetre } from '../../geo/viewCells.js';
import { horizonFrom, liftedForHorizonInto } from '../../geo/horizon.js';
import { distance, vec } from '../../geo/vector.js';
import { findCamera, rendererOf } from '../../render/rendererOf.js';
import {
  THIN_CELL_PX,
  THIN_HIDDEN_CATEGORIES,
  THIN_HIDDEN_CLASSES,
  THIN_LEVEL_MARGIN,
  THIN_MIN_CELL_M,
  THIN_MOVING_MS,
  THIN_PER_CELL,
  THIN_STILL_MS,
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
 * The size of a contact's square: `cellPerMetre` times its distance from
 * the eye, divided by how much the ground there is turned away from the eye,
 * so squares near the horizon, squashed on screen, are as large on screen as
 * those below the eye.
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
  return (cellPerMetre * range) / Math.max(1 / MAX_SLANT, facing);
}

/** The eye moved this fraction of its height, or turned: the camera moves. */
const MOVED_FRACTION = 0.002;
const TURNED_DOT = 0.999_999;

/**
 * The Flights layer's thinning: zoomed out, it leaves out the icons of a
 * crowded view (`data/aircraftThinning.js`) through the icon set's thinned
 * mask, which hides an icon from drawing, picking and counting as an icon
 * hidden for its model is. The tracked contact (and one about to be), an
 * emergency and a contact drawn as its model always show. Nothing is thinned
 * in the cockpit.
 *
 * `tick` runs from the fleet pass, every THIN_MOVING_MS while the camera
 * moves and every THIN_STILL_MS while it is still; `refresh` runs at once,
 * after a snapshot, so new contacts in view never draw unthinned.
 */
export function createThinning({
  flightState,
  parts,
  cameraPose = () =>
    flightState._viewer ? findCamera(flightState._viewer)?.pose() : null,
  viewHeightPx = () =>
    Number(rendererOf(flightState._viewer)?.canvas?.clientHeight) || 0,
}) {
  let state = createThinningState();
  let enabled = true;
  let lastMs = -Infinity;
  let lastEye = null;
  let lastDirection = null;
  const scratch = vec();
  const lifted = vec();

  function _pinned(icao24, meta) {
    return (
      icao24 === flightState._trackedIcao ||
      icao24 === flightState._pendingTrackingRestore?.id ||
      icao24 === flightState._restoreCandidate ||
      flightState._models.has(icao24) ||
      isEmergency(meta?.emergency)
    );
  }

  function _smallType(icao24, meta) {
    return (
      THIN_HIDDEN_CLASSES.has(meta?.klass) ||
      THIN_HIDDEN_CATEGORIES.has(parts.categories.categoryOf(icao24, meta))
    );
  }

  /** Whether the camera moved or turned since the last pass. */
  function _moved(pose) {
    if (!lastEye || !lastDirection) return true;
    const height = Math.max(1, Math.abs(pose.height ?? 0));
    if (distance(pose.position, lastEye) > height * MOVED_FRACTION) return true;
    const d = pose.direction;
    return (
      d.x * lastDirection.x + d.y * lastDirection.y + d.z * lastDirection.z <
      TURNED_DOT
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
    lastEye = { ...pose.position };
    lastDirection = pose.direction ? { ...pose.direction } : null;
    if (!enabled || flightState._cockpitContactMode) {
      _unthinAll();
      return;
    }
    const fovy = Number.isFinite(pose.fovy) ? pose.fovy : Math.PI / 3;
    const cellPerMetre =
      THIN_CELL_PX * metresPerPixelPerMetre(fovy, viewHeightPx());
    const t = parts.icons._displayMs();
    const data = flightState.records.data;
    // Contacts beyond the horizon are not drawn anyway: they keep what they
    // had until they rise over it, which halves a globe view's pass.
    const horizon = horizonFrom(pose.position);
    const contacts = [];
    for (const id of icons.idList()) {
      const position = icons.position(id, t, scratch);
      if (
        position &&
        !horizon.isPointVisible(liftedForHorizonInto(position, lifted))
      )
        continue;
      const meta = data.get(id);
      const lat = meta?.rawLat;
      const lon = meta?.rawLon;
      const placed = position && Number.isFinite(lat) && Number.isFinite(lon);
      contacts.push({
        id,
        lat,
        lon,
        cellM: placed ? groundCellM(pose.position, position, cellPerMetre) : 0,
        airborne: meta?.onGround !== true,
        altitudeM: meta?.renderAltitudeM,
        pinned: !placed || _pinned(id, meta),
        smallType: _smallType(id, meta),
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
    const wait = _moved(pose) ? THIN_MOVING_MS : THIN_STILL_MS;
    if (nowMs - lastMs >= wait) refresh(nowMs);
  }

  /**
   * Thin the view, or draw every icon (evidence and comparison).
   * @param {boolean} value
   */
  function setEnabled(value) {
    enabled = value !== false;
    if (!enabled) _unthinAll();
    else lastMs = -Infinity;
  }

  /** How many icons the layer holds and how many it leaves out now. */
  function stats() {
    const icons = flightState._icons;
    if (!icons) return { total: 0, thinned: 0 };
    let thinned = 0;
    for (const id of icons.idList()) if (icons.thinned(id)) thinned++;
    return { total: icons.count, thinned, enabled };
  }

  return { tick, refresh, setEnabled, stats };
}
