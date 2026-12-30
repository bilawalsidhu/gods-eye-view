// A question about a layer that is off says which layer is off and the calls
// that turn it on; enableLayers:true turns it on and answers in one call.
// Requests that act on a layer (CCTV, Radio) turn it on themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { DataLayerManager } from '../testSupport/dataLayerManager.mjs';
import { withToolCatalog } from './gevRealtime.js';
import { responseInstructionForToolResult } from './realtimeProtocol.js';
import { presentResult } from './resultDisplay.js';
import {
  fakeVoiceViewer,
  installVoiceWindow,
} from '../testSupport/voiceRunnerFakes.mjs';
import { turns } from '../testSupport/until.mjs';
import { worldClock } from '../time/worldClock.js';
import { setLocale } from '../i18n/index.js';
import { composeCatalog, coreTools } from '../tools/index.js';
import { createOsmOverlayLayers } from '../data/osmOverlays.js';
import { createBundledOutlineService } from '../tools/outlines.js';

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
  {
    styleManager,
    placeSearch,
    callTurnMs,
    viewBox,
    viewCentre,
    autoEnableLayers,
    areaOptions,
  } = {},
) {
  const { createGevActionRunner } = await import('./gevActions.js');
  const dataManager = new DataLayerManager(fakeVoiceViewer());
  for (const layer of layers) dataManager.register(layer);
  const viewer = fakeVoiceViewer();
  // The view box in degrees, as Cesium's corner picks give it in radians.
  if (viewBox)
    viewer.camera.computeViewRectangle = () =>
      Object.fromEntries(
        Object.entries(viewBox).map(([edge, deg]) => [
          edge,
          (deg * Math.PI) / 180,
        ]),
      );
  // The camera over a point, in degrees, at a height in metres.
  if (viewCentre)
    viewer.camera.positionCartographic = {
      longitude: (viewCentre.lon * Math.PI) / 180,
      latitude: (viewCentre.lat * Math.PI) / 180,
      height: viewCentre.height,
    };
  bindFakeCesiumCamera(viewer);
  const runner = createGevActionRunner({
    viewer,
    dataManager,
    styleManager,
    ...(placeSearch ? { placeSearch } : {}),
    ...(callTurnMs ? { callTurnMs } : {}),
    ...(autoEnableLayers !== undefined ? { autoEnableLayers } : {}),
    ...(areaOptions ? { areaOptions } : {}),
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

test('with autoEnableLayers, a question about a layer that is off turns it on and answers in one call', async () => {
  const { runner, dataManager } = await runnerWith([quakes()], {
    autoEnableLayers: true,
  });
  const result = await runner('analyst_query', {
    layers: ['earthquakes'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(dataManager.isEnabled('earthquakes'), true);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.count, 2);
  assert.deepEqual(result.layersTurnedOn, ['earthquakes']);
  runner.dispose();
});

test('with autoEnableLayers off, a question about a layer that is off still gets LAYER_OFF', async () => {
  const { runner, dataManager } = await runnerWith([quakes()], {
    autoEnableLayers: false,
  });
  const result = await runner('analyst_query', {
    layers: ['earthquakes'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'LAYER_OFF');
  assert.equal(dataManager.isEnabled('earthquakes'), false);
  runner.dispose();
});

test('with autoEnableLayers, an explicit enableLayers:false still refuses with LAYER_OFF', async () => {
  const { runner, dataManager } = await runnerWith([quakes()], {
    autoEnableLayers: true,
  });
  const result = await runner('analyst_query', {
    layers: ['earthquakes'],
    scope: { kind: 'anywhere' },
    enableLayers: false,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'LAYER_OFF');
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

test('a radius placed by name takes a partial match that names the place, not one naming another', async () => {
  const placeSearch = {
    async geocode(query) {
      return {
        answered: true,
        place: /tokio/i.test(query)
          ? {
              lat: 35.68,
              lng: 139.69,
              name: 'Tokyo',
              label: 'Tokyo, Japan',
              partial_match: true,
            }
          : query === '京都'
            ? {
                lat: 35.01,
                lng: 135.77,
                name: '京都',
                label: '日本、京都府京都市',
                partial_match: true,
              }
            : {
                lat: 35.18,
                lng: 136.9,
                name: 'Nagoya',
                label: 'Nagoya, Japan',
                partial_match: true,
              },
      };
    },
  };
  const { runner } = await runnerWith([quakes()], { placeSearch });
  const count = (name) =>
    runner('analyst_query', {
      layers: ['earthquakes'],
      scope: { kind: 'radius', name, km: 50 },
      enableLayers: true,
    });
  const tokyo = await count('Tokio');
  assert.equal(tokyo.ok, true, tokyo.error);
  // A short name in a script without case is a name, not an airport code.
  const kyoto = await count('京都');
  assert.equal(kyoto.ok, true, `${kyoto.code}: ${kyoto.error}`);
  const heathrow = await count('LHR');
  assert.equal(heathrow.ok, false, 'no count around Nagoya for LHR');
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
      countedOver: 'a box around "Oakland", not its outline',
      sameScope: false,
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
  assert.equal(near.liveFeedSearches[0].sameScope, true);
  const filtered = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'region', name: 'Oakland' },
    filters: [{ field: 'destination', op: 'contains', value: 'Oakland' }],
  });
  assert.equal(filtered.liveFeedSearches, undefined);
  assert.match(filtered.loadedAroundView, /vessels_in_area/);
  runner.dispose();
});

/** A flights layer's stats on its regional fallback feed, loaded around a point. */
const regionalStats = (lat, lon) => () => ({
  count: 3,
  lastUpdate: Date.now(),
  coverage: '250nm regional fallback',
  loadedCountArea: { lat, lon, radiusKm: 463 },
});

/**
 * A runner over Fixture Land's outline and a layer holding what loaded around
 * the view: two records inside the outline, one outside it. By default its
 * load reaches only the west of Fixture Land.
 */
async function loadedInFixtureLand(
  id,
  name,
  getStats = regionalStats(37.75, -127.5),
  onResolve = () => {},
) {
  const layer = fakeLayer(id, name, {
    getStats,
    getAnalystRecords: () => [
      { id: 'in-1', lat: 37.8, lon: -122.3 },
      { id: 'in-2', lat: 37.75, lon: -122.2 },
      { id: 'out', lat: 0, lon: -160 },
    ],
  });
  const ring = [
    [-122.5, 37.7],
    [-122.1, 37.7],
    [-122.1, 37.9],
    [-122.5, 37.9],
    [-122.5, 37.7],
  ];
  const { runner, dataManager } = await runnerWith([layer], {
    areaOptions: {
      annotationResolver: { resolveAnnotationTarget: async () => null },
      resolveNamedScope: async () => {
        onResolve();
        return { ring, approximate: true };
      },
    },
  });
  await dataManager.setEnabled(id, true, { origin: 'test' });
  return runner;
}

test('the card of a flights count inside an outline notes that the layer loads by viewport, in the UI language', async (t) => {
  const runner = await loadedInFixtureLand('flights', 'Flights');
  const region = { kind: 'region', name: 'Fixture Land' };
  const found = await runner('analyst_query', {
    layers: ['flights'],
    scope: region,
  });
  assert.equal(found.count, 2, found.error);
  assert.equal(found.coverage.note, 'the flights layer loads by viewport');
  // The note is about the scope, so a sorted count carries it too.
  const sorted = await runner('analyst_query', {
    layers: ['flights'],
    scope: region,
    sortBy: 'altitudeM',
  });
  assert.equal(sorted.coverage.note, 'the flights layer loads by viewport');
  await setLocale('sv');
  t.after(() => setLocale('en'));
  const { notes } = presentResult('analyst_query', found).display;
  assert.ok(
    notes.includes('lagret ”Liveflyg” laddar data för aktuell vy'),
    notes.join(' | '),
  );
  runner.dispose();
});

test('a flights count inside an outline that found aircraft says it holds only what loaded around the view, and asks the live feed', async () => {
  const runner = await loadedInFixtureLand('flights', 'Flights');
  const asked = {
    layers: ['flights'],
    scope: { kind: 'region', name: 'Fixture Land' },
  };
  const found = await runner('analyst_query', asked);
  assert.equal(found.ok, true, found.error);
  assert.equal(found.count, 2);
  assert.equal(
    found.loadedAroundView,
    'Flights holds only what was loaded around the view, so its count may be only part of the area\'s; aircraft_in_area reads the live feed around that area: aircraft_in_area {"area":{"place":"Fixture Land"}}.',
  );
  assert.deepEqual(found.liveFeedSearches, [
    {
      layerKey: 'flights',
      tool: 'aircraft_in_area',
      args: { area: { place: 'Fixture Land' } },
      countedOver: 'a box around "Fixture Land", not its outline',
      sameScope: false,
      foundPart: true,
    },
  ]);
  // The feed's count over the box rides beside; the loaded count stands.
  const calls = [];
  const counted = withToolCatalog(runner, async () => ({
    get: (name) => name === 'aircraft_in_area',
    call: async (name, args) => {
      calls.push({ name, args });
      return {
        summary: '157 aircraft in a box around Fixture Land, not its outline.',
        data: { total: 157 },
      };
    },
  }));
  const answer = await counted('analyst_query', asked);
  assert.deepEqual(calls, [
    { name: 'aircraft_in_area', args: { area: { place: 'Fixture Land' } } },
  ]);
  assert.equal(answer.count, 2);
  assert.match(answer.say, /^2 aircraft/);
  assert.deepEqual(answer.liveFeed, {
    layer: 'flights',
    count: 157,
    countedOver: 'a box around "Fixture Land", not its outline',
    namedPlace: true,
    source: 'aircraft_in_area, the live feed',
    summary: '157 aircraft in a box around Fixture Land, not its outline.',
  });
  // Two counts over two areas: the model is told which is over which.
  assert.match(
    responseInstructionForToolResult(answer),
    /The count is inside an approximate outline of the place, and liveFeed\.count is over the area in liveFeed\.countedOver;/,
  );
  runner.dispose();
});

test('a flights count over a country carries the live feed count inside the same outline', async () => {
  // The feed has four aircraft over Sweden and three more inside a box
  // around it; the flights layer, last loaded from its regional fallback, has
  // two of the four.
  const feed = [
    ['stockholm', 59.33, 18.07],
    ['visby', 57.63, 18.29],
    ['kiruna', 67.85, 20.22],
    ['gothenburg', 57.71, 11.97],
    ['copenhagen', 55.62, 12.65],
    ['oslo', 59.91, 10.75],
    ['turku', 60.45, 22.27],
  ].map(([id, latitude, longitude]) => ({ id, latitude, longitude }));
  let feedCoverage = 'worldwide upstream snapshot';
  const flights = fakeLayer('flights', 'Flights', {
    getStats: regionalStats(58.25, 20.5),
    getAnalystRecords: () =>
      feed
        .filter(({ id }) => ['stockholm', 'visby', 'turku'].includes(id))
        .map(({ id, latitude, longitude }) => ({
          id,
          lat: latitude,
          lon: longitude,
        })),
  });
  const { runner, dataManager } = await runnerWith([flights]);
  await dataManager.setEnabled('flights', true, { origin: 'test' });
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      aircraft: {
        getSnapshot: async () => ({
          source: 'test',
          coverage: feedCoverage,
          freshness: 'live',
          observedAtMs: Date.now(),
          records: feed,
        }),
      },
      places: {
        resolve: async () => ({
          name: 'Sweden',
          point: { lat: 62, lon: 15 },
          bounds: { west: 10.6, south: 55.1, east: 24.2, north: 69.1 },
          types: ['country', 'political'],
        }),
      },
      outlines: createBundledOutlineService(),
    },
  });
  const counted = withToolCatalog(runner, async () => catalog);
  const answer = await counted('analyst_query', {
    layers: ['flights'],
    scope: { kind: 'region', name: 'Sweden' },
  });
  assert.equal(answer.ok, true, answer.error);
  // The loaded count stands, and says what it is.
  assert.equal(answer.count, 2);
  assert.match(answer.say, /^2 aircraft over Sweden/);
  assert.equal(answer.coverage.note, 'the flights layer loads by viewport');
  assert.match(
    answer.loadedAroundView,
    /^Flights holds only what was loaded around the view, so its count may be only part of the area's; /,
  );
  // The feed's count is for the same outline, not a box around the country.
  assert.deepEqual(answer.liveFeed, {
    layer: 'flights',
    count: 4,
    countedOver: 'the Natural Earth outline of Sweden, the area asked about',
    namedPlace: true,
    source: 'aircraft_in_area, the live feed',
    summary: '4 aircraft in the Natural Earth outline of Sweden.',
  });
  // A feed that is regional too holds another part of Sweden: its count is
  // left out, and the loaded one still says what it is.
  feedCoverage = '250nm regional fallback';
  const regional = await counted('analyst_query', {
    layers: ['flights'],
    scope: { kind: 'region', name: 'Sweden' },
  });
  assert.equal(regional.count, 2, regional.error);
  assert.equal(regional.liveFeed, undefined);
  assert.equal(regional.liveFeedSearches, undefined);
  assert.equal(regional.coverage.note, 'the flights layer loads by viewport');
  assert.match(regional.loadedAroundView, /may be only part of the area's/);
  runner.dispose();
});

test('a regional feed whose circle holds the whole country gives its count beside the loaded one', async () => {
  // Over Switzerland the feed has three aircraft; the layer, last loaded
  // around Paris, has one of them.
  const feed = [
    ['geneva', 46.2, 6.15],
    ['bern', 46.95, 7.45],
    ['zurich', 47.4, 8.5],
    ['milan', 45.46, 9.19],
  ].map(([id, latitude, longitude]) => ({ id, latitude, longitude }));
  const flights = fakeLayer('flights', 'Flights', {
    getStats: regionalStats(48.75, 2.25),
    getAnalystRecords: () => [{ id: 'geneva', lat: 46.2, lon: 6.15 }],
  });
  const { runner, dataManager } = await runnerWith([flights]);
  await dataManager.setEnabled('flights', true, { origin: 'test' });
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      aircraft: {
        getSnapshot: async () => ({
          source: 'test',
          coverage: '250nm regional fallback',
          freshness: 'live',
          observedAtMs: Date.now(),
          records: feed,
        }),
      },
      places: {
        resolve: async () => ({
          name: 'Switzerland',
          point: { lat: 46.8182, lon: 8.2275 },
          bounds: { west: 5.96, south: 45.82, east: 10.49, north: 47.81 },
          types: ['country', 'political'],
        }),
      },
      outlines: createBundledOutlineService(),
    },
  });
  const counted = withToolCatalog(runner, async () => catalog);
  const answer = await counted('analyst_query', {
    layers: ['flights'],
    scope: { kind: 'region', name: 'Switzerland' },
  });
  assert.equal(answer.count, 1, answer.error);
  assert.equal(answer.coverage.note, 'the flights layer loads by viewport');
  assert.equal(answer.liveFeed?.count, 3);
  assert.equal(
    answer.liveFeed.countedOver,
    'the Natural Earth outline of Switzerland, the area asked about',
  );
  assert.match(
    answer.liveFeed.summary,
    /regional feed: 250nm regional fallback/,
  );
  runner.dispose();
});

test('a follow-up is judged by the load its records came from, not the one on the map since', async () => {
  const region = { kind: 'region', name: 'Fixture Land' };
  const note = 'the flights layer loads by viewport';
  const worldwide = () => ({
    count: 3,
    lastUpdate: Date.now(),
    loadedCountArea: null,
  });
  const covering = regionalStats(37.75, -122.25);
  const partial = regionalStats(37.75, -127.5);
  for (const [name, first, then, scope, followScope, expected] of [
    ['a covering circle', covering, covering, region, undefined, undefined],
    [
      'worldwide, then regional',
      worldwide,
      partial,
      region,
      undefined,
      undefined,
    ],
    [
      'worldwide, then regional, narrowed',
      worldwide,
      partial,
      { kind: 'anywhere' },
      region,
      undefined,
    ],
    [
      'part of the area, then worldwide',
      partial,
      worldwide,
      region,
      undefined,
      note,
    ],
    [
      'anywhere in a regional load, then worldwide',
      partial,
      worldwide,
      { kind: 'anywhere' },
      region,
      note,
    ],
  ]) {
    let stats = first;
    const runner = await loadedInFixtureLand('flights', 'Flights', () =>
      stats(),
    );
    const asked = await runner('analyst_query', { layers: ['flights'], scope });
    assert.equal(asked.ok, true, asked.error);
    stats = then;
    for (const turn of ['first', 'second']) {
      const followed = await runner('analyst_query', {
        followUp: true,
        ...(followScope && turn === 'first' ? { scope: followScope } : {}),
      });
      assert.equal(followed.count, 2, followed.error);
      assert.equal(followed.coverage.note, expected, `${name}, ${turn}`);
    }
    runner.dispose();
  }
});

test('a flights count inside an outline its load covers is whole: no note, no feed asked', async () => {
  const loaded = { count: 3, lastUpdate: Date.now() };
  for (const [load, getStats] of [
    [
      'the live feed, worldwide',
      () => ({ ...loaded, coverage: 'worldwide upstream snapshot' }),
    ],
    [
      'a source that says worldwide',
      () => ({ ...loaded, loadedCountArea: null }),
    ],
    ['a regional load around Fixture Land', regionalStats(37.75, -122.25)],
  ]) {
    const runner = await loadedInFixtureLand('flights', 'Flights', getStats);
    const found = await runner('analyst_query', {
      layers: ['flights'],
      scope: { kind: 'region', name: 'Fixture Land' },
    });
    assert.equal(found.count, 2, found.error);
    assert.equal(found.coverage.note, undefined, load);
    assert.equal(found.loadedAroundView, undefined, load);
    assert.equal(found.liveFeedSearches, undefined, load);
    runner.dispose();
  }
});

test('a flights count is judged by the load it counted, not one that lands while its outline is found', async () => {
  let stats = regionalStats(37.75, -127.5);
  const runner = await loadedInFixtureLand(
    'flights',
    'Flights',
    () => stats(),
    () => {
      stats = () => ({
        count: 3,
        lastUpdate: Date.now(),
        loadedCountArea: null,
      });
    },
  );
  const found = await runner('analyst_query', {
    layers: ['flights'],
    scope: { kind: 'region', name: 'Fixture Land' },
  });
  assert.equal(found.count, 2, found.error);
  assert.equal(found.coverage.note, 'the flights layer loads by viewport');
  assert.match(found.loadedAroundView, /may be only part of the area's/);
  runner.dispose();
});

test('a filtered or sorted flights count that found aircraft, and one beyond an outline, ask no feed', async () => {
  const runner = await loadedInFixtureLand('flights', 'Flights');
  const region = { kind: 'region', name: 'Fixture Land' };
  const sorted = await runner('analyst_query', {
    layers: ['flights'],
    scope: region,
    sortBy: 'altitudeM',
  });
  assert.equal(sorted.count, 2, sorted.error);
  assert.equal(sorted.liveFeedSearches, undefined);
  assert.equal(sorted.loadedAroundView, undefined);
  const filtered = await runner('analyst_query', {
    layers: ['flights'],
    scope: region,
    filters: [{ field: 'onGround', op: 'eq', value: false }],
  });
  assert.equal(filtered.liveFeedSearches, undefined);
  assert.equal(filtered.loadedAroundView, undefined);
  const anywhere = await runner('analyst_query', {
    layers: ['flights'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(anywhere.count, 3, anywhere.error);
  assert.equal(anywhere.liveFeedSearches, undefined);
  assert.equal(anywhere.loadedAroundView, undefined);
  runner.dispose();
});

test('a vessel count inside an outline that found ships adds nothing: its layer waits for a load that covers the area', async () => {
  const runner = await loadedInFixtureLand(
    'ais-live-vessels',
    'Live AIS Vessels',
  );
  const found = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'region', name: 'Fixture Land' },
  });
  assert.equal(found.count, 2, found.error);
  assert.equal(found.liveFeedSearches, undefined);
  assert.equal(found.loadedAroundView, undefined);
  runner.dispose();
});

const noVessels = () =>
  fakeLayer('ais-live-vessels', 'Live AIS Vessels', {
    getAnalystRecords: () => [],
  });
test('an in-view count that finds nothing also asks the live feed over the view box', async () => {
  const { runner, dataManager } = await runnerWith([noVessels()], {
    viewBox: { west: -122.6, south: 37.6, east: -122, north: 38 },
  });
  await dataManager.setEnabled('ais-live-vessels', true, { origin: 'test' });
  const empty = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'view' },
  });
  assert.equal(empty.ok, true, empty.error);
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.liveFeedSearches, [
    {
      layerKey: 'ais-live-vessels',
      tool: 'vessels_in_area',
      args: { area: { bbox: [-122.6, 37.6, -122, 38] } },
      countedOver:
        'the view (west, south, east, north: -122.6, 37.6, -122, 38)',
      sameScope: false,
    },
  ]);
  // A filtered count only names the call; one that found records adds nothing.
  const filtered = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'view' },
    filters: [{ field: 'destination', op: 'contains', value: 'SAVANNAH' }],
  });
  assert.equal(filtered.liveFeedSearches, undefined);
  runner.dispose();
});

