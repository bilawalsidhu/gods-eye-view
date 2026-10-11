import { createTsunamiLayer } from '../../layers/tsunami/index.js';
import { overlayHost } from './overlayHost.js';
/** Wire tsunami bulletins to the application overlay host. */
export function createApplicationTsunami(options) {
  return createTsunamiLayer({ overlayHost, ...options });
}
