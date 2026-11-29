// Coast stations stand on the drawn ground and search-and-rescue aircraft fly
// at their reported altitude, through the layer's own placement and queries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { observation, setupVesselLayer } from './vesselLayerFixture.mjs';
import { createGroundFloor } from '../../services/groundFloor.js';
import { vesselSnapshot } from '../../sources/live/vessels.js';
import { toLonLatH } from '../../geo/ellipsoid.js';
import { STATION_FLOOR_MAX_REFUSALS, VESSEL_LIFT_M } from './policy.js';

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

test('a station is not drawn until its ground is known, then stands on it', async () => {
  const ground = scriptedGround();
  const { layer, icons, refresh } = await setupVesselLayer(
    [observation('002320001', { type: 'Coast Station', speedMps: 0 })],
    { groundFloor: ground.groundFloor },
  );
  // Never at sea level: hidden, found nowhere, while its ground is asked for.
  assert.equal(icons.item('002320001').show, false);
  assert.equal(layer.findByQuery('002320001'), null);
  assert.deepEqual(layer.getAllPositions(), []);
  const asks = () =>
    ground.asked.filter(
      (cell) =>
        Math.abs(cell.lat - 54.5) < 1e-6 && Math.abs(cell.lon - 10.2) < 1e-6,
    ).length;
  assert.ok(asks() >= 1, 'its ground is asked for');
  // The lookup gave nothing: the next poll asks again, still hidden.
  const before = asks();
  await refresh(
    [
      observation('002320001', {
        type: 'Coast Station',
        speedMps: 0,
        observedAtMs: 600,
      }),
    ],
    600,
  );
  assert.ok(asks() > before, 'asked again');
  assert.equal(icons.item('002320001').show, false);
  ground.set(54.5, 10.2, 85);
  layer.testing._runVisibilityPassForTest(true);
  assert.equal(icons.item('002320001').show, true);
  near(
    heightOf(icons.item('002320001').pos),
    85 + VESSEL_LIFT_M,
    'on its ground',
  );
  near(
    heightOf(layer.findByQuery('002320001').position),
    85 + VESSEL_LIFT_M,
    'found at',
  );
});

test('a station on ground below the sea surface stands on it, not on the sea', async () => {
  const ground = scriptedGround();
  ground.set(54.5, 10.2, -10);
  const { icons } = await setupVesselLayer(
    [observation('002320001', { type: 'Coast Station', speedMps: 0 })],
    { groundFloor: ground.groundFloor },
  );
  near(heightOf(icons.item('002320001').pos), -10 + VESSEL_LIFT_M, 'icon');
});

