import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GLOBE_SAVER_STORAGE_KEY } from './globeSaver.js';
import { createViewGlobeSaver } from './viewGlobeSaver.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    map,
  };
}

function setup({ available = true, storage = memoryStorage() } = {}) {
  const published = [];
  const owners = [];
  const store = {
    publishGlobeSaver: (view) => published.push(view),
    connect: (actions) => (owners.push(actions), actions),
    detach: (token) => owners.splice(owners.indexOf(token), 1),
  };
  const act = (name, ...args) => owners.at(-1)?.[name]?.(...args);
  const row = createViewGlobeSaver({ store, available, storage });
  return { published, owners, act, storage, row };
}

test('the row shows the stored choice, and a change is kept for the next start', () => {
  const s = setup();
  assert.deepEqual(s.published.at(-1), { on: false });
  s.act('setGlobeSaver', true);
  assert.equal(s.storage.map.get(GLOBE_SAVER_STORAGE_KEY), 'on');
  assert.deepEqual(s.published.at(-1), { on: true });
  s.act('setGlobeSaver', false);
  assert.equal(s.storage.map.has(GLOBE_SAVER_STORAGE_KEY), false);
  assert.deepEqual(s.published.at(-1), { on: false });
  s.row.destroy();
  assert.equal(s.published.at(-1), null);
  assert.equal(s.owners.length, 0);
});

test('the row shows the stored choice, not a ?globe= the address carries', (t) => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { search: '?globe=3d' },
  });
  t.after(() => {
    if (had) Object.defineProperty(globalThis, 'location', had);
    else delete globalThis.location;
  });
  const s = setup({
    storage: memoryStorage({ [GLOBE_SAVER_STORAGE_KEY]: 'on' }),
  });
  assert.deepEqual(s.published.at(-1), { on: true });
  s.row.destroy();
});

test('without Google 3D credentials or storage there is no row and no owner', () => {
  for (const options of [{ available: false }, { storage: null }]) {
    const s = setup(options);
    assert.deepEqual(s.published, [null]);
    assert.equal(s.owners.length, 0);
    s.row.destroy();
  }
});

test('storage that refuses the choice leaves the row as stored', () => {
  const storage = {
    getItem: () => null,
    setItem() {
      throw new Error('blocked');
    },
    removeItem() {
      throw new Error('blocked');
    },
  };
  const s = setup({ storage });
  assert.doesNotThrow(() => s.act('setGlobeSaver', true));
  assert.deepEqual(s.published.at(-1), { on: false });
  s.row.destroy();
});
