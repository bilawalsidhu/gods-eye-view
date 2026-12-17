// Coast stations stand on the drawn ground and search-and-rescue aircraft fly
// at their reported altitude, through the layer's own placement and queries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { observation, setupVesselLayer } from './vesselLayerFixture.mjs';
import { createGroundFloor } from '../../services/groundFloor.js';
import {
  normalizeVesselObservation,
  vesselSnapshot,
} from '../../sources/live/vessels.js';
import { nonVesselKind } from '../../data/vesselTypes.js';
import { fromDegrees, toLonLatH } from '../../geo/ellipsoid.js';
import * as Cesium from 'cesium';
import { STATION_FLOOR_MAX_REFUSALS, VESSEL_LIFT_M } from './policy.js';
import { headlessCamera } from '../../render/cesium/cameraGoldens.js';
import { createCesiumCamera } from '../../render/cesium/camera.js';
import { nonVesselSprite } from '../../data/vesselSprites.js';
import { createVesselLayer } from './index.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { describeEntity, layerBreakdown } from '../../data/entityContext.js';
import {
  matchesVesselCategory,
  resolveVesselCategoryForRecord,
} from '../../data/spotlight.js';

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
  layer.testing.parts.rendering.prepareRecordVisual(
    layer.testing.vesselState.state.records.byId.get('366000002') ?? null,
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
  layer.testing.parts.rendering.updateVisibility(true);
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

/** A camera port looking straight down from `heightM` over `lat`/`lon`, which a test moves. */
const cameraOver = (lat, lon, heightM) => ({
  followed: null,
  follow(target) {
    this.followed = target;
  },
  cancelFlight() {},
  lat,
  lon,
  heightM,
  pose() {
    return {
      lat: this.lat,
      lon: this.lon,
      height: this.heightM,
      position: fromDegrees(this.lon, this.lat, this.heightM),
      heading: 0,
      pitch: -Math.PI / 2,
      roll: 0,
    };
  },
});

test('from a whole-globe view no station asks for its ground; coming down asks, and it stands on it', async () => {
  const ground = scriptedGround();
  const camera = cameraOver(54.5, 10.2, 23_000_000);
  const { layer, icons, refresh } = await setupVesselLayer(
    [observation('002320001', { type: 'Coast Station', speedMps: 0 })],
    { groundFloor: ground.groundFloor, camera },
  );
  const asks = () =>
    ground.asked.filter(
      (cell) =>
        Math.abs(cell.lat - 54.5) < 1e-6 && Math.abs(cell.lon - 10.2) < 1e-6,
    ).length;
  assert.equal(asks(), 0, 'no terrain asked for from orbit');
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
  assert.equal(asks(), 0, 'nor at the next poll');
  assert.equal(icons.item('002320001').show, false);
  // A share link's restore asks for its ground, and is refused until it lands.
  const restore = { origin: 'share-restore' };
  assert.equal(layer.selectById('002320001', restore), false);
  assert.equal(asks(), 1, 'the restore asks for it');
  // That lookup finds nothing; the next poll, still from orbit, asks nothing.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await refresh(
    [
      observation('002320001', {
        type: 'Coast Station',
        speedMps: 0,
        observedAtMs: 700,
      }),
    ],
    700,
  );
  assert.equal(asks(), 1, 'not from orbit');
  // Down to where stations are drawn, in that poll: its ground is asked for again.
  camera.heightM = 20_000;
  layer.testing.parts.rendering.updateVisibility(true);
  assert.equal(asks(), 2, 'asked on coming down');
  assert.equal(icons.item('002320001').show, false, 'not at sea level');
  ground.set(54.5, 10.2, 85);
  layer.testing.parts.rendering.updateVisibility(true);
  assert.equal(icons.item('002320001').show, true);
  near(
    heightOf(icons.item('002320001').pos),
    85 + VESSEL_LIFT_M,
    'on its ground',
  );
  assert.equal(layer.selectById('002320001', restore), true);
});

