// How the Inspector scopes a layer: a selected card's Closest to, sky-only
// views and aircraft on screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { MOVING_REFRESH_MS, useEntityCardStore } from './entityCard.js';
import {
  openViews,
  poseAt,
  scenes,
  viewOf,
} from '../../testSupport/cameraPoses.mjs';
import { destinationPoint, greatCircleKm, wrapLon } from '../../geoDistance.js';
import {
  seenHeightM,
  setDrawnPoint,
  viewFrameTest,
} from '../../geo/viewFrame.js';
import { fromDegrees, fromDegreesInto } from '../../geo/ellipsoid.js';

function harness(layers) {
  const rows = layers.map((layer) =>
    Object.assign(layer, {
      module: { getAnalystRecords: () => layer.records, ...layer.module },
    }),
  );
  const store = useEntityCardStore(createPinia());
  let activity;
  let change;
  const manager = {
    layers: new Map(rows.map((row) => [row.id, row])),
    isEnabled: (id) => Boolean(manager.layers.get(id)?.enabled),
    getAll: () => [...manager.layers.values()],
    subscribe(listener) {
      change = listener;
    },
    subscribeActivity(listener) {
      activity = listener;
    },
  };
  store.connect({ dataManager: () => manager });
  return {
    store,
    manager,
    notify: (event) => activity(event),
    params: (layerId) => change({ type: 'params', layerId }),
  };
}
const point = (id, lat, lon, extra = {}) => ({
  id,
  icao24: id,
  callsign: id.toUpperCase(),
  lat,
  lon,
  ...extra,
});
const KM_DEG = 1 / 111.195;

test('Satellites panel notices refresh Context only for a changed complete load', () => {
  const completedAt = Date.now();
  const stats = {
    count: 10,
    lastUpdate: completedAt,
    countCompletedAt: completedAt,
    countPending: true,
  };
  const layer = {
    id: 'satellites',
    enabled: true,
    module: { getStats: () => stats },
  };
  const { store, notify } = harness([layer]);
  const send = () => notify({ type: 'panel', layerId: layer.id });
  const start = store.layerRevision;
  send();
  assert.equal(store.layerRevision, start);

  stats.countPending = false;
  send();
  assert.equal(store.layerRevision, start + 1);
  send();
  assert.equal(store.layerRevision, start + 1);

  stats.count = 12;
  send();
  assert.equal(store.layerRevision, start + 2);
});

test('a complete Satellites refill is consumed before later panel notices', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const stats = {
    count: 10,
    countPending: true,
    lastUpdate: now,
    nearbyRevision: 0,
  };
  const layerId = 'satellites';
  const { store, notify, params } = harness([
    {
      id: layerId,
      enabled: true,
      module: {
        getStats: () => stats,
        getNearbyRecords: () => ({ pending: true }),
      },
    },
  ]);
  const panel = () => notify({ type: 'panel', layerId });
  panel();
  params(layerId);
  const start = store.layerRevision;
  now += 100;
  Object.assign(stats, { countPending: false, countCompletedAt: now });
  panel();
  panel();
  await Promise.resolve();
  assert.equal(store.layerRevision, start + 1, 'the refill redraws once');

  now += 10_000;
  panel();
  assert.equal(
    store.layerRevision,
    start + 1,
    'the unchanged count does not redraw after the refill window',
  );

  params(layerId);
  const next = store.layerRevision;
  now += 100;
  Object.assign(stats, {
    count: 12,
    countCompletedAt: now,
    nearbyRevision: 1,
  });
  panel();
  await Promise.resolve();
  assert.equal(
    store.layerRevision,
    next + 1,
    'one redraw for the load and Nearby answer',
  );

  now += 10_000;
  stats.nearbyRevision++;
  panel();
  assert.equal(
    store.layerRevision,
    next + 2,
    'a genuinely newer answer still redraws',
  );
});

