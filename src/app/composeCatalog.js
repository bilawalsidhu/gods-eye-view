import { resolveCatalogSources } from './sourceComposition.js';
import { createWeatherClock } from '../layers/weather/clock.js';
import { worldClock } from '../time/worldClock.js';
import { NEWS_LAYER_ID } from '../layers/news/model.js';
import { createWeatherLayer } from '../layers/weather/index.js';
import { createCyclonesLayer } from '../layers/cyclones/index.js';
import { createWindLayer } from '../layers/wind/index.js';
import { createLayerCatalog } from './catalog.js';
import { layerPlacement } from '../data/placementProvider.js';
import { LAYER_STATE_REGISTRY, userLayerMetadata } from '../data/layerState.js';
import { LOCAL_ONLY_LAYER_METADATA } from '../data/localOnlyLayers.js';
import { createMilitaryRegistry } from '../layers/aircraft/classification.js';
import { createApplicationRadio } from './layers/radio.js';
import { createApplicationDirections } from './layers/directions.js';
import { createApplicationRecentImagery } from './layers/recentImagery.js';
import { createOsmPlacesLayer } from '../layers/osmPlaces/index.js';
import { createApplicationInstallations } from './layers/militaryInstallations.js';
import { createApplicationLaunches } from './layers/rocketLaunches.js';
import { createApplicationAlpr } from './layers/alprCameras.js';
import { createApplicationLocalAdsb } from './layers/localAdsb.js';
import { createApplicationAwareness } from './layers/militaryAwareness.js';
import { createApplicationFirms } from './layers/firms.js';
import { createApplicationEarthquakes } from './layers/earthquakes.js';
import { createApplicationAirQuality } from './layers/airQuality.js';
import { createApplicationFirePerimeters } from './layers/perimeters.js';
import { createApplicationGhostMaps } from './layers/ghostMaps.js';
import { createApplicationShipwrecks } from './layers/shipwrecks.js';
import { createApplicationDroneAirspace } from './layers/droneAirspace.js';
import { createApplicationUsTfr } from './layers/usTfr.js';
import { createNewsLayer } from '../layers/news/index.js';
import { CONTEXT_SHOW_VIEW_EVENT } from '../ui/contextEvents.js';
import { useHazardSources } from '../ui/hazardSources.js';
import * as context from '../data/contextStore.js';
import { overlayHost } from './layers/overlayHost.js';
import { createApplicationWildlifeSightings } from './layers/wildlifeSightings.js';
import { loadUserLayers } from '../userLayers/index.js';
import { createApplicationCables } from './layers/submarineCables.js';
import { createOsmOverlayLayers } from '../data/osmOverlays.js';
import { createApplicationStreetLevel } from './layers/streetLevel.js';
import { createInfrastructureLayers } from '../data/infrastructure.js';
import { localGeoJsonServices } from './localGeojsonServices.js';
import { createBhoteKoshiEventLayer } from '../data/bhoteKoshiEvent.js';
import { createBhoteKoshiLocatorLayer } from '../data/bhoteKoshiLocator.js';

/** Serialization metadata for every layer the application catalog constructs. */
export const APPLICATION_LAYER_METADATA = Object.freeze([
  ...LAYER_STATE_REGISTRY,
  ...LOCAL_ONLY_LAYER_METADATA,
]);

/**
 * Compose the application layer catalog without statically importing the
 * replaceable layer modules (`flights`, `military`, `vessels`, `satellites`,
 * `traffic`, `cctv`, `transit`, `bikeshare`, `rail`, `gnss-integrity`).
 *
 * Callers either supply every replaceable constructor in `layerFactories`
 * (allowing bundlers to tree-shake unused default implementations) or pass
 * `defaultLayerFactories` as fallbacks (as `constructCatalog.js` does).
 */
