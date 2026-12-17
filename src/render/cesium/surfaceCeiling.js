/**
 * @module render/cesium/surfaceCeiling
 * @description The highest anything a height sample (`scene.sampleHeight`)
 * could find under a point is, from what is loaded, without reading the GPU:
 * for a caller that needs the height only when it is near, such as a camera
 * kept off the ground.
 *
 * A height sample draws the scene along the vertical at the point and reads
 * the depth back. What it can find there is bounded by what could be drawn
 * on that vertical:
 * - a 3D tileset draws only tiles whose content has loaded, each within its
 *   bounding volume: every loaded tile whose bounding sphere (or its
 *   content's) reaches the vertical counts, at the top of that sphere;
 * - the globe, when shown and sampled, draws its loaded tiles, each within
 *   its bounding region: every one over the point counts, at the region's top;
 * - a primitive marked as drawing nothing in a pick pass
 *   (`drawsNothingInPicks`), hidden, or seen through by the sample is not
 *   drawn there.
 * Anything else can be drawn anywhere as far as is known here, so the answer
 * is null: no bound. So is a scene drawn with vertical exaggeration.
 */
import * as Cesium from 'cesium';
import {
  globeRootTiles,
  globeTileChildrenMade,
  tilesetLoadedTiles,
} from './internals.js';

/** A primitive's mark that it draws nothing in a pick pass. */
const NO_PICK_DRAWS = Symbol.for('drawsNothingInPicks');

/**
 * Mark `primitive` as drawing nothing in a pick pass (its `update` adds no
 * command unless `frameState.passes.render` is set), so a height sample
 * never finds it and the ceiling leaves it out.
 * @template T
 * @param {T} primitive
 * @returns {T}
 */
export function drawsNothingInPicks(primitive) {
  if (primitive && typeof primitive === 'object')
    Object.defineProperty(primitive, NO_PICK_DRAWS, { value: true });
  return primitive;
}

const scratchSurface = new Cesium.Cartesian3();
const scratchNormal = new Cesium.Cartesian3();
const scratchOffset = new Cesium.Cartesian3();
const scratchCartographic = new Cesium.Cartographic();

/**
 * The highest a sphere reaching the vertical (`surface`, `normal`) is above
 * the ellipsoid, or -Infinity when it does not reach it. A point's height
 * above the ellipsoid changes by no more than it moves, so no point of the
 * sphere is higher than its centre's height plus its radius.
 */
function sphereTop(sphere, surface, normal, ellipsoid) {
  if (!sphere) return Number.NaN;
  const { center, radius } = sphere;
  if (!(radius >= 0)) return Number.NaN;
  const offset = Cesium.Cartesian3.subtract(center, surface, scratchOffset);
  const along = Cesium.Cartesian3.dot(offset, normal);
  const across2 = Cesium.Cartesian3.magnitudeSquared(offset) - along * along;
  if (across2 > radius * radius) return -Infinity;
  const at = ellipsoid.cartesianToCartographic(center, scratchCartographic);
  return at ? at.height + radius : Number.NaN;
}

/** The highest any loaded tile of `tileset` reaching the vertical is. */
function tilesetTop(tileset, surface, normal, ellipsoid) {
  let top = -Infinity;
  for (const tile of tilesetLoadedTiles(tileset)) {
    const own = sphereTop(tile.boundingSphere, surface, normal, ellipsoid);
    const content = tile.contentBoundingVolume?.boundingSphere;
    const inner = content
      ? sphereTop(content, surface, normal, ellipsoid)
      : -Infinity;
    if (Number.isNaN(own) || Number.isNaN(inner)) return Number.NaN;
    // Either volume reaching the vertical may hold what is drawn there.
    if (own > -Infinity || inner > -Infinity) top = Math.max(top, own, inner);
  }
  return top;
}

/** The highest any loaded globe tile over `cartographic` reaches. */
function globeTop(globe, cartographic) {
  let top = -Infinity;
  const stack = [...globeRootTiles(globe)];
  while (stack.length) {
    const tile = stack.pop();
    if (!Cesium.Rectangle.contains(tile.rectangle, cartographic)) continue;
    const data = tile.data;
    if (data) {
      const region = data.tileBoundingRegion;
      const mesh = data.renderedMesh ?? data.mesh;
      if (mesh || region) {
        if (!Number.isFinite(region?.maximumHeight)) return Number.NaN;
        top = Math.max(top, region.maximumHeight);
      }
    }
    stack.push(...globeTileChildrenMade(tile));
  }
  return top;
}

const isCollection = (primitive) =>
  typeof primitive?.get === 'function' && Number.isInteger(primitive.length);

/**
 * The highest anything a height sample at `cartographic` could find is, in
 * metres above the ellipsoid; -Infinity when nothing could be found there;
 * null when it cannot be bounded (see the module).
 * @param {object} scene Cesium Scene.
 * @param {object} cartographic Cesium Cartographic (radians).
 * @param {{globe: boolean, seenThrough: (primitive: object) => boolean}} options
 *   `globe`: whether the sample draws the globe; `seenThrough`: whether the
 *   sample hides a primitive.
 * @returns {number|null}
 */
export function surfaceCeiling(scene, cartographic, { globe, seenThrough }) {
  if ((scene.verticalExaggeration ?? 1) !== 1) return null;
  const ellipsoid = scene.ellipsoid ?? Cesium.Ellipsoid.WGS84;
  const at = Cesium.Cartographic.clone(cartographic, scratchCartographic);
  at.height = 0;
  const surface = ellipsoid.cartographicToCartesian(at, scratchSurface);
  const normal = ellipsoid.geodeticSurfaceNormal(surface, scratchNormal);
  let top = -Infinity;
  if (globe && scene.globe?.show) {
    const ground = globeTop(scene.globe, cartographic);
    if (Number.isNaN(ground)) return null;
    top = Math.max(top, ground);
  }
  const stack = [scene.primitives, scene.groundPrimitives];
  while (stack.length) {
    const primitive = stack.pop();
    if (!primitive || primitive.show === false) continue;
    if (primitive[NO_PICK_DRAWS] === true || seenThrough(primitive)) continue;
    if (primitive.isCesium3DTileset === true) {
      const tiles = tilesetTop(primitive, surface, normal, ellipsoid);
      if (Number.isNaN(tiles)) return null;
      top = Math.max(top, tiles);
      continue;
    }
    if (primitive instanceof Cesium.PrimitiveCollection) {
      for (let i = 0; i < primitive.length; i++) stack.push(primitive.get(i));
      continue;
    }
    // Any other collection with nothing in it draws nothing.
    if (isCollection(primitive) && primitive.length === 0) continue;
    return null;
  }
  return top;
}