test("a selected card's Closest to does not change with the camera height", (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = harness([
    {
      id: 'earthquakes',
      enabled: true,
      stats: { recordsRevision: 1, count: 2 },
      records: [point('A', 0, 0), point('B', 1, 0)],
    },
  ]);
  t.after(() => store.setViewContextShown(false, null));
  t.after(store.setSelectedScopeOwner(() => true));
  const at = (heightM) => {
    const half = (heightM / 1000) * KM_DEG;
    store.setView({
      center: { lat: 0, lon: 0 },
      eye: { lat: 0, lon: 0 },
      rect: { west: -half, east: half, south: -half, north: half },
      heightM,
    });
    const read = () =>
      store.inspectorGroup('earthquakes', 25, {
        anchor: { lat: 0, lon: 0 },
        excludeKey: 'earthquakes:A',
      });
    let g = read();
    if (g?.loading) {
      t.mock.timers.tick(0);
      g = read();
    }
    return {
      scope: g.scope,
      ids: g.items.map((r) => r.identity.id),
      km: g.items[0]?.distanceKm,
    };
  };
  const low = at(10_000);
  const high = at(100_000);
  assert.equal(
    low.scope,
    high.scope,
    'zoom must not change the selected card answer',
  );
});

test('a sky-only view lists no ground Street Level photo In view', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const photo = {
    id: 'mly:1',
    name: 'Photo',
    lat: 0.001,
    lon: 0.001,
    providerId: 'mly',
    provider: 'Mapillary',
  };
  const inside = (p, r) =>
    p.lat >= r.south && p.lat <= r.north && p.lon >= r.west && p.lon <= r.east;
  const { store } = harness([
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      stats: { recordsRevision: 1, count: 1 },
      records: [photo],
      module: {
        getViewRecords: (max, area) =>
          area?.rect ? [photo].filter((p) => inside(p, area.rect)) : [photo],
      },
    },
  ]);
  t.after(() => store.setViewContextShown(false, null));
  store.setViewContextShown(true, 1);
  const read = () => {
    let g = store.inspectorGroup('street-level');
    if (g?.loading) {
      t.mock.timers.tick(0);
      g = store.inspectorGroup('street-level');
    }
    return g;
  };
  const ground = {
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    rect: { west: -0.01, east: 0.01, south: -0.01, north: 0.01 },
    heightM: 500,
    groundFootprint: true,
  };
  store.setView(ground);
  const a = read();
  store.setView({
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    rect: { west: -180, east: 180, south: -90, north: 90 },
    corners: null,
    heightM: 500,
    groundFootprint: false,
  });
  const b = read();
  store.setView(ground);
  const c = read();
  assert.equal(a.count, 1, 'the ground view lists the photo');
  assert.equal(b.count, 0, 'sky-only view lists no ground photo');
  assert.equal(c.count, 1, 'the ground view lists the photo again');
});

function flightsFromGlobe(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = harness([
    {
      id: 'flights',
      enabled: true,
      stats: { recordsRevision: 1, count: 2 },
      records: [
        point('near', 0, 0, { altitudeM: 10_000 }),
        point('far', 0, 10, { altitudeM: 10_000 }),
      ],
    },
  ]);
  store.setViewContextShown(true, 1);
  t.after(() => store.setViewContextShown(false, null));
  store.setView(viewOf(poseAt(0, 0, 23_000_000)));
  store.inspectorGroup('flights');
  t.mock.timers.tick(0);
  return store;
}

test('a follow from globe height counts aircraft in the frame before settling', (t) => {
  const store = flightsFromGlobe(t);
  for (const height of [600_000, 20_000])
    store.setView(viewOf(poseAt(0, 0, height)), { settled: false });
  const { scope, count } = store.inspectorGroup('flights');
  assert.deepEqual(
    { tier: store.scopeTier, scope, count },
    { tier: { band: 5, globe: false, city: true }, scope: 'view', count: 1 },
  );
});

