import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnalystEngine } from '../../data/analystEngine.js';
import {
  fireAt,
  harness,
  piece,
  snapshot,
} from '../../testSupport/perimeterLayerHarness.mjs';

const WEST = { lon: -120.25, lat: 36.05 }; // analystPoint, ~36 km west
const EAST = { lon: -119.85, lat: 36.05 }; // drawn piece and card anchor

const load = async () => {
  const h = harness(() =>
    snapshot(
      [{ ...fireAt('ridge', EAST.lon, EAST.lat), analystPoint: WEST }],
      [piece('ridge', null, null, EAST)],
      { revision: 'east' },
    ),
  );
  await h.layer.update();
  return h;
};
const engineOver = (layer) =>
  createAnalystEngine({
    getRecords: () => layer.getAnalystQueryRecords(),
    getRecordFields: () => layer.getAnalystFields(),
    // A small box around the fixed point.
    resolveRegionRing: async () => ({
      name: 'West',
      ring: [
        [WEST.lon - 0.02, WEST.lat - 0.02],
        [WEST.lon + 0.02, WEST.lat - 0.02],
        [WEST.lon + 0.02, WEST.lat + 0.02],
        [WEST.lon - 0.02, WEST.lat + 0.02],
      ],
    }),
    getViewContext: () => ({ ...EAST, viewRadiusKm: 25 }),
  });
const L = ['fire-perimeters'];

test('anywhere -> followUp view counts the drawn fire', async () => {
  const h = await load();
  const e = engineOver(h.layer);
  assert.equal(
    (await e.query({ layers: L, scope: { kind: 'anywhere' } })).count,
    1,
  );
  const fu = await e.query({ followUp: true, scope: { kind: 'view' } });
  const fresh = await engineOver(h.layer).query({
    layers: L,
    scope: { kind: 'view' },
  });
  assert.equal(fresh.count, 1, 'fresh view');
  assert.equal(fu.count, 1, 'follow-up view');
  h.layer.destroy();
});

test('view -> followUp area around WEST counts the fire', async () => {
  const h = await load();
  const e = engineOver(h.layer);
  assert.equal(
    (await e.query({ layers: L, scope: { kind: 'view' } })).count,
    1,
  );
  const scope = { kind: 'region', name: 'West' };
  const fu = await e.query({ followUp: true, scope });
  const fresh = await engineOver(h.layer).query({ layers: L, scope });
  assert.equal(fresh.count, 1, 'fresh area');
  assert.equal(fu.count, 1, 'follow-up area');
  h.layer.destroy();
});
