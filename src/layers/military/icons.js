import { createAircraftIcons as ownCreateAircraftIcons } from '../../data/aircraftIconLayer.js';
import {
  COCKPIT_CONTACT_SIZE_PX,
  COURSE_MAX_DPS,
  STALE_ALPHA,
  followsClock,
} from './policy.js';

/**
 * The military layer's contacts as one icon set (`createAircraftIcons`).
 * @param {object} context The layer's parts context.
 * @param {Function} [context.createAircraftIcons] Builds the layer's icon set
 *   (data/aircraftIconLayer.js's, by default), for a caller that keeps its own.
 * @param {object} [context.placed] Where the layer's aircraft are placed,
 *   handed to the icon set (layers/flights/placed.js's, by default).
 */
export function createIcons({
  flightState,
  services,
  parts,
  resolveAsset,
  createAircraftIcons = ownCreateAircraftIcons,
  placed,
}) {
  return createAircraftIcons({
    state: flightState,
    services,
    parts,
    resolveAsset,
    placed,
    layerId: 'military',
    displayDelay: flightState._displayDelay,
    followsClock: () => followsClock(flightState),
    staleAlpha: STALE_ALPHA,
    courseMaxDps: COURSE_MAX_DPS,
    cockpitContactSizePx: COCKPIT_CONTACT_SIZE_PX,
  });
}
