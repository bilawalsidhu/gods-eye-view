import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import PinUndoNotice from '../views/panels/PinUndoNotice.vue';
import { usePinnedStore } from './pinned.js';
import { savedPhotoCredit, streetPhotoCredit } from '../streetPhotoCredit.js';
import { placeIdentity, placePin, viewPin } from '../placeCard.js';

function mount(t) {
  const pinia = createPinia();
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(PinUndoNotice);
  app.use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });
  return { host, pinned: usePinnedStore(pinia) };
}

test('Undo clicked with the mouse lets the next unpin notice time out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { host, pinned } = mount(t);
  pinned.pin({ key: 'a', kind: 'item', title: 'A' });
  pinned.pin({ key: 'b', kind: 'item', title: 'B' });
  pinned.unpin('a');
  await nextTick();
  const notice = host.querySelector('.pin-undo-notice');
  assert.ok(notice);
  // The pointer moves onto the notice and clicks Undo; the notice leaves
  // under it, so no mouseleave follows.
  notice.dispatchEvent(new window.MouseEvent('mouseenter'));
  notice.querySelector('button').click();
  await nextTick();
  assert.equal(pinned.unpinned, null);
  assert.equal(pinned.isPinned('a'), true);
  pinned.unpin('b');
  await nextTick();
  assert.ok(pinned.unpinned);
  t.mock.timers.tick(8000);
  assert.equal(pinned.unpinned, null, 'the next notice still goes');
});

test('re-pinning a camera with no new frame keeps its saved still', (t) => {
  const { pinned } = mount(t);
  const camera = { key: 'cctv:camera', kind: 'camera', title: 'Camera' };
  pinned.pin({ ...camera, still: 'last frame' });
  pinned.unpin(camera.key);
  pinned.pin(camera);
  assert.equal(pinned.stillOf(camera.key), 'last frame');
  assert.equal(pinned.unpinned, null);
  pinned.unpin(camera.key);
  pinned.pin({ ...camera, still: 'replacement' });
  assert.equal(pinned.stillOf(camera.key), 'replacement');
});

const item = (n) => ({
  key: `k:${n}`,
  kind: 'item',
  title: `I${n}`,
  icon: 'flight',
  identity: {},
});

test('the notice that a pin went stays while it is held', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pinia = createPinia();
  const pinned = usePinnedStore(pinia);
  for (const n of [1, 2, 3, 4, 5]) pinned.pin(item(n));
  assert.equal(pinned.unpinned, null, 'pinning a fifth says nothing');
  pinned.unpin('k:1');
  assert.ok(pinned.unpinned);
  pinned.holdNotice('focus', true);
  pinned.holdNotice('pointer', true);
  pinned.holdNotice('pointer', false);
  t.mock.timers.tick(20_000);
  assert.ok(pinned.unpinned, 'still held by focus');
  pinned.holdNotice('focus', false);
  t.mock.timers.tick(8_000);
  assert.equal(pinned.unpinned, null, 'gone once both let go');
  pinned.unpin('k:2');
  pinned.holdNotice('pointer', true);
  pinned.releaseNotice();
  t.mock.timers.tick(8_000);
  assert.equal(pinned.unpinned, null, 'closing Context lets a held notice go');
});

test('Undo lets go of the focus it had, so the next notice still goes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pinned = usePinnedStore(createPinia());
  for (const n of [1, 2]) pinned.pin(item(n));
  pinned.unpin('k:1');
  pinned.holdNotice('focus', true);
  pinned.undo();
  assert.ok(pinned.isPinned('k:1'), 'put back');
  pinned.unpin('k:2');
  t.mock.timers.tick(8_000);
  assert.equal(
    pinned.unpinned,
    null,
    'no focusout came, and the notice still went',
  );
});

