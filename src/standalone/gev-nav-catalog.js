/**
 * GEV-NAV Standalone Catalog
 * Creates a layer catalog optimized for navigation routing only.
 * Keeps: globe, directions/routing, core structure.
 * Removes all non-essential layers for a clean navigation experience.
 */

import { createStandaloneCatalog } from './catalog.js';
import { CITY_POIS } from '../cityPois.js';
import { createDirectionsSource } from '../layers/directions/source.js';
import { createApplicationDirectionsLayer } from '../data/directions.js';

/**
 * Creates a standalone catalog for GEV-NAV with only navigation essentials.
 * @param {{googleApiKey, cesiumToken, signal, streetLevelProviders}} options
 * @returns {Object} The layer catalog with navigation layers only
 */
export function createGEVNAVCatalog({ googleApiKey, cesiumToken, signal, streetLevelProviders }) {
  // Create place search with city POIs for navigation waypoints
  const placeSearch = {
    // Minimal place search for navigation start/end points
    async search(query) {
      // Use city POIs for navigation waypoint geocoding
      const presets = CITY_POIS;
      // Simple geocoding using city data
      const match = presets.find(p => 
        p.name.toLowerCase().includes(query.toLowerCase()) || 
        p.id.toString().includes(query)
      );
      return match || null;
    }
  };

  // Create directions source for routing
  const directionsSource = createDirectionsSource();

  // Create the directions layer for route navigation
  const directionsLayer = createApplicationDirectionsLayer({
    source: directionsSource,
  });

  // Build the catalog with only navigation essential layers
  const layers = [
    // Globe/earth layer - preserved for the photorealistic globe
    {
      id: 'earth',
      // The globe is Cesium's default; no separate layer needed
    },
    // Directions/routing layer - core navigation functionality
    directionsLayer,
    // Minimal street level for address-level navigation
    {
      id: 'street-level',
      // Use default street level if available
    }
  ];

  const metadata = [
    { id: 'earth', disposition: 'global' },
    { id: 'directions', disposition: 'routing' },
    { id: 'street-level', disposition: 'local' },
  ];

  return createStandaloneCatalog({
    sources: {
      // Only keep directions source, everything else is minimal
      directions: directionsSource,
    },
    streetLevelProviders,
    nepalBoundaryResolver: (signal) => null, // Simplified for GEV-NAV
    signal,
    surface: null, // Will be set by scene
  });
}