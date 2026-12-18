// Choosing frames: the last published step, the minute each hour keeps, pins
// a step makes, playback's own position, and what a pick waits for.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryLayer } from './index.js';
import { frameCandidates } from './model.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';
import {
  BOX,
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  manualTimers,
  settle,
} from './testDoubles.mjs';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';

afterEach(() => resetRecentImageryExtensionsForTests());

const product = (label, letter, frames) => ({
  label,
  name: `Weather ${label}`,
  source: 'weather',
  sensor: 'Test imager',
  resolutionM: 1000,
  gibsLayer: `TEST_${label}`,
  maxLevel: 7,
  format: 'png',
  cmrCollection: null,
  overview: true,
  kind: 'weather',
  cloud: false,
  linkLetter: letter,
  credit: 'Test credit',
  frames,
});

/** GX: 10-minute steps, 6 hours, 30 minutes late; `extra` adds a 15-minute GY. */
function register({ extra = false, frames = {} } = {}) {
  const products = {
    GX: product('GX', 'W', {
      stepMinutes: 10,
      hours: 6,
      latencyMinutes: 30,
      ...frames,
    }),
  };
  if (extra)
    products.GY = product('GY', 'Y', {
      stepMinutes: 15,
      hours: 6,
      latencyMinutes: 30,
    });
  registerRecentImageryExtensions({
    products,
    kindLabels: { weather: 'Weather' },
  });
}

const NOW = '2026-09-21T15:00:00Z';
const hours = (p = 'GX') => frameCandidates(p, NOW);
const K = (h) => `GX:2026-09-21T${String(h).padStart(2, '0')}`;

async function mount(t, controller = fakeController()) {
  const catalog = fakeCatalog();
  const renderer = fakeRenderer();
  const thumbnails = fakeThumbnails();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    renderer,
    thumbnails,
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date(NOW),
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  layer.setParams({ detail: '30m' });
  const viewer = {
    camera: {},
    scene: { canvas: { clientWidth: 1000 }, requestRender() {} },
  };
  bindFakeCesiumCamera(viewer, {});
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(controller);
  t.after(() => layer.destroy());
  layer.enable();
  layer.setBox(BOX);
  catalog.resolveLast([candidate('S30', '2026-09-18')]);
  await settle();
  const answer = async (days) => {
    catalog.resolveLast(days);
    await settle();
  };
  return { layer, catalog, renderer, thumbnails, timers, answer, controller };
}

/** A weather run with every hour probed (`status(key)`, present by default). */
async function weather(t, { status = () => 'present', ...options } = {}) {
  const mounted = await mount(t, options.controller);
  mounted.layer.setKind('weather');
  await mounted.answer(hours());
  for (const h of hours()) {
    const s = status(h.key);
    if (s) mounted.thumbnails.probe(h.key, s);
  }
  await settle();
  return mounted;
}

function fire(timers, ms) {
  for (const [id, entry] of [...timers.pending])
    if (entry.ms === ms) {
      timers.pending.delete(id);
      entry.fn();
    }
}
const pendingOf = (timers, ms) =>
  [...timers.pending.values()].filter((e) => e.ms === ms).length;
async function tick(timers, n = 1) {
  for (let i = 0; i < n; i += 1) {
    fire(timers, 1000);
    await settle();
  }
}

test('an hour lists steps up to its last published one: the newest stops at now less latency', () => {
  register();
  const list = hours();
  assert.equal(list[0].key, K(14));
  assert.equal(list[0].lastMinute, 30, '15:00 less 30 minutes is 14:30');
  assert.equal(list[1].lastMinute, 50);
});

test('no step after now less latency is drawn, offered or played', async (t) => {
  register();
  const { layer, renderer, timers } = await weather(t);
  assert.deepEqual(layer.getSnapshot().frameSteps.at(-1), {
    key: K(14),
    minute: 30,
  });
  layer.setFrame(K(14), 50);
  await settle();
  assert.equal(renderer.drawn.a.minute, 30, 'held at 14:30');
  layer.setPlaying(true);
  await tick(timers);
  assert.equal(renderer.drawn.a.key, K(9), 'play wraps after 14:30');
  assert.equal(renderer.drawn.a.minute, 0);
});

