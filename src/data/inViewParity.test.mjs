import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { fromDegreesInto } from '../geo/ellipsoid.js';
import { setDrawnPoint } from '../geo/viewFrame.js';
import { useEntityCardStore } from '../ui/stores/entityCard.js';
import { poseAt, scenes, viewOf } from '../testSupport/cameraPoses.mjs';
import { createAnalystEngine } from './analystEngine.js';
import { buildSpotlightPredicate } from './spotlight.js';
import { AWARENESS_RADIUS_M } from './militaryAwarenessEngine.js';

function parity(name, { pose, records, expected, drawn }) {
  test(name, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const where = viewOf(pose);
    const layers = new Map(
      Object.entries(records).map(([id, rows]) => [
        id,
        {
          id,
          name: id,
          enabled: true,
          stats: { count: rows.length },
          module: { getAnalystRecords: () => rows },
        },
      ]),
    );
    const manager = {
      layers,
      isEnabled: (id) => layers.has(id),
      getAll: () => [...layers.values()],
    };
    const store = useEntityCardStore(createPinia());
    store.connect({ dataManager: () => manager });
    store.setViewContextShown(true, 1);
    t.after(() => store.setViewContextShown(false, null));
    store.setView(where);
    const frame = where.frustum;
    const engine = createAnalystEngine({
      getRecords: (id) => records[id],
      getViewContext: () => ({ ...where.eye, viewRadiusKm: 25, frame }),
    });
    for (const [layer, ids] of Object.entries(expected)) {
      if (drawn) {
        setDrawnPoint(layer, drawn);
        t.after(() => setDrawnPoint(layer, () => false));
      }
      const read = () =>
        store.inspectorGroup(layer, undefined, { limit: 50, beyond: 3 });
      let panel = read();
      if (panel.loading) {
        t.mock.timers.tick(0);
        panel = read();
      }
      const voice = await engine.query({
        layers: [layer],
        scope: { kind: 'view' },
        limit: 50,
      });
      const matches = buildSpotlightPredicate({
        layers: [layer],
        region: { frame },
      });
      const highlighted = records[layer].filter((row) => matches(layer, row));
      assert.equal(panel.count, ids.length, layer);
      assert.equal(voice.count, ids.length, layer);
      assert.deepEqual(panel.items.map((item) => item.identity.id).sort(), ids);
      assert.deepEqual(voice.items.map((item) => item.id).sort(), ids);
      assert.deepEqual(highlighted.map((row) => row.id).sort(), ids);
    }
  });
}

for (const [name, scene] of Object.entries(scenes)) {
  if (name !== 'globe')
    parity(
      `panel, voice and highlight agree on the records in view: ${name}`,
      scene,
    );
}

test('the Cockpit window names a radius around the subject', async () => {
  const engine = createAnalystEngine({
    ...scenes.flight,
    getContextSubject: () => ({ lat: 45, lon: 10, label: 'RIDE1' }),
  });
  const layers = ['flights', 'earthquakes'];
  const view = await engine.query({ layers, scope: { kind: 'view' } });
  assert.equal(view.count, 4);
  assert.deepEqual(view.items.map((item) => item.id).sort(), [
    'ahead-100km-air',
    'ahead-300km-ground',
    'ahead-500km-air',
    'ahead-50km-ground',
  ]);
  const window = await engine.query({
    layers,
    scope: { kind: 'radius', km: AWARENESS_RADIUS_M / 1000 },
  });
  assert.equal(window.scopeLabel, 'within 250 km of RIDE1');
  assert.equal(window.count, 4);
  assert.deepEqual(window.items.map((item) => item.id).sort(), [
    'ahead-100km-air',
    'ahead-50km-ground',
    'behind-100km-air',
    'below-ground',
  ]);
});

parity('the panel includes ground outside the tilted rectangle', {
  pose: poseAt(60, 10, 50000, 135, -35),
  records: { earthquakes: [{ id: 'south', lat: 59.43, lon: 11.13 }] },
  expected: { earthquakes: ['south'] },
});

parity('the panel excludes an aircraft beyond the date line frame', {
  pose: poseAt(0, 179.5, 800000, 90, -60),
  records: {
    flights: [
      { id: 'far-air', lat: 0, lon: -158, altitudeM: 10000, onGround: false },
    ],
    earthquakes: [
      { id: 'inside', lat: -9, lon: -172 },
      { id: 'outside', lat: 0, lon: -160 },
    ],
  },
  expected: { flights: [], earthquakes: ['inside'] },
});

parity('the panel excludes ground outside the frame below globe height', {
  pose: poseAt(0, 0, 5e6),
  records: { earthquakes: [{ id: 'north', lat: 45, lon: 0 }] },
  expected: { earthquakes: [] },
});

parity('drawn altitude takes precedence even without a ground flag', {
  pose: scenes.flight.pose,
  records: {
    flights: [
      { id: 'drawn', altitudeM: 100, renderAltitudeM: 11000 },
      { id: 'reported', altitudeM: 11000 },
      { id: 'low', altitudeM: 11000, renderAltitudeM: 100, onGround: false },
      { id: 'parked', renderAltitudeM: 11000, onGround: true },
    ].map((row) => ({ ...row, lat: 45, lon: 16.35 })),
  },
  expected: { flights: ['drawn', 'reported'] },
});

for (const layer of ['flights', 'military', 'ais-live-vessels', 'transit']) {
  parity(`panel, voice and highlight follow ${layer} across both frame edges`, {
    pose: poseAt(0, 0, 5000),
    records: {
      [layer]: [
        { id: 'entered', lat: 0.4, lon: 0 },
        { id: 'left', lat: 0, lon: 0 },
      ],
    },
    drawn(record, _id, out) {
      fromDegreesInto(0, record.id === 'entered' ? 0 : -0.4, 0, out);
      return true;
    },
    expected: { [layer]: ['entered'] },
  });
}
