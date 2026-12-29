import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { fakeInput } from '../input/testDoubles.mjs';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';
import { fakeLayerManager } from '../testSupport/fakeLayerManager.mjs';
import { createGevActionRunner } from '../voice/gevActions.js';
import { presentCctvPanel } from './cctvPresentation.js';
import { CONTEXT_SHOW_VIEW_EVENT } from './contextEvents.js';
import { closeContextSearch, contextSearchText } from './contextSearch.js';
import { installEntityContext } from './entityContextBridge.js';
import { createLayerCounts } from './layerCounts.js';
import { useDisplayStore } from './stores/display.js';
import { createViewWeather } from './viewWeather.js';
import { applicationPinia } from './vueRuntime.js';
import ContextView from './views/ContextView.vue';
import { useCctvStore } from './stores/cctv.js';
import { useEntityCardStore } from './stores/entityCard.js';
import { useLayerCountsStore } from './stores/layerCounts.js';
import { usePanelChromeStore } from './stores/panelChrome.js';

const observation = (temperatureC) => ({
  weather: { temperatureC, weatherCode: 0, timeZone: 'America/Los_Angeles' },
});

function weatherRequests() {
  const reads = [];
  return {
    reads,
    spotWeather(lat, lon, { signal, exactPoint }) {
      const result = Promise.withResolvers();
      reads.push({ lat, lon, signal, exactPoint, ...result });
      return result.promise;
    },
  };
}

