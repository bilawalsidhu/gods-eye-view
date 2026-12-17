// A question about a layer that is off says which layer is off and the calls
// that turn it on; enableLayers:true turns it on and answers in one call.
// Requests that act on a layer (CCTV, Radio) turn it on themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { DataLayerManager } from '../testSupport/dataLayerManager.mjs';
import { withToolCatalog } from './gevRealtime.js';
import {
  fakeVoiceViewer,
  installVoiceWindow,
} from '../testSupport/voiceRunnerFakes.mjs';
import { turns } from '../testSupport/until.mjs';

installVoiceWindow();
globalThis.document ??= Object.assign(new EventTarget(), { stub: true });

/** A layer whose first data arrives with its first update. */
function fakeLayer(id, name, extra = {}, { firstUpdate } = {}) {
  let loaded = false;
  return {
    id,
    name,
    source: 'test',
    updateInterval: -1,
    async init() {},
    async enable() {},
    async disable() {
      loaded = false;
    },
    async update() {
      await firstUpdate?.();
      loaded = true;
    },
    getStats: () => ({
      count: loaded ? 2 : 0,
      lastUpdate: loaded ? Date.now() : null,
    }),
    ...extra,
  };
}

const quakes = () =>
  fakeLayer('earthquakes', 'Earthquakes', {
    getAnalystRecords: () => [
      { id: 'q1', lat: 37.8, lon: -122.3, magnitude: 3.1 },
      { id: 'q2', lat: 37.7, lon: -122.2, magnitude: 2.4 },
    ],
  });

async function runnerWith(
  layers,
  { styleManager, placeSearch, callTurnMs } = {},
) {
  const { createGevActionRunner } = await import('./gevActions.js');
  const dataManager = new DataLayerManager(fakeVoiceViewer());
  for (const layer of layers) dataManager.register(layer);
  const viewer = fakeVoiceViewer();
  bindFakeCesiumCamera(viewer);
  const runner = createGevActionRunner({
    viewer,
    dataManager,
    styleManager,
    ...(placeSearch ? { placeSearch } : {}),
    ...(callTurnMs ? { callTurnMs } : {}),
  });
  return { runner, dataManager };
}

test('a question about a layer that is off reports it and the calls that turn it on', async () => {
  const { runner, dataManager } = await runnerWith([quakes()]);
  const result = await runner('analyst_query', {
    layers: ['earthquakes'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'LAYER_OFF');
  assert.deepEqual(result.layersOff, ['earthquakes']);
  // The error, read first, names the call that answers.
  assert.equal(
    result.error,
    'Earthquakes is off. analyst_query with enableLayers:true turns it on and answers.',
  );
  assert.match(result.turnOn, /analyst_query with enableLayers:true/);
  assert.match(result.turnOn, /set_layer_visibility \(layerId "earthquakes"\)/);
  assert.equal(result.layersTurnedOn, undefined);
  assert.equal(dataManager.isEnabled('earthquakes'), false, 'map unchanged');
  runner.dispose();
});

test('a partial answer names the queried layer that is off', async () => {
  const { runner, dataManager } = await runnerWith([
    quakes(),
    fakeLayer('local-firms', 'Fires', { getAnalystRecords: () => [] }),
  ]);
  await dataManager.setEnabled('earthquakes', true, { origin: 'test' });
  const result = await runner('analyst_query', {
    layers: ['earthquakes', 'local-firms'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.unanswered, ['local-firms']);
  assert.deepEqual(result.layersOff, ['local-firms']);
  assert.match(result.turnOn, /enableLayers:true turns Fires on/);
  assert.equal(dataManager.isEnabled('local-firms'), false);
  runner.dispose();
});

test('enableLayers:true turns the layer on and answers in one call', async () => {
  const { runner, dataManager } = await runnerWith([quakes()]);
  const result = await runner('analyst_query', {
    layers: ['earthquakes'],
    scope: { kind: 'anywhere' },
    enableLayers: true,
  });
  assert.equal(dataManager.isEnabled('earthquakes'), true);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.layersTurnedOn, ['earthquakes']);
  runner.dispose();
});

test('enableLayers:true waits for a layer whose first data arrives after the switch', async (t) => {
  // The later update comes 50 ms in on a clock the test moves; the query's
  // own 12 s cap never runs out.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // Vessels stream in: the switch's own update brings nothing, a later one
  // brings the first data.
  let updates = 0;
  let loaded = false;
  const vessels = {
    id: 'ais-live-vessels',
    name: 'Live AIS Vessels',
    source: 'test',
    updateInterval: -1,
    async init() {},
    async enable() {},
    async disable() {},
    async update() {
      updates += 1;
      if (updates > 1) loaded = true;
    },
    getStats: () => ({
      count: loaded ? 1 : 0,
      lastUpdate: loaded ? Date.now() : null,
    }),
    getAnalystRecords: () =>
      loaded ? [{ id: 'v1', lat: 37.8, lon: -122.4 }] : [],
  };
  const { runner, dataManager } = await runnerWith([vessels]);
  setTimeout(() => dataManager.refreshLayer('ais-live-vessels'), 50);
  const pending = runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'anywhere' },
    enableLayers: true,
  });
  // Let the switch and its own update finish before the later one comes.
  for (let i = 0; i < 20; i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(updates, 1, 'only the switch’s own update so far');
  // Still waiting just before it, then the update brings the first data.
  t.mock.timers.tick(49);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(1);
  const result = await pending;
  assert.equal(dataManager.isEnabled('ais-live-vessels'), true);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.count, 1);
  assert.deepEqual(result.layersTurnedOn, ['ais-live-vessels']);
  runner.dispose();
});

