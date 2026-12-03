// Fires placed while small share one edge group; once they grow, a change
// to one fire must not rewrite them all.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AT,
  fireAt,
  piece,
  snapshot,
  harness,
} from '../../testSupport/perimeterLayerHarness.mjs';

test('after growth, one fire changed rewrites only a subset of the fires edges', async () => {
  const fires = [];
  let pieces = [];
  for (let i = 0; i < 40; i++) {
    fires.push(fireAt(`f${i}`, -120 + i, 38));
    pieces.push(piece(`f${i}`, 'p0', AT, { lon: -120 + i, lat: 38 }));
  }
  const h = harness(() => snapshot(fires, pieces));
  await h.layer.update();
  pieces = [...pieces];
  for (let i = 0; i < 40; i++)
    pieces.push(
      piece(`f${i}`, 'p1', AT, { lon: -120 + i, lat: 38.5, count: 200 }),
    );
  await h.layer.update();
  h.writes.length = 0;
  pieces = [...pieces, piece('f0', 'p2', AT, { lon: -120, lat: 39 })];
  await h.layer.update();
  const edgeWrites = h.writes.filter((w) => /:(halos|lines)$/.test(w.set));
  const fireIds = new Set(
    edgeWrites.flatMap((w) => w.ids.map((id) => id.split(':')[1])),
  );
  assert.ok(fireIds.has('f0'), 'f0 redrawn');
  assert.ok(fireIds.size < 40, `fires rewritten: ${fireIds.size} of 40`);
  // Every fire still has its edge.
  const drawn = new Set(
    [...h.items('lines').keys()].map((id) => id.split(':')[1]),
  );
  assert.equal(drawn.size, 40);
  h.layer.destroy();
});