function mountInspector(
  t,
  {
    regionalBrief,
    spotWeather,
    layers = [],
    pinia = createPinia(),
    pickWorldAsync,
  } = {},
) {
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url).endsWith('/wikidata_cities/cities.json')
      ? Response.json({
          rows: [
            ['Seattle', 47.61, -122.31, 750_000, 'US', 'Q5083'],
            ['Badajoz', 38.88, -6.97, 150_000, 'ES', 'Q15681'],
            ['Elvas', 38.88, -7.17, 20_000, 'PT', 'Q997224'],
          ],
        })
      : new Response('', { status: 503 }),
  );
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let wall = Date.parse('2026-11-21T12:00:00Z');
  t.mock.method(Date, 'now', () => wall);
  let visible = true;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (visible ? 'visible' : 'hidden'),
  });
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const cards = useEntityCardStore(pinia);
  const layerCounts = useLayerCountsStore(pinia);
  const display = useDisplayStore(pinia);
  const chrome = usePanelChromeStore(pinia);
  const owner = chrome.connect({});
  const viewer = { scene: { canvas: document.createElement('canvas') } };
  const input = fakeInput(viewer);
  const listeners = new Map();
  let pose = null;
  let moving = false;
  const { unbind } = bindFakeDraw(viewer, {
    camera: {
      pose: () => pose ?? {},
      viewRectangle: () => null,
      on(event, callback) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        // Inspect and the voice runner can both follow the same event.
        const subscribed = listeners.get(event).add(callback);
        return () => subscribed.delete(callback);
      },
    },
  });
  const { manager } = fakeLayerManager(t, layers);
  const disconnect = installEntityContext({
    viewer,
    pinia,
    getDataManager: () => manager,
    regionalBrief,
    spotWeather,
    pickWorldAsync,
    inspector: {
      counts: createLayerCounts({
        getCounts: async () => ({ counts: [] }),
        readState: () => layerCounts.state,
        writeState: layerCounts.publish,
        readShown: () => cards.inspector.shown,
      }),
    },
  });
  const app = createApp(ContextView).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    disconnect();
    chrome.detach(owner);
    input.destroy();
    unbind();
    delete document.visibilityState;
  });
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  return {
    host,
    viewer,
    manager,
    cards,
    display,
    facts: () => host.querySelector('.view-context__tiles--facts').textContent,
    clock: () => host.querySelector('.view-context__region').textContent,
    async setOpen(open) {
      chrome.publish(owner, 'global-context-panel', { collapsed: !open });
      await nextTick();
    },
    async point(lat, { lon = -122.31, height = 40_000, settled = true } = {}) {
      const event = settled ? 'moveEnd' : moving ? 'changed' : 'moveStart';
      pose = { lat, lon, height };
      moving = !settled;
      for (const callback of [...(listeners.get(event) ?? [])]) callback();
      await nextTick();
    },
    async advance(ms = 1000) {
      wall += ms;
      t.mock.timers.tick(ms);
      await nextTick();
    },
    async flush() {
      await new Promise((resolve) => setImmediate(resolve));
      await nextTick();
    },
    jumpWall(ms) {
      wall += ms;
    },
    setVisible(next) {
      visible = next;
      document.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

test("the view's weather and local time come from the weather alone", async (t) => {
  const briefs = [];
  const weathers = [];
  const { point, advance, flush, facts, clock } = mountInspector(t, {
    regionalBrief: async (...args) => (briefs.push(args), null),
    spotWeather: async (...args) => (
      weathers.push(args),
      {
        weather: { temperatureC: 21.4, weatherCode: 0, timeZone: 'Asia/Tokyo' },
      }
    ),
  });
  await point(35.71, { lon: 139.81 });
  await advance(400);
  await flush();
  assert.equal(weathers.length, 1);
  assert.deepEqual(briefs, [], 'no brief: no place lookup, no news search');
  assert.match(facts(), /21 °C/);
  assert.match(clock(), /local/);
});

test('moving Context replaces a weather reading only after the new spot settles', async (t) => {
  const { reads, spotWeather } = weatherRequests();
  const { point, advance, flush, facts, clock } = mountInspector(t, {
    spotWeather,
  });

  await point(47.61);
  await advance();
  reads[0].resolve(observation(18));
  await flush();
  assert.match(facts(), /18 °C/);

  await point(47.81);
  assert.doesNotMatch(
    facts(),
    /18 °C/,
    'a new cell must hide the last cell’s reading immediately',
  );
  assert.match(clock(), /UTC · local time loading…$/);
  await flush();
  assert.doesNotMatch(clock(), /\d\d:\d\d local/);
  await advance();
  assert.equal(reads.length, 2);

  await point(48.01, { settled: false });
  await advance();
  assert.equal(
    reads[1].signal?.aborted,
    true,
    'the superseded request is cancelled',
  );
  reads[1].resolve(observation(32));
  await flush();
  assert.doesNotMatch(
    facts(),
    /32 °C/,
    'a late answer cannot display under another cell',
  );
  await point(48.21, { settled: false });
  await advance();
  assert.equal(reads.length, 2, 'moving camera updates never request weather');

  await point(48.22);
  await advance();
  assert.equal(
    reads.length,
    3,
    'settling within the last cell requests it once',
  );
  assert.equal(reads[2].lat, 48.22);
  reads[2].reject(new Error('fixture refused'));
  await flush();
  assert.doesNotMatch(facts(), /Weather/);
  assert.match(facts(), /Daylight/);
  assert.doesNotMatch(
    clock(),
    /local/,
    'a failed new cell clears its borrowed zone',
  );

  // After the short retry, a good reading owns the cell. The provider can
  // then go unavailable while the camera stays parked in the same cell.
  await advance(15 * 4000);
  await advance();
  assert.equal(reads.length, 4);
  assert.doesNotMatch(facts(), /Weather/);
  reads[3].resolve(observation(25));
  await flush();
  assert.match(facts(), /25 °C/);
  await advance(165 * 4000);
  await advance();
  assert.equal(reads.length, 5);
  reads[4].reject(new Error('provider no longer has a reading'));
  await flush();
  assert.doesNotMatch(
    facts(),
    /25 °C/,
    'a failed parked refresh drops its old observation',
  );
  assert.doesNotMatch(facts(), /Weather/);
  assert.doesNotMatch(clock(), /local/, 'a failed refresh shows plain UTC');
});

test('remounting Context near the earlier cell shows UTC until the new cell answers', async (t) => {
  const { reads, spotWeather } = weatherRequests();
  const f = mountInspector(t, { spotWeather });
  await f.point(34.848, { lon: -114.614 });
  await f.advance(400);
  reads[0].resolve(observation(18));
  await f.flush();
  assert.match(f.clock(), /local/);

  await f.setOpen(false);
  assert.equal(f.host.querySelector('.view-context__region'), null);
  await f.point(34.719, { lon: -114.488 });
  await f.advance();
  assert.equal(reads.length, 1);

  await f.setOpen(true);
  await f.advance(400);
  assert.equal(reads.length, 2);
  assert.equal(reads[1].lat, 34.719);
  assert.match(f.clock(), /UTC/);
  assert.match(f.clock(), /UTC · local time loading…$/);
  assert.doesNotMatch(f.facts(), /18 °C/);

  reads[1].resolve({
    weather: { ...observation(21).weather, timeZone: 'America/Phoenix' },
  });
  await f.flush();
  assert.match(f.clock(), /local/);
  assert.match(f.facts(), /21 °C/);
});

test('crossing from Arizona to Nevada in one weather cell waits for the new point’s own zone', async (t) => {
  const { reads, spotWeather } = weatherRequests();
  const f = mountInspector(t, { spotWeather });
  // Opposite sides of the Colorado River at Hoover Dam, in the same 0.1° cell.
  await f.point(36.015, { lon: -114.735 });
  await f.advance(400);
  reads[0].resolve({
    weather: { temperatureC: 18, timeZone: 'America/Phoenix' },
  });
  await f.flush();
  assert.match(f.clock(), /05:00 local, 12:00 UTC$/);

  await f.point(36.015, { lon: -114.746 });
  assert.match(f.clock(), /12:00 UTC · local time loading…$/);
  assert.doesNotMatch(f.clock(), /05:00/);
  await f.advance(400);
  assert.equal(reads.length, 2);
  assert.equal(reads[1].lon, -114.746);
  assert.equal(reads[1].exactPoint, true);
  reads[1].resolve({
    weather: { temperatureC: 20, timeZone: 'America/Los_Angeles' },
  });
  await f.flush();
  assert.match(f.clock(), /04:00 local, 12:00 UTC$/);
});

test('a cached observation from across the border does not supply local time', async (t) => {
  const { reads, spotWeather } = weatherRequests();
  const f = mountInspector(t, { spotWeather });
  await f.point(38.832, { lon: -7.1 });
  await f.advance(400);
  reads[0].resolve({
    coordinates: { latitude: 38.828, longitude: -7.1 },
    weather: { temperatureC: 18, weatherCode: 0, timeZone: 'Europe/Madrid' },
  });
  await f.flush();
  assert.match(f.clock(), /UTC/);
  assert.doesNotMatch(f.clock(), /local/);
});

test('a fresh response at rounded request coordinates shows local time offshore', async (t) => {
  const { reads, spotWeather } = weatherRequests();
  const f = mountInspector(t, { spotWeather });
  await f.point(-30.123456, { lon: -130.654321 });
  await f.advance(400);
  reads[0].resolve({
    coordinates: { latitude: -30.12346, longitude: -130.65432 },
    weather: { temperatureC: 18, weatherCode: 0, timeZone: 'Etc/GMT+9' },
  });
  await f.flush();
  assert.match(f.clock(), /local.*UTC/);
});

async function failedWeatherShortcut(t, layers = [], { pickWorldAsync } = {}) {
  const { reads, spotWeather } = weatherRequests();
  const f = mountInspector(t, {
    spotWeather,
    layers,
    pinia: applicationPinia(),
    pickWorldAsync,
  });
  await f.point(47.61);
  await f.advance(400);
  reads[0].resolve(null);
  await f.flush();
  assert.doesNotMatch(
    f.host.querySelector('.view-context__tiles--facts')?.textContent ?? '',
    /Weather/,
  );
  const runner = createGevActionRunner({
    viewer: f.viewer,
    styleManager: { setPanelCollapsed: (_, folded) => f.setOpen(!folded) },
  });
  t.after(() => runner.dispose());
  return {
    ...f,
    reads,
    openWeather: (options) =>
      runner('set_panel_open', { panelId: 'weather-panel' }, options),
  };
}

test('Open Weather uses the live centre during a throttled pan in Inspect', async (t) => {
  const f = await failedWeatherShortcut(t);
  t.mock.method(performance, 'now', () => 500);
  await f.point(47.61, { settled: false });
  await f.point(47.81, { settled: false });
  assert.equal(f.cards.view.center.lat, 47.61);
  const result = await f.openWeather();
  assert.equal(result.ok, true, result.say);
  assert.equal(f.cards.view.center.lat, 47.81);
  assert.match(f.facts(), /Weather/);
});

test('Open Weather waits for the newest centre sample after panning while folded', async (t) => {
  let defer = false;
  const samples = [];
  const f = await failedWeatherShortcut(t, [], {
    pickWorldAsync(_viewer, points) {
      if (!defer) return null;
      const sample = Promise.withResolvers();
      samples.push({ points, ...sample });
      return sample.promise;
    },
  });
  await f.setOpen(false);
  await f.point(47.81);
  await f.advance(5000);
  defer = true;

  let answer;
  const opening = f.openWeather().then((value) => {
    answer = value;
  });
  await f.flush();
  assert.ok(samples.length, 'opening Inspect sampled the new view');
  assert.equal(
    answer,
    undefined,
    'waits rather than reporting the previous failure',
  );
  const firstSampleCount = samples.length;
  await f.point(47.82);
  assert.equal(
    samples.length,
    firstSampleCount + 1,
    'the move sampled the new centre',
  );
  const newest = samples.pop();
  defer = false;
  for (const { points, resolve } of samples) {
    resolve(points.map(() => ({ lat: 47.81, lon: -122.31 })));
  }
  await f.flush();
  assert.equal(
    answer,
    undefined,
    'an earlier discarded sample cannot finish Open Weather',
  );
  newest.resolve(newest.points.map(() => ({ lat: 47.82, lon: -122.31 })));
  await opening;
  assert.equal(answer.ok, true, answer.say);
  assert.equal(f.cards.view.center.lat, 47.82);
  const section = f.host.querySelector('[data-context-section="weather"]');
  assert.equal(
    section?.getAttribute('aria-busy'),
    'true',
    'the new Weather section already shows loading',
  );
  await f.advance(400);
  assert.equal(f.reads.at(-1).lat, 47.82);
  f.reads.at(-1).resolve(observation(19));
  await f.flush();
  assert.match(f.facts(), /19 °C/);
});

test('Open Weather resumes an overdue retry after Context was folded', async (t) => {
  const f = await failedWeatherShortcut(t);
  await f.setOpen(false);
  f.jumpWall(59_999);
  assert.equal((await f.openWeather()).ok, false);
  assert.equal(f.cards.readViewContextShown(), false);
  f.jumpWall(1);
  let answer;
  const opening = f.openWeather().then((result) => {
    answer = result;
  });
  await f.flush();
  assert.equal(f.cards.readViewContextShown(), true);
  await f.advance(400);
  assert.equal(f.reads.length, 2);
  assert.doesNotMatch(f.facts(), /Weather/);
  assert.equal(answer, undefined, 'wait for the section to appear');
  f.reads[1].resolve(observation(19));
  await opening;
  assert.match(f.facts(), /19 °C/);
  assert.equal(answer.ok, true);
});

test('Open Weather joins an active Inspector retry', async (t) => {
  const f = await failedWeatherShortcut(t, [
    { id: 'flights', name: 'Flights', enabled: true },
  ]);
  f.jumpWall(60_000);
  f.cards.pulseInspector();
  await f.flush();
  await f.advance(400);
  assert.equal(f.reads.length, 2);
  assert.equal(f.cards.viewWeather.failed, true);
  assert.equal(f.cards.viewWeather.pending, true);
  assert.equal(f.host.querySelector('[data-context-section="weather"]'), null);

  let settled = false;
  const scroll = t.mock.method(HTMLElement.prototype, 'scrollIntoView');
  const opening = f.openWeather().then((result) => {
    settled = true;
    return result;
  });
  try {
    await f.flush();
    assert.equal(settled, false, 'waits for the active retry');
    assert.equal(f.reads.length, 2, 'does not start another weather read');
    assert.equal(f.reads[1].signal.aborted, false);
  } finally {
    f.reads[1].resolve(observation(19));
  }

  const result = await opening;
  await f.flush();
  assert.equal(result.ok, true, result.say);
  const section = f.host.querySelector('[data-context-section="weather"]');
  assert.match(section.textContent, /19 °C/);
  assert.equal(scroll.mock.callCount(), 1);
  assert.equal(scroll.mock.calls[0].this, section);
  assert.equal(f.reads.length, 2);
});

test('a superseded Open Weather retry reports cancellation after unfolding Context', async (t) => {
  const f = await failedWeatherShortcut(t);
  const controller = new AbortController();
  await f.setOpen(false);
  const opening = f.openWeather({ signal: controller.signal });
  f.jumpWall(60_000);
  assert.equal((await opening).applied, false);
  let result;
  const pending = f.openWeather({ signal: controller.signal }).then((value) => {
    result = value;
  });
  await f.flush();
  assert.equal(f.cards.readViewContextShown(), true);
  await f.advance(400);
  assert.equal(f.reads.length, 2);
  controller.abort();
  try {
    await f.flush();
    assert.equal(result?.cancelled, true, 'returns while the retry is pending');
    assert.equal(f.reads[1].signal.aborted, false);
  } finally {
    f.reads[1].resolve(observation(19));
    await pending;
    await f.flush();
  }
  assert.match(f.facts(), /19 °C/);
  assert.equal(result.ok, false);
  assert.equal(result.cancelled, true);
  assert.equal(result.applied, true);
  assert.equal(result.panelId, 'global-context-panel');
  assert.equal(result.requestedPanelId, 'weather-panel');
  assert.equal(result.unavailable, undefined);

  await f.setOpen(false);
  const alreadyAborted = await f.openWeather({ signal: controller.signal });
  assert.equal(alreadyAborted.cancelled, true);
  assert.equal(alreadyAborted.applied, false);
  assert.equal(f.cards.readViewContextShown(), false);
});

test('Open Weather distinguishes cancellation before and after revealing the mounted section', async (t) => {
  const { reads, spotWeather } = weatherRequests();
  const f = mountInspector(t, { spotWeather, pinia: applicationPinia() });
  await f.point(47.61);
  await f.advance(400);
  reads[0].resolve(observation(19));
  await f.flush();
  const section = f.host.querySelector('[data-context-section="weather"]');
  assert.ok(section);
  const runner = createGevActionRunner({
    viewer: f.viewer,
    styleManager: { setPanelCollapsed: (_, folded) => f.setOpen(!folded) },
  });
  t.after(() => runner.dispose());
  const open = ({ signal }) =>
    runner('set_panel_open', { panelId: 'weather-panel' }, { signal });
  const before = new AbortController();
  const after = new AbortController();
  const scroll = t.mock.method(HTMLElement.prototype, 'scrollIntoView', () => {
    queueMicrotask(() => after.abort());
  });
  const abortBeforeReveal = () => before.abort();
  globalThis.addEventListener(CONTEXT_SHOW_VIEW_EVENT, abortBeforeReveal, {
    once: true,
  });
  t.after(() =>
    globalThis.removeEventListener(CONTEXT_SHOW_VIEW_EVENT, abortBeforeReveal),
  );

  const cancelled = await open(before);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.applied, false);
  assert.equal(scroll.mock.callCount(), 0);

  const revealed = await open(after);
  assert.equal(scroll.mock.callCount(), 1);
  assert.equal(scroll.mock.calls[0].this, section);
  assert.equal(revealed.cancelled, true);
  assert.equal(revealed.applied, true);
  assert.equal(revealed.panelId, 'global-context-panel');
});

test('a settled move during Open Weather cancels its overdue retry', async (t) => {
  const f = await failedWeatherShortcut(t);
  f.jumpWall(60_000);
  const opening = f.openWeather();
  await f.flush();
  await f.advance(400);
  assert.equal(f.reads.length, 2);
  await f.point(47.81);
  assert.equal(f.cards.view.center.lat, 47.81);
  assert.equal(f.reads[1].signal?.aborted, true);
  f.reads[1].resolve(observation(19));
  await f.flush();
  assert.doesNotMatch(f.facts(), /19 °C/);
  await f.advance(400);
  assert.equal(f.reads.length, 3);
  assert.equal(f.reads[2].lat, 47.81);
  f.reads[2].resolve(observation(21));
  const result = await opening;
  await f.flush();
  assert.match(f.facts(), /21 °C/);
  assert.equal(result.ok, true, result.say);
});

for (const query of ['', 'Seattle']) {
  test(`Open Weather leaves a newer ${query ? 'typed' : 'blank'} Context search in place when the retry succeeds`, async (t) => {
    const f = await failedWeatherShortcut(t);
    contextSearchText.value = '';
    t.after(() => {
      closeContextSearch();
      contextSearchText.value = '';
    });
    f.jumpWall(60_000);
    const opening = f.openWeather();
    await f.flush();
    await f.advance(400);
    f.host.querySelector('.context-search-toggle').click();
    await nextTick();
    const input = f.host.querySelector('.context-search__input');
    if (query) {
      input.value = query;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
    }
    const scroll = t.mock.method(HTMLElement.prototype, 'scrollIntoView');
    f.reads[1].resolve(observation(19));
    const result = await opening;
    await f.flush();
    const section = f.host.querySelector('[data-context-section="weather"]');
    assert.match(section.textContent, /19 °C/);
    assert.equal(f.host.querySelector('.context-search__input').value, query);
    assert.equal(result.ok, false);
    assert.equal(result.applied, false);
    assert.equal(scroll.mock.callCount(), 0);
  });
}

test('Open Weather leaves the camera card in place after going back during a retry', async (t) => {
  const camera = {
    id: 'cam1',
    name: 'Street camera',
    lat: 47.61,
    lon: -122.31,
  };
  const f = await failedWeatherShortcut(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        getAnalystRecords: () => [camera],
        findByQuery: (id) => (id === camera.id ? camera : null),
      },
    },
  ]);
  const cctvStore = useCctvStore(applicationPinia());
  const priorCctvView = cctvStore.view;
  t.after(() => {
    if (priorCctvView) cctvStore.publish(priorCctvView);
    else cctvStore.view = null;
  });
  cctvStore.publish(
    presentCctvPanel({ enabled: true, activeCameraId: camera.id }, true),
  );
  f.cards.select({ layerId: 'cctv', id: camera.id }, { fly: false });
  await f.flush();
  assert.ok(f.host.querySelector('[data-card-weather]'));

  f.jumpWall(60_000);
  const opening = f.openWeather();
  await f.flush();
  await f.advance(400);
  assert.equal(f.cards.viewWeather?.pending, true);
  const back = f.host.querySelector('#context-tab-view > [data-missions-back]');
  assert.ok(back);
  back.click();
  await f.flush();
  assert.ok(f.host.querySelector('[data-card-weather]'));

  const scroll = t.mock.method(HTMLElement.prototype, 'scrollIntoView');
  for (const read of f.reads.slice(1)) read.resolve(observation(19));
  const result = await opening;
  assert.equal(
    scroll.mock.callCount(),
    0,
    'leaves the camera card scroll alone',
  );
  assert.equal(result.ok, false);
  assert.equal(
    result.applied,
    true,
    'reported the overview switch that already happened',
  );
});