test('a programmatic caller without enableLayers gets LAYER_OFF, stated as a fact', async () => {
  const { runner, dataManager } = await runnerWith([quakes()]);
  const result = await runner(
    'analyst_query',
    { layers: ['earthquakes'], scope: { kind: 'anywhere' } },
    { origin: 'programmatic' },
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'LAYER_OFF');
  assert.doesNotMatch(result.error, /offer|turn it on|first/i);
  assert.equal(dataManager.isEnabled('earthquakes'), false);
  runner.dispose();
});

test('a camera request with CCTV off turns CCTV on and carries on', async () => {
  const cctv = fakeLayer('cctv', 'CCTV', {
    getUIState: () => ({ count: 2, coverageMode: 'on', showCoverage: true }),
    setParams: () => true,
  });
  const { runner, dataManager } = await runnerWith([cctv]);
  const result = await runner('control_cctv', {
    action: 'coverage',
    enabled: true,
  });
  assert.equal(dataManager.isEnabled('cctv'), true);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.layersTurnedOn, ['cctv']);
  assert.doesNotMatch(String(result.error ?? ''), /enable it first/);
  runner.dispose();
});

test('opening Radio with Radio off turns it on and opens Context', async () => {
  const opened = [];
  const styleManager = {
    getCockpitState: () => ({ active: false }),
    setPanelCollapsed(panelId, collapsed) {
      opened.push(`${panelId}:${collapsed ? 'closed' : 'open'}`);
    },
    revealPanel() {},
  };
  const { runner, dataManager } = await runnerWith(
    [fakeLayer('radio', 'Radio')],
    { styleManager },
  );
  const result = await runner('set_panel_open', {
    panelId: 'radio-panel',
    open: true,
  });
  assert.equal(dataManager.isEnabled('radio'), true);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.layerTurnedOn, true);
  assert.deepEqual(opened, ['global-context-panel:open']);
  runner.dispose();
});

test('a radius around a named place with no centre is placed by the place search', async () => {
  const asked = [];
  const placeSearch = {
    async geocode(query) {
      asked.push(query);
      return { place: { lat: 37.77, lng: -122.42, label: query } };
    },
  };
  const { runner } = await runnerWith([quakes()], { placeSearch });
  const result = await runner('analyst_query', {
    layers: ['earthquakes'],
    scope: { kind: 'radius', name: 'San Francisco', km: 50 },
    enableLayers: true,
  });
  assert.deepEqual(asked, ['San Francisco']);
  assert.equal(result.ok, true, result.error);
  runner.dispose();
});

