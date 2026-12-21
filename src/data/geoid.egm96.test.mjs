// The shipped EGM96 grid and geoid.js's lookup over it answer as
// egm96-universal's `meanSeaLevel` does: the same number, bit for bit, or the
// same error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { meanSeaLevel } from 'egm96-universal';
import { packageGridBytes } from '../../scripts/build-egm96-grid.mjs';
import { ensureGeoidReady, geoidHeight } from './geoid.js';

const ROWS = 721;
const COLS = 1440;

/** What a call gives back: its value, or its error's type and message. */
function answer(fn, lat, lon) {
  try {
    return { value: fn(lat, lon) };
  } catch (error) {
    return { error: `${error.constructor.name}: ${error.message}` };
  }
}

function assertSame(lat, lon) {
  const ours = answer(geoidHeight, lat, lon);
  const theirs = answer(meanSeaLevel, lat, lon);
  if ('error' in theirs || 'error' in ours) {
    assert.deepEqual(ours, theirs, `geoidHeight(${lat}, ${lon})`);
  } else if (!Object.is(ours.value, theirs.value)) {
    assert.fail(
      `geoidHeight(${lat}, ${lon}) = ${ours.value}, meanSeaLevel = ${theirs.value}`,
    );
  }
}

test('the shipped grid is the bytes egm96-universal decodes', () => {
  const shipped = readFileSync(
    new URL('./local_data/egm96/egm96_15.bin', import.meta.url),
  );
  assert.equal(shipped.length, ROWS * COLS * 2);
  assert.ok(shipped.equals(packageGridBytes()));
});

test('geoidHeight equals meanSeaLevel at every grid node', async () => {
  await ensureGeoidReady();
  for (let row = 0; row < ROWS; row++) {
    const lat = 90 - row * 0.25;
    for (let col = 0; col < COLS; col++) {
      assertSame(lat, col * 0.25);
      assertSame(lat, col * 0.25 - 180);
    }
  }
});

test('geoidHeight equals meanSeaLevel at 200,000 random points', async () => {
  await ensureGeoidReady();
  // A fixed seed (mulberry32), so a failure names a point that stays failing.
  let seed = 0x2093;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < 200_000; i++) {
    assertSame(random() * 180 - 90, random() * 720 - 360);
  }
});

test('geoidHeight equals meanSeaLevel at the edges, and throws as it does', async () => {
  await ensureGeoidReady();
  const lats = [
    90,
    -90,
    89.9999999,
    -89.9999999,
    89.75,
    -89.75,
    0,
    -0,
    1e-12,
    -1e-12,
    90.0000001,
    -90.0000001,
    90.25,
    -90.25,
    91,
    -91,
    135,
    -135,
    179.9999,
    180,
    -180,
    181,
    270,
    -270,
    360,
    450,
    1e6,
    -1e6,
    Number.MAX_VALUE,
    Infinity,
    -Infinity,
    NaN,
  ];
  const lons = [
    180,
    -180,
    179.9999999,
    -179.9999999,
    179.75,
    -179.75,
    0,
    -0,
    1e-12,
    -1e-12,
    359.75,
    359.9999999,
    360,
    -360,
    540,
    -540,
    720,
    1e6,
    -1e6,
    Number.MAX_VALUE,
    Infinity,
    -Infinity,
    NaN,
  ];
  for (const lat of lats) for (const lon of lons) assertSame(lat, lon);
});
