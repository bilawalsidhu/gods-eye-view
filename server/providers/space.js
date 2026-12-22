/** Satellite and launch-feed middleware for Node development servers. */
export { celestrakProxy } from './space/celestrak.js';
export { amateurSatellitesProxy } from './space/amateurSatellites.js';
export {
  rocketLaunchesProxy,
  LL2_CACHE_TTL_MS,
  launchLibraryRequestHeaders,
} from './space/launch-library.js';
export { fireballsProxy, FIREBALL_CACHE_TTL_MS } from './space/fireballs.js';
