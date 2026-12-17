import test from 'node:test';
import assert from 'node:assert/strict';
import { capOutlineVertices, polygonRingsIntersect } from './outlineSelect.js';

/** The pairwise edge test, as written in outlineSelect.js. */
const side = (p, q, r) =>
  (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
const within = (p, q, r) =>
  r[0] >= Math.min(p[0], q[0]) &&
  r[0] <= Math.max(p[0], q[0]) &&
  r[1] >= Math.min(p[1], q[1]) &&
  r[1] <= Math.max(p[1], q[1]);
function edgesMeet(a, b, c, d) {
  if (
    Math.max(a[0], b[0]) < Math.min(c[0], d[0]) ||
    Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
    Math.max(a[1], b[1]) < Math.min(c[1], d[1]) ||
    Math.max(c[1], d[1]) < Math.min(a[1], b[1])
  )
    return false;
  const ac = side(a, b, c);
  const ad = side(a, b, d);
  const ca = side(c, d, a);
  const cb = side(c, d, b);
  return (
    (ac === 0 && within(a, b, c)) ||
    (ad === 0 && within(a, b, d)) ||
    (ca === 0 && within(c, d, a)) ||
    (cb === 0 && within(c, d, b)) ||
    (ac > 0 !== ad > 0 && ca > 0 !== cb > 0)
  );
}

/**
 * The every-pair check the tree replaced: each ring against itself (edges
 * sharing a vertex skipped) and every ring against every other.
 */
function referenceRingsIntersect(rings) {
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 1; i < ring.length; i++)
      for (let j = i + 2; j < ring.length; j++) {
        if (i === 1 && j === ring.length - 1) continue;
        if (edgesMeet(ring[i - 1], ring[i], ring[j - 1], ring[j])) return true;
      }
    for (let s = 0; s < r; s++) {
      const other = rings[s];
      for (let i = 1; i < other.length; i++)
        for (let j = 1; j < ring.length; j++)
          if (edgesMeet(other[i - 1], other[i], ring[j - 1], ring[j]))
            return true;
    }
  }
  return false;
}

/** A closed star ring: `points` tips at radius `outer`, valleys at `inner`. */
function star(cx, cy, points, outer, inner, twist = 0) {
  const ring = [];
  for (let i = 0; i < points * 2; i++) {
    const a = (i / (points * 2)) * Math.PI * 2 + twist;
    const r = i % 2 ? inner : outer;
    ring.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  ring.push(ring[0]);
  return ring;
}

test('the edge tree finds exactly the crossings and touches the every-pair check finds', () => {
  // A fixed xorshift sequence: the same rings on every run.
  let seed = 0x2545f491;
  const next = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 0x100000000;
  };
  // Small integer grids make shared vertices, collinear overlaps and touches
  // common, besides ordinary crossings.
  const ring = (count, size) => {
    const out = [];
    for (let i = 0; i < count; i++)
      out.push([Math.floor(next() * size), Math.floor(next() * size)]);
    out.push(out[0]);
    return out;
  };
  let crossed = 0;
  for (let i = 0; i < 3000; i++) {
    const size = 3 + Math.floor(next() * 40);
    const rings = Array.from({ length: 1 + Math.floor(next() * 3) }, () =>
      ring(3 + Math.floor(next() * 30), size),
    );
    const expected = referenceRingsIntersect(rings);
    if (expected) crossed++;
    assert.equal(polygonRingsIntersect(rings), expected, JSON.stringify(rings));
  }
  // Valid rings with holes (stars inside stars) and holes touching the outer.
  for (let i = 0; i < 200; i++) {
    const points = 5 + Math.floor(next() * 200);
    const rings = [
      star(0, 0, points, 10, 6, next()),
      star(0, 0, 3 + Math.floor(next() * 50), 5.9, 1 + next() * 4, next()),
    ];
    if (i % 2) rings[1][3] = rings[0][4];
    rings[1][rings[1].length - 1] = rings[1][0];
    const expected = referenceRingsIntersect(rings);
    if (expected) crossed++;
    assert.equal(polygonRingsIntersect(rings), expected);
  }
  // Both outcomes were exercised.
  assert.ok(crossed > 100 && crossed < 3100, `crossed ${crossed}`);
});

test('a valid outline with many overlapping edge boxes is still accepted after simplifying', () => {
  // 3,000 thin spikes around one point: most edge boxes overlap their
  // neighbours, though no edges cross.
  const spikes = star(10, 50, 3000, 0.5, 0.001);
  let overlapping = 0;
  const boxes = [];
  for (let i = 1; i < spikes.length; i++) {
    const [a, b] = [spikes[i - 1], spikes[i]];
    boxes.push([
      Math.min(a[0], b[0]),
      Math.max(a[0], b[0]),
      Math.min(a[1], b[1]),
      Math.max(a[1], b[1]),
    ]);
  }
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++)
      if (
        boxes[i][1] >= boxes[j][0] &&
        boxes[j][1] >= boxes[i][0] &&
        boxes[i][3] >= boxes[j][2] &&
        boxes[j][3] >= boxes[i][2]
      )
        overlapping++;
  // More pairs than a 250,000-test budget, so a budget would have refused it.
  assert.ok(overlapping > 250_000, `overlapping ${overlapping}`);
  // Midpoints on every edge, which simplification drops again.
  const dense = [spikes[0]];
  for (let i = 1; i < spikes.length; i++) {
    const [a, b] = [spikes[i - 1], spikes[i]];
    dense.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], b);
  }
  const capped = capOutlineVertices([[dense]], spikes.length);
  assert.ok(capped, 'the simplified star keeps its outline');
  assert.equal(capped[0][0].length, spikes.length);
  assert.equal(polygonRingsIntersect(capped[0]), false);
});

test('capOutlineVertices still refuses a simplified outline that crosses itself', () => {
  const bowtie = [
    [0, 0],
    [2, 2],
    [2, 0],
    [0, 2],
    [0, 0],
  ];
  assert.equal(capOutlineVertices([[bowtie]], 4), null);
});
