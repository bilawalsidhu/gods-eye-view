import assert from 'node:assert/strict';
import test from 'node:test';
import { outerEdges } from './edges.js';

// Segments [x0,y0,x1,y1] of runs, undirected.
const segs = (runs) =>
  runs.flatMap((run) =>
    run.slice(1).map((b, i) => {
      const a = run[i];
      return a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1])
        ? [...a, ...b]
        : [...b, ...a];
    }),
  );
// Whether point p lies on any returned segment.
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

test('a growth ring with an extra midpoint on the shared side', () => {
  // Old rectangle x 0..1, y 0..2; its east side A=(1,0) to C=(1,2) is one segment.
  const oldRing = [
    [0, 0],
    [1, 0],
    [1, 2],
    [0, 2],
    [0, 0],
  ];
  // Growth x 1..2, its ring runs C -> B=(1,1) -> A along the shared side.
  const growRing = [
    [1, 0],
    [2, 0],
    [2, 2],
    [1, 2],
    [1, 1],
    [1, 0],
  ];
  const pieces = [
    { polygons: [[oldRing]], outline: [oldRing] },
    {
      polygons: [[growRing]],
      outline: [
        [
          [1, 2],
          [2, 2],
          [2, 0],
          [1, 0],
        ].reverse(),
      ],
    },
  ];
  const [oldEdge] = outerEdges(pieces);
  // Control: growth ring with no extra midpoint drops the shared side.
  const plain = [
    [1, 0],
    [2, 0],
    [2, 2],
    [1, 2],
    [1, 0],
  ];
  const [ctrl] = outerEdges([
    { polygons: [[oldRing]], outline: [oldRing] },
    {
      polygons: [[plain]],
      outline: [
        [
          [1, 0],
          [2, 0],
          [2, 2],
          [1, 2],
        ],
      ],
    },
  ]);
  assert.equal(covers(ctrl, [1, 1]), false, 'control: shared side left out');
  assert.equal(
    covers(oldEdge, [1, 1]),
    false,
    'the shared side, burned on both sides, is left out',
  );
  assert.equal(
    covers(oldEdge, [0, 1]),
    true,
    'the old exposed west side stays',
  );
});

test('growth along part of an old side', () => {
  const oldRing = [
    [0, 0],
    [1, 0],
    [1, 3],
    [0, 3],
    [0, 0],
  ];
  const growRing = [
    [1, 1],
    [2, 1],
    [2, 2],
    [1, 2],
    [1, 1],
  ];
  const [oldEdge] = outerEdges([
    { polygons: [[oldRing]], outline: [oldRing] },
    {
      polygons: [[growRing]],
      outline: [
        [
          [1, 1],
          [2, 1],
          [2, 2],
          [1, 2],
        ],
      ],
    },
  ]);
  assert.equal(
    covers(oldEdge, [1, 1.5]),
    false,
    'the shared middle is left out',
  );
  assert.equal(covers(oldEdge, [1, 0.5]), true, 'the exposed parts stay');
  assert.equal(covers(oldEdge, [1, 2.5]), true);
});