test('the settled view and tier are those of the last stop, also when nothing read them', () => {
  const { store } = harness([]);
  store.setView(viewOf(poseAt(0, 0, 23_000_000)));
  assert.equal(store.settledTier.globe, true);
  assert.equal(store.settledView, store.view);
  store.setView(viewOf(poseAt(50, 10, 20_000)));
  const stop = store.view;
  store.setView(viewOf(poseAt(30, 20, 23_000_000)), { settled: false });
  assert.equal(store.settledView, stop);
  assert.deepEqual(store.settledTier, { band: 5, globe: false, city: true });
  store.setView(null);
  assert.equal(store.settledView, null);
  assert.equal(store.settledTier, null);
  store.setView(viewOf(poseAt(50, 10, 20_000)), { settled: false });
  assert.equal(store.settledView, store.view, 'the first view is all there is');
  assert.equal(store.settledTier, store.scopeTier);
});

test('moving around the globe threshold keeps the same tier and loaded total', (t) => {
  const store = flightsFromGlobe(t);
  const tier = store.scopeTier;
  const check = () => {
    assert.equal(store.scopeTier, tier);
    const group = store.inspectorGroup('flights');
    assert.equal(group.scope, 'loaded');
    assert.equal(group.count, 2);
  };
  check();
  for (const height of [12_000_000, 6_200_000, 7_800_000, 6_500_000]) {
    store.setView(viewOf(poseAt(0, 0, height)), { settled: false });
    check();
  }
});

test('a sky-only view counts an airborne aircraft inside the frame', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = harness([
    {
      id: 'flights',
      enabled: true,
      stats: { recordsRevision: 1, count: 1, lastUpdate: 1 },
      records: [
        point('above', 0, 5 * KM_DEG, { altitudeM: 3900, onGround: false }),
      ],
    },
  ]);
  t.after(() => store.setViewContextShown(false, null));
  store.setViewContextShown(true, 1);
  // At (0, 0) east is ECEF +y and up is +x. The camera, 1 km up, looks 30
  // degrees above the horizon; the aircraft is about 30 degrees up.
  const sin30 = Math.sin(Math.PI / 6);
  const cos30 = Math.cos(Math.PI / 6);
  const tanY = Math.tan(Math.PI / 6);
  const frustum = (east) => ({
    position: fromDegrees(0, 0, 1000),
    direction: { x: sin30, y: east * cos30, z: 0 },
    up: { x: cos30, y: -east * sin30, z: 0 },
    right: { x: 0, y: 0, z: -east },
    tanY,
    tanX: 1.5 * tanY,
  });
  const read = (east) => {
    store.setView({
      center: { lat: 0, lon: 0 },
      eye: { lat: 0, lon: 0 },
      rect: { west: -180, east: 180, south: -90, north: 90 },
      heightM: 1000,
      groundFootprint: false,
      frustum: frustum(east),
    });
    let g = store.inspectorGroup('flights');
    if (g?.loading) {
      t.mock.timers.tick(0);
      g = store.inspectorGroup('flights');
    }
    return g;
  };
  assert.equal(read(1).count, 1, 'facing east the aircraft is in the frame');
  assert.equal(read(-1).count, 0, 'facing west it is behind the camera');
});

