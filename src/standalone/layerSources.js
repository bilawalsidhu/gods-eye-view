import { createDirectionsSource } from '../layers/directions/source.js';
import { createRecentImagerySource } from '../layers/recentImagery/source.js';
import { createOpenFreeMapSource } from '../sources/openFreeMap.js';
import {
  createFlightSource,
  createMilitarySource,
  createVesselSource,
} from '../sources/live/standalone.js';
import { createCctvSource } from '../layers/cctv/source.js';
import { createRadioSource } from '../layers/radio/source.js';
import { createTransitSource } from '../layers/transit/source.js';
import { createRailSource } from '../layers/rail/source.js';
import { createTrafficSource } from '../layers/traffic/source.js';
import { createBikeshareSource } from '../layers/bikeshare/source.js';
import { createInstallationSource } from '../layers/installations/source.js';
import { createTemperatureSource } from '../layers/temperature/source.js';
import { probeTileWithImage } from '../layers/temperature/probe.js';
import { createTemperatureSampler } from '../layers/temperature/sampler.js';
import { createSatelliteSource } from '../layers/satellites/source.js';
import { createLaunchSource } from '../layers/launches/source.js';
import { createAlprTileSource } from '../layers/alpr/source.js';
import { createWeatherSource } from '../layers/weather/source.js';
import { createCycloneSource } from '../layers/cyclones/source.js';
import { createWindSource } from '../layers/wind/source.js';
import { createFirmsSource } from '../layers/firms/source.js';
import { createGhostMapsSource } from '../layers/ghostMaps/source.js';
import { createNewsSource } from '../layers/news/source.js';
import { createShipwrecksSource } from '../layers/shipwrecks/source.js';
import { createMapillarySource } from '../layers/streetLevel/providers/mapillary/source.js';
import { createReferenceSources } from '../sources/reference.js';
import { createLocalAirQualityFieldSource } from '../layers/airQuality/fieldSource.js';
import { createAirQualitySpotModelSource } from '../layers/airQuality/spotModel.js';
export { createReferenceSources as createStandaloneReferenceSources } from '../sources/reference.js';

/**
 * Asks the browser to open a connection to `origin`, which the COG worker
 * reads cross-origin without credentials, through a preconnect link.
 * Reinsert the link on each call because browsers act on insertion and
 * close unused connections after a few seconds. Does nothing without a document.
 * @param {string} origin
 * @param {Document} [documentRef]
 */
export function preconnectOrigin(origin, documentRef = globalThis.document) {
  const head = documentRef?.head;
  if (!head || typeof documentRef.createElement !== 'function') return;
  head.querySelector?.(`link[rel="preconnect"][href="${origin}"]`)?.remove();
  const link = documentRef.createElement('link');
  link.rel = 'preconnect';
  link.href = origin;
  link.crossOrigin = 'anonymous';
  head.append(link);
}

/** Select standalone providers without starting their acquisition. */
export function createStandaloneLayerSources(
  overrides = {},
  { createMapTiles = createOpenFreeMapSource } = {},
) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))
    throw new TypeError('Source overrides must be an object');
  const trafficTiles = createMapTiles({
    selectDecoded: ({ roads }) => ({ roads }),
  });
  const installationTiles = createMapTiles({
    selectDecoded: ({ military }) => ({ military }),
  });
  const defaults = {
    ...createReferenceSources(),
    directions: createDirectionsSource(),
    'recent-imagery': createRecentImagerySource({
      // Opens the connection to the COG bucket while a Sentinel-2 search runs.
      preconnect: (origin) => preconnectOrigin(origin),
    }),
    flights: createFlightSource(),
    military: createMilitarySource(),
    vessels: createVesselSource({
      apiUrl: import.meta.env?.VITE_AIS_LIVE_API_URL || '/api/vessels',
      // Resolved against the document's address, which a panel host may
      // serve from its own scheme.
      origin: () => globalThis.document?.baseURI ?? 'http://localhost',
    }),
    cctv: createCctvSource(),
    radio: createRadioSource(),
    traffic: createTrafficSource({ mapTiles: trafficTiles }),
    transit: createTransitSource(),
    rail: createRailSource(),
    bikeshare: createBikeshareSource(),
    installations: createInstallationSource({ mapTiles: installationTiles }),
    temperature: {
      ...createTemperatureSource({ probeImpl: probeTileWithImage }),
      ...createTemperatureSampler(),
    },
    satellites: createSatelliteSource(),
    launches: createLaunchSource(),
    alpr: createAlprTileSource(),
    firms: createFirmsSource(),
    's2-ghostmaps': createGhostMapsSource(),
    // Same-origin /api/news: the local server proxies GEV_NEWS_ORIGIN and,
    // without it, answers "not configured", which the layer shows as
    // unavailable without retrying.
    news: createNewsSource(),
    shipwrecks: createShipwrecksSource(),
    wind: createWindSource(),
    weather: createWeatherSource(),
    cyclones: createCycloneSource(),
    mapillary: createMapillarySource({
      token: import.meta.env?.MAPILLARY_CLIENT_TOKEN || '',
    }),
    // Same-origin /api/air-quality/field: a local folder of baked model
    // grids when the server is given one (AIR_QUALITY_FIELD_DIR); without
    // it the server answers "not configured" and the layer shows stations
    // only, asking once.
    'air-quality-field': createLocalAirQualityFieldSource(),
    // Same-origin /api/air-quality/model: the CAMS model's value at a spot
    // from Open-Meteo, keyless, where no station is near.
    'air-quality-model': createAirQualitySpotModelSource(),
  };
  for (const name of Object.keys(overrides)) {
    if (!Object.hasOwn(defaults, name))
      throw new TypeError(`Unknown source: ${name}`);
  }
  return { ...defaults, ...overrides };
}
