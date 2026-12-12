import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkZonesLayer } from './index.js';
import { layerFeedState } from '../../data/feedState.js';
import { WORK_ZONE_BANDS, workZoneBand } from './presentation.js';
import * as context from '../../data/contextStore.js';
import * as picking from '../../data/pickRegistry.js';
import {
  claimPointer,
  releasePointer,
  resetPointerOwnership,
} from '../../data/inputOwnership.js';
import {
  _setTrackedOverlayHostForTest,
  destroyTrackedReadout,
  getActiveTrackedReadoutId,
  initTrackedReadout,
} from '../../data/trackedReadout.js';
import { describeEntity } from '../../data/entityContext.js';
import { readEntityRecord } from '../../data/entityRecords.js';
import { resolvePickedContext } from '../../data/pickedContext.js';
import { toLonLatH } from '../../geo/ellipsoid.js';
import { fakeInput } from '../../input/testDoubles.mjs';
import { hexColor } from '../../render/color.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';

const HOUR = 3600_000;
const now = Date.now();
const event = (id, extra = {}) => ({
  id: `mn:${id}`,
  feed: 'mn',
  type: 'work-zone',
  roads: ['I-94'],
  direction: 'eastbound',
  description: 'Bridge Construction, Head To Head Traffic On The Roadway',
  start: now - 24 * HOUR,
  end: now + 24 * HOUR,
  impact: 'all-lanes-closed',
  workers: true,
  updated: now - 2 * HOUR,
  anchor: [-93.25, 44.98],
  lines: [
    [
      [-93.2, 44.95],
      [-93.3, 45.0],
    ],
  ],
  ...extra,
});
const feed = (id, status = 'live', extra = {}) => ({
  id,
  name: { mn: 'Minnesota', ks: 'Kansas' }[id] ?? id,
  publisher: { mn: 'Minnesota DOT', ks: 'Kansas DOT' }[id] ?? id,
  status,
  count: 1,
  ageMs: 60_000,
  ...extra,
});
const snapshot = (events, feeds = [feed('mn')]) => ({
  feeds,
  events,
  ageMs: 0,
  linesDropped: 0,
});

const CLICK = { x: 10, y: 10 };
// Another layer's picks, as the pick registry names their owner.
picking.registerPickOwner('flights', (id) => id.startsWith('flight:'));

/**
 * The real layer over a fake draw port, the real input dispatcher and the
 * real context store, with a stand-in window for the store and its events.
 */
function harness(getSnapshot, { groundFloor = 250 } = {}) {
  const originalWindow = globalThis.window;
  globalThis.window = new EventTarget();
  const renders = [];
  let picked;
  let cardHit = null;
  const viewer = { scene: { pick: () => picked } };
  const camera = { followed: null, on: () => () => {} };
  const { draw, unbind } = bindFakeDraw(viewer, { camera });
  const input = fakeInput(viewer);
  picking.setClickCardHitTest(() => cardHit);
  const layer = createWorkZonesLayer({
    source: { getSnapshot, label: 'WZDx · US state DOTs' },
    services: {
      render: { governorRequestRender: (reason) => renders.push(reason) },
      picking,
      context,
      groundFloor: { cachedGroundFloor: () => groundFloor },
    },
  });
  layer.init(viewer);
  layer.enable();
  const live = (suffix) =>
    [...draw.sets.values()].find(
      (record) => !record.disposed && record.spec.id.endsWith(suffix),
    );
  const pick = (suffix, id) =>
    id ? { id: { set: live(suffix).spec.id, id } } : undefined;
  return {
    viewer,
    layer,
    draw,
    input,
    renders,
    markers: () => live(':markers'),
    lines: () => live(':lines'),
    marker: (id) => live(':markers')?.items.get(`work-zones:mn:${id}`),
    line: (id, index = 0) =>
      live(':lines')?.items.get(`work-zones:mn:${id}|line|${index}`),
    selected: () => context.getSelectedEntityContext(),
    /** Click the marker or line item `id` of the given kind; no id: the map. */
    click(id, kind = 'markers', at = CLICK) {
      picked = pick(`:${kind}`, id);
      input.click(at);
    },
    /** Click an object another layer drew. */
    clickOther(id = 'flight:abc') {
      picked = { id: { set: 'flights:icons', id } };
      input.click(CLICK);
    },
    /** A card of another layer painted over the click, or none. */
    setCardOver(card) {
      cardHit = card;
    },
    /** A camera drag that returns to where the button went down. */
    drag(id, kind = 'markers') {
      picked = pick(`:${kind}`, id);
      const far = { x: CLICK.x + 120, y: CLICK.y + 80 };
      input.down(CLICK);
      input.move(far, CLICK);
      input.move(CLICK, far);
      input.up(CLICK);
      input.click(CLICK);
    },
    restore() {
      layer.destroy();
      input.destroy();
      unbind();
      picking.setClickCardHitTest(null);
      resetPointerOwnership();
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
    },
  };
}