test('a tilted view counts an aircraft on screen whose ground point is before the visible ground', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // Camera 12 km over (0,0) looking east, pitch -12 deg, vFOV 8 deg, hFOV 14 deg.
  const h = 12;
  const near = h / Math.tan((16 * Math.PI) / 180);
  const far = h / Math.tan((8 * Math.PI) / 180);
  const halfNear =
    (h / Math.sin((16 * Math.PI) / 180)) * Math.tan((7 * Math.PI) / 180);
  const halfFar =
    (h / Math.sin((8 * Math.PI) / 180)) * Math.tan((7 * Math.PI) / 180);
  const c = (n, e) => ({ lat: n * KM_DEG, lon: e * KM_DEG });
  const corners = [
    c(halfFar, far),
    c(halfNear, near),
    c(-halfNear, near),
    c(-halfFar, far),
  ];
  const rect = {
    west: near * KM_DEG,
    east: far * KM_DEG,
    south: -halfFar * KM_DEG,
    north: halfFar * KM_DEG,
  };
  // A is 9.4 km east at 10 km up (12 degrees below the eye: the screen
  // centre); B is 52 km east at 1 km.
  const A = point('A', 0, 9.4 * KM_DEG, { altitudeM: 10_000, onGround: false });
  const B = point('B', 0, 52 * KM_DEG, { altitudeM: 1_000, onGround: false });
  const { store } = harness([
    {
      id: 'flights',
      enabled: true,
      stats: { recordsRevision: 1, count: 2, lastUpdate: 1 },
      records: [A, B],
    },
  ]);
  t.after(() => store.setViewContextShown(false, null));
  store.setViewContextShown(true, 1);
  store.setView({
    center: c(0, h / Math.tan((12 * Math.PI) / 180)),
    eye: { lat: 0, lon: 0 },
    rect,
    corners,
    heightM: h * 1000,
    groundFootprint: true,
  });
  let g = store.inspectorGroup('flights');
  if (g?.loading) {
    t.mock.timers.tick(0);
    g = store.inspectorGroup('flights');
  }
  assert.equal(g.count, 2);
});

test("a moving item's Overhead keeps an aircraft held between the exit and entry angles", (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = harness([
    {
      id: 'flights',
      enabled: true,
      stats: { recordsRevision: 1, count: 1, lastUpdate: 1 },
      records: [
        point('above', 0, 1 * KM_DEG, { altitudeM: 300, onGround: false }),
      ],
    },
  ]);
  t.after(() => store.setViewContextShown(false, null));
  t.after(store.setSelectedScopeOwner(() => true));
  store.setView({
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    rect: { west: -1, east: 1, south: -1, north: 1 },
    heightM: 20_000,
  });
  const overheadAt = (lon) => {
    const read = () =>
      store.inspectorGroup('flights', 0.1, {
        anchor: { lat: 0, lon, altitudeM: 0 },
        excludeKey: 'flights:own',
        overheadRadius: 10,
      });
    let g = read();
    if (g?.loading) {
      t.mock.timers.tick(0);
      g = read();
    }
    return g.overhead?.count ?? 0;
  };
  // 1 km away and 300 m up: about 17 degrees, overhead.
  assert.equal(overheadAt(0), 1);
  // The item moves 0.88 km away: about 9 degrees, past entry but above exit.
  assert.equal(overheadAt(-0.88 * KM_DEG), 1, 'held above the 8 degree exit');
});

test("a selected item's Nearby bar counts its overhead aircraft too", (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = harness([
    {
      id: 'flights',
      enabled: true,
      stats: { recordsRevision: 1, count: 3, lastUpdate: 1 },
      records: [
        point('jet', 0, 30 * KM_DEG, {
          altitudeM: 10_000,
          onGround: false,
          aircraftClass: 'airliner',
        }),
        ...[1, -1].map((offset, i) =>
          point(`h${i + 1}`, 0, offset * KM_DEG, {
            altitudeM: 300,
            onGround: false,
            aircraftClass: 'helicopter',
          }),
        ),
      ],
    },
  ]);
  t.after(() => store.setViewContextShown(false, null));
  t.after(store.setSelectedScopeOwner(() => true));
  store.setView({
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    rect: { west: -1, east: 1, south: -1, north: 1 },
    heightM: 20_000,
  });
  const read = () =>
    store.inspectorGroup('flights', 50, {
      anchor: { lat: 0, lon: 0, altitudeM: 0 },
      excludeKey: 'flights:own',
      overheadRadius: 10,
    });
  let g = read();
  if (g?.loading) {
    t.mock.timers.tick(0);
    g = read();
  }
  assert.equal(g.count, 1);
  assert.equal(g.overhead.count, 2);
  const { parts } = g.breakdown.splits.find((split) => split.title === 'Type');
  assert.deepEqual(Object.fromEntries(parts.map((p) => [p.label, p.count])), {
    Airliners: 1,
    Helicopters: 2,
  });
});

