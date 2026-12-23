/**
 * The default services Core's tools read: the layers' portable source
 * factories and the application request services. `fetchImpl` must resolve
 * the sources' relative `/api/...` paths; in a browser the page's own fetch
 * does, and elsewhere a caller supplies a resolving fetch. `appUrl` is the
 * address the app is served from; `app.fetch` requests the app's own paths.
 * `panelKey`, when the panel is offered, is the key its page carries, which
 * the panel's requests must include.
 */

import { createAlprTileSource } from '../layers/alpr/source.js';
import { createAirQualitySource } from '../layers/airQuality/source.js';
import { GBFS_CITY_REGISTRY } from '../layers/bikeshare/registry.js';
import { createBikeshareSource } from '../layers/bikeshare/source.js';
import { createCctvSource } from '../layers/cctv/source.js';
import { createCycloneSource } from '../layers/cyclones/source.js';
import { createUsgsEarthquakeSource } from '../layers/earthquakes/source.js';
import { createFirmsSource } from '../layers/firms/source.js';
import { createAdsbGnssSource } from '../layers/gnss/source.js';
import { createInstallationSource } from '../layers/installations/source.js';
import { createLaunchSource } from '../layers/launches/source.js';
import { createWfigsPerimeterSource } from '../layers/perimeters/source.js';
import { createRadioSource } from '../layers/radio/source.js';
import { createBundledCableSource } from '../layers/submarineCables/bundledSource.js';
import { searchHls } from '../layers/recentImagery/catalog.js';
import {
  rankLatest,
  tenMetreAllowed,
  validateBox,
  wvsSnapshotUrl,
} from '../layers/recentImagery/model.js';
import { searchS2Days } from '../layers/recentImagery/stac.js';
import { createSatelliteSource } from '../layers/satellites/source.js';
import { createTrafficSource } from '../layers/traffic/source.js';
import { createUsgsVolcanoSource } from '../layers/volcanoes/source.js';
import { createOdinOutageSource } from '../layers/powerOutages/source.js';
import { createTsunamiSource } from '../layers/tsunami/source.js';
import { createFaaAirspaceSource } from '../layers/airspace/source.js';
import { createNoaaFloodGaugeSource } from '../layers/floodGauges/source.js';
import { createTransitSource } from '../layers/transit/source.js';
import { createWeatherSource } from '../layers/weather/source.js';
import { createWindSource } from '../layers/wind/source.js';
import { createApplicationRequestServices } from '../services/requests.js';
import { createEventPackSource } from '../sources/eventPacks.js';
import { createInfrastructureSource } from '../sources/infrastructureData.js';
import {
  createMilitarySource,
  createVesselSource,
  createFlightSource,
} from '../sources/live/standalone.js';
import {
  createGeocodePlaceService,
  createPlaceSearchService,
  createRouteService,
} from './places.js';

/**
 * Construct every service Core's tools read. `keylessGeocoder` (e.g.
 * `createPhotonGeocoder`) looks place names up when the app's own route says
 * it has no geocoder; none, the default, sends them nowhere else. `language()`
 * is the page's language: `/api/geocode` (Nominatim) answers addresses in it;
 * the keyless lookup ignores it.
 */
