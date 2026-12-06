// On a renderer whose sets do not say `drawn` (no `setDrawn`), fills and edges
// change sets at once; with it, the sets a fire leaves keep it until a frame.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CAPABILITIES } from '../../render/contract/index.js';
import {
  AT,
  LINE_MIN_VERTICES,
  SQUARE_VERTICES,
  fireAt,
  piece,
  snapshot,
  harness,
} from '../../testSupport/perimeterLayerHarness.mjs';

const WITHOUT = CAPABILITIES.filter((c) => c !== 'setDrawn');
const ours = (h, kind) =>
  h.renderer.testing
    .sets()
    .filter((id) => id.startsWith('fire-perimeters') && id.endsWith(kind));

for (const [name, capabilities, held] of [
  ['without setDrawn', WITHOUT, false],
  ['with setDrawn', undefined, true],
]) {
  test(`a merged fire releases its emptied fill set ${name}`, async () => {
    const most = 6000 / SQUARE_VERTICES;
    const fires = [fireAt('a', -120, 38)];
    let pieces = [
      piece('a', 'p1', AT, { count: most }),
      piece('a', 'p2', AT, { lon: -110 }),
    ];
    const h = harness(() => snapshot(fires, pieces), {}, { capabilities });
    await h.layer.update();
    const first = ours(h, ':fills');
    assert.equal(first.length, 2);
    pieces = [piece('a', 'p3', AT, { count: most })];
    await h.layer.update();
    assert.equal(ours(h, ':fills').length, held ? 2 : 1);
    h.renderer.frame.renderNow();
    assert.equal(ours(h, ':fills').length, 1);
    h.layer.destroy();
  });

  test(`a growing fire releases its edge in the old group ${name}`, async () => {
    const fires = [fireAt('a', -120, 38), fireAt('b', -119, 39)];
    let pieces = [
      piece('a', 'a1', AT),
      piece('b', 'b1', AT, { lon: -119, lat: 39 }),
    ];
    const h = harness(() => snapshot(fires, pieces), {}, { capabilities });
    await h.layer.update();
    const groupOfB = h.items('lines').get('fire-perimeter:b:b1:line:0').set;
    const count = Math.ceil(LINE_MIN_VERTICES / SQUARE_VERTICES);
    pieces = [piece('a', 'a2', AT, { count }), pieces[1]];
    await h.layer.update();
    const inB = () =>
      [...h.items('lines').values()]
        .filter((x) => x.set === groupOfB)
        .map((x) => x.id.split(':')[1])
        .sort();
    assert.deepEqual(inB(), held ? ['a', 'b'] : ['b']);
    h.renderer.frame.renderNow();
    assert.deepEqual(inB(), ['b']);
    h.layer.destroy();
  });
}
