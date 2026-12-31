import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { stacFields } from './stac.js';
import { matchBandLevels, readWindow } from './cogWorker.js';
import { paintIndex } from './tone.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';

afterEach(() => resetRecentImageryExtensionsForTests());

const NOTES = 'What this view shows.';
const EXTRA = ['nir', 'nir08', 'swir16', 'swir22'];

test('nothing registered: STAC fields ask for no extra bands', () => {
  const { include, exclude } = stacFields('S2');
  for (const name of EXTRA) {
    assert.ok(!include.includes(`assets.${name}.href`), name);
    assert.ok(exclude.includes(`assets.${name}`), name);
  }
});

test('a bands preset adds exactly its band hrefs', () => {
  registerRecentImageryExtensions({
    displays: [
      // prettier-ignore
      { id: 'ndbi', label: 'NDBI', kinds: ['optical'], products: ['S2'], notes: NOTES, recipe: { type: 'bands', op: 'nd', bands: ['swir16', 'nir'], ramp: [[-1, '#000000'], [1, '#ffffff']] } },
    ],
  });
  const { include, exclude } = stacFields('S2');
  const added = EXTRA.filter((name) => include.includes(`assets.${name}.href`));
  assert.deepEqual(added.sort(), ['nir', 'swir16']);
  assert.ok(!exclude.includes('assets.nir'));
  assert.ok(!exclude.includes('assets.swir16'));
  assert.ok(exclude.includes('assets.nir08'));
  assert.ok(exclude.includes('assets.swir22'));
  // Another product's fields are untouched.
  assert.equal(stacFields('S30'), null);
});

test('a bands preset naming a band outside the list is refused', () => {
  assert.throws(
    () =>
      registerRecentImageryExtensions({
        displays: [
          // prettier-ignore
          { id: 're', label: 'Red edge', kinds: ['optical'], products: ['S2'], notes: NOTES, recipe: { type: 'bands', op: 'nd', bands: ['rededge1', 'red'], ramp: [[-1, '#000000'], [1, '#ffffff']] } },
        ],
      }),
    /needs 2 of red, green, blue, nir, nir08, swir16, swir22/,
  );
});

test('paintIndex colours -1, 0 and 1 by the ramp ends and middle', () => {
  const paint = paintIndex([
    [-1, '#0000ff'],
    [0, '#ffffff'],
    [1, '#00ff00'],
  ]);
  const at = (a, b) => {
    const rgba = new Uint8ClampedArray(4);
    const drawn = paint([Uint16Array.of(a), Uint16Array.of(b)], 0, rgba, 0);
    return drawn ? [...rgba] : null;
  };
  assert.deepEqual(at(1, 30000), [0, 0, 255, 255], '-1');
  assert.deepEqual(at(2000, 2000), [255, 255, 255, 255], '0');
  assert.deepEqual(at(30000, 1), [0, 255, 0, 255], '1');
  // Half way from 0 to 1 is half way between the colours.
  assert.deepEqual(at(3000, 1000), [128, 255, 128, 255], '0.5');
  assert.equal(at(0, 0), null, 'both bands 0 is no data');
});

test('paintIndex leaves a pixel with either band 0 transparent', () => {
  const paint = paintIndex([
    [-1, '#000000'],
    [1, '#00ff00'],
  ]);
  const drawn = (a, b) =>
    paint(
      [Uint16Array.of(a), Uint16Array.of(b)],
      0,
      new Uint8ClampedArray(4),
      0,
    );
  // One band's no-data fill would otherwise read as an index extreme.
  assert.equal(drawn(0, 3000), false);
  assert.equal(drawn(3000, 0), false);
  assert.equal(drawn(2000, 2000), true);
});

/** A one-sample 16-bit image whose pixel (col, row) holds valueAt(col, row). */
function band(width, height, pixelSize, valueAt) {
  const reads = [];
  return {
    reads,
    image: {
      reads,
      async readRasters({ window: [x0, y0, x1, y1] }) {
        reads.push([x0, y0, x1, y1]);
        const w = x1 - x0;
        const h = y1 - y0;
        const out = [
          Uint16Array.from({ length: w * h }, (_, k) =>
            valueAt(x0 + (k % w), y0 + Math.floor(k / w)),
          ),
        ];
        out.width = w;
        out.height = h;
        return out;
      },
    },
    level: { width, height, pixelSize, origin: [0, 0] },
  };
}

test('a 20 m band lines up with a 10 m band', async () => {
  const fine = band(4, 4, 10, (col, row) => col + row * 4);
  const coarse = band(2, 2, 20, (col, row) => 100 + col + row * 2);
  const levels = matchBandLevels([
    { levels: [{ ...fine.level, image: fine.image }] },
    { levels: [{ ...coarse.level, image: coarse.image }] },
  ]);
  assert.equal(levels.length, 1);
  assert.equal(levels[0].width, 4, 'the grid is the 10 m band’s');
  const result = await readWindow(
    { levels },
    { overview: 0, window: [1, 1, 3, 3], width: 2, height: 2 },
  );
  assert.equal(result.width, 2);
  assert.equal(result.height, 2);
  assert.deepEqual([...result.bands[0]], [5, 6, 9, 10]);
  // Window halved and rounded out, then each 20 m pixel covers 2 × 2.
  assert.deepEqual(coarse.reads, [[0, 0, 2, 2]]);
  assert.deepEqual([...result.bands[1]], [100, 101, 102, 103]);
});
