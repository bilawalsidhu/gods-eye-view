// find_imagery over the Recent Imagery layer: which acquisition is chosen,
// that it is shown through the layer's own pin, and the honest refusals.
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { turns } from '../testSupport/until.mjs';
import {
  findImagery,
  imageryDateRange,
  selectImagery,
} from './imageryActions.js';
import { createAreaStore } from '../data/areaStore.js';
import { reachPolygons } from '../data/reachArea.js';
import { presentResult } from './resultDisplay.js';

const NOW = Date.parse('2026-09-23T12:00:00Z');

const hls = (day, cloud, extra = {}) => ({
  key: `S30:${day}`,
  product: 'S30',
  day,
  granules: [{ cloud, timeStart: `${day}T17:00:00Z` }],
  cloud: { min: cloud, max: cloud },
  timeRange: { start: `${day}T17:00:00Z`, end: `${day}T17:05:00Z` },
  availability: 'present',
  coverage: 'full',
  ...extra,
});

const CANDIDATES = [
  hls('2026-09-21', 80),
  hls('2026-09-18', 12),
  hls('2026-09-10', 3),
  hls('2026-09-05', 0, { availability: 'empty' }),
];

/** A stand-in for the layer: the same method names and snapshot fields. */
function fakeLayer({
  candidates = CANDIDATES,
  refuse = null,
  error = null,
  tenMetre = 'ok',
  comparison = true,
  rejectKeys = [],
} = {}) {
  let snapshot = {
    searching: false,
    candidates: [],
    box: null,
    boxError: null,
    error: null,
    pins: { a: { key: null }, b: { key: null } },
    shown: { a: null, b: null },
    notes: [],
    sources: { hls: false, viirs: true },
    mode: 'basemap',
  };
  const listeners = new Set();
  const calls = [];
  let searchTimer = null;
  const set = (patch) => {
    snapshot = { ...snapshot, ...patch };
    for (const l of listeners) l(snapshot);
  };
  const search = (box) => {
    set({ box, searching: true, candidates: [], tenMetre });
    searchTimer = setTimeout(
      () => set({ searching: false, candidates, error }),
      5,
    );
    return true;
  };
  return {
    calls,
    setBox(box) {
      calls.push(['setBox', box]);
      if (refuse) {
        set({ boxError: refuse });
        return false;
      }
      return search(box);
    },
    viewBox() {
      return refuse
        ? null
        : {
            west: 0,
            south: 0,
            east: tenMetre === 'too-large' ? 3 : 1,
            north: 1,
          };
    },
    useCurrentView() {
      calls.push(['useCurrentView']);
      if (refuse) {
        set({ boxError: refuse });
        return false;
      }
      return search({ west: 0, south: 0, east: 1, north: 1 });
    },
    boxFromPinAt(lon, lat) {
      calls.push(['boxFromPinAt', lon, lat]);
      return search({
        west: lon - 0.05,
        south: lat - 0.05,
        east: lon + 0.05,
        north: lat + 0.05,
      });
    },
    setSources(sources) {
      calls.push(['setSources', sources]);
      set({ sources: { ...sources } });
    },
    setMode(mode) {
      calls.push(['setMode', mode]);
      set({ mode });
    },
    setAssignment(slot, key) {
      calls.push(['setAssignment', slot, key]);
      if (rejectKeys.includes(key)) return false;
      set({
        pins: { ...snapshot.pins, [slot]: { key, label: `${key} label` } },
      });
      setTimeout(() => {
        const shown = { ...snapshot.shown, [slot]: key };
        // The layer's comparison starts once both A/B days drape.
        const both = snapshot.mode === 'ab' && shown.a && shown.b;
        set({
          shown,
          ...(both && comparison === true
            ? { comparison: { active: true, suspended: false } }
            : {}),
          ...(both && comparison === false
            ? { error: 'Esri map unavailable · no swipe' }
            : {}),
        });
      }, 5);
      return true;
    },
    cancelPendingSearch() {
      calls.push(['cancelPendingSearch']);
      clearTimeout(searchTimer);
      searchTimer = null;
      set({ searching: false });
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function deps(layer, { enabled = true, area = null } = {}) {
  const toggles = [];
  return {
    toggles,
    value: {
      dataManager: {
        layers: new Map([['recent-imagery', { module: layer }]]),
        isEnabled: () => enabled,
      },
      viewer: {},
      getArea: (id) => (area && id === area.areaId ? area : null),
      enableLayer: async (on) => {
        toggles.push(on);
        return { ok: true };
      },
      now: () => NOW,
    },
  };
}

test('the newest clear acquisition is chosen and pinned through the layer', async () => {
  const layer = fakeLayer();
  const { value } = deps(layer);
  const result = await findImagery(value, {});
  assert.equal(result.ok, true);
  assert.equal(result.count, 3, 'the confirmed-empty day is not a match');
  assert.deepEqual(result.shown, {
    date: '2026-09-18',
    source: 'Sentinel-2',
    resolutionM: 30,
    cloudPct: 12,
    onMap: true,
  });
  assert.equal(result.say, 'Sentinel-2 from 2026-09-18, 12% cloud');
  assert.deepEqual(
    layer.calls.map((c) => c[0]),
    ['setMode', 'useCurrentView', 'setAssignment'],
  );
  assert.deepEqual(layer.calls.at(-1), [
    'setAssignment',
    'a',
    'S30:2026-09-18',
  ]);
});

test('filters on cloud and dates narrow the choice', async () => {
  const cloudFree = await findImagery(deps(fakeLayer()).value, {
    maxCloudPct: 5,
  });
  assert.equal(cloudFree.shown.date, '2026-09-10');
  assert.equal(cloudFree.count, 1);
  const lastWeek = await findImagery(deps(fakeLayer()).value, {
    dateRange: { days: 7 },
  });
  assert.equal(lastWeek.shown.date, '2026-09-18');
  const none = await findImagery(deps(fakeLayer()).value, {
    dateRange: { from: '2026-09-22', to: '2026-09-23' },
  });
  assert.equal(none.ok, true);
  assert.equal(none.count, 0);
  assert.equal(none.shown, null);
  assert.match(none.say, /last 30 days/);
});

test('an area handle searches its bounding box; the view and pointer have their own boxes', async () => {
  const area = {
    areaId: 'osm:r1',
    name: 'Bagamati Province',
    bbox: [83.9, 26.9, 86.6, 28.4],
  };
  const layer = fakeLayer();
  const result = await findImagery(deps(layer, { area }).value, {
    areaId: 'osm:r1',
  });
  assert.equal(result.area, 'Bagamati Province');
  assert.deepEqual(layer.calls.find((c) => c[0] === 'setBox')[1], {
    west: 83.9,
    south: 26.9,
    east: 86.6,
    north: 28.4,
  });
  const tiny = fakeLayer();
  await findImagery(
    deps(tiny, {
      area: {
        areaId: 'a',
        name: 'Ferry Building',
        bbox: [-122.396, 37.793, -122.391, 37.798],
      },
    }).value,
    { areaId: 'a' },
  );
  assert.equal(
    tiny.calls.find((c) => c[0] === 'boxFromPinAt')[0],
    'boxFromPinAt',
    'a landmark gets a 10 km box',
  );
  const pinned = fakeLayer();
  // The runner resolves 'pointer' to the turn snapshot's point (deixis).
  await findImagery(deps(pinned).value, {
    center: { lat: 27.7, lon: 85.3 },
  });
  assert.deepEqual(
    pinned.calls.find((c) => c[0] === 'boxFromPinAt'),
    ['boxFromPinAt', 85.3, 27.7],
  );
  const noPointer = await findImagery(deps(fakeLayer()).value, {
    area: 'pointer',
  });
  assert.equal(noPointer.code, 'NO_POINTER');
  const unknown = await findImagery(deps(fakeLayer()).value, {
    areaId: 'osm:r9',
  });
  assert.equal(unknown.code, 'AREA_UNKNOWN');
});

test('a mixed antimeridian area is searched as its short-arc box', async () => {
  const square = (w, s, e, n) => [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ];
  const crossing = [
    [178, 0],
    [-178, 0],
    [-178, 1],
    [178, 1],
    [178, 0],
  ];
  const layer = fakeLayer();
  const store = createAreaStore();
  const area = store.put({
    geometry: [[crossing], [square(-176, 0.2, -174, 0.8)]],
    name: 'Dateline Islands',
    source: 'osm',
  });
  assert.deepEqual(area.bbox, [178, 0, -174, 1]);
  const result = await findImagery(deps(layer, { area }).value, {
    areaId: area.areaId,
  });
  assert.equal(result.ok, true, 'the guard is lifted');
  assert.deepEqual(layer.calls.find((c) => c[0] === 'setBox')[1], {
    west: 178,
    south: 0,
    east: -174,
    north: 1,
  });
});

test('a small area across the date line is pinned at its short-arc centre', async () => {
  const layer = fakeLayer();
  await findImagery(
    deps(layer, {
      area: {
        areaId: 'd',
        name: 'Dateline Islet',
        bbox: [179.998, 0, -179.998, 0.01],
      },
    }).value,
    { areaId: 'd' },
  );
  const [, lon, lat] = layer.calls.find((c) => c[0] === 'boxFromPinAt');
  assert.ok(Math.abs(Math.abs(lon) - 180) < 1e-9, `pin lon ${lon}, not 0`);
  assert.equal(lat, 0.005);
});

test('automatic voice selection pins the older clear S2 day', async () => {
  const { layer, catalog, thumbnails } = realLayer();
  layer.setParams({ detail: 'auto' });
  const pending = findImagery(realDeps(layer), { areaId: 'osm:r1' });
  const hls = candidate('S30', '2026-09-20', 2);
  const s2 = candidate('S2', '2026-09-16', 4);
  catalog.resolveLast([hls, s2]);
  await settle();
  for (const c of [hls, s2]) thumbnails.probe(c.key, 'present');
  const result = await pending;
  assert.equal(result.count, 2);
  assert.equal(layer.getParams().a, s2.key);
  assert.equal(result.shown.date, s2.day);
});

test('find_imagery with source s2 shows only Sentinel-2', async () => {
  const { layer, catalog, thumbnails } = realLayer();
  const pending = findImagery(realDeps(layer), {
    source: 's2',
    areaId: 'osm:r1',
  });
  catalog.resolveLast([
    candidate('S30', '2026-09-22', 2),
    candidate('S2', '2026-09-20', 4),
  ]);
  await settle();
  thumbnails.probe('S2:2026-09-20', 'present');
  const result = await pending;
  assert.equal(result.total, 1);
  assert.equal(result.count, 1);
  assert.equal(result.ok, true);
  assert.deepEqual(result.shown, {
    date: '2026-09-20',
    source: 'Sentinel-2 L2A · 10 m',
    resolutionM: 10,
    cloudPct: 4,
    onMap: true,
  });
  assert.equal(result.say, 'Sentinel-2 L2A · 10 m from 2026-09-20, 4% cloud');
});

test('every named source sets all three chips; no source keeps the chips that are on', async () => {
  const cases = [
    ['hls', { s2: false, hls: true, viirs: false }],
    ['viirs', { s2: false, hls: false, viirs: true }],
    ['s2', { s2: true, hls: false, viirs: false }],
    ['any', { s2: true, hls: true, viirs: true }],
  ];
  for (const [source, sources] of cases) {
    const layer = fakeLayer();
    await findImagery(deps(layer).value, { source });
    assert.deepEqual(layer.calls[0], ['setSources', sources], source);
  }
  const layer = fakeLayer();
  await findImagery(deps(layer).value, {});
  assert.ok(!layer.calls.some(([name]) => name === 'setSources'));
  assert.deepEqual(layer.getSnapshot().sources, { hls: false, viirs: true });
});

test('source s2 over an area wider than 200 km says so and puts the chips back', async () => {
  const layer = fakeLayer({ tenMetre: 'too-large' });
  const result = await findImagery(deps(layer).value, { source: 's2' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'TEN_METRE_TOO_LARGE');
  assert.equal(
    result.error,
    '10 m imagery needs an area up to 200 km across. Zoom in or pick a smaller area.',
  );
  const snap = layer.getSnapshot();
  assert.deepEqual(snap.sources, { hls: false, viirs: true });
  assert.equal(snap.mode, 'basemap');
  assert.ok(!layer.calls.some(([name]) => name === 'setAssignment'));
});

test('another source over an area wider than 200 km searches as usual', async () => {
  const layer = fakeLayer({ tenMetre: 'too-large' });
  const result = await findImagery(deps(layer).value, { source: 'hls' });
  assert.equal(result.ok, true);
  assert.equal(result.shown.date, '2026-09-18');
});

test('a box the layer refuses is refused with its reason, and the layer is turned on first', async () => {
  const layer = fakeLayer({ refuse: 'Box is 1,200 km wide · limit 1,000 km' });
  const { value, toggles } = deps(layer, { enabled: false });
  const result = await findImagery(value, {});
  assert.equal(result.ok, false);
  assert.equal(result.code, 'BOX_REFUSED');
  assert.match(result.error, /limit 1,000 km/);
  assert.deepEqual(toggles, [true]);
});

test('a refused box leaves the operator panel sources and mode as they were', async () => {
  const layer = fakeLayer({ refuse: 'Box is 1,200 km wide · limit 1,000 km' });
  const result = await findImagery(deps(layer).value, {});
  assert.equal(result.code, 'BOX_REFUSED');
  const snap = layer.getSnapshot();
  assert.deepEqual(snap.sources, { hls: false, viirs: true });
  assert.equal(snap.mode, 'basemap');
});

test('a superseded search is cancelled before anything is pinned', async () => {
  const layer = fakeLayer();
  let current = true;
  const pending = findImagery(
    deps(layer).value,
    {},
    { isCurrent: () => current },
  );
  current = false;
  const result = await pending;
  assert.equal(result.code, 'CANCELLED');
  assert.equal(
    layer.calls.some((c) => c[0] === 'setAssignment'),
    false,
  );
});

test('an already-aborted search does not change the imagery panel', async () => {
  const layer = fakeLayer();
  const controller = new AbortController();
  controller.abort();
  const result = await findImagery(
    deps(layer).value,
    {},
    { signal: controller.signal },
  );
  assert.equal(result.code, 'CANCELLED');
  assert.equal(result.cancelled, true);
  assert.deepEqual(layer.calls, []);
});

test('caller abort stops the owned catalog search before a late render', async () => {
  const layer = fakeLayer();
  const controller = new AbortController();
  const pending = findImagery(
    deps(layer).value,
    {},
    {
      signal: controller.signal,
      isCurrent: () => !controller.signal.aborted,
    },
  );
  controller.abort();
  const result = await pending;
  assert.equal(result.code, 'CANCELLED');
  assert.equal(
    layer.calls.some((call) => call[0] === 'cancelPendingSearch'),
    true,
  );
  assert.equal(
    layer.calls.some((call) => call[0] === 'setAssignment'),
    false,
  );
});

test('a catalog failure is not reported as "no imagery"', async () => {
  const result = await findImagery(
    deps(fakeLayer({ candidates: [], error: 'HLS S30 catalog unavailable' }))
      .value,
    {},
  );
  assert.equal(result.code, 'CATALOG_UNAVAILABLE');
});

test('date ranges and selection helpers', () => {
  assert.deepEqual(imageryDateRange({ days: 7 }, NOW), {
    from: NOW - 7 * 86_400_000,
    to: NOW,
  });
  assert.equal(
    imageryDateRange({ from: 'yesterday' }, NOW).error !== undefined,
    true,
  );
  const to = imageryDateRange({ to: '2026-09-10' }, NOW).to;
  assert.equal(new Date(to).toISOString(), '2026-09-10T23:59:59.999Z');
  const { best } = selectImagery(CANDIDATES, { maxCloudPct: 20 });
  assert.equal(best.day, '2026-09-18');
});

// ── Review regressions: the real layer, and the operator taking it back ──

import { createRecentImageryLayer } from '../layers/recentImagery/index.js';
import {
  candidate,
  settle,
  fakeCatalog,
  fakeRenderer,
  fakeThumbnails,
  fakeSiteCloud,
} from '../layers/recentImagery/testDoubles.mjs';

const AREA_BOX = { west: 85.2, south: 27.6, east: 85.4, north: 27.8 };
const OTHER_BOX = { west: -97.8, south: 30.2, east: -97.7, north: 30.3 };

function realLayer() {
  const catalog = fakeCatalog();
  const thumbnails = fakeThumbnails();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails,
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-23T12:00:00Z'),
  });
  layer.setParams({ detail: '30m' });
  layer.init({ camera: {} });
  layer.enable();
  return { layer, catalog, thumbnails };
}

function realDeps(layer, { name = 'Kathmandu', box = AREA_BOX } = {}) {
  return {
    dataManager: {
      layers: new Map([['recent-imagery', { module: layer }]]),
      isEnabled: () => true,
    },
    viewer: {},
    getArea: () => ({
      areaId: 'osm:r1',
      name,
      bbox: [box.west, box.south, box.east, box.north],
    }),
    enableLayer: async () => ({ ok: true }),
  };
}

function ownedVisibilityDeps(layer) {
  let enabled = true;
  const requestListeners = new Set();
  const settledListeners = new Set();
  const dataManager = {
    layers: new Map([['recent-imagery', { module: layer }]]),
    isEnabled: () => enabled,
    getLayerLifecycleState: () => ({
      enabled,
      lifecycleState: enabled ? 'enabled' : 'disabled',
      uncertain: false,
    }),
    subscribeVisibilityRequests(listener) {
      requestListeners.add(listener);
      return () => requestListeners.delete(listener);
    },
    subscribe(listener) {
      settledListeners.add(listener);
      return () => settledListeners.delete(listener);
    },
  };
  return {
    ...realDeps(layer),
    dataManager,
    requestOff({ settle = true } = {}) {
      const change = {
        type: 'visibility-requested',
        layerId: 'recent-imagery',
        enabled: false,
        origin: 'user',
      };
      for (const listener of requestListeners) listener(change);
      if (settle) {
        enabled = false;
        layer.disable();
        for (const listener of settledListeners)
          listener({ ...change, type: 'visibility-changed' });
      }
    },
    activeVisibilityListeners: () =>
      requestListeners.size + settledListeners.size,
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a box changed by hand mid-search is left alone, not pinned under the old name', async () => {
  const { layer, catalog } = realLayer();
  const pending = findImagery(realDeps(layer), { areaId: 'osm:r1' });
  await tick();
  assert.equal(catalog.searches.length, 1, 'searching the area box');
  layer.setBox(OTHER_BOX); // the operator picks another box
  catalog.resolveLast([candidate('S30', '2026-09-18', 3)]);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.code, 'DISPLACED');
  assert.equal(result.cancelled, true);
  assert.equal(
    layer.getSnapshot().pins.a.key,
    null,
    'nothing pinned on their box',
  );
});

test('a pin replaced by hand while it loads is not narrated as still loading', async () => {
  const { layer, catalog } = realLayer();
  const slow = {
    ...candidate('S30', '2026-09-18', 3),
    availability: 'unknown',
  };
  const other = candidate('L30', '2026-09-16', 5);
  const pending = findImagery(realDeps(layer), { areaId: 'osm:r1' });
  await tick();
  catalog.resolveLast([slow, other]);
  await tick();
  await tick();
  assert.equal(
    layer.getSnapshot().pins.a.key,
    slow.key,
    'voice pinned its choice',
  );
  layer.setAssignment('a', other.key); // the operator shows another day
  const result = await pending;
  assert.equal(result.code, 'DISPLACED');
  assert.equal(layer.getSnapshot().pins.a.key, other.key, 'their pin stays');
});

test('days the panel’s own Max cloud hides are named when nothing matches', async () => {
  const { layer, catalog } = realLayer();
  layer.setParams({ maxCloud: '10' });
  const pending = findImagery(realDeps(layer), { areaId: 'osm:r1' });
  await tick();
  catalog.resolveLast([candidate('S30', '2026-09-18', 60)]);
  const result = await pending;
  assert.equal(result.count, 0);
  assert.match(result.say, /Max cloud on the panel is 10%, which hides 1 more/);
});

test('with nobody touching the panel the real layer shows the chosen day', async () => {
  const { layer, catalog } = realLayer();
  const pending = findImagery(realDeps(layer), { areaId: 'osm:r1' });
  await tick();
  catalog.resolveLast([
    candidate('S30', '2026-09-18', 3),
    candidate('L30', '2026-09-10', 60),
  ]);
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(result.shown.date, '2026-09-18');
  assert.equal(result.shown.onMap, true);
  assert.equal(layer.getSnapshot().shown.a, 'S30:2026-09-18');
});

test('manual OFF owns a pending imagery search before its fake catalog completes', async () => {
  const { layer, catalog } = realLayer();
  const deps = ownedVisibilityDeps(layer);
  const pending = findImagery(deps, { areaId: 'osm:r1' });
  await tick();
  assert.equal(catalog.searches.length, 1);
  deps.requestOff({ settle: false });
  catalog.resolveLast([candidate('S30', '2026-09-18', 3)]);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.code, 'DISPLACED');
  assert.equal(result.cancelled, true);
  assert.equal(result.requestedEnabled, false);
  assert.equal(
    layer.getSnapshot().pins.a.key,
    null,
    'late result is not pinned',
  );
  assert.equal(result.say, undefined, 'no success narration is published');
  assert.equal(deps.activeVisibilityListeners(), 0, 'ownership watchers stop');
});