test('Open Weather leaves a layer card in view when its count tile is used during a retry', async (t) => {
  const f = await failedWeatherShortcut(t, [
    {
      id: 'flights',
      name: 'Flights',
      enabled: true,
      stats: { count: 1, lastUpdate: Date.now() },
      records: [],
      module: { getAnalystRecords: () => [] },
    },
  ]);
  f.jumpWall(60_000);
  const opening = f.openWeather();
  await f.flush();
  await f.advance(400);
  assert.equal(f.cards.viewWeather?.pending, true);

  const flightTile = f.host.querySelector('button[data-count-layer="flights"]');
  assert.ok(flightTile);
  const scroll = t.mock.method(HTMLElement.prototype, 'scrollIntoView');
  flightTile.click();
  await f.flush();
  assert.equal(
    scroll.mock.callCount(),
    1,
    'the layer card brought itself into view',
  );
  assert.ok(scroll.mock.calls[0].this.closest('[data-layer="flights"]'));

  f.reads[1].resolve(observation(19));
  const result = await opening;
  await f.flush();
  assert.equal(result.ok, false);
  assert.equal(
    scroll.mock.callCount(),
    1,
    'Weather did not scroll away from the layer card',
  );
});

test('Open Weather scrolls to Wind while the spot retry is still pending', async (t) => {
  const f = await failedWeatherShortcut(t, [
    { id: 'wind', name: 'Wind', enabled: false, module: {} },
  ]);
  f.jumpWall(60_000);
  const opening = f.openWeather();
  await f.flush();
  await f.advance(400);
  assert.equal(f.reads.length, 2);

  const scroll = t.mock.method(HTMLElement.prototype, 'scrollIntoView');
  await f.manager.setEnabled('wind', true);
  await f.flush();
  const section = f.host.querySelector('[data-context-section="weather"]');
  assert.ok(section.querySelector('[data-layer="wind"]'));
  assert.equal(f.cards.viewWeather.pending, true);
  const answer = await Promise.race([opening, null]);
  assert.equal(answer?.ok, true, answer?.say);
  assert.ok(scroll.mock.calls.some((call) => call.this === section));
  f.reads[1].resolve(null);
  await f.flush();
  assert.equal(scroll.mock.callCount(), 1);
});

