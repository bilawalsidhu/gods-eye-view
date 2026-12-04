import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AT,
  HOUR,
  fireAt,
  piece,
  snapshot,
  harness,
} from '../../testSupport/perimeterLayerHarness.mjs';
import {
  PERIMETER_LABEL_RANGE_M,
  PERIMETER_LABEL_SOURCE_ID,
  PERIMETER_MARKER_FROM_M,
} from './index.js';

/** The layer with an overlay host and clicks, its label entries kept. */
function withOverlay(read) {
  const published = new Map();
  let onClick = null;
  let cardHit = null;
  const h = harness(read, {
    overlayHost: {
      setEntries: (sourceId, list) => published.set(sourceId, list),
      setVisible() {},
      clearSource: (sourceId) => published.delete(sourceId),
    },
    inputFor: () => ({
      onClick(handler) {
        onClick = handler;
        return () => {};
      },
    }),
    picking: {
      clickCard: () => cardHit,
      resolvePickId: (picked) => picked?.id ?? null,
      isOwnedByOtherLayer: () => false,
    },
  });
  // A still press, as the input dispatcher measures a plain click.
  const click = (hit) => onClick({ gesture: { travelPx: 0 }, ...hit });
  return {
    ...h,
    published,
    labels: () => published.get(PERIMETER_LABEL_SOURCE_ID) ?? [],
    card: () => published.get('fire-perimeters')?.[0] ?? null,
    click,
    clickLabel(entryId) {
      cardHit = { sourceId: PERIMETER_LABEL_SOURCE_ID, entryId };
      onClick({ topHit: null, drawHit: null });
      cardHit = null;
    },
  };
}

const markersOf = (h) => {
  const id = h.renderer.testing.sets().find((set) => set.endsWith(':markers'));
  return id ? h.renderer.testing.setRecord(id).items : new Map();
};

test('flame markers draw on the moving-icon path, as the aircraft do', async () => {
  const h = withOverlay(() =>
    snapshot(
      [fireAt('A', -120, 38), fireAt('B', -119, 39)],
      [piece('A', 'a1', AT - HOUR)],
    ),
  );
  await h.layer.update();
  const markers = [...markersOf(h).values()];
  assert.equal(markers.length, 2);
  for (const marker of markers)
    assert.deepEqual(marker.motion, { kind: 'hold' });
  h.layer.destroy();
});

test('each fire has a flame marker at its card anchor for far zoom, sized by acres', async () => {
  const fires = [
    { ...fireAt('small', -120, 38), acres: 100 },
    { ...fireAt('big', -119, 39), acres: 1_000_000 },
    fireAt('unsized', -118, 40),
  ];
  let list = fires;
  const h = withOverlay(() =>
    snapshot(list, [piece('small', 's1', AT - HOUR)]),
  );
  await h.layer.update();
  const markers = markersOf(h);
  assert.deepEqual(
    [...markers.keys()],
    [
      'fire-perimeter:small:marker',
      'fire-perimeter:big:marker',
      'fire-perimeter:unsized:marker',
    ],
    'a fire without pieces has its marker too',
  );
  const small = markers.get('fire-perimeter:small:marker');
  const big = markers.get('fire-perimeter:big:marker');
  assert.ok(big.size[0] > small.size[0], 'a bigger fire, a bigger flame');
  assert.deepEqual(small.meta, { fireId: 'small' });
  assert.deepEqual(small.displayRange, [PERIMETER_MARKER_FROM_M, Infinity]);
  assert.equal(small.height, 'absolute');
  assert.match(small.image.svg, /^<svg /);
  h.iconWrites.length = 0;
  await h.layer.update();
  assert.deepEqual(
    h.iconWrites,
    [],
    'nothing about the fires changed: the markers are not written',
  );
  list = fires.slice(1);
  await h.layer.update();
  assert.deepEqual(
    [...markersOf(h).keys()],
    ['fire-perimeter:big:marker', 'fire-perimeter:unsized:marker'],
  );
  h.layer.disable();
  const id = h.renderer.testing.sets().find((set) => set.endsWith(':markers'));
  assert.equal(h.renderer.testing.setRecord(id).show, false);
  h.layer.destroy();
  assert.deepEqual(
    h.renderer.testing.sets().filter((set) => set.startsWith('fire')),
    [],
  );
});

