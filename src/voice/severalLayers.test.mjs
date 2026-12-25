import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { DataLayerManager } from '../testSupport/dataLayerManager.mjs';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import {
  fakeVoiceViewer,
  installVoiceWindow,
} from '../testSupport/voiceRunnerFakes.mjs';
import { validateValue } from '../tools/schema.js';
import { GEV_REALTIME_TOOLS } from '../../server/providers/openai/tools.js';
import { createGevActionRunner } from './gevActions.js';
import { isRadioLayerCall } from './layerSummary.js';

installVoiceWindow();
const LAYERS = ['flights', 'radio', 'earthquakes', 'satellites'];
const ACTION = 'set_layer_visibility';

function fixture({ stuck = [], styleManager = {} } = {}) {
  const dataManager = new DataLayerManager({});
  managers.push(dataManager);
  for (const id of LAYERS)
    dataManager.register({
      id,
      name: id.toUpperCase(),
      updateInterval: -1,
      async init() {},
      async enable() {},
      async disable() {
        if (stuck.includes(id)) throw new Error('stuck');
      },
      async update() {},
    });
  const viewer = fakeVoiceViewer();
  bindFakeCesiumCamera(viewer);
  const run = createGevActionRunner({ viewer, styleManager, dataManager });
  const on = () => LAYERS.filter((id) => dataManager.isEnabled(id));
  return { dataManager, run, on };
}
// A layer left on keeps its timers, which would hold the process open.
const managers = [];
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.destroyAll();
});
const ids = (rows) => rows.map((row) => row.layerId).sort();

test('one call turns several layers on, then off', async () => {
  const { run, on } = fixture();
  await run(ACTION, { layerId: 'flights', enabled: true });
  const result = await run(ACTION, {
    layerIds: ['flights', 'earthquakes', 'satellites'],
    enabled: true,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(ids(result.changed), ['earthquakes', 'satellites']);
  assert.deepEqual(ids(result.unchanged), ['flights']);
  assert.deepEqual(on(), ['flights', 'earthquakes', 'satellites']);
  await run(ACTION, { layerIds: ['flights', 'satellites'], enabled: false });
  assert.deepEqual(on(), ['earthquakes']);
});

test('a list with a failed or unknown layer is not a success and names it', async () => {
  const { run, on } = fixture({ stuck: ['radio'] });
  await run(ACTION, { layerIds: ['flights', 'radio'], enabled: true });
  const result = await run(ACTION, {
    layerIds: ['flights', 'radio', 'no-such-layer'],
    enabled: false,
  });
  assert.equal(result.ok, false);
  assert.equal(result.partial, true);
  assert.deepEqual(ids(result.changed), ['flights']);
  assert.deepEqual(ids(result.failed), ['no-such-layer', 'radio']);
  assert.match(result.error, /no-such-layer: Unknown data layer/);
  assert.match(result.say, /Couldn't turn off/);
  assert.ok(!on().includes('flights'));
});

test('"all" turns everything off through the Clear all layers command', async () => {
  let clears = 0;
  const styleManager = {};
  const { dataManager, run, on } = fixture({ styleManager });
  styleManager.clearSelectedLayers = () => {
    clears += 1;
    return dataManager.clearSelectedLayers({ origin: 'user' });
  };
  await run(ACTION, { layerIds: LAYERS, enabled: true });
  assert.equal(on().length, 4);
  const result = await run(ACTION, { layerIds: ['all'], enabled: false });
  assert.equal(clears, 1);
  assert.equal(result.ok, true);
  assert.deepEqual(ids(result.changed), [...LAYERS].sort());
  assert.deepEqual(on(), []);
});

test('"all" reports a layer that did not turn off', async () => {
  const { run } = fixture({ stuck: ['radio'] });
  await run(ACTION, { layerIds: ['flights', 'radio'], enabled: true });
  const result = await run(ACTION, { layerIds: ['all'], enabled: false });
  assert.equal(result.ok, false);
  assert.deepEqual(ids(result.changed), ['flights']);
  assert.deepEqual(ids(result.failed), ['radio']);
});

test('"all" reports a clear that failed whole, and never turns layers on', async () => {
  const failed = fixture({
    styleManager: {
      clearSelectedLayers: async () => ({
        items: [],
        clearedIds: [],
        error: new Error('broken'),
      }),
    },
  });
  const result = await failed.run(ACTION, {
    layerIds: ['all'],
    enabled: false,
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'broken');
  const { run, on } = fixture();
  assert.equal(
    (await run(ACTION, { layerIds: ['all'], enabled: true })).ok,
    false,
  );
  assert.deepEqual(on(), []);
});

test('a call from an older turn clears nothing', async () => {
  const { run, on } = fixture();
  await run(ACTION, { layerId: 'flights', enabled: true });
  const result = await run(
    ACTION,
    { layerIds: ['all'], enabled: false },
    { isCurrent: () => false },
  );
  assert.equal(result.cancelled, true);
  assert.deepEqual(on(), ['flights']);
});

test('the tool offered to the model takes one layer, a list or all', () => {
  const { parameters } = GEV_REALTIME_TOOLS.find(({ name }) => name === ACTION);
  for (const args of [
    { layerId: 'flights', enabled: true },
    { layerIds: ['flights', 'radio'], enabled: true },
    { layerIds: ['all'], enabled: false },
  ])
    assert.deepEqual(validateValue(parameters, args), []);
  assert.ok(validateValue(parameters, { layerIds: ['all'] }).length);
});

test('a list that turns Radio off owns Radio as the one-layer call does', () => {
  const radio = (args) => isRadioLayerCall(ACTION, args);
  assert.equal(radio({ layerId: 'radio', enabled: true }), true);
  assert.equal(radio({ layerIds: ['flights', 'radio'], enabled: false }), true);
  assert.equal(radio({ layerIds: ['flights', 'radio'], enabled: true }), false);
  assert.equal(radio({ layerIds: ['flights'], enabled: false }), false);
});