test('retrying failed weather keeps the card hidden until a usable reading', async (t) => {
  const { reads, spotWeather } = weatherRequests();
  const f = mountInspector(t, {
    spotWeather,
    layers: [{ id: 'flights', name: 'Flights', enabled: true }],
  });
  const weather = () => f.host.querySelector('.view-context__weather');
  await f.point(47.61);
  await f.advance(400);
  reads[0].resolve(null);
  await f.flush();
  assert.ok(!weather());

  await f.advance(15 * 4000);
  assert.equal(reads.length, 1);
  await f.advance(400);
  assert.equal(reads.length, 2);
  assert.ok(!weather());
  assert.match(f.clock(), /UTC/);
  assert.doesNotMatch(f.clock(), /local time loading/);

  await f.point(47.61, { settled: false });
  assert.equal(reads[1].signal.aborted, true);
  assert.ok(!weather());

  await f.point(47.61);
  await f.advance(400);
  assert.equal(reads.length, 3);
  assert.ok(!weather());
  reads[2].resolve(observation(19));
  await f.flush();
  assert.match(weather().textContent, /19 °C/);
  assert.equal(weather().getAttribute('aria-busy'), 'false');
});

test('a regional-only host shows the original envelope age for weather missing an observation time', async (t) => {
  const reads = [];
  const { point, advance, flush, facts } = mountInspector(t, {
    async regionalBrief(lat, lon) {
      reads.push({ lat, lon });
      return { ...observation(19), retrievedAt: '2026-11-21T11:15:00Z' };
    },
  });
  await point(47.61);
  await advance(400);
  await flush();
  assert.deepEqual(reads, [{ lat: 47.61, lon: -122.31 }]);
  assert.match(facts(), /19 °C/);
  assert.match(facts(), /Updated 45 min ago/);
});