test('an in-view count with the whole globe in view adds no feed search', async () => {
  // The 3D view box spans the whole globe when fewer than two screen
  // corners hit it (src/render/stub/viewRectangle.js).
  const { runner, dataManager } = await runnerWith([noVessels()], {
    viewBox: { west: -180, south: -90, east: 180, north: 90 },
  });
  await dataManager.setEnabled('ais-live-vessels', true, { origin: 'test' });
  const empty = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'view' },
  });
  assert.equal(empty.ok, true, empty.error);
  assert.equal(empty.count, 0);
  assert.equal(empty.liveFeedSearches, undefined);
  assert.equal(empty.loadedAroundView, undefined);
  runner.dispose();
});

test('an in-view count on a layer following the world clock into the past does not ask the live feed', async (t) => {
  const { worldClock } = await import('../time/worldClock.js');
  worldClock.seek(Date.now() - 24 * 3600_000);
  worldClock.pause();
  // The layer follows the clock, as its snapshot timeline makes it do.
  const release = worldClock.hold('ais-live-vessels');
  t.after(() => {
    release();
    worldClock.goLive();
  });
  const { runner, dataManager } = await runnerWith([noVessels()], {
    viewBox: { west: -122.6, south: 37.6, east: -122, north: 38 },
  });
  await dataManager.setEnabled('ais-live-vessels', true, { origin: 'test' });
  const past = await runner('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'view' },
  });
  assert.equal(past.count, 0);
  // The live feed counts the present, not the time the view shows.
  assert.equal(past.liveFeedSearches, undefined);
  assert.equal(past.loadedAroundView, undefined);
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
  const countedOver = 'a box around "Boston", not its outline';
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
      namedPlace: true,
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

/**
 * Vessels loaded far from the view, voice-enabled seconds ago, whose next
 * load is running while `state.loading` is true.
 */
async function warmingVessels(options = {}) {
  const state = { loading: false };
  const vessels = fakeLayer('ais-live-vessels', 'Live AIS Vessels', {
    getAnalystRecords: () => [{ id: 'v1', lat: 0, lon: -160 }],
    getStats: () => ({
      count: 1,
      lastUpdate: Date.now(),
      loading: state.loading,
    }),
  });
  const { runner, dataManager } = await runnerWith([vessels], {
    viewBox: { west: -122.6, south: 37.6, east: -122, north: 38 },
    viewCentre: { lat: 37.8, lon: -122.3, height: 50_000 },
    ...options,
  });
  const on = await runner('set_layer_visibility', {
    layerId: 'ais-live-vessels',
    enabled: true,
  });
  assert.equal(on.ok, true, on.error);
  state.loading = true;
  return { runner, dataManager, state };
}

test('a zero from a layer still loading after it was turned on is not given as a count', async () => {
  const { runner, state } = await warmingVessels();
  const asked = {
    layers: ['ais-live-vessels'],
    scope: { kind: 'view' },
    filters: [{ field: 'destination', op: 'contains', value: 'SAVANNAH' }],
  };
  const loading = await runner('analyst_query', asked);
  assert.equal(loading.ok, false);
  assert.equal(loading.code, 'NOT_READY');
  assert.deepEqual(loading.layersStillLoading, ['ais-live-vessels']);
  assert.equal(loading.count, undefined, 'no zero to read out');
  assert.match(loading.error, /Live AIS Vessels is still loading/);
  assert.match(loading.next, /vessels_in_area/, 'names the feed call');
  // Once its load has finished, the same zero is an answer.
  state.loading = false;
  const loaded = await runner('analyst_query', asked);
  assert.equal(loaded.ok, true, loaded.error);
  assert.equal(loaded.count, 0);
  runner.dispose();
});

test('a zero from a layer still loading stands when the live feed counts, and is refused when it does not', async () => {
  const { runner } = await warmingVessels();
  const asked = {
    layers: ['ais-live-vessels'],
    scope: { kind: 'radius', center: { lat: 37.8, lon: -122.3 }, km: 50 },
  };
  const counted = withToolCatalog(runner, async () => ({
    get: (name) => name === 'vessels_in_area',
    call: async () => ({ summary: '4 vessels.', data: { total: 4 } }),
  }));
  const answered = await counted('analyst_query', asked);
  assert.equal(answered.ok, true, answered.error);
  assert.equal(answered.liveFeed.count, 4);
  // Said and shown as the feed's 4, never the provisional 0.
  assert.equal(answered.count, 4);
  assert.equal(answered.loadedCount, 0);
  assert.match(answered.say, /^4 ships/);
  assert.match(answered.say, /live feed/);
  assert.match(answered.say, /still loading/);
  assert.match(presentResult('analyst_query', answered).display.title, /^4 /);
  const silent = withToolCatalog(runner, async () => ({
    get: (name) => name === 'vessels_in_area',
    call: async () => {
      throw new Error('The vessel feed is unavailable right now');
    },
  }));
  // The view is counted as a circle around its centre, the feed reads the
  // view's box: the box count rides beside the refusal, not as the answer.
  const inView = await counted('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'view' },
  });
  assert.equal(inView.ok, false);
  assert.equal(inView.code, 'NOT_READY');
  assert.equal(inView.count, undefined);
  assert.equal(inView.liveFeed.count, 4);
  assert.match(inView.liveFeed.countedOver, /^the view \(west, south/);
  // The reply need not read out a radius or the view's coordinates.
  for (const answer of [answered, inView])
    assert.doesNotMatch(
      responseInstructionForToolResult(answer),
      /liveFeed\.countedOver/,
    );
  const refused = await silent('analyst_query', asked);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'NOT_READY');
  assert.equal(refused.count, undefined);
  assert.equal(refused.say, undefined, 'no spoken zero');
  assert.match(refused.next, /vessels_in_area/);
  assert.equal(
    refused.liveFeed.error,
    'The vessel feed is unavailable right now',
  );
  runner.dispose();
});

