import assert from 'node:assert/strict';
import test from 'node:test';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import { cameraSees, detectHazardCameras, findCueCamera } from './cameras.js';
import {
  createCableIndex,
  createCableLoiterTracker,
  createOrbitTracker,
  detectAirspaceIncursions,
  detectEmergencySquawks,
} from './detectors.js';
import {
  bearingDeg,
  distanceKm,
  distanceToSegmentKm,
  headingDelta,
  ringContains,
} from './geometry.js';
import { createAlertsLayer } from './index.js';
import {
  ALERTS_STORAGE_KEY,
  cablePaths,
  notableHazards,
  readAlertSettings,
  sortAlerts,
} from './model.js';
import {
  WATCH_ZONE_LIMIT,
  createWatchZoneTracker,
  normalizeWatchZones,
  watchZoneFromRectangle,
} from './watchZones.js';

const square = (west, south, east, north) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];
const plane = (overrides = {}) => ({
  id: 'UAL1',
  icao24: 'a1b2c3',
  callsign: 'UAL1',
  lat: 0,
  lon: 0,
  altitudeM: 1000,
  heading: 0,
  onGround: false,
  military: false,
  squawk: null,
  ...overrides,
});
const restriction = (overrides = {}) => ({
  stableId: '6/1000#1',
  notamId: '6/1000',
  type: 'VIP',
  ring: square(-1, -1, 1, 1),
  lowerFt: 0,
  lowerRef: 'AGL',
  upperFt: 18000,
  upperRef: 'MSL',
  ...overrides,
});

test('geometry helpers agree with known distances, bearings and turns', () => {
  assert.ok(
    Math.abs(distanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }) - 111.2) < 0.1,
  );
  assert.equal(
    Math.round(bearingDeg({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })),
    0,
  );
  assert.equal(
    Math.round(bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: -1 })),
    270,
  );
  assert.deepEqual(
    [
      headingDelta(350, 10),
      headingDelta(10, 350),
      headingDelta(0, 180),
      headingDelta(90, 90),
    ],
    [20, -20, 180, 0],
  );
  assert.equal(ringContains(square(-1, -1, 1, 1), { lat: 0, lon: 0 }), true);
  assert.equal(ringContains(square(-1, -1, 1, 1), { lat: 2, lon: 0 }), false);
  assert.ok(
    Math.abs(
      distanceToSegmentKm(
        { lat: 0.01, lon: 0.5 },
        { lat: 0, lon: 0 },
        { lat: 0, lon: 1 },
      ) - 1.106,
    ) < 0.01,
  );
});

test('only the three emergency codes raise a squawk alert', () => {
  const alerts = detectEmergencySquawks([
    plane({ squawk: '7700' }),
    plane({ icao24: 'b', callsign: null, id: 'N2', squawk: '7600' }),
    plane({ icao24: 'c', squawk: '7500', military: true }),
    plane({ icao24: 'd', squawk: '1200' }),
    plane({ icao24: 'e', squawk: '7700', lat: null }),
    plane({ icao24: 'f' }),
  ]);
  assert.deepEqual(
    alerts.map((alert) => [alert.id, alert.severity, alert.subject.layer]),
    [
      ['squawk:a1b2c3:7700', 3, 'flights'],
      ['squawk:b:7600', 2, 'flights'],
      ['squawk:c:7500', 3, 'military'],
    ],
  );
  assert.equal(alerts[0].title, 'UAL1 squawking 7700');
  assert.equal(alerts[1].title, 'N2 squawking 7600');
  assert.deepEqual(detectEmergencySquawks(null), []);
});