test('a station stands on the drawn 3D tiles once they are sampled under it', async () => {
  const ground = scriptedGround();
  // Bare earth at 50 m; the tiles drawn there (a quay) at 60 m.
  ground.set(54.5, 10.2, 50);
  ground.set(54.6, 10.2, 0);
  const asked = [];
  let tiles = null;
  const meshFloor = {
    sampleMeshFloorCells(viewer, points) {
      asked.push(...points);
      if (tiles !== null)
        for (const point of points)
          ground.groundFloor.reportValidatedMeshFloorCell(
            point.lat,
            point.lon,
            tiles,
          );
    },
  };
  const station = (observedAtMs) =>
    observation('002320001', {
      type: 'Coast Station',
      speedMps: 0,
      observedAtMs,
    });
  const ship = (observedAtMs) =>
    observation('366000002', { latitude: 54.6, type: '70', observedAtMs });
  const { icons, refresh } = await setupVesselLayer([station(500), ship(500)], {
    groundFloor: ground.groundFloor,
    meshFloor,
  });
  near(heightOf(icons.item('002320001').pos), 50 + VESSEL_LIFT_M, 'bare earth');
  // Only the station's cell is offered to the sampler, not the ship's.
  assert.ok(asked.length > 0);
  assert.ok(asked.every((point) => Math.abs(point.lat - 54.5) < 1e-6));
  // The tiles load: a reading lands, and the station moves onto it.
  tiles = 60;
  await refresh([station(600), ship(600)], 600);
  near(
    heightOf(icons.item('002320001').pos),
    60 + VESSEL_LIFT_M,
    'on the tiles',
  );
  // Sampled once it has a reading, it is not asked for again.
  const count = asked.length;
  await refresh([station(700), ship(700)], 700);
  assert.equal(asked.length, count);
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

/** The heights (metres) of the drawn trail's vertices. */
const trailHeights = (log) => log.trail.map(heightOf);

test("a SAR aircraft's trail is drawn at its altitude, and its unknown past is left out", async () => {
  const aircraft = (observedAtMs, latitude, altitudeM) =>
    observation('111232501', {
      latitude,
      type: '',
      speedMps: 70,
      altitudeM,
      altitudeDatum: 'gnss',
      observedAtMs,
    });
  const tracks = [];
  const { layer, icons, log, refresh, drawFrame } = await setupVesselLayer(
    [aircraft(500, 54.5, 450)],
    {
      track: (reference) => {
        tracks.push(reference);
        // The server's track holds positions only, no altitude.
        return [
          { latitude: 54.4, longitude: 10.2, observedAtMs: 300 },
          { latitude: 54.45, longitude: 10.2, observedAtMs: 400 },
        ];
      },
    },
  );
  assert.equal(layer.selectById('111232501'), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(tracks, ['111232501'], 'its track was asked for');
  // Backfill: the altitude-less past is not drawn along the sea.
  assert.equal(log.trail.length, 1);
  near(trailHeights(log)[0], 450, 'seed vertex');
  near(heightOf(icons.item('111232501').pos), 450, 'icon');
  // Live: each new fix adds a vertex at its own altitude.
  await refresh([aircraft(600, 54.55, 480)], 600);
  assert.equal(log.trail.length, 2);
  near(trailHeights(log)[1], 480, 'live vertex');
  // The Cockpit reads its altitude too.
  near(layer.getCockpitSubject().markHeightM, 480, 'cockpit mark');
  near(layer.getCockpitSubject().seaSurfaceHeightM, 480, 'cockpit surface');
  // A fix with no altitude adds no vertex, and no head runs down from the
  // last airborne vertex to where it is drawn now.
  await refresh([aircraft(700, 54.6, null)], 700);
  assert.equal(log.trail.length, 2);
  drawFrame();
  assert.equal(log.head, null);
});

test("a vessel's trail still splices its track on the sea", async () => {
  const { layer, log } = await setupVesselLayer(
    [observation('366000002', { type: '70' })],
    {
      track: () => [
        { latitude: 54.4, longitude: 10.2, observedAtMs: 300 },
        { latitude: 54.45, longitude: 10.2, observedAtMs: 400 },
      ],
    },
  );
  assert.equal(layer.selectById('366000002'), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(log.trail.length, 3);
});

/** A camera port that follows what it is given. */
const followingCamera = () => ({
  followed: null,
  follow(target) {
    this.followed = target;
  },
  cancelFlight() {},
  pose: () => null,
});

test('a share link names a station whose ground is not known: it is restored once the ground is, never at sea level', async () => {
  const ground = scriptedGround();
  const camera = followingCamera();
  const station = (latitude, observedAtMs) =>
    observation('002320001', {
      type: 'Coast Station',
      speedMps: 0,
      latitude,
      observedAtMs,
    });
  const { layer, refresh } = await setupVesselLayer([station(54.5, 500)], {
    groundFloor: ground.groundFloor,
    camera,
  });
  const restore = { origin: 'share-restore' };
  // Not selected or followed while it is not drawn: the restore asks again.
  assert.equal(layer.selectById('002320001', restore), false);
  assert.equal(layer.trackById('002320001', restore), false);
  assert.equal(layer.getSelectedInfo(), null);
  assert.equal(camera.followed, null);
  ground.set(54.5, 10.2, 120);
  layer.testing._runVisibilityPassForTest(true);
  assert.equal(layer.trackById('002320001', restore), true);
  near(heightOf(camera.followed.position()), 120 + VESSEL_LIFT_M, 'followed');
  near(heightOf(layer.getSelectedFix().position), 120 + VESSEL_LIFT_M, 'fix');
  // It reports from ground not known yet: nothing hands out a sea-level
  // stand-in for it.
  await refresh([station(54.8, 600)], 600);
  assert.equal(layer.getSelectedInfo()?.id, '002320001');
  assert.equal(camera.followed.position(), null);
  assert.equal(layer.getSelectedFix(), null);
  assert.equal(layer.getCockpitSubject(), null);
});

test('a station has no trail: no seed, no track, no live vertices, no head', async () => {
  const ground = scriptedGround();
  ground.set(54.5, 10.2, 120);
  ground.set(54.51, 10.2, 120);
  const tracks = [];
  const station = (latitude, observedAtMs) =>
    observation('002320001', {
      type: 'Coast Station',
      speedMps: 0,
      latitude,
      observedAtMs,
    });
  const { layer, log, refresh, drawFrame } = await setupVesselLayer(
    [station(54.5, 500)],
    {
      groundFloor: ground.groundFloor,
      track: (reference) => {
        tracks.push(reference);
        return [{ latitude: 54.4, longitude: 10.2, observedAtMs: 300 }];
      },
    },
  );
  assert.equal(layer.selectById('002320001'), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(tracks, [], 'its track is not asked for');
  assert.deepEqual(log.trail, []);
  // Its position corrected a kilometre north: still no trail.
  await refresh([station(54.51, 600)], 600);
  assert.deepEqual(log.trail, []);
  drawFrame();
  assert.equal(log.head ?? null, null);
});

test('a station cell whose tiles reading the gate keeps refusing is given up after STATION_FLOOR_MAX_REFUSALS tries', async () => {
  const ground = scriptedGround();
  ground.set(54.5, 10.2, 50);
  const asked = [];
  // Every probe is refused against the known bare earth.
  const meshFloor = {
    sampleMeshFloorCells(viewer, points, { refused } = {}) {
      asked.push(...points);
      refused?.push(...points);
    },
  };
  const station = (observedAtMs) =>
    observation('002320001', {
      type: 'Coast Station',
      speedMps: 0,
      observedAtMs,
    });
  const { icons, refresh } = await setupVesselLayer([station(500)], {
    groundFloor: ground.groundFloor,
    meshFloor,
  });
  for (let poll = 1; poll <= STATION_FLOOR_MAX_REFUSALS + 2; poll++)
    await refresh([station(500 + poll * 100)], 500 + poll * 100);
  assert.equal(asked.length, STATION_FLOOR_MAX_REFUSALS);
  // It keeps the bare earth.
  near(heightOf(icons.item('002320001').pos), 50 + VESSEL_LIFT_M, 'bare earth');
});
