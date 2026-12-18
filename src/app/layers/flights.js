import { createCivilFlightLayer } from '../../layers/flights/index.js';
import * as picking from '../../data/pickRegistry.js';
import * as sprites from '../../data/spriteOrder.js';
import * as trails from '../../data/trailRenderer.js';
import * as aircraftPresentation from '../../data/tr3bRegistry.js';
import * as camera from '../../data/trackedCamera.js';
import * as labels from '../../data/detectionDraw.js';
import * as geoid from '../../data/geoid.js';
import * as focus from '../../data/focusDeemphasis.js';
import * as readout from '../../data/trackedReadout.js';
import * as context from '../../data/contextStore.js';
import * as render from '../../renderGovernor.js';
import * as recession from '../../data/aircraftRecession.js';
import { appAssetUrl } from './overlayHost.js';

/** Construct one layer using the application scene owners and a supplied source.
 * `placement`: a host-supplied placement for its live aircraft, or null.
 * `contactModels`: the models a contact may bring of its own, by key, loaded
 * before the layer starts (`contactModelSpecs` in
 * ../../layers/flights/modelSpec.js), or null. */
export function createApplicationFlights({
  surface,
  source,
  militaryRegistry,
  placement = null,
  resolveAsset = appAssetUrl,
  contactModels = null,
}) {
  const { groundFloor, meshFloor, groundSnap } = surface;
  return createCivilFlightLayer({
    source,
    resolveAsset,
    contactModels,
    services: {
      picking,
      sprites,
      trails,
      aircraftPresentation,
      camera,
      militaryRegistry,
      labels,
      groundFloor,
      meshFloor,
      geoid,
      focus,
      readout,
      context,
      render,
      groundSnap,
      recession,
      placement,
    },
  });
}