test('all sources off is reported as such, not as no imagery', async () => {
  const { layer, catalog } = realLayer();
  layer.setSources({ s2: false, hls: false, viirs: false });
  const pending = findImagery(realDeps(layer), { areaId: 'osm:r1' });
  await settle();
  assert.equal(catalog.searches.length, 0);
  const result = await pending;
  assert.equal(result.ok, false, `answered: ${result.say}`);
  assert.doesNotMatch(String(result.say ?? ''), /No imagery matches/);
  const { sources } = layer.getSnapshot();
  assert.deepEqual(
    sources,
    { s2: false, hls: false, viirs: false },
    'chips untouched',
  );
});
const BIG = { west: 10, south: 45, east: 13.5, north: 47 };

function setup(sources) {
  const { layer, catalog } = realLayer();
  layer.setSources(sources);
  return { catalog, deps: realDeps(layer, { name: 'Big', box: BIG }) };
}

test('S2-only chips over 200 km give the 10 m size refusal', async () => {
  const { catalog, deps } = setup({ s2: true, hls: false, viirs: false });
  const pending = findImagery(deps, { areaId: 'big' });
  await settle();
  assert.equal(catalog.searches.length, 0);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.code, 'TEN_METRE_TOO_LARGE');
});

test('with HLS on the same area still finds HLS (control)', async () => {
  const { catalog, deps } = setup({ s2: true, hls: true, viirs: false });
  const pending = findImagery(deps, { areaId: 'big' });
  await settle();
  catalog.resolveLast([candidate('S30', '2026-09-20', 3)]);
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(result.shown?.date, '2026-09-20');
});
test('a 10 m refusal leaves the box, the search and both pins alone', async () => {
  const { layer, catalog, thumbnails } = realLayer();
  layer.setBox(OTHER_BOX);
  const a = candidate('S30', '2026-09-20', 3);
  const b = candidate('S30', '2026-09-18', 3);
  catalog.resolveLast([a, b]);
  await settle();
  thumbnails.probeRequested('present');
  layer.setMode('ab');
  layer.setAssignment('a', a.key);
  layer.setAssignment('b', b.key);
  const searches = catalog.searches.length;

  const result = await findImagery(realDeps(layer, { name: 'Big', box: BIG }), {
    areaId: 'big',
    source: 's2',
  });
  assert.equal(result.code, 'TEN_METRE_TOO_LARGE');
  assert.equal(
    catalog.searches.length,
    searches,
    'no search for the refused area',
  );
  await settle();
  const snapshot = layer.getSnapshot();
  assert.deepEqual(snapshot.box, OTHER_BOX, 'the box stays');
  assert.equal(snapshot.pins.a.key, a.key);
  assert.equal(snapshot.pins.b.key, b.key);
  assert.equal(snapshot.mode, 'ab');
});

