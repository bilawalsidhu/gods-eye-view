import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SMART_LAYERS_STORAGE_KEY,
  readSmartLayersEnabled,
  writeSmartLayersEnabled,
} from './preference.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    map,
  };
}

test('absent preference defaults to enabled', () => {
  const storage = memoryStorage();
  assert.equal(readSmartLayersEnabled(storage), true);
});

test('stored 0 disables Smart Layers and stored 1 enables it', () => {
  const storage = memoryStorage({ [SMART_LAYERS_STORAGE_KEY]: '0' });
  assert.equal(readSmartLayersEnabled(storage), false);
  writeSmartLayersEnabled(true, storage);
  assert.equal(storage.map.get(SMART_LAYERS_STORAGE_KEY), '1');
  assert.equal(readSmartLayersEnabled(storage), true);
  writeSmartLayersEnabled(false, storage);
  assert.equal(storage.map.get(SMART_LAYERS_STORAGE_KEY), '0');
  assert.equal(readSmartLayersEnabled(storage), false);
});

test('a throwing storage defaults to enabled and swallows write errors', () => {
  const broken = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
  };
  assert.equal(readSmartLayersEnabled(broken), true);
  assert.doesNotThrow(() => writeSmartLayersEnabled(false, broken));
});
