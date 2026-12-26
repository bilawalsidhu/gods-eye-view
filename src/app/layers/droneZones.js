import { createDroneZonesLayer } from '../../layers/droneZones/index.js';
import * as picking from '../../data/pickRegistry.js';
import { openContextCard } from '../../ui/contextCard.js';
import { overlayHost } from './overlayHost.js';

/** Wire the drone zones countries publish into the application catalog. */
export function createApplicationDroneZones(options) {
  return createDroneZonesLayer({
    overlayHost,
    openContextCard,
    picking,
    ...options,
  });
}