test('re-pinning a street photo without a still keeps its creator and licence with the layer off', () => {
  const pinned = usePinnedStore(createPinia());
  const key = 'street-level:mly:42';
  const record = {
    providerId: 'mly',
    provider: 'Mapillary',
    creator: 'Ana',
    license: 'CC BY-SA 4.0',
    capturedAt: '2026-01-01',
  };
  // Layer on: the record is in history, no still.
  const on = { photo: () => record, providerCredit: () => 'Mapillary' };
  pinned.pin({
    key,
    kind: 'street',
    title: 'Photo',
    still: '',
    photoCredit: savedPhotoCredit(on, 'mly:42'),
    photo: record,
  });
  const first = streetPhotoCredit(on, 'mly:42', pinned.pinFor(key).photoCredit);
  // Layer off: photo(id) is null; the provider credit text is still known.
  const off = { photo: () => null, providerCredit: () => 'Mapillary' };
  pinned.unpin(key);
  pinned.pin({
    key,
    kind: 'street',
    title: 'Photo',
    still: '',
    photoCredit: savedPhotoCredit(off, 'mly:42'),
    photo: off.photo() || null,
  });
  const again = streetPhotoCredit(
    off,
    'mly:42',
    pinned.pinFor(key).photoCredit,
  );
  assert.equal(again, first);
  assert.equal(pinned.pinFor(key).photo, record, 'the record is restored');
});

function useStorage(t, storage) {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
  });
  t.after(() => {
    if (had) Object.defineProperty(globalThis, 'localStorage', had);
    else delete globalThis.localStorage;
  });
}

function fakeStorage(t, seed = {}) {
  const data = new Map(Object.entries(seed));
  useStorage(t, {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  });
  return data;
}

/** The pins after a reload: a new store reading the same storage. */
const reloaded = () => usePinnedStore(createPinia());

const tonbridge = placePin(
  placeIdentity({ name: 'Tonbridge', lat: 51.195, lon: 0.274 }),
  'Tonbridge',
);
const thames = viewPin(
  {
    center: { lat: 51.5, lon: -0.1 },
    pose: {
      lat: 51.45,
      lon: -0.12,
      height: 1800,
      heading: 0.4,
      pitch: -0.6,
      roll: 0,
    },
  },
  { name: 'London', country: 'GB' },
);

test('a pinned place and a pinned view are still pinned after a reload, other pins are not', (t) => {
  fakeStorage(t);
  const pinned = reloaded();
  pinned.pin(tonbridge);
  pinned.pin({
    key: 'cctv:camera',
    kind: 'camera',
    title: 'Camera',
    still: 'frame',
  });
  pinned.pin(item(1));
  pinned.pin(thames);
  assert.deepEqual(reloaded().pins, [tonbridge, thames]);
});

test('a reload brings back what is pinned after unpin, Clear all and Undo', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  fakeStorage(t);
  const keys = () => reloaded().pins.map((pin) => pin.key);
  const pinned = reloaded();
  pinned.pin(tonbridge);
  pinned.pin(thames);
  pinned.unpin(tonbridge.key);
  assert.deepEqual(keys(), [thames.key]);
  pinned.undo();
  assert.deepEqual(keys(), [tonbridge.key, thames.key]);
  pinned.clearAll();
  assert.deepEqual(keys(), []);
  pinned.undo();
  assert.deepEqual(keys(), [tonbridge.key, thames.key]);
});

test('a saved pin that is not a whole place or view is left out on load', (t) => {
  fakeStorage(t, {
    'gev.pinnedPlaces': JSON.stringify({
      pins: [
        // null would read as 0 with Number(): Null Island.
        {
          ...tonbridge,
          identity: { ...tonbridge.identity, lat: null, lon: null },
        },
        {
          ...tonbridge,
          key: 'place:far',
          identity: { ...tonbridge.identity, lat: 999 },
        },
        { ...thames, pose: { ...thames.pose, height: '1800' } },
        {
          ...thames,
          key: 'view:bad-map',
          map: { lat: 51.5, lon: -0.1, zoom: 'x' },
        },
        {
          key: 'cctv:camera',
          kind: 'camera',
          title: 'Camera',
          identity: { lat: 1, lon: 1 },
        },
        tonbridge,
        tonbridge,
      ],
    }),
  });
  assert.deepEqual(reloaded().pins, [tonbridge]);
});

test('unreadable saved pins start an empty grid', (t) => {
  fakeStorage(t, { 'gev.pinnedPlaces': '{not json' });
  assert.deepEqual(reloaded().pins, []);
});

test('with storage blocked, pinning still works for the page', (t) => {
  const blocked = () => {
    throw new Error('SecurityError');
  };
  useStorage(t, { getItem: blocked, setItem: blocked, removeItem: blocked });
  const pinned = reloaded();
  assert.deepEqual(pinned.pins, []);
  assert.equal(pinned.pin(tonbridge), true);
  assert.deepEqual(pinned.pins, [tonbridge]);
});
