/**
 * A Data Library grid (`source.format: grid`) as one image to drape. Each
 * pixel samples the grid at its centre, between the four nearest cell
 * centres (bilinear, so a 1° field reads as a smooth field rather than as
 * squares), and takes its colour from `display.ramp`. Pure: no canvas and
 * no DOM; the grid layer (layers.js) puts the pixels on a canvas.
 */
import { hexColor } from '../render/color.js';
import { gridWrapsRound } from './formats.js';

/**
 * The image's longest side, at most, in pixels. WebGL 2 promises textures of
 * 2,048 a side; nearly every GPU in use takes 4,096.
 */
export const GRID_IMAGE_MAX_PX = 4096;
/**
 * The image's pixels, at most: 4,194,304 (2^22), 16 MiB of RGBA. The world
 * at 1° fits at eight pixels a cell side.
 */
export const GRID_IMAGE_MAX_PIXELS = 2 ** 22;
/**
 * Pixels per cell side, at most. Eight already smooth a 1° field at the
 * scales it is drawn at; more would only cost memory (the world at 1° is
 * 2,880 × 1,440 pixels, 16.6 MB).
 */
export const GRID_UPSCALE_MAX = 8;
/**
 * How far from a cell's centre, in cells on each axis, a cell at or above
 * the threshold paints even where the smooth field dips below it: its
 * middle half, so a lone cell shows without the field's rim stepping along
 * whole cells.
 */
export const GRID_CELL_CORE = 0.25;
/** Ramp steps from the first stop's value to the last's. */
const RAMP_STEPS = 256;

/**
 * The ramp as RGBA steps from its first stop's value to its last's: colour
 * and opacity interpolated linearly between stops, the opacity times the
 * whole drape's, and never below 1 of 255, so a value it colours always
 * shows, however faint the stops and the drape.
 * @param {Array<{ value: number, color: string, opacity?: number }>} ramp
 *   Validated stops, ascending.
 * @param {number} [opacity] `display.opacity`.
 * @returns {Uint8ClampedArray} 256 RGBA steps.
 */
export function gridRampLut(ramp, opacity = 1) {
  const stops = ramp.map((stop) => ({
    value: stop.value,
    rgb: hexColor(stop.color)
      .slice(0, 3)
      .map((channel) => channel * 255),
    alpha: (stop.opacity ?? 1) * opacity * 255,
  }));
  const first = stops[0].value;
  const span = stops.at(-1).value - first;
  const lut = new Uint8ClampedArray(RAMP_STEPS * 4);
  let k = 0;
  for (let i = 0; i < RAMP_STEPS; i++) {
    const value = first + (span * i) / (RAMP_STEPS - 1);
    while (k < stops.length - 2 && stops[k + 1].value < value) k += 1;
    const a = stops[k];
    const b = stops[k + 1];
    const t = Math.min(1, Math.max(0, (value - a.value) / (b.value - a.value)));
    for (let channel = 0; channel < 3; channel++)
      lut[i * 4 + channel] =
        a.rgb[channel] + (b.rgb[channel] - a.rgb[channel]) * t;
    lut[i * 4 + 3] = Math.max(1, a.alpha + (b.alpha - a.alpha) * t);
  }
  return lut;
}

/**
 * Where a grid's image goes: its box clamped to the globe, or the whole
 * world when its columns go once round it (a global grid, or a regional one
 * across the antimeridian), which then wrap, so no sliver at ±180 is left
 * undrawn.
 * @param {import('./formats.js').LibraryGrid} grid
 * @returns {{ west: number, south: number, east: number, north: number, wraps: boolean }}
 */
export function gridRectangle(grid) {
  const [lonStep] = grid.cellDegrees;
  const wraps = gridWrapsRound(grid.width, lonStep);
  return {
    west: wraps ? -180 : Math.max(-180, grid.west),
    south: Math.max(-90, grid.south),
    east: wraps ? 180 : Math.min(180, grid.east),
    north: Math.min(90, grid.north),
    wraps,
  };
}

const modulo = (value, size) => ((value % size) + size) % size;
/** The pixel at a share (0–1) of an image side of `pixels`. */
const pixelAt = (share, pixels) =>
  Math.min(pixels - 1, Math.max(0, Math.floor(share * pixels)));

/**
 * Where each pixel along one axis samples the grid: the cells either side
 * of its centre, how far it is from the first, and the nearest. Beyond the
 * outer cell centres an edge cell stands for its whole cell, unless the
 * axis wraps.
 */
function sampling(pixels, start, span, origin, step, cells, wraps) {
  const low = new Int32Array(pixels);
  const high = new Int32Array(pixels);
  const nearest = new Int32Array(pixels);
  const share = new Float64Array(pixels);
  for (let p = 0; p < pixels; p++) {
    // 0 at the first cell's centre.
    let at = (start + ((p + 0.5) / pixels) * span - origin) / step - 0.5;
    if (!wraps) at = Math.min(cells - 1, Math.max(0, at));
    const floor = Math.floor(at);
    share[p] = at - floor;
    low[p] = wraps ? modulo(floor, cells) : floor;
    high[p] = wraps ? modulo(floor + 1, cells) : Math.min(cells - 1, floor + 1);
    nearest[p] = wraps ? modulo(Math.round(at), cells) : Math.round(at);
  }
  return { low, high, nearest, share };
}

