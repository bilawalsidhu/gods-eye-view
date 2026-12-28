/**
 * Directions over the application's shared scene owners; its cards go to the
 * world overlay.
 */
import * as credits from '../../data/dataCredits.js';
import * as render from '../../renderGovernor.js';
import * as sprites from '../../data/spriteOrder.js';
import * as picking from '../../data/pickRegistry.js';
import * as camera from '../../cameraVerbs.js';
import { createGroundFloor } from '../../services/groundFloor.js';
import * as input from '../../data/inputOwnership.js';
import { createDirectionsLayer } from '../../layers/directions/index.js';
import { overlayHost } from './overlayHost.js';

const directionsServices = Object.freeze({
  credits,
  render,
  sprites,
  picking,
  camera,
  input,
});

/**
 * @param {object} options
 * @param {object} options.source Where its routes come from.
 * @param {object} options.surface The application's surface services, for the
 *   terrain heights its markers and dots stand on.
 * @param {object} [options.overlayHost] Where its cards go; the application's
 *   world overlay by default.
 */
export function createApplicationDirections({
  source,
  surface,
  overlayHost: host = overlayHost,
}) {
  if (!surface?.terrain) throw new TypeError('Directions requires terrain');
  // Terrain only, on a floor of its own: a dot keeps the height it was given,
  // and one read off the scene's 3D tiles would float once the map is switched.
  const ground = createGroundFloor({ terrain: surface.terrain });
  return createDirectionsLayer({
    services: { ...directionsServices, ground },
    source,
    overlayHost: host,
  });
}