test('the card of a zero the live feed counted gives its notes in the UI language', async (t) => {
  await setLocale('es');
  t.after(() => setLocale('en'));
  const { runner } = await warmingVessels();
  const counted = withToolCatalog(runner, async () => ({
    get: (name) => name === 'vessels_in_area',
    call: async () => ({ summary: '4 vessels.', data: { total: 4 } }),
  }));
  const answered = await counted('analyst_query', {
    layers: ['ais-live-vessels'],
    scope: { kind: 'radius', center: { lat: 37.8, lon: -122.3 }, km: 50 },
  });
  assert.equal(answered.count, 4, answered.error);
  const { notes } = presentResult('analyst_query', answered).display;
  assert.ok(notes.includes('contado por la fuente en vivo'), notes.join(' | '));
  assert.ok(notes.includes('el mapa aún se está cargando'), notes.join(' | '));
  runner.dispose();
});

test('a zero from a layer still loading over an outline is not replaced by the feed count over its box', async () => {
  // Fixture City's outline around the view; the vessel loaded is far away.
  const ring = [
    [-122.5, 37.7],
    [-122.1, 37.7],
    [-122.1, 37.9],
    [-122.5, 37.9],
    [-122.5, 37.7],
  ];
  const { runner } = await warmingVessels({
    areaOptions: {
      annotationResolver: { resolveAnnotationTarget: async () => null },
      resolveNamedScope: async () => ({ ring, approximate: true }),
    },
  });
  const asked = {
    layers: ['ais-live-vessels'],
    scope: { kind: 'region', name: 'Fixture City' },
  };
  const counted = withToolCatalog(runner, async () => ({
    get: (name) => name === 'vessels_in_area',
    call: async () => ({ summary: '4 vessels.', data: { total: 4 } }),
  }));
  const answer = await counted('analyst_query', asked);
  // The feed counted the city's box, not its outline: no headline count.
  assert.equal(answer.ok, false);
  assert.equal(answer.code, 'NOT_READY');
  assert.equal(answer.count, undefined);
  assert.equal(answer.say, undefined);
  assert.equal(answer.liveFeed.count, 4);
  assert.equal(
    answer.liveFeed.countedOver,
    'a box around "Fixture City", not its outline',
  );
  const guidance = responseInstructionForToolResult(answer);
  assert.match(guidance, /^This step did not complete/);
  assert.match(
    guidance,
    / liveFeed\.count is over the area in liveFeed\.countedOver;/,
  );
  assert.doesNotMatch(guidance, /The count is/);
  runner.dispose();
});

