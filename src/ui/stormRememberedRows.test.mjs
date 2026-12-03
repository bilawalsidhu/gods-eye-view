// Reproduction: one named storm within the radius is listed twice when the
// live analyst row (id = storm name) is topped up from remembered rows
// (id = cyclone:<advisory id>) through rememberedRows.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCyclonesLayer } from '../layers/cyclones/index.js';
import * as contextStore from '../data/contextStore.js';
import { recordKey } from '../data/entityContext.js';
import { rememberedRows } from './stores/entityCard.js';
import { fakeInput } from '../input/testDoubles.mjs';

const time = '2026-09-16T03:00:00.000Z';
const storm = (id, name) => ({
  id,
  name,
  classification: 'TS',
  basin: 'AL',
  position: { longitude: -60.5, latitude: 20.5 },
  positionAt: time,
  issuedAt: time,
  advisoryNumber: '10',
  windKt: 50,
  pressureHpa: 995,
  geometryStatus: 'pending',
  geometryAdvisoryNumber: null,
  forecastPoints: [],
  track: null,
  cone: null,
  advisoryUrl: '',
});
const snapshot = {
  schemaVersion: 1,
  storms: [storm('al052026', 'Ernesto')],
  unavailable: false,
  stale: false,
  fetchedAt: Date.parse(time),
  coverage: '',
  reason: null,
};

test('a live named storm is not added again from remembered rows', async () => {
  const layer = createCyclonesLayer({
    feed: { getSnapshot: async () => snapshot },
    context: contextStore,
    createRendering: () => ({
      setSnapshot: async () => true,
      setSelection() {},
      clear() {},
      destroy() {},
      pickStorm: () => null,
      ownsPickId: () => false,
      getDiagnostics: () => ({}),
    }),
  });
  const canvas = new EventTarget();
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0 });
  const viewer = {
    get canvas() {
      return canvas;
    },
    scene: { canvas, pick: () => null },
  };
  const input = fakeInput(viewer);
  layer.init(viewer);
  layer.enable();
  await layer.update();
  const [live] = layer.getAnalystRecords();
  const liveRow = {
    key: recordKey('weather-cyclones', live),
    identity: { layerId: 'weather-cyclones', id: live.id },
  };
  const extra = rememberedRows(
    layer,
    'weather-cyclones',
    { lat: 21, lon: -61 },
    [liveRow],
    5,
  );
  layer.destroy();
  input.destroy?.();
  assert.deepEqual(
    extra.map((row) => row.key),
    [],
    `same storm added again as ${extra.map((r) => r.key)}`,
  );
});
