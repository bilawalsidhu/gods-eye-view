// Coast stations stand on the drawn ground and search-and-rescue aircraft fly
// at their reported altitude, through the layer's own placement and queries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { observation, setupVesselLayer } from './vesselLayerFixture.mjs';
import { createGroundFloor } from '../../services/groundFloor.js';
import { vesselSnapshot } from '../../sources/live/vessels.js';
import { toLonLatH } from '../../geo/ellipsoid.js';
import { VESSEL_LIFT_M } from './policy.js';

/** The real ground-floor service over a terrain whose heights the test sets. */
function scriptedGround() {
  const heights = new Map();
  const asked = [];
  const key = (lat, lon) => `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const groundFloor = createGroundFloor({
    terrain: {
      cachedRealEllipsoidalGround: (lat, lon) =>
        heights.get(key(lat, lon)) ?? null,
      resolveEllipsoidalGround: async (points) => {
        asked.push(...points);
        return points.map(() => null);
      },
    },
  });
  return {
    groundFloor,
    asked,
    set: (lat, lon, heightM) => heights.set(key(lat, lon), heightM),
  };
}

const heightOf = (position) => toLonLatH(position).height;
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-3, `${message}: ${actual}`);

test('a coast station on a hillside stands on the drawn ground, not at sea level', async () => {
  const ground = scriptedGround();
  // 120 m of ground under the station; none known under the ship yet.
  ground.set(54.5, 10.2, 120);
  const { layer, icons } = await setupVesselLayer(
    [
      observation('002320001', { type: 'Coast Station', speedMps: 0 }),
      observation('366000002', { latitude: 54.6, type: '70' }),
    ],
    { groundFloor: ground.groundFloor },
  );
  near(heightOf(icons.item('002320001').pos), 120 + VESSEL_LIFT_M, 'icon');
  near(
    heightOf(layer.findByQuery('002320001').position),
    120 + VESSEL_LIFT_M,
    'found at',
  );
  // A ship stays on the sea, whatever the ground under it.
  ground.set(54.6, 10.2, 40);
  layer.testing._prepareVesselVisualForTest(
    layer.testing._vesselRecordForTest('366000002'),
  );
  near(heightOf(icons.item('366000002').pos), VESSEL_LIFT_M, 'ship');
});

test('a station placed before its ground is known moves onto it when it arrives', async () => {
  const ground = scriptedGround();
  const { layer, icons } = await setupVesselLayer(
    [observation('002320001', { type: 'Coast Station', speedMps: 0 })],
    { groundFloor: ground.groundFloor },
  );
  near(heightOf(icons.item('002320001').pos), VESSEL_LIFT_M, 'unknown ground');
  assert.ok(
    ground.asked.some(
      (cell) =>
        Math.abs(cell.lat - 54.5) < 1e-6 && Math.abs(cell.lon - 10.2) < 1e-6,
    ),
    'its ground is asked for',
  );
  ground.set(54.5, 10.2, 85);
  layer.testing._runVisibilityPassForTest(true);
  near(
    heightOf(icons.item('002320001').pos),
    85 + VESSEL_LIFT_M,
    'on its ground',
  );
});

test('an airborne SAR aircraft is drawn and found at its reported altitude', async () => {
  const ground = scriptedGround();
  // The rows as the server sends them, read by the source's own reader.
  const rows = [
    {
      mmsi: '111232501',
      lat: 54.5,
      lon: 10.2,
      speed: 140,
      course: 90,
      altitude: 450,
      altitude_source: 'gnss',
      last_position_epoch: 0.5,
    },
    {
      mmsi: '111232502',
      lat: 54.7,
      lon: 10.2,
      speed: 90,
      course: 90,
      altitude: 30,
      altitude_source: 'barometric',
      last_position_epoch: 0.5,
    },
  ];
  const { records } = vesselSnapshot({ rows });
  assert.deepEqual(
    records.map((record) => [record.altitudeM, record.altitudeDatum]),
    [
      [450, 'gnss'],
      [30, 'barometric'],
    ],
  );
  // 80 m of ground under the low one: it is never drawn inside it.
  ground.set(54.7, 10.2, 80);
  const { layer, icons } = await setupVesselLayer(records, {
    groundFloor: ground.groundFloor,
  });
  near(heightOf(icons.item('111232501').pos), 450, 'icon');
  near(heightOf(layer.findByQuery('111232501').position), 450, 'found at');
  near(
    heightOf(icons.item('111232502').pos),
    80 + VESSEL_LIFT_M,
    'over the hill',
  );
  // One that reports no altitude stays at the vessels' height.
  const { records: bare } = vesselSnapshot({
    rows: [{ ...rows[0], altitude: undefined, altitude_source: undefined }],
  });
  assert.equal(bare[0].altitudeDatum, 'sea-surface');
});