test('a zero from a layer still loading over an outline is replaced by the feed count inside the same outline', async () => {
  const { runner } = await warmingVessels();
  const asked = {
    layers: ['ais-live-vessels'],
    scope: { kind: 'region', name: 'Sweden' },
  };
  // What a tool that counts a named place inside its outline reports.
  const inOutline = (areaId, coverage = null) =>
    withToolCatalog(runner, async () => ({
      get: (name) => name === 'vessels_in_area',
      call: async () => ({
        summary: '4 vessels in the Natural Earth outline of Sweden.',
        data: {
          total: 4,
          counted_over: {
            kind: 'place_outline',
            place: 'Sweden',
            source: 'Natural Earth',
            area_id: areaId,
            level: 'country',
          },
          coverage,
        },
      }),
    }));
  // The outline the analyst counted in: the feed's count is the answer.
  const same = await inOutline('ne:country:sweden-sweden')(
    'analyst_query',
    asked,
  );
  assert.equal(same.ok, true, same.error);
  assert.equal(same.areaId, 'ne:country:sweden-sweden');
  assert.equal(same.count, 4);
  assert.equal(same.loadedCount, 0);
  assert.match(same.say, /^4 ships/);
  assert.equal(
    same.liveFeed.countedOver,
    'the Natural Earth outline of Sweden, the area asked about',
  );
  // Another outline of the same name: named, and not the answer.
  const other = await inOutline('ne:state:elsewhere-sweden')(
    'analyst_query',
    asked,
  );
  assert.equal(other.ok, false);
  assert.equal(other.code, 'NOT_READY');
  assert.equal(other.count, undefined);
  assert.equal(other.liveFeed.count, 4);
  assert.equal(
    other.liveFeed.countedOver,
    'the Natural Earth outline of Sweden',
  );
  // A regional feed that reports no view or outline box is not taken as whole.
  const regional = await inOutline(
    'ne:country:sweden-sweden',
    '250nm regional fallback',
  )('analyst_query', asked);
  assert.equal(regional.ok, false);
  assert.equal(regional.code, 'NOT_READY');
  assert.equal(regional.count, undefined);
  assert.equal(regional.liveFeed.count, 4);
  assert.equal(
    regional.liveFeed.countedOver,
    'the Natural Earth outline of Sweden',
  );
  runner.dispose();
});

