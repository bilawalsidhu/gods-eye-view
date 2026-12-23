import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GLOBE_SAVER_STORAGE_KEY,
  readGlobeSaver,
  saveGlobeSaver,
} from './globeSaver.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    map,
  };
}

const refusing = {
  getItem() {
    throw new Error('blocked');
  },
  setItem() {
    throw new Error('blocked');
  },
  removeItem() {
    throw new Error('blocked');
  },
};

test('saver mode is off until it is stored on', () => {
  assert.equal(readGlobeSaver(memoryStorage()), false);
  assert.equal(
    readGlobeSaver(memoryStorage({ [GLOBE_SAVER_STORAGE_KEY]: 'on' })),
    true,
  );
  for (const value of ['off', '1', 'true', ''])
    assert.equal(
      readGlobeSaver(memoryStorage({ [GLOBE_SAVER_STORAGE_KEY]: value })),
      false,
    );
});

test('?globe=lite and ?globe=3d decide while the address carries them, without storing it', () => {
  const off = memoryStorage();
  const on = memoryStorage({ [GLOBE_SAVER_STORAGE_KEY]: 'on' });
  assert.equal(readGlobeSaver(off, '?globe=lite'), true);
  assert.equal(readGlobeSaver(on, '?globe=3d'), false);
  assert.equal(readGlobeSaver(on, '?lang=sv&globe=3d'), false);
  assert.equal(off.map.size, 0);
  assert.equal(on.map.get(GLOBE_SAVER_STORAGE_KEY), 'on');
  // Any other value leaves the stored choice.
  assert.equal(readGlobeSaver(on, '?globe=flat'), true);
  assert.equal(readGlobeSaver(off, '?globe='), false);
  assert.equal(readGlobeSaver(on, ''), true);
});

test('missing or refusing storage reads as off, and the address still decides', () => {
  assert.equal(readGlobeSaver(null), false);
  assert.equal(readGlobeSaver(undefined, undefined), false);
  assert.equal(readGlobeSaver(refusing), false);
  assert.equal(readGlobeSaver(null, '?globe=lite'), true);
  assert.equal(readGlobeSaver(refusing, '?globe=lite'), true);
});

test('the choice is stored as on, or removed', () => {
  const storage = memoryStorage();
  assert.equal(saveGlobeSaver(storage, true), true);
  assert.equal(storage.map.get(GLOBE_SAVER_STORAGE_KEY), 'on');
  assert.equal(readGlobeSaver(storage), true);
  assert.equal(saveGlobeSaver(storage, false), true);
  assert.equal(storage.map.has(GLOBE_SAVER_STORAGE_KEY), false);
  assert.equal(readGlobeSaver(storage), false);
});

test('storage that refuses the choice, or is missing, keeps nothing and never throws', () => {
  assert.equal(saveGlobeSaver(refusing, true), false);
  assert.equal(saveGlobeSaver(refusing, false), false);
  assert.equal(saveGlobeSaver(null, true), false);
  assert.equal(saveGlobeSaver(undefined, false), false);
});