test('markers and ground-clamped lines take the colour of their lane impact', async (t) => {
  const events = [
    event('closed'),
    event('open', { impact: 'all-lanes-open' }),
    event('detour', { type: 'detour', impact: null, workers: null }),
    event('point', { impact: 'flagging', lines: [] }),
  ];
  const h = harness(async () => snapshot(events));
  t.after(() => h.restore());
  assert.equal(await h.layer.update(), true);
  // Lines drape on terrain and 3D tiles; markers clamp to the same.
  assert.equal(h.lines().spec.clampTo, 'both');
  assert.equal(h.markers().spec.clampTo, 'both');
  assert.equal(h.markers().show, true);
  assert.equal(h.lines().show, true);
  assert.equal(h.markers().items.size, 4);
  assert.equal(h.lines().items.size, 3, 'a point-only event has no line');
  const closed = h.marker('closed');
  assert.equal(closed.height, 'clampGround');
  assert.deepEqual(closed.color, hexColor(WORK_ZONE_BANDS[0].color));
  assert.equal(closed.pixelSize, WORK_ZONE_BANDS[0].pixelSize);
  const line = h.line('closed');
  assert.equal(line.mode, 'draped');
  assert.equal(line.style.kind, 'solid');
  assert.equal(line.widthPx, WORK_ZONE_BANDS[0].width);
  assert.deepEqual(
    line.style.color,
    hexColor(WORK_ZONE_BANDS[0].color, WORK_ZONE_BANDS[0].alpha),
  );
  assert.equal(line.positions.length, 2);
  // Detours are dashed violet.
  const detour = h.line('detour');
  assert.equal(detour.style.kind, 'dash');
  assert.equal(detour.style.length, 12);
  assert.deepEqual(detour.style.color, hexColor('#bf5af2', 0.8));
  // Open-lane work draws thinner and fainter than a closure.
  const open = h.line('open');
  assert.equal(open.style.kind, 'solid');
  assert.ok(open.widthPx < line.widthPx);
  assert.ok(open.style.color[3] < line.style.color[3]);
  const legend = h.layer.getRowControls().legend;
  assert.deepEqual(
    legend.map(({ count }) => count),
    [1, 0, 1, 1, 0, 1],
  );
  assert.match(legend[0].blurb, /not traffic speed/);
  const stats = h.layer.getStats();
  assert.equal(stats.count, 4);
  assert.equal(stats.countLabel, '4 work zones');
  assert.equal(layerFeedState(stats), 'nominal');
  assert.ok(picking.findPickOwner('work-zones:mn:closed|line|0'));
});

test('a click on a zone names it by its road for the entity card, not by its pick id', async (t) => {
  const h = harness(async () =>
    snapshot([event('a'), event('b', { roads: [] })]),
  );
  t.after(() => h.restore());
  await h.layer.update();
  const dataManager = {
    isEnabled: () => true,
    getAll: () => [],
    layers: new Map([['work-zones', { module: h.layer }]]),
  };
  const hitOn = (kind, id) => ({ set: h[kind]().spec.id, id });
  // The marker and each line of an event are one record, as their pick is.
  for (const [kind, id] of [
    ['markers', 'work-zones:mn:a'],
    ['lines', 'work-zones:mn:a|line|0'],
  ]) {
    const identity = resolvePickedContext(hitOn(kind, id), { dataManager });
    assert.equal(identity?.layerId, 'work-zones', id);
    assert.equal(identity.id, 'work-zones:mn:a', id);
    assert.equal(identity.label, 'I-94', id);
    assert.equal(identity.lat, 44.98);
    assert.equal(identity.lon, -93.25);
    assert.equal(describeEntity(dataManager, identity).title, 'I-94', id);
  }
  const unnamed = resolvePickedContext(hitOn('markers', 'work-zones:mn:b'), {
    dataManager,
  });
  assert.equal(unnamed.label, 'Unnamed road');
  // A pick of something that is no longer an event names nothing.
  assert.equal(
    resolvePickedContext(hitOn('markers', 'work-zones:mn:gone'), {
      dataManager,
    }),
    null,
  );
});

