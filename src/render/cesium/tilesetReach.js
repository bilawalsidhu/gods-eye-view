/**
 * @module render/cesium/tilesetReach
 * @description Whether any of a 3D tileset could lie within a distance of a
 * point, from the bounding volumes of its tile tree: no GPU work, where a
 * height sample of the drawn scene waits for the GPU.
 *
 * Every tile's volume holds its content and its descendants, so a volume
 * out of reach leaves out all that is under it, and only those around the
 * point are opened. A tile in reach whose children are not known is counted
 * as surface, loaded or not: the answer errs towards "within". A tile's own
 * content may stand outside its children's volumes, so it counts too where it
 * can be drawn: beside its children, or in their place while any is not
 * loaded. So do the tiles drawn last (a tileset that skips levels draws
 * coarse tiles among finer ones); a pick leaves only its own in that list.
 */
import * as Cesium from 'cesium';
import { selectedTiles, tileVolume } from './internals.js';

/** Whether `tile`'s volume comes within `reach2` (m²) of `point`. */
function volumeWithin(tile, point, reach2) {
  const volume = tileVolume(tile);
  // Unknown: it may.
  if (typeof volume?.distanceSquaredTo !== 'function') return true;
  // Not a number counts as within.
  return !(volume.distanceSquaredTo(point) > reach2);
}

/**
 * Whether all `tile` would draw is loaded: what it holds, or under a tile
 * with nothing to draw of its own (an external tileset's), what follows it.
 */
function drawable(tile) {
  if (!tile.contentReady) return false;
  if (!tile.hasEmptyContent && !tile.hasTilesetContent) return true;
  const { children } = tile;
  for (let i = 0; i < children.length; i++)
    if (!drawable(children[i])) return false;
  return true;
}

/** Whether `tile`, with `children`, may be drawn itself. */
function drawsItself(tile, children) {
  if (!tile.contentReady || tile.hasEmptyContent || tile.hasTilesetContent)
    return false;
  if (tile.refine !== Cesium.Cesium3DTileRefine.REPLACE) return true;
  for (let i = 0; i < children.length; i++)
    if (!drawable(children[i])) return true;
  return false;
}

function treeWithin(tile, point, reach2) {
  if (!volumeWithin(tile, point, reach2)) return false;
  const children = tile.children;
  if (!children?.length || drawsItself(tile, children)) return true;
  for (let i = 0; i < children.length; i++)
    if (treeWithin(children[i], point, reach2)) return true;
  return false;
}

/**
 * Whether `tileset` may have something within `reachM` metres of `point`:
 * false only when nothing it draws or knows of can be. A tileset still
 * loading its root, or moved by a model matrix (its unvisited tiles' volumes
 * are then not up to date), may.
 * @param {object} tileset Cesium3DTileset.
 * @param {{x: number, y: number, z: number}} point ECEF.
 * @param {number} reachM
 * @returns {boolean}
 */
export function tilesetWithin(tileset, point, reachM) {
  const root = tileset.root;
  if (
    !root ||
    !Cesium.Matrix4.equals(tileset.modelMatrix, Cesium.Matrix4.IDENTITY)
  )
    return true;
  const reach2 = reachM * reachM;
  const drawn = selectedTiles(tileset);
  if (!drawn) return true;
  for (let i = 0; i < drawn.length; i++)
    if (volumeWithin(drawn[i], point, reach2)) return true;
  return treeWithin(root, point, reach2);
}
