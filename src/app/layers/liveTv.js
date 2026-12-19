import { createLiveTvLayer } from '../../layers/liveTv/index.js';
import * as overlays from '../../overlays/worldOverlay.js';

/** Construct the Live TV layer with the shared globe-overlay service. */
export function createApplicationLiveTv({ source }) {
  return createLiveTvLayer({ source, services: { overlays } });
}