test('Overhead measures from the reported height, not the invented default', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const airborne = { altitudeM: 10_000, onGround: false };
  const { store } = harness([
    {
      id: 'flights',
      enabled: true,
      stats: { recordsRevision: 1, count: 3, lastUpdate: 1 },
      records: [
        point('guess', 0, 5 * KM_DEG, { ...airborne, measuredHeightM: null }),
        point('geo', 0, 5 * KM_DEG, { ...airborne, measuredHeightM: 300 }),
        point('real', 0, 5 * KM_DEG, airborne),
      ],
    },
  ]);
  t.after(() => store.setViewContextShown(false, null));
  t.after(store.setSelectedScopeOwner(() => true));
  store.setView({
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    rect: { west: -1, east: 1, south: -1, north: 1 },
    heightM: 20_000,
  });
  const read = () =>
    store.inspectorGroup('flights', 50, {
      anchor: { lat: 0, lon: 0, altitudeM: 0 },
      excludeKey: 'flights:own',
      overheadRadius: 10,
    });
  let g = read();
  if (g?.loading) {
    t.mock.timers.tick(0);
    g = read();
  }
  assert.equal(g.overhead.count, 1);
});

test('a view with whole-globe bounds keeps aircraft on and past the visible disc out of Overhead', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = harness([
    {
      id: 'flights',
      enabled: true,
      stats: { recordsRevision: 1, count: 4, lastUpdate: 1 },
      records: [
        point('far', 70, 0, { altitudeM: 10_000, onGround: false }),
        // On the visible disc, 1,100 to 3,000 km from the eye's ground point.
        point('near', 10, 0, { altitudeM: 10_000, onGround: false }),
        point('mid', 0, 18, { altitudeM: 10_000, onGround: false }),
        point('edge', -27, 0, { altitudeM: 10_000, onGround: false }),
      ],
    },
  ]);
  t.after(() => store.setViewContextShown(false, null));
  store.setViewContextShown(true, 1);
  // 3,000 km up with too few corners on Earth: whole-world bounds stand in.
  store.setView({
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    rect: { west: -180, east: 180, south: -90, north: 90 },
    heightM: 3_000_000,
  });
  const read = () =>
    store.inspectorGroup('flights', undefined, { overheadRadius: 10 });
  let g = read();
  if (g?.loading) {
    t.mock.timers.tick(0);
    g = read();
  }
  assert.equal(g.overhead?.count ?? 0, 0);
});

test('Overhead rows with nothing selected read their distance from the view centre', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = harness([
    {
      id: 'flights',
      enabled: true,
      stats: { recordsRevision: 1, count: 2, lastUpdate: 1 },
      records: [
        point('far', 0, 8 * KM_DEG, { altitudeM: 10_000, onGround: false }),
        point('near', 0, 2 * KM_DEG, { altitudeM: 10_000, onGround: false }),
      ],
    },
  ]);
  t.after(() => store.setViewContextShown(false, null));
  store.setViewContextShown(true, 1);
  // Both aircraft lie inside the view: 0 km from its edge.
  const half = 20 * KM_DEG;
  store.setView({
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    rect: { west: -half, east: half, south: -half, north: half },
    heightM: 20_000,
  });
  const read = () =>
    store.inspectorGroup('flights', undefined, { overheadRadius: 250 });
  let g = read();
  if (g?.loading) {
    t.mock.timers.tick(0);
    g = read();
  }
  assert.equal(g.overhead?.count, 2);
  assert.deepEqual(
    g.overhead.items.map((row) => [
      row.identity.record.id,
      Math.round(row.distanceKm),
    ]),
    [
      ['near', 2],
      ['far', 8],
    ],
  );
});

