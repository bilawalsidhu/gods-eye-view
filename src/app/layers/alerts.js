import { createAlertsLayer } from '../../layers/alerts/index.js';
import { overlayHost } from './overlayHost.js';

// The property access itself throws when site data is blocked.
function browserStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Bind alerts to the same catalog instances used for rendering. */
export function createApplicationAlerts(services) {
  return createAlertsLayer({
    services,
    overlayHost,
    storage: browserStorage(),
  });
}
