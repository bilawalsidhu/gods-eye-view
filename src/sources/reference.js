import { createUsgsEarthquakeSource } from '../layers/earthquakes/source.js';
import { createUsgsVolcanoSource } from '../layers/volcanoes/source.js';
import { createOdinOutageSource } from '../layers/powerOutages/source.js';
import { createTsunamiSource } from '../layers/tsunami/source.js';
import { createFaaAirspaceSource } from '../layers/airspace/source.js';
import { createNoaaFloodGaugeSource } from '../layers/floodGauges/source.js';
import { createEcccAirQualitySource } from '../layers/airQuality/source.js';
import { createWfigsPerimeterSource } from '../layers/perimeters/source.js';
import { createDroneAirspaceSource } from '../layers/droneAirspace/source.js';
import { createBundledCableSource } from '../layers/submarineCables/bundledSource.js';
import { createAdsbGnssSource } from '../layers/gnss/source.js';
import { createWildlifeSightingsSource } from '../layers/wildlifeSightings/source.js';

/** Construct the existing reference feeds independently of application setup. */
export function createReferenceSources() {
  return {
    earthquakes: createUsgsEarthquakeSource(),
    volcanoes: createUsgsVolcanoSource(),
    'power-outages': createOdinOutageSource(),
    tsunami: createTsunamiSource(),
    airspace: createFaaAirspaceSource(),
    'flood-gauges': createNoaaFloodGaugeSource(),
    'air-quality': createEcccAirQualitySource(),
    'fire-perimeters': createWfigsPerimeterSource(),
    'drone-airspace': createDroneAirspaceSource(),
    'wildlife-sightings': createWildlifeSightingsSource(),
    cables: createBundledCableSource(),
    'gnss-integrity': createAdsbGnssSource(),
  };
}