/** A vessels layer holding what loaded around the view: one ship near Atlanta's coast. */
const viewVessels = () =>
  fakeLayer('ais-live-vessels', 'Live AIS Vessels', {
    getAnalystRecords: () => [
      { id: 'v1', lat: 32.08, lon: -81.09, destination: 'SAVANNAH' },
    ],
  });

test('a vessel count beyond the view that finds nothing names the area call', async () => {
  const { runner, dataManager } = await runnerWith([viewVessels()]);
  await dataManager.setEnabled('ais-live-vessels', true, { origin: 'test' });
  const result = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'destination', op: 'contains', value: 'Oakland' }],
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.count, 0);
  assert.equal(
    result.loadedAroundView,
    'Live AIS Vessels holds only what was loaded around the view; vessels_in_area reads the live feed in any area: vessels_in_area {"area":{"place":"Oakland"},"group_by":"destination"}.',
  );
  runner.dispose();
});

test('a far-point count names that point as the area; a found answer adds nothing', async () => {
  const { runner, dataManager } = await runnerWith([viewVessels()]);
  await dataManager.setEnabled('ais-live-vessels', true, { origin: 'test' });
  const far = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'radius', center: { lat: 37.8, lon: -122.3 }, km: 50 },
  });
  assert.equal(far.count, 0);
  assert.match(
    far.loadedAroundView,
    /vessels_in_area \{"area":\{"lat":37\.8,"lon":-122\.3,"radius_km":50\}\}/,
  );
  const found = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(found.count, 1);
  assert.equal(found.loadedAroundView, undefined);
  runner.dispose();
});

test('an area count on a layer loaded around the view also asks its live feed, filtered counts do not', async () => {
  const { runner, dataManager } = await runnerWith([viewVessels()]);
  await dataManager.setEnabled('ais-live-vessels', true, { origin: 'test' });
  const plain = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'region', name: 'Oakland' },
  });
  assert.deepEqual(plain.liveFeedSearches, [
    {
      layerKey: 'ais-live-vessels',
      tool: 'vessels_in_area',
      args: { area: { place: 'Oakland' } },
      countedOver:
        'the bounding box of "Oakland" (vessels_in_area looks a place up as its box, not its outline)',
    },
  ]);
  const sorted = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'region', name: 'Oakland' },
    sortBy: 'speedKts',
  });
  assert.equal(sorted.liveFeedSearches, undefined);
  const radius = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'radius', center: { lat: 0, lon: -160 }, km: 5000 },
  });
  assert.equal(radius.liveFeedSearches, undefined);
  const near = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'radius', center: { lat: 0, lon: -160 }, km: 50 },
  });
  assert.equal(near.liveFeedSearches[0].countedOver, '50 km around 0, -160');
  const filtered = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'region', name: 'Oakland' },
    filters: [{ field: 'destination', op: 'contains', value: 'Oakland' }],
  });
  assert.equal(filtered.liveFeedSearches, undefined);
  assert.match(filtered.loadedAroundView, /vessels_in_area/);
  runner.dispose();
});

