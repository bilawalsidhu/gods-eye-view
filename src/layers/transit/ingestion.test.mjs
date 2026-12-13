import test from 'node:test';
import assert from 'node:assert/strict';
import { readFix } from '../../data/contactPlayback.js';
import { createIngestion } from './ingestion.js';
import { createState } from './state.js';

test('updates attach floors to each newest fix without materializing history', () => {
  const services = {
    overlays: {},
    credits: {},
    render: { governorRequestRender() {} },
  };
  const state = createState({ services });
  const ingestion = createIngestion({
    state,
    services,
    source: {},
    parts: {
      height: {
        requestHeight: (lat) => ({
          cell: String(lat),
          height: lat,
          prior: null,
        }),
        anchorFloors() {},
      },
      rendering: {
        refreshEndpoints() {},
        addMarker() {},
        schedulePlayback() {},
        flushMarkers() {},
        requestVisibility() {},
        syncRenderHold() {},
      },
    },
  });
  const now = Date.now();
  function apply(fetchedAt, offset) {
    ingestion.applySnapshot(
      { id: 'local', defaultMode: 'bus' },
      {
        fetchedAt,
        vehicles: [
          { id: 'a', lat: 41 + offset, lon: 20 },
          { id: 'b', lat: 42, lon: 21 },
        ],
      },
      { stale: false },
    );
  }
  apply(now - 15_000, 0);
  const [a, b] = state._vehicles.values();
  for (const entry of [a, b]) {
    Object.defineProperty(entry, 'fixes', {
      get: () => assert.fail('inspection getter read during ingestion'),
    });
  }
  apply(now, 0.001);
  assert.equal(readFix(a.track, 0).h, 41);
  assert.equal(readFix(a.track, 1).h, Math.fround(41.001));
  assert.equal(readFix(b.track, 1).h, 42);
  assert.ok(state._heightDirty.has(a));
  assert.ok(
    state._heightDirty.has(b),
    'a fresh fix needs its floor even when parked',
  );
});