test('a regional feed count replaces the zero of a layer still loading only when its circle holds the whole outline', async () => {
  const { runner } = await warmingVessels();
  const asked = async (place, bbox, camera) =>
    withToolCatalog(runner, async () => ({
      get: (name) => name === 'vessels_in_area',
      call: async () => ({
        summary: `4 vessels in the Natural Earth outline of ${place}.`,
        data: {
          total: 4,
          coverage: '250nm regional fallback',
          view: { camera },
          counted_over: {
            kind: 'place_outline',
            place,
            source: 'Natural Earth',
            area_id: `ne:country:${place.toLowerCase()}-${place.toLowerCase()}`,
            level: 'country',
            bbox,
          },
        },
      }),
    }))('analyst_query', {
      layers: ['ais-live-vessels'],
      scope: { kind: 'region', name: place },
    });
  const whole = await asked('Switzerland', [5.95, 45.82, 10.49, 47.81], {
    lat: 46.8,
    lon: 8.2,
  });
  assert.equal(whole.ok, true, whole.error);
  assert.equal(whole.areaId, 'ne:country:switzerland-switzerland');
  assert.equal(whole.count, 4);
  assert.equal(
    whole.liveFeed.countedOver,
    'the Natural Earth outline of Switzerland, the area asked about',
  );
  const part = await asked('Sweden', [11.1, 55.3, 24.2, 69.1], {
    lat: 62.2,
    lon: 17.6,
  });
  assert.equal(part.ok, false);
  assert.equal(part.code, 'NOT_READY');
  assert.equal(part.count, undefined);
  assert.equal(
    part.liveFeed.countedOver,
    'the Natural Earth outline of Sweden',
  );
  runner.dispose();
});

/**
 * Asks for the aircraft within `km` of 37.8, -122.3 while the flights layer,
 * which has loaded none there, is still loading; the live feed has `coverage`
 * and one aircraft near that point.
 */
async function radiusWhileFlightsLoad(coverage, km) {
  let loading = false;
  const flights = fakeLayer('flights', 'Flights', {
    getAnalystRecords: () => [{ id: 'far', lat: 0, lon: -160 }],
    getStats: () => ({ count: 1, lastUpdate: Date.now(), loading }),
  });
  const { runner } = await runnerWith([flights]);
  const on = await runner('set_layer_visibility', {
    layerId: 'flights',
    enabled: true,
  });
  assert.equal(on.ok, true, on.error);
  loading = true;
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      aircraft: {
        getSnapshot: async () => ({
          source: 'test',
          coverage,
          freshness: 'live',
          observedAtMs: Date.now(),
          records: [{ id: 'near', latitude: 37.9, longitude: -122.4 }],
        }),
      },
    },
  });
  const answer = await withToolCatalog(runner, async () => catalog)(
    'analyst_query',
    {
      layers: ['flights'],
      scope: { kind: 'radius', center: { lat: 37.8, lon: -122.3 }, km },
    },
  );
  runner.dispose();
  return answer;
}

test('a regional feed count does not replace the zero of a layer still loading over a radius its circle does not hold', async () => {
  // The feed's circle is 463 km around 37.75, -122.25, 7 km from the centre
  // asked about: it misses the edge of 460 km too.
  for (const km of [1500, 460]) {
    const answer = await radiusWhileFlightsLoad('250nm regional fallback', km);
    assert.equal(answer.ok, false, `${km} km: ${answer.say}`);
    assert.equal(answer.code, 'NOT_READY');
    assert.equal(answer.count, undefined);
    assert.equal(answer.say, undefined);
    assert.equal(answer.liveFeed.count, 1);
    assert.match(
      answer.liveFeed.summary,
      /regional feed: 250nm regional fallback/,
    );
  }
});

test('a feed count replaces the zero of a layer still loading over a radius when the feed holds all of it', async () => {
  for (const [coverage, km] of [
    ['250nm regional fallback', 450],
    ['worldwide upstream snapshot', 1500],
  ]) {
    const answer = await radiusWhileFlightsLoad(coverage, km);
    assert.equal(answer.ok, true, `${coverage}: ${answer.error}`);
    assert.equal(answer.count, 1);
    assert.equal(answer.loadedCount, 0);
    assert.match(answer.say, /^1 aircraft/);
    assert.equal(answer.liveFeed.countedOver, `${km} km around 37.8, -122.3`);
  }
});

test('a feed count beside an answer names the state or province it was counted in with its country', async () => {
  const run = withToolCatalog(
    async () => ({
      ok: true,
      count: 0,
      liveFeedSearches: [
        {
          layerKey: 'flights',
          tool: 'aircraft_in_area',
          args: { area: { place: 'Texas' } },
          countedOver: 'a box around "Texas", not its outline',
          sameScope: false,
        },
      ],
    }),
    async () => ({
      get: () => true,
      call: async () => ({
        summary: '9 aircraft.',
        data: {
          total: 9,
          counted_over: {
            kind: 'place_outline',
            place: 'Texas',
            country: 'United States of America',
            source: 'Natural Earth',
            area_id: 'ne:state:united-states-of-america-texas-tx',
          },
        },
      }),
    }),
  );
  const answer = await run('analyst_query', {});
  assert.equal(
    answer.liveFeed.countedOver,
    'the Natural Earth outline of Texas, United States of America',
  );
  // A box stays as the search named it.
  const boxed = withToolCatalog(
    async () => ({
      ok: true,
      count: 0,
      liveFeedSearches: [
        {
          layerKey: 'flights',
          tool: 'aircraft_in_area',
          args: { area: { place: 'Austin' } },
          countedOver: 'a box around "Austin", not its outline',
          sameScope: false,
        },
      ],
    }),
    async () => ({
      get: () => true,
      call: async () => ({
        summary: '3 aircraft.',
        data: {
          total: 3,
          counted_over: { kind: 'place_box', place: 'Austin', bbox: [] },
        },
      }),
    }),
  );
  assert.equal(
    (await boxed('analyst_query', {})).liveFeed.countedOver,
    'a box around "Austin", not its outline',
  );
});

test('a layer already on that is asked on again does not restart its warm-up', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { runner, state } = await warmingVessels();
  state.loading = false;
  t.mock.timers.tick(120_000); // on for two minutes
  state.loading = true; // a routine refresh
  const asked = {
    layers: ['ais-live-vessels'],
    scope: { kind: 'view' },
    filters: [{ field: 'destination', op: 'contains', value: 'SAVANNAH' }],
  };
  assert.equal((await runner('analyst_query', asked)).count, 0);
  const again = await runner('set_layer_visibility', {
    layerId: 'ais-live-vessels',
    enabled: true,
  });
  assert.equal(again.ok, true, again.error);
  const after = await runner('analyst_query', asked);
  assert.equal(after.ok, true, `${after.code}: ${after.error}`);
  assert.equal(after.count, 0);
  runner.dispose();
});

test('frame_overhead on a layer it turned on waits for its first data before framing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let loaded = false;
  const position = { x: 1, y: 2, z: 3 };
  const vessels = {
    id: 'ais-live-vessels',
    name: 'Live AIS Vessels',
    source: 'test',
    updateInterval: -1,
    async init() {},
    async enable() {},
    async disable() {},
    async update() {},
    getStats: () => ({
      count: loaded ? 1 : 0,
      lastUpdate: loaded ? Date.now() : null,
    }),
    getNearby: () => {
      counted.push(loaded);
      return loaded ? [{ id: 'v1', position }] : [];
    },
  };
  const counted = [];
  const { runner, dataManager } = await runnerWith([vessels]);
  const pending = runner('frame_overhead', { target: 'ships' });
  for (let i = 0; i < 20; i++)
    await new Promise((resolve) => setImmediate(resolve));
  // The data lands after the switch; the frame counts it, not zero.
  loaded = true;
  dataManager.refreshLayer('ais-live-vessels');
  const result = await pending;
  // Counted once, over the data that landed (this harness has no camera
  // policy, so the flight itself is refused after the count).
  assert.deepEqual(counted, [true]);
  assert.doesNotMatch(String(result.error ?? ''), /No ships|loading/);
  runner.dispose();
});

/** Settle pending work, then run the frame wait's 8 s out. */
async function frameAfterWait(t, runner, args) {
  const pending = runner('frame_overhead', args);
  for (let i = 0; i < 20; i++)
    await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(8000);
  for (let i = 0; i < 20; i++)
    await new Promise((resolve) => setImmediate(resolve));
  return pending;
}