test('the live feed count rides beside the analyst answer, saying what it covered', async () => {
  const calls = [];
  const catalog = {
    get: (name) => name === 'get_transit_vehicles',
    call: async (name, args) => {
      calls.push({ name, args });
      return {
        summary: '501 transit vehicles in Boston.',
        data: { total: 501 },
      };
    },
  };
  const countedOver =
    'the bounding box of "Boston" (get_transit_vehicles looks a place up as its box, not its outline)';
  const view = {
    ok: false,
    action: 'analyst_query',
    code: 'NOT_READY',
    error: 'transit is still loading or off — no records yet.',
    layersTurnedOn: ['transit'],
  };
  let current = true;
  const run = withToolCatalog(
    async () => ({
      ...view,
      liveFeedSearches: [
        {
          layerKey: 'transit',
          tool: 'get_transit_vehicles',
          args: { area: { place: 'Boston' } },
          countedOver,
        },
      ],
    }),
    async () => catalog,
  );
  const result = await run('analyst_query', {
    layers: ['transit'],
    scope: { kind: 'region', name: 'Boston' },
  });
  assert.deepEqual(calls, [
    { name: 'get_transit_vehicles', args: { area: { place: 'Boston' } } },
  ]);
  assert.deepEqual(result, {
    ...view,
    liveFeed: {
      layer: 'transit',
      count: 501,
      countedOver,
      source: 'get_transit_vehicles, the live feed',
      summary: '501 transit vehicles in Boston.',
    },
  });
  const superseded = await run(
    'analyst_query',
    {},
    { isCurrent: () => current && (current = false) },
  );
  assert.deepEqual(superseded, view);
});

test('a live search that fails leaves the view answer and says why', async () => {
  const run = withToolCatalog(
    async () => ({
      ok: true,
      count: 0,
      liveFeedSearches: [
        { layerKey: 'transit', tool: 'get_transit_vehicles', args: {} },
      ],
    }),
    async () => ({
      get: () => true,
      call: async () => {
        throw new Error('Transit feeds are unavailable right now');
      },
    }),
  );
  assert.deepEqual(await run('analyst_query', {}), {
    ok: true,
    count: 0,
    liveFeed: {
      tool: 'get_transit_vehicles',
      error: 'Transit feeds are unavailable right now',
    },
  });
});

test('the calls one reply makes run in the order it made them', async () => {
  // Turning the layer on takes a while; the count after it must not start
  // on a map the first call has not changed yet.
  let release;
  const slow = new Promise((resolve) => {
    release = resolve;
  });
  const order = [];
  const layer = fakeLayer(
    'earthquakes',
    'Earthquakes',
    {
      getAnalystRecords: () => {
        order.push('counted');
        return [{ id: 'q1', lat: 37.8, lon: -122.3, magnitude: 3.1 }];
      },
    },
    {
      firstUpdate: async () => {
        await slow;
        order.push('layer on');
      },
    },
  );
  const { runner, dataManager } = await runnerWith([layer]);
  const reply = { authorityGroup: 'reply-1' };
  const first = runner(
    'set_layer_visibility',
    { layerId: 'earthquakes', enabled: true },
    reply,
  );
  const second = runner(
    'analyst_query',
    { layers: ['earthquakes'], scope: { kind: 'anywhere' } },
    reply,
  );
  await turns();
  assert.deepEqual(order, [], 'the second call waits for the first');
  release();
  const [on, counted] = await Promise.all([first, second]);
  assert.equal(on.ok, true, on.error);
  assert.equal(counted.ok, true, counted.error);
  assert.equal(order[0], 'layer on');
  assert.equal(dataManager.isEnabled('earthquakes'), true);
  // The count ran on the layer the first call turned on: it turned none on.
  assert.equal(counted.layersTurnedOn, undefined);
  runner.dispose();
});

test('a call whose turn was given up on stops waiting for the one before it and does not run', async () => {
  const never = new Promise(() => {});
  const layer = fakeLayer(
    'earthquakes',
    'Earthquakes',
    {},
    {
      firstUpdate: () => never,
    },
  );
  const { runner, dataManager } = await runnerWith([
    layer,
    fakeLayer('satellites', 'Satellites'),
  ]);
  const abort = new AbortController();
  void runner(
    'set_layer_visibility',
    { layerId: 'earthquakes', enabled: true },
    { authorityGroup: 'reply-1' },
  );
  const waiting = runner(
    'set_layer_visibility',
    { layerId: 'satellites', enabled: true },
    { authorityGroup: 'reply-1', signal: abort.signal },
  );
  abort.abort();
  // Given up on, it answers before the next turn of the event loop.
  const result = await Promise.race([
    waiting,
    new Promise((resolve) => setImmediate(() => resolve('still waiting'))),
  ]);
  assert.equal(result.cancelled, true);
  assert.equal(dataManager.isEnabled('satellites'), false);
  runner.dispose();
});