test('a station picked from a whole-globe view is picked at once, asks for its ground, and is drawn on it once it lands', async () => {
  const ground = scriptedGround();
  const camera = cameraOver(54.5, 10.2, 23_000_000);
  const { layer, icons } = await setupVesselLayer(
    [observation('002320001', { type: 'Coast Station', speedMps: 0 })],
    { groundFloor: ground.groundFloor, camera },
  );
  assert.equal(ground.asked.length, 0);
  // A search or Context row picks it at once; its ground is asked for then.
  assert.equal(layer.pickById('002320001', { center: false }), true);
  assert.equal(layer.getSelectedInfo()?.id, '002320001');
  assert.equal(ground.asked.length, 1, 'asked when picked');
  ground.set(54.5, 10.2, 40);
  layer.testing.parts.rendering.updateVisibility(true);
  assert.equal(icons.item('002320001').show, true, 'drawn selected from orbit');
  near(
    heightOf(icons.item('002320001').pos),
    40 + VESSEL_LIFT_M,
    'on its ground',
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

test('a SAR aircraft far from the camera asks for no ground; near it, once, and it stands on it', async () => {
  const ground = scriptedGround();
  // A parked one, as the feed sends it: no altitude, not moving.
  const { records } = vesselSnapshot({
    rows: [
      {
        mmsi: '111232503',
        lat: 54.5,
        lon: 10.2,
        speed: 0,
        course: 0,
        last_position_epoch: 0.5,
      },
    ],
  });
  // Over the North Sea, about 290 km west: too far for its ground to show.
  const camera = cameraOver(54.5, 5.7, 23_000_000);
  const { layer, icons } = await setupVesselLayer(records, {
    groundFloor: ground.groundFloor,
    camera,
  });
  const asks = () =>
    ground.asked.filter(
      (cell) =>
        Math.abs(cell.lat - 54.5) < 1e-6 && Math.abs(cell.lon - 10.2) < 1e-6,
    ).length;
  layer.testing.parts.rendering.updateVisibility(true);
  assert.equal(asks(), 0, 'no terrain asked for from orbit');
  // Drawn there all the same, at the vessels' height.
  assert.equal(icons.item('111232503').show, true);
  near(heightOf(icons.item('111232503').pos), VESSEL_LIFT_M, 'at sea level');
  // The camera comes over it: its ground is asked for once.
  camera.lon = 10.2;
  camera.heightM = 20_000;
  layer.testing.parts.rendering.updateVisibility(true);
  layer.testing.parts.rendering.updateVisibility(true);
  assert.equal(asks(), 1, 'asked once on coming near');
  ground.set(54.5, 10.2, 80);
  layer.testing.parts.rendering.updateVisibility(true);
  near(
    heightOf(icons.item('111232503').pos),
    80 + VESSEL_LIFT_M,
    'on its ground',
  );
});

test('a SAR aircraft with no drawn place, or moved to a new cell, still asks for its ground near the camera', async () => {
  const ground = scriptedGround();
  const row = (lat, observedAt) => ({
    mmsi: '111232505',
    lat,
    lon: 10.2,
    speed: 0,
    course: 0,
    last_position_epoch: observedAt,
  });
  const { records } = vesselSnapshot({ rows: [row(54.5, 0.5)] });
  // Far off in orbit: no ground asked for.
  const camera = cameraOver(54.5, 5.7, 23_000_000);
  const { layer, refresh } = await setupVesselLayer(records, {
    groundFloor: ground.groundFloor,
    camera,
  });
  const rendering = layer.testing.parts.rendering;
  const askedAt = (lat) =>
    ground.asked.filter(
      (cell) =>
        Math.abs(cell.lat - lat) < 1e-6 && Math.abs(cell.lon - 10.2) < 1e-6,
    ).length;
  rendering.updateVisibility(true);
  assert.equal(askedAt(54.5), 0, 'not from orbit');
  // A geoid refresh leaves it with no drawn place; the camera comes near:
  // its reported place is asked for.
  const visual = rendering.getVisual(
    layer.testing.vesselState.state.records.all[0],
  );
  visual.drawnLat = Number.NaN;
  visual.drawnLon = Number.NaN;
  camera.lon = 10.2;
  camera.heightM = 20_000;
  rendering.updateVisibility(true);
  assert.equal(askedAt(54.5), 1, 'asked at its reported place');
  // It reports from a new cell: that one is asked for too.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const { records: moved } = vesselSnapshot({ rows: [row(54.6, 1)] });
  await refresh(moved, 1000);
  rendering.updateVisibility(true);
  assert.ok(askedAt(54.6) >= 1, 'its new cell is asked for');
});

test('a SAR aircraft selected from orbit asks for its ground', async () => {
  const ground = scriptedGround();
  const { records } = vesselSnapshot({
    rows: [
      {
        mmsi: '111232504',
        lat: 54.5,
        lon: 10.2,
        speed: 0,
        course: 0,
        last_position_epoch: 0.5,
      },
    ],
  });
  const { layer } = await setupVesselLayer(records, {
    groundFloor: ground.groundFloor,
    camera: cameraOver(-30, 150, 23_000_000),
  });
  assert.equal(ground.asked.length, 0);
  assert.equal(layer.selectById('111232504'), true);
  layer.testing.parts.rendering.updateVisibility(true);
  assert.ok(ground.asked.length >= 1, 'asked once selected');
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

test('a non-standard MMSI SAR aircraft or helicopter lifts over land and renders an aircraft sprite without a ship hull', async () => {
  const ground = scriptedGround();
  ground.set(54.5, 10.2, 120);
  ground.set(54.6, 10.2, 120);
  ground.set(54.7, 10.2, 120);
  const { layer, icons } = await setupVesselLayer(
    [
      observation('31937', {
        name: 'SAR 31937',
        type: 'SAR Aircraft',
        latitude: 54.5,
        longitude: 10.2,
        speedMps: 60,
        lengthM: 20,
      }),
      observation('31938', {
        name: 'RESCUE HELI',
        type: 'SAR Helicopter',
        latitude: 54.6,
        longitude: 10.2,
        speedMps: 45,
        altitudeM: 350,
        altitudeDatum: 'gnss',
      }),
      observation('31939', {
        name: 'SAR MSG9',
        type: '',
        latitude: 54.7,
        longitude: 10.2,
        speedMps: 50,
        altitudeM: 420,
        altitudeDatum: 'gnss',
      }),
      observation('31941', {
        name: 'BROAD HELI',
        type: 'Unknown',
        typeBroad: 'Helicopter',
        latitude: 54.5,
        longitude: 10.2,
        speedMps: 45,
      }),
    ],
    { groundFloor: ground.groundFloor },
  );
  // SAR 31937 (no altitude reported): lifted onto drawn ground over land,
  // drawn as the turboprop glyph, not a ship hull, and turned with course.
  near(
    heightOf(icons.item('31937').pos),
    120 + VESSEL_LIFT_M,
    'SAR 31937 over land',
  );
  assert.equal(icons.item('31937').image, nonVesselSprite('aircraft'));
  assert.equal(icons.item('31937').rotationMode, 'course');
  assert.equal(icons.item('31937').trueSizeM, undefined);
  assert.equal(
    layer.testing.parts.rendering.isAirborneMark(
      layer.testing.vesselState.state.records.byId.get('31937'),
    ),
    true,
  );
  // Helicopter type uses the helicopter glyph and flies at its altitudeM.
  near(heightOf(icons.item('31938').pos), 350, 'SAR helicopter altitude');
  assert.equal(
    icons.item('31938').image,
    nonVesselSprite('aircraft', 'SAR Helicopter'),
  );
  // Broad type 'Helicopter' behind 'Unknown' detailed type still uses helicopter glyph.
  assert.equal(icons.item('31941').image, nonVesselSprite('helicopter'));
  // Message 9 altitudeM fallback classifies untyped non-standard MMSI as aircraft.
  near(heightOf(icons.item('31939').pos), 420, 'Message 9 altitudeM fallback');
  assert.equal(icons.item('31939').image, nonVesselSprite('aircraft'));
  // Cross-path consistency: altitude-only aircraft is Service in layer, Context and Spotlight.
  const analyst = layer.getAnalystRecords();
  const msg9Analyst = analyst.find((r) => r.vesselId === '31939');
  assert.equal(msg9Analyst?.vesselCategory, 'service');
  assert.equal(msg9Analyst?.altitudeM, 420);
  const layerEntry = {
    id: 'ais-live-vessels',
    name: 'Vessels',
    enabled: true,
    module: { getAnalystRecords: () => [msg9Analyst] },
  };
  const fakeManager = {
    getLayer: (id) => (id === 'ais-live-vessels' ? layerEntry : null),
    getLayerEntries: () => [['ais-live-vessels', layerEntry]],
    layers: new Map([['ais-live-vessels', layerEntry]]),
  };
  const breakdown = layerBreakdown(fakeManager, 'ais-live-vessels');
  assert.deepEqual(
    breakdown.splits[0].parts.map((part) => [part.label, part.count]),
    [['Service', 1]],
  );
  const card = describeEntity(fakeManager, {
    layerId: 'ais-live-vessels',
    id: 'SAR MSG9',
  });
  assert.equal(card?.modelSubject?.altitudeM, 420);
  const detectable = layer
    .getDetectableObjects()
    .find((item) => item.sourceId === '31939');
  assert.equal(resolveVesselCategoryForRecord(detectable), 'service');
  assert.equal(matchesVesselCategory(detectable, 'service'), true);
  assert.equal(matchesVesselCategory(detectable, 'other'), false);
  // Cached classification invalidates when altitudeM arrives on a later refresh.
  const {
    layer: refreshedLayer,
    icons: refreshedIcons,
    refresh,
  } = await setupVesselLayer(
    [observation('31940', { name: 'SAR LATE', type: '', latitude: 54.5 })],
    { groundFloor: ground.groundFloor },
  );
  assert.equal(
    refreshedLayer.testing.parts.rendering.isAirborneMark(
      refreshedLayer.testing.vesselState.state.records.byId.get('31940'),
    ),
    false,
  );
  await refresh(
    [
      observation('31940', {
        name: 'SAR LATE',
        type: '',
        latitude: 54.5,
        altitudeM: 380,
        altitudeDatum: 'gnss',
        observedAtMs: 600,
      }),
    ],
    600,
  );
  assert.equal(
    refreshedLayer.testing.parts.rendering.isAirborneMark(
      refreshedLayer.testing.vesselState.state.records.byId.get('31940'),
    ),
    true,
  );
  near(heightOf(refreshedIcons.item('31940').pos), 380, 'refreshed altitudeM');
  assert.equal(refreshedIcons.item('31940').image, nonVesselSprite('aircraft'));
});

test('with iconTrueSize enabled a length-bearing SAR aircraft keeps its symbol while a ship takes a hull quad', async () => {
  const noop = () => {};
  const drawn = new Map();
  const viewer = {};
  bindRenderer(viewer, {
    capabilities: new Set(['iconTrueSize']),
    draw: {
      icons: () => ({
        id: 'true-size-icons',
        show: true,
        upsert: (item) => drawn.set(item.id, item),
        upsertMany: (items) => {
          for (const item of items) drawn.set(item.id, item);
        },
        remove: (id) => drawn.delete(id),
        dispose: noop,
      }),
    },
    frame: { on: () => noop },
  });
  const fleet = [
    observation('31937', {
      name: 'SAR 31937',
      type: 'SAR Aircraft',
      lengthM: 20,
    }),
    observation('366000002', {
      name: 'CARGO SHIP',
      type: '70',
      lengthM: 200,
    }),
  ];
  const layer = createVesselLayer({
    source: {
      async getSnapshot() {
        return {
          records: fleet,
          source: 'Fixture vessels',
          complete: true,
          stale: false,
          freshness: 'current',
          observedAtMs: 500,
          transportStatus: 'live',
          rawRowCount: fleet.length,
        };
      },
    },
    services: {
      context: {
        clearSelectedEntityContextForLayer: noop,
        registerEntityContext: () => null,
      },
      trails: {
        createTrail: () => ({
          setPositions: noop,
          setHead: noop,
          clear: noop,
          destroy: noop,
          setVisible: noop,
        }),
      },
      labels: { formatKnots: (knots) => `${knots} kt` },
      picking: { unregisterPickOwner: noop },
      overlay: {
        setOverlayEntries: noop,
        setOverlaySourceVisible: noop,
        clearOverlaySource: noop,
      },
      geoid: {},
      sprites: {},
      focus: {
        focusNowMs: (now) => now,
        getFocusTarget: () => null,
        focusPassIsNeeded: () => false,
        forgetSpriteFocus: noop,
      },
      worldFocus: { requestWorldFocus: noop },
      render: {
        holdContinuousRender: noop,
        releaseContinuousRender: noop,
        governorRequestRender: noop,
      },
    },
  });
  layer.testing._setVesselStateForTest({ viewer, icons: null });
  layer.testing._setAisRuntimeForTest({
    now: () => 1000,
    setTimeout,
    clearTimeout,
  });
  layer.testing.parts.rendering.ensureCollections(viewer);
  await layer.update();
  const shipItem = layer.testing.vesselState.state.icons.item('366000002');
  const sarItem = layer.testing.vesselState.state.icons.item('31937');
  assert.ok(shipItem?.trueSizeM > 200, `ship trueSizeM=${shipItem?.trueSizeM}`);
  assert.equal(shipItem?.alignGroundPlane, true);
  assert.equal(sarItem?.trueSizeM, undefined);
  assert.equal(sarItem?.alignGroundPlane, undefined);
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
  layer.testing.parts.rendering.updateVisibility(true);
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

/** A mesh floor sampler that keeps each call's points and callbacks, so a
 *  test reports its probes when it likes: frames later, as the real one may. */
function deferredMeshFloor() {
  const calls = [];
  return {
    calls,
    meshFloor: {
      sampleMeshFloorCells(viewer, points, options = {}) {
        calls.push({ points: points.slice(), ...options });
      },
    },
    /** Report every pending call's points as refused, oldest call first. */
    refuseAll() {
      for (const call of calls.splice(0))
        for (const point of call.points) call.onRefused?.(point);
    },
  };
}

const coastStation = (observedAtMs) =>
  observation('002320001', {
    type: 'Coast Station',
    speedMps: 0,
    observedAtMs,
  });

test('a station cell whose tiles reading the gate keeps refusing is given up after STATION_FLOOR_MAX_REFUSALS tries, its refusals told frames later', async () => {
  const ground = scriptedGround();
  ground.set(54.5, 10.2, 50);
  const sampler = deferredMeshFloor();
  const { icons, refresh } = await setupVesselLayer([coastStation(500)], {
    groundFloor: ground.groundFloor,
    meshFloor: sampler.meshFloor,
  });
  let offered = sampler.calls.length;
  assert.ok(offered >= 1, 'the station is offered');
  assert.ok(Array.isArray(sampler.calls[0].sets), 'with its own draw sets');
  // Each poll's refusal arrives only after the call has returned.
  for (let poll = 1; poll <= STATION_FLOOR_MAX_REFUSALS + 2; poll++) {
    sampler.refuseAll();
    await refresh([coastStation(500 + poll * 100)], 500 + poll * 100);
    offered += sampler.calls.length;
  }
  assert.equal(offered, STATION_FLOOR_MAX_REFUSALS);
  // It keeps the bare earth.
  near(heightOf(icons.item('002320001').pos), 50 + VESSEL_LIFT_M, 'bare earth');
});

test('a refusal told after the layer is disabled is not counted', async () => {
  const ground = scriptedGround();
  ground.set(54.5, 10.2, 50);
  const sampler = deferredMeshFloor();
  const { layer, viewer, icons, refresh } = await setupVesselLayer(
    [coastStation(500)],
    { groundFloor: ground.groundFloor, meshFloor: sampler.meshFloor },
  );
  let time = 500;
  const poll = async () => {
    time += 100;
    await refresh([coastStation(time)], time);
  };
  // Two refusals counted; the third call's is still out when the layer goes.
  for (let i = 0; i < STATION_FLOOR_MAX_REFUSALS - 1; i++) {
    sampler.refuseAll();
    await poll();
  }
  const late = sampler.calls.splice(0);
  assert.equal(late.length, 1);
  layer.disable();
  layer.testing._setVesselStateForTest({
    viewer,
    icons,
  });
  for (const call of late)
    for (const point of call.points) call.onRefused?.(point);
  // The cell starts over: offered STATION_FLOOR_MAX_REFUSALS times again.
  let offered = 0;
  for (let i = 0; i < STATION_FLOOR_MAX_REFUSALS + 2; i++) {
    await poll();
    offered += sampler.calls.length;
    sampler.refuseAll();
  }
  assert.equal(offered, STATION_FLOOR_MAX_REFUSALS);
});

test('probes that find no tiles, or are refused while the bare earth is cold, never give a station cell up', async () => {
  const ground = scriptedGround();
  ground.set(54.5, 10.2, 50);
  const sampler = deferredMeshFloor();
  const { refresh } = await setupVesselLayer([coastStation(500)], {
    groundFloor: ground.groundFloor,
    meshFloor: sampler.meshFloor,
  });
  let offered = sampler.calls.length;
  for (let poll = 1; poll <= STATION_FLOOR_MAX_REFUSALS + 3; poll++) {
    // The sampler tells only onMissed for these: no onRefused.
    for (const call of sampler.calls.splice(0))
      for (const point of call.points) call.onMissed?.(point);
    await refresh([coastStation(500 + poll * 100)], 500 + poll * 100);
    offered += sampler.calls.length;
  }
  assert.equal(offered, STATION_FLOOR_MAX_REFUSALS + 4);
});

/** A query port that projects as the production one does: it reads the
 *  position it is given, so a null one throws. */
const projectingQuery = () => ({
  project: (position) => ({ x: 100 + position.x * 0, y: 100 }),
  projectMany(xyz, out) {
    for (let i = 0; i < out.length; i += 2) {
      out[i] = 100 + (i / 2) * 200;
      out[i + 1] = 100;
    }
  },
});

test('a selected station whose ground is no longer known has no card, and gets it back once the ground lands', async () => {
  const ground = scriptedGround();
  ground.set(54.5, 10.2, 120);
  ground.set(54.6, 10.2, 0);
  const station = (latitude, observedAtMs) =>
    observation('002320001', {
      type: 'Coast Station',
      speedMps: 0,
      latitude,
      observedAtMs,
    });
  const ship = (observedAtMs) =>
    observation('366000002', { latitude: 54.6, type: '70', observedAtMs });
  const { layer, log, refresh, record } = await setupVesselLayer(
    [station(54.5, 500), ship(500)],
    { groundFloor: ground.groundFloor, query: projectingQuery() },
  );
  assert.equal(layer.selectById('002320001'), true);
  const cards = () => {
    log.entries.length = 0;
    layer.testing.parts.rendering.updateClusteredLabels([record('366000002')]);
    return (log.entries.at(-1) ?? []).map((entry) => entry.id);
  };
  const stationCard = (ids) => ids.some((id) => id.includes('002320001'));
  assert.ok(stationCard(cards()), 'carded on known ground');
  // Its position corrected into a cell whose ground is not known.
  await refresh([station(54.8, 600), ship(600)], 600);
  layer.testing.parts.rendering.updateVisibility(true);
  const ids = cards();
  assert.equal(stationCard(ids), false, 'no card while not drawn');
  // Unselected vessels publish no ambient card: detection callouts label them.
  assert.equal(ids.includes('366000002'), false, 'no ambient ship card');
  assert.equal(layer.getSelectedInfo()?.id, '002320001', 'still selected');
  ground.set(54.8, 10.2, 90);
  layer.testing.parts.rendering.updateVisibility(true);
  assert.ok(stationCard(cards()), 'carded again');
});

test("the follow camera holds while a followed station's ground is not known, not at its hidden icon", async () => {
  const ground = scriptedGround();
  ground.set(54.5, 10.2, 120);
  const camera = followingCamera();
  const station = (latitude, observedAtMs) =>
    observation('002320001', {
      type: 'Coast Station',
      speedMps: 0,
      latitude,
      observedAtMs,
    });
  const drawSet = {
    id: 'vessel-icons',
    show: true,
    upsert() {},
    remove() {},
    dispose() {},
  };
  const { layer, refresh } = await setupVesselLayer([station(54.5, 500)], {
    groundFloor: ground.groundFloor,
    camera,
    drawSet,
  });
  assert.equal(layer.trackById('002320001'), true);
  const target = camera.followed;
  assert.deepEqual(target.item, { set: 'vessel-icons', id: '002320001' });
  // The production follow over a headless camera, whose draw port still
  // holds the hidden icon at a provisional place on the sea.
  const { scene, camera: cesiumCamera } = headlessCamera();
  for (const name of ['preUpdate', 'postUpdate', 'preRender', 'postRender'])
    scene[name] = new Cesium.Event();
  scene.requestRender = () => {};
  scene.screenSpaceCameraController = {
    inertiaZoom: 0.8,
    minimumZoomDistance: 1,
  };
  const entities = new Cesium.EntityCollection();
  let tracked;
  const widget = {
    scene,
    camera: cesiumCamera,
    entities,
    clock: { currentTime: Cesium.JulianDate.fromDate(new Date(0)) },
    trackedEntityChanged: new Cesium.Event(),
    get trackedEntity() {
      return tracked;
    },
    set trackedEntity(value) {
      tracked = value;
    },
  };
  const provisional = Cesium.Cartesian3.fromDegrees(10.2, 54.8, 3);
  const { port } = createCesiumCamera({
    scene,
    camera: cesiumCamera,
    widget,
    report: (error) => {
      throw error;
    },
    itemPosition: (item) =>
      item.id === '002320001' ? Cesium.Cartesian3.clone(provisional) : null,
  });
  port.follow(target);
  const followedAt = () =>
    entities.values[0].position.getValue(widget.clock.currentTime);
  assert.ok(followedAt(), 'followed at its item on known ground');
  // Its position corrected into a cell whose ground is not known: the
  // camera is given no position, not the hidden icon's.
  await refresh([station(54.8, 600)], 600);
  assert.equal(followedAt() ?? null, null);
  // The ground lands: it is followed at its drawn item again.
  ground.set(54.8, 10.2, 90);
  layer.testing.parts.rendering.updateVisibility(true);
  assert.ok(
    Cesium.Cartesian3.equals(followedAt(), provisional),
    'at its drawn item',
  );
});

test('AIS altitude sentinel 4095 is rejected at the snapshot boundary and analyst record while sarAircraft survives independently', async () => {
  const sentinelObs = normalizeVesselObservation({
    mmsi: '31937',
    name: 'SHIP 31937',
    lat: 54.5,
    lon: 10.2,
    type: '',
    altitude: 4095,
    last_position_epoch: 500,
  });
  assert.equal(sentinelObs.altitudeM, null);
  assert.equal(sentinelObs.altitudeDatum, 'sea-surface');
  assert.equal(nonVesselKind(sentinelObs), null);

  const sarNoAltObs = normalizeVesselObservation({
    mmsi: '31938',
    name: 'SAR 31938',
    lat: 54.6,
    lon: 10.3,
    type: '',
    altitude: 4095,
    sarAircraft: true,
    last_position_epoch: 500,
  });
  assert.equal(sarNoAltObs.altitudeM, null);
  assert.equal(sarNoAltObs.sarAircraft, true);
  assert.equal(nonVesselKind(sarNoAltObs), 'aircraft');

  const { layer, record } = await setupVesselLayer([sentinelObs, sarNoAltObs]);
  // Also simulate a raw 4095 injected onto a stored record to verify queries/context reject it.
  const storedSentinel = record('31937');
  storedSentinel.altitudeM = 4095;

  const layerEntry = {
    id: 'ais-live-vessels',
    name: 'Vessels',
    enabled: true,
    module: layer,
  };
  const fakeManager = {
    getLayer: (id) => (id === 'ais-live-vessels' ? layerEntry : null),
    getLayerEntries: () => [['ais-live-vessels', layerEntry]],
    layers: new Map([['ais-live-vessels', layerEntry]]),
  };
  const analyst = layer.getAnalystRecords();
  const sentinelAnalyst = analyst.find((r) => r.mmsi === '31937');
  assert.equal(sentinelAnalyst.altitudeM, undefined);
  assert.equal(sentinelAnalyst.vesselCategory, 'other');
  assert.equal(resolveVesselCategoryForRecord(sentinelAnalyst), 'other');
  assert.equal(matchesVesselCategory(sentinelAnalyst, 'service'), false);
  const sentinelCard = describeEntity(fakeManager, {
    layerId: 'ais-live-vessels',
    id: 'SHIP 31937',
  });
  assert.equal(sentinelCard?.modelSubject?.altitudeM, undefined);
  assert.equal(nonVesselKind(sentinelCard?.modelSubject), null);

  const sarAnalyst = analyst.find((r) => r.mmsi === '31938');
  assert.equal(sarAnalyst.altitudeM, undefined);
  assert.equal(sarAnalyst.sarAircraft, true);
  assert.equal(sarAnalyst.vesselCategory, 'service');
  assert.equal(matchesVesselCategory(sarAnalyst, 'service'), true);
  const sarCard = describeEntity(fakeManager, {
    layerId: 'ais-live-vessels',
    id: 'SAR 31938',
  });
  assert.equal(sarCard?.modelSubject?.altitudeM, undefined);
  assert.equal(sarCard?.modelSubject?.sarAircraft, true);
  assert.equal(nonVesselKind(sarCard?.modelSubject), 'aircraft');
});

test('a station and a parked SAR aircraft left with no drawn place by a geoid refresh stand on their ground once it lands', async () => {
  const ground = scriptedGround();
  // A parked aircraft, as the feed sends it: no altitude, not moving.
  const { records } = vesselSnapshot({
    rows: [
      {
        mmsi: '111232503',
        lat: 54.6,
        lon: 10.2,
        speed: 0,
        course: 0,
        last_position_epoch: 0.5,
      },
    ],
  });
  // Far off in orbit: neither asks for its ground.
  const camera = cameraOver(54.5, 5.7, 23_000_000);
  const { layer, icons } = await setupVesselLayer(
    [
      observation('002320001', { type: 'Coast Station', speedMps: 0 }),
      ...records,
    ],
    { groundFloor: ground.groundFloor, camera },
  );
  const rendering = layer.testing.parts.rendering;
  rendering.updateVisibility(true);
  assert.equal(ground.asked.length, 0, 'no terrain asked for from orbit');
  // The geoid grid warms: every row is placed again, with no drawn place.
  layer.testing.parts.tracking.refloorVesselRecords();
  // Down over them: both ask for their ground, at their reported places.
  camera.lon = 10.2;
  camera.heightM = 20_000;
  rendering.updateVisibility(true);
  // The lookups run (a second cell rides the batch after the first).
  await new Promise((resolve) => setTimeout(resolve, 0));
  const askedAt = (lat) =>
    ground.asked.filter(
      (cell) =>
        Math.abs(cell.lat - lat) < 1e-6 && Math.abs(cell.lon - 10.2) < 1e-6,
    ).length;
  assert.ok(askedAt(54.5) >= 1, 'the station asked');
  assert.ok(askedAt(54.6) >= 1, 'the aircraft asked');
  assert.equal(icons.item('002320001').show, false, 'not at sea level');
  // Their ground lands: the next passes stand them on it, before any poll.
  ground.set(54.5, 10.2, 80);
  ground.set(54.6, 10.2, 80);
  for (let pass = 0; pass < 3; pass += 1) rendering.updateVisibility(true);
  assert.equal(icons.item('002320001').show, true, 'the station is drawn');
  near(
    heightOf(icons.item('002320001').pos),
    80 + VESSEL_LIFT_M,
    'the station on its ground',
  );
  near(
    heightOf(icons.item('111232503').pos),
    80 + VESSEL_LIFT_M,
    'the aircraft on its ground',
  );
});

test('two SAR aircraft in one ground cell ask for it once in a pass', async () => {
  const ground = scriptedGround();
  const parked = (mmsi) => ({
    mmsi,
    lat: 54.5,
    lon: 10.2,
    speed: 0,
    course: 0,
    last_position_epoch: 0.5,
  });
  const { records } = vesselSnapshot({
    rows: [parked('111232503'), parked('111232504')],
  });
  const camera = cameraOver(54.5, 5.7, 23_000_000);
  const { layer } = await setupVesselLayer(records, {
    groundFloor: ground.groundFloor,
    camera,
  });
  const rendering = layer.testing.parts.rendering;
  rendering.updateVisibility(true);
  assert.equal(ground.asked.length, 0, 'no terrain asked for from orbit');
  camera.lon = 10.2;
  camera.heightM = 20_000;
  rendering.updateVisibility(true);
  // A cell asked again while its lookup runs is looked up again after it.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ground.asked.length, 1, 'one lookup for their one cell');
});

/** Parked search-and-rescue aircraft rows at `lat`/`lon`, as the feed sends them. */
const parkedAircraft = (places) =>
  vesselSnapshot({
    rows: places.map(([mmsi, lat, lon]) => ({
      mmsi,
      lat,
      lon,
      speed: 0,
      course: 0,
      last_position_epoch: 0.5,
    })),
  }).records;

/** A query port and canvas under which the vessels are thinned: 1200×800,
 *  everything projected inside it. */
const thinningView = () => ({
  query: {
    project: () => ({ x: 600, y: 400 }),
    projectMany(xyz, out) {
      for (let i = 0; i < out.length; i += 2) {
        out[i] = 600;
        out[i + 1] = 400;
      }
    },
  },
  canvas: { clientWidth: 1200, clientHeight: 800 },
});

test('two SAR aircraft in one ground cell ask for it once while the vessels are thinned, after a geoid refresh', async () => {
  const ground = scriptedGround();
  const camera = cameraOver(54.5, 5.7, 23_000_000);
  const { layer } = await setupVesselLayer(
    parkedAircraft([
      ['111232503', 54.5, 10.2],
      ['111232504', 54.5, 10.2],
    ]),
    { groundFloor: ground.groundFloor, camera, ...thinningView() },
  );
  const rendering = layer.testing.parts.rendering;
  rendering.updateVisibility(true);
  assert.equal(ground.asked.length, 0, 'no terrain asked for from orbit');
  layer.testing.parts.tracking.refloorVesselRecords();
  camera.lon = 10.2;
  camera.heightM = 100_000;
  rendering.updateVisibility(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ground.asked.length, 1, 'one lookup for their one cell');
});

test('a station and a SAR aircraft in one ground cell ask for it once', async () => {
  const ground = scriptedGround();
  const camera = cameraOver(54.5, 5.7, 23_000_000);
  const { layer } = await setupVesselLayer(
    [
      observation('002320001', { type: 'Coast Station', speedMps: 0 }),
      ...parkedAircraft([['111232503', 54.5, 10.2]]),
    ],
    { groundFloor: ground.groundFloor, camera },
  );
  const rendering = layer.testing.parts.rendering;
  rendering.updateVisibility(true);
  assert.equal(ground.asked.length, 0, 'no terrain asked for from orbit');
  // Down to where stations are drawn, over both.
  camera.lon = 10.2;
  camera.heightM = 20_000;
  rendering.updateVisibility(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ground.asked.length, 1, 'one lookup for their one cell');
});

test('two SAR aircraft either side of the prime meridian in its one ground cell ask for it once', async () => {
  const ground = scriptedGround();
  const camera = cameraOver(54.5, -4.5, 23_000_000);
  const { layer } = await setupVesselLayer(
    parkedAircraft([
      ['111232503', 54.5, -0.0001],
      ['111232504', 54.5, 0.0001],
    ]),
    { groundFloor: ground.groundFloor, camera },
  );
  const rendering = layer.testing.parts.rendering;
  rendering.updateVisibility(true);
  assert.equal(ground.asked.length, 0, 'no terrain asked for from orbit');
  camera.lon = 0;
  camera.heightM = 20_000;
  rendering.updateVisibility(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ground.asked.length, 1, 'one lookup for their one cell');
});

test('a station whose ground is known gets its drawn place back after a geoid refresh, and the tiles are offered only real places', async () => {
  const ground = scriptedGround();
  ground.set(54.5, 10.2, 50);
  const offered = [];
  const meshFloor = {
    sampleMeshFloorCells(viewer, points) {
      offered.push(...points);
    },
  };
  const { layer, icons } = await setupVesselLayer(
    [observation('002320001', { type: 'Coast Station', speedMps: 0 })],
    { groundFloor: ground.groundFloor, meshFloor },
  );
  const rendering = layer.testing.parts.rendering;
  near(heightOf(icons.item('002320001').pos), 50 + VESSEL_LIFT_M, 'placed');
  layer.testing.parts.tracking.refloorVesselRecords();
  const visual = rendering.getVisual(
    layer.testing.vesselState.state.records.all[0],
  );
  // Straight after the refresh, with no drawn place yet: its reported one.
  assert.ok(Number.isNaN(visual.drawnLat), 'no drawn place yet');
  offered.length = 0;
  rendering.sampleStationGround();
  assert.ok(offered.length >= 1, 'its cell is offered');
  for (const point of offered) {
    assert.ok(Number.isFinite(point.lat), `offered lat ${point.lat}`);
    assert.ok(Number.isFinite(point.lon), `offered lon ${point.lon}`);
  }
  rendering.updateVisibility(true);
  assert.ok(Number.isFinite(visual.drawnLat), 'its drawn place is back');
  assert.ok(Number.isFinite(visual.drawnLon), 'its drawn place is back');
  near(heightOf(icons.item('002320001').pos), 50 + VESSEL_LIFT_M, 'still');
});

test('a parked SAR aircraft asks for its unknown ground once across geoid refreshes, and again at the next poll', async () => {
  const ground = scriptedGround();
  const row = (observedAt) => ({
    mmsi: '111232503',
    lat: 54.5,
    lon: 10.2,
    speed: 0,
    course: 0,
    last_position_epoch: observedAt,
  });
  const camera = cameraOver(54.5, 10.2, 20_000);
  const { layer, refresh } = await setupVesselLayer(
    vesselSnapshot({ rows: [row(0.5)] }).records,
    { groundFloor: ground.groundFloor, camera },
  );
  const rendering = layer.testing.parts.rendering;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  rendering.updateVisibility(true);
  await settle();
  const counts = [ground.asked.length];
  // Two geoid refreshes, each followed by visibility passes: the cell asked
  // for already, it is placed again but not asked for again.
  for (let refresh = 0; refresh < 2; refresh += 1) {
    layer.testing.parts.tracking.refloorVesselRecords();
    rendering.updateVisibility(true);
    rendering.updateVisibility(true);
    await settle();
    counts.push(ground.asked.length);
  }
  assert.deepEqual(counts, [1, 1, 1], 'one lookup across the refreshes');
  // The lookup found nothing: the next poll asks again.
  await refresh(vesselSnapshot({ rows: [row(1)] }).records, 1000);
  await settle();
  assert.equal(ground.asked.length, 2, 'asked again at the poll');
});

test('a ground lookup that found nothing is asked for again at the next poll, even before another visibility pass', async () => {
  const ground = scriptedGround();
  const row = (observedAt) => ({
    mmsi: '111232503',
    lat: 54.5,
    lon: 10.2,
    speed: 0,
    course: 0,
    last_position_epoch: observedAt,
  });
  // Far off in orbit at first: the visibility pass is the first to ask.
  const camera = cameraOver(54.5, 5.7, 23_000_000);
  const { layer, refresh } = await setupVesselLayer(
    vesselSnapshot({ rows: [row(0.5)] }).records,
    { groundFloor: ground.groundFloor, camera },
  );
  const rendering = layer.testing.parts.rendering;
  rendering.updateVisibility(true);
  assert.equal(ground.asked.length, 0, 'not from orbit');
  camera.lon = 10.2;
  camera.heightM = 20_000;
  rendering.updateVisibility(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ground.asked.length, 1, 'asked once');
  // The lookup found nothing; the next poll comes before another pass.
  await refresh(vesselSnapshot({ rows: [row(1)] }).records, 1000);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ground.asked.length, 2, 'asked again at the poll');
});

test('the camera leaving a SAR aircraft and coming back asks nothing more until the next poll', async () => {
  const ground = scriptedGround();
  const camera = cameraOver(54.5, 10.2, 20_000);
  const { layer } = await setupVesselLayer(
    parkedAircraft([['111232503', 54.5, 10.2]]),
    { groundFloor: ground.groundFloor, camera },
  );
  const rendering = layer.testing.parts.rendering;
  rendering.updateVisibility(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ground.asked.length, 1, 'asked once');
  // Away, about 290 km west, and back.
  camera.lon = 5.7;
  rendering.updateVisibility(true);
  camera.lon = 10.2;
  rendering.updateVisibility(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ground.asked.length, 1, 'not asked again');
});

test('a SAR aircraft placed in another cell and back within one poll asks for each cell once; a cell whose ground is known is not asked for', async () => {
  const ground = scriptedGround();
  // Its ground known in one cell only.
  ground.set(54.7, 10.2, 40);
  const { records } = vesselSnapshot({
    rows: [
      {
        mmsi: '111232503',
        lat: 54.5,
        lon: 10.2,
        speed: 0,
        course: 0,
        last_position_epoch: 0.5,
      },
    ],
  });
  const { layer, refresh } = await setupVesselLayer(records, {
    groundFloor: ground.groundFloor,
    camera: cameraOver(54.5, 10.2, 20_000),
  });
  const rendering = layer.testing.parts.rendering;
  const record = layer.testing.vesselState.state.records.all[0];
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const counts = [];
  // Placed at 54.5, then 54.6 and 54.7 (known), then 54.5 again, a pass after
  // each.
  for (const lat of [54.5, 54.6, 54.7, 54.5]) {
    rendering.anchorHeightM(lat, 10.2, VESSEL_LIFT_M, record);
    rendering.updateVisibility(true);
    await settle();
    counts.push(ground.asked.length);
  }
  assert.deepEqual(counts, [1, 2, 2, 2], 'each unknown cell once');
  assert.ok(
    ground.asked.every((cell) => Math.abs(cell.lat - 54.7) > 1e-6),
    'the known cell is not asked for',
  );
  // The next poll: its cell may be asked for again.
  await refresh(
    vesselSnapshot({
      rows: [
        {
          mmsi: '111232503',
          lat: 54.5,
          lon: 10.2,
          speed: 0,
          course: 0,
          last_position_epoch: 1,
        },
      ],
    }).records,
    1000,
  );
  await settle();
  assert.equal(ground.asked.length, 3, 'asked again at the poll');
});

test('a station a partial poll keeps without its row asks again for the ground its last lookup did not find', async () => {
  const ground = scriptedGround();
  const { layer, viewer } = await setupVesselLayer(
    [observation('002320001', { type: 'Coast Station', speedMps: 0 })],
    { groundFloor: ground.groundFloor, camera: cameraOver(54.5, 10.2, 20_000) },
  );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  await settle();
  assert.equal(ground.asked.length, 1, 'asked once');
  // A partial poll with a ship only: the station is kept, not placed again.
  const ship = vesselSnapshot({
    rows: [
      {
        mmsi: '366000002',
        lat: 54.6,
        lon: 10.2,
        speed: 5,
        course: 0,
        last_position_epoch: 1,
      },
    ],
  }).records;
  layer.testing.parts.snapshots.reconcileVessels(viewer, ship, {
    complete: false,
  });
  await settle();
  assert.ok(
    layer.testing.vesselState.state.records.byId.has('002320001'),
    'the station is kept',
  );
  assert.equal(ground.asked.length, 2, 'asked again in that poll');
});

test('a station hidden at the camera height asks for no ground in the visibility pass', async () => {
  const ground = scriptedGround();
  const camera = cameraOver(54.5, 10.2, 23_000_000);
  const { layer } = await setupVesselLayer(
    [observation('002320001', { type: 'Coast Station', speedMps: 0 })],
    { groundFloor: ground.groundFloor, camera },
  );
  layer.testing.parts.rendering.updateVisibility(true);
  layer.testing.parts.rendering.newGroundPoll();
  layer.testing.parts.rendering.updateVisibility(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ground.asked.length, 0, 'not from orbit');
});

test('a repeated poll asks for the ground cell two SAR aircraft share once, and nothing far from the camera', async (t) => {
  let mono = 0;
  t.mock.method(performance, 'now', () => mono);
  const ground = scriptedGround();
  // Each cell handed to the ground service, as it is handed.
  const warmed = [];
  const groundFloor = Object.create(ground.groundFloor);
  groundFloor.warmGroundFloor = (points) => {
    for (const point of points) warmed.push(`${point.lat},${point.lon}`);
    return ground.groundFloor.warmGroundFloor(points);
  };
  const rows = () =>
    parkedAircraft([
      ['111232503', 54.5, 10.2],
      ['111232504', 54.5, 10.2],
    ]);
  const camera = cameraOver(54.5, 10.2, 20_000);
  const { layer, refresh } = await setupVesselLayer(rows(), {
    groundFloor,
    camera,
  });
  const rendering = layer.testing.parts.rendering;
  const syncRepeated = rendering.syncLiveRecordIfChanged;
  let repeated = 0;
  rendering.syncLiveRecordIfChanged = (record) => {
    repeated += 1;
    return syncRepeated(record);
  };

  // Near the camera: the repeated rows ask for their one cell once.
  warmed.length = 0;
  await refresh(rows(), 500);
  assert.equal(repeated, 2, 'both rows took the repeated-row path');
  assert.deepEqual(warmed, ['54.5,10.2']);

  // Far off: neither asks.
  camera.lon = 5.7;
  camera.heightM = 23_000_000;
  mono += 1_000;
  warmed.length = 0;
  await refresh(rows(), 500);
  assert.equal(repeated, 4);
  assert.deepEqual(warmed, []);
});

test('a repeated poll draws a station whose ground arrived since, on it', async () => {
  const ground = scriptedGround();
  const rows = () => [
    observation('002320001', { type: 'Coast Station', speedMps: 0 }),
  ];
  const { icons, refresh } = await setupVesselLayer(rows(), {
    groundFloor: ground.groundFloor,
  });
  assert.equal(icons.item('002320001').show, false);
  ground.set(54.5, 10.2, 85);
  await refresh(rows(), 500);
  assert.equal(icons.item('002320001').show, true);
  near(
    heightOf(icons.item('002320001').pos),
    85 + VESSEL_LIFT_M,
    'on its ground',
  );
});