test('markers are depth-tested beyond 50 km so the far side of the globe hides them', async (t) => {
  const h = harness(async () => snapshot([event('a')]));
  t.after(() => h.restore());
  await h.layer.update();
  const marker = h.marker('a');
  assert.equal(marker.disableDepthTest, 50_000);
  assert.ok(Number.isFinite(marker.disableDepthTest));
});

test('a click on a marker or its line opens the card; a second click closes it', async (t) => {
  const h = harness(async () => snapshot([event('a'), event('b')]));
  t.after(() => h.restore());
  await h.layer.update();
  h.click('work-zones:mn:a|line|0', 'lines');
  assert.equal(h.selected()?.id, 'work-zones:mn:a');
  const selected = h.selected();
  const card = readEntityRecord(selected.entity).labelModel;
  assert.equal(card.title, 'I-94');
  assert.deepEqual(card.details.slice(0, 2), [
    'WORK ZONE · EASTBOUND',
    'All lanes closed',
  ]);
  assert.ok(card.details.includes('Workers present'));
  assert.ok(
    card.details.some((line) => line.startsWith('Bridge Construction')),
  );
  assert.ok(card.details.some((line) => /^Updated /.test(line)));
  assert.equal(card.details.at(-1), 'Minnesota DOT · WZDx');
  assert.equal(selected.source, 'Minnesota DOT');
  // The selected event is white and larger, marker and line alike.
  assert.deepEqual(h.marker('a').color, hexColor('#ffffff'));
  assert.equal(h.marker('a').pixelSize, WORK_ZONE_BANDS[0].pixelSize + 5);
  assert.deepEqual(h.line('a').style.color, hexColor('#ffffff'));
  assert.equal(h.line('a').widthPx, WORK_ZONE_BANDS[0].width + 2);
  // Lifted to the cached ground floor.
  const anchor = readEntityRecord(selected.entity).displayPosition();
  assert.ok(Math.abs(toLonLatH(anchor).height - 250) < 1);
  h.click('work-zones:mn:b');
  assert.equal(h.selected()?.id, 'work-zones:mn:b');
  assert.deepEqual(h.marker('a').color, hexColor(WORK_ZONE_BANDS[0].color));
  assert.equal(h.line('a').widthPx, WORK_ZONE_BANDS[0].width);
  assert.deepEqual(h.marker('b').color, hexColor('#ffffff'));
  h.click('work-zones:mn:b');
  assert.equal(h.selected(), null);
  assert.equal(context.getContextStore().entities.size, 0);
  assert.deepEqual(h.marker('b').color, hexColor(WORK_ZONE_BANDS[0].color));
});

test('a click on empty map closes the card, and another layer’s object leaves it open', async (t) => {
  const h = harness(async () => snapshot([event('a')]));
  t.after(() => h.restore());
  await h.layer.update();
  h.click('work-zones:mn:a');
  assert.equal(h.selected()?.id, 'work-zones:mn:a');
  h.clickOther();
  assert.equal(h.selected()?.id, 'work-zones:mn:a', 'a flight is not the map');
  h.click(null);
  assert.equal(h.selected(), null);
  assert.deepEqual(h.marker('a').color, hexColor(WORK_ZONE_BANDS[0].color));
});

test('a camera drag that ends where it began selects nothing', async (t) => {
  const h = harness(async () => snapshot([event('a')]));
  t.after(() => h.restore());
  await h.layer.update();
  h.drag('work-zones:mn:a');
  assert.equal(h.selected(), null);
  h.click('work-zones:mn:a');
  assert.equal(h.selected()?.id, 'work-zones:mn:a');
});

test('another layer’s card painted over a work zone takes the click', async (t) => {
  const h = harness(async () => snapshot([event('a'), event('b')]));
  t.after(() => h.restore());
  await h.layer.update();
  h.setCardOver({ sourceId: 'earthquakes', entryId: 'quake:1' });
  h.click('work-zones:mn:a');
  assert.equal(h.selected(), null, 'the item under the card does not act');
  h.setCardOver(null);
  h.click('work-zones:mn:a');
  h.setCardOver({ sourceId: 'earthquakes', entryId: 'quake:1' });
  h.click(null);
  assert.equal(h.selected()?.id, 'work-zones:mn:a', 'not an empty-map click');
});

test('clicks are heard only while the layer is on and no tool holds the pointer', async (t) => {
  const h = harness(async () => snapshot([event('a')]));
  t.after(() => h.restore());
  await h.layer.update();
  const lease = claimPointer('draw');
  h.click('work-zones:mn:a');
  assert.equal(h.selected(), null, 'a tool owns the pointer');
  assert.ok(releasePointer(lease));
  h.click('work-zones:mn:a');
  assert.equal(h.selected()?.id, 'work-zones:mn:a');
  assert.equal(h.input.input.subscriberCount(), 1);
  h.layer.disable();
  assert.equal(h.input.input.subscriberCount(), 0, 'disable stops listening');
});

test('the selected event is the tracked readout’s card, as an ALPR camera is', async (t) => {
  const h = harness(async () => snapshot([event('a'), event('b')]));
  const published = [];
  _setTrackedOverlayHostForTest({
    setEntries: (sourceId, entries) => published.push(entries),
    setVisible() {},
    clearSource: () => published.push([]),
  });
  initTrackedReadout(h.viewer);
  t.after(() => {
    destroyTrackedReadout();
    _setTrackedOverlayHostForTest(null);
    h.restore();
  });
  await h.layer.update();
  h.click('work-zones:mn:a');
  assert.equal(getActiveTrackedReadoutId(), 'work-zones:mn:a');
  const entry = published.at(-1)[0];
  assert.equal(entry.title, 'I-94');
  assert.equal(entry.accent, WORK_ZONE_BANDS[0].color);
  assert.ok(entry.details.includes('All lanes closed'));
  assert.equal(entry.horizonCull, true);
  // The card is anchored on the ground floor under the event.
  assert.ok(Math.abs(toLonLatH(entry.position()).height - 250) < 1);
  h.click('work-zones:mn:b');
  assert.equal(getActiveTrackedReadoutId(), 'work-zones:mn:b');
  h.click(null);
  assert.equal(getActiveTrackedReadoutId(), null);
});

test('a refresh sends the renderer only what changed and closes the card of a vanished event', async (t) => {
  let events = [event('a'), event('b')];
  const h = harness(async () => snapshot(events));
  t.after(() => h.restore());
  await h.layer.update();
  const kept = h.marker('a');
  const keptLine = h.line('a');
  const writes = () => h.markers().writes + h.lines().writes;
  const before = writes();
  await h.layer.update();
  assert.equal(writes(), before, 'an unchanged refresh writes nothing');
  h.click('work-zones:mn:b');
  events = [event('a'), event('c', { impact: 'some-lanes-closed' })];
  await h.layer.update();
  assert.equal(h.marker('a'), kept, 'unchanged marker reused');
  assert.equal(h.line('a'), keptLine, 'unchanged line reused');
  assert.equal(h.marker('b'), undefined);
  assert.equal(h.line('b'), undefined);
  assert.ok(h.marker('c'));
  assert.equal(h.selected(), null);
  assert.equal(context.getContextStore().entities.size, 0);
  assert.equal(h.layer.getStats().count, 2);
  assert.equal(picking.findPickOwner('work-zones:mn:b'), null);
  assert.ok(picking.findPickOwner('work-zones:mn:c|line|0'));
});

test('a changed selected event reopens its card on the redrawn items', async (t) => {
  let events = [
    event('a', {
      lines: [
        [
          [-93.2, 44.95],
          [-93.3, 45.0],
        ],
        [
          [-93.4, 45.1],
          [-93.5, 45.2],
        ],
      ],
    }),
  ];
  const h = harness(async () => snapshot(events));
  t.after(() => h.restore());
  await h.layer.update();
  assert.ok(h.line('a', 1));
  h.click('work-zones:mn:a');
  const first = h.selected().entity;
  events = [event('a', { impact: 'some-lanes-closed' })];
  await h.layer.update();
  assert.equal(h.selected()?.id, 'work-zones:mn:a');
  assert.notEqual(
    h.selected().entity,
    first,
    'a new carrier for the new facts',
  );
  assert.equal(
    readEntityRecord(h.selected().entity).labelModel.details[1],
    'Some lanes closed',
  );
  // Still drawn selected, in the changed band's size, and the line it lost goes.
  assert.deepEqual(h.marker('a').color, hexColor('#ffffff'));
  assert.equal(h.marker('a').pixelSize, WORK_ZONE_BANDS[1].pixelSize + 5);
  assert.equal(h.line('a', 1), undefined);
  assert.equal(picking.findPickOwner('work-zones:mn:a|line|1'), null);
});

