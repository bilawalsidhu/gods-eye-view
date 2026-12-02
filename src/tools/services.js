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
import { GBFS_CITY_REGISTRY } from '../layers/bikeshare/registry.js';
import { createBikeshareSource } from '../layers/bikeshare/source.js';
import { createCctvSource } from '../layers/cctv/source.js';
import { createCycloneSource } from '../layers/cyclones/source.js';
import { createUsgsEarthquakeSource } from '../layers/earthquakes/source.js';
import { createFirmsSource } from '../layers/firms/source.js';
import { createInstallationSource } from '../layers/installations/source.js';
import { createLaunchSource } from '../layers/launches/source.js';
import { createWfigsPerimeterSource } from '../layers/perimeters/source.js';
import { createRadioSource } from '../layers/radio/source.js';
import { createBundledCableSource } from '../layers/submarineCables/bundledSource.js';
import { searchHls } from '../layers/recentImagery/catalog.js';
import {
  CATALOG_DAYS,
  groupGranulesByDay,
  rankLatest,
  tenMetreAllowed,
  utcDay,
  validateBox,
  wvsSnapshotUrl,
} from '../layers/recentImagery/model.js';
import { searchStac } from '../layers/recentImagery/stac.js';
import { createSatelliteSource } from '../layers/satellites/source.js';
import { createTrafficSource } from '../layers/traffic/source.js';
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

/** Construct every service Core's tools read. */
export function createToolServices({
  fetchImpl,
  appUrl,
  panelKey,
  viewBounds,
}) {
  if (typeof fetchImpl !== 'function')
    throw new TypeError('A fetch implementation is required');
  const requests = createApplicationRequestServices({ fetchImpl });
  return {
    app: { baseUrl: appUrl, fetch: fetchImpl, panelKey },
    earthquakes: createUsgsEarthquakeSource({ fetchImpl }),
    fires: createFirmsSource({ fetchImpl }),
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
      ...(typeof viewBounds === 'function' ? { bounds: viewBounds } : {}),
    }),
  };
}

const DAY_MS = 86_400_000;
/** How long the Sentinel-2 10 m search may take before its line is left out. */
const TEN_METRE_TIMEOUT_MS = 8_000;
/** One page of the newest scenes holds the newest day over a 200 km box. */
const TEN_METRE_MAX_ITEMS = 100;

/**
 * Recent keyless satellite imagery: the clearest recent HLS or VIIRS day and
 * its image, and the newest Sentinel-2 10 m day (`tenMetre`) for a box within
 * the 10 m limit. A failed or slow Sentinel-2 search leaves `tenMetre` out.
 */
export function createImageryService({
  fetchImpl,
  tenMetreTimeoutMs = TEN_METRE_TIMEOUT_MS,
}) {
  /** `{ day, cloud }` of the newest Sentinel-2 day over the box, or null. */
  async function newestTenMetre(box, signal) {
    const validated = validateBox(box);
    if (signal?.aborted || !validated.ok || !tenMetreAllowed(validated.box))
      return null;
    const controller = new AbortController();
    const stop = () => controller.abort(signal?.reason);
    signal?.addEventListener?.('abort', stop, { once: true });
    let timer = null;
    // The deadline holds even over a fetch that ignores its signal.
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort(new DOMException('Timed out', 'TimeoutError'));
        resolve(null);
      }, tenMetreTimeoutMs);
    });
    const now = Date.now();
    const search = searchStac({
      product: 'S2',
      box: validated.box,
      startIso: `${utcDay(new Date(now - (CATALOG_DAYS - 1) * DAY_MS))}T00:00:00Z`,
      endIso: new Date(now).toISOString(),
      fetchImpl,
      signal: controller.signal,
      maxItems: TEN_METRE_MAX_ITEMS,
    }).then(
      ({ granules }) => {
        const newest = groupGranulesByDay(granules)[0];
        return newest ? { day: newest.day, cloud: newest.cloud } : null;
      },
      () => null,
    );
    try {
      return await Promise.race([search, deadline]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', stop);
    }
  }

  return {
    async latest({ box, signal }) {
      const [result, tenMetre] = await Promise.all([
        searchHls({ box, fetchImpl, signal }),
        newestTenMetre(box, signal),
      ]);
      return {
        ...rankLatest(result.candidates, { truncated: result.truncated }),
        errors: result.errors,
        ...(tenMetre ? { tenMetre } : {}),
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
