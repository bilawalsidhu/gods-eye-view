import { createVesselLayer } from '../../layers/vessels/index.js';
import * as context from '../../data/contextStore.js';
import * as trails from '../../data/trailRenderer.js';
import * as labels from '../../data/detectionDraw.js';
import * as picking from '../../data/pickRegistry.js';
import * as overlay from '../../overlays/worldOverlay.js';
import * as geoid from '../../data/geoid.js';
import * as sprites from '../../data/spriteOrder.js';
import * as focus from '../../data/focusDeemphasis.js';
import * as worldFocus from '../../worldFocus.js';
import * as render from '../../renderGovernor.js';
import * as readouts from '../../hudReadouts.js';
import { fleetModelServices } from './fleetModels.js';

/**
 * Construct one layer using the application scene owners and a supplied
 * source. `displayParams` reads the Flights layer's DISPLAY-rail 3D
 * preference, under which nearby vessels are drawn as fleet models.
 * `placement`: a host-supplied placement for its live vessels, or null.
 * `seaSurface`: a moving sea surface the vessels' models float on, or null
 * (`seaSurface` in ../../data/fleetModelInstances.js).
 * `surface`: the application's surface services, whose drawn ground
 * (`groundFloor`, sampled on the drawn 3D tiles by `meshFloor`) coast
 * stations stand on and SAR aircraft fly over; without it they are drawn
 * over the sea surface.
 */
export function createApplicationVessels({
  source,
  placement = null,
  options = {},
  displayParams = null,
  resolveAsset,
  seaSurface = null,
  surface = null,
}) {
  return createVesselLayer({
    source,
    options,
    services: {
      context,
      trails,
      labels,
      picking,
      overlay,
      geoid,
      sprites,
      focus,
      worldFocus,
      render,
      readouts,
      placement,
      groundFloor: surface?.groundFloor ?? null,
      meshFloor: surface?.meshFloor ?? null,
      fleet: fleetModelServices({
        display: displayParams,
        ...(resolveAsset ? { resolveAsset } : {}),
        seaSurface,
      }),
    },
  });
}
