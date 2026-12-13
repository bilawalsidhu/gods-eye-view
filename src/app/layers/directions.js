/**
 * Directions over the application's shared scene owners; its cards go to the
 * world overlay.
 */
import * as credits from '../../data/dataCredits.js';
import * as render from '../../renderGovernor.js';
import * as sprites from '../../data/spriteOrder.js';
import * as picking from '../../data/pickRegistry.js';
import * as camera from '../../cameraVerbs.js';
import * as ground from '../../data/groundFloor.js';
import * as input from '../../data/inputOwnership.js';
import { worldClock } from '../../time/worldClock.js';
import { createDirectionsLayer } from '../../layers/directions/index.js';
import { overlayHost } from './overlayHost.js';

const directionsServices = Object.freeze({
  credits,
  render,
  sprites,
  picking,
  camera,
  ground,
  input,
  clock: worldClock,
});

/**
 * @param {object} options
 * @param {object} [options.overlayHost] Where its cards go; the application's
 *   world overlay by default.
 */
export function createApplicationDirections({
  source,
  overlayHost: host = overlayHost,
}) {
  return createDirectionsLayer({
    services: directionsServices,
    source,
    overlayHost: host,
  });
}
