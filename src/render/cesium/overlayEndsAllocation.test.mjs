/**
 * The horizon probes of a line drawn over the surface (`overlayEnds`,
 * draw.js) are made from the positions they pick, not from a point made of
 * every position: the same probes, and a long line moved every frame makes
 * up to 16 points, not one a position. The allocation test runs in a
 * predictable V8 of its own (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { overlayEnds } from './draw.js';
import { toCartesian } from './common.js';
import { predictableTests } from '../../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../../testSupport/allocationSampler.mjs';

/** `overlayEnds` as it was: every position made a point first. */
function overlayEndsBefore(positions, maxPicks = 16) {
  const flat = positions instanceof Float64Array;
  const all = [];
  const n = flat ? positions.length / 3 : positions.length;
  for (let i = 0; i < n; i++)
    all.push(
      flat
        ? new Cesium.Cartesian3(
            positions[i * 3],
            positions[i * 3 + 1],
            positions[i * 3 + 2],
          )
        : toCartesian(positions[i]),
    );
  if (!all.length) return [];
  const picks = Math.min(all.length, maxPicks);
  const probes = [];
  let previous = null;
  for (let k = 0; k < picks; k++) {
    const at = all[Math.round((k * (all.length - 1)) / Math.max(1, picks - 1))];
    if (previous) {
      const mid = Cesium.Cartesian3.midpoint(
        previous,
        at,
        new Cesium.Cartesian3(),
      );
      const radius =
        (Cesium.Cartesian3.magnitude(previous) +
          Cesium.Cartesian3.magnitude(at)) /
        2;
      if (Cesium.Cartesian3.magnitude(mid) > 0)
        probes.push(
          Cesium.Cartesian3.multiplyByScalar(
            Cesium.Cartesian3.normalize(mid, mid),
            radius,
            mid,
          ),
        );
    }
    probes.push(at);
    previous = at;
  }
  return probes;
}

/** Lines of `n` positions of each kind. */
function linesOf(n) {
  const places = Array.from({ length: n }, (_, k) => ({
    lon: -170 + k * 7.3,
    lat: 60 - k * 1.1,
    ...(k % 2 ? { height: k * 10.5 } : {}),
  }));
  const points = places.map((p) => toCartesian(p));
  const mixed = places.map((p, k) => (k % 3 ? p : toCartesian(p)));
  const packed = new Float64Array(n * 3);
  points.forEach((p, k) => packed.set([p.x, p.y, p.z], k * 3));
  // Antipodes and the centre: midpoints at the centre are left out.
  const opposite = [
    { x: 6.4e6, y: 0, z: 0 },
    { x: -6.4e6, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
  ].slice(0, Math.min(n, 3));
  return [places, points, mixed, packed, opposite];
}

test('the probes are those made from every position, for lines of every length and kind', () => {
  let compared = 0;
  for (let n = 0; n <= 60; n++)
    for (const positions of linesOf(n))
      for (const maxPicks of [16, 1, 2, 5, 40]) {
        assert.deepEqual(
          overlayEnds(positions, maxPicks),
          overlayEndsBefore(positions, maxPicks),
          `${n} positions, ${maxPicks} picks`,
        );
        compared++;
      }
  // Packed positions not whole triples: the last point takes zeros.
  for (const length of [1, 2, 4, 5, 7, 50])
    for (const maxPicks of [16, 2]) {
      const packed = Float64Array.from({ length }, (_, i) => 6.4e6 - i * 1e5);
      assert.deepEqual(
        overlayEnds(packed, maxPicks),
        overlayEndsBefore(packed, maxPicks),
      );
      compared++;
    }
  assert.ok(compared > 1000);
});

const POSITIONS = 400;
const CALLS = 200;

/** Bytes a call of `ends` takes on a long line, sampled under `frame`. */
async function bytesPerCall(ends) {
  const [places] = linesOf(POSITIONS);
  const frame = () => {
    for (let c = 0; c < CALLS; c++) ends(places);
  };
  for (let warm = 0; warm < 5; warm++) frame();
  const { bytes } = await sampleAllocations(frame);
  return bytes / CALLS;
}

const allocationTest = predictableTests(
  import.meta.url,
  'overlay ends: the allocation tests pass in a predictable V8',
);

allocationTest(
  'a long line’s probes make up to 16 points, not one a position',
  async () => {
    const after = await bytesPerCall(overlayEnds);
    const before = await bytesPerCall(overlayEndsBefore);
    // Up to 31 probes (16 picked, 15 between), however long the line,
    // against a point a position (400 here).
    assert.ok(after * 5 < before, `${after} B a call, ${before} before`);
  },
);
