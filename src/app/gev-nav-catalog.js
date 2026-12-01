/**
 * GEV-NAV catalog: God's Eye View Navigation application.
 * Keeps the photorealistic globe, interface structure, and routing capabilities.
 * Removes all unnecessary layers for pure navigation routing.
 */

import { createApplicationCatalog } from './constructCatalog.js';
import { createScene } from './scene.js';
import { createControls } from './controls.js';
import { createData } from './data.js';
import { createTools } from './tools.js';

/**
 * Creates the GEV-NAV application focused on navigation routing.
 * Keeps: globe, structure, interface, directions routing.
 * Removes: flights, military, vessels, weather, satellites, and all other non-routing layers.
 */
export function createGEVNAVApplication({ signal, resolveAsset }) {
  // Source configuration for GEV-NAV: only what's needed for routing
  const sources = {
    // Core routing layer
    directions: null,        // Will be set by the caller or use default

    // Map/globe sources
    weather: null,
    'space-weather': null,
    'orbit-changes': null,
    'satellite-watch': null,
    'air-quality': null,
    'fire-perimeters': null,
    'gnss-integrity': null,
    'cell-towers': null,
    'osm-places': null,
    'iot-sensors': null,
    'netmon': null,
    'private-wifi': null,
    'device-sweep': null,
    's2-ghostmaps': null,
    'alpr': null,
    'face-privacy': null,
    'radio': null,
    'transit': null,
    'railway-stations': null,
    'bikeshare': null,
    'recent-imagery': null,

    // Specialized layers removed for GEV-NAV
    flights: null,
    military: null,
    vessels: null,
    satellites: null,
    launches: null,
    earthquakes: null,
    emscSeismic: null,
    conflictEvents: null,
    insider: null,
    globalDisasters: null,
    aiAgent: null,
    radiation: null,
    orbitChanges: null,
    satelliteWatch: null,
    cables: null,
    israeliTransport: null,
    installation: null,
    cablesLayer: null,
    firms: null,
    fishingEffort: null,

    // Direction/proxy sources (null means not active, defaults used)
    traffic: null,
  };

  // Build the catalog with only essential layers for navigation routing
  return createApplicationCatalog({
    signal,
    sources,
    resolveAsset,
    // GEV-NAV keeps only the globe and routing structure
    // All other layers omitted for a clean navigation experience
  });
}

/**
 * Creates a complete GEV-NAV application instance.
 * @param {{resolveAsset:Function}} options
 * @returns {Object} Application with start/destroy methods
 */
export function createGEVNAV({ resolveAsset }) {
  const signal = new AbortController().signal;

  const catalog = createGEVNAVApplication({ signal, resolveAsset });

  const scene = createScene({
    // Globe is preserved from God's Eye View
    // No additional layer-specific scene config needed for GEV-NAV
  });

  const controls = createControls({
    // Standard God's Eye View controls preserved
  });

  const data = createData({
    // Core data layer, globe data preserved
  });

  const tools = createTools({
    // Standard tools, adapted for navigation-focused UI
  });

  const app = createApplication({
    createScene,
    createControls,
    createData,
    createTools,
  });

  return app;
}