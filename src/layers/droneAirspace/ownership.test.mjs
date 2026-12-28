import assert from 'node:assert/strict';
import test from 'node:test';
import { createDroneAirspaceLayer } from './index.js';
import { layerFeedState } from '../../data/feedState.js';
import { clickCard } from '../../data/pickRegistry.js';
import { fakeInputUnderLabel } from '../../input/testDoubles.mjs';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';

// The fills set of the layer the last harness made: zone picks name it.
let fillsSetId = null;
/** A Cesium pick of a zone's fill, as the draw port makes it. */
const zonePick = (id) => ({ id: { set: fillsSetId, id } });
const liveSet = (draw, suffix) =>
  [...draw.sets.values()].find(
    (record) => !record.disposed && record.spec.id.endsWith(suffix),
  );

function harness(
  source,
  { pick = () => null, cardHit = () => null, openContextCard } = {},
) {
  const overlay = { entries: new Map(), visible: null };
  const owners = new Map();
  const viewer = { scene: { pick } };
  const { draw } = bindFakeDraw(viewer);
  const input = fakeInputUnderLabel(viewer);
  const clicks = {
    handler: (click) => input.click(click.position),
    // A camera drag that returns to its start before the button lifts.
    drag(position = { x: 10, y: 10 }) {
      const far = { x: position.x + 120, y: position.y + 80 };
      input.down(position);
      input.move(far, position);
      input.move(position, far);
      input.up(position);
      input.click(position);
    },
    // Only the label's own overlay handler is left.
    get destroyed() {
      return input.input.subscriberCount() === 1 ? 1 : 0;
    },
  };
  const layer = createDroneAirspaceLayer({
    source,
    openContextCard,
    overlayHost: {
      setEntries(sourceId, entries) {
        overlay.entries.set(sourceId, entries);
      },
      setVisible(sourceId, visible) {
        overlay.visible = visible;
      },
      clearSource(sourceId) {
        overlay.entries.delete(sourceId);
      },
      hitTest: (x, y, options) => cardHit(x, y, options),
    },
    inputFor: () => input.input,
    picking: {
      resolvePickId: (picked) => picked?.id?.id ?? picked?.id ?? null,
      isOwnedByOtherLayer: (layerId, pickedId) =>
        String(pickedId).startsWith('other-layer:'),
      registerPickOwner: (layerId, predicate) => owners.set(layerId, predicate),
      unregisterPickOwner: (layerId) => owners.delete(layerId),
      // The card on top at a click, as the registry answers from the host.
      // A mission label painted over everything comes first.
      clickCard: (click) =>
        clickCard(click) ??
        cardHit(click.screenPosition?.x, click.screenPosition?.y, {}),
    },
  });
  layer.init(viewer);
  layer.enable(viewer);
  fillsSetId = liveSet(draw, ':fills').spec.id;
  return {
    layer,
    viewer,
    draw,
    fills: () => liveSet(draw, ':fills'),
    lines: () => liveSet(draw, ':lines'),
    overlay,
    clicks,
    owners,
    /** A label painted over the map: while `over`, it takes each click. */
    label: input.label,
  };
}

const ring = [
  [-77.04, 38.89],
  [-77.03, 38.89],
  [-77.03, 38.9],
  [-77.04, 38.89],
];
const row = {
  stableId: '310',
  name: 'P-56',
  typeCode: 'P',
  type: 'Prohibited',
  lowerAltitude: 'SFC',
  upperAltitude: '18,000 ft MSL',
  timesOfUse: 'CONTINUOUS',
  agency: null,
  city: 'WASHINGTON',
  state: 'DC',
  polygons: [[ring]],
};

test('each zone polygon draws as one clamped fill with its draped boundary', async () => {
  const h = harness({
    getSnapshot: async () => ({
      rows: [
        row,
        { ...row, stableId: '400', typeCode: 'R', polygons: [[ring], [ring]] },
      ],
    }),
  });
  assert.equal(await h.layer.update(h.viewer), true);
  const ids = [
    'drone-airspace:310:0',
    'drone-airspace:400:0',
    'drone-airspace:400:1',
  ];
  assert.deepEqual([...h.fills().items.keys()], ids, 'zone fill missing');
  assert.deepEqual([...h.lines().items.keys()], ids, 'zone outline missing');
  assert.equal(h.fills().show, true);
  const fill = h.fills().items.get(ids[0]);
  assert.equal(fill.height, 'clampGround');
  assert.equal(fill.geometry.kind, 'polygon');
  assert.equal(fill.fill[3], 0.25);
  const line = h.lines().items.get(ids[0]);
  assert.equal(line.mode, 'draped');
  assert.equal(line.widthPx, 2);
  assert.equal(line.style.color[3], 0.9);
  assert.equal(line.positions.length, ring.length, 'the exterior ring only');
  assert.equal(h.layer.getStats().count, 2);
});

test('clicking a zone publishes its card; empty space clears it', async () => {
  let pickResult = null;
  const contextPicks = [];
  const h = harness(
    { getSnapshot: async () => ({ rows: [row] }) },
    {
      pick: () => pickResult,
      openContextCard: (pick) => contextPicks.push(pick),
    },
  );
  await h.layer.update(h.viewer);
  assert.equal(h.clicks.destroyed, 0, 'click handler missing');
  assert.equal(h.owners.size, 0);

  pickResult = zonePick('drone-airspace:310:0');
  h.clicks.handler({ position: { x: 10, y: 10 } });
  const entries = h.overlay.entries.get('drone-airspace');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, 'drone-airspace-card:310');
  assert.equal(entries[0].title, 'PROHIBITED · P-56');
  assert.ok(entries[0].position, 'card must carry a world anchor');
  const [zone] = h.layer.getAnalystRecords();
  assert.deepEqual(contextPicks, [{ layerId: 'drone-airspace', id: zone.id }]);

  pickResult = { id: 'other-layer:aircraft-1' };
  h.clicks.handler({ position: { x: 10, y: 10 } });
  assert.equal(
    h.overlay.entries.get('drone-airspace')?.length,
    1,
    'sibling-layer picks must not clear the selection',
  );

  pickResult = null;
  h.clicks.handler({ position: { x: 10, y: 10 } });
  assert.equal(h.overlay.entries.get('drone-airspace')?.length ?? 0, 0);
  assert.equal(contextPicks.length, 1);
});

test('a click on a mission label over the open zone card keeps it open and takes no zone beneath', async () => {
  let pickResult = null;
  let cardHitResult = null;
  const h = harness(
    { getSnapshot: async () => ({ rows: [row] }) },
    { pick: () => pickResult, cardHit: () => cardHitResult },
  );
  await h.layer.update(h.viewer);
  pickResult = zonePick('drone-airspace:310:0');
  h.clicks.handler({ position: { x: 10, y: 10 } });
  const [card] = h.overlay.entries.get('drone-airspace');

  // The open card and its zone lie under the label: the label on top is
  // its own click, so the card stays open.
  cardHitResult = { sourceId: 'drone-airspace', entryId: card.id };
  h.label.over = true;
  h.clicks.handler({ position: { x: 12, y: 12 } });
  assert.equal(h.overlay.entries.get('drone-airspace')?.[0]?.id, card.id);
  pickResult = null;
  cardHitResult = null;
  h.clicks.handler({ position: { x: 12, y: 12 } });
  assert.equal(
    h.overlay.entries.get('drone-airspace')?.[0]?.id,
    card.id,
    'a label over bare map is not empty space either',
  );

  // Off the label, the same click on bare map closes the card.
  h.label.over = false;
  h.clicks.handler({ position: { x: 12, y: 12 } });
  assert.equal(h.overlay.entries.get('drone-airspace')?.length ?? 0, 0);
  h.layer.destroy();
});