test('failed feeds read partial; a failed refresh keeps events as stale', async (t) => {
  let mode = 'partial';
  const h = harness(async () => {
    if (mode === 'down') throw new Error('WZDx HTTP 503');
    return snapshot(
      [event('a')],
      [
        feed('mn'),
        feed('ks', 'unavailable', { count: 0, ageMs: null }),
        feed('nd', 'stale'),
      ],
    );
  });
  t.after(() => h.restore());
  await h.layer.update();
  let stats = h.layer.getStats();
  assert.equal(stats.partial, true);
  assert.equal(stats.stale, false);
  assert.equal(layerFeedState(stats), 'partial');
  assert.equal(
    h.layer.getRowControls().info,
    '1 feed live · feed nd stale · feed Kansas unreachable',
  );
  mode = 'down';
  assert.equal(await h.layer.update(), false);
  stats = h.layer.getStats();
  assert.equal(stats.stale, true);
  assert.equal(stats.error, 'WZDx HTTP 503');
  assert.equal(stats.count, 1, 'events from the last read stay up');
  assert.equal(h.markers().items.size, 1, 'and stay drawn');
  assert.equal(layerFeedState(stats), 'stale');
});

test('with nothing shown a failure reads unavailable', async (t) => {
  const h = harness(async () => {
    throw new Error('WZDx HTTP 503');
  });
  t.after(() => h.restore());
  await h.layer.update();
  assert.equal(layerFeedState(h.layer.getStats()), 'unavailable');
});

test('every feed stale reads stale even when the read succeeded', async (t) => {
  const h = harness(async () =>
    snapshot([event('a')], [feed('mn', 'stale'), feed('ks', 'unavailable')]),
  );
  t.after(() => h.restore());
  await h.layer.update();
  assert.equal(layerFeedState(h.layer.getStats()), 'stale');
});

test('a response landing after disable draws nothing', async (t) => {
  let resolve;
  const h = harness(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  t.after(() => h.restore());
  const pending = h.layer.update();
  h.layer.disable();
  resolve(snapshot([event('late')]));
  assert.equal(await pending, false);
  assert.equal(h.markers().items.size, 0);
  assert.equal(h.lines().items.size, 0);
  assert.equal(picking.findPickOwner('work-zones:mn:late'), null);
});

test('disable hides and empties both sets, releases the card and the pick owner; destroy disposes them', async (t) => {
  const h = harness(async () => snapshot([event('a')]));
  t.after(() => h.restore());
  await h.layer.update();
  h.click('work-zones:mn:a');
  const markers = h.markers();
  const lines = h.lines();
  h.layer.disable();
  assert.equal(markers.show, false);
  assert.equal(lines.show, false);
  assert.equal(markers.items.size + lines.items.size, 0);
  assert.equal(h.selected(), null);
  assert.equal(context.getContextStore().entities.size, 0);
  assert.equal(picking.findPickOwner('work-zones:mn:a'), null);
  // Enabling again draws again, in the same sets.
  h.layer.enable();
  await h.layer.update();
  assert.equal(h.markers(), markers);
  assert.equal(markers.show, true);
  assert.equal(markers.items.size, 1);
  h.layer.destroy();
  assert.equal(markers.disposed, true);
  assert.equal(lines.disposed, true);
});

test('two layers on one renderer draw in sets of their own', (t) => {
  const h = harness(async () => snapshot([]));
  t.after(() => h.restore());
  const second = createWorkZonesLayer({
    source: { getSnapshot: async () => snapshot([]) },
    services: {
      render: { governorRequestRender() {} },
      picking,
      context,
    },
  });
  assert.doesNotThrow(() => second.init(h.viewer));
  second.destroy();
});

test('bands: unknown and missing impacts fall back to the unreported band', () => {
  assert.equal(
    workZoneBand({ type: 'work-zone', impact: 'weird' }).id,
    'unknown',
  );
  assert.equal(workZoneBand({ type: 'detour', impact: null }).id, 'detour');
  assert.equal(
    workZoneBand({ type: 'work-zone', impact: 'some-lanes-closed-split' }).id,
    'lanes',
  );
});