export function composeApplicationCatalog({
  surface,
  sources,
  signal,
  vesselOptions,
  newsOptions,
  perimeterOptions,
  layerPresentation = null,
  resolveAsset,
  nepalBoundaryResolver,
  streetLevelProviders,
  placement = null,
  seaSurface = null,
  contactModels = null,
  layerFactories = null,
  defaultLayerFactories = null,
}) {
  if (!signal?.addEventListener)
    throw new TypeError('An application lifetime signal is required');
  signal.throwIfAborted();
  if (!surface?.groundFloor || !surface?.terrain)
    throw new TypeError('Application surface services are required');

  const sourceComposition = resolveCatalogSources(sources);
  sources = sourceComposition.sources;
  const militaryRegistry = createMilitaryRegistry();
  const weatherClock = createWeatherClock({ world: worldClock });
  // Context's hazards near a spot read the feeds these layers draw.
  const stopHazardSources = useHazardSources({
    earthquakes: sources.earthquakes,
    cyclones: sources.cyclones,
    perimeters: sources['fire-perimeters'],
    fires: sources.firms,
  });
  const dispose = () => {
    signal.removeEventListener('abort', dispose);
    stopHazardSources();
    militaryRegistry.dispose();
    weatherClock.destroy();
  };
  signal.addEventListener('abort', dispose, { once: true });
  try {
    if (sourceComposition.isConfigured('military'))
      militaryRegistry.configureSource(sources.military, { signal });
    // A layer the host builds itself, else the supplied default constructor.
    const hostOr = (id, args) => {
      if (layerFactories?.[id])
        return layerFactories[id]({ ...args, placementProvider: placement });
      const fallback = defaultLayerFactories?.[id];
      if (typeof fallback !== 'function')
        throw new TypeError(`Missing layer factory: ${id}`);
      return fallback(args);
    };
    const flightsArgs = {
      surface,
      source: sources.flights,
      placement: layerPlacement(placement, 'aircraft'),
      militaryRegistry,
      resolveAsset,
      contactModels,
    };
    const flights = hostOr('flights', flightsArgs);
    const military = hostOr('military', {
      surface,
      source: sources.military,
      placement: layerPlacement(placement, 'military'),
      militaryRegistry,
      resolveAsset,
    });
    const vesselsArgs = {
      surface,
      source: sources.vessels,
      placement: layerPlacement(placement, 'vessels'),
      options: vesselOptions,
      displayParams: () => flights.getParams(),
      ...(resolveAsset ? { resolveAsset } : {}),
      seaSurface,
    };
    const vessels = hostOr('vessels', vesselsArgs);
    const installations = createApplicationInstallations({
      surface,
      source: sources.installations,
      presentation: layerPresentation?.installations ?? null,
    });
    const satellites = hostOr('satellites', {
      source: sources.satellites,
      ...(resolveAsset ? { resolveAsset } : {}),
    });
    const catalog = createLayerCatalog(
      [
        ...loadUserLayers(),
        createBhoteKoshiEventLayer(),
        createBhoteKoshiLocatorLayer({
          boundaryResolver: nepalBoundaryResolver,
        }),
        flights,
        military,
        createApplicationLocalAdsb({
          surface,
          enrichment: sources.flights,
          displayParams: () => flights.getParams(),
          ...(resolveAsset ? { resolveAsset } : {}),
        }),
        createApplicationEarthquakes({
          source: sources.earthquakes,
          ...(layerPresentation?.earthquakes || {}),
        }),
        createApplicationAirQuality({
          source: sources['air-quality'],
          // Optional: a host's model field (src/layers/airQuality/field.js).
          fieldSource: sources['air-quality-field'] ?? null,
          // Optional: the model's value where no station is near (spotModel.js).
          modelSource: sources['air-quality-model'] ?? null,
        }),
        createApplicationFirePerimeters({
          ...perimeterOptions,
          source: sources['fire-perimeters'],
        }),
        hostOr('gnss-integrity', {
          worldNow: worldClock.timeFor('gnss-integrity'),
          source: sources['gnss-integrity'],
          windowMs: sources['gnss-integrity'].windowMs,
        }),
        createApplicationGhostMaps({ source: sources['s2-ghostmaps'] }),
        createApplicationShipwrecks({ source: sources.shipwrecks }),
        createApplicationDroneAirspace({
          source: sources['drone-airspace'],
        }),
        createApplicationUsTfr({ source: sources['us-tfr'] }),
        // Ages, the window and the counts read the world clock: a host that
        // follows it for the layer shows the news at the time on the timeline.
        createNewsLayer({
          overlayHost,
          showReportList: () =>
            globalThis.dispatchEvent?.(
              new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
                detail: { list: 'news' },
              }),
            ),
          now: worldClock.timeFor(NEWS_LAYER_ID),
          ...newsOptions,
          source: sources.news,
          groundFloor: surface.groundFloor,
        }),
        createApplicationWildlifeSightings({
          source: sources['wildlife-sightings'],
          groundFloor: surface.groundFloor,
        }),
        createApplicationAlpr({
          surface,
          source: sources.alpr,
          presentation: layerPresentation?.alpr ?? null,
        }),
        createApplicationStreetLevel({
          surface,
          sources: { mapillary: sources.mapillary },
          providers: streetLevelProviders,
        }),
        satellites,
        createApplicationLaunches({
          source: sources.launches,
          satellites,
          groundFloor: surface.groundFloor,
        }),
        hostOr('traffic', {
          source: sources.traffic,
          surface,
        }),
        hostOr('cctv', {
          surface,
          source: sources.cctv,
          presentation: layerPresentation?.cctv ?? null,
        }),
        createApplicationRadio({ surface, source: sources.radio }),
        hostOr('transit', {
          surface,
          source: sources.transit,
          placement: layerPlacement(placement, 'transit'),
          displayParams: () => flights.getParams(),
          ...(resolveAsset ? { resolveAsset } : {}),
        }),
        hostOr('bikeshare', {
          surface,
          source: sources.bikeshare,
        }),
        createApplicationDirections({ source: sources.directions, surface }),
        createApplicationRecentImagery({ source: sources['recent-imagery'] }),
        createOsmPlacesLayer({
          overlayHost,
          groundFloor: surface.groundFloor,
        }),
        vessels,
        installations,
        createApplicationAwareness({
          flights,
          military,
          vessels,
          installations,
        }),
        createWindLayer({ feed: sources.wind, clock: weatherClock }),
        createWeatherLayer({
          feed: sources.weather,
          id: 'weather-radar',
          clock: weatherClock,
        }),
        createWeatherLayer({
          feed: sources.weather,
          id: 'weather-satellite',
          clock: weatherClock,
        }),
        createWeatherLayer({
          feed: sources.weather,
          id: 'weather-lightning',
          clock: weatherClock,
        }),
        createCyclonesLayer({
          context: typeof window !== 'undefined' ? context : null,
          feed: sources.cyclones,
          groundFloor: surface.groundFloor,
        }),
        ...createOsmOverlayLayers(),
        ...createInfrastructureLayers(
          localGeoJsonServices,
          layerPresentation?.infrastructure,
        ),
        createApplicationCables({ source: sources.cables, surface }),
        hostOr('rail', {
          surface,
          source: sources.rail,
          placement: layerPlacement(placement, 'rail'),
          displayParams: () => flights.getParams(),
          ...(resolveAsset ? { resolveAsset } : {}),
        }),
        createApplicationFirms({
          surface,
          id: 'local-firms',
          name: 'FIRMS Active Fires',
          icon: 'local_fire_department',
          // The provider alone: the row adds the feed's state (LIVE, an age,
          // KEY REQUIRED), so a source naming LIVE reads it twice.
          source: 'NASA FIRMS',
          feed: sources.firms,
        }),
      ],
      // User layers are registered alongside the built-ins, so the seal in
      // finalizeRegistrations needs their dispositions too or startup fails.
      [...APPLICATION_LAYER_METADATA, ...userLayerMetadata()],
    );
    return Object.freeze({
      ...catalog,
      getSourceAvailability: sourceComposition.createAvailabilityLookup(
        catalog.layers,
      ),
      militaryRegistry,
      surface,
      weatherClock,
    });
  } catch (error) {
    dispose();
    throw error;
  }
}
