import { createRocketLaunchesLayer } from '../../layers/launches/index.js';
import * as geometry from '../../celestialRing.js';
import * as overlays from '../../overlays/worldOverlay.js';
import * as render from '../../renderGovernor.js';
import * as picking from '../../data/pickRegistry.js';

/** Construct one layer using the application scene owners and a supplied source. */
export function createApplicationLaunches({
  source,
  satellites,
  groundFloor = null,
}) {
  return createRocketLaunchesLayer({
    source,
    services: { satellites, geometry, overlays, render, picking, groundFloor },
  });
}
