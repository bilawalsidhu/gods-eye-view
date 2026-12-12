import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRiverDischargeLayer,
  RIVER_DISCHARGE_POLL_MS,
  RIVER_OUTLOOK_COLORS,
} from './index.js';
import * as context from '../../data/contextStore.js';
import * as picking from '../../data/pickRegistry.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';

const days = Array.from({ length: 9 }, (_, i) =>
  new Date(Date.UTC(2026, 9, 23 + i)).toISOString().slice(0, 10),
);
const fill = (values) => ({
  time: days,
  discharge: values,
  median: values.map((v) => v * 0.9),
  min: values.map((v) => v * 0.5),
  max: values.map((v) => v * 1.8),
  p25: values.map((v) => v * 0.8),
  p75: values.map((v) => v * 1.1),
});
const point = (id, name, peak) => ({
  id,
  name,
  lat: Number(id.split('_')[0]),
  lon: Number(id.split('_')[1]),
  p50: 100,
  p90: 400,
  p99: 1000,
  mean: 150,
  max: 3000,
  series: fill([100, 120, 130, peak, 140, 120, 110, 100, 90]),
});
const snapshot = (points, extra = {}) => ({
  today: '2026-10-24',
  climatology: { from: '2012', to: '2022' },
  fetchedAt: 1_000,
  total: points.length,
  partial: false,
  stale: false,
  points,
  ...extra,
});

const SET_ID = 'river-discharge:points';
const itemId = (id) => `river:${id}`;
const NILE = '30.025_31.225';
const DANUBE = '48.175_16.425';
const RHINE = '50.975_6.925';

/** The real layer over a fake draw port, camera, input and overlay host. */
function harness(getOutlook, { viewRectangle } = {}) {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
  };
  globalThis.window = new EventTarget();
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  const credits = new Map();
  const cards = new Map();
  const boxes = [];
  const renders = [];
  const handlers = [];
  let cardHit = null;
  const viewer = {};
  const camera = fakeCameraPort({
    viewRectangle: viewRectangle ?? {
      west: -20,
      south: 10,
      east: 40,
      north: 60,
    },
  });
  const { draw } = bindFakeDraw(viewer, {
    camera: camera.port,
    frame: { requestRender: (reason) => renders.push(reason) },
  });
  // The card on top at a click, as the host answers the pick registry.
  picking.setClickCardHitTest(() => cardHit);
  const layer = createRiverDischargeLayer({
    source: {
      getOutlook: (box, options) => {
        boxes.push(box);
        return getOutlook(box, options);
      },
      label: 'Open-Meteo · GloFAS model',
    },
    services: {
      picking,
      context,
      credits: {
        riverDischargeCreditHtml: (year) => `credit ${year}`,
        showOnScreenCredit: (_viewer, owner, html) => credits.set(owner, html),
        hideOnScreenCredit: (_viewer, owner) => credits.delete(owner),
      },
    },
    overlayHost: {
      setEntries: (id, entries) => cards.set(id, entries),
      setVisible() {},
      clearSource: (id) => cards.delete(id),
    },
    // The globe's clicks: one listener per click handler installed.
    input: () => ({
      onClick(callback) {
        const handler = { callback, destroyed: false };
        handlers.push(handler);
        return () => {
          handler.destroyed = true;
        };
      },
    }),
  });
  layer.init(viewer);
  layer.enable();
  const live = () => handlers.filter((handler) => !handler.destroyed);
  return {
    layer,
    credits,
    boxes,
    renders,
    camera,
    handlers,
    live,
    get selected() {
      return context.getSelectedEntityContext();
    },
    card: () => cards.get('river-discharge')?.[0] ?? null,
    /** The set the points are drawn in. */
    set: () => draw.set(SET_ID),
    item: (id) => draw.set(SET_ID)?.items.get(itemId(id)),
    count: () => draw.set(SET_ID)?.items.size ?? 0,
    click(id, { onCard = false } = {}) {
      cardHit = onCard
        ? { sourceId: 'river-discharge', entryId: 'river-card' }
        : null;
      const hit = id ? { set: SET_ID, id: itemId(id), surface: false } : null;
      for (const handler of live())
        handler.callback({
          screenPosition: { x: 10, y: 10 },
          topHit: hit,
          drawHit: hit,
        });
    },
    restore() {
      layer.destroy();
      picking.setClickCardHitTest(null);
      for (const name of ['window', 'document']) {
        if (originals[name] === undefined) delete globalThis[name];
        else globalThis[name] = originals[name];
      }
    },
  };
}

