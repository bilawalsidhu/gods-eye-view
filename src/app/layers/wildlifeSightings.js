import { createWildlifeSightingsLayer } from '../../layers/wildlifeSightings/index.js';
import * as picking from '../../data/pickRegistry.js';
import { overlayHost } from './overlayHost.js';
import * as sprites from '../../data/spriteOrder.js';
import * as render from '../../renderGovernor.js';
import * as context from '../../data/contextStore.js';
import * as focus from '../../worldFocus.js';
import {
  cockpitHoldsCamera,
  isPointerFree,
} from '../../data/inputOwnership.js';

/** Bind the wildlife layer to the application's scene and selection owners. */
export function createApplicationWildlifeSightings(options) {
  return createWildlifeSightingsLayer({
    overlayHost,
    picking,
    pointer: { isPointerFree: () => isPointerFree() && !cockpitHoldsCamera() },
    sprites,
    render,
    context,
    focus,
    ...options,
  });
}