test('a step picked in the hour START HERE previews pins that hour as A', async (t) => {
  register();
  const { layer, timers } = await weather(t);
  assert.equal(layer.getSnapshot().shown.a, K(14), 'START HERE previews 14:00');
  assert.equal(layer.getParams().a, null);
  layer.setFrame(K(14), 20);
  await settle();
  assert.equal(layer.getParams().a, K(14), 'the pick pins A');
  layer.focus(3);
  for (const e of [...timers.pending.values()]) if (e.ms !== 1000) e.fn();
  await settle();
  assert.equal(layer.getSnapshot().shown.a, K(14), 'a focus move keeps it');
});

test('a shared hour outside the rolling hours is looked up on its own hour, not dropped', async (t) => {
  register();
  const { layer, catalog, answer } = await mount(t);
  layer.setParams({ kind: 'weather', a: K(8) });
  await settle();
  await answer(hours());
  assert.equal(layer.getParams().a, K(8), 'kept while it is looked up');
  const { request } = catalog.searches.at(-1);
  assert.deepEqual(request.products, ['GX']);
  assert.equal(
    frameCandidates('GX', request.now)[0].key,
    K(8),
    'searched as of its own hour',
  );
  await answer(frameCandidates('GX', '2026-09-21T09:29:59Z'));
  assert.equal(layer.getParams().a, K(8), 'found: still pinned');
  assert.ok(layer.getSnapshot().candidates.some((c) => c.key === K(8)));
});

test('A and B keep their own minutes', async (t) => {
  register();
  const { layer, renderer } = await weather(t);
  layer.setMode('ab');
  layer.setAssignment('a', K(12));
  layer.setAssignment('b', K(11));
  await settle();
  layer.setFrame(K(12), 20);
  await settle();
  assert.equal(renderer.drawn.a.minute, 20);
  assert.equal(renderer.drawn.b.key, K(11));
  assert.equal(renderer.drawn.b.minute, 0, 'B stays at 11:00');
});

test('after clear and a new box, another product is drawn on its own cadence', async (t) => {
  register({ extra: true });
  const { layer, answer, renderer, thumbnails } = await mount(t);
  layer.setKind('weather');
  await answer(hours('GX'));
  for (const h of hours('GX')) thumbnails.probe(h.key, 'present');
  await settle();
  layer.setFrame(K(12), 10);
  await settle();
  layer.clear();
  await settle();
  layer.setBox({ west: 139.9, south: 35.6, east: 140.0, north: 35.7 });
  await settle();
  await answer(hours('GY'));
  for (const h of hours('GY')) thumbnails.probe(h.key, 'present');
  await settle();
  assert.equal(renderer.drawn.a?.product, 'GY');
  assert.equal(renderer.drawn.a.minute, 0);
});

test('playback keeps the B pin when A reaches its hour', async (t) => {
  register();
  const { layer, timers } = await weather(t);
  layer.setMode('ab');
  layer.setAssignment('a', K(12));
  layer.setAssignment('b', K(13));
  layer.setFrame(K(12), 50);
  await settle();
  layer.setPlaying(true);
  await tick(timers);
  assert.equal(layer.getParams().b, K(13), 'B kept');
  assert.equal(layer.getParams().a, K(14), 'A passes over B’s hour');
});

test('playback leaves a failed hour instead of looping on it', async (t) => {
  register();
  const oldest = K(9);
  const { layer, timers } = await weather(t, {
    status: (key) => (key === oldest ? 'error' : 'present'),
  });
  layer.setFrame(K(14), 30);
  await settle();
  layer.setPlaying(true);
  const seen = [];
  for (let i = 0; i < 4; i += 1) {
    await tick(timers);
    seen.push(layer.getParams().a);
  }
  assert.equal(seen[0], K(10), `skips 09:00: ${seen}`);
  assert.ok(!seen.includes(oldest));
});

test('playback waits on an hour still being probed, never jumping back', async (t) => {
  register();
  const { layer, timers, thumbnails, renderer } = await weather(t, {
    status: (key) => (key === K(12) ? null : 'present'),
  });
  layer.setFrame(K(11), 50);
  await settle();
  layer.setPlaying(true);
  await tick(timers);
  assert.equal(
    renderer.drawn.a.key,
    K(11),
    '11:50 stays while 12:00 is probed',
  );
  await tick(timers);
  assert.equal(renderer.drawn.a.key, K(11));
  thumbnails.probe(K(12), 'present');
  await settle();
  assert.equal(renderer.drawn.a.key, K(12));
  assert.equal(renderer.drawn.a.minute, 0);
  await tick(timers);
  assert.equal(renderer.drawn.a.minute, 10);
});

