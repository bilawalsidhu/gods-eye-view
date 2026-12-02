/**
 * GEV NAV Standalone Application
 * God's Eye View Navigation — the standalone application on its own entry.
 *
 * There is no reduced navigation catalog here. `createApplicationCatalog`
 * constructs the whole layer registry from one fixed list, and the control
 * surface binds fourteen of those layers by id (`catalogControlServices`)
 * before startup, so a catalog trimmed to the globe and routing would fail to
 * start rather than run lean. This page therefore runs the same catalog as the
 * main entry, with QA registration off.
 */

import { createStandaloneApplication } from './application.js';

/**
 * Creates a GEV-NAV application instance on the shared standalone catalog.
 * @param {{googleApiKey, cesiumToken, signal, streetLevelProviders}} options
 * @returns {Object} Application with start/destroy methods
 */
export function createGEVNAVApplication({ googleApiKey, cesiumToken, signal, streetLevelProviders }) {
  return createStandaloneApplication({
    googleApiKey,
    cesiumToken,
    streetLevelProviders,
    allowQaRegistration: false,
  });
}

/**
 * Creates a complete GEV-NAV application with all components.
 * This is the main entry point for the GEV-NAV web application.
 * @param {{googleApiKey, cesiumToken}} env - Environment variables
 * @returns {Object} Complete GEV-NAV application
 */
export function createGEVNAV({ googleApiKey, cesiumToken }) {
  const signal = new AbortController().signal;

  const app = createGEVNAVApplication({ googleApiKey, cesiumToken, signal });

  // Subscribe to app state changes
  app.subscribe?.((state) => {
    if (state.status === 'ready') {
      // GEV-NAV is ready - globe and layers are active
    }
  });

  return app;
}
