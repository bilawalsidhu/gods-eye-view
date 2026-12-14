import { createSubmarineCableLayer } from '../../layers/submarineCables/index.js';
import { overlayHost } from './overlayHost.js';
import * as picking from '../../data/pickRegistry.js';
/** Wire cable source geometry to the application overlay host and terrain service. */
export function createApplicationCables({
  surface,
  terrain = surface?.terrain ?? null,
  ...options
}) {
  return createSubmarineCableLayer({
    overlayHost,
    picking,
    terrain,
    ...options,
  });
}
