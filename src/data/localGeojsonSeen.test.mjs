// The records a local GeoJSON layer keeps for the Inspector's remembered rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localGeoJsonServices } from '../app/localGeojsonServices.js';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';
import { createLocalGeoJsonLayer as createLayer } from './localGeojsonCore.js';
import { rememberedRows, viewMeasure } from '../ui/stores/entityCard.js';

const point = (id, name, lon, lat) => ({
  type: 'Feature',
  id,
  properties: { name },
  geometry: { type: 'Point', coordinates: [lon, lat] },
});

const FEATURES = [
  point('north', 'North Dam', 0.2, 0.6),
  point('east', 'East Dam', 1.4, 0.1),
  point('far', 'Far Dam', 3, 3),
  // Two points under one id: one record, measured to its nearest part.
  point('twin', 'Twin Dam', -0.5, -0.5),
  point('twin', 'Twin Dam', -2, 0.3),
  {
    type: 'Feature',
    id: 'outline',
    properties: { name: 'Outline Dam' },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [-1.3, 0.8],
          [-1.1, 0.8],
          [-1.1, 1],
          [-1.3, 0.8],
        ],
      ],
    },
  },
  {
    type: 'Feature',
    id: 'crest',
    properties: { name: 'Crest Dam' },
    geometry: {
      type: 'LineString',
      coordinates: [
        [1.2, -1.4],
        [1.6, -0.9],
        [2.1, -0.6],
      ],
    },
  },
];

const WHERE = {
  center: { lat: 0, lon: 0 },
  rect: { west: -1, east: 1, south: -1, north: 1 },
  corners: null,
  heightM: 300_000,
  eye: { lat: 0, lon: 0 },
};

/** An enabled layer over `features`, and a count of its record builds. */
async function seenLayer(t, features = FEATURES) {
  const originalWindow = globalThis.window;
  globalThis.window = { dispatchEvent() {} };
  const viewer = {};
  const fake = bindFakeGroundRenderer(viewer, {
    eye: { lon: 0, lat: 0, height: 300_000 },
  });
  const layer = createLayer(
    {
      id: 'local-dams',
      name: 'Dams',
      loadFeatures: async () => features,
      color: '#0088ff',
      overlayHost: { setVisible() {}, setEntries() {}, clearSource() {} },
      inputFor: () => ({ onClick: () => () => {} }),
    },
    {
      ...localGeoJsonServices,
      overlayHost: { setVisible() {}, setEntries() {}, clearSource() {} },
    },
  );
  const builds = { count: 0 };
  const build = layer.getAnalystRecords;
  layer.getAnalystRecords = (...args) => {
    builds.count += 1;
    return build(...args);
  };
  t.after(() => {
    layer.destroy(viewer);
    fake.unbind();
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });
  await layer.enable(viewer);
  return { layer, viewer, builds };
}

/** Rows as a layer with only `listsSeen` gives them: records built per call. */
const builtEachCall = (layer) => ({
  listsSeen: true,
  getAnalystRecords: (maxCount) => layer.getAnalystRecords(maxCount),
});

/** The remembered rows of `module`, with and without a view to measure from. */
function rowsOf(module, { listed = [], skip = '' } = {}) {
  return [null, viewMeasure(WHERE, false)].map((measure) =>
    rememberedRows(
      module,
      'local-dams',
      WHERE.center,
      listed,
      5,
      skip,
      measure,
    ),
  );
}

test('kept records give the same remembered rows as records built per call', async (t) => {
  const { layer, viewer } = await seenLayer(t);
  const same = (label, options) =>
    assert.deepEqual(
      rowsOf(layer, options),
      rowsOf(builtEachCall(layer), options),
      label,
    );
  assert.ok(rowsOf(layer)[0].length > 0, 'the layer has rows to compare');
  same('as loaded');
  same('one listed and one selected', {
    listed: [{ key: 'local-dams:North Dam' }],
    skip: 'local-dams:Twin Dam',
  });

  await layer.replaceFeatures(viewer, [
    point('south', 'South Dam', 0.1, -0.3),
    ...FEATURES.filter(({ id }) => id !== 'north'),
  ]);
  same('after the data is replaced');
  assert.ok(
    rowsOf(layer)[0].some((row) => row.title === 'South Dam'),
    'the new feature is listed',
  );
  assert.ok(
    !rowsOf(layer)[0].some((row) => row.title === 'North Dam'),
    'the removed feature is gone',
  );

  layer.disable(viewer);
  assert.deepEqual(rowsOf(layer), [[], []], 'nothing while disabled');
  assert.deepEqual(rowsOf(layer), rowsOf(builtEachCall(layer)));
  await layer.enable(viewer);
  same('after disable and enable');
});

test('kept records are built once until the data changes', async (t) => {
  const { layer, viewer, builds } = await seenLayer(t);
  const first = layer.getSeenRecords();
  assert.equal(builds.count, 1);
  assert.equal(first.length, layer.getStats().count);
  assert.ok(Object.isFrozen(first), 'callers cannot change the kept list');
  for (let i = 0; i < 5; i++) rowsOf(layer);
  assert.equal(layer.getSeenRecords(), first);
  assert.equal(builds.count, 1, 'camera moves reuse the kept records');

  await layer.replaceFeatures(viewer, FEATURES.slice(1));
  const replaced = layer.getSeenRecords();
  assert.equal(builds.count, 2, 'a replacement builds them again');
  assert.notEqual(replaced, first);
  assert.equal(replaced.length, layer.getStats().count);
  layer.getSeenRecords();
  assert.equal(builds.count, 2);
});

test('kept records are dropped on disable and rebuilt on enable', async (t) => {
  const { layer, viewer, builds } = await seenLayer(t);
  const first = layer.getSeenRecords();
  assert.equal(builds.count, 1);

  layer.disable(viewer);
  assert.deepEqual(layer.getSeenRecords(), []);
  assert.equal(builds.count, 1, 'a disabled layer builds nothing');

  await layer.enable(viewer);
  const again = layer.getSeenRecords();
  assert.equal(builds.count, 2, 'enable builds them from the new sets');
  assert.notEqual(again, first, 'the list from before disable was let go');
  assert.deepEqual(again, first);
});