// Another layer's card or label painted over the area (a quake's card or
// magnitude label) is that layer's click: the area under it stands aside.
test("another layer's overlay on top keeps a click off the area", async () => {
  let pickResult = null;
  let foreignOnTop = false;
  const h = harness(
    { getSnapshot: async () => ({ rows: [row] }) },
    {
      pick: () => pickResult,
      // Unfiltered: the topmost entry of any source.
      // As the host does: drone-airspace cards are not interactive, so only
      // another layer's card painted on top is ever hit.
      cardHit: (_x, _y, options) =>
        foreignOnTop && !options?.sourceId
          ? { sourceId: 'earthquake-card', entryId: 'earthquake-card:ak1' }
          : null,
    },
  );
  await h.layer.update(h.viewer);
  pickResult = zonePick('drone-airspace:310:0');
  foreignOnTop = true;
  h.clicks.handler({ position: { x: 10, y: 10 } });
  assert.equal(h.overlay.entries.get('drone-airspace')?.length ?? 0, 0);
  // With nothing painted over it, the same click selects the area.
  foreignOnTop = false;
  h.clicks.handler({ position: { x: 10, y: 10 } });
  assert.equal(
    h.overlay.entries.get('drone-airspace')[0].id,
    'drone-airspace-card:310',
  );
  // An overlay on top covers the selected area's card.
  foreignOnTop = true;
  h.clicks.handler({ position: { x: 10, y: 10 } });
  assert.equal(
    h.overlay.entries.get('drone-airspace')[0].id,
    'drone-airspace-card:310',
  );
  pickResult = null;
  h.clicks.handler({ position: { x: 10, y: 10 } });
  assert.equal(
    h.overlay.entries.get('drone-airspace')[0].id,
    'drone-airspace-card:310',
    'the foreground overlay preserves selection over bare map too',
  );
});

test('late refresh cannot publish after disable or destroy', async () => {
  for (const action of ['disable', 'destroy']) {
    let resolve, signal;
    const h = harness({
      getSnapshot(options) {
        signal = options.signal;
        return new Promise((done) => {
          resolve = done;
        });
      },
    });
    const pending = h.layer.update(h.viewer);
    h.layer[action](h.viewer);
    assert.equal(signal.aborted, true);
    if (action === 'disable') h.layer.enable(h.viewer);
    resolve({ rows: [row] });
    assert.equal(await pending, false);
    assert.equal(h.layer.getStats().count, 0);
    h.layer.destroy(h.viewer);
  }
});

test('the row legend names prohibited and restricted with the disclaimer', async () => {
  const h = harness({
    getSnapshot: async () => ({
      rows: [
        row,
        { ...row, stableId: '400', typeCode: 'R', type: 'Restricted' },
      ],
    }),
  });
  await h.layer.update(h.viewer);
  const legend = h.layer.getRowControls().legend;
  assert.equal(legend[0].label, 'Prohibited (P)');
  assert.equal(legend[1].label, 'Restricted (R)');
  assert.equal(legend[0].count, 1);
  assert.equal(legend[1].count, 1);
  assert.match(legend[0].blurb, /not a substitute/);
});

test('a stale snapshot reads STALE, dated by its own fetch, and a fresh one clears it', async () => {
  const fetchedAt = Date.now() - 3 * 60 * 60 * 1000;
  let snapshot = { rows: [row], stale: true, fetchedAt };
  const h = harness({
    getSnapshot: async () => snapshot,
  });
  await h.layer.update(h.viewer);
  assert.equal(h.layer.getStats().stale, true);
  assert.equal(h.layer.getStats().lastUpdate, fetchedAt);
  assert.equal(layerFeedState(h.layer.getStats()), 'stale');
  snapshot = { rows: [row], stale: false, fetchedAt: Date.now() };
  await h.layer.update(h.viewer);
  assert.equal(h.layer.getStats().stale, false);
  assert.ok(h.layer.getStats().lastUpdate > fetchedAt);
  assert.equal(layerFeedState(h.layer.getStats()), 'nominal');
});

test('a failed refresh after a stale snapshot reads as the failure, not stale', async () => {
  let fail = false;
  const h = harness({
    getSnapshot: async () => {
      if (fail) throw new Error('FAA SUA HTTP 502');
      return { rows: [row], stale: true, fetchedAt: Date.now() - 60_000 };
    },
  });
  await h.layer.update(h.viewer);
  assert.equal(layerFeedState(h.layer.getStats()), 'stale');
  fail = true;
  await h.layer.update(h.viewer);
  assert.equal(h.layer.getStats().stale, false);
  assert.equal(h.layer.getStats().error, 'FAA SUA HTTP 502');
  assert.equal(layerFeedState(h.layer.getStats()), 'degraded');
});

