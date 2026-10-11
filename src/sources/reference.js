import { createUsgsEarthquakeSource } from '../layers/earthquakes/source.js';
import { createUsgsVolcanoSource } from '../layers/volcanoes/source.js';
import { createOpenMeteoAirQualitySource } from '../layers/airQuality/source.js';
import { createOdinOutageSource } from '../layers/powerOutages/source.js';
import { createTsunamiSource } from '../layers/tsunami/source.js';
import { createFaaAirspaceSource } from '../layers/airspace/source.js';
import { createNoaaFloodGaugeSource } from '../layers/floodGauges/source.js';
import { createWfigsPerimeterSource } from '../layers/perimeters/source.js';
import { createBundledCableSource } from '../layers/submarineCables/bundledSource.js';

/** Construct the existing reference feeds independently of application setup. */
export function createReferenceSources() {
  return {
    earthquakes: createUsgsEarthquakeSource(),
    volcanoes: createUsgsVolcanoSource(),
    'air-quality': createOpenMeteoAirQualitySource(),
    'power-outages': createOdinOutageSource(),
    tsunami: createTsunamiSource(),
    airspace: createFaaAirspaceSource(),
    'flood-gauges': createNoaaFloodGaugeSource(),
    'fire-perimeters': createWfigsPerimeterSource(),
    cables: createBundledCableSource(),
  };
}