test('an airspace alert needs a known altitude inside known limits', () => {
  const inside = detectAirspaceIncursions([plane()], [restriction()]);
  assert.equal(inside.length, 1);
  assert.equal(inside[0].title, 'UAL1 inside VIP TFR 6/1000');
  assert.match(inside[0].detail, /3300 ft .* May be authorised\./);
  assert.deepEqual(inside[0].related, { layer: 'airspace', id: '6/1000#1' });
  for (const [aircraft, zone] of [
    // Above the ceiling.
    [plane({ altitudeM: 9000 }), restriction()],
    // Outside the outline.
    [plane({ lat: 5 }), restriction()],
    [plane({ onGround: true }), restriction()],
    [plane({ altitudeM: null }), restriction()],
    // Below a floor given above sea level.
    [plane(), restriction({ lowerFt: 5000, lowerRef: 'MSL' })],
    // Unknown ceiling: nothing can be claimed.
    [plane(), restriction({ upperFt: null, upperRef: null })],
    // Binds unmanned aircraft only.
    [plane({ altitudeM: 50 }), restriction({ type: 'UAS PUBLIC GATHERING' })],
  ])
    assert.deepEqual(detectAirspaceIncursions([aircraft], [zone]), []);
  assert.deepEqual(detectAirspaceIncursions([plane()], []), []);
});

test('two turns in a small circle is an orbit; straight flight is not', () => {
  const tracker = createOrbitTracker();
  let now = 0;
  let alerts = [];
  let reportedAt = null;
  for (let i = 0; i < 40 && reportedAt === null; i += 1) {
    now += 15_000;
    alerts = tracker.observe(
      [
        plane({
          heading: (i * 45) % 360,
          lat: 10 + 0.02 * Math.cos(i),
          lon: 10 + 0.02 * Math.sin(i),
        }),
        plane({ icao24: 'straight', lat: 20 + i * 0.03, heading: 0 }),
        // Turning as hard, but covering far too much ground to be an orbit.
        plane({ icao24: 'wide', lat: 30 + i, heading: (i * 45) % 360 }),
      ],
      now,
    );
    if (alerts.length) reportedAt = i;
  }
  assert.equal(reportedAt, 16);
  assert.deepEqual(
    alerts.map((alert) => [alert.id, alert.detail]),
    [['orbit:a1b2c3', '2.0 turns right in 4 min.']],
  );
  // A gap in the feed starts the count again.
  now += 10 * 60_000;
  assert.deepEqual(tracker.observe([plane({ heading: 0 })], now), []);
  // Aircraft that leave are forgotten.
  now += 20 * 60_000;
  tracker.observe([], now);
  assert.equal(tracker.size, 0);
});

test('a slow vessel must dwell over mid-cable before it is reported', () => {
  const index = createCableIndex([
    {
      id: 'c1',
      name: 'Test Cable',
      paths: [
        [
          [0, 0],
          [2, 0],
        ],
      ],
    },
  ]);
  assert.equal(index.segments, 1);
  assert.equal(index.nearest({ lat: 0.005, lon: 1 }, 1).cable.id, 'c1');
  assert.equal(index.nearest({ lat: 0.05, lon: 1 }, 1), null);
  // Within the landing-station exclusion at the cable's end.
  assert.equal(index.nearest({ lat: 0.005, lon: 0.1 }, 1), null);

  const tracker = createCableLoiterTracker();
  const ship = (overrides = {}) => ({
    mmsi: '123456789',
    name: 'SLOW BOAT',
    lat: 0.005,
    lon: 1,
    speedKts: 0.4,
    ...overrides,
  });
  assert.deepEqual(tracker.observe([ship()], index, 0), []);
  for (const minute of [8, 16, 19])
    assert.deepEqual(tracker.observe([ship()], index, minute * 60_000), []);
  const [alert] = tracker.observe([ship()], index, 21 * 60_000);
  assert.equal(alert.title, 'SLOW BOAT holding over Test Cable');
  assert.equal(alert.subject.id, '123456789');
  // Under way again: no alert, and after the grace period the dwell restarts.
  assert.deepEqual(
    tracker.observe([ship({ speedKts: 9 })], index, 22 * 60_000),
    [],
  );
  assert.deepEqual(tracker.observe([], index, 40 * 60_000), []);
  assert.equal(tracker.size, 0);
  assert.deepEqual(tracker.observe([ship()], index, 41 * 60_000), []);
  // No cable geometry yet: silent.
  assert.deepEqual(tracker.observe([ship()], null, 99 * 60_000), []);
});