test('frame_overhead on a historical snapshot with the clock paused frames it at once', async (t) => {
  const at = Date.parse('2026-06-12T12:00:00Z');
  worldClock.seek(at);
  worldClock.pause();
  t.after(() => worldClock.goLive());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const counted = [];
  const vessels = fakeLayer('ais-live-vessels', 'Live AIS Vessels', {
    getStats: () => ({
      count: 1,
      lastUpdate: at,
      loading: false,
      appliedGeneration: 1,
      appliedAtMs: at,
      appliedArea: { west: -180, south: -90, east: 180, north: 90 },
    }),
    getNearby: () => {
      counted.push(true);
      return [{ id: 'v1', position: { x: 1, y: 2, z: 3 } }];
    },
  });
  const { runner, dataManager } = await runnerWith([vessels]);
  await dataManager.setEnabled('ais-live-vessels', true, { origin: 'test' });
  const result = await frameAfterWait(t, runner, { target: 'ships' });
  assert.notEqual(result.code, 'NOT_READY', result.error);
  assert.deepEqual(counted, [true], 'the vessels at that time were read');
  runner.dispose();
});

test('frame_overhead on an empty historical snapshot answers at once, and outside its data says where its data is', async (t) => {
  const at = Date.parse('2026-06-12T12:00:00Z');
  worldClock.seek(at);
  worldClock.pause();
  t.after(() => worldClock.goLive());
  // A layer holding a snapshot of a past time follows the clock.
  t.after(worldClock.hold('ais-live-vessels'));
  let stats = {
    count: 0,
    lastUpdate: at,
    loading: false,
    appliedGeneration: 1,
    appliedAtMs: at,
    appliedArea: { west: -180, south: -90, east: 180, north: 90 },
  };
  const vessels = fakeLayer('ais-live-vessels', 'Live AIS Vessels', {
    getStats: () => stats,
    getNearby: () => [],
  });
  const { runner, dataManager } = await runnerWith([vessels]);
  await dataManager.setEnabled('ais-live-vessels', true, { origin: 'test' });
  const started = Date.now();
  const empty = await runner('frame_overhead', { target: 'ships' });
  assert.ok(Date.now() - started < 4000, 'no wait on a ready snapshot');
  assert.equal(empty.count, 0, empty.error);
  assert.notEqual(empty.code, 'NOT_READY');
  // Data only from a later day: none of it is of the time asked.
  const later = Date.parse('2026-07-01T00:00:00Z');
  stats = {
    count: 0,
    lastUpdate: null,
    timeCoverage: { start: later, end: null },
  };
  const outside = await runner('frame_overhead', { target: 'ships' });
  assert.equal(outside.ok, false);
  assert.equal(outside.code, 'OUTSIDE_COVERAGE');
  assert.match(outside.error, /Live AIS Vessels/);
  assert.match(outside.say, /Live AIS Vessels/, 'the coverage note is said');
  assert.equal(
    outside.layersOutsideCoverage[0].dataFrom,
    new Date(later).toISOString(),
  );
  runner.dispose();
});

test('frame_overhead on a layer holding records with no source time frames them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const counted = [];
  const flights = fakeLayer('flights', 'Flights', {
    getStats: () => ({ count: 1, lastUpdate: null, loading: false }),
    getNearby: () => {
      counted.push(true);
      return [{ id: 'a1', position: { x: 1, y: 2, z: 3 } }];
    },
  });
  const { runner, dataManager } = await runnerWith([flights]);
  await dataManager.setEnabled('flights', true, { origin: 'test' });
  const result = await frameAfterWait(t, runner, { target: 'flights' });
  assert.notEqual(result.code, 'NOT_READY', result.error);
  assert.deepEqual(counted, [true]);
  runner.dispose();
});

test('frame_overhead on a layer whose read failed answers without waiting', async () => {
  // No mocked clock: an 8 s wait here would outlast the test's own timeout.
  const counted = [];
  const vessels = fakeLayer('ais-live-vessels', 'Live AIS Vessels', {
    getStats: () => ({ count: 0, lastUpdate: null, status: 'unavailable' }),
    getNearby: () => {
      counted.push(true);
      return [];
    },
  });
  const { runner, dataManager } = await runnerWith([vessels]);
  await dataManager.setEnabled('ais-live-vessels', true, { origin: 'test' });
  const started = Date.now();
  const result = await runner('frame_overhead', { target: 'ships' });
  assert.ok(Date.now() - started < 4000, 'no wait for a failed read');
  assert.notEqual(result.code, 'NOT_READY');
  assert.deepEqual(counted, [true], 'framed as main did');
  runner.dispose();
});

test('frame_overhead on a live-only layer with the clock paused does not wait for data at that time', async (t) => {
  // No mocked clock: an 8 s wait here would outlast the test's own timeout.
  worldClock.seek(Date.parse('2026-06-12T12:00:00Z'));
  worldClock.pause();
  t.after(() => worldClock.goLive());
  assert.equal(worldClock.follows('ais-live-vessels'), false);
  const vessels = fakeLayer('ais-live-vessels', 'Live AIS Vessels', {
    // A completed, empty live snapshot: no time of its own.
    getStats: () => ({
      count: 0,
      lastUpdate: null,
      loading: false,
      appliedGeneration: 1,
      appliedAtMs: null,
      appliedArea: { west: -180, south: -90, east: 180, north: 90 },
    }),
    getNearby: () => [],
  });
  const { runner, dataManager } = await runnerWith([vessels]);
  await dataManager.setEnabled('ais-live-vessels', true, { origin: 'test' });
  const started = Date.now();
  const result = await runner('frame_overhead', { target: 'ships' });
  assert.ok(Date.now() - started < 4000, 'no wait on a ready snapshot');
  assert.notEqual(result.code, 'NOT_READY', result.error);
  assert.equal(result.count, 0, result.error);
  runner.dispose();
});

test('frame_overhead on Flights whose first read failed with an HTTP status answers without waiting', async () => {
  // No mocked clock: an 8 s wait here would outlast the test's own timeout.
  const counted = [];
  const flights = fakeLayer('flights', 'Flights', {
    // How Flights shows a failed read: a numeric status and an error.
    getStats: () => ({
      count: 0,
      lastUpdate: null,
      status: 503,
      error: 'HTTP 503',
    }),
    getNearby: () => {
      counted.push(true);
      return [];
    },
  });
  const { runner, dataManager } = await runnerWith([flights]);
  await dataManager.setEnabled('flights', true, { origin: 'test' });
  const started = Date.now();
  const result = await runner('frame_overhead', { target: 'flights' });
  assert.ok(Date.now() - started < 4000, 'no wait for a failed read');
  assert.notEqual(result.code, 'NOT_READY');
  assert.deepEqual(counted, [true], 'framed as it stands');
  runner.dispose();
});

test('frame_overhead on Flights with a failed read, before its first snapshot, says where its data is', async (t) => {
  // Seeking before the first snapshot clears the contacts but keeps the error.
  const at = Date.parse('2026-06-12T12:00:00Z');
  worldClock.seek(at);
  worldClock.pause();
  t.after(() => worldClock.goLive());
  t.after(worldClock.hold('flights'));
  const flights = fakeLayer('flights', 'Flights', {
    getStats: () => ({
      count: 0,
      lastUpdate: null,
      status: 503,
      error: 'HTTP 503',
      timeCoverage: { start: Date.parse('2026-06-17T00:00:00Z'), end: null },
    }),
    getNearby: () => [],
  });
  const { runner, dataManager } = await runnerWith([flights]);
  await dataManager.setEnabled('flights', true, { origin: 'test' });
  const result = await runner('frame_overhead', { target: 'flights' });
  assert.equal(result.code, 'OUTSIDE_COVERAGE', result.error);
  runner.dispose();
});

