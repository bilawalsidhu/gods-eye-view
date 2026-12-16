import { createMessageSignsLayer } from '../../layers/messageSigns/index.js';
import * as picking from '../../data/pickRegistry.js';
import { overlayHost } from './overlayHost.js';
import { isPointerFree } from '../../data/inputOwnership.js';
import { governorRequestRender } from '../../renderGovernor.js';

/** Wire the MnDOT Highway message signs layer into the application catalog. */
export function createApplicationMessageSigns({ surface, source }) {
  return createMessageSignsLayer({
    source,
    surface,
    overlayHost,
    picking,
    pointer: { isPointerFree },
    requestRender: () => governorRequestRender('message-signs'),
  });
}
