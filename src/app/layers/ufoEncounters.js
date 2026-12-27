import { createUfoEncountersLayer } from '../../layers/ufoEncounters/index.js';
import * as picking from '../../data/pickRegistry.js';
import { openExternal } from './overlayHost.js';
import { isPointerFree } from '../../data/inputOwnership.js';

/** Wire the UFO115 Evidence Timeline encounters layer into the application catalog. */
export function createApplicationUfoEncounters(options) {
  return createUfoEncountersLayer({
    openExternal,
    picking,
    pointer: { isPointerFree },
    ...options,
  });
}