test('a manual 10 m tier refuses a large current view before changing the panel', async () => {
  const { layer, catalog } = realLayer();
  layer.setParams({ detail: '10m' });
  layer.viewBox = () => BIG;
  const result = await findImagery(realDeps(layer), {});
  assert.equal(result.code, 'TEN_METRE_TOO_LARGE');
  assert.equal(catalog.searches.length, 0);
  assert.equal(layer.getSnapshot().box, null);
});

test('a 10 m refusal does not turn the layer on', async () => {
  const { layer, catalog } = realLayer();
  layer.setBox(OTHER_BOX);
  catalog.resolveLast([]);
  await settle();
  layer.disable();
  const searches = catalog.searches.length;
  const deps = realDeps(layer, { name: 'Big', box: BIG });
  deps.dataManager.isEnabled = () => false;
  let enables = 0;
  deps.enableLayer = () => {
    enables++;
  };
  const result = await findImagery(deps, { areaId: 'big', source: 's2' });
  assert.equal(result.code, 'TEN_METRE_TOO_LARGE');
  assert.equal(enables, 0);
  assert.equal(catalog.searches.length, searches);
});

test('a day picked by its cloud over the box is reported by that figure', async () => {
  const measured = {
    key: 'S2:2026-09-20',
    product: 'S2',
    day: '2026-09-20',
    granules: [{ cloud: 60, timeStart: '2026-09-20T10:00:00Z' }],
    cloud: { min: 60, max: 60 },
    siteCloud: { cloudPct: 8, snowPct: 0 },
    timeRange: { start: '2026-09-20T10:00:00Z', end: '2026-09-20T10:01:00Z' },
    availability: 'present',
    coverage: 'full',
  };
  const { value } = deps(fakeLayer({ candidates: [measured] }));
  const result = await findImagery(value, { maxCloudPct: 20 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.shown.date, '2026-09-20');
  assert.equal(result.shown.cloudPct, 8);
  assert.match(result.say, /, 8% cloud here$/);
});

test('find_imagery answers the same before and after the look-back settles', async () => {
  const { layer, catalog } = realLayer();
  const first = findImagery(realDeps(layer), {
    areaId: 'osm:r1',
    maxCloudPct: 20,
  });
  await tick();
  catalog.resolveLast([candidate('S30', '2026-09-20', 43)]);
  const before = await first;
  // The look-back finds a clear day 45 days back.
  catalog.searches.at(-1).resolve({
    candidates: [candidate('S30', '2026-08-09', 5)],
    truncated: false,
    errors: [],
  });
  await settle();
  const after = await findImagery(realDeps(layer), {
    areaId: 'osm:r1',
    maxCloudPct: 20,
  });
  assert.equal(after.count, before.count);
  assert.equal(after.shown, null);
});

test('voice picks a 10 m day by the cloud over the area once it is measured', async () => {
  const catalog = fakeCatalog();
  const siteCloud = fakeSiteCloud();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    siteCloud,
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-23T12:00:00Z'),
  });
  layer.setParams({ detail: '10m' });
  layer.init({ camera: {} });
  layer.enable();
  const pending = findImagery(realDeps(layer), {
    areaId: 'osm:r1',
    maxCloud: 20,
  });
  await tick();
  catalog.resolveLast([
    candidate('S2', '2026-09-20', 5),
    candidate('S2', '2026-09-15', 5),
  ]);
  for (let i = 0; i < 5; i += 1) await tick();
  siteCloud.answer('S2:2026-09-20', { cloudPct: 85 });
  siteCloud.answer('S2:2026-09-15', { cloudPct: 2 });
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(result.shown.date, '2026-09-15');
  assert.equal(layer.getSnapshot().shown.a, 'S2:2026-09-15');
});

