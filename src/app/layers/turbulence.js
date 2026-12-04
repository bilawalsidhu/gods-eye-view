import { createTurbulenceLayer } from '../../layers/turbulence/index.js';
import * as picking from '../../data/pickRegistry.js';
import { worldClock } from '../../time/worldClock.js';
import { overlayHost } from './overlayHost.js';

/** Wire NOAA AWC turbulence into the application catalog. */
export function createApplicationTurbulence(options) {
  return createTurbulenceLayer({
    overlayHost,
    picking,
    clock: worldClock,
    ...options,
  });
}
