import { thinAircraft } from '../../data/aircraftThinning.js';
import {
  AIRCRAFT_CATEGORIES,
  aircraftCategory,
} from '../../data/aircraftClass.js';
import { isEmergency } from '../../data/aircraftEmergency.js';
import { horizonFrom } from '../../geo/horizon.js';
import { distance, poseMoved, vec } from '../../geo/vector.js';
import { canvasOf, findCamera, findQuery } from '../../render/rendererOf.js';
import { keptForTracking } from './categories.js';
import {
  THIN_ALL_BELOW_M,
  THIN_HIDDEN_CATEGORIES,
  THIN_HIDDEN_CLASSES,
  THIN_MOVED_FRACTION,
  THIN_MOVING_MS,
  THIN_OVERLAP,
  THIN_SHRINK_FROM_M,
  THIN_SHRINK_MIN,
  THIN_SHRINK_POWER,
  THIN_SHRINK_STEPS,
  THIN_SMALL_TYPES_BACK_M,
  THIN_SMALL_TYPES_FROM_M,
  THIN_STILL_MS,
  THIN_TURNED_COS,
} from './policy.js';

/**
 * Hide crowded Flights icons through the thinned mask, which works like
 * `unseen`: an icon goes only when it would overlap on screen one ranked
 * before it (`data/aircraftThinning.js`). From THIN_SMALL_TYPES_FROM_M
 * of camera height the small types are left out everywhere; below
 * THIN_ALL_BELOW_M nothing is thinned. Tracked and pending tracking contacts,
 * emergencies and modelled contacts are pinned (`_pinned`) and always draw.
 * Cockpit shows the whole fleet. `refresh` runs right after a snapshot, and
 * `tick` repeats it at THIN_MOVING_MS or THIN_STILL_MS.
 */
export function createThinning({
  flightState,
  services,
  parts,
  cameraPose = () =>
    flightState._viewer ? findCamera(flightState._viewer)?.pose() : null,
  project = (position) =>
    findQuery(flightState._viewer)?.project(position) ?? null,
  viewSize = () => {
    const canvas = canvasOf(flightState._viewer);
    return {
      width: canvas?.clientWidth ?? 0,
      height: canvas?.clientHeight ?? 0,
    };
  },
}) {
  const scaleAt = services?.focus?.nearFarScalarValueAtDistance ?? (() => 1);
  let high = false;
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

  /** Whether the camera is high enough to leave the small types out, held
   *  across the gap between THIN_SMALL_TYPES_BACK_M and FROM_M. */
  function _high(height) {
    if (!Number.isFinite(height)) return high;
    high = high
      ? height > THIN_SMALL_TYPES_BACK_M
      : height >= THIN_SMALL_TYPES_FROM_M;
    return high;
  }

  /**
   * The zoomed-out shrink for a camera height, in THIN_SHRINK_STEPS steps per
   * halving; when it changes every icon is written again with it.
   * @param {number} height
   */
  function _shrink(height) {
    const exact = Number.isFinite(height)
      ? Math.max(
          THIN_SHRINK_MIN,
          Math.min(1, (THIN_SHRINK_FROM_M / height) ** THIN_SHRINK_POWER),
        )
      : 1;
    const stepped = Math.max(
      THIN_SHRINK_MIN,
      2 **
        (Math.round(Math.log2(exact) * THIN_SHRINK_STEPS) / THIN_SHRINK_STEPS),
    );
    if (stepped === (flightState._zoomIconScale ?? 1)) return;
    flightState._zoomIconScale = stepped;
    const icons = flightState._icons;
    if (icons)
      for (const id of icons.idList()) parts.icons._applyIconPresentation(id);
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
    _shrink(flightState._cockpitContactMode ? NaN : pose.height);
    const smallTypesOut = _high(pose.height);
    if (!(pose.height >= THIN_ALL_BELOW_M) || flightState._cockpitContactMode) {
      _unthinAll();
      return;
    }
    const { width, height } = viewSize();
    if (!(width > 0 && height > 0)) {
      lastMs = -Infinity;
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
      smallTypesOut &&
      !(filter?.airlines.length > 0 || filter?.types.length > 0) &&
      AIRCRAFT_CATEGORIES.some(
        (category) =>
          category !== 'other' &&
          !THIN_HIDDEN_CATEGORIES.has(category) &&
          shownCategory(category),
      );
    const contacts = [];
    for (const id of icons.idList()) {
      // Contacts off screen, beyond the horizon or unseen at the display time
      // keep their mask until they come into view.
      if (icons.unseen(id)) continue;
      const position = icons.position(id, t, scratch);
      if (!position) {
        icons.setThinned(id, false);
        continue;
      }
      if (!parts.icons._aboveHorizon(position, horizon)) continue;
      const screen = project(position);
      if (
        !screen ||
        !(
          screen.x >= 0 &&
          screen.x <= width &&
          screen.y >= 0 &&
          screen.y <= height
        )
      )
        continue;
      const meta = data.get(id);
      const item = icons.item(id);
      const sizePx =
        Math.max(item?.size?.[0] ?? 20, item?.size?.[1] ?? 20) *
        (item?.scale ?? 1) *
        scaleAt(item?.scaleByDistance, distance(pose.position, position));
      contacts.push({
        id,
        x: screen.x,
        y: screen.y,
        sizePx,
        airborne: meta?.onGround !== true,
        pinned: _pinned(id, meta),
        smallType: _yields(id, meta, largerShown),
      });
    }
    const hidden = thinAircraft(contacts, { overlap: THIN_OVERLAP });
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