test('a fire has a "name · acres" label at middle zoom; a click on it selects the fire', async () => {
  const fires = [
    { ...fireAt('a', -120, 38), name: 'Alder', acres: 1234.4 },
    { ...fireAt('b', -119, 39), name: 'Birch', acres: 50_000 },
  ];
  const h = withOverlay(() => snapshot(fires, []));
  await h.layer.update();
  const labels = h.labels();
  assert.deepEqual(
    labels.map(({ id, title }) => [id, title]),
    [
      ['fire-perimeter-label:b', 'Birch · 50,000 ac'],
      ['fire-perimeter-label:a', 'Alder · 1,234 ac'],
    ],
    'biggest first',
  );
  const [label] = labels;
  assert.equal(label.minDistance, PERIMETER_LABEL_RANGE_M[0]);
  assert.equal(label.maxDistance, PERIMETER_LABEL_RANGE_M[1]);
  assert.equal(label.minDistance, PERIMETER_MARKER_FROM_M);
  assert.ok(Number.isFinite(label.position.x));
  assert.equal(label.interactive, true);
  h.clickLabel('fire-perimeter-label:a');
  assert.equal(h.card()?.id, 'fire-perimeter-card:a');
  // The selected fire's card stands in for its label.
  assert.deepEqual(
    h.labels().map(({ id }) => id),
    ['fire-perimeter-label:b'],
  );
  // Keyboard activation selects as a click does.
  h.labels()[0].activate();
  assert.equal(h.card()?.id, 'fire-perimeter-card:b');
  h.layer.disable();
  assert.equal(h.published.has(PERIMETER_LABEL_SOURCE_ID), false);
  h.layer.destroy();
});

test("a fire's flame and its label stand on one point", async () => {
  const h = withOverlay(() =>
    snapshot([{ ...fireAt('a', -120, 38), acres: 5000 }], []),
  );
  await h.layer.update();
  const marker = markersOf(h).get('fire-perimeter:a:marker');
  const label = h.labels().find(({ id }) => id === 'fire-perimeter-label:a');
  assert.equal(marker.height, 'absolute');
  assert.deepEqual(marker.pos, label.position);
  h.layer.destroy();
});

test("a click on a flame marker selects its fire; another layer's does not", async () => {
  const h = withOverlay(() => snapshot([fireAt('a', -120, 38)], []));
  await h.layer.update();
  const set = h.renderer.testing.sets().find((id) => id.endsWith(':markers'));
  const foreign = {
    set: 'other-layer:1:markers',
    id: 'x',
    meta: { fireId: 'a' },
  };
  h.click({ topHit: foreign, drawHit: foreign });
  assert.equal(h.card(), null);
  const own = { set, id: 'fire-perimeter:a:marker', meta: { fireId: 'a' } };
  h.click({ topHit: own, drawHit: own });
  assert.equal(h.card()?.id, 'fire-perimeter-card:a');
  h.layer.destroy();
});

test('pickById selects an incident and replaces the previous selection', async (t) => {
  const h = withOverlay(() =>
    snapshot([fireAt('a', -120, 38), fireAt('b', -121, 39)], []),
  );
  t.after(() => h.layer.destroy());
  await h.layer.update();
  assert.equal(h.layer.pickById('a'), true);
  assert.equal(h.card()?.id, 'fire-perimeter-card:a');
  assert.equal(h.layer.pickById('b'), true);
  assert.equal(h.card()?.id, 'fire-perimeter-card:b');
  assert.equal(h.layer.pickById('missing'), false);
});
