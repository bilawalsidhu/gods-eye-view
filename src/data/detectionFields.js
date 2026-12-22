/**
 * @module data/detectionFields
 * @description The fields detection (`detection.js`) writes on a layer's
 * detection objects as it paints them, for a layer to declare when it makes
 * one.
 *
 * Detection adds these as it first needs each one, so the objects of one
 * layer came to differ in which they had and in what order: many shapes.
 * A property store into objects of more than four shapes boxes every number
 * it writes into a new heap number (an object's `lon` and `lat` a pass, its
 * bracket size), where objects of one shape are written in place. A layer
 * that makes its objects with the same fields in the same order, then these,
 * keeps them one shape.
 */

/**
 * Declare detection's fields on a newly made detection object, each
 * undefined (as unwritten) until detection writes it.
 * @param {object} object
 */
export function declareDetectionFields(object) {
  // Which layer gave it (detection.js `_layerId`).
  object._layerId = undefined;
  // Its box's paint state, or null when its box is cached away.
  object._boxState = undefined;
  // The paint frame it was last protected in.
  object._protectedPaintStamp = undefined;
  // Its detection key, and the layer and source it was made for.
  object._detKey = undefined;
  object._detKeyLayer = undefined;
  object._detKeySource = undefined;
  // Its admission band (0 to 8) in the cohort pass.
  object._cohortBand = undefined;
  // Its cohort hash, and the layer and source it was made for.
  object._cohortHash = undefined;
  object._cohortHashLayer = undefined;
  object._cohortHashSource = undefined;
  // The label grid cell it was last placed in, and when.
  object._labelCellX = undefined;
  object._labelCellY = undefined;
  object._labelCellStamp = undefined;
}
