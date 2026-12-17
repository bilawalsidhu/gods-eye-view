import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { tileLocalToLonLat } from '../../tileMath.js';

// Bound the geometry retained for drawing, picking and Context per tile.
const MAX_TILE_VERTICES = 65_536;
/**
 * Once the budget left is below this, no more lines are read: a dense tile
 * would otherwise build every remaining line's geometry only to drop it.
 */
const MIN_LINE_BUDGET = 64;
/** Photo dots kept per tile: a thinned dense city tile holds ~12k. */
const MAX_TILE_IMAGES = 20_000;
/** The only zoom whose tiles carry the `image` layer. */
export const IMAGE_ZOOM = 14;

/** Newest first; a tie goes to the smaller id, then to the layer's order. */
function newestFirst(a, b) {
  return (
    b.capturedAt - a.capturedAt ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) ||
    a.index - b.index
  );
}

/**
 * The sequence layer's lines, newest first, whole: the vertex budget keeps
 * the newest lines that fit, and a line that does not fit is left out, never
 * cut; a shorter, older one may still fit. The same tile always gives the
 * same lines.
 */
function decodeSequences(layer, { x, y, z }) {
  const ranked = [];
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    const props = feature.properties || {};
    ranked.push({
      feature,
      index: i,
      id: String(props.id ?? feature.id ?? `${x}/${y}/${i}`),
      capturedAt: Number(props.captured_at) || 0,
      isPano: props.is_pano === true,
    });
  }
  ranked.sort(newestFirst);
  const sequences = [];
  let remaining = MAX_TILE_VERTICES;
  for (const { feature, id, capturedAt, isPano } of ranked) {
    if (remaining < MIN_LINE_BUDGET) break;
    // A sequence with a capture gap is a multi-line: keep each part as its
    // own line, so no straight segment is drawn across the gap.
    const lines = feature.loadGeometry().filter((line) => line.length >= 2);
    let count = 0;
    for (const line of lines) count += line.length;
    if (!count || count > remaining) continue;
    remaining -= count;
    sequences.push({
      id,
      capturedAt,
      isPano,
      parts: lines.map((line) =>
        line.map((point) =>
          tileLocalToLonLat(point.x, point.y, layer.extent, x, y, z),
        ),
      ),
    });
  }
  return sequences;
}

/** The z14 `image` layer's photos as dots, newest first, at most `MAX_TILE_IMAGES`. */
function decodeImages(layer, { x, y, z }) {
  const images = [];
  for (let i = 0; i < layer.length; i++) {
    const feature = layer.feature(i);
    const point = feature.loadGeometry()?.[0]?.[0];
    const props = feature.properties || {};
    const id = props.id ?? feature.id;
    if (!point || id === undefined || id === null) continue;
    const [lon, lat] = tileLocalToLonLat(
      point.x,
      point.y,
      layer.extent,
      x,
      y,
      z,
    );
    images.push({
      id: String(id),
      index: i,
      lon,
      lat,
      capturedAt: Number(props.captured_at) || 0,
      isPano: props.is_pano === true,
      sequenceId:
        props.sequence_id === undefined ? null : String(props.sequence_id),
      compassAngle: Number(props.compass_angle) || 0,
    });
  }
  images.sort(newestFirst);
  if (images.length > MAX_TILE_IMAGES) images.length = MAX_TILE_IMAGES;
  for (const image of images) delete image.index;
  return images;
}

/**
 * Decode a `mly1_public` coverage tile (z11–14) into sequences and, at z14,
 * photos: the server thins the `image` layer (which can hold >150k points)
 * to the dots drawn, and only z14 tiles carry it.
 * @param {Uint8Array} bytes
 * @param {{x:number,y:number,z:number}} address
 * @returns {{sequences: Array<object>, images: Array<object>}}
 */
export function decodeCoverageTile(bytes, address) {
  const result = { sequences: [], images: [] };
  if (!bytes || !bytes.length) return result;
  const tile = new VectorTile(new PbfReader(bytes));
  if (tile.layers.sequence)
    result.sequences = decodeSequences(tile.layers.sequence, address);
  if (address.z === IMAGE_ZOOM && tile.layers.image)
    result.images = decodeImages(tile.layers.image, address);
  return result;
}
