import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GRID_IMAGE_MAX_PIXELS,
  GRID_IMAGE_MAX_PX,
  gridRampLut,
  gridRectangle,
  libraryGridRaster,
} from './gridRaster.js';

/** A grid as parseLibraryGrid returns it, from rows listed north first. */
function grid(rows, { west = 0, north = 20, step = 10 } = {}) {
  const height = rows.length;
  const width = rows[0].length;
  return {
    type: 'grid',
    west,
    south: north - height * step,
    east: west + width * step,
    north,
    width,
    height,
    cellDegrees: [step, step],
    values: rows.flat().map((value) => (value === null ? NaN : value)),
  };
}
const RAMP = [
  { value: 3, color: '#2bd94f', opacity: 0.5 },
  { value: 90, color: '#e8453c', opacity: 1 },
];
const pixel = (raster, x, y) => {
  const at = (y * raster.width + x) * 4;
  return [...raster.rgba.subarray(at, at + 4)];
};

test('the ramp interpolates colour and opacity, times the drape opacity', () => {
  const lut = gridRampLut(
    [
      { value: 0, color: '#000000', opacity: 0 },
      { value: 5, color: '#00ff00' },
      { value: 10, color: '#0000ff', opacity: 1 },
    ],
    0.5,
  );
  assert.equal(lut.length, 256 * 4);
  // The faintest step still shows: 1 of 255, never clear.
  assert.deepEqual([...lut.subarray(0, 4)], [0, 0, 0, 1]);
  // Either side of the middle stop: its green, at half the drape.
  assert.ok(lut[127 * 4 + 1] >= 253 && lut[128 * 4 + 1] >= 253);
  assert.ok(Math.abs(lut[128 * 4 + 3] - 128) <= 1);
  assert.deepEqual([...lut.subarray(255 * 4)], [0, 0, 255, 128]);
  // Halfway to the middle stop: half its green, half its opacity.
  assert.ok(Math.abs(lut[64 * 4 + 1] - 128) <= 2);
  assert.ok(Math.abs(lut[64 * 4 + 3] - 64) <= 2);
});

test('a grid image is north up and leaves low and missing cells clear', () => {
  const raster = libraryGridRaster(
    grid([
      [50, 50, null, 90],
      [1, 1, 1, 1],
    ]),
    { threshold: 3, ramp: RAMP },
  );
  // 4 × 2 cells of 10°, eight pixels a cell side.
  assert.equal(raster.width, 32);
  assert.equal(raster.height, 16);
  assert.deepEqual(raster.rectangle, {
    west: 0,
    south: 0,
    east: 40,
    north: 20,
  });
  // The northern row draws in the top rows of pixels.
  assert.ok(pixel(raster, 4, 1)[3] > 0);
  assert.deepEqual(pixel(raster, 4, 14), [0, 0, 0, 0]);
  // A cell with no value stays clear, at its own size.
  assert.deepEqual(pixel(raster, 20, 1), [0, 0, 0, 0]);
  // The top value takes the ramp's last colour, at its full opacity.
  assert.deepEqual(pixel(raster, 31, 0), [0xe8, 0x45, 0x3c, 255]);
});

test('values past either end of the ramp take its end colours', () => {
  const ramp = [
    { value: 10, color: '#2bd94f', opacity: 0.4 },
    { value: 20, color: '#e8453c' },
  ];
  const raster = libraryGridRaster(
    grid([
      [5, 5],
      [5, 5],
    ]),
    { threshold: 4, ramp, opacity: 0.5 },
  );
  assert.deepEqual(pixel(raster, 0, 0), [0x2b, 0xd9, 0x4f, 51]);
  const high = libraryGridRaster(
    grid([
      [100, 100],
      [100, 100],
    ]),
    { threshold: 4, ramp },
  );
  assert.deepEqual(pixel(high, 0, 0), [0xe8, 0x45, 0x3c, 255]);
});

test('between cells the value is bilinear, so a field reads smooth', () => {
  const raster = libraryGridRaster(grid([[10, 90]]), {
    threshold: 3,
    ramp: RAMP,
  });
  // Across the two cell centres the colour climbs, pixel by pixel.
  const red = Array.from({ length: 16 }, (_, x) => pixel(raster, x, 4)[0]);
  for (let x = 1; x < red.length; x++) assert.ok(red[x] >= red[x - 1]);
  assert.ok(red[4] < red[8] && red[8] < red[12]);
});

test('a world grid wraps at the antimeridian, so no seam is left', () => {
  // 30° cells centred on −180 … 150: twelve columns, once round.
  const values = Array.from({ length: 12 }, (_, i) => (i === 0 ? 10 : 0));
  const world = grid([values, values, values], {
    west: -195,
    north: 90,
    step: 60,
  });
  world.cellDegrees = [30, 60];
  world.east = world.west + 12 * 30;
  assert.deepEqual(gridRectangle(world), {
    west: -180,
    south: -90,
    east: 180,
    north: 90,
    wraps: true,
  });
  const raster = libraryGridRaster(world, { threshold: 3, ramp: RAMP });
  assert.deepEqual(raster.rectangle, {
    west: -180,
    south: -90,
    east: 180,
    north: 90,
  });
  // The cell on −180 shows at both edges of the image.
  assert.ok(pixel(raster, 0, 10)[3] > 0);
  assert.ok(pixel(raster, raster.width - 1, 10)[3] > 0);
  assert.deepEqual(pixel(raster, raster.width / 2, 10), [0, 0, 0, 0]);
});