for (const layersOn of [false, true]) {
  const weatherBlock = layersOn
    ? 'layers-on weather block'
    : 'nothing-on weather tile';
  test(`the ${weatherBlock} recomputes retained weather age on reopen and page visibility before the next tick`, async (t) => {
    let reads = 0;
    const f = mountInspector(t, {
      layers: layersOn
        ? [{ id: 'flights', name: 'Flights', enabled: true }]
        : [],
      async spotWeather() {
        reads++;
        return observation(19);
      },
    });
    const weather = () =>
      layersOn
        ? f.host.querySelector('.view-context__weather').textContent
        : f.facts();
    await f.point(47.61);
    await f.advance(400);
    await f.flush();
    assert.match(weather(), /19 °C/);
    assert.doesNotMatch(weather(), /Updated/);

    if (layersOn) await f.setOpen(false);
    else
      f.display.publishPhoneShell({ enabled: true, sheet: 'layers', tabs: [] });
    await nextTick();
    f.jumpWall(12 * 60 * 60_000);
    if (layersOn) await f.setOpen(true);
    else
      f.display.publishPhoneShell({
        enabled: true,
        sheet: 'context',
        tabs: [],
      });
    await nextTick();
    assert.match(weather(), /Updated 12 h ago/);
    assert.equal(reads, 1);

    f.setVisible(false);
    f.jumpWall(60 * 60_000);
    f.setVisible(true);
    await nextTick();
    assert.match(weather(), /Updated 13 h ago/);
    assert.equal(reads, 1);
  });
}

