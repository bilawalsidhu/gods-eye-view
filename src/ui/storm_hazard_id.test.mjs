import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCyclonesLayer } from '../layers/cyclones/index.js';
import * as contextStore from '../data/contextStore.js';
import { describeEntity } from '../data/entityContext.js';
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
  storms: [storm('al052026', 'Ernesto'), storm('al062026', 'Francine')],
  unavailable: false,
  stale: false,
  fetchedAt: Date.parse(time),
  coverage: '',
  reason: null,
};

// The hazard row built by spotConditions.js opens { layerId: 'weather-cyclones', id: `cyclone:${storm.id}` }.
test('a never-selected storm hazard row resolves to a card once Cyclones is on', async () => {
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
  assert.equal(layer.getAnalystRecords().length, 2, 'both storms are loaded');
  const dm = {
    layers: new Map([
      [
        'weather-cyclones',
        { id: 'weather-cyclones', enabled: true, module: layer },
      ],
    ]),
    isEnabled: () => true,
    getAll() {
      return [...this.layers.values()];
    },
  };
  for (const id of ['al052026', 'al062026']) {
    const card = describeEntity(dm, {
      layerId: 'weather-cyclones',
      id: `cyclone:${id}`,
    });
    assert.ok(card, `cyclone:${id} resolves to no card`);
  }
  assert.equal(layer.pickById('cyclone:al062026'), true);
  assert.equal(layer.getDiagnostics().selectedId, 'al062026');
  assert.equal(layer.getContextRecord('cyclone:gone'), null);
  assert.equal(layer.getContextRecord('Ernesto'), undefined);
  layer.destroy();
  input.destroy?.();
});
