import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_SAMPLES_PER_SIDE,
  cloudMask,
  cloudShare,
  countAt,
  projectSamples,
  samplePoints,
  sclLevel,
} from './sclCloud.js';

// A Sentinel-2 scene's SCL file as levelsOf lists it: 20 m, then four
// overviews, in 512 px blocks (UTM 33N, the tile around St. Pölten).
const ORIGIN = [499980, 5400000];
const SYNTH_LEVELS = [5490, 2745, 1373, 687, 344].map((width) => ({
  pixelSize: 20 * (5490 / width),
  width,
  height: width,
  origin: ORIGIN,
  image: { getTileWidth: () => 512, getTileHeight: () => 512 },
}));
const EPSG = 32633;
const around = (lon, lat, km) => {
  const dLat = km / 2 / 111.32;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  return {
    west: lon - dLon,
    south: lat - dLat,
    east: lon + dLon,
    north: lat + dLat,
  };
};
const KM1_BOX = around(15.62, 48.2, 1);
const KM200_BOX = around(15.62, 48.2, 200);
const xyOf = (box) => projectSamples(samplePoints(box), EPSG);
const blocksOf = ([x0, y0, x1, y1]) =>
  (Math.ceil(x1 / 512) - Math.floor(x0 / 512)) *
  (Math.ceil(y1 / 512) - Math.floor(y0 / 512));

/** One scene's read of `window` at `level`, its class from `classAt(col, row)`. */
function sceneOf(level, window, classAt) {
  const [x0, y0, x1, y1] = window;
  const width = x1 - x0;
  const values = new Uint8Array(width * (y1 - y0));
  for (let row = y0; row < y1; row++)
    for (let col = x0; col < x1; col++)
      values[(row - y0) * width + (col - x0)] = classAt(col, row);
  return {
    window,
    pixelSize: level.pixelSize,
    origin: level.origin,
    values,
    width,
  };
}

test('counts cloud, shadow and cirrus as cloud, snow as clear, no-data not at all', () => {
  const decided = Uint8Array.from([8, 9, 10, 3, 4, 5, 11, 11, 0, 0]);
  assert.deepEqual(cloudShare(decided), {
    cloudPct: 50,
    snowPct: 25,
    validPx: 8,
  });
});

test('no valid point gives a null figure', () => {
  assert.deepEqual(cloudShare(new Uint8Array(4)), {
    cloudPct: null,
    snowPct: null,
    validPx: 0,
  });
});

test('a 1 km box reads the full 20 m level', () => {
  const { overview, window } = sclLevel(SYNTH_LEVELS, xyOf(KM1_BOX));
  assert.equal(overview, 0);
  assert.ok(blocksOf(window) <= 4);
  // About 50 px of 20 m a side.
  assert.ok(window[2] - window[0] >= 49 && window[2] - window[0] <= 52);
});

test('a 200 km box reads the finest level with at most 4 blocks', () => {
  const xy = xyOf(KM200_BOX);
  const { overview, window } = sclLevel(SYNTH_LEVELS, xy);
  assert.equal(overview, 3);
  assert.ok(blocksOf(window) <= 4);
  assert.ok(blocksOf(sclLevel(SYNTH_LEVELS.slice(2, 3), xy).window) > 4);
});

test('the sample grid follows the box at 20 m, capped per side', () => {
  assert.ok(samplePoints(KM1_BOX).count >= 49 * 49);
  assert.equal(
    samplePoints(KM200_BOX).count,
    MAX_SAMPLES_PER_SIDE * MAX_SAMPLES_PER_SIDE,
  );
});

test('a point is decided by the first scene with a valid class', () => {
  const points = samplePoints(KM1_BOX);
  const xy = projectSamples(points, EPSG);
  const { window } = sclLevel(SYNTH_LEVELS, xy);
  const middle = (window[0] + window[2]) / 2;
  const decided = new Uint8Array(points.count);
  // Scene A: no data on the west half, cloud on the east half.
  countAt(
    points,
    xy,
    sceneOf(SYNTH_LEVELS[0], window, (col) => (col < middle ? 0 : 9)),
    decided,
  );
  // Scene B: clear vegetation everywhere; fills only what A left open.
  countAt(
    points,
    xy,
    sceneOf(SYNTH_LEVELS[0], window, () => 4),
    decided,
  );
  const share = cloudShare(decided);
  assert.equal(share.validPx, points.count);
  assert.ok(Math.abs(share.cloudPct - 50) < 3, `cloud ${share.cloudPct}`);
});

test('samples of a box across 180° wrap', () => {
  const { lons } = samplePoints({
    west: 179.95,
    south: -17,
    east: -179.95,
    north: -16.9,
  });
  assert.ok([...lons].every((lon) => lon >= -180 && lon < 180));
  assert.ok([...lons].some((lon) => lon > 179));
  assert.ok([...lons].some((lon) => lon < -179));
});

test('a box partly off the scene counts only covered points', () => {
  const points = samplePoints(KM1_BOX);
  const xy = projectSamples(points, EPSG);
  const full = sclLevel(SYNTH_LEVELS, xy).window;
  // A raster whose east edge runs through the middle of the box.
  const edge = Math.round((full[0] + full[2]) / 2);
  const level = { ...SYNTH_LEVELS[0], width: edge };
  const { window } = sclLevel([level], xy);
  assert.equal(window[2], edge);
  const decided = new Uint8Array(points.count);
  countAt(
    points,
    xy,
    sceneOf(level, window, () => 8),
    decided,
  );
  const share = cloudShare(decided);
  assert.equal(share.cloudPct, 100);
  assert.ok(Math.abs(share.validPx / points.count - 0.5) < 0.05);
});

test('a projection the UTM helper rejects gives no samples', () => {
  assert.equal(projectSamples(samplePoints(KM1_BOX), 4326), null);
});

test('the sample grid names its columns and rows', () => {
  const points = samplePoints(KM1_BOX);
  assert.equal(points.cols * points.rows, points.count);
  assert.equal(points.cols, points.rows, "a square box, a square grid");
  assert.ok(points.cols >= 50 && points.cols <= 51, "about one cell per 20 m");
  const wide = samplePoints(KM200_BOX);
  assert.equal(wide.cols, MAX_SAMPLES_PER_SIDE);
  assert.equal(wide.rows, MAX_SAMPLES_PER_SIDE);
});

test('the cloud mask marks the cells whose class counts as cloud', () => {
  // Classes row by row: shadow, vegetation, medium, high, cirrus, snow, no data, water.
  const decided = Uint8Array.from([3, 4, 8, 9, 10, 11, 0, 6]);
  const mask = cloudMask(decided, 4, 2);
  assert.equal(mask.cols, 4);
  assert.equal(mask.rows, 2);
  assert.deepEqual([...mask.cloud], [1, 0, 1, 1, 1, 0, 0, 0]);
  // The figure and the mask count the same cells.
  const share = cloudShare(decided);
  const cells = mask.cloud.reduce((sum, value) => sum + value, 0);
  assert.equal(share.cloudPct, (cells / share.validPx) * 100);
});