test('a layer of map pictures gives no count, on or never turned on, and is framed at once', async (t) => {
  const globe = {
    imagery: { add: () => ({ remove() {} }) },
    isGlobeVisible: () => true,
  };
  const { runner, dataManager } = await runnerWith(
    createOsmOverlayLayers({ globeOf: () => globe }),
    { styleManager: { activeStyle: 'normal' } },
  );
  t.after(async () => {
    runner.dispose();
    await dataManager.destroyAll();
  });
  await dataManager.setEnabled('sea-marks', true, { origin: 'test' });

  const menu = await runner('show_data_layers_menu');
  assert.deepEqual(
    menu.layers.map(({ id, count }) => [id, count]),
    [
      ['sea-marks', null],
      ['ski-pistes', null],
    ],
  );
  const view = await runner('get_current_view_state');
  assert.equal(view.layers[0].count, null);
  assert.equal(view.feedProvenance.layers[0].count, null);
  assert.deepEqual(view.display.lines, ['Sea Marks · nominal']);
  const context = await runner('get_entity_context');
  assert.deepEqual(
    context.scene.enabledLayers.map(({ id, count }) => [id, count]),
    [['sea-marks', null]],
  );
  const framed = await runner('frame_overhead', { target: 'sea-marks' });
  assert.notEqual(framed.code, 'NOT_READY', framed.error);
});

test('frame_overhead whose layer has not brought data after the wait says it is loading, not zero', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const vessels = fakeLayer('ais-live-vessels', 'Live AIS Vessels', {
    async update() {},
    getStats: () => ({ count: 0, lastUpdate: null }),
    getNearby: () => [],
  });
  const { runner } = await runnerWith([vessels]);
  const pending = runner('frame_overhead', { target: 'ships' });
  for (let i = 0; i < 20; i++)
    await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(8000);
  for (let i = 0; i < 5; i++)
    await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(8000);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NOT_READY');
  assert.equal(result.count, undefined);
  assert.match(result.error, /still loading/);
  assert.match(result.say, /still loading/);
  runner.dispose();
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

test('enableLayers:true at a time before a layer has data says where its data starts, not that it is loading', async (t) => {
  const { worldClock } = await import('../time/worldClock.js');
  const startMs = Date.parse('2026-06-17T00:00:00Z');
  worldClock.seek(Date.parse('2026-06-12T12:00:00Z'));
  worldClock.pause();
  t.after(() => worldClock.goLive());
  // Off, the layer has no data; on, it knows its time coverage at once.
  let on = false;
  const flights = fakeLayer('flights', 'Flights', {
    async enable() {
      on = true;
    },
    getStats: () => ({
      count: 0,
      lastUpdate: null,
      ...(on && { timeCoverage: { start: startMs, end: Date.now() } }),
    }),
    getAnalystRecords: () => [],
  });
  const { runner, dataManager } = await runnerWith([flights]);
  const result = await runner('analyst_query', {
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    enableLayers: true,
  });
  assert.equal(dataManager.isEnabled('flights'), true);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'OUTSIDE_COVERAGE');
  assert.equal(result.layersStillLoading, undefined);
  assert.match(
    result.error,
    /^Flights has data from 2026-06-17T00:00Z to [^;]+; the world clock \(2026-06-12T12:00Z\) is before that/,
  );
  assert.doesNotMatch(result.error, /loading/);
  assert.deepEqual(
    result.layersOutsideCoverage.map(({ layerKey, dataFrom }) => [
      layerKey,
      dataFrom,
    ]),
    [['flights', '2026-06-17T00:00:00.000Z']],
  );
  runner.dispose();
});

test('enableLayers:true with a layer whose read failed at the time says it is unavailable, not loading', async (t) => {
  const { worldClock } = await import('../time/worldClock.js');
  worldClock.seek(Date.parse('2026-08-01T12:00:00Z'));
  worldClock.pause();
  t.after(() => worldClock.goLive());
  const flights = fakeLayer('flights', 'Flights', {
    getStats: () => ({
      count: 0,
      lastUpdate: null,
      status: 'unavailable',
      error: 'No data at this time',
    }),
    getAnalystRecords: () => [],
  });
  const { runner } = await runnerWith([flights]);
  const result = await runner('analyst_query', {
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    enableLayers: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'FEED_UNAVAILABLE');
  assert.equal(result.layersStillLoading, undefined);
  assert.deepEqual(result.layersUnavailable, ['flights']);
  runner.dispose();
});

/** The world clock paused at `iso` for the test; live again after it. */
async function clockAt(t, iso) {
  const { worldClock } = await import('../time/worldClock.js');
  worldClock.seek(Date.parse(iso));
  worldClock.pause();
  t.after(() => worldClock.goLive());
  return worldClock;
}

const DATA_FROM = Date.parse('2026-06-17T00:00:00Z');

/** A layer whose stats are `stats()` as they stand. */
const statsLayer = (id, name, stats, extra = {}) =>
  fakeLayer(id, name, {
    getStats: stats,
    getAnalystRecords: () => [],
    ...extra,
  });

test('a time coverage that becomes known after the switch answers at once, with nothing else announcing it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const worldClock = await clockAt(t, '2026-06-12T12:00:00Z');
  let coverage = null;
  const flights = statsLayer('flights', 'Flights', () => ({
    count: 0,
    lastUpdate: null,
    ...(coverage && { timeCoverage: coverage }),
  }));
  const { runner } = await runnerWith([flights]);
  // The source learns where its data starts a moment after the switch, and
  // tells the clock (as a snapshot timeline does), not the data manager.
  setTimeout(() => {
    coverage = { start: DATA_FROM, end: null };
    worldClock.coverageChanged();
  }, 50);
  const pending = runner('analyst_query', {
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    enableLayers: true,
  });
  await turns(20);
  t.mock.timers.tick(50);
  const result = await pending;
  assert.equal(result.code, 'OUTSIDE_COVERAGE', result.error);
  assert.equal(result.layersStillLoading, undefined);
  assert.match(result.error, /^Flights has data from 2026-06-17T00:00Z;/);
  runner.dispose();
});

test('at the deadline the layer is looked at once more', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  await clockAt(t, '2026-06-12T12:00:00Z');
  let coverage = null;
  const flights = statsLayer('flights', 'Flights', () => ({
    count: 0,
    lastUpdate: null,
    ...(coverage && { timeCoverage: coverage }),
  }));
  const { runner } = await runnerWith([flights]);
  // Known, but nothing tells anyone.
  setTimeout(() => {
    coverage = { start: DATA_FROM, end: null };
  }, 50);
  const pending = runner('analyst_query', {
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    enableLayers: true,
  });
  await turns(20);
  t.mock.timers.tick(12_000);
  const result = await pending;
  assert.equal(result.code, 'OUTSIDE_COVERAGE', result.error);
  runner.dispose();
});

test('a read at the time that fails while the question waits says unavailable, even while the layer warms up', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const worldClock = await clockAt(t, '2026-08-01T12:00:00Z');
  let failed = false;
  // Military has no viewport wait: the engine judges it, just turned on.
  const military = statsLayer('military', 'Military', () => ({
    count: 0,
    lastUpdate: null,
    timeCoverage: { start: DATA_FROM, end: null },
    ...(failed && { status: 'unavailable', error: 'No data at this time' }),
  }));
  const { runner } = await runnerWith([military]);
  setTimeout(() => {
    failed = true;
    worldClock.coverageChanged();
  }, 50);
  const pending = runner('analyst_query', {
    layers: ['military'],
    scope: { kind: 'anywhere' },
    enableLayers: true,
  });
  await turns(20);
  t.mock.timers.tick(50);
  const result = await pending;
  assert.equal(result.code, 'FEED_UNAVAILABLE', result.error);
  assert.deepEqual(result.layersUnavailable, ['military']);
  assert.equal(result.layersStillLoading, undefined);
  assert.doesNotMatch(result.error, /loading/);
  runner.dispose();
});

