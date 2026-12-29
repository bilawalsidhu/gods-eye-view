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
  PERIMETER_MARKER_CEIL_M,
  PERIMETER_MARKER_FLOOR_M,
  PERIMETER_MARKER_PICK_PROXY,
  PERIMETER_MARKER_SCALE_BY_DISTANCE,
  perimeterLabelGapPx,
  perimeterMarkerHandoffM,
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

test('thermal ember markers draw on the moving-icon path, as the aircraft do', async () => {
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

test('each fire has a compact FIRMS-style ember marker at its card anchor, sized and handed off by acres', async () => {
  const fires = [
    { ...fireAt('small', -120, 38), acres: 100 },
    { ...fireAt('big', -119, 39), acres: 1_000_000 },
    { ...fireAt('mid', -117, 41), acres: 10_000 },
    fireAt('unsized', -118, 40),
  ];
  let list = fires;
  let pieces = [
    piece('small', 's1', AT - HOUR),
    piece('big', 'b1', AT - HOUR),
    piece('mid', 'm1', AT - HOUR),
  ];
  const h = withOverlay(() => snapshot(list, pieces));
  await h.layer.update();
  const markers = markersOf(h);
  assert.deepEqual(
    [...markers.keys()],
    [
      'fire-perimeter:big:marker',
      'fire-perimeter:mid:marker',
      'fire-perimeter:small:marker',
      'fire-perimeter:unsized:marker',
    ],
    'ordered largest first, including fires without pieces',
  );
  const small = markers.get('fire-perimeter:small:marker');
  const big = markers.get('fire-perimeter:big:marker');
  const mid = markers.get('fire-perimeter:mid:marker');
  const unsized = markers.get('fire-perimeter:unsized:marker');
  assert.equal(small.size[0], small.size[1], 'marker quad is square');
  assert.equal(big.size[0], big.size[1], 'marker quad is square');
  assert.ok(
    big.size[0] > small.size[0],
    'a bigger fire gets a larger ember glow',
  );
  assert.equal(small.anchor, 'center');
  assert.deepEqual(small.meta, { fireId: 'small' });
  const smallHandoff = perimeterMarkerHandoffM(100);
  const bigHandoff = perimeterMarkerHandoffM(1_000_000);
  assert.equal(smallHandoff, PERIMETER_MARKER_FLOOR_M);
  assert.equal(bigHandoff, PERIMETER_MARKER_CEIL_M);
  assert.ok(
    bigHandoff > smallHandoff,
    'bigger fire hands off to outline higher',
  );
  assert.deepEqual(small.displayRange, [smallHandoff, Infinity]);
  assert.deepEqual(small.fadeByDistance, {
    near: smallHandoff,
    nearValue: 0,
    far: Math.round(smallHandoff * 3),
    farValue: 1,
  });
  assert.deepEqual(big.displayRange, [bigHandoff, Infinity]);
  assert.deepEqual(unsized.displayRange, [PERIMETER_MARKER_FLOOR_M, Infinity]);
  assert.deepEqual(small.scaleByDistance, PERIMETER_MARKER_SCALE_BY_DISTANCE);
  assert.deepEqual(small.pickProxy, PERIMETER_MARKER_PICK_PROXY);
  assert.equal(small.height, 'absolute');
  assert.match(small.image.svg, /^<svg /);
  assert.match(small.image.svg, /radialGradient/);
  h.iconWrites.length = 0;
  await h.layer.update();
  assert.deepEqual(
    h.iconWrites,
    [],
    'nothing about the fires changed: the markers are not written',
  );
  // Growth that changes handoff distance within the same pixel bucket rewrites.
  const midPxBefore = mid.size[0];
  list = [
    { ...fireAt('small', -120, 38), acres: 100 },
    { ...fireAt('big', -119, 39), acres: 1_000_000 },
    { ...fireAt('mid', -117, 41), acres: 10_100 },
    fireAt('unsized', -118, 40),
  ];
  await h.layer.update();
  const midAfter = markersOf(h).get('fire-perimeter:mid:marker');
  assert.equal(
    midAfter.size[0],
    midPxBefore,
    'size bucket stayed the same across 10,000 → 10,100 acres',
  );
  assert.notEqual(
    perimeterMarkerHandoffM(10_100),
    perimeterMarkerHandoffM(10_000),
    'handoff distance changed',
  );
  assert.equal(
    h.iconWrites.length,
    1,
    'handoff distance change rewrites markers even within the same pixel bucket',
  );
  assert.deepEqual(midAfter.displayRange, [
    perimeterMarkerHandoffM(10_100),
    Infinity,
  ]);
  list = fires.slice(1);
  pieces = [piece('big', 'b1', AT - HOUR), piece('mid', 'm1', AT - HOUR)];
  await h.layer.update();
  assert.deepEqual(
    [...markersOf(h).keys()],
    [
      'fire-perimeter:big:marker',
      'fire-perimeter:mid:marker',
      'fire-perimeter:unsized:marker',
    ],
  );
  h.layer.destroy();
  assert.deepEqual(
    h.renderer.testing.sets().filter((set) => set.startsWith('fire')),
    [],
  );
});

test('turned off and on again, the next read draws the same markers', async () => {
  const fires = [
    { ...fireAt('drawn', -120, 38), acres: 1_000_000 },
    { ...fireAt('bare', -119, 39), acres: 1_000_000 },
  ];
  const h = harness(() => snapshot(fires, [piece('drawn', 'd1', AT - HOUR)]));
  await h.layer.update();
  const before = [...markersOf(h)];
  assert.equal(before.length, 2);
  assert.notDeepEqual(
    before[0][1].displayRange,
    before[1][1].displayRange,
    'a fire with geometry and one without',
  );
  h.layer.disable();
  assert.equal(markersOf(h).size, 0, 'disable disposes the markers');
  h.layer.enable(h.viewer);
  await h.layer.update();
  assert.deepEqual([...markersOf(h)], before);
  h.layer.destroy();
});

test('a large fire without geometry keeps the floor handoff until its outline arrives', async () => {
  const fires = [{ ...fireAt('huge', -119, 39), acres: 1_000_000 }];
  let pieces = [];
  const h = withOverlay(() => snapshot(fires, pieces));
  await h.layer.update();
  assert.deepEqual(
    markersOf(h).get('fire-perimeter:huge:marker').displayRange,
    [PERIMETER_MARKER_FLOOR_M, Infinity],
    'no outline yet: stays visible down to the floor so there is no blind gap',
  );
  pieces = [piece('huge', 'h1', AT - HOUR)];
  h.iconWrites.length = 0;
  await h.layer.update();
  assert.equal(h.iconWrites.length, 1, 'arriving geometry updates the marker');
  assert.deepEqual(
    markersOf(h).get('fire-perimeter:huge:marker').displayRange,
    [PERIMETER_MARKER_CEIL_M, Infinity],
    'with geometry: hands off at the acreage distance',
  );
  h.layer.destroy();
});

test('without GPU icon support, markers omit pickProxy and motion and retry after a failed write', async () => {
  const h = harness(
    () => snapshot([{ ...fireAt('a', -120, 38), acres: 5000 }], []),
    {},
    { capabilities: ['setDrawn'] },
  );
  let failOnce = true;
  const origIcons = h.renderer.draw.icons.bind(h.renderer.draw);
  h.renderer.draw.icons = (spec) => {
    const set = origIcons(spec);
    const origSet = set.set.bind(set);
    set.set = (items) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('transient draw failure');
      }
      return origSet(items);
    };
    return set;
  };
  assert.equal(await h.layer.update(), false);
  assert.match(h.layer.getStats().error, /transient draw failure/);
  // Because markersKey is saved only after set() succeeds, the next update writes.
  assert.equal(await h.layer.update(), true);
  const marker = markersOf(h).get('fire-perimeter:a:marker');
  assert.ok(marker, 'markers wrote on retry after a failed set()');
  assert.equal('pickProxy' in marker, false, 'WebGL 1 omits pickProxy');
  assert.equal('motion' in marker, false, 'WebGL 1 omits hold motion');
  h.layer.destroy();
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
  assert.equal(label.gapPx, perimeterLabelGapPx(50_000));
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

test("a fire's thermal marker and its label stand on one point", async () => {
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

test("a click on a thermal perimeter marker selects its fire; another layer's does not", async () => {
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
