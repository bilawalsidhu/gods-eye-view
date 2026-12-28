// find_imagery's `kind` and `show`: switch what is open, or search in another
// kind, with a synthetic second kind and presets an app registers.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { findImagery } from './imageryActions.js';
import { presentResult } from './resultDisplay.js';
import { createRecentImageryLayer } from '../layers/recentImagery/index.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from '../layers/recentImagery/extensions.js';
import {
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  settle,
} from '../layers/recentImagery/testDoubles.mjs';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';

afterEach(() => resetRecentImageryExtensionsForTests());

const QBOX = { west: -9780000, south: 3020000, east: -9770000, north: 3030000 };
const HERE = { lat: 29, lon: -88 };
const NOW = '2026-09-21T15:00:00Z';
const NOTES = 'Notes.';

const product = (letter, name, source) => ({
  label: `${letter}1 TEST`,
  name,
  source,
  sensor: 'Test sensor',
  resolutionM: 30,
  gibsLayer: 'TEST_LAYER',
  maxLevel: 12,
  format: 'png',
  cmrCollection: `C-${letter}`,
  kind: 'test',
  cloud: false,
  linkLetter: letter,
  credit: 'Test credit',
});
const grey = { type: 'channels', expr: { grey: 'r' } };
const RAMP = [
  [-1, '#000000'],
  [1, '#ffffff'],
];
const DISPLAYS = [
  {
    id: 'true',
    label: 'True colour',
    kinds: ['optical'],
    products: ['S2', 'S30', 'L30'],
    notes: NOTES,
    default: true,
    recipe: { type: 'tile' },
  },
  {
    id: 'ndvi',
    label: 'Plant index',
    kinds: ['optical'],
    products: ['S2'],
    notes: NOTES,
    unavailable: 'The plant index needs a Sentinel-2 10 m day.',
    unavailableHint: 'needs Sentinel-2',
    recipe: { type: 'bands', op: 'nd', bands: ['nir', 'red'], ramp: RAMP },
  },
  {
    id: 'ycol',
    label: 'Y colour',
    kinds: ['test'],
    products: ['Y1'],
    notes: NOTES,
    default: true,
    recipe: { type: 'tile' },
  },
  {
    id: 'vv',
    label: 'VV',
    kinds: ['test'],
    products: ['X1'],
    notes: NOTES,
    unavailable: 'VV needs an X1 day.',
    recipe: grey,
  },
];

const bare = (key, day) => ({ ...candidate(key, day), cloud: null });
const OPTICAL = [
  candidate('L30', '2026-09-20', 4),
  candidate('S2', '2026-09-18', 10),
];
const TEST_DAYS = [bare('Y1', '2026-09-20'), bare('X1', '2026-09-18')];