test('cable GeoJSON flattens to named paths', () => {
  assert.deepEqual(
    cablePaths({
      features: [
        {
          properties: { id: 'a', name: 'A' },
          geometry: { type: 'LineString', coordinates: [[0, 0]] },
        },
        {
          id: 'b',
          geometry: {
            type: 'MultiLineString',
            coordinates: [[[1, 1]], [[2, 2]]],
          },
        },
        { geometry: { type: 'Point', coordinates: [0, 0] } },
      ],
    }),
    [
      { id: 'a', name: 'A', paths: [[[0, 0]]] },
      { id: 'b', name: null, paths: [[[1, 1]], [[2, 2]]] },
    ],
  );
  assert.deepEqual(cablePaths(null), []);
});

const camera = (overrides = {}) => ({
  id: 'cam-1',
  name: 'Main St',
  lat: 0,
  lon: 0,
  headingDeg: 90,
  fovDeg: 60,
  rangeM: 300,
  elevationM: 0,
  ...overrides,
});

test('a camera sees a subject only inside its wedge, range and height', () => {
  const east = { lat: 0, lon: 0.002 };
  assert.equal(Math.round(cameraSees(camera(), east).distanceM), 222);
  assert.equal(cameraSees(camera(), { lat: 0, lon: -0.002 }), null);
  assert.equal(cameraSees(camera(), { lat: 0, lon: 0.01 }), null);
  assert.equal(cameraSees(camera(), { ...east, altitudeM: 900 }), null);
  // Height is judged above the camera's own ground, not above sea level.
  assert.ok(
    cameraSees(camera({ elevationM: 1600 }), { ...east, altitudeM: 1650 }),
  );
  // An unknown heading matches on a tighter radius only.
  assert.equal(cameraSees(camera({ headingDeg: null }), east), null);
  assert.ok(cameraSees(camera({ headingDeg: null }), { lat: 0, lon: 0.001 }));
  assert.equal(
    findCueCamera(east, [
      camera({ id: 'off-axis', headingDeg: 65 }),
      camera(),
      camera({ id: null }),
    ]).camera.id,
    'cam-1',
  );
  assert.equal(findCueCamera(east, []), null);
});

test('notable hazards are paired with their nearest cameras', () => {
  const now = Date.UTC(2026, 9, 11);
  const hazards = notableHazards(
    {
      quakes: [
        {
          id: 'q1',
          magnitude: 5.1,
          timeMs: now - 3_600_000,
          lat: 0.05,
          lon: 0,
          place: 'Testville',
        },
        {
          id: 'old',
          magnitude: 6,
          timeMs: now - 48 * 3_600_000,
          lat: 0,
          lon: 0,
        },
        { id: 'small', magnitude: 3, timeMs: now, lat: 0, lon: 0 },
      ],
      volcanoes: [
        {
          id: 'v1',
          name: 'Kilauea',
          concern: 2,
          alertLevel: 'WATCH',
          lat: 19.4,
          lon: -155.3,
        },
        { id: 'v0', name: 'Quiet', concern: 0, lat: 0, lon: 0 },
      ],
      gauges: [
        {
          id: 'g1',
          name: 'Bridge',
          waterbody: 'Red River',
          category: 'major',
          severity: 4,
          lat: 0,
          lon: 0.001,
        },
        {
          id: 'g0',
          name: 'Low',
          category: 'action',
          severity: 1,
          lat: 0,
          lon: 0,
        },
      ],
    },
    now,
  );
  assert.deepEqual(
    hazards.map((hazard) => [hazard.layer, hazard.id, hazard.severity]),
    [
      ['earthquakes', 'q1', 2],
      ['volcanoes', 'v1', 2],
      ['flood-gauges', 'g1', 3],
    ],
  );
  const alerts = detectHazardCameras(hazards, [
    camera(),
    camera({ id: 'cam-2', name: null, lat: 0.1 }),
  ]);
  assert.deepEqual(
    alerts.map((alert) => [
      alert.title,
      alert.related.id,
      alert.cameras.length,
    ]),
    [
      ['2 cameras near M5.1 earthquake, Testville', 'cam-1', 2],
      ['1 camera near major flooding, Red River', 'cam-1', 1],
    ],
  );
  assert.deepEqual(detectHazardCameras(hazards, []), []);
});

