import { createUsTfrLayer } from '../../layers/usTfr/index.js';
import * as picking from '../../data/pickRegistry.js';
import { openContextCard } from '../../ui/contextCard.js';
import { overlayHost } from './overlayHost.js';

/** Wire US temporary flight restrictions into the application catalog. */
export function createApplicationUsTfr(options) {
  return createUsTfrLayer({
    overlayHost,
    openContextCard,
    picking,
    ...options,
  });
}