async function fixture({
  register = true,
  displays = DISPLAYS,
  optical = OPTICAL,
  test: testDays = TEST_DAYS,
} = {}) {
  if (register)
    registerRecentImageryExtensions({
      products: {
        X1: product('X', 'Test one', 'xone'),
        Y1: product('Y', 'Test two', 'ytwo'),
      },
      kindLabels: { test: 'Test kind' },
      displays,
    });
  const catalog = fakeCatalog();
  const renderer = fakeRenderer();
  const published = [];
  const layer = createRecentImageryLayer({
    catalog,
    renderer,
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date(NOW),
  });
  const viewer = { camera: {} };
  bindFakeCesiumCamera(viewer, {});
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(fakeController());
  layer.attachDataManager({
    adoptLayerParams: (_id, params) => published.push(params),
  });
  layer.enable();
  layer.setParams(QBOX);
  const requests = [];
  const answer = async () => {
    for (const search of catalog.searches.splice(0)) {
      requests.push(search.request);
      search.resolve({
        candidates: search.request.products?.includes('X1')
          ? testDays
          : optical,
        errors: [],
        s2Cutoff: null,
      });
    }
    await settle();
  };
  await answer();
  requests.length = 0;
  published.length = 0;
  const deps = {
    dataManager: {
      layers: new Map([['recent-imagery', { module: layer }]]),
      isEnabled: () => true,
    },
    viewer,
    getArea: () => null,
    enableLayer: async () => ({ ok: true }),
    now: () => Date.parse(NOW),
  };
  /** Runs a call, answering every catalog search it makes. */
  const run = async (args, whileOpen) => {
    let done = false;
    const pending = findImagery(deps, args).finally(() => {
      done = true;
    });
    whileOpen?.();
    while (!done) {
      await answer();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return pending;
  };
  return {
    layer,
    renderer,
    requests,
    published,
    run,
    snap: () => layer.getSnapshot(),
  };
}

const boxOf = ({ west, south, east, north }) => [west, south, east, north];

test('without the new arguments a search is optical and says nothing of kinds or presets', async () => {
  const f = await fixture({ register: false });
  const result = await f.run({ center: HERE });
  assert.deepEqual(result, {
    ok: true,
    action: 'find_imagery',
    count: 2,
    total: 2,
    shown: {
      date: '2026-09-18',
      source: 'Sentinel-2 L2A · 10 m',
      resolutionM: 10,
      cloudPct: 10,
      onMap: true,
    },
    area: 'the spot under the pointer',
    say: 'Sentinel-2 L2A · 10 m from 2026-09-18, 10% cloud',
    display: {
      acquired: '2026-09-18T17:12:00Z',
      window: 'the catalog covers the last 30 days',
      label: f.snap().pins.a.label,
    },
  });
});

test('a kind alone switches what is open and keeps the box', async () => {
  const f = await fixture();
  const box = boxOf(f.snap().box);
  const result = await f.run({ kind: 'TEST KIND' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.kind, { id: 'test', label: 'Test kind' });
  assert.deepEqual(result.show, { id: 'ycol', label: 'Y colour' });
  assert.equal(result.shown.date, '2026-09-20');
  assert.equal(result.shown.cloudPct, null);
  assert.equal(result.shown.onMap, true);
  assert.equal(
    result.say,
    'Test two from 2026-09-20 (Test kind, Y colour)',
    'no cloud figure is made up',
  );
  assert.equal(f.snap().kind, 'test');
  assert.deepEqual(boxOf(f.snap().box), box);
  assert.ok(f.published.some((params) => params.kind === 'test'));
  // The card has no count to show for a switch.
  const { lines } = presentResult('find_imagery', result).display;
  assert.ok(!lines.some((line) => /acquisitions/.test(line)), lines.join('|'));

  const back = await f.run({ kind: 'optical' });
  assert.equal(back.kind.id, 'optical');
  assert.equal(f.snap().kind, 'optical');
  assert.deepEqual(boxOf(f.snap().box), box);
});

test('a kind alone searches the view when the open box is somewhere else', async () => {
  const f = await fixture();
  const away = { west: 30.4, south: 50.4, east: 30.6, north: 50.5 };
  f.layer.viewBox = () => away;
  const result = await f.run({ kind: 'test' });
  assert.equal(result.ok, true);
  assert.equal(result.kind.id, 'test');
  assert.deepEqual(boxOf(f.snap().box), boxOf(away));
  assert.equal(result.total, 2);
  // Part of the box still in view: it is the one meant.
  f.layer.viewBox = () => ({ ...away, west: 30.5, east: 31 });
  const back = await f.run({ kind: 'optical' });
  assert.equal(back.kind.id, 'optical');
  assert.deepEqual(boxOf(f.snap().box), boxOf(away));
});

test('a preset alone changes the open day without a search or a new pin', async () => {
  const f = await fixture();
  f.layer.setAssignment('a', 'S2:2026-09-18');
  f.published.length = 0;
  const result = await f.run({ show: 'plant INDEX' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.show, { id: 'ndvi', label: 'Plant index' });
  assert.equal(
    result.say,
    'Sentinel-2 L2A · 10 m from 2026-09-18, 10% cloud (Optical, Plant index)',
  );
  assert.equal(f.requests.length, 0);
  assert.equal(f.snap().show, 'ndvi');
  assert.equal(f.snap().pins.a.key, 'S2:2026-09-18');
  assert.equal(f.renderer.getOwned().a.display.id, 'ndvi');
  assert.deepEqual(f.published, [{ show: 'ndvi' }]);
});

test('a preset the day on the map cannot make answers the reason and changes nothing', async () => {
  const f = await fixture();
  f.layer.setAssignment('a', 'L30:2026-09-20');
  f.published.length = 0;
  const result = await f.run({ show: 'ndvi' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'SHOW_UNAVAILABLE');
  assert.equal(result.reason, 'needs Sentinel-2');
  assert.equal(
    result.error,
    'The 2026-09-20 day cannot show Plant index: needs Sentinel-2.',
  );
  assert.equal(result.show.id, 'true', 'what shows now');
  assert.equal(f.snap().show, '');
  assert.deepEqual(f.published, []);
});

test('a preset of another kind switches to the kind that owns it, on a day that can make it', async () => {
  const f = await fixture();
  const result = await f.run({ show: 'VV' });
  assert.equal(result.ok, true);
  assert.equal(result.kind.id, 'test');
  assert.equal(result.show.id, 'vv');
  assert.equal(result.shown.date, '2026-09-18', 'the newest day is not X1');
  assert.equal(f.snap().pins.a.key, 'X1:2026-09-18');
  assert.equal(f.snap().show, 'vv');
});

test('a switch keeps the day pinned in the other kind, and refuses a preset it cannot make', async () => {
  const f = await fixture();
  f.layer.setKind('test');
  await f.run({ kind: 'test' });
  f.layer.setAssignment('a', 'Y1:2026-09-20');
  f.layer.setKind('optical');
  await f.run({ kind: 'optical' });
  const result = await f.run({ show: 'vv' });
  assert.equal(result.code, 'SHOW_UNAVAILABLE');
  assert.equal(result.reason, 'VV needs an X1 day');
  assert.equal(result.kind.id, 'optical');
  assert.equal(f.snap().kind, 'optical', 'back to the kind it was');
  f.layer.setKind('test');
  assert.equal(f.snap().pins.a.key, 'Y1:2026-09-20');
  assert.equal(f.snap().show, '', "the other kind's preset is as it was");
});

test('a pin kept from another box gives way to a day of this one', async () => {
  const f = await fixture();
  f.layer.setKind('test');
  f.layer.setParams({ a: 'X1:2026-09-10' });
  f.layer.setKind('optical');
  const result = await f.run({ kind: 'test' });
  assert.equal(result.ok, true);
  assert.equal(result.shown.date, '2026-09-20');
  assert.equal(result.shown.onMap, true);
});

test('a pin the search answer drops is not taken for a hand change', async () => {
  const f = await fixture();
  f.layer.setParams({ a: 'S2:2026-09-10' });
  const optical = await f.run({ center: HERE });
  assert.equal(optical.ok, true, optical.error);
  f.layer.setKind('test');
  f.layer.setParams({ a: 'X1:2026-09-10' });
  f.layer.setKind('optical');
  const other = await f.run({ center: { lat: 29.5, lon: -88 }, kind: 'test' });
  assert.equal(other.ok, true, other.error);
  // Taking a listed pin off is one.
  f.layer.setAssignment('a', 'Y1:2026-09-20');
  const off = await f.run({ center: HERE, kind: 'test' }, () =>
    f.layer.setAssignment('a', null),
  );
  assert.equal(off.code, 'DISPLACED');
});

test('a place with a kind searches in that kind, with no cloud claimed', async () => {
  const f = await fixture();
  const result = await f.run({ center: HERE, kind: 'test', maxCloudPct: 10 });
  assert.equal(result.ok, true);
  assert.ok(f.requests.length > 0);
  assert.ok(f.requests.at(-1).products.includes('X1'));
  assert.equal(f.snap().kind, 'test');
  assert.equal(f.snap().pins.a.key, 'Y1:2026-09-20');
  assert.equal(result.count, 2);
  assert.equal(result.shown.cloudPct, null);
  assert.equal(
    result.say,
    'Test two from 2026-09-20 (Test kind, Y colour) — these days carry no cloud figure, so the cloud limit was not applied',
  );
});

test('no day of a kind without cloud figures is not blamed on cloud', async () => {
  const f = await fixture({ test: [] });
  const result = await f.run({ center: HERE, kind: 'test', maxCloudPct: 10 });
  assert.equal(result.count, 0);
  assert.equal(result.kind.id, 'test');
  assert.doesNotMatch(result.say, /% cloud/);
});

test('an optical source does not go with another kind', async () => {
  const f = await fixture();
  const result = await f.run({ center: HERE, kind: 'test', source: 's2' });
  assert.equal(result.code, 'BAD_VALUE');
  assert.equal(result.field, 'source');
  assert.equal(f.snap().kind, 'optical');
});

test('optical sources being off does not stop another kind', async () => {
  const f = await fixture();
  f.layer.setSources({ s2: false, hls: false, viirs: false });
  const off = await f.run({ center: HERE });
  assert.equal(off.code, 'SOURCES_OFF');
  const result = await f.run({ center: HERE, kind: 'test' });
  assert.equal(result.ok, true);
});

test('a search with a preset picks the best day that can make it', async () => {
  const f = await fixture({
    optical: [
      candidate('L30', '2026-09-20', 1),
      candidate('S2', '2026-09-12', 70),
    ],
  });
  const result = await f.run({ center: HERE, show: 'ndvi' });
  assert.equal(result.ok, true);
  assert.equal(result.shown.date, '2026-09-12');
  assert.equal(result.count, 1);
  assert.deepEqual(result.kind, { id: 'optical', label: 'Optical' });
  assert.equal(result.show.id, 'ndvi');
});

test('a search with no day for the preset says why and opens the best day without it', async () => {
  const f = await fixture({ optical: [candidate('L30', '2026-09-20', 1)] });
  const result = await f.run({ center: HERE, show: 'ndvi' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'SHOW_UNAVAILABLE');
  assert.equal(
    result.error,
    'No Optical day found here can show Plant index: needs Sentinel-2. The best day, 2026-09-20, is open without it.',
  );
  assert.equal(f.snap().show, '');
  assert.equal(f.snap().pins.a.key, 'L30:2026-09-20');
});

test('an unknown kind or preset lists what there is and changes nothing', async () => {
  const f = await fixture();
  const kind = await f.run({ kind: 'sonar' });
  assert.equal(kind.code, 'BAD_VALUE');
  assert.equal(kind.field, 'kind');
  assert.deepEqual(kind.allowed, ['optical', 'test']);
  assert.match(kind.error, /Optical, Test kind/);
  const show = await f.run({ show: 'sepia' });
  assert.equal(show.field, 'show');
  assert.deepEqual(show.allowed, ['true', 'ndvi', 'ycol', 'vv']);
  // Named with a kind that does not have it: that kind's own list.
  const other = await f.run({ kind: 'optical', show: 'vv' });
  assert.deepEqual(other.allowed, ['true', 'ndvi']);
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.published, []);
});

test('with nothing registered only Optical exists, and no preset', async () => {
  const f = await fixture({ register: false });
  const kind = await f.run({ kind: 'radar' });
  assert.deepEqual(kind.allowed, ['optical']);
  const show = await f.run({ show: 'ndvi' });
  assert.deepEqual(show.allowed, []);
  assert.equal(show.error, 'There are no display presets here.');
  const optical = await f.run({ kind: 'optical' });
  assert.equal(optical.ok, true);
  assert.deepEqual(optical.kind, { id: 'optical', label: 'Optical' });
  assert.equal('show' in optical, false);
});

test('a preset two other kinds share asks which kind', async () => {
  registerRecentImageryExtensions({
    products: {
      X1: product('X', 'Test one', 'xone'),
      Y1: { ...product('Y', 'Test two', 'ytwo'), kind: 'other' },
    },
    displays: [
      {
        id: 'grey',
        label: 'Grey',
        kinds: ['test', 'other'],
        products: ['X1', 'Y1'],
        notes: NOTES,
        recipe: grey,
      },
    ],
  });
  const f = await fixture({ register: false });
  const result = await f.run({ show: 'grey' });
  assert.equal(result.field, 'kind');
  assert.deepEqual(result.allowed, ['test', 'other']);
  assert.equal(f.snap().kind, 'optical');
});

test('a refused box puts the kind, the preset and the mode back', async () => {
  const f = await fixture();
  f.layer.setAssignment('a', 'S2:2026-09-18');
  f.layer.setShow('ndvi');
  f.layer.setMode('basemap');
  f.layer.boxFromPinAt = () => false;
  const result = await f.run({ center: HERE, kind: 'test', show: 'vv' });
  assert.equal(result.code, 'BOX_REFUSED');
  const after = f.snap();
  assert.equal(after.kind, 'optical');
  assert.equal(after.show, 'ndvi');
  assert.equal(after.mode, 'basemap');
  assert.equal(after.pins.a.key, 'S2:2026-09-18');
  assert.equal(f.layer.getKindStashes().test.show, '');
});

test('in A / B the answer names both days, and the preset of the one that cannot', async () => {
  const f = await fixture();
  f.layer.setAssignment('a', 'S2:2026-09-18');
  f.layer.setMode('ab');
  f.layer.setAssignment('b', 'L30:2026-09-20');
  const result = await f.run({ show: 'ndvi' });
  assert.equal(result.ok, true);
  assert.equal(result.shown.date, '2026-09-18');
  assert.deepEqual(result.beside, {
    date: '2026-09-20',
    show: { id: 'true', label: 'True colour' },
  });
  assert.match(result.say, /beside 2026-09-20 in True colour/);
  assert.equal(f.snap().mode, 'ab');
});

test('a preset picked by hand during the switch ends the request', async () => {
  const f = await fixture();
  const result = await f.run({ kind: 'test' }, () => f.layer.setShow('vv'));
  assert.equal(result.code, 'DISPLACED');
  assert.equal(f.snap().show, 'vv');
});
