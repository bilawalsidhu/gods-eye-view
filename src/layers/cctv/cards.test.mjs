import assert from 'node:assert/strict';
import test from 'node:test';
import { createCards } from './cards.js';
import { createLifecycle } from './lifecycle.js';
import { createState } from './state.js';

test('automatic cameras share three street thumbnails across a reversal, excluding hover and selection', (t) => {
  const records = Array.from({ length: 10 }, (_, i) => ({
    camera: { id: String(i), name: String(i), lon: i / 1000, lat: 0 },
    position: { x: 100 + (i % 5) * 220, y: i < 5 ? 180 : 450 },
  }));
  let entries;
  const services = {
    activation: {},
    picking: {},
    focus: {},
    render: {},
    overlays: {
      setOverlayEntries: (_, next) => {
        entries = next;
      },
    },
  };
  const state = createState({ services });
  state._enabled = true;
  state._viewer = { isDestroyed: () => false };
  state._records = records;
  state._recordById = new Map(records.map((r) => [r.camera.id, r]));
  state._viewRecords = records;
  const cards = createCards({
    state,
    services,
    parts: {
      model: {
        eyePose: () => ({ height: 1200, lon: 0, lat: 0 }),
        isVideoFeedCamera: () => false,
        isBrowserOverlayCamera: () => false,
        cardFrameTick() {},
      },
      rendering: {
        cardView: () => ({ width: 1280, height: 720, screenOf: (p) => p }),
      },
    },
  });
  t.after(() => cards.stopCardFrameLoop());
  const lifecycle = createLifecycle({ state, services, parts: { cards } });
  cards.refreshAmbientCards();
  assert.equal(entries.length, 10);
  state._geoLoading = true;
  lifecycle.setAutoManaged(true);
  assert.equal(entries.length, 3);
  const first = new Set(state._cardIds);
  state._geoLoading = false;
  state._viewRecords = records.filter((r) => !first.has(r.camera.id));
  cards.refreshAmbientCards();
  assert.equal(entries.length, 3);
  assert.ok(entries.every((e) => !first.has(e.id)));
  state._viewRecords = records;
  state._activeCameraCardEnabled = true;
  state._activeCameraId = '9';
  state._hoverCardId = '8';
  cards.refreshAmbientCards();
  assert.equal(state._cardIds.size, 3);
  assert.ok(entries.some((e) => e.id === '9' && e.active));
  assert.ok(entries.some((e) => e.id === '8' && e.pinned));
  lifecycle.setAutoManaged(false, { promote: true });
  assert.equal(state._cardIds.size, 9);
});