test('Flights already on, the clock before its data: the question says where the data starts; Military turned on with it too', async (t) => {
  await clockAt(t, '2026-06-12T12:00:00Z');
  const stats = () => ({
    count: 0,
    lastUpdate: null,
    timeCoverage: { start: DATA_FROM, end: null },
  });
  const flights = statsLayer('flights', 'Flights', stats);
  const military = statsLayer('military', 'Military', stats);
  const { runner, dataManager } = await runnerWith([flights, military]);
  await dataManager.setEnabled('flights', true, { origin: 'test' });

  const alone = await runner('analyst_query', {
    layers: ['flights'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(alone.code, 'OUTSIDE_COVERAGE', alone.error);
  assert.match(alone.error, /^Flights has data from 2026-06-17T00:00Z;/);
  assert.equal(alone.layersStillLoading, undefined);

  const both = await runner('analyst_query', {
    layers: ['flights', 'military'],
    scope: { kind: 'anywhere' },
    enableLayers: true,
  });
  assert.equal(both.code, 'OUTSIDE_COVERAGE', both.error);
  assert.deepEqual(
    both.layersOutsideCoverage.map(({ layerKey }) => layerKey).sort(),
    ['flights', 'military'],
  );
  assert.match(both.error, /Flights has data from 2026-06-17T00:00Z/);
  assert.match(both.error, /Military has data from 2026-06-17T00:00Z/);
  assert.doesNotMatch(both.error, /loading/);
  assert.equal(both.layersStillLoading, undefined);
  runner.dispose();
});

test('a partial answer and its follow-up keep the layer outside its coverage as it is, not loading', async (t) => {
  await clockAt(t, '2026-06-12T12:00:00Z');
  const flights = statsLayer('flights', 'Flights', () => ({
    count: 0,
    lastUpdate: null,
    timeCoverage: { start: DATA_FROM, end: null },
  }));
  const { runner, dataManager } = await runnerWith([flights, quakes()]);
  await dataManager.setEnabled('flights', true, { origin: 'test' });
  await dataManager.setEnabled('earthquakes', true, { origin: 'test' });
  const first = await runner('analyst_query', {
    layers: ['flights', 'earthquakes'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.count, 2);
  assert.deepEqual(first.unanswered, ['flights']);
  assert.deepEqual(
    first.layersOutsideCoverage.map(({ layerKey }) => layerKey),
    ['flights'],
  );
  assert.match(first.coverageNote, /^Flights has data from/);
  const again = await runner('analyst_query', {
    followUp: true,
    sortBy: 'magnitude',
  });
  assert.equal(again.ok, true, again.error);
  const remembered = again.coverage.layersQueried.find(
    ({ layerKey }) => layerKey === 'flights',
  );
  assert.equal(remembered.status, 'outside_coverage');
  assert.equal(remembered.dataFrom, '2026-06-17T00:00:00.000Z');
  assert.deepEqual(
    again.layersOutsideCoverage.map(({ layerKey }) => layerKey),
    ['flights'],
  );
  assert.match(again.coverageNote, /^flights has data from 2026-06-17/);
  runner.dispose();
});

test('a shown answer with one layer loading and one outside its coverage keeps each as it is', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  await clockAt(t, '2026-06-12T12:00:00Z');
  const flights = statsLayer('flights', 'Flights', () => ({
    count: 0,
    lastUpdate: null,
    timeCoverage: { start: DATA_FROM, end: null },
  }));
  // Vessels never load in this test.
  const vessels = statsLayer('ais-live-vessels', 'Live AIS Vessels', () => ({
    count: 0,
    lastUpdate: null,
  }));
  const { runner, dataManager } = await runnerWith([flights, vessels]);
  await dataManager.setEnabled('flights', true, { origin: 'test' });
  await dataManager.setEnabled('ais-live-vessels', true, { origin: 'test' });
  const pending = runner('analyst_query', {
    layers: ['flights', 'ais-live-vessels'],
    scope: { kind: 'anywhere' },
    show: 'highlight',
  });
  await turns(20);
  t.mock.timers.tick(12_000);
  const result = await pending;
  assert.equal(result.coverageStatus, 'loading');
  assert.equal(result.count, null);
  assert.deepEqual(result.layersStillLoading, ['ais-live-vessels']);
  assert.deepEqual(
    result.coverage.layersQueried.map(({ layerKey, status }) => [
      layerKey,
      status,
    ]),
    [
      ['flights', 'outside_coverage'],
      ['ais-live-vessels', 'loading'],
    ],
  );
  assert.match(result.display.caveat, /Flights has data from 2026-06-17/);
  const { analystHeadline } = await import('./speech.js');
  const headline = analystHeadline(result);
  assert.match(headline, /^Loading /);
  assert.doesNotMatch(headline, /\b0\b/);
  runner.dispose();
});

test('a wait that ran out listens no more: later clock notices do no work', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const worldClock = await clockAt(t, '2026-08-01T12:00:00Z');
  let reads = 0;
  // Never ready, never outside: the wait runs to its deadline.
  const flights = statsLayer('flights', 'Flights', () => {
    reads += 1;
    return { count: 0, lastUpdate: null };
  });
  const { runner } = await runnerWith([flights]);
  const pending = runner('analyst_query', {
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    enableLayers: true,
  });
  await turns(20);
  t.mock.timers.tick(12_000);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.deepEqual(result.layersStillLoading, ['flights']);
  const before = reads;
  for (let i = 0; i < 5; i++) worldClock.coverageChanged();
  await turns(5);
  assert.equal(reads, before, 'no listener left behind');
  runner.dispose();
});

test('the spoken answer names a failed layer apart from one still loading', async () => {
  const { attachVoiceResult } = await import('./speech.js');
  const { say } = attachVoiceResult('analyst_query', {
    ok: true,
    action: 'analyst_query',
    count: null,
    complete: false,
    coverageStatus: 'loading',
    scopeLabel: 'over Ukraine',
    layersStillLoading: ['ais-live-vessels'],
    layersUnavailable: ['flights'],
    coverage: {
      layersQueried: [
        { layerKey: 'flights', status: 'error' },
        { layerKey: 'ais-live-vessels', status: 'loading' },
      ],
    },
  });
  assert.match(say, /^Loading /);
  assert.match(say, /flights unavailable\./);
});

test("play crossing into a layer's data while another loads: the answer counts its records and does not also say it has none", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // 30 ms before Military's data starts.
  const worldClock = await clockAt(t, '2026-06-16T23:59:59.970Z');
  const inside = () => worldClock.now() >= DATA_FROM;
  const military = statsLayer(
    'military',
    'Military',
    () => ({
      count: inside() ? 1 : 0,
      lastUpdate: inside() ? Date.now() : null,
      timeCoverage: { start: DATA_FROM, end: null },
    }),
    {
      getAnalystRecords: () =>
        inside() ? [{ id: 'm1', lat: 37.8, lon: -122.4 }] : [],
    },
  );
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
  const { runner, dataManager } = await runnerWith([military, vessels]);
  const pending = runner('analyst_query', {
    layers: ['military', 'ais-live-vessels'],
    scope: { kind: 'anywhere' },
    enableLayers: true,
  });
  await turns(20);
  assert.equal(inside(), false);
  // Play crosses into Military's data while Vessels still load (the
  // clock's play runs on the test's time).
  t.mock.method(globalThis.performance, 'now', () => Date.now());
  worldClock.play();
  setTimeout(() => dataManager.refreshLayer('ais-live-vessels'), 50);
  await turns(5);
  t.mock.timers.tick(50);
  assert.equal(inside(), true, 'play crossed in');
  const result = await pending;
  assert.equal(result.ok, true, result.error);
  assert.equal(result.count, 2, 'Military and Vessels');
  assert.equal(result.layersOutsideCoverage, undefined);
  assert.equal(result.coverageNote, undefined);
  runner.dispose();
});

test('Satellites with a failed catalog refresh still answer at a past time: they place what they hold at any time', async (t) => {
  await clockAt(t, '2026-06-12T12:00:00Z');
  // The refresh failed; the catalog held is propagated to the clock's time.
  const satellites = statsLayer(
    'satellites',
    'Satellites',
    () => ({
      count: 2,
      lastUpdate: Date.now(),
      status: 'unavailable',
      error: 'Catalog refresh failed',
    }),
    {
      getAnalystRecords: () => [
        { id: 's1', lat: 10, lon: 20 },
        { id: 's2', lat: -5, lon: 40 },
      ],
    },
  );
  const { runner, dataManager } = await runnerWith([satellites]);
  await dataManager.setEnabled('satellites', true, { origin: 'test' });
  const result = await runner('analyst_query', {
    layers: ['satellites'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.count, 2);
  runner.dispose();
});
