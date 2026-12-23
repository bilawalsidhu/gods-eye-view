import { createPowerOutagesLayer } from '../../layers/powerOutages/index.js';
import { overlayHost } from './overlayHost.js';
/** Wire power outages to the application overlay host. */
export function createApplicationPowerOutages(options) {
  return createPowerOutagesLayer({ overlayHost, ...options });
}