test('watch zones are validated, capped and built from a view rectangle', () => {
  const zone = watchZoneFromRectangle([-1, -1, 1, 1], {
    id: 'zone-a',
    name: '  Bay  ',
    nowMs: 5,
  });
  assert.deepEqual(zone, {
    id: 'zone-a',
    name: 'Bay',
    ring: [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ],
    createdAtMs: 5,
  });
  assert.equal(watchZoneFromRectangle([1, -1, -1, 1], { id: 'x' }), null);
  assert.deepEqual(
    normalizeWatchZones([
      zone,
      zone,
      { ...zone, id: 'Bad Id!' },
      {
        ...zone,
        id: 'two-points',
        ring: [
          [0, 0],
          [1, 1],
        ],
      },
      {
        ...zone,
        id: 'off-globe',
        ring: [
          [0, 0],
          [1, 1],
          [0, 99],
        ],
      },
      null,
    ]).map(({ id }) => id),
    ['zone-a'],
  );
  assert.equal(
    normalizeWatchZones(
      Array.from({ length: 30 }, (_, i) => ({ ...zone, id: `z-${i}` })),
    ).length,
    WATCH_ZONE_LIMIT,
  );
  assert.deepEqual(normalizeWatchZones('nope'), []);
});

test('a watch reports arrivals, not who was there when it was set', () => {
  const zone = watchZoneFromRectangle([-1, -1, 1, 1], { id: 'z', name: 'Bay' });
  const tracker = createWatchZoneTracker();
  const object = (id, lat = 0) => ({
    layer: 'flights',
    id,
    title: id,
    lat,
    lon: 0,
  });
  assert.deepEqual(tracker.observe([zone], [object('a')], 0), []);
  assert.deepEqual(
    tracker
      .observe([zone], [object('a'), object('b'), object('far', 5)], 1000)
      .map((alert) => alert.title),
    ['b entered Bay'],
  );
  // Still inside, or back after a flicker: reported once.
  assert.deepEqual(tracker.observe([zone], [object('b')], 2000), []);
  assert.deepEqual(tracker.observe([zone], [], 3000), []);
  assert.deepEqual(tracker.observe([zone], [object('b')], 4000), []);
  // Gone for longer than the grace period, then back: a new arrival.
  assert.deepEqual(tracker.observe([zone], [], 10 * 60_000), []);
  assert.equal(tracker.observe([zone], [object('b')], 11 * 60_000).length, 1);
});

test('stored settings survive bad data and a blocked store', () => {
  assert.deepEqual(readAlertSettings(null), { zones: [], autoCue: true });
  assert.deepEqual(readAlertSettings({ getItem: () => '{not json' }), {
    zones: [],
    autoCue: true,
  });
  assert.deepEqual(
    readAlertSettings({
      getItem() {
        throw new Error('blocked');
      },
    }),
    { zones: [], autoCue: true },
  );
  assert.equal(
    readAlertSettings({ getItem: () => '{"autoCue":false,"zones":[{}]}' })
      .autoCue,
    false,
  );
  assert.deepEqual(
    sortAlerts([
      { id: 'b', kind: 'watch-zone', severity: 2 },
      { id: 'a', kind: 'airspace-incursion', severity: 2 },
      { id: 'c', kind: 'orbiting-aircraft', severity: 3 },
    ]).map(({ id }) => id),
    ['c', 'a', 'b'],
  );
});

