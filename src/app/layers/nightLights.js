import { createNightLightsLayer } from '../../layers/nightLights/index.js';
import { governorRequestRender } from '../../renderGovernor.js';
/** Wire night lights to the application render governor. */
export function createApplicationNightLights() {
  return createNightLightsLayer({ requestRender: governorRequestRender });
}
