import { resolveCatalogSources } from './sourceComposition.js';
import { createWeatherClock } from '../layers/weather/clock.js';
import { worldClock } from '../time/worldClock.js';
import { NEWS_LAYER_ID } from '../layers/news/model.js';
import { createWeatherLayer } from '../layers/weather/index.js';
import { createCyclonesLayer } from '../layers/cyclones/index.js';
import { createWindLayer } from '../layers/wind/index.js';
import { createLayerCatalog } from './catalog.js';
import { layerPlacement } from '../data/placementProvider.js';
import { LAYER_STATE_REGISTRY } from '../data/layerState.js';
import { LOCAL_ONLY_LAYER_METADATA } from '../data/localOnlyLayers.js';
import { createMilitaryRegistry } from '../layers/aircraft/classification.js';
import { createApplicationFlights } from './layers/flights.js';
import { createApplicationMilitary } from './layers/militaryFlights.js';
import { createApplicationVessels } from './layers/aisLiveVessels.js';
import { createApplicationCctv } from './layers/cctv.js';
import { createApplicationRadio } from './layers/radio.js';
import { createApplicationTraffic } from './layers/traffic.js';
import { createApplicationBikeshare } from './layers/bikeshare.js';
import { createApplicationDirections } from './layers/directions.js';
import { createApplicationRecentImagery } from './layers/recentImagery.js';
import { createOsmPlacesLayer } from '../layers/osmPlaces/index.js';
import { createApplicationTransit } from './layers/transit.js';
import { createApplicationRail } from './layers/rail.js';
import { createApplicationInstallations } from './layers/militaryInstallations.js';
import { createApplicationSatellites } from './layers/satellites.js';
import { createApplicationLaunches } from './layers/rocketLaunches.js';
import { createApplicationAlpr } from './layers/alprCameras.js';
import { createApplicationLocalAdsb } from './layers/localAdsb.js';
import { createApplicationAwareness } from './layers/militaryAwareness.js';
import { createApplicationFirms } from './layers/firms.js';
import { createApplicationEarthquakes } from './layers/earthquakes.js';
import { createApplicationVolcanoes } from './layers/volcanoes.js';
import { createApplicationNightLights } from './layers/nightLights.js';
import { createApplicationPowerOutages } from './layers/powerOutages.js';
import { createApplicationTsunami } from './layers/tsunami.js';
import { createApplicationAirspace } from './layers/airspace.js';
import { createApplicationAlerts } from './layers/alerts.js';
import { createApplicationFloodGauges } from './layers/floodGauges.js';
import { createApplicationAirQuality } from './layers/airQuality.js';
import { createApplicationFirePerimeters } from './layers/perimeters.js';
import { createGnssIntegrityLayer } from '../layers/gnss/index.js';
import { createApplicationGhostMaps } from './layers/ghostMaps.js';
import { createApplicationShipwrecks } from './layers/shipwrecks.js';
import { createApplicationDroneAirspace } from './layers/droneAirspace.js';
import { createNewsLayer } from '../layers/news/index.js';
import { CONTEXT_SHOW_VIEW_EVENT } from '../ui/contextEvents.js';
import { useHazardSources } from '../ui/hazardSources.js';
import * as context from '../data/contextStore.js';
import { overlayHost } from './layers/overlayHost.js';
import { createApplicationWildlifeSightings } from './layers/wildlifeSightings.js';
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

/** Construct the current catalog without choosing any source provider.
 * Scene engines remain page-owned; layers and classification have this app's lifetime.
 * The manager owns layer destruction, while abort releases classification even if startup fails.
 * `placement`, a host-supplied placement provider (../data/placementProvider.js),
 * places live aircraft, vessels, transit and trains; without one each layer
 * uses its own motion.
 * `seaSurface`, a moving sea surface live vessels' models float on
 * (`seaSurface` in ../data/fleetModelInstances.js), or null for level models.
 * `perimeterOptions: { inciweb: false }` leaves the Fire Perimeters cards
 * without InciWeb links, and the layer never asks InciWeb.
 * `contactModels`: the models a Flights contact may bring of its own, by
 * key (`contactModelSpecs` in ../layers/flights/modelSpec.js), or null.
 * `layerFactories`: a host's own constructors for the Flights, Military,
 * Vessels, Traffic, Transit, Rail, Satellites and Bikeshare layers (`flights`,
 * `military`, `vessels`, `traffic`, `transit`, `rail`, `satellites`,
 * `bikeshare`), each called with the arguments this catalog's own constructor
 * (`createApplicationFlights`, `createApplicationMilitary`,
 * `createApplicationVessels`, `createApplicationTraffic`,
 * `createApplicationTransit`, `createApplicationRail`,
 * `createApplicationSatellites`, `createApplicationBikeshare`) takes, and with
 * `placementProvider`, the provider the layer's guarded `placement` was made
 * from (`placement` here), for a host that guards it itself; each returns a
 * layer of the same shape. A layer without one is built by this catalog's own.
 */
