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
});

export function createApplicationDirections({ source }) {
  return createDirectionsLayer({
    services: directionsServices,
    source,
    overlayHost,
  });
}
