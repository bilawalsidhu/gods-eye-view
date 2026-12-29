/**
 * The default services Core's tools read: the layers' portable source
 * factories and the application request services. `fetchImpl` must resolve
 * the sources' relative `/api/...` paths; in a browser the page's own fetch
 * does, and elsewhere a caller supplies a resolving fetch. `appUrl` is the
 * address the app is served from; `app.fetch` requests the app's own paths.
 * `panelKey`, when the panel is offered, is the key its page carries, which
 * the panel's requests must include.
 */

import { createBundledCableSource } from '../layers/submarineCables/bundledSource.js';
import {
  createToolServicesCore,
  createImageryService,
} from './servicesCore.js';

export { createImageryService };

/**
 * Construct every service Core's tools read. `keylessGeocoder` (e.g.
 * `createPhotonGeocoder`) looks place names up when the app's own route says
 * it has no geocoder; none, the default, sends them nowhere else. `language()`
 * is the page's language: `/api/geocode` (Nominatim) answers addresses in it;
 * the keyless lookup ignores it.
 */
export function createToolServices({ cables, ...options }) {
  if (typeof options.fetchImpl !== 'function')
    throw new TypeError('A fetch implementation is required');
  return createToolServicesCore({
    ...options,
    cables:
      cables ?? createBundledCableSource({ fetchImpl: options.fetchImpl }),
  });
}
