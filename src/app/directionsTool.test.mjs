import test from 'node:test';
import assert from 'node:assert/strict';
import { notifyLocaleChange, setLocale } from '../i18n/index.js';
import { installDirectionsTool } from './directionsTool.js';

function fakeLayer() {
  const listeners = new Set();
  const snapshot = {
    enabled: false,
    mode: 'car',
    armed: null,
    a: null,
    b: null,
    status: 'idle',
    error: null,
    route: null,
  };
  const params = [];
  return {
    snapshot,
    params,
    listeners,
    getSnapshot: () => ({ ...snapshot }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setParams(patch) {
      params.push(patch);
      if (patch.arm !== undefined) snapshot.armed = patch.arm;
      for (const listener of listeners) listener();
      return true;
    },
    changed() {
      for (const listener of listeners) listener();
    },
  };
}

function fixture(layer = fakeLayer()) {
  const published = [];
  const hidden = [];
  const enables = [];
  let actions = null;
  let disconnected = 0;
  const dataManager = {
    layers: new Map([['directions', { module: layer }]]),
    async setEnabled(id, on, options) {
      enables.push([id, on, options]);
      layer.snapshot.enabled = on;
      layer.changed();
    },
  };
  const tool = installDirectionsTool({
    dataManager,
    presentation: { setRowHidden: (id, value) => hidden.push([id, value]) },
    publish: (view) => published.push(view),
    connect(next) {
      actions = next;
      return () => (disconnected += 1);
    },
  });
  return {
    layer,
    tool,
    published,
    hidden,
    enables,
    actions: () => actions,
    disconnected: () => disconnected,
  };
}

test('the layer row leaves TOOLS; the switch and card stand for it', () => {
  const f = fixture();
  assert.deepEqual(f.hidden, [['directions', true]]);
  assert.deepEqual(f.published, [null], 'off: no card');
  f.tool.destroy();
  assert.equal(f.published.at(-1), undefined, 'gone: no switch either');
  assert.deepEqual(f.hidden.at(-1), ['directions', false]);
  assert.equal(f.disconnected(), 1);
  assert.equal(f.layer.listeners.size, 0);
});

test('turning it on switches the layer on and waits for the start', async () => {
  const f = fixture();
  await f.actions().toggleDirections();
  assert.deepEqual(f.enables, [['directions', true, { origin: 'user' }]]);
  assert.deepEqual(f.layer.params, [{ arm: 'a' }]);
  const card = f.published.at(-1);
  assert.equal(card.ends[0].action.label, 'CLICK THE GLOBE');
  await f.actions().toggleDirections();
  assert.deepEqual(f.enables.at(-1), ['directions', false, { origin: 'user' }]);
  assert.equal(f.published.at(-1), null, 'off again: the card goes');
});

test('turning it on with A already placed waits for nothing', async () => {
  const layer = fakeLayer();
  layer.snapshot.a = { lat: 1, lon: 2 };
  const f = fixture(layer);
  await f.actions().toggleDirections();
  assert.deepEqual(f.layer.params, []);
});

test('the card answers through the layer params', () => {
  const f = fixture();
  f.actions().setDirectionsParams({ mode: 'bike' });
  assert.deepEqual(f.layer.params, [{ mode: 'bike' }]);
});

test('without a Directions layer nothing is installed', () => {
  const tool = installDirectionsTool({
    dataManager: { layers: new Map() },
    presentation: null,
    publish: () => assert.fail('nothing to publish'),
    connect: () => assert.fail('nothing to connect'),
  });
  assert.equal(tool, null);
});

test('the card is worded again when the language changes', async (t) => {
  const layer = fakeLayer();
  layer.snapshot.enabled = true;
  layer.snapshot.armed = 'a';
  const f = fixture(layer);
  t.after(async () => {
    f.tool.destroy();
    await setLocale('en');
  });
  assert.equal(f.published.at(-1).ends[0].action.label, 'CLICK THE GLOBE');
  await setLocale('fr');
  notifyLocaleChange();
  assert.notEqual(f.published.at(-1).ends[0].action.label, 'CLICK THE GLOBE');
});
