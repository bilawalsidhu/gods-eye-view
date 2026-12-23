import { createAirspaceLayer } from '../../layers/airspace/index.js';
import { overlayHost } from './overlayHost.js';
/** Wire flight restrictions to the application overlay host and terrain. */
export function createApplicationAirspace({ surface, ...options } = {}) {
  return createAirspaceLayer({
    overlayHost,
    terrain: surface?.terrain,
    ...options,
  });
}
