// A revised piece returns to its old fill set while it fits. After 40 small fires
// all grow, one edit rebuilds at most a budget's worth of fills.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AT,
  fireAt,
  snapshot,
  harness,
} from '../../testSupport/perimeterLayerHarness.mjs';

const ring = (lon, lat, n) => {
  const out = [];
  for (let i = 0; i < n - 1; i++) {
    const a = (2 * Math.PI * i) / (n - 1);
    out.push([lon + 0.1 * Math.cos(a), lat + 0.1 * Math.sin(a)]);
  }
  out.push(out[0]);
  return out;
};
const piece = (fireId, id, r) => ({
  id,
  fireId,
  born: AT,
  polygons: [[r]],
  outline: [r],
});

test('after every fire is revised bigger, one fire edited rebuilds a budget-sized fill set', async () => {
  const fires = [];
  let pieces = [];
  for (let i = 0; i < 40; i++) {
    fires.push(fireAt(`f${i}`, -120 + i, 38));
    pieces.push(piece(`f${i}`, 'v1/0', ring(-120 + i, 38, 20)));
  }
  const h = harness(() => snapshot(fires, pieces));
  await h.layer.update();
  const fillSets = () =>
    new Set([...h.items('fills').values()].map((x) => x.set));
  assert.equal(fillSets().size, 1, 'small fires share one fill set');
  // WFIGS revises each fire: a new version, a new piece id, 1,000 vertices.
  for (let i = 0; i < 40; i++) {
    pieces = pieces.map((p) =>
      p.fireId === `f${i}`
        ? piece(`f${i}`, 'v2/0', ring(-120 + i, 38, 1000))
        : p,
    );
    await h.layer.update();
  }
  h.writes.length = 0;
  pieces = pieces.map((p) =>
    p.fireId === 'f7' ? piece('f7', 'v3/0', ring(-113, 38, 1000)) : p,
  );
  await h.layer.update();
  const fillWrites = h.writes.filter((w) => w.set.endsWith(':fills'));
  const fills = h.items('fills');
  let vertices = 0;
  for (const w of fillWrites)
    for (const id of w.ids) {
      const item = fills.get(id);
      if (item) vertices += item.geometry.rings[0].length;
    }
  assert.equal(new Set([...fills.values()].map((x) => x.meta.fireId)).size, 40);
  assert.ok(vertices <= 6000, `one edit rebuilt ${vertices} fill vertices`);
  h.layer.destroy();
});