test('points are coloured by their own outlook level and credited while shown', async () => {
  const h = harness(async () =>
    snapshot([
      point(NILE, 'Nile', 1200),
      point(DANUBE, 'Danube', 500),
      point(RHINE, 'Rhine', 200),
    ]),
  );
  try {
    assert.equal(await h.layer.update(), true);
    assert.equal(h.count(), 3);
    assert.equal(h.item(NILE).color, RIVER_OUTLOOK_COLORS['very-high']);
    assert.equal(h.item(DANUBE).color, RIVER_OUTLOOK_COLORS.high);
    assert.equal(h.item(RHINE).color, RIVER_OUTLOOK_COLORS.normal);
    assert.ok(h.item(NILE).pixelSize > h.item(RHINE).pixelSize);
    assert.deepEqual(h.item(NILE).pos, fromDegrees(31.225, 30.025));
    const stats = h.layer.getStats();
    assert.deepEqual(stats.levels, {
      'very-high': 1,
      high: 1,
      normal: 1,
      unknown: 0,
    });
    assert.equal(stats.modelled, true);
    assert.equal(stats.today, '2026-10-24');
    assert.equal(h.credits.get('river-discharge'), 'credit 2026');
    for (const [key, value] of Object.entries({
      south: 10,
      west: -20,
      north: 60,
      east: 40,
    }))
      assert.ok(Math.abs(h.boxes[0][key] - value) < 1e-9, key);
    assert.deepEqual(
      h.layer.getRowControls().legend.map((row) => row.count),
      [1, 1, 1],
    );
    assert.equal(picking.findPickOwner(itemId(NILE)), 'river-discharge');
  } finally {
    h.restore();
  }
});

test('a click opens a card that names the river, the numbers and the model caveat', async () => {
  const h = harness(async () => snapshot([point(NILE, 'Nile', 1200)]));
  try {
    await h.layer.update();
    h.click(NILE);
    assert.equal(h.selected?.id, itemId(NILE));
    assert.equal(h.selected.properties.modelled, true);
    assert.equal(h.selected.properties.forecastPeakM3s, 1200);
    const card = h.card();
    assert.equal(card.title, 'Nile');
    assert.equal(card.accent, RIVER_OUTLOOK_COLORS['very-high']);
    // As every selected card: it comes and goes with the click, hangs above
    // the point and hides behind the planet.
    assert.equal(card.stateless, true);
    assert.equal(card.horizonCull, true);
    assert.deepEqual(card.position, fromDegrees(31.225, 30.025));
    assert.deepEqual(card.details, [
      'RIVER DISCHARGE OUTLOOK · MODELLED',
      'Above the 99th percentile',
      '7-day forecast peak 1,200 m³/s on 2026-10-26',
      'Today 120 m³/s',
      'Ensemble on peak day: middle half 960–1,320, highest member 2,160 m³/s',
      '2012–2022 daily flow: median 100 · 90th 400 · 99th 1,000 m³/s',
      'Model outlook, not an observed flood or an official warning',
      'Open-Meteo.com · GloFAS (Copernicus EMS)',
    ]);
    assert.ok(h.item(NILE).pixelSize > 13, 'the selected point grows');
    assert.equal(h.item(NILE).outlineColor, '#ffffff');
    // A click on the card keeps the selection.
    h.click(null, { onCard: true });
    assert.equal(h.selected?.id, itemId(NILE));
    assert.ok(h.card());
    // A click on the map clears it.
    h.click(null);
    assert.equal(h.selected, null);
    assert.equal(h.card(), null);
    assert.equal(h.item(NILE).outlineColor, 'rgba(0, 0, 0, 0.8)');
    // A click on the selected point again clears it too.
    h.click(NILE);
    assert.ok(h.card());
    h.click(NILE);
    assert.equal(h.card(), null);
  } finally {
    h.restore();
  }
});

