import { createRiverGaugesLayer } from '../../layers/riverGauges/index.js';
import * as picking from '../../data/pickRegistry.js';
import { isPointerFree } from '../../data/inputOwnership.js';
import { openExternal, overlayHost } from './overlayHost.js';

/** Wire NOAA NWPS river gauges into the application catalog. */
export function createApplicationRiverGauges({ source }) {
  return createRiverGaugesLayer({
    source,
    overlayHost,
    picking,
    pointer: { isPointerFree },
    openExternal,
  });
}