test('beforeDate pins the earlier day in A and the after day in B, side by side', async () => {
  const layer = fakeLayer();
  const result = await findImagery(deps(layer).value, {
    dateRange: { from: '2026-09-15', to: '2026-09-23' },
    beforeDate: '2026-09-14',
  });
  assert.equal(result.ok, true);
  assert.equal(result.shown.date, '2026-09-18');
  assert.equal(result.shown.onMap, true);
  assert.equal(result.before.date, '2026-09-10');
  assert.equal(result.before.onMap, true);
  assert.equal(result.before.cloudPct, 3);
  assert.match(
    result.say,
    /^Before: .*2026-09-10.*after: .*2026-09-18.*side by side$/,
  );
  assert.equal(result.sideBySide, true);
  assert.deepEqual(
    layer.calls.filter((c) => c[0] === 'setMode' || c[0] === 'setAssignment'),
    [
      ['setMode', 'image'],
      ['setMode', 'ab'],
      ['setAssignment', 'a', 'S30:2026-09-10'],
      ['setAssignment', 'b', 'S30:2026-09-18'],
    ],
  );
});

test('the before day is always earlier than the after day', async () => {
  // beforeDate is after the after day: only earlier days qualify.
  const result = await findImagery(deps(fakeLayer()).value, {
    dateRange: { from: '2026-09-10', to: '2026-09-23' },
    beforeDate: '2026-09-23',
  });
  assert.equal(result.shown.date, '2026-09-18');
  assert.equal(result.before.date, '2026-09-10');
});