test('another layer selecting an item ends this layer’s selection', async () => {
  const h = harness(async () => snapshot([point(NILE, 'Nile', 1200)]));
  try {
    await h.layer.update();
    h.click(NILE);
    assert.ok(h.card());
    const other = {};
    context.registerEntityContext(other, {
      id: 'other:1',
      layerId: 'other',
      latitude: 0,
      longitude: 0,
    });
    context.selectEntityContext(other);
    assert.equal(h.card(), null);
    assert.equal(h.item(NILE).outlineColor, 'rgba(0, 0, 0, 0.8)');
    context.getContextStore().entities.delete('other:1');
  } finally {
    h.restore();
  }
});

test('a refreshed forecast rewrites the open card and a vanished point closes it', async () => {
  let peak = 1200;
  let points = () => [point(NILE, 'Nile', peak)];
  const h = harness(async () => snapshot(points()));
  try {
    await h.layer.update();
    h.click(NILE);
    assert.equal(
      h.card().details[2],
      '7-day forecast peak 1,200 m³/s on 2026-10-26',
    );
    peak = 600;
    await h.layer.update();
    assert.equal(h.card().details[1], 'Above the 90th percentile');
    assert.equal(h.selected.properties.forecastPeakM3s, 600);
    points = () => [point(DANUBE, 'Danube', 200)];
    await h.layer.update();
    assert.equal(h.card(), null);
    assert.equal(h.selected, null);
    assert.equal(h.item(NILE), undefined);
  } finally {
    h.restore();
  }
});

test('a failed refresh keeps earlier points as stale; disable releases everything it drew', async () => {
  let fail = false;
  const h = harness(async () => {
    if (fail)
      throw Object.assign(new Error('Open-Meteo HTTP 503'), { status: 503 });
    return snapshot([point(NILE, 'Nile', 300)]);
  });
  try {
    await h.layer.update();
    h.click(NILE);
    fail = true;
    assert.equal(await h.layer.update(), false);
    const stats = h.layer.getStats();
    assert.equal(stats.error, 'Open-Meteo HTTP 503');
    assert.equal(stats.stale, true);
    assert.equal(stats.status, 'stale');
    assert.equal(h.count(), 1);
    assert.equal(h.live().length, 1);
    h.layer.disable();
    assert.equal(h.count(), 0);
    assert.equal(h.set().show, false);
    assert.equal(h.credits.has('river-discharge'), false);
    assert.equal(h.card(), null);
    assert.equal(h.selected, null);
    assert.equal(
      [...context.getContextStore().entities.values()].some(
        (record) => record.layerId === 'river-discharge',
      ),
      false,
      'no context record outlives the layer',
    );
    assert.equal(h.live().length, 0, 'disable releases the clicks');
    assert.equal(picking.findPickOwner(itemId(NILE)), null);
  } finally {
    h.restore();
  }
});

test('destroy disposes the point set and the camera listener', async () => {
  const h = harness(async () => snapshot([point(NILE, 'Nile', 300)]));
  try {
    assert.equal(h.camera.listenerCount('moveEnd'), 1);
    await h.layer.update();
    h.layer.destroy();
    assert.equal(h.set(), undefined, 'the set is disposed');
    assert.equal(h.camera.listenerCount('moveEnd'), 0);
  } finally {
    h.restore();
  }
});

test('the layer refreshes on its own poll until disabled, so the manager ticks its row', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  // Count the intervals the layer holds; a poll left running after disable
  // only shows up here, because a disabled layer's read is a no-op.
  const live = new Set();
  const { setInterval: arm, clearInterval: disarm } = globalThis;
  globalThis.setInterval = (...args) => {
    const id = arm(...args);
    live.add(id);
    return id;
  };
  globalThis.clearInterval = (id) => {
    live.delete(id);
    return disarm(id);
  };
  let reads = 0;
  const h = harness(async () => {
    reads += 1;
    return snapshot([point(NILE, 'Nile', 300)]);
  });
  try {
    assert.equal(live.size, 1, 'enable arms one poll');
    await h.layer.update();
    assert.equal(reads, 1);
    t.mock.timers.tick(RIVER_DISCHARGE_POLL_MS);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 2);
    h.layer.disable();
    assert.equal(live.size, 0, 'disable releases the poll');
    t.mock.timers.tick(RIVER_DISCHARGE_POLL_MS * 2);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 2, 'no poll after disable');
    // DataLayerManager ticks a row's stats every second only for a layer
    // without an interval; with one, a camera-driven count waits for the poll.
    assert.equal(h.layer.updateInterval, 0);
  } finally {
    h.restore();
    globalThis.setInterval = arm;
    globalThis.clearInterval = disarm;
  }
});

