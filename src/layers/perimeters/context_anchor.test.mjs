import assert from 'node:assert/strict';
import test from 'node:test';
import { createFirePerimetersLayer } from './index.js';
import { createAnalystEngine } from '../../data/analystEngine.js';
import {
  nearbyForLayer,
  viewSummaryForLayer,
} from '../../data/entityContext.js';
import {
  fireAt,
  harness,
  piece,
  snapshot,
} from '../../testSupport/perimeterLayerHarness.mjs';

const WEST = { lon: -119.95, lat: 36.05 };
const EAST = { lon: -119.85, lat: 36.05 };

/**
 * One fire in two parts: the snapshot draws only `part` and anchors the
 * card on it; `analystPoint` stays on the west part.
 */
const ridge = (part, { analystPoint = WEST } = {}) => {
  const shown = part === 'west' ? WEST : EAST;
  return snapshot(
    [
      {
        ...fireAt('ridge', shown.lon, shown.lat),
        ...(analystPoint ? { analystPoint } : {}),
      },
    ],
    [piece('ridge', null, null, { lon: shown.lon, lat: shown.lat })],
    { revision: part },
  );
};

/** A region named WEST or EAST: a small box around that point. */
const box = (name) => {
  const { lon, lat } = name === 'WEST' ? WEST : EAST;
  return {
    name,
    ring: [
      [lon - 0.02, lat - 0.02],
      [lon + 0.02, lat - 0.02],
      [lon + 0.02, lat + 0.02],
      [lon - 0.02, lat + 0.02],
    ],
  };
};

/** An analyst engine reading the layer as the app's provider does. */
const engineOver = (layer) =>
  createAnalystEngine({
    getRecords: () => layer.getAnalystQueryRecords(),
    getRecordFields: () => layer.getAnalystFields(),
    resolveRegionRing: async (name) => box(name),
    getViewContext: () => ({ ...EAST, viewRadiusKm: 25 }),
  });
const countIn = async (engine, name) =>
  (
    await engine.query({
      layers: ['fire-perimeters'],
      scope: { kind: 'region', name },
    })
  ).count;

test('Context keeps the drawn anchor while analyst area queries use analystPoint', async () => {
  const h = harness(() => ridge('east'));
  await h.layer.update();
  const layer = {
    id: 'fire-perimeters',
    name: 'Fire Perimeters',
    enabled: true,
    module: h.layer,
  };
  const dataManager = {
    layers: new Map([['fire-perimeters', layer]]),
    isEnabled: () => true,
  };
  const summary = viewSummaryForLayer(
    dataManager,
    layer,
    { west: -119.9, south: 36, east: -119.8, north: 36.1 },
    EAST,
  );
  assert.equal(summary?.count, 1, `view summary: ${JSON.stringify(summary)}`);
  const nearby = nearbyForLayer(dataManager, layer, EAST, { radiusKm: 2 });
  assert.equal(nearby?.count, 1, `nearby: ${JSON.stringify(nearby)}`);
  const engine = engineOver(h.layer);
  assert.equal(await countIn(engine, 'WEST'), 1);
  assert.equal(await countIn(engine, 'EAST'), 0);
  const [record] = h.layer.getAnalystQueryRecords();
  assert.deepEqual(
    [record.lon, record.lat, record.areaLon, record.areaLat],
    [EAST.lon, EAST.lat, WEST.lon, WEST.lat],
  );
  assert.equal('analystPoint' in record, false);
  h.layer.destroy();
});

test('an analyst area count does not change with the camera', async () => {
  let part = 'west';
  const h = harness(() => ridge(part));
  const engine = engineOver(h.layer);
  await h.layer.update();
  assert.equal(await countIn(engine, 'WEST'), 1);
  part = 'east';
  await h.layer.update();
  assert.equal(await countIn(engine, 'WEST'), 1, 'same hour, other view');
  h.layer.destroy();
});

test('a radius around a given place does not change with the camera', async () => {
  let part = 'west';
  const h = harness(() => ridge(part));
  const engine = engineOver(h.layer);
  // A place 2 km from the fixed point, 11 km from the east anchor.
  const nearWest = async () =>
    (
      await engine.query({
        layers: ['fire-perimeters'],
        scope: {
          kind: 'radius',
          km: 5,
          center: { lon: WEST.lon - 0.02, lat: WEST.lat },
        },
      })
    ).count;
  await h.layer.update();
  assert.equal(await nearWest(), 1);
  part = 'east';
  await h.layer.update();
  assert.equal(await nearWest(), 1, 'same hour, other view');
  h.layer.destroy();
});

test('without an analyst point a fire counts at its card anchor', async () => {
  let part = 'west';
  const h = harness(() => ridge(part, { analystPoint: null }));
  const engine = engineOver(h.layer);
  await h.layer.update();
  assert.equal(await countIn(engine, 'WEST'), 1);
  part = 'east';
  await h.layer.update();
  assert.equal(await countIn(engine, 'WEST'), 0);
  h.layer.destroy();
});

test('an analyst point out of range falls back to the card anchor', async () => {
  const h = harness(() =>
    ridge('east', { analystPoint: { lon: -119.95, lat: 95 } }),
  );
  await h.layer.update();
  const engine = engineOver(h.layer);
  assert.equal(await countIn(engine, 'EAST'), 1);
  assert.equal(await countIn(engine, 'WEST'), 0);
  assert.equal('areaLat' in h.layer.getAnalystQueryRecords()[0], false);
  h.layer.destroy();
});

test("the layer passes its source's field list on, and null without one", () => {
  const fields = ['name', 'acres'];
  const getSnapshot = async () => null;
  assert.equal(
    createFirePerimetersLayer({
      source: { getSnapshot, analystFields: fields },
    }).getAnalystFields(),
    fields,
  );
  assert.equal(
    createFirePerimetersLayer({ source: { getSnapshot } }).getAnalystFields(),
    null,
  );
});