test('playback moves past an hour whose probe never answers', async (t) => {
  register();
  const { layer, timers } = await weather(t, {
    status: (key) => (key === K(12) ? null : 'present'),
  });
  layer.setFrame(K(11), 50);
  await settle();
  layer.setPlaying(true);
  await tick(timers, 5);
  assert.equal(layer.getParams().a, K(13), 'on to 13:00');
});

test('a listener that pauses on a played frame stops playback for good', async (t) => {
  register();
  const { layer, renderer, timers } = await weather(t);
  layer.setFrame(K(12), 0);
  await settle();
  let seen = null;
  let once = false;
  layer.subscribe((snapshot) => {
    if (!once && snapshot?.frameMinute === 10) {
      once = true;
      seen = snapshot.playing;
      layer.setPlaying(false);
    }
  });
  layer.setPlaying(true);
  fire(timers, 1000);
  assert.equal(seen, true, 'the frame arrives while playing');
  assert.equal(pendingOf(timers, 1000), 0, 'nothing re-armed after the pause');
  assert.equal(layer.getSnapshot().playing, false);
  await tick(timers);
  assert.equal(renderer.drawn.a.minute, 10);
});

test('a refused step leaves the minute and the map as they were', async (t) => {
  register();
  const { layer, renderer } = await weather(t, {
    status: (key) => (key === K(13) ? 'empty' : 'present'),
  });
  layer.setFrame(K(12), 10);
  await settle();
  layer.setShowUnavailable(true);
  await settle();
  assert.equal(layer.setFrame(K(13), 40), false);
  await settle();
  assert.equal(layer.getParams().a, K(12));
  assert.equal(renderer.drawn.a.minute, 10);
  assert.equal(layer.getSnapshot().frameMinute, 10);
});

test('a box from setParams stops playback', async (t) => {
  register();
  const { layer } = await weather(t);
  layer.setFrame(K(12), 0);
  layer.setPlaying(true);
  const p = layer.getParams();
  layer.setParams({
    kind: 'weather',
    west: p.west + 100000,
    east: p.east + 100000,
    south: p.south,
    north: p.north,
    a: K(10),
  });
  await settle();
  assert.equal(layer.getSnapshot().playing, false);
});

test('START HERE passes over an hour whose thumbnail failed', async (t) => {
  register();
  const { layer } = await weather(t, {
    status: (key) => (key === K(14) ? 'error' : 'present'),
  });
  const s = layer.getSnapshot();
  assert.equal(s.recommended?.key, K(13));
  assert.equal(s.shown.a, K(13));
  assert.ok(
    s.candidates.some((c) => c.key === K(14)),
    'still listed',
  );
});

test('a step in an unprobed hour keeps the frame and the basemap lease until it can draw', async (t) => {
  register();
  const controller = fakeController();
  const { layer, thumbnails, answer } = await mount(t, controller);
  layer.setKind('weather');
  await answer(hours());
  layer.setMode('basemap');
  thumbnails.probe(K(14), 'present');
  thumbnails.probe(K(13), 'present');
  await settle();
  layer.setFrame(K(13), 0);
  await settle();
  controller.lease?.settle();
  await settle();
  await settle();
  const before = controller.calls.length;
  layer.setFrame(K(10), 0);
  await settle();
  assert.equal(
    layer.getSnapshot().shown.a,
    K(13),
    '13:00 stays while 10:00 is probed',
  );
  thumbnails.probe(K(10), 'present');
  await settle();
  await settle();
  assert.deepEqual(controller.calls.slice(before), [], 'no release or acquire');
  assert.equal(layer.getSnapshot().shown.a, K(10));
  assert.equal(layer.getParams().a, K(10));
});

test('point inspection gives the hour’s time, not midnight', async (t) => {
  register();
  const { layer } = await weather(t);
  const v = layer.getValueAt(
    (BOX.south + BOX.north) / 2,
    (BOX.west + BOX.east) / 2,
  );
  assert.ok(v);
  assert.equal(new Date(v.at).toISOString(), '2026-09-21T14:00:00.000Z');
});
