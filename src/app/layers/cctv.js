import { createCctvLayer } from '../../layers/cctv/index.js';
import * as credits from '../../data/dataCredits.js';
import * as sprites from '../../data/spriteOrder.js';
import * as activation from '../../cctvFocusRequest.js';
import { keyholeLabelAlphaFromGeometry } from '../../celestialRing.js';
import * as overlays from '../../overlays/worldOverlay.js';
import { CITY_POIS } from '../../cityPois.js';
import * as picking from '../../data/pickRegistry.js';
import * as focus from '../../data/focusDeemphasis.js';
import * as render from '../../renderGovernor.js';

/**
 * Construct one layer using the application scene owners and a supplied source;
 * `parts` replaces layer parts by name (see `createCctvLayer`).
 */
export function createApplicationCctv({
  surface,
  source,
  presentation = null,
  parts = {},
}) {
  const { terrain, groundFloor: ground, meshFloor: mesh } = surface;
  return createCctvLayer({
    source,
    presentation,
    parts,
    services: {
      credits,
      sprites,
      activation,
      overlays: { ...overlays, keyholeAlpha: keyholeLabelAlphaFromGeometry },
      locations: { CITY_POIS },
      picking,
      terrain,
      ground,
      mesh,
      focus,
      render,
    },
  });
}