test('a call that never answers holds the next one only for the turn cap', async () => {
  const layer = fakeLayer(
    'earthquakes',
    'Earthquakes',
    {},
    { firstUpdate: () => new Promise(() => {}) },
  );
  const { runner, dataManager } = await runnerWith(
    [layer, fakeLayer('satellites', 'Satellites')],
    { callTurnMs: 50 },
  );
  void runner(
    'set_layer_visibility',
    { layerId: 'earthquakes', enabled: true },
    { authorityGroup: 'reply-1' },
  );
  const next = runner(
    'set_layer_visibility',
    { layerId: 'satellites', enabled: true },
    { authorityGroup: 'reply-1' },
  );
  const result = await next;
  assert.equal(result.ok, true, result.error);
  assert.equal(dataManager.isEnabled('satellites'), true);
  runner.dispose();
});

test("each reply's calls keep their own order when replies interleave", async () => {
  let release;
  const slow = new Promise((resolve) => {
    release = resolve;
  });
  const order = [];
  const layer = fakeLayer(
    'earthquakes',
    'Earthquakes',
    {
      getAnalystRecords: () => {
        order.push('counted');
        return [{ id: 'q1', lat: 37.8, lon: -122.3, magnitude: 3.1 }];
      },
    },
    {
      firstUpdate: async () => {
        await slow;
        order.push('layer on');
      },
    },
  );
  const { runner, dataManager } = await runnerWith([
    layer,
    fakeLayer('satellites', 'Satellites'),
  ]);
  const a1 = runner(
    'set_layer_visibility',
    { layerId: 'earthquakes', enabled: true },
    { authorityGroup: 'reply-a' },
  );
  const b1 = runner(
    'set_layer_visibility',
    { layerId: 'satellites', enabled: true },
    { authorityGroup: 'reply-b' },
  );
  const a2 = runner(
    'analyst_query',
    { layers: ['earthquakes'], scope: { kind: 'anywhere' } },
    { authorityGroup: 'reply-a' },
  );
  // The other reply's call runs meanwhile; this reply's second call waits.
  assert.equal((await b1).ok, true);
  assert.equal(dataManager.isEnabled('satellites'), true);
  await turns();
  assert.deepEqual(order, []);
  release();
  const [on, counted] = await Promise.all([a1, a2]);
  assert.equal(on.ok, true, on.error);
  assert.equal(counted.ok, true, counted.error);
  assert.deepEqual(order.slice(0, 2), ['layer on', 'counted']);
  runner.dispose();
});

test('a voice reset releases the calls waiting their turn', async () => {
  // The call ahead ignores the reset and never settles: only the reset can
  // release the one behind it.
  const { runner, dataManager } = await runnerWith(
    [quakes(), fakeLayer('satellites', 'Satellites')],
    { placeSearch: { geocode: () => new Promise(() => {}) } },
  );
  let aheadSettled = false;
  runner(
    'analyst_query',
    {
      layers: ['earthquakes'],
      scope: { kind: 'radius', name: 'Oakland', radiusKm: 10 },
    },
    { authorityGroup: 'reply-1' },
  ).finally(() => {
    aheadSettled = true;
  });
  const waiting = runner(
    'set_layer_visibility',
    { layerId: 'satellites', enabled: true },
    { authorityGroup: 'reply-1' },
  );
  await turns();
  assert.equal(aheadSettled, false, 'the call ahead has started');
  runner.resetConversation();
  const result = await waiting;
  assert.equal(aheadSettled, false, 'the call ahead is still running');
  assert.equal(result.cancelled, true);
  assert.equal(dataManager.isEnabled('satellites'), false);
  runner.dispose();
});