export function createApplicationCatalog({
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
    // A layer the host builds itself, else this catalog's own.
    const hostOr = (id, build, args) =>
      layerFactories?.[id]
        ? layerFactories[id]({ ...args, placementProvider: placement })
        : build(args);
    const flightsArgs = {
      surface,
      source: sources.flights,
      placement: layerPlacement(placement, 'aircraft'),
      militaryRegistry,
      resolveAsset,
      contactModels,
    };
    const flights = hostOr('flights', createApplicationFlights, flightsArgs);
    const military = hostOr('military', createApplicationMilitary, {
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
    const vessels = hostOr('vessels', createApplicationVessels, vesselsArgs);
    const installations = createApplicationInstallations({
      surface,
      source: sources.installations,
      presentation: layerPresentation?.installations ?? null,
    });
    const satellites = hostOr('satellites', createApplicationSatellites, {
      source: sources.satellites,
      ...(resolveAsset ? { resolveAsset } : {}),
    });
    // Hoisted: Cross-Layer Alerts derives from these layers' records.
    const earthquakes = createApplicationEarthquakes({
      source: sources.earthquakes,
      ...(layerPresentation?.earthquakes || {}),
    });
    const volcanoes = createApplicationVolcanoes({ source: sources.volcanoes });
    const airspace = createApplicationAirspace({
      surface,
      source: sources.airspace,
    });
    const floodGauges = createApplicationFloodGauges({
      source: sources['flood-gauges'],
    });
    const cctv = createApplicationCctv({
      surface,
      source: sources.cctv,
      presentation: layerPresentation?.cctv ?? null,
    });
    const catalog = createLayerCatalog(
      [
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
        earthquakes,
        volcanoes,
        createApplicationTsunami({ source: sources.tsunami }),
        airspace,
        floodGauges,
        createApplicationAirQuality({
          source: sources['air-quality'],
          // Optional: a host's model field (src/layers/airQuality/field.js).
          fieldSource: sources['air-quality-field'] ?? null,
          // Optional: the model's value where no station is near (spotModel.js).
          modelSource: sources['air-quality-model'] ?? null,
        }),
        createApplicationPowerOutages({ source: sources['power-outages'] }),
        createApplicationFirePerimeters({
          ...perimeterOptions,
          source: sources['fire-perimeters'],
        }),
        createGnssIntegrityLayer({
          worldNow: worldClock.timeFor('gnss-integrity'),
          source: sources['gnss-integrity'],
          windowMs: sources['gnss-integrity'].windowMs,
        }),
        createApplicationGhostMaps({ source: sources['s2-ghostmaps'] }),
        createApplicationShipwrecks({ source: sources.shipwrecks }),
        createApplicationDroneAirspace({
          source: sources['drone-airspace'],
        }),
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
        hostOr('traffic', createApplicationTraffic, {
          source: sources.traffic,
          surface,
        }),
        cctv,
        createApplicationRadio({ surface, source: sources.radio }),
        hostOr('transit', createApplicationTransit, {
          surface,
          source: sources.transit,
          placement: layerPlacement(placement, 'transit'),
          displayParams: () => flights.getParams(),
          ...(resolveAsset ? { resolveAsset } : {}),
        }),
        hostOr('bikeshare', createApplicationBikeshare, {
          surface,
          source: sources.bikeshare,
        }),
        createApplicationDirections({ source: sources.directions }),
        createApplicationRecentImagery({ source: sources['recent-imagery'] }),
        createApplicationNightLights(),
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
        createApplicationAlerts({
          flights,
          military,
          vessels,
          airspace,
          cctv,
          earthquakes,
          volcanoes,
          floodGauges,
          cableSource: sources.cables,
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
        hostOr('rail', createApplicationRail, {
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
          icon: '▲',
          // The provider alone: the row adds the feed's state (LIVE, an age,
          // KEY REQUIRED), so a source naming LIVE reads it twice.
          source: 'NASA FIRMS',
          feed: sources.firms,
        }),
      ],
      APPLICATION_LAYER_METADATA,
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
