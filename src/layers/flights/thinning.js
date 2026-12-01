import { BAND_LEVEL, thinAircraft } from '../../data/aircraftThinning.js';
import {
  AIRCRAFT_CATEGORIES,
  aircraftCategory,
} from '../../data/aircraftClass.js';
import { isEmergency } from '../../data/aircraftEmergency.js';
import { horizonFrom } from '../../geo/horizon.js';
import { poseMoved, toDegrees, vec } from '../../geo/vector.js';
import { findCamera } from '../../render/rendererOf.js';
import { keptForTracking } from './categories.js';
import {
  THIN_ALL_BELOW_M,
  THIN_FAR_FROM_M,
  THIN_HIDDEN_CATEGORIES,
  THIN_HIDDEN_CLASSES,
  THIN_LEVEL_MARGIN,
  THIN_MOVED_FRACTION,
  THIN_MOVING_MS,
  THIN_PER_CELL,
  THIN_SQUARE_PER_HEIGHT,
  THIN_STILL_MS,
  THIN_TURNED_COS,
} from './policy.js';

/**
 * Hide crowded Flights icons through the thinned mask, which works like
 * `unseen`. Two zoom modes: below THIN_ALL_BELOW_M of camera height every
 * aircraft draws; from THIN_FAR_FROM_M the fleet is thinned on a ground grid
 * whose squares grow with the camera's height in nested steps
 * (`data/aircraftThinning.js`). Tracked and pending tracking contacts,
 * emergencies and modelled contacts are pinned (`_pinned`) and always draw.
 * Cockpit shows the whole fleet. `refresh` runs right after a snapshot, and
 * `tick` repeats it at THIN_MOVING_MS or THIN_STILL_MS.
 */
export function createThinning({
  flightState,
  parts,
  cameraPose = () =>
    flightState._viewer ? findCamera(flightState._viewer)?.pose() : null,
}) {
  let far = false;
  let level = null;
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

  /** Whether the camera is high enough to thin, held across the gap between
   *  THIN_ALL_BELOW_M and THIN_FAR_FROM_M. */
  function _far(pose) {
    const height = pose.height;
    if (!Number.isFinite(height)) return far;
    far = far ? height > THIN_ALL_BELOW_M : height >= THIN_FAR_FROM_M;
    return far;
  }

  /** The grid's level for a camera height: the nearest step to
   *  THIN_SQUARE_PER_HEIGHT of it, kept until the height is THIN_LEVEL_MARGIN
   *  past the step's middle. */
  function _level(height) {
    const exact = Math.log2(height * THIN_SQUARE_PER_HEIGHT);
    if (level === null || Math.abs(exact - level) > 0.5 + THIN_LEVEL_MARGIN)
      level = Math.round(exact);
    return Math.min(BAND_LEVEL, level);
  }

  /** Draw every icon again. */
  function _unthinAll() {
    const icons = flightState._icons;
    if (icons) for (const id of icons.idList()) icons.setThinned(id, false);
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
    if (!_far(pose) || flightState._cockpitContactMode) {
      _unthinAll();
      return;
    }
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
      // mask until they come into view.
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
        airborne: meta?.onGround !== true,
        pinned: _pinned(id, meta),
        smallType: _yields(id, meta, largerShown),
      });
    }
    const hidden = thinAircraft(contacts, {
      perCell: THIN_PER_CELL,
      level: _level(pose.height),
    });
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