test('a camera move reads the new view and the row count follows it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(async (box) =>
    snapshot(
      box.west > 100
        ? [point(NILE, 'Nile', 300), point(DANUBE, 'Danube', 300)]
        : [point(NILE, 'Nile', 300)],
    ),
  );
  try {
    await h.layer.update();
    assert.equal(h.layer.getStats().count, 1);
    h.camera.setViewRectangle({ west: 120, south: -10, east: 150, north: 20 });
    h.camera.emit('moveEnd');
    // Debounced: nothing is asked until the camera has been still.
    assert.equal(h.boxes.length, 1);
    t.mock.timers.tick(800);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(h.boxes.at(-1), {
      south: -10,
      west: 120,
      north: 20,
      east: 150,
    });
    const stats = h.layer.getStats();
    assert.equal(stats.count, 2);
    assert.equal(stats.countLabel, '2 river points');
    assert.equal(h.count(), 2);
    // A disabled layer reads nothing on a camera move.
    h.layer.disable();
    h.camera.emit('moveEnd');
    t.mock.timers.tick(800);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.boxes.length, 2);
  } finally {
    h.restore();
  }
});

test('a view that misses the globe or has no extent asks for the whole world', async () => {
  const world = { south: -90, west: -180, north: 90, east: 180 };
  for (const viewRectangle of [
    null,
    { west: 10, south: 20, east: 10, north: 40 },
    { west: -20, south: 30, east: 40, north: 30 },
  ]) {
    const h = harness(async () => snapshot([point(NILE, 'Nile', 300)]), {
      viewRectangle,
    });
    // The fake port treats null as "no rectangle given"; ask it for none.
    h.camera.setViewRectangle(viewRectangle);
    try {
      await h.layer.update();
      assert.deepEqual(h.boxes.at(-1), world, JSON.stringify(viewRectangle));
    } finally {
      h.restore();
    }
  }
});

test('the renderer hides the far side of the globe: the set culls at the horizon and ignores depth', async () => {
  const h = harness(async () =>
    snapshot([
      point(DANUBE, 'Danube', 200),
      point('-38.025_-62.025', 'Far', 200),
    ]),
  );
  try {
    assert.equal(h.set().spec.horizonCull, true);
    assert.equal(h.set().show, true, 'shown while the layer is on');
    await h.layer.update();
    assert.equal(h.count(), 2, 'both are handed over; the renderer culls');
    for (const item of h.set().items.values())
      assert.equal(item.disableDepthTest, Number.POSITIVE_INFINITY);
  } finally {
    h.restore();
  }
});

test('the set is hidden until the layer is on, and a click is ignored while it is off', async () => {
  const h = harness(async () => snapshot([point(NILE, 'Nile', 300)]));
  try {
    await h.layer.update();
    h.layer.disable();
    assert.equal(h.set().show, false);
    h.layer.enable();
    assert.equal(await h.layer.update(), true);
    assert.equal(h.layer.select(NILE), true);
    assert.equal(h.selected?.id, itemId(NILE));
    h.layer.disable();
    assert.equal(h.layer.select(NILE), false);
  } finally {
    h.restore();
  }
});

test('a peak on the analysis day, where members cannot disagree, shows no spread line', async () => {
  const flat = point(DANUBE, 'Danube', 100);
  const values = [100, 900, 300, 200, 150, 120, 110, 100, 90];
  flat.series = {
    time: days,
    discharge: values,
    median: values,
    min: values,
    max: values,
    p25: values,
    p75: values,
  };
  const h = harness(async () => snapshot([flat]));
  try {
    await h.layer.update();
    h.click(DANUBE);
    const details = h.card().details;
    assert.ok(details.includes('7-day forecast peak 900 m³/s on 2026-10-24'));
    assert.equal(
      details.some((line) => line.startsWith('Ensemble')),
      false,
    );
  } finally {
    h.restore();
  }
});