function harness(services = {}, { stored } = {}) {
  const published = [];
  const toasts = [];
  const flights = [];
  const store = new Map(stored ? [[ALERTS_STORAGE_KEY, stored]] : []);
  let clock = Date.UTC(2026, 9, 11);
  const viewer = {};
  const camera = fakeCameraPort({
    viewRectangle: {
      west: -1.1459,
      south: -1.1459,
      east: 1.1459,
      north: 1.1459,
    },
  });
  camera.port.flyTo = (destination, options) =>
    flights.push({ destination, options });
  const { draw } = bindFakeDraw(viewer, { camera: camera.port });
  // The layer's two draw sets, by what they hold.
  const setNamed = (suffix) =>
    [...draw.sets.values()].find(
      (record) => !record.disposed && record.spec.id.endsWith(suffix),
    );
  const layer = createAlertsLayer({
    services,
    now: () => clock,
    storage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value),
    },
    overlayHost: {
      setEntries: (...args) => published.push(args),
      setVisible() {},
      clearSource() {},
    },
  });
  layer.attachShellServices({ showToast: (message) => toasts.push(message) });
  layer.init(viewer);
  layer.enable(viewer);
  return {
    layer,
    viewer,
    camera,
    marks: () => setNamed(':marks'),
    zones: () => setNamed(':zones'),
    published,
    toasts,
    flights,
    store,
    advance: (ms) => (clock += ms),
  };
}
const feed = (rows) => ({ getAnalystRecords: () => rows });

test('alerts combine what the other layers hold and announce new ones once', async () => {
  const h = harness({
    flights: feed([plane({ squawk: '7700' })]),
    military: feed([
      plane({ icao24: 'mil1', callsign: 'RCH1', military: true }),
    ]),
    airspace: { getActiveRestrictions: () => [restriction()] },
  });
  assert.equal(await h.layer.update(), true);
  assert.deepEqual(
    h.layer
      .getAnalystRecords()
      .map((record) => [record.kind, record.subjectId]),
    [
      ['emergency-squawk', 'a1b2c3'],
      ['airspace-incursion', 'a1b2c3'],
      ['airspace-incursion', 'mil1'],
    ],
  );
  assert.deepEqual(h.toasts, ['3 new alerts: UAL1 squawking 7700…']);
  assert.equal(h.marks().items.size, 3);
  assert.equal(h.published.at(-1)[0], 'alerts');
  assert.equal(h.layer.getStats().count, 3);
  const first = h.layer.getAnalystRecords()[0].firstSeenMs;
  h.advance(15_000);
  await h.layer.update();
  assert.equal(h.toasts.length, 1);
  assert.equal(h.layer.getAnalystRecords()[0].firstSeenMs, first);

  const controls = h.layer.getRowControls();
  assert.deepEqual(
    controls.list.items.map((item) => item.text),
    [
      'UAL1 squawking 7700',
      'UAL1 inside VIP TFR 6/1000',
      'RCH1 inside VIP TFR 6/1000',
    ],
  );
  h.layer.setParams({ focusAlert: controls.list.items[0].params.focusAlert });
  assert.equal(h.flights.length, 1);
  h.layer.disable();
  assert.deepEqual(h.layer.getAnalystRecords(), []);
  h.layer.destroy(h.viewer);
  assert.equal(h.marks(), undefined);
});

test('layers that are off, missing or throwing contribute nothing', async () => {
  const h = harness({
    flights: {
      getAnalystRecords() {
        throw new Error('not ready');
      },
    },
    airspace: {
      getActiveRestrictions() {
        throw new Error('not ready');
      },
    },
    cctv: { getUIState: () => ({ enabled: false, cameras: [camera()] }) },
  });
  assert.equal(await h.layer.update(), true);
  assert.equal(h.layer.getStats().count, 0);
  assert.equal(h.layer.getStats().error, null);
  assert.deepEqual(
    h.layer.getRowControls().list.items.map((item) => item.text),
    ['No alerts'],
  );
  assert.deepEqual(h.toasts, []);
  h.layer.destroy(h.viewer);
});

