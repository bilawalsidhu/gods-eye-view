import { createSeaLevelLayer } from '../../layers/seaLevel/index.js';
import * as picking from '../../data/pickRegistry.js';
import { openExternal, overlayHost } from './overlayHost.js';
import { isPointerFree } from '../../data/inputOwnership.js';

/** Wire IOC sea level stations into the application catalog. */
export function createApplicationSeaLevel(options) {
  return createSeaLevelLayer({
    overlayHost,
    openExternal,
    picking,
    pointer: { isPointerFree },
    ...options,
  });
}
