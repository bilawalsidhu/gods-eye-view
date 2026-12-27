/** Bottom-to-top order of the sprite layers' icon and dot sets. */
export const SPRITE_LAYER_ORDER = Object.freeze([
  'traffic',
  'shipwrecks',
  'ufo-encounters',
  'wildlife-density',
  'cctv',
  'local-dams',
  'local-datacenters',
  'military-installations',
  'earthquakes',
  'firms',
  'fire-perimeters',
  'wildlife-sightings',
  'bikeshare',
  'transit',
  'transit-motion',
  'rail',
  'directions',
  'ais',
  'military',
  'flights',
]);

/**
 * The draw order (`SetSpec.drawOrder`) a sprite layer's set is made with:
 * its place in `SPRITE_LAYER_ORDER`, counted back from -1 for flights, so
 * flights draw over every other sprite layer and the rest follow the list,
 * whichever layer was turned on first. Every set at the default order, 0
 * (selection highlights, route endpoints, the tracked plane and the other
 * overlays), stays over all of them, as it did when the sprite sets were
 * raised to the bottom of the scene. A key not in the list gets 0.
 * @param {string} layerId - Stable sprite-order layer key.
 * @returns {number}
 */
export function spriteDrawOrder(layerId) {
  const index = SPRITE_LAYER_ORDER.indexOf(layerId);
  return index < 0 ? 0 : index - SPRITE_LAYER_ORDER.length;
}

/**
 * The draw order (`SetSpec.drawOrder`) for trails and orbital paths: strictly
 * below every sprite layer in `SPRITE_LAYER_ORDER`, so aircraft, vessel and
 * satellite sprites always draw cleanly on top of trails in every renderer.
 */
export const TRAIL_DRAW_ORDER = -(SPRITE_LAYER_ORDER.length + 1);

/**
 * The draw order (`SetSpec.drawOrder`) for cartographic base-plane labels:
 * strictly below `TRAIL_DRAW_ORDER` and every sprite layer so live entities,
 * trails, and HUD callouts always draw on top of geographic names.
 */
export const CARTOGRAPHIC_LABEL_DRAW_ORDER = TRAIL_DRAW_ORDER - 1;

/**
 * The draw order (`SetSpec.drawOrder`) for cartographic base-plane borders:
 * strictly below `CARTOGRAPHIC_LABEL_DRAW_ORDER`, trails, and all live sprites.
 */
export const CARTOGRAPHIC_BORDER_DRAW_ORDER = TRAIL_DRAW_ORDER - 2;