export function createToolServices({
  fetchImpl,
  appUrl,
  panelKey,
  viewBounds,
  keylessGeocoder = null,
  language,
}) {
  if (typeof fetchImpl !== 'function')
    throw new TypeError('A fetch implementation is required');
  const requests = createApplicationRequestServices({ fetchImpl });
  return {
    app: { baseUrl: appUrl, fetch: fetchImpl, panelKey },
    airQuality: createAirQualitySource({ fetchImpl }),
    earthquakes: createUsgsEarthquakeSource({ fetchImpl }),
    volcanoes: createUsgsVolcanoSource({ fetchImpl }),
    powerOutages: createOdinOutageSource({ fetchImpl }),
    tsunami: createTsunamiSource({ fetchImpl }),
    airspace: createFaaAirspaceSource({ fetchImpl }),
    floodGauges: createNoaaFloodGaugeSource({ fetchImpl }),
    fires: createFirmsSource({ fetchImpl }),
    gnss: createAdsbGnssSource({ fetchImpl }),
    launches: createLaunchSource({ fetchImpl }),
    aircraft: createFlightSource({ fetchImpl }),
    military: createMilitarySource({ fetchImpl }),
    vessels: createVesselSource({
      fetchImpl,
      origin: () => new URL(appUrl).origin,
    }),
    satellites: createSatelliteSource({ fetchImpl }),
    cctv: createCctvSource({ fetchImpl }),
    radio: createRadioSource({ fetchImpl }),
    placeSearch: createPlaceSearchService({ fetchImpl }),
    routing: createRouteService({ fetchImpl }),
    bikeshare: {
      systems: GBFS_CITY_REGISTRY,
      getStations: createBikeshareSource({ fetchImpl }).getStations,
    },
    transit: createTransitSource({ fetchImpl }),
    traffic: createTrafficSource({ fetchImpl, tileFetchImpl: fetchImpl }),
    weather: requests.weather,
    weatherMaps: createWeatherSource({ fetchImpl }),
    wind: createWindSource({ fetchImpl }),
    imagery: createImageryService({ fetchImpl }),
    cables: createBundledCableSource({ fetchImpl }),
    alpr: createAlprTileSource({ tileFetchImpl: fetchImpl }),
    infrastructure: createInfrastructureSource({ fetchImpl }),
    events: createEventPackSource({ fetchImpl }),
    regional: requests.regional,
    terrain: requests.terrain,
    summary: requests.summary,
    features: requests.features,
    cyclones: createCycloneSource({ fetchImpl }),
    perimeters: createWfigsPerimeterSource({ fetchImpl }),
    installations: createInstallationSource({
      fetchImpl,
      tileFetchImpl: fetchImpl,
    }),
    places: createGeocodePlaceService({
      fetchImpl,
      keylessGeocoder,
      language,
      ...(typeof viewBounds === 'function' ? { bounds: viewBounds } : {}),
    }),
  };
}

/** How long the Sentinel-2 10 m search may take before its line is left out. */
const TEN_METRE_TIMEOUT_MS = 8_000;
/** One page of the newest scenes holds the newest day over a 200 km box. */
const TEN_METRE_MAX_ITEMS = 100;

/**
 * latest and getSnapshot provide the clearest recent HLS or VIIRS day and
 * its image. For boxes within the 10 m limit, newestTenMetre returns the
 * newest Sentinel-2 day as { day, cloud }, or null if none arrives in time.
 */
export function createImageryService({
  fetchImpl,
  tenMetreTimeoutMs = TEN_METRE_TIMEOUT_MS,
}) {
  return {
    async newestTenMetre({ box, signal }) {
      const validated = validateBox(box);
      if (!validated.ok || !tenMetreAllowed(validated.box)) return null;
      const { candidates } = await searchS2Days({
        box: validated.box,
        fetchImpl,
        signal,
        deadlineMs: tenMetreTimeoutMs,
        maxItems: TEN_METRE_MAX_ITEMS,
      });
      const newest = candidates[0];
      return newest ? { day: newest.day, cloud: newest.cloud } : null;
    },
    async latest({ box, signal }) {
      const result = await searchHls({ box, fetchImpl, signal });
      return {
        ...rankLatest(result.candidates, { truncated: result.truncated }),
        errors: result.errors,
      };
    },
    async getSnapshot({ product, day, box, width, height, signal }) {
      const response = await fetchImpl(
        wvsSnapshotUrl({ product, day, box, width, height }),
        { signal },
      );
      if (!response.ok) throw new Error(`Imagery HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const type = response.headers.get('content-type') || '';
      return { contentType: type.split(';')[0].trim().toLowerCase(), bytes };
    },
  };
}