const A = { lat: 35.71, lon: 139.81 };
const B = { lat: 35.89, lon: 139.81 };
const FAR = { lat: 45.71, lon: 139.81 };
const TOKYO = {
  temperatureC: 21.4,
  timeZone: 'Asia/Tokyo',
  utcOffsetSeconds: 32400,
};
const RECEIVED = Date.parse('2026-11-21T12:00:00Z');

function fixture(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: RECEIVED });
  const { reads, spotWeather } = weatherRequests();
  const publications = [];
  let input = { center: A, moving: false, shown: true, mountId: 1 };
  let visible = true;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (visible ? 'visible' : 'hidden'),
  });
  t.after(() => delete document.visibilityState);
  const owner = createViewWeather({
    read: spotWeather,
    readCurrentInput: () => input,
    publish: (state) => publications.push(state),
  });
  t.after(owner.stop);
  return {
    reads,
    publications,
    owner,
    get state() {
      return publications.at(-1);
    },
    setInput(changes, { deliver = true } = {}) {
      input = { ...input, ...changes };
      if (deliver) owner.update(input);
    },
    setVisible(next) {
      visible = next;
    },
    advance(ms) {
      t.mock.timers.tick(ms);
    },
    async finish(value) {
      reads.at(-1).resolve(value);
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test('a failed read becomes due after one wall-clock minute, even while hidden, and a cancelled retry stays due', async (t) => {
  const f = fixture(t);
  f.setInput({});
  f.advance(400);
  await f.finish({ weather: { ...TOKYO, temperatureC: null } });
  assert.equal(f.state.failed, true);
  assert.equal(f.state.pending, false);
  assert.equal(f.state.reading, null);
  assert.equal(f.state.zone, null);
  assert.equal(f.state.freshnessAt, null);

  f.advance(20_000);
  f.setInput({ shown: false });
  f.advance(39_999);
  f.owner.pulse();
  f.setVisible(false);
  f.setInput({ shown: true });
  f.advance(1);
  f.owner.pulse();
  f.advance(400);
  assert.equal(f.reads.length, 1, 'a due retry waits while the page is hidden');
  f.setVisible(true);
  const retry = f.owner.retry();
  f.advance(400);
  assert.equal(f.reads.length, 2);
  assert.equal(f.state.pending, true);
  assert.equal(f.state.failed, true);

  f.setInput({ moving: true });
  assert.equal(await retry, false);
  assert.equal(f.reads[1].signal.aborted, true);
  assert.equal(f.state.pending, false);
  assert.equal(f.state.failed, true);
  await f.finish({ weather: TOKYO });
  assert.equal(f.state.reading, null);

  f.setInput({ moving: false });
  f.advance(400);
  assert.equal(f.reads.length, 3);
  await f.finish({ weather: TOKYO });
  assert.equal(f.state.reading, TOKYO);
  assert.equal(f.state.failed, false);
});

test('a hung weather read times out, retries, and cannot overwrite the retry', async (t) => {
  const f = fixture(t);
  f.setInput({});
  f.advance(400);
  assert.equal(f.state.pending, true);
  assert.equal(f.reads.length, 1);

  f.advance(14_999);
  assert.equal(f.state.pending, true);
  assert.equal(f.reads[0].signal.aborted, false);
  f.advance(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.reads[0].signal.reason?.name, 'TimeoutError');
  assert.equal(f.state.failed, true);
  assert.equal(f.state.pending, false);
  assert.equal(f.state.reading, null);

  f.advance(59_999);
  f.owner.pulse();
  assert.equal(f.reads.length, 1);
  f.advance(1);
  f.owner.pulse();
  f.advance(399);
  assert.equal(f.reads.length, 1);
  f.advance(1);
  assert.equal(f.reads.length, 2);
  await f.finish({ weather: TOKYO });
  assert.equal(f.state.reading, TOKYO);
  assert.equal(f.state.failed, false);
  assert.equal(f.reads[1].signal.reason?.name, 'AbortError');

  f.reads[0].resolve({ weather: { ...TOKYO, temperatureC: 99 } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.state.reading, TOKYO);
});

test('a completed deadline becomes due only on a visible pulse', async (t) => {
  const f = fixture(t);
  f.setInput({});
  f.advance(400);
  await f.finish(null);
  f.advance(59_600);
  f.owner.pulse();
  f.advance(500);

  f.setVisible(false);
  f.setInput({ moving: true });
  f.setInput({ moving: false });
  f.owner.pulse();
  f.advance(400);
  assert.equal(
    f.reads.length,
    1,
    'a background camera update cannot start a retry',
  );

  f.setVisible(true);
  f.advance(400);
  assert.equal(
    f.reads.length,
    1,
    'restoring visibility alone does not start a retry',
  );
  f.owner.pulse();
  f.advance(400);
  assert.equal(f.reads.length, 2);
});

test('settle samples live eligibility and a late reply releases its attempt before a coalesced camera update', async (t) => {
  const f = fixture(t);
  f.setInput({});
  f.setInput({ moving: true }, { deliver: false });
  f.advance(400);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.publications, []);

  f.setInput({ moving: false }, { deliver: false });
  f.owner.pulse();
  f.advance(400);
  assert.equal(f.state.pending, true);

  f.reads[0].resolve({ weather: TOKYO });
  f.setInput({ center: B }, { deliver: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.reads[0].signal.aborted, true);
  assert.deepEqual(f.state, {
    reading: null,
    failed: false,
    retryAt: null,
    zone: null,
    freshnessAt: null,
    pending: false,
  });

  f.setInput({ center: A }, { deliver: false });
  f.owner.pulse();
  f.advance(400);
  assert.equal(f.reads.length, 2);
  assert.equal(f.reads[1].lat, A.lat);

  const lastPublication = f.state;
  f.owner.stop();
  await f.finish({ weather: TOKYO });
  assert.equal(f.reads[1].signal.aborted, true);
  assert.equal(f.state, lastPublication);
});

test('a refresh retains weather through a hide and a failed refresh clears the local clock', async (t) => {
  const f = fixture(t);
  f.setInput({});
  f.advance(400);
  const retrievedAt = '2026-11-21T10:00:00Z';
  await f.finish({ weather: TOKYO, retrievedAt });
  const zone = f.state.zone;
  assert.equal(f.state.freshnessAt, Date.parse(retrievedAt));

  f.setInput({ shown: false, mountId: null });
  f.advance(659_600);
  f.owner.pulse();
  f.setInput({ shown: true, mountId: 2 });
  f.owner.pulse();
  f.advance(400);
  assert.equal(f.reads.length, 1);
  assert.equal(f.state.reading, TOKYO);
  assert.equal(f.state.zone, zone);

  f.owner.pulse();
  f.advance(400);
  assert.equal(f.reads.length, 2);
  assert.equal(f.state.pending, true);
  assert.equal(f.state.reading, TOKYO);
  await f.finish(null);
  assert.equal(f.state.failed, true);
  assert.equal(f.state.pending, false);
  assert.equal(f.state.reading, null);
  assert.equal(f.state.zone, null);
});

test('a new point clears the previous zone before settling, including across mounts', async (t) => {
  const f = fixture(t);
  f.setInput({});
  f.advance(400);
  const weather = { ...TOKYO, observedAt: '2026-11-21T08:00:00Z' };
  await f.finish({ weather, retrievedAt: '2026-11-21T11:59:00Z' });
  assert.equal(f.state.freshnessAt, Date.parse(weather.observedAt));
  assert.equal(f.state.zone.timeZone, TOKYO.timeZone);

  f.setInput({ center: B });
  assert.equal(f.state.zone, null);
  f.advance(400);
  assert.equal(f.state.zone, null);
  assert.equal(f.state.reading, null);
  await f.finish(null);
  assert.equal(f.state.zone, null);

  f.setInput({ center: A });
  f.advance(400);
  await f.finish({ weather: TOKYO });
  assert.equal(f.state.freshnessAt, RECEIVED + 1200);
  f.setInput({ center: FAR, moving: true });
  assert.equal(f.state.zone, null);

  f.setInput({ center: A, moving: false });
  f.advance(400);
  await f.finish({ weather: TOKYO });
  f.setInput({ shown: false, mountId: null });
  f.setInput({ center: B, shown: true, mountId: 2 });
  f.advance(400);
  assert.equal(f.state.pending, true);
  assert.equal(f.state.zone, null);
});

test('Open Weather waits for async centre sample after zooming in from globe while folded', async (t) => {
  let defer = false;
  const samples = [];
  const { reads, spotWeather } = weatherRequests();
  const f = mountInspector(t, {
    spotWeather,
    pinia: applicationPinia(),
    pickWorldAsync(_viewer, points) {
      if (!defer) return null;
      const sample = Promise.withResolvers();
      samples.push({ points, ...sample });
      return sample.promise;
    },
  });
  const runner = createGevActionRunner({
    viewer: f.viewer,
    styleManager: { setPanelCollapsed: (_, folded) => f.setOpen(!folded) },
  });
  t.after(() => runner.dispose());

  // Fold while at globe height (viewWeather.failed is falsy).
  await f.point(47.61, { height: 18_000_000 });
  await f.setOpen(false);
  assert.equal(f.cards.scopeTier.globe, true);
  assert.equal(Boolean(f.cards.viewWeather?.failed), false);

  // Zoom to local altitude while Context stays folded, then defer the sample.
  await f.point(47.81, { height: 1000 });
  defer = true;
  let answer;
  const opening = runner('set_panel_open', { panelId: 'weather-panel' }).then(
    (value) => {
      answer = value;
    },
  );
  await f.flush();
  assert.ok(samples.length, 'opening Inspect sampled the zoomed-in view');
  assert.equal(answer, undefined, 'waits for async centre sample');
  defer = false;
  for (const { points, resolve } of samples) {
    resolve(points.map(() => ({ lat: 47.81, lon: -122.31 })));
  }
  await opening;
  assert.equal(answer.ok, true, answer.say);
  assert.equal(f.cards.view.center.lat, 47.81);
  assert.equal(reads.length, 0);
  await f.advance(400);
  assert.equal(reads.length, 1);
  reads[0].resolve(observation(19));
  await f.flush();
  assert.match(f.facts(), /19 °C/);
});

test('camerasNear during a pending Open Weather retry supersedes the Weather reveal', async (t) => {
  const f = await failedWeatherShortcut(t);
  f.jumpWall(60_000);
  const scroll = t.mock.method(HTMLElement.prototype, 'scrollIntoView');
  const opening = f.openWeather();
  await f.flush();
  await f.advance(400);
  assert.equal(f.reads.length, 2);

  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { camerasNear: { name: 'Seattle', lat: 47.61, lon: -122.31 } },
    }),
  );
  await f.flush();

  f.reads[1].resolve(observation(19));
  const result = await opening;
  await f.flush();
  assert.equal(result.ok, false);
  assert.equal(result.unavailable, true);
  assert.equal(Boolean(result.applied), false);
  assert.equal(scroll.mock.callCount(), 0);
});
