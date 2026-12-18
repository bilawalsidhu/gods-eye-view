import assert from 'node:assert/strict';
import test from 'node:test';
import { outerEdges } from './edges.js';

const segs = (runs) =>
  runs.flatMap((run) => run.slice(1).map((b, i) => [...run[i], ...b]));
const covers = (runs, p) =>
  segs(runs).some(([x0, y0, x1, y1]) => {
    const cross = (x1 - x0) * (p[1] - y0) - (y1 - y0) * (p[0] - x0);
    if (Math.abs(cross) > 1e-12) return false;
    return (
      p[0] >= Math.min(x0, x1) - 1e-12 &&
      p[0] <= Math.max(x0, x1) + 1e-12 &&
      p[1] >= Math.min(y0, y1) - 1e-12 &&
      p[1] <= Math.max(y0, y1) + 1e-12
    );
  });

test('old ring has the extra midpoint, growth ring a single segment', () => {
  const oldRing = [
    [0, 0],
    [1, 0],
    [1, 1],
    [1, 2],
    [0, 2],
    [0, 0],
  ];
  const growRing = [
    [1, 0],
    [2, 0],
    [2, 2],
    [1, 2],
    [1, 0],
  ];
  const [oldEdge, growEdge] = outerEdges([
    { polygons: [[oldRing]], outline: [oldRing] },
    { polygons: [[growRing]], outline: [growRing] },
  ]);
  assert.equal(covers(oldEdge, [0, 1]), true, 'exposed west side stays');
  assert.equal(covers(growEdge, [1, 0.5]), false, 'growth side hidden');
  assert.equal(covers(oldEdge, [1, 0.5]), false, 'old shared half A-B hidden');
  assert.equal(covers(oldEdge, [1, 1.5]), false, 'old shared half B-C hidden');
});

test('both rings split the shared side at different points', () => {
  const x = -120;
  const oldRing = [
    [x - 0.1, 38],
    [x, 38],
    [x, 38.05],
    [x, 38.2],
    [x - 0.1, 38.2],
    [x - 0.1, 38],
  ];
  const growRing = [
    [x, 38],
    [x + 0.1, 38],
    [x + 0.1, 38.2],
    [x, 38.2],
    [x, 38.1],
    [x, 38],
  ];
  const [oldEdge] = outerEdges([
    { polygons: [[oldRing]], outline: [oldRing] },
    { polygons: [[growRing]], outline: [growRing] },
  ]);
  assert.equal(covers(oldEdge, [x - 0.1, 38.1]), true, 'exposed side stays');
  assert.equal(covers(oldEdge, [x, 38.15]), false, '38.1-38.2 hidden');
  assert.equal(covers(oldEdge, [x, 38.075]), false, '38.05-38.1 hidden');
  assert.equal(covers(oldEdge, [x, 38.025]), false, '38-38.05 hidden');
});
