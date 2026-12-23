import { createFloodGaugesLayer } from '../../layers/floodGauges/index.js';
import { overlayHost } from './overlayHost.js';
/** Wire flood gauges to the application overlay host. */
export function createApplicationFloodGauges(options) {
  return createFloodGaugesLayer({ overlayHost, ...options });
}
