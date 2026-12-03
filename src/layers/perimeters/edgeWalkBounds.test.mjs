// Edge cutting looks only at ring points near each line. Outline-only fires and
// distant line points do not hold up the update.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AT,
  fireAt,
  snapshot,
  harness,
} from '../../testSupport/perimeterLayerHarness.mjs';
import { outerEdges } from './edges.js';

const sq = (x, y, s) => [
  [x, y],
  [x + s, y],
  [x + s, y + s],
  [x, y + s],
  [x, y],
];
const timed = async (pieces) => {
  const fires = [fireAt('A', -120, 38)];
  const h = harness(() => snapshot(fires, pieces));
  const t = performance.now();
  outerEdges(pieces);
  const ms = performance.now() - t;
  await h.layer.update();
  const lines = h.items('lines').size;
  h.layer.destroy();
  return { ms, lines };
};

test('a fire of two outline-only pieces updates quickly, its lines kept', async () => {
  const { ms, lines } = await timed([
    {
      id: 'p0',
      fireId: 'A',
      born: AT,
      polygons: [],
      outline: [sq(-120, 38, 0.5)],
    },
    {
      id: 'p1',
      fireId: 'A',
      born: AT,
      polygons: [],
      outline: [sq(-119, 38, 0.5)],
    },
  ]);
  assert.equal(lines, 2);
  assert.ok(ms < 2000, `outerEdges took ${ms.toFixed(0)} ms`);
});

test('a line point far out of range does not block the update', async () => {
  const { ms } = await timed([
    {
      id: 'p0',
      fireId: 'A',
      born: AT,
      polygons: [[sq(-120, 38, 0.01)]],
      outline: [
        [
          [-120, 38],
          [-120, 1e6],
        ],
      ],
    },
    {
      id: 'p1',
      fireId: 'A',
      born: AT,
      polygons: [[sq(-119.99, 38, 0.01)]],
      outline: [sq(-119.99, 38, 0.01)],
    },
  ]);
  assert.ok(ms < 2000, `outerEdges took ${ms.toFixed(0)} ms`);
});

test('a long line beside tiny rings is cut without walking every cell', () => {
  const t = performance.now();
  const [edge] = outerEdges([
    {
      polygons: [[sq(-120, 38, 1e-5)]],
      outline: [
        [
          [-120, 38],
          [-120, -50],
        ],
      ],
    },
    {
      polygons: [[sq(-119.9999, 38, 1e-5)]],
      outline: [sq(-119.9999, 38, 1e-5)],
    },
  ]);
  const ms = performance.now() - t;
  assert.ok(ms < 2000, `outerEdges took ${ms.toFixed(0)} ms`);
  assert.deepEqual(edge, [
    [
      [-120, 38],
      [-120, -50],
    ],
  ]);
});

test('a line point that is not a number in range is not drawn', async () => {
  for (const bad of [
    [null, null],
    ['10', '20'],
    [true, true],
  ]) {
    const { lines } = await timed([
      {
        id: 'p0',
        fireId: 'A',
        born: AT,
        polygons: [],
        outline: [[[-120, 38], bad]],
      },
    ]);
    assert.equal(lines, 0, `a line to ${JSON.stringify(bad)} is drawn`);
  }
});
