import assert from 'node:assert/strict';
import test from 'node:test';
import {
  rhumbPositionCount,
  smoothCablePath,
  unwrapLongitudes,
} from './geometry.js';
import { toRadians } from '../../geo/vector.js';

const deg = (lon, lat) => ({ lon: toRadians(lon), lat: toRadians(lat) });

test('surveyed and partial paths pass through untouched', () => {
  const path = [deg(-40, 35), deg(-39.75, 35), deg(-39.75, 35.25)];
  assert.equal(smoothCablePath(path, { mode: null }), path);
  assert.equal(smoothCablePath(path, { mode: 'surveyed' }), path);
  assert.equal(smoothCablePath(path, { mode: 'partial' }), path);
});

test('stylized sea-grid right-angle bends are smoothed with exact endpoints and bounded vertices', () => {
  const raw = [
    deg(-40.0, 35.0),
    deg(-39.75, 35.0),
    deg(-39.75, 35.25),
    deg(-39.5, 35.25),
    deg(-39.5, 35.5),
  ];
  const smoothed = smoothCablePath(raw, { mode: 'stylized', granularity: 9999 });
  assert.deepEqual(smoothed[0], raw[0], 'start endpoint is exact');
  assert.deepEqual(smoothed.at(-1), raw.at(-1), 'end endpoint is exact');
  assert.ok(smoothed.length > raw.length, 'corners are chamfered/rounded');
  const baseline = rhumbPositionCount(raw, 9999);
  const actual = rhumbPositionCount(smoothed, 9999);
  assert.ok(
    actual <= Math.floor(baseline * 1.12) + 4,
    `densified positions (${actual}) stay within budget of baseline (${baseline})`,
  );
});

test('antimeridian crossings unwrap cleanly in both directions and stay wrapped in [-pi, pi]', () => {
  const eastToWest = [
    deg(179.75, 10.0),
    deg(-179.75, 10.0),
    deg(-179.75, 10.5),
  ];
  const westToEast = [...eastToWest].reverse();
  const alreadyUnwrapped = [
    deg(179.75, 10.0),
    deg(180.25, 10.0),
    deg(180.25, 10.5),
  ];

  for (const input of [eastToWest, westToEast, alreadyUnwrapped]) {
    const out = smoothCablePath(input, { mode: 'stylized', granularity: 9999 });
    assert.deepEqual(out[0], input[0]);
    assert.deepEqual(out.at(-1), input.at(-1));
    assert.ok(out.length > input.length);
    for (let i = 1; i < out.length - 1; i++) {
      assert.ok(
        Number.isFinite(out[i].lon) &&
          Math.abs(out[i].lon) <= Math.PI + 1e-12 &&
          Math.abs(out[i].lon) > (179 * Math.PI) / 180,
        `interior point ${i} stays near the antimeridian without wrapping across the globe`,
      );
    }
  }
});

test('duplicate vertices, hairpin reversals, and polar neighborhoods stay finite and safe', () => {
  const dup = unwrapLongitudes([
    deg(10, 20),
    deg(10, 20),
    deg(10.5, 20),
    deg(10.5, 20),
  ]);
  assert.equal(dup.length, 2);

  const hairpin = [deg(0, 0), deg(1, 0), deg(0, 0)];
  const smoothedHairpin = smoothCablePath(hairpin, { mode: 'stylized' });
  assert.equal(smoothedHairpin.length, 3, '180-degree reversal is not chamfered');

  const polar = [deg(-179, 89), deg(179, 89.5), deg(178, 89)];
  const smoothedPolar = smoothCablePath(polar, { mode: 'stylized' });
  assert.deepEqual(smoothedPolar[0], polar[0]);
  assert.deepEqual(smoothedPolar.at(-1), polar.at(-1));
  assert.ok(
    smoothedPolar.every(
      (p) => Number.isFinite(p.lon) && Number.isFinite(p.lat),
    ),
  );
});

test('exact 180-degree unwrapped leg never reverses direction around Earth', () => {
  const input = [deg(270, 0), deg(90, 0), deg(90, 1)];
  const out = smoothCablePath(input, { mode: 'stylized', granularity: 9999 });
  assert.deepEqual(out[0], input[0]);
  assert.deepEqual(out.at(-1), input.at(-1));
  // Corner adjacent to the exact 180-degree leg is left un-cut so the leg
  // stays identical to the source path.
  assert.equal(out.length, input.length);
  assert.deepEqual(out[1], deg(90, 0));
});