test('a boundary change alone redraws the zone; identical geometry does not', async () => {
  const moved = ring.map(([lon, lat]) => [lon + 0.5, lat]);
  let rows = [row];
  const h = harness({ getSnapshot: async () => ({ rows }) });
  await h.layer.update(h.viewer);
  const [first] = h.lines().items.values();
  rows = [{ ...row, polygons: [[ring.map((point) => [...point])]] }];
  await h.layer.update(h.viewer);
  assert.equal([...h.lines().items.values()][0], first, 'same geometry kept');
  rows = [{ ...row, polygons: [[moved]] }];
  await h.layer.update(h.viewer);
  const [redrawn] = h.lines().items.values();
  assert.notEqual(redrawn, first, 'moved boundary must redraw');
  assert.notDeepEqual(redrawn.positions, first.positions);
  assert.ok(h.layer.getAnalystRecords()[0].lon > -76.6);
});

test('a camera drag ending over a zone neither selects it nor opens Context', async () => {
  const contextPicks = [];
  const h = harness(
    { getSnapshot: async () => ({ rows: [row] }) },
    {
      pick: () => zonePick('drone-airspace:310:0'),
      openContextCard: (pick) => contextPicks.push(pick),
    },
  );
  await h.layer.update(h.viewer);
  h.clicks.drag();
  assert.equal(h.overlay.entries.get('drone-airspace')?.length ?? 0, 0);
  assert.deepEqual(contextPicks, []);
  h.clicks.handler({ position: { x: 10, y: 10 } });
  assert.equal(contextPicks.length, 1, 'a plain click still opens Context');
});

const fillAlpha = (item) => item.fill[3];
const lineAlpha = (item) => item.style.color[3];

test('setOpacity dims the fill and the outline and 100 % restores them', async () => {
  const h = harness({ getSnapshot: async () => ({ rows: [row] }) });
  await h.layer.update(h.viewer);
  assert.equal(fillAlpha([...h.fills().items.values()][0]), 0.25);
  assert.equal(lineAlpha([...h.lines().items.values()][0]), 0.9);

  h.layer.setOpacity(0.4);
  assert.ok(Math.abs(fillAlpha([...h.fills().items.values()][0]) - 0.1) < 1e-9);
  assert.ok(
    Math.abs(lineAlpha([...h.lines().items.values()][0]) - 0.36) < 1e-9,
  );

  h.layer.setOpacity(1);
  assert.equal(fillAlpha([...h.fills().items.values()][0]), 0.25);
  assert.equal(lineAlpha([...h.lines().items.values()][0]), 0.9);
});

test('a refresh that redraws the zones keeps the opacity', async () => {
  let rows = [row];
  const h = harness({ getSnapshot: async () => ({ rows }) });
  await h.layer.update(h.viewer);
  h.layer.setOpacity(0.4);
  rows = [row, { ...row, stableId: 'second', polygons: [[ring]] }];
  await h.layer.update(h.viewer);
  assert.equal(h.fills().items.size, 2);
  for (const fill of h.fills().items.values())
    assert.ok(Math.abs(fillAlpha(fill) - 0.1) < 1e-9, fill.id);
  for (const line of h.lines().items.values())
    assert.ok(Math.abs(lineAlpha(line) - 0.36) < 1e-9, line.id);
});

test('an opacity set before the layer starts is honoured by its first draw', async () => {
  const h = harness({ getSnapshot: async () => ({ rows: [row] }) });
  h.layer.destroy(h.viewer);
  h.layer.setOpacity(0.5); // no draw sets yet: must not throw
  h.layer.init(h.viewer);
  h.layer.enable(h.viewer);
  await h.layer.update(h.viewer);
  const [fill] = h.fills().items.values();
  assert.ok(Math.abs(fillAlpha(fill) - 0.125) < 1e-9);
});