test('with no earlier day the after day shows alone and the answer says so', async () => {
  const layer = fakeLayer();
  const result = await findImagery(deps(layer).value, {
    beforeDate: '2026-08-31',
  });
  assert.equal(result.ok, true);
  assert.equal(result.shown.date, '2026-09-18');
  assert.equal(result.before, null);
  assert.match(
    result.say,
    /no day earlier than it up to 2026-08-31 matches in the last 30 days, so it shows alone/,
  );
  assert.equal(
    layer.calls.some((c) => c[0] === 'setMode' && c[1] === 'ab'),
    false,
  );
  assert.deepEqual(layer.calls.at(-1), [
    'setAssignment',
    'a',
    'S30:2026-09-18',
  ]);
});

test('a bad beforeDate is refused before anything changes', async () => {
  for (const beforeDate of ['last week', 'November 5', '2026-9-1']) {
    const layer = fakeLayer();
    const result = await findImagery(deps(layer).value, { beforeDate });
    assert.equal(result.code, 'BAD_VALUE', beforeDate);
    assert.deepEqual(layer.calls, []);
  }
});

test('the real layer shows before and after in its A/B swipe', async () => {
  const { layer, catalog } = realLayer();
  const pending = findImagery(realDeps(layer), {
    areaId: 'osm:r1',
    dateRange: { from: '2026-09-15', to: '2026-09-23' },
    beforeDate: '2026-09-14',
  });
  await tick();
  catalog.resolveLast([
    candidate('S30', '2026-09-18', 3),
    candidate('L30', '2026-09-10', 4),
  ]);
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(result.before.date, '2026-09-10');
  assert.equal(result.shown.date, '2026-09-18');
  const snapshot = layer.getSnapshot();
  assert.equal(snapshot.mode, 'ab');
  assert.match(snapshot.pins.a.key, /^L30:2026-09-10/);
  assert.equal(snapshot.shown.a, snapshot.pins.a.key);
  assert.equal(snapshot.shown.b, 'S30:2026-09-18');
  assert.equal(snapshot.shown.swipe, 'ab');
  assert.equal(snapshot.comparison.active, true);
  assert.equal(result.sideBySide, true);
});