test('a regional grid drapes over its own box, clamped to the globe', () => {
  assert.deepEqual(
    gridRectangle(grid([[5, 5]], { west: -10.5, north: 90.5, step: 1 })),
    { west: -10.5, south: 89.5, east: -8.5, north: 90, wraps: false },
  );
});

test('a grid image stays within its side and pixel caps', () => {
  const wide = {
    ...grid([[5]], { west: -50, north: 0.04, step: 0.02 }),
    width: 5000,
    height: 2,
    east: 50,
    south: 0,
    values: new Array(10_000).fill(5),
  };
  const raster = libraryGridRaster(wide, { threshold: 3, ramp: RAMP });
  assert.equal(raster.width, GRID_IMAGE_MAX_PX);
  assert.equal(raster.height, 2);
  assert.equal(raster.rgba.length, raster.width * raster.height * 4);
  // 1,024 cells a side would take four pixels a cell side; the pixel cap
  // leaves two.
  const square = {
    ...grid([[0]], { west: 0, north: 10.24, step: 0.01 }),
    width: 1024,
    height: 1024,
    east: 10.24,
    south: 0,
    values: new Array(1024 * 1024).fill(0),
  };
  const capped = libraryGridRaster(square, { threshold: 3, ramp: RAMP });
  assert.deepEqual([capped.width, capped.height], [2048, 2048]);
  assert.equal(capped.width * capped.height, GRID_IMAGE_MAX_PIXELS);
  // The world at 1° (NOAA's OVATION) keeps eight pixels a cell side.
  const world = {
    ...grid([[0]], { west: -180.5, north: 90.5, step: 1 }),
    width: 360,
    height: 181,
    east: 179.5,
    south: -90.5,
    values: new Array(360 * 181).fill(0),
  };
  const ovation = libraryGridRaster(world, { threshold: 3, ramp: RAMP });
  assert.deepEqual([ovation.width, ovation.height], [2880, 1440]);
});

test('every cell at or above the threshold shows its own core', () => {
  // One cell at the threshold among zeros: the field between it and its
  // neighbours dips below, yet the middle half of its cell fills in the
  // threshold's colour.
  const raster = libraryGridRaster(
    grid([
      [0, 0, 0],
      [0, 3, 0],
      [0, 0, 0],
    ]),
    { threshold: 3, ramp: RAMP },
  );
  assert.deepEqual([raster.width, raster.height], [24, 24]);
  let drawn = 0;
  for (let y = 0; y < raster.height; y++)
    for (let x = 0; x < raster.width; x++) {
      const inside = x >= 10 && x < 14 && y >= 10 && y < 14;
      if (pixel(raster, x, y)[3]) drawn += 1;
      assert.deepEqual(
        pixel(raster, x, y),
        inside ? [0x2b, 0xd9, 0x4f, 128] : [0, 0, 0, 0],
        `${x}, ${y}`,
      );
    }
  assert.equal(drawn, 16);
  // A cell narrower than a pixel, one no pixel centre falls in, still
  // takes the pixel its own centre is in.
  const values = new Array(5000).fill(0);
  values[2469] = 5;
  const narrow = libraryGridRaster(
    {
      ...grid([[0]], { west: -0.005, north: 0.005, step: 0.01 }),
      width: 5000,
      east: 49.995,
      values,
    },
    { threshold: 3, ramp: RAMP },
  );
  assert.equal(narrow.width, GRID_IMAGE_MAX_PX);
  let shown = 0;
  for (let x = 0; x < narrow.width; x++) if (pixel(narrow, x, 0)[3]) shown += 1;
  assert.equal(shown, 1);
});

test('a cell at or above the threshold is never painted clear, however faint', () => {
  // Stops at 0.001 opacity under a drape at 0.01: well below one step of
  // alpha, yet every pixel a counted cell paints keeps one.
  const faint = {
    threshold: 3,
    ramp: RAMP.map((stop) => ({ ...stop, opacity: 0.001 })),
    opacity: 0.01,
  };
  const raster = libraryGridRaster(
    grid([
      [0, 0, 0],
      [0, 3, 0],
      [0, 0, 0],
    ]),
    faint,
  );
  let drawn = 0;
  for (let at = 3; at < raster.rgba.length; at += 4)
    if (raster.rgba[at]) drawn += 1;
  assert.equal(drawn, 16);
  assert.deepEqual(pixel(raster, 12, 12), [0x2b, 0xd9, 0x4f, 1]);
  // A cell narrower than a pixel, painted by the pass after, too.
  const values = new Array(5000).fill(0);
  values[2469] = 5;
  const narrow = libraryGridRaster(
    {
      ...grid([[0]], { west: -0.005, north: 0.005, step: 0.01 }),
      width: 5000,
      east: 49.995,
      values,
    },
    faint,
  );
  let shown = 0;
  for (let x = 0; x < narrow.width; x++) if (pixel(narrow, x, 0)[3]) shown += 1;
  assert.equal(shown, 1);
});

test('a value equal to the threshold draws, as the row counts it', () => {
  const raster = libraryGridRaster(grid([[0.7, 0.7]]), {
    threshold: 0.7,
    ramp: [
      { value: 0.7, color: '#2bd94f' },
      { value: 1, color: '#e8453c' },
    ],
  });
  assert.deepEqual(pixel(raster, 0, 0), [0x2b, 0xd9, 0x4f, 255]);
});
