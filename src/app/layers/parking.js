import * as context from '../../data/contextStore.js';
import * as credits from '../../data/dataCredits.js';
import { createParkingLayer } from '../../layers/parking/index.js';
import * as picking from '../../data/pickRegistry.js';
import { openExternal, overlayHost } from './overlayHost.js';

/** Construct the parking layer with the application scene owners. */
export function createApplicationParking({ surface, source }) {
  return createParkingLayer({
    source,
    overlayHost,
    picking,
    openExternal,
    credits,
    context,
    groundFloor: surface.groundFloor,
  });
}