test('two days pinned without a swipe are not called side by side', async () => {
  const result = await findImagery(
    deps(fakeLayer({ comparison: false })).value,
    {
      dateRange: { from: '2026-09-15', to: '2026-09-23' },
      beforeDate: '2026-09-14',
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.before.date, '2026-09-10');
  assert.equal(result.sideBySide, false);
  assert.doesNotMatch(result.say, /side by side/);
  assert.match(
    result.say,
    /both are pinned, but the swipe is not showing \(Esri map unavailable · no swipe\)$/,
  );
});

test('a pick that is itself the only day before beforeDate shows alone, said as such', async () => {
  const result = await findImagery(
    deps(fakeLayer({ candidates: [hls('2026-09-10', 3)] })).value,
    { beforeDate: '2026-09-14' },
  );
  assert.equal(result.shown.date, '2026-09-10');
  assert.equal(result.before, null);
  assert.match(result.say, /no day earlier than it up to 2026-09-14/);
});

test('a swipe still starting when the wait ends is said to be loading, not refused', async (t) => {
  // The fixture's 5 ms answers and the 8 s drape wait run on mocked time.
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const layer = fakeLayer({ comparison: 'pending' });
  let settled = false;
  const pending = findImagery(deps(layer).value, {
    dateRange: { from: '2026-09-15', to: '2026-09-23' },
    beforeDate: '2026-09-14',
  }).finally(() => (settled = true));
  // A millisecond at a time until both days are pinned: the drape wait starts.
  const pinned = () =>
    layer.calls.some(
      ([name, slot]) => name === 'setAssignment' && slot === 'b',
    );
  for (;;) {
    await turns();
    if (pinned()) break;
    t.mock.timers.tick(1);
  }
  const drapeStart = Date.now();
  t.mock.timers.tick(drapeStart + 7_999 - Date.now());
  await turns();
  assert.equal(settled, false, 'still waiting a millisecond before 8 s');
  t.mock.timers.tick(1);
  await turns();
  assert.equal(settled, true, 'answered at 8 s');
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(result.sideBySide, false);
  assert.match(result.say, /the swipe is still loading$/);
});

test('a rejected after pin puts A and the mode back as they were', async () => {
  const layer = fakeLayer({ rejectKeys: ['S30:2026-09-18'] });
  const result = await findImagery(deps(layer).value, {
    dateRange: { from: '2026-09-15', to: '2026-09-23' },
    beforeDate: '2026-09-14',
  });
  assert.equal(result.code, 'PIN_REJECTED');
  const snapshot = layer.getSnapshot();
  assert.equal(snapshot.pins.a.key, null);
  assert.equal(snapshot.mode, 'image');
});

test("the card names each day's source when before and after differ", () => {
  const result = {
    ok: true,
    action: 'find_imagery',
    count: 2,
    total: 2,
    shown: {
      date: '2026-09-18',
      source: 'Sentinel-2 · 10 m',
      cloudPct: 3,
      onMap: true,
    },
    before: {
      date: '2026-09-10',
      source: 'Landsat 8/9',
      cloudPct: 4,
      onMap: true,
    },
    sideBySide: true,
    say: '',
    display: { window: 'the catalog covers the last 30 days' },
  };
  assert.equal(
    presentResult('find_imagery', result).display.title,
    'Landsat 8/9 · 2026-09-10 → Sentinel-2 · 10 m · 2026-09-18',
  );
  const same = {
    ...result,
    before: { ...result.before, source: 'Sentinel-2 · 10 m' },
  };
  assert.equal(
    presentResult('find_imagery', same).display.title,
    'Sentinel-2 · 10 m · 2026-09-10 → 2026-09-18',
  );
});

test("an hour's flight around a place is too wide to search, and says so", async () => {
  const reach = { place: 'Arusha', lat: -3.4, lon: 36.7, minutes: 60 };
  const area = createAreaStore().put({
    geometry: reachPolygons({ ...reach, by: 'jetliner' }),
    name: '1 h by jetliner from Arusha',
    source: 'flight-time',
    approximate: true,
  });
  const layer = fakeLayer({ refuse: 'Box is 1,700 km wide · limit 1,000 km' });
  const { value } = deps(layer, { area });
  const result = await findImagery(value, { areaId: area.areaId });
  assert.equal(result.code, 'BOX_REFUSED');
  assert.match(result.error, /pick a smaller area/);
  assert.ok(!layer.calls.some(([name]) => name === 'setAssignment'));
});
