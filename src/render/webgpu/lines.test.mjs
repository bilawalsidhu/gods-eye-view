// node --test src/render/webgpu/lines.test.mjs
import assert from 'node:assert/strict';
import { lineGeometry } from './lines.js';

assert.equal(lineGeometry([1, 2, 3]), null, 'one point draws nothing');

// Three points, 3 m then 4 m: two quads, s by length, relative to the first point.
const g = lineGeometry([10, 0, 0, 13, 0, 0, 13, 4, 0]);
assert.deepEqual(g.origin, [10, 0, 0]);
assert.equal(g.index.length, 12);
assert.equal(g.a.length, 2 * 4 * 3);
assert.deepEqual(Array.from(g.a.slice(0, 3)), [0, 0, 0]);
assert.deepEqual(Array.from(g.b.slice(0, 3)), [3, 0, 0]);
assert.ok(Math.abs(g.s[1] - 3 / 7) < 1e-6 && g.s[0] === 0);
assert.ok(Math.abs(g.s[8 + 1] - 1) < 1e-6, 'the last segment ends at s = 1');
// Corners: both sides at each end.
assert.deepEqual(Array.from(g.corner.slice(0, 8)), [-1, 0, 1, 0, -1, 1, 1, 1]);
// Indices stay within each segment's four vertices.
assert.deepEqual(Array.from(g.index.slice(6)), [4, 5, 6, 6, 5, 7]);
console.log('ok: line quads, lengths, corners');