test('the followed contact opens the camera that sees it, once', async () => {
  const opened = [];
  let tracked = {
    icao24: 'a1b2c3',
    callsign: 'UAL1',
    latitude: 0,
    longitude: 0.002,
    altitudeM: 5,
    onGround: true,
  };
  const services = {
    flights: { getAnalystRecords: () => [], getTrackedInfo: () => tracked },
    cctv: {
      getUIState: () => ({
        enabled: true,
        cameras: [
          camera(),
          // A guessed heading is not trusted to point at the contact.
          camera({
            id: 'guess',
            lon: 0.004,
            headingDeg: 270,
            headingEstimated: true,
          }),
        ],
      }),
      selectCamera: (id) => opened.push(id),
    },
  };
  const h = harness(services);
  await h.layer.update();
  assert.deepEqual(opened, ['cam-1']);
  assert.deepEqual(
    h.layer
      .getAnalystRecords()
      .map((record) => [record.kind, record.relatedId]),
    [['camera-cue', 'cam-1']],
  );
  h.advance(15_000);
  await h.layer.update();
  assert.deepEqual(opened, ['cam-1']);
  // Left the view, then back after the cooldown: cued again.
  h.advance(6 * 60_000);
  await h.layer.update();
  assert.deepEqual(opened, ['cam-1', 'cam-1']);

  // With auto-cue off the alert still appears but no feed is opened.
  h.layer.setParams({ autoCue: false });
  assert.match(h.store.get(ALERTS_STORAGE_KEY), /"autoCue":false/);
  tracked = { ...tracked, icao24: 'other' };
  h.advance(15_000);
  await h.layer.update();
  assert.deepEqual(opened, ['cam-1', 'cam-1']);
  assert.match(h.layer.getAnalystRecords()[0].detail, /Auto-cue is off/);
  h.layer.destroy(h.viewer);
});

test('a watch zone is set from the view, stored, reported on and removed', async () => {
  let rows = [];
  const h = harness({ flights: { getAnalystRecords: () => rows } });
  // The camera port's rectangle is in degrees: a near-global view first.
  h.camera.setViewRectangle({ west: -172, south: -80, east: 172, north: 80 });
  assert.equal(h.layer.getRowControls().chips[0].onClick(), false);
  assert.equal(h.toasts.at(-1), 'Zoom in to set a watch zone');
  h.camera.setViewRectangle({
    west: -1.1459,
    south: -1.1459,
    east: 1.1459,
    north: 1.1459,
  });
  assert.equal(h.layer.getRowControls().chips[0].onClick(), true);
  assert.equal(h.toasts.at(-1), 'Watching Zone 1');
  const [zone] = h.layer.getWatchZones();
  assert.equal(zone.name, 'Zone 1');
  assert.ok(Math.abs(zone.ring[0][0] + 1.1459) < 0.001);
  assert.equal(JSON.parse(h.store.get(ALERTS_STORAGE_KEY)).zones.length, 1);
  assert.equal(h.zones().items.size, 1);

  await h.layer.update();
  rows = [plane({ lat: 0.5, lon: 0.5 })];
  h.advance(15_000);
  await h.layer.update();
  assert.equal(h.toasts.at(-1), 'Alert: UAL1 entered Zone 1');
  // The arrival stays listed after the update that saw it.
  h.advance(15_000);
  await h.layer.update();
  assert.deepEqual(
    h.layer.getAnalystRecords().map((record) => record.kind),
    ['watch-zone'],
  );

  const remove = h.layer
    .getRowControls()
    .chips.find(({ id }) => id.startsWith('zone-'));
  assert.equal(remove.label, '✕ Zone 1');
  h.layer.setParams(remove.params);
  assert.deepEqual(h.layer.getWatchZones(), []);
  assert.equal(h.zones().items.size, 0);
  h.layer.destroy(h.viewer);

  // Zones come back from storage in a new session.
  const restored = harness({}, { stored: JSON.stringify({ zones: [zone] }) });
  assert.equal(restored.layer.getWatchZones()[0].id, zone.id);
  restored.layer.destroy(restored.viewer);
});

test('construction refuses a missing overlay host; a null shell is accepted', () => {
  assert.throws(() => createAlertsLayer({}), TypeError);
  const h = harness();
  h.layer.attachShellServices(null);
  h.layer.destroy(h.viewer);
});
