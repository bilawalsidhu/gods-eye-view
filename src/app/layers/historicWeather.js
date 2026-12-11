import { createHistoricWeatherLayer } from '../../layers/historicWeather/index.js';
import * as picking from '../../data/pickRegistry.js';
import { overlayHost } from './overlayHost.js';

/** Wire historic tornado, cyclone, wind, and winter archives into the catalog. */
export function createApplicationHistoricWeather(options) {
  return createHistoricWeatherLayer({
    overlayHost,
    picking,
    ...options,
  });
}