/**
 * The image of a grid over `gridRectangle`, north up. A pixel takes the
 * value at its centre: bilinear between the four nearest cells, or the
 * nearest cell's where one of them has no value, so a gap stays the size
 * of its cells. Values at or above `threshold` take the ramp's colour (the
 * first stop's below it, the last's above it); the rest, and cells with no
 * value, stay clear. A cell at or above the threshold always shows: where
 * the field dips below it within GRID_CELL_CORE of the cell's centre,
 * towards lower neighbours, the pixel takes the threshold's colour, and a
 * cell smaller than a pixel takes the pixel its centre falls in. Upscaled by whole pixels per cell,
 * up to GRID_UPSCALE_MAX, within GRID_IMAGE_MAX_PX a side and
 * GRID_IMAGE_MAX_PIXELS in all.
 * @param {import('./formats.js').LibraryGrid} grid
 * @param {{ threshold: number, ramp: object[], opacity?: number }} display
 * @returns {{ width: number, height: number, rgba: Uint8ClampedArray, rectangle: { west: number, south: number, east: number, north: number } }}
 */
export function libraryGridRaster(grid, display) {
  const { width: columns, height: rows } = grid;
  const [lonStep, latStep] = grid.cellDegrees;
  const { wraps, ...rectangle } = gridRectangle(grid);
  const spanDeg = rectangle.east - rectangle.west;
  const spanX = spanDeg / lonStep;
  const spanY = (rectangle.north - rectangle.south) / latStep;
  const fit = Math.min(
    GRID_IMAGE_MAX_PX / Math.max(spanX, spanY),
    Math.sqrt(GRID_IMAGE_MAX_PIXELS / (spanX * spanY)),
  );
  const scale = fit >= 1 ? Math.min(GRID_UPSCALE_MAX, Math.floor(fit)) : fit;
  // Whole pixels; rounded down instead where rounding would pass the cap.
  const sized = (whole) =>
    [spanX, spanY].map((span) =>
      Math.max(1, Math.min(GRID_IMAGE_MAX_PX, whole(span * scale))),
    );
  let [width, height] = sized(Math.round);
  if (width * height > GRID_IMAGE_MAX_PIXELS)
    [width, height] = sized(Math.floor);
  const across = sampling(
    width,
    rectangle.west,
    spanDeg,
    grid.west,
    lonStep,
    columns,
    wraps,
  );
  // Rows count from the north: walk the latitudes negated.
  const down = sampling(
    height,
    -rectangle.north,
    rectangle.north - rectangle.south,
    -grid.north,
    latStep,
    rows,
    false,
  );
  // Full precision, so a value equal to the threshold draws as it counts.
  const field = Float64Array.from(grid.values, (value) =>
    value === null ? NaN : value,
  );
  // The largest value in each row: a pixel row between two rows that never
  // reach the threshold stays clear without sampling.
  const rowMax = new Float64Array(rows).fill(-Infinity);
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) {
      const value = field[row * columns + column];
      if (value > rowMax[row]) rowMax[row] = value;
    }
  const { threshold, ramp } = display;
  const lut = gridRampLut(ramp, display.opacity ?? 1);
  const first = ramp[0].value;
  const last = ramp.at(-1).value;
  const toStep = (RAMP_STEPS - 1) / (last - first);
  const rgba = new Uint8ClampedArray(width * height * 4);
  /** Colour the pixel at `to` (its red byte) for `value`. */
  const put = (to, value) => {
    const from =
      4 *
      (value <= first
        ? 0
        : value >= last
          ? RAMP_STEPS - 1
          : Math.round((value - first) * toStep));
    rgba[to] = lut[from];
    rgba[to + 1] = lut[from + 1];
    rgba[to + 2] = lut[from + 2];
    rgba[to + 3] = lut[from + 3];
  };
  for (let y = 0; y < height; y++) {
    const top = down.low[y] * columns;
    const bottom = down.high[y] * columns;
    if (Math.max(rowMax[down.low[y]], rowMax[down.high[y]]) < threshold)
      continue;
    const nearestRow = down.nearest[y] * columns;
    const ty = down.share[y];
    for (let x = 0; x < width; x++) {
      const a = field[top + across.low[x]];
      const b = field[top + across.high[x]];
      const c = field[bottom + across.low[x]];
      const d = field[bottom + across.high[x]];
      const tx = across.share[x];
      const near = field[nearestRow + across.nearest[x]];
      const value =
        Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c) || Number.isNaN(d)
          ? near
          : (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
      // Near the centre of a cell at or above the threshold, never below
      // it; towards its edges the smooth field decides, so a field's rim
      // follows its contour instead of stepping cell by cell.
      if (value >= threshold) put((y * width + x) * 4, value);
      else if (
        near >= threshold &&
        Math.min(tx, 1 - tx) <= GRID_CELL_CORE &&
        Math.min(ty, 1 - ty) <= GRID_CELL_CORE
      )
        put((y * width + x) * 4, threshold);
    }
  }
  // A cell smaller than a pixel (a box too large for a pixel a cell, or a
  // sliver at a clamped edge) may hold no pixel centre: one at or above the
  // threshold takes the pixel its centre falls in, if that is still clear.
  const latSpan = rectangle.north - rectangle.south;
  for (let row = 0; row < rows; row++) {
    if (rowMax[row] < threshold) continue;
    const fromNorth = rectangle.north - grid.north + (row + 0.5) * latStep;
    const y = pixelAt(fromNorth / latSpan, height);
    for (let column = 0; column < columns; column++) {
      const value = field[row * columns + column];
      if (!(value >= threshold)) continue;
      const fromWest = grid.west + (column + 0.5) * lonStep - rectangle.west;
      const x = pixelAt(
        (wraps ? modulo(fromWest, 360) : fromWest) / spanDeg,
        width,
      );
      const to = (y * width + x) * 4;
      if (!rgba[to + 3]) put(to, value);
    }
  }
  return { width, height, rgba, rectangle };
}