test("an uncached read leaves the shown card's answer in place", (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = harness([
    {
      id: 'earthquakes',
      enabled: true,
      stats: { recordsRevision: 1, count: 2 },
      records: [point('A', 0, 0), point('B', 0.05, 0)],
    },
  ]);
  t.after(() => store.setViewContextShown(false, null));
  t.after(store.setSelectedScopeOwner(() => true));
  store.setView({
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    rect: { west: -0.1, east: 0.1, south: -0.1, north: 0.1 },
    heightM: 10_000,
  });
  const card = () =>
    store.inspectorGroup('earthquakes', 25, {
      anchor: { lat: 0.00012, lon: 0 },
      limit: 4,
    });
  let shown = card();
  if (shown?.loading) {
    t.mock.timers.tick(0);
    shown = card();
  }
  assert.equal(shown.count, 2);
  const other = store.inspectorGroup('earthquakes', 25, {
    anchor: { lat: 0, lon: 0 },
    limit: 5,
    cache: false,
  });
  assert.equal(other.count, 2);
  assert.equal(card(), shown, 'the card keeps its settled answer');
});

test('a sky-only frame counts satellites from the view reader', (t) => {
  const satellite = point('above', 0, 7, { altitudeM: 550000 });
  const { store } = harness([
    {
      id: 'satellites',
      enabled: true,
      module: { getViewRecords: () => [satellite] },
    },
  ]);
  store.setViewContextShown(true, 1);
  t.after(() => store.setViewContextShown(false, null));
  store.setView({
    ...viewOf(poseAt(0, 0, 1000, 90, 30)),
    groundFootprint: false,
  });
  assert.equal(store.inspectorGroup('satellites').count, 1);
});

test('globe height keeps the loaded total including the far side', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { pose, records } = scenes.globe;
  const { store } = harness([
    { id: 'earthquakes', enabled: true, records: records.earthquakes },
  ]);
  store.setViewContextShown(true, 1);
  t.after(() => store.setViewContextShown(false, null));
  store.setView(viewOf(pose));
  store.inspectorGroup('earthquakes');
  t.mock.timers.tick(0);
  const group = store.inspectorGroup('earthquakes');
  assert.equal(group.scope, 'loaded');
  assert.equal(group.count, records.earthquakes.length);
});

test('the same ground picks with a different field of view invalidate the count', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { pose, records } = scenes.nadir;
  const { store } = harness([
    { id: 'earthquakes', enabled: true, records: records.earthquakes },
  ]);
  store.setViewContextShown(true, 1);
  t.after(() => store.setViewContextShown(false, null));
  const where = viewOf(pose);
  store.setView(where);
  store.inspectorGroup('earthquakes');
  t.mock.timers.tick(0);
  assert.equal(store.inspectorGroup('earthquakes').count, 2);
  store.setView({ ...where, frustum: { ...where.frustum, tanX: 0.1 } });
  assert.equal(store.inspectorGroup('earthquakes').count, 1);
});

test('indexed candidates retain every frame member across the date line and poles', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const pose of [
    scenes.antimeridian.pose,
    poseAt(88, 175, 550000, 0, -30),
  ]) {
    const where = viewOf(pose);
    const visible = viewFrameTest(where.frustum);
    const records = [];
    for (let bearing = 0; bearing < 360; bearing += 15) {
      for (const km of [50, 180, 300, 800, 2500, 3300, 4800]) {
        const at = destinationPoint(pose.lat, pose.lon, bearing, km * 1000);
        for (const altitudeM of [0, 11000, 550000])
          records.push(
            point(String(records.length), at.lat, wrapLon(at.lon), {
              altitudeM,
            }),
          );
      }
    }
    const expected = records.filter((row) => visible(row, seenHeightM(row)));
    assert.ok(expected.length);
    const { store } = harness([{ id: 'flights', enabled: true, records }]);
    store.setViewContextShown(true, 1);
    t.after(() => store.setViewContextShown(false, null));
    store.setView(where);
    const read = () =>
      store.inspectorGroup('flights', undefined, { limit: records.length });
    read();
    t.mock.timers.tick(0);
    const group = read();
    assert.equal(group.count, expected.length);
    assert.deepEqual(
      group.items.map((item) => item.identity.id).sort(),
      expected.map((row) => row.id).sort(),
    );
  }
});

