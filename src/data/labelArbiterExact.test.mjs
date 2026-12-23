/**
 * `SpatialHash.neighborVectorExcludingOwnerAt` answers bit for bit as it
 * did before its running sums were kept in a Float64Array
 * (`ReferenceHash` keeps that version), over icons and contacts anywhere,
 * NaN, infinities, signed zeros and coordinates past the clamped cells
 * included, each number compared with `Object.is`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SpatialHash } from './labelArbiter.js';
import { rng } from '../testSupport/rng.mjs';

/** The method as it was, its sums carried in local variables. */
class ReferenceHash extends SpatialHash {
  neighborVectorExcludingOwnerAt(at, radiusPx, excludeA, excludeB, out) {
    const cx = at[0];
    const cy = at[1];
    out.dx = 0;
    out.dy = 0;
    out.magnitude = 0;
    out.count = 0;
    const invSize = 1 / this.cellSize;
    const invRadius = 1 / radiusPx;
    const r2 = radiusPx * radiusPx;
    const x0 = Math.floor((cx - radiusPx) * invSize);
    const y0 = Math.floor((cy - radiusPx) * invSize);
    const x1 = Math.floor((cx + radiusPx) * invSize);
    const y1 = Math.floor((cy + radiusPx) * invSize);
    const hasExclude = excludeA !== '' && excludeA != null;
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const bucket = this.cells.get(this._cellKey(x, y));
        if (!bucket || bucket.generation !== this.generation) continue;
        const tagsA = bucket.tagsA;
        const tagsB = bucket.tagsB;
        const rects = bucket.rects;
        for (let i = 0; i < bucket.count; i++) {
          if (
            hasExclude &&
            tagsA &&
            tagsA[i] === excludeA &&
            tagsB[i] === excludeB
          ) {
            continue;
          }
          const r = rects[i];
          const rcx = r.x + r.w * 0.5;
          const rcy = r.y + r.h * 0.5;
          if (
            Math.floor(rcx * invSize) !== x ||
            Math.floor(rcy * invSize) !== y
          ) {
            continue;
          }
          const dx = rcx - cx;
          const dy = rcy - cy;
          const d2 = dx * dx + dy * dy;
          if (d2 <= 1 || d2 > r2) continue;
          const d = Math.sqrt(d2);
          // Smooth quadratic falloff `(1 - d/R)^2` avoids cliff jumps at the
          // outer radius and preserves true magnitude so cancelling neighbors
          // never normalize a 1 px residual into a full-strength 180° flip.
          const falloff = 1 - d * invRadius;
          const weight = (falloff * falloff) / d;
          sumX += dx * weight;
          sumY += dy * weight;
          count++;
        }
      }
    }
    if (count > 0) {
      const len = Math.sqrt(sumX * sumX + sumY * sumY);
      if (len > 0.04) {
        out.dx = sumX / len;
        out.dy = sumY / len;
        out.magnitude = len < 1 ? len : 1;
        out.count = count;
      }
    }
    return out;
  }
}

const SPECIAL = [
  NaN,
  0,
  -0,
  Infinity,
  -Infinity,
  5e-324,
  -1e-40,
  1e300,
  -1e300,
  262_144,
  -262_144,
  262_200.5,
  -262_200.5,
  31.999,
  32,
  -32,
];
const random = rng(2093);
const pick = (list) => list[Math.floor(random() * list.length)];
const coordinate = () => {
  const r = random();
  if (r < 0.1) return pick(SPECIAL);
  if (r < 0.8) return random() * 1200 - 100;
  return (random() * 2 - 1) * 600_000;
};
// Widths odd but small: a rectangle is added to every cell it spans.
const WIDTHS = [NaN, 0, -0, 5e-324, 31.999, 32, 64.5];
const KEYS = ['dx', 'dy', 'magnitude', 'count'];

test('the crowding vector is bit for bit what it was', () => {
  const radii = [96, 40, 0.5, 0, -5, NaN, Infinity, 1e6];
  let weighed = 0;
  for (let trial = 0; trial < 60; trial++) {
    const now = new SpatialHash();
    const before = new ReferenceHash();
    const tags = [];
    const icons = 50 + Math.floor(random() * 400);
    for (let i = 0; i < icons; i++) {
      const rect = {
        x: coordinate(),
        y: coordinate(),
        w: random() < 0.05 ? pick(WIDTHS) : 22,
        h: 18,
      };
      // Some far from every other, some in a crowd.
      if (i % 3 === 0) {
        rect.x = 500 + random() * 100;
        rect.y = 400 + random() * 100;
      }
      const tag = [i % 2 === 0 ? 'flights' : 'vessels', `id-${i}`];
      tags.push(tag);
      // Folded cells hold every rectangle past the edge: kept few.
      if (Math.abs(rect.x) > 1e5 || Math.abs(rect.y) > 1e5) {
        rect.w = 1;
        rect.h = 1;
      }
      if (!(Math.abs(rect.x) < 1e9 && Math.abs(rect.y) < 1e9)) continue;
      now.addTagged(rect, tag[0], tag[1]);
      before.addTagged(rect, tag[0], tag[1]);
    }
    const at = new Float64Array(2);
    const a = { dx: 0, dy: 0, magnitude: 0, count: 0 };
    const b = { dx: 0, dy: 0, magnitude: 0, count: 0 };
    for (let k = 0; k < 200; k++) {
      at[0] = k % 4 === 0 ? 500 + random() * 100 : coordinate();
      at[1] = k % 4 === 0 ? 400 + random() * 100 : coordinate();
      // Contacts so far off the cells are not asked: the walk is per cell.
      if (!(Math.abs(at[0]) < 1e6 && Math.abs(at[1]) < 1e6)) continue;
      const radius = pick(radii);
      if (radius > 1000) continue;
      const tag = k % 5 === 0 ? ['', null] : pick(tags);
      now.neighborVectorExcludingOwnerAt(at, radius, tag[0], tag[1], a);
      before.neighborVectorExcludingOwnerAt(at, radius, tag[0], tag[1], b);
      for (const key of KEYS)
        assert.ok(
          Object.is(a[key], b[key]),
          `${key} at ${at} r ${radius}: ${JSON.stringify([a, b])}`,
        );
      if (a.count > 1) weighed++;
    }
  }
  assert.ok(weighed > 100, `${weighed} contacts weighed neighbours`);
});

test('cell keys stay Smis in a 31-bit Smi V8 (as Chrome builds it)', () => {
  const hash = new SpatialHash();
  const cells = [
    ...[0, 1, -1, 8191, 8192, -8192, -8193, 1e9, -1e9, 2 ** 31, -(2 ** 31)],
    ...Array.from({ length: 2000 }, () => Math.floor(coordinate() / 32)),
  ];
  for (const x of cells)
    for (const y of cells.slice(0, 40)) {
      const key = hash._cellKey(x, y);
      assert.ok(
        Number.isInteger(key) && key >= -(2 ** 30) && key < 2 ** 30,
        `${x}, ${y}: ${key}`,
      );
    }
});
