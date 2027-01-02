import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLifecycle } from './lifecycle.js';
import { addHeldCameraSource } from '../../data/heldCameras.js';

// Every part and service: a function that does nothing.
const nothing = new Proxy(
  {},
  { get: () => new Proxy(() => {}, { get: () => () => {} }) },
);

function released(cameras, { loaded = true } = {}) {
  const records = cameras.map((camera) => ({ camera }));
  const state = {
    _enabled: false,
    _records: records,
    _recordById: new Map(records.map((record) => [record.camera.id, record])),
    _catalogLoaded: loaded,
    _releasedPositions: null,
    _listeners: new Set(),
  };
  const lifecycle = createLifecycle({
    state,
    services: nothing,
    parts: nothing,
    source: {},
  });
  return { state, lifecycle };
}

const CAMERAS = [
  { id: 'a', lat: 40.7, lon: -74 },
  { id: 'b', lat: 51.5, lon: -0.1 },
];

test('a released camera layer still answers whether a place has cameras, without its records', () => {
  const { state, lifecycle } = released(CAMERAS);
  assert.equal(lifecycle.hasCamerasNear(40.71, -74.01), true);
  assert.equal(lifecycle.methods.releaseMemory(), true);
  assert.equal(state._catalogLoaded, false);
  assert.equal(state._records.length, 0);
  assert.equal(lifecycle.hasCamerasNear(40.71, -74.01), true);
  assert.equal(lifecycle.hasCamerasNear(51.5, -0.12), true);
  assert.equal(lifecycle.hasCamerasNear(35.7, 139.7), false);
  assert.equal(lifecycle.methods.releaseMemory(), true, 'again');
  assert.equal(lifecycle.hasCamerasNear(40.71, -74.01), true);
});

test('a layer released before its catalog loaded does not know', () => {
  const { lifecycle } = released([], { loaded: false });
  assert.equal(lifecycle.methods.releaseMemory(), true);
  assert.equal(lifecycle.hasCamerasNear(40.71, -74.01), null);
});

test('cameras in use keep their records through a release; it is refused while on', () => {
  const { state, lifecycle } = released(CAMERAS);
  const remove = addHeldCameraSource(() => ['b']);
  try {
    state._enabled = true;
    assert.equal(lifecycle.methods.releaseMemory(), false);
    state._enabled = false;
    const kept = state._recordById.get('b');
    assert.equal(lifecycle.methods.releaseMemory(), true);
    assert.deepEqual([...state._recordById.keys()], ['b']);
    assert.equal(state._recordById.get('b'), kept);
  } finally {
    remove();
  }
});