test('only the moving count expires between polls while Inspect is visible', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let lat = 0;
  let reads = 0;
  setDrawnPoint('flights', (_record, _id, out) => {
    reads++;
    fromDegreesInto(0, lat, 1000, out);
    return true;
  });
  t.after(() => setDrawnPoint('flights', () => false));
  const ids = ['flights', 'earthquakes'];
  const { store } = harness(
    ids.map((id) => ({
      id,
      enabled: true,
      stats: { count: 1 },
      records: [point(id, 0, 0)],
    })),
  );
  store.setViewContextShown(true, 1);
  t.after(() => store.setViewContextShown(false, null));
  store.setView(viewOf(poseAt(0, 0, 5000)));
  const read = () => store.inspectorGroups(ids, { list: true });
  read();
  t.mock.timers.tick(0);
  const [flights, quakes] = read();
  assert.equal(flights.count, 1);
  assert.equal(quakes.count, 1);
  lat = 0.4;
  assert.equal(read()[0], flights);
  t.mock.timers.tick(MOVING_REFRESH_MS);
  const [moved, still] = read();
  assert.equal(moved.count, 0);
  assert.equal(moved.beyond[0].identity.id, 'flights');
  assert.equal(still, quakes);
  store.setViewContextShown(false, null);
  const before = reads;
  t.mock.timers.tick(MOVING_REFRESH_MS);
  assert.deepEqual(read(), []);
  assert.equal(reads, before);
});

/** A layer's rows past the view, once its index is built. */
function beyondRows(t, layerId, where, records) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = harness([
    { id: layerId, enabled: true, stats: { count: 1 }, records },
  ]);
  store.setViewContextShown(true, 1);
  t.after(() => store.setViewContextShown(false, null));
  store.setView(where);
  const read = () => store.inspectorGroups([layerId], { list: true })[0];
  read();
  t.mock.timers.tick(0);
  const group = read();
  assert.equal(group.count, 0);
  return group.beyond.map((row) => [row.identity.id, row.distanceKm]);
}
const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 0.001, `${actual} is ${expected}`);

// The date line crosses these views.
for (const [view, pose] of Object.entries(openViews(-17, 179.9)))
  test(`rows past the view are measured from its centre in a view of ${view}`, (t) => {
    const where = viewOf(pose);
    const at = (km) => {
      const to = destinationPoint(-17, 179.9, 240, km * 1000);
      return point(`${km}`, to.lat, wrapLon(to.lon));
    };
    const records = [at(90), at(5)];
    const rows = beyondRows(t, 'earthquakes', where, records);
    assert.deepEqual(
      rows.map(([id]) => id),
      ['5', '90'],
    );
    near(rows[0][1], greatCircleKm(where.center, records[1]));
    near(rows[1][1], greatCircleKm(where.center, records[0]));
  });

test('rows past the view include those behind a camera outside its bounds', (t) => {
  const where = viewOf(
    poseAt(40.6, -74.2, 11000, 0, 12, { fovy: Math.PI / 5 }),
  );
  const behind = destinationPoint(40.6, -74.2, 180, 200_000);
  assert.ok(where.rect.south > 41, 'the bounds start ahead of the camera');
  const [[, km]] = beyondRows(t, 'earthquakes', where, [
    point('behind', behind.lat, behind.lon),
  ]);
  near(km, 200);
});

test('an aircraft above the frame does not read 0 m past a view with four ground corners', (t) => {
  const where = viewOf(
    poseAt(40.6, -74.2, 11000, 60, -30, { fovy: Math.PI / 5 }),
  );
  assert.ok(where.corners.every((corner) => !corner.edge));
  const over = destinationPoint(40.6, -74.2, 60, 25_000);
  const [[, km]] = beyondRows(t, 'flights', where, [
    point('over', over.lat, over.lon, { altitudeM: 11000, onGround: false }),
  ]);
  near(km, greatCircleKm(where.center, over));
});
