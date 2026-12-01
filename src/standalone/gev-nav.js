/**
 * GEV-NAV Standalone Application
 * God's Eye View Navigation - a navigation-focused application
 * Keeps: photorealistic globe, routing/directions, interface structure
 * Removes: all non-essential layers for pure navigation experience
 */

import { createStandaloneApplication } from './application.js';
import { createGEVNAVCatalog } from './gev-nav-catalog.js';
import { createStandaloneScene } from './scene.js';
import { createStandaloneControls } from './controls.js';
import { createStandaloneData } from './data.js';
import { createStandaloneTools } from './tools.js';

/**
 * Creates a GEV-NAV application instance focused on navigation routing.
 * @param {{googleApiKey, cesiumToken, signal, streetLevelProviders}} options
 * @returns {Object} Application with start/destroy methods
 */
export function createGEVNAVApplication({ googleApiKey, cesiumToken, signal, streetLevelProviders }) {
  // Create the GEV-NAV catalog with only navigation essential layers
  const catalog = createGEVNAVCatalog({
    googleApiKey,
    cesiumToken,
    signal,
    streetLevelProviders,
  });

  // Create the standalone application with GEV-NAV configuration
  const app = createStandaloneApplication({
    googleApiKey,
    cesiumToken,
    // GEV-NAV sources: only what's needed for navigation
    sources: {
      // Keep only directions for routing
      directions: null, // Will be set up in catalog
    },
    streetLevelProviders,
    // GEV-NAV keeps the globe and core structure but removes:
    // - flights layer
    // - military layer
    // - vessels layer  
    // - satellites layer
    // - weather layers
    // - all other specialized layers
    // Only directions/routing and core globe remain
    allowQaRegistration: false,
  });

  return app;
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
      // GEV-NAV is ready - globe and routing are active
    }
  });

  return app;
}