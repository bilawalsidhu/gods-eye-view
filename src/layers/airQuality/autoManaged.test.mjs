import assert from 'node:assert/strict';
import test from 'node:test';
import { createAirQualityLayer } from './index.js';
import { createAirQualitySnapshotSource } from './providers.js';
import { AIR_QUALITY_UNRATED_COLOR, OBSERVATION_MAX_AGE_MS } from './model.js';
import { createWorldClock } from '../../time/worldClock.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { onAqiPeriods } from '../../testSupport/airQualityViewer.mjs';
import * as picking from '../../data/pickRegistry.js';

const HOUR = 3600_000;
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

/** Single keyless server-backed station network (matching Hosted's shape). */
const SERVER_NETWORK = Object.freeze({
  id: 'network',
  viewDriven: true,
  worldwide: true,
  title: 'Worldwide · Sensors',
  label: 'Air quality · Worldwide',
  network: 'Sensors',
  sourceLabel: 'Sensors · Worldwide',
  direct: false,
  parameters: ['PM2.5', 'PM10', 'O3', 'NO2', 'SO2', 'CO'],
});

/** Build one PM2.5 observation row for the AQI view (`onAqiPeriods` adds hourly NowCast rows). */
function stationRow(id, lat, lon, value, overrides = {}) {
  return {
    id: `network:${id}:PM2.5`,
    provider: 'network',
    stationId: id,
    name: `Station ${id}`,
    zone: 'Metro',
    lat,
    lon,
    parameter: 'PM2.5',
    scale: 'PM2.5',
    units: 'µg/m³',
    value,
    label: String(value),
    kind: 'observation',
    averagingMinutes: 60,
    observedMs: Date.now() - 15 * 60_000,
    color: '#8cb4ce',
    ...overrides,
  };
}

/** Build a grid of `count` stations spaced apart so each forms its own group at fine zoom. */
function stationGrid(count, { lat0 = 40.0, lon0 = -74.0, step = 0.05 } = {}) {
  const cols = Math.ceil(Math.sqrt(count));
  return Array.from({ length: count }, (_, i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    // Varying PM2.5 concentrations so stations have distinct rated AQI values.
    const pm25 = 5 + ((i * 7) % 90);
    return stationRow(
      `s-${String(i).padStart(3, '0')}`,
      lat0 + r * step,
      lon0 + c * step,
      pm25,
    );
  });
}

function makeHarness({
  rows = [],
  definitions = [SERVER_NETWORK],
  getSnapshot = null,
  getCoverage = null,
  fieldSource = null,
  modelSource = null,
  clock = createWorldClock(),
  viewRect = { west: -75, south: 39.5, east: -72, north: 42 },
  eyeHeightM = 100_000,
  degPerPx = 0.0005,
  measured = true,
  heightResult = 120,
  usePicking = false,
} = {}) {
  let rect = viewRect;
  let eyeM = eyeHeightM;
  let scaleDegPerPx = degPerPx;
  const moveEndListeners = new Set();
  const changedListeners = new Set();
  const clicks = [];
  const flights = [];
  const overlayEvents = [];
  const clearCalls = [];
  const heightReads = [];
  const snapshotCalls = [];

  const viewer = { canvas: { clientWidth: 800, clientHeight: 600 } };
  const centre = () =>
    rect
      ? { lon: (rect.west + rect.east) / 2, lat: (rect.south + rect.north) / 2 }
      : { lon: -73.5, lat: 40.7 };

  const { draw } = bindFakeDraw(viewer, {
    camera: {
      on: (event, fn) => {
        const set = event === 'moveEnd' ? moveEndListeners : changedListeners;
        set.add(fn);
        return () => set.delete(fn);
      },
      viewRectangle: () => rect,
      pose: () => ({ height: eyeM }),
      flyTo: (destination, options) => flights.push({ destination, options }),
    },
    query: {
      pickEllipsoid: measured
        ? (x, y) => {
            const c = centre();
            return fromDegrees(
              c.lon + (x - 400) * scaleDegPerPx,
              c.lat + (300 - y) * scaleDegPerPx,
            );
          }
        : undefined,
      isOccluded: () => false,
      sampleHeightNow: (point) => {
        heightReads.push({ lon: point.lon, lat: point.lat });
        return typeof heightResult === 'function'
          ? heightResult(point)
          : heightResult;
      },
    },
    globe: {
      isSettled: () => true,
      imagery: { add: (spec) => ({ spec, remove() {} }) },
    },
  });

  const source = {
    ...(definitions !== undefined ? { definitions } : {}),
    getSnapshot: async (request) => {
      snapshotCalls.push(request);
      if (getSnapshot) return getSnapshot(request);
      const list = typeof rows === 'function' ? rows(request) : rows;
      return request?.mode === 'aqi' ? onAqiPeriods(list) : list;
    },
    ...(getCoverage ? { getCoverage } : {}),
  };

  let visibleOverlays = [];
  const overlayHost = {
    setEntries(sourceId, entries, options) {
      visibleOverlays = entries;
      overlayEvents.push({ sourceId, entries, options });
    },
    setVisible() {},
    clearSource(sourceId) {
      visibleOverlays = [];
      clearCalls.push(sourceId);
    },
  };

  const layer = createAirQualityLayer({
    source,
    overlayHost,
    input: () => ({
      onClick: (fn) => {
        clicks.push(fn);
        return () => {
          const idx = clicks.indexOf(fn);
          if (idx >= 0) clicks.splice(idx, 1);
        };
      },
    }),
    picking: usePicking ? picking : null,
    fieldSource,
    modelSource,
    clock,
    registerCredit: () => true,
  });

  layer.init(viewer);

  const points = () => draw.find('air-quality:points:');
  const click = (id, extra = {}) => {
    for (const fn of [...clicks]) {
      fn({
        screenPosition: { x: 400, y: 300 },
        gesture: { travelPx: 0, durationMs: 40 },
        drawHit: id ? { set: points().spec.id, id, surface: false } : null,
        surface: !id,
        ...extra,
      });
    }
  };
  const setCamera = ({
    viewRect: nextRect,
    eyeHeightM: nextEye,
    degPerPx: nextDeg,
  } = {}) => {
    if (nextRect !== undefined) rect = nextRect;
    if (nextEye !== undefined) eyeM = nextEye;
    if (nextDeg !== undefined) scaleDegPerPx = nextDeg;
    for (const fn of [...moveEndListeners]) fn();
  };
  const emitChanged = (nextEye) => {
    if (nextEye !== undefined) eyeM = nextEye;
    for (const fn of [...changedListeners]) fn();
  };

  return {
    layer,
    viewer,
    draw,
    points,
    clock,
    click,
    clicks,
    flights,
    setCamera,
    emitChanged,
    snapshotCalls,
    heightReads,
    overlayEvents,
    clearCalls,
    currentOverlays: () => visibleOverlays,
  };
}

test('canAutoManage is true only for one keyless viewport-driven station provider', () => {
  const overlayHost = { setEntries() {}, setVisible() {}, clearSource() {} };
  const baseSource = { getSnapshot: async () => [] };

  // Hosted-style single keyless provider, no field/model.
  const eligible = createAirQualityLayer({
    source: { ...baseSource, definitions: [SERVER_NETWORK] },
    overlayHost,
  });
  assert.equal(eligible.canAutoManage, true);

  // An implicit source does not guarantee a bounded viewport request.
  const implicitSingle = createAirQualityLayer({
    source: baseSource,
    overlayHost,
  });
  assert.equal(implicitSingle.canAutoManage, false);

  // Standalone provider requiring a user API key is not eligible.
  const keyed = createAirQualityLayer({
    source: {
      ...baseSource,
      definitions: [{ ...SERVER_NETWORK, requiresKeyId: 'network' }],
    },
    overlayHost,
  });
  assert.equal(keyed.canAutoManage, false);

  // Multi-provider composition is not eligible.
  const multi = createAirQualityLayer({
    source: {
      ...baseSource,
      definitions: [
        SERVER_NETWORK,
        { ...SERVER_NETWORK, id: 'national', network: 'National' },
      ],
    },
    overlayHost,
  });
  assert.equal(multi.canAutoManage, false);

  // Layer with a model field source is not eligible.
  const withField = createAirQualityLayer({
    source: { ...baseSource, definitions: [SERVER_NETWORK] },
    overlayHost,
    fieldSource: { getManifest: async () => ({}), getStep: async () => ({}) },
  });
  assert.equal(withField.canAutoManage, false);

  // Layer with a spot model source is not eligible.
  const withModel = createAirQualityLayer({
    source: { ...baseSource, definitions: [SERVER_NETWORK] },
    overlayHost,
    modelSource: { readAt: () => null },
  });
  assert.equal(withModel.canAutoManage, false);
});

test('pre-enable setAutoManaged suppresses unselected ambient labels while preserving group symbols, selection and picks', async () => {
  const rows = [
    // Three clustered stations (close together) + one isolated station.
    stationRow('c1', 40.7, -74.0, 12),
    stationRow('c2', 40.71, -74.01, 45),
    stationRow('c3', 40.72, -73.99, 60),
    stationRow('solo', 41.2, -73.1, 18),
  ];
  const h = makeHarness({
    rows,
    degPerPx: 0.01, // 46 px = 0.46 deg -> c1/c2/c3 group together, solo stays single.
    usePicking: true,
  });
  try {
    // Controller notifies before enable; repeated calls are idempotent.
    h.layer.setAutoManaged(true);
    h.layer.setAutoManaged(true);
    h.layer.enable();
    assert.equal(await h.layer.update(), true);

    const items = [...h.points().items.values()];
    assert.equal(
      items.length,
      2,
      'draws one group bubble and one single station',
    );
    const bubble = items.find((item) => item.outlineWidth === 1.5);
    const single = h.points().items.get('air-quality:network:solo:aqi');
    assert.ok(bubble, 'keeps existing group bubble symbol');
    assert.equal(bubble.pixelSize, Math.round(12 + 6 * Math.log10(3)));
    assert.deepEqual(bubble.outlineColor, [1, 1, 1, 0.85]);
    assert.ok(single, 'keeps single station symbol');
    assert.equal(single.pixelSize, 7);
    assert.notEqual(single.color, AIR_QUALITY_UNRATED_COLOR);

    // Ambient labels publish bounded AQI-prefixed pill badges without station tails.
    assert.equal(h.currentOverlays().length, 1);
    assert.equal(h.currentOverlays()[0].id, 'network:solo:aqi');
    assert.match(
      h.currentOverlays()[0].badge?.text ?? '',
      /^AQI \d+/,
      'rated station carries AQI-prefixed badge symbol',
    );
    assert.equal(
      h.currentOverlays()[0].title,
      '',
      'unselected auto station renders pill-only without station-name tail',
    );

    // Pick ownership remains active so other layers do not steal station or group clicks.
    assert.equal(picking.isOwnedByOtherLayer('flights', single.id), true);
    assert.equal(picking.isOwnedByOtherLayer('flights', bubble.id), true);

    // Clicking the single station selects it and reveals its full station name beside the AQI badge.
    h.click(single.id);
    assert.equal(
      h.layer.getRowControls().summary.result?.key,
      'network:solo:aqi',
    );
    assert.equal(h.points().items.get(single.id).pixelSize, 13);
    assert.equal(h.points().items.get(single.id).outlineColor, '#36dcff');
    assert.equal(h.currentOverlays().length, 1);
    assert.equal(h.currentOverlays()[0].id, 'network:solo:aqi');
    assert.match(h.currentOverlays()[0].title, /Station solo/);
    assert.match(h.currentOverlays()[0].badge?.text ?? '', /^AQI \d+/);

    // Clicking a group bubble still flies in while preserving the selected station.
    h.click(bubble.id);
    assert.equal(h.flights.length, 1);
    assert.equal(
      h.layer.getRowControls().summary.result?.key,
      'network:solo:aqi',
    );

    // Clicking open map clears selection and returns to quiet pill-only ambient label.
    h.click(null);
    assert.equal(h.layer.getRowControls().summary.result ?? null, null);
    assert.equal(h.currentOverlays().length, 1);
    assert.match(h.currentOverlays()[0].badge?.text ?? '', /^AQI \d+/);
    assert.equal(h.currentOverlays()[0].title, '');
  } finally {
    h.layer.destroy();
  }
});

test('auto mode prefilters off-view stations, enforces desktop (120) and constrained (48) caps, and always preserves the selected station', async () => {
  const inView = stationGrid(180, { lat0: 40.0, lon0: -74.5, step: 0.08 });
  // Low-value station placed outside the viewport rectangle, then selected.
  const offViewSelected = stationRow('far-selected', 51.5, -0.12, 2);
  // Extra off-view stations that should be excluded before grouping.
  const offViewOthers = [
    stationRow('far-1', 51.6, -0.1, 80),
    stationRow('far-2', 52.0, 0.5, 90),
  ];
  const h = makeHarness({
    rows: [...inView, offViewSelected, ...offViewOthers],
    viewRect: { west: -75.0, south: 39.8, east: -73.0, north: 41.5 },
    degPerPx: 0.0001, // Fine zoom so each in-view station is its own group.
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.enable();
    assert.equal(await h.layer.update(), true);

    // Off-view stations are excluded; desktop auto cap is 120.
    assert.equal(h.points().items.size, 120);
    assert.equal(h.points().items.has('air-quality:network:far-1:aqi'), false);
    assert.equal(h.points().items.has('air-quality:network:far-2:aqi'), false);
    assert.equal(
      h.points().items.has('air-quality:network:far-selected:aqi'),
      false,
    );

    // Selecting a station (even off-view and low-value) preserves it within the 120 cap.
    h.layer.setParams({ station: 'network:far-selected:aqi' });
    assert.equal(h.points().items.size, 120);
    assert.equal(
      h.points().items.has('air-quality:network:far-selected:aqi'),
      true,
    );
    // Selected station outside viewRectangle does not publish an off-screen label;
    // in-view auto ambient labels stay bounded to the desktop cohort cap (24).
    assert.equal(
      h.currentOverlays().some((e) => e.id === 'network:far-selected:aqi'),
      false,
    );
    assert.ok(h.currentOverlays().length <= 24);
    assert.ok(h.currentOverlays().every((e) => Boolean(e.badge?.text)));

    // Tightening via setVolumeCap({ maxStations: 48 }) reconciles immediately with zero fetches.
    const callsBeforeCap = h.snapshotCalls.length;
    h.layer.setVolumeCap({ maxStations: 48 });
    assert.equal(h.snapshotCalls.length, callsBeforeCap);
    assert.equal(h.points().items.size, 48);
    assert.equal(
      h.points().items.has('air-quality:network:far-selected:aqi'),
      true,
      'selected station survives constrained 48 cap',
    );

    // Clearing volume cap while still auto-managed restores desktop auto cap (120) with zero fetches.
    h.layer.setVolumeCap(null);
    assert.equal(h.snapshotCalls.length, callsBeforeCap);
    assert.equal(h.points().items.size, 120);
    assert.equal(
      h.points().items.has('air-quality:network:far-selected:aqi'),
      true,
    );
  } finally {
    h.layer.destroy();
  }
});

test('cap ranking prefers multi-station groups and rated stations over unrated ones, including without pickEllipsoid', async () => {
  const rows = [
    // 50 low-cost sensors (unrated on US AQI).
    ...Array.from({ length: 50 }, (_, i) =>
      stationRow(
        `unrated-${String(i).padStart(2, '0')}`,
        40.0 + i * 0.02,
        -74.5,
        5,
        {
          monitor: false,
        },
      ),
    ),
    // 10 rated reference monitors.
    ...Array.from({ length: 10 }, (_, i) =>
      stationRow(
        `rated-${String(i).padStart(2, '0')}`,
        40.0 + i * 0.02,
        -73.8,
        30 + i * 5,
      ),
    ),
  ];
  const h = makeHarness({
    rows,
    viewRect: { west: -75.0, south: 39.8, east: -73.0, north: 41.5 },
    measured: false, // Exercise fallback path when camera has no pickEllipsoid.
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.setVolumeCap({ maxStations: 12 });
    h.layer.enable();
    assert.equal(await h.layer.update(), true);

    assert.equal(h.points().items.size, 12);
    // All 10 rated monitors must survive the cap before any unrated sensor takes a slot.
    for (let i = 0; i < 10; i++) {
      assert.equal(
        h
          .points()
          .items.has(
            `air-quality:network:rated-${String(i).padStart(2, '0')}:aqi`,
          ),
        true,
      );
    }
  } finally {
    h.layer.destroy();
  }
});

test('mid-flight setVolumeCap applies immediately on snapshot arrival', async () => {
  let resolveFetch;
  const rows = stationGrid(100, { lat0: 40.0, lon0: -74.5, step: 0.08 });
  const h = makeHarness({
    getSnapshot: (request) =>
      new Promise((resolve) => {
        resolveFetch = () =>
          resolve(request?.mode === 'aqi' ? onAqiPeriods(rows) : rows);
      }),
    viewRect: { west: -75.0, south: 39.8, east: -73.0, north: 41.5 },
    degPerPx: 0.0001,
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.enable();
    const pending = h.layer.update();
    h.layer.setVolumeCap({ maxStations: 48 });
    resolveFetch();
    assert.equal(await pending, true);
    assert.equal(h.points().items.size, 48);
  } finally {
    h.layer.destroy();
  }
});

test('promotion restores full manual presentation and field without refetching stations; unpromoted release leaves no surprises', async () => {
  const rows = stationGrid(150, { lat0: 40.0, lon0: -74.5, step: 0.08 });
  let manifestCalls = 0;
  const fieldSource = {
    getManifest: async () => {
      manifestCalls++;
      throw Object.assign(new Error('not configured'), {
        code: 'not_configured',
      });
    },
    getStep: async () => ({}),
  };
  const h = makeHarness({
    rows,
    fieldSource,
    viewRect: { west: -75.0, south: 39.8, east: -73.0, north: 41.5 },
    degPerPx: 0.0001,
  });
  try {
    h.layer.setAutoManaged(true);
    assert.equal(h.layer.managesTimelineReads, true);
    h.layer.setVolumeCap({ maxStations: 48 });
    h.layer.enable();
    assert.equal(await h.layer.update(), true);

    assert.equal(h.points().items.size, 48);
    assert.ok(
      h.currentOverlays().length <= 12,
      'constrained auto cohort stays compact (<= 12)',
    );
    assert.equal(
      manifestCalls,
      0,
      'no field manifest request while auto-managed',
    );

    // Controller promotion sequence: setAutoManaged(false, { promote: true }) + setVolumeCap(null).
    const stationCallsBeforePromote = h.snapshotCalls.length;
    h.layer.setAutoManaged(false, { promote: true });
    assert.equal(h.layer.managesTimelineReads, false);
    h.layer.setVolumeCap(null);
    await settle();

    assert.equal(
      h.snapshotCalls.length,
      stationCallsBeforePromote,
      'promotion does not refetch station snapshots',
    );
    assert.equal(
      h.points().items.size,
      150,
      'promotion restores full uncapped stations',
    );
    assert.ok(
      h.currentOverlays().length > 1,
      'promotion restores ambient station labels',
    );
    assert.equal(
      manifestCalls,
      1,
      'promotion allows field manifest check when configured',
    );

    // Re-entering auto mode re-applies compact ambient cohort and cap immediately.
    h.layer.setAutoManaged(true);
    h.layer.setVolumeCap({ maxStations: 48 });
    assert.equal(h.points().items.size, 48);
    assert.ok(h.currentOverlays().length <= 12);

    // Unpromoted release (retirement / Smart Layers OFF / Clear All) + setVolumeCap(null):
    // must NOT start field fetches, station fetches, or flash ambient labels.
    const manifestBeforeRelease = manifestCalls;
    const stationCallsBeforeRelease = h.snapshotCalls.length;
    const overlaysBeforeRelease = h.overlayEvents.length;
    const overlayCountBeforeRelease = h.currentOverlays().length;
    h.layer.setAutoManaged(false);
    h.layer.setVolumeCap(null);
    await settle();

    assert.equal(manifestCalls, manifestBeforeRelease);
    assert.equal(h.snapshotCalls.length, stationCallsBeforeRelease);
    assert.equal(h.overlayEvents.length, overlaysBeforeRelease);
    assert.equal(h.currentOverlays().length, overlayCountBeforeRelease);
  } finally {
    h.layer.destroy();
  }
});

const tickSteps = (t, count, ms = 250) => {
  for (let i = 0; i < count; i++) t.mock.timers.tick(ms);
};

test('auto mode bounds terrain height probes by altitude, desktop/constrained budget, and retry cap', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: Date.parse('2026-10-20T12:00:00Z'),
  });
  const rows = stationGrid(30, { lat0: 40.0, lon0: -74.5, step: 0.05 });
  const h = makeHarness({
    rows,
    viewRect: { west: -75.0, south: 39.8, east: -73.0, north: 41.5 },
    eyeHeightM: 100_000, // Metro altitude: manual reads terrain (<= 200 km), auto does not (> 60 km).
    degPerPx: 0.0001,
    heightResult: 250,
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.enable();
    await h.layer.update();
    tickSteps(t, 10, 250);
    assert.equal(
      h.heightReads.length,
      0,
      'zero terrain height reads above AUTO_GROUND_EYE_MAX_M (60 km)',
    );

    // Drop to City altitude (30 km) on constrained cap (48): max 4 terrain reads.
    h.layer.setVolumeCap({ maxStations: 48 });
    h.setCamera({ eyeHeightM: 30_000 });
    tickSteps(t, 20, 250);
    assert.equal(
      h.heightReads.length,
      4,
      'constrained auto mode caps terrain height reads at 4 per view',
    );

    // Widen to desktop auto (null cap -> 120): caps terrain reads at 12 per view.
    h.layer.setVolumeCap(null);
    tickSteps(t, 25, 250);
    assert.equal(
      h.heightReads.length,
      12,
      'desktop auto mode caps terrain height reads at 12 per view',
    );
  } finally {
    h.layer.destroy();
  }
});

test('auto mode caps missing-terrain retries at 1 and grounds selected station first', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: Date.parse('2026-10-20T12:00:00Z'),
  });
  const rows = [
    stationRow('center-1', 40.65, -74.0, 20),
    stationRow('center-2', 40.66, -74.01, 25),
    stationRow('center-3', 40.67, -74.02, 30),
    stationRow('center-4', 40.68, -74.03, 35),
    stationRow('edge-selected', 41.4, -73.1, 15),
  ];
  const h = makeHarness({
    rows,
    viewRect: { west: -75.0, south: 39.8, east: -73.0, north: 41.5 },
    eyeHeightM: 30_000,
    degPerPx: 0.0001,
    heightResult: null, // Simulate unloaded terrain tiles.
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.setVolumeCap({ maxStations: 48 });
    h.layer.enable();
    await h.layer.update();
    h.layer.setParams({ station: 'network:edge-selected:aqi' });

    // Even after long wait, each of the 4 capped points is retried at most once (4 reads total, not 16).
    tickSteps(t, 30, 500);
    assert.equal(h.heightReads.length, 4);
    // Selected station at the edge is grounded first despite being farther from view centre.
    assert.equal(h.heightReads[0].lat, 41.4);
    assert.equal(h.heightReads[0].lon, -73.1);
  } finally {
    h.layer.destroy();
  }
});

test('auto mode suppresses field and spot model and never passes stale, undated, or unrated values off as measured or historical', async () => {
  const now = Date.now();
  const clock = createWorldClock({ follow: ['air-quality'] });
  let fieldCalls = 0;
  let modelCalls = 0;
  let answeredAt = null;
  const rowsByRequest = (request) => {
    const baseMs = request?.atMs ?? now - 10 * 60_000;
    return [
      // Valid measured rated station.
      stationRow('good', 40.7, -74.0, 8, { observedMs: baseMs }),
      // Stale station (> 6 hours old): must be dropped.
      stationRow('stale', 40.8, -74.0, 90, {
        observedMs: baseMs - OBSERVATION_MAX_AGE_MS - 60_000,
      }),
      // Undated station (no observedMs): must be dropped in auto mode.
      stationRow('undated', 40.9, -74.0, 95, { observedMs: undefined }),
      // Low-cost sensor (unrated on US AQI): must stay neutral, never coloured as Good/Moderate.
      stationRow('sensor', 41.0, -74.0, 5, {
        observedMs: baseMs,
        monitor: false,
      }),
    ];
  };
  let answerPast = true;
  const h = makeHarness({
    clock,
    getSnapshot: async (request) => {
      answeredAt = answerPast ? (request.atMs ?? null) : null;
      const list = rowsByRequest(request);
      return request?.mode === 'aqi' ? onAqiPeriods(list) : list;
    },
    getCoverage: () => ({ stale: false, partial: false, atMs: answeredAt }),
    fieldSource: {
      getManifest: async () => {
        fieldCalls++;
        return {};
      },
      getStep: async () => {
        fieldCalls++;
        return {};
      },
    },
    modelSource: {
      readAt: () => {
        modelCalls++;
        return { status: 'ready', reading: { usAqi: 42, observedMs: now } };
      },
    },
    degPerPx: 0.0001,
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.enable();
    assert.equal(await h.layer.update(), true);

    assert.equal(fieldCalls, 0, 'no field calls in automatic mode');
    assert.equal(h.layer.getStats().fieldShown, false);

    // Stale and undated rows are excluded; rated and unrated sensor remain distinct.
    assert.equal(h.points().items.has('air-quality:network:good:aqi'), true);
    assert.equal(h.points().items.has('air-quality:network:stale:aqi'), false);
    assert.equal(
      h.points().items.has('air-quality:network:undated:aqi'),
      false,
    );
    const sensor = h.points().items.get('air-quality:network:sensor:aqi');
    assert.ok(sensor);
    assert.equal(sensor.color, AIR_QUALITY_UNRATED_COLOR);
    assert.equal(sensor.meta.aqi, null);

    // Spot model is never queried for a point far from any station.
    const farValue = h.layer.getValueAt(10, 10);
    assert.equal(modelCalls, 0);
    assert.equal(farValue?.value, null);
    assert.equal(farValue?.model, undefined);

    // Past hour answered by source draws historical stations.
    const pastHour = Math.floor(now / HOUR) * HOUR - 3 * HOUR;
    clock.seek(pastHour + 20 * 60_000);
    await settle();
    assert.equal(h.snapshotCalls.at(-1).atMs, pastHour);
    assert.equal(h.points().show, true);
    assert.equal(h.points().items.has('air-quality:network:good:aqi'), true);

    // Past hour NOT answered by source (returns live coverage only) draws nothing.
    answerPast = false;
    const earlierHour = pastHour - 2 * HOUR;
    clock.seek(earlierHour);
    await settle();
    assert.equal(h.points().show, false);

    // Ahead of now: stations hidden and update() sends no live snapshot request.
    const asksBeforeFuture = h.snapshotCalls.length;
    clock.seek(now + 4 * HOUR);
    await settle();
    assert.equal(await h.layer.update(), true);
    assert.equal(h.snapshotCalls.length, asksBeforeFuture);
    assert.equal(h.points().show, false);
  } finally {
    h.layer.destroy();
  }
});

test('disable, releaseMemory and destroy abort in-flight work, cancel timers, and reclaim caches', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: Date.parse('2026-10-20T12:00:00Z'),
  });
  let aborted = false;
  let resolveSlow;
  let fetchCount = 0;
  const rows = stationGrid(20, { lat0: 40.0, lon0: -74.5, step: 0.05 });
  const h = makeHarness({
    getSnapshot: (request) => {
      fetchCount++;
      if (fetchCount === 1) {
        return Promise.resolve(onAqiPeriods(rows));
      }
      request.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      return new Promise((resolve) => {
        resolveSlow = () => resolve(onAqiPeriods(rows));
      });
    },
    eyeHeightM: 30_000,
    degPerPx: 0.0001,
    usePicking: true,
  });
  const ownedPoints = h.points();
  try {
    h.layer.setAutoManaged(true);
    h.layer.enable();
    await h.layer.update();

    // Start a second fetch (simulating viewport move) and disable before it resolves.
    h.setCamera({
      viewRect: { west: -74.9, south: 39.9, east: -73.1, north: 41.4 },
    });
    t.mock.timers.tick(450); // Fires 400 ms followView debounce and first ground pass.
    assert.equal(fetchCount, 2);
    const heightReadsAtDisable = h.heightReads.length;
    assert.ok(heightReadsAtDisable > 0, 'terrain reads started before disable');

    // While enabled, releaseMemory refuses to drop live state.
    assert.equal(h.layer.releaseMemory(), false);

    h.layer.disable();
    assert.equal(aborted, true, 'disable aborts in-flight snapshot request');
    assert.equal(ownedPoints.show, false);
    assert.equal(h.currentOverlays().length, 0);

    // Late resolution after disable does not redraw, and no further ground reads fire.
    resolveSlow();
    t.mock.timers.tick(5000);
    assert.equal(ownedPoints.show, false);
    assert.equal(
      h.heightReads.length,
      heightReadsAtDisable,
      'disable cancels pending terrain height timer',
    );

    // While disabled, releaseMemory reclaims cached readings and empties draw set.
    assert.equal(h.layer.releaseMemory(), true);
    assert.equal(h.layer.getStats().count, 0);
    assert.equal(ownedPoints.items.size, 0);

    // Re-enabling after releaseMemory draws nothing stale until fresh data arrives.
    h.layer.enable();
    assert.equal(ownedPoints.items.size, 0);
  } finally {
    h.layer.destroy();
  }
  assert.equal(h.clicks.length, 0);
  assert.equal(ownedPoints.disposed, true);
});

test('manual mode remains completely unchanged when setAutoManaged is not enabled', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: Date.parse('2026-10-20T12:00:00Z'),
  });
  const rows = stationGrid(140, { lat0: 40.0, lon0: -74.5, step: 0.08 });
  const h = makeHarness({
    rows,
    viewRect: { west: -75.0, south: 39.8, east: -73.0, north: 41.5 },
    eyeHeightM: 100_000, // Within manual 200 km ground read ceiling.
    degPerPx: 0.0001,
    heightResult: 180,
  });
  try {
    h.layer.enable();
    assert.equal(await h.layer.update(), true);

    // All 140 stations draw uncapped and ambient labels publish normally.
    assert.equal(h.points().items.size, 140);
    assert.ok(h.currentOverlays().length > 1);

    // Manual terrain reads still run at 100 km altitude.
    t.mock.timers.tick(1000);
    assert.ok(h.heightReads.length > 0);
  } finally {
    h.layer.destroy();
  }
});

test('automatic station acquisition skips globe sentinels and pullbacks and limits the decoded response', async () => {
  const h = makeHarness({
    viewRect: { west: -180, south: -90, east: 180, north: 90 },
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.enable();
    await h.layer.update();
    assert.equal(h.snapshotCalls.length, 0);
    h.setCamera({
      eyeHeightM: 2_000_000,
      viewRect: { west: -75, south: 39, east: -73, north: 42 },
    });
    await h.layer.update();
    assert.equal(h.snapshotCalls.length, 0);
    h.setCamera({ eyeHeightM: 280_000 });
    await h.layer.update();
    assert.equal(h.snapshotCalls.length, 1);
    assert.equal(h.snapshotCalls[0].automatic, true);
    assert.deepEqual(h.snapshotCalls[0].view.slice(0, 4), [-75, 39, -73, 42]);
    const source = createAirQualitySnapshotSource({
      endpoint: '/stations',
      fetchImpl: async () =>
        Response.json(
          { schemaVersion: 1, readings: [] },
          { headers: { 'Content-Length': String(4 * 1024 * 1024 + 1) } },
        ),
    });
    const view = h.snapshotCalls[0].view;
    await assert.rejects(source.getSnapshot({ view, automatic: true }), {
      code: 'RESPONSE_TOO_LARGE',
    });
    assert.deepEqual(await source.getSnapshot({ view }), []);
  } finally {
    h.layer.destroy();
  }
});

/** Real worldClock with controllable wall time, monotonic time and tick callback. */
function steppedAutoClock(wallMs) {
  let wall = wallMs;
  let mono = 0;
  let tickFn = null;
  const clock = createWorldClock({
    follow: ['air-quality'],
    now: () => wall,
    monotonicNow: () => mono,
    setInterval: (fn) => {
      tickFn = fn;
      return 1;
    },
    clearInterval: () => {
      tickFn = null;
    },
    requestFrame: null,
    cancelFrame: null,
  });
  return {
    clock,
    advance(realMs, publish = true) {
      mono += realMs;
      if (publish) tickFn?.();
    },
  };
}

test('fast automatic playback coalesces hours and camera changes until slowdown or pause', async (t) => {
  const wall = Date.UTC(2026, 11, 13, 11, 15);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: wall });
  const { clock, advance } = steppedAutoClock(wall);
  let at = null;
  const h = makeHarness({
    clock,
    getSnapshot: async (request) => {
      at = request.atMs ?? null;
      return onAqiPeriods([
        stationRow('visible', 40.7, -74, 8, { observedMs: at ?? wall }),
      ]);
    },
    getCoverage: () => ({ atMs: at }),
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.enable();
    await h.layer.update();
    const start = wall - 120 * HOUR;
    clock.seek(start);
    await settle();
    assert.equal(h.layer.getStats().count, 1);
    const before = h.snapshotCalls.length;
    clock.play({ continuous: true, rate: 36_000 });
    // A manager update can arrive between the hour boundary and the next
    // clock notification. It must still drop the previous observation.
    advance(100, false);
    assert.equal(await h.layer.update(), true);
    assert.equal(h.layer.getStats().count, 0);
    t.mock.timers.tick(100);
    for (let i = 1; i < 50; i++) {
      advance(100);
      t.mock.timers.tick(100);
      assert.equal(clock.getState().buffering, false);
      if (i === 4)
        h.setCamera({
          viewRect: { west: -75, south: 39, east: -73, north: 41 },
        });
    }
    await settle();
    assert.equal(clock.now(), start + 50 * HOUR);
    assert.equal(h.snapshotCalls.length, before);
    assert.equal(h.layer.getStats().count, 0);
    assert.equal(await h.layer.update(), true);
    assert.equal(h.snapshotCalls.length, before);
    clock.setRate(600);
    await settle();
    assert.equal(h.snapshotCalls.length, before + 1);
    assert.equal(at, Math.floor(clock.now() / HOUR) * HOUR);
    assert.equal(h.layer.getStats().count, 1);
    clock.setRate(7200);
    advance(5000);
    await settle();
    assert.equal(h.layer.getStats().count, 0);
    assert.equal(h.snapshotCalls.length, before + 1);
    clock.pause();
    await settle();
    assert.equal(h.snapshotCalls.length, before + 2);
    assert.equal(at, Math.floor(clock.now() / HOUR) * HOUR);
    assert.equal(h.layer.getStats().count, 1);
  } finally {
    h.layer.destroy();
    clock.goLive();
  }
});

test('station budgets survive hour changes, camera stops and automatic reclamation and retry the last hour', async (t) => {
  const wall = Date.UTC(2026, 11, 13, 11, 15);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: wall });
  for (const cached of [false, true]) {
    const { clock } = steppedAutoClock(wall);
    const until = Date.now() + 7_000;
    let calls = 0;
    const h = makeHarness({
      clock,
      getSnapshot: async () => {
        calls++;
        if (calls === 1 && !cached)
          throw Object.assign(new Error('busy'), {
            code: 'rate_limited',
            retryAt: until,
          });
        return [];
      },
      getCoverage: () =>
        calls === 1 ? { failureStatus: 429, stale: true, retryAt: until } : {},
    });
    try {
      h.layer.setAutoManaged(true);
      h.layer.enable();
      await h.layer.update();
      clock.seek(wall - HOUR);
      h.setCamera({ viewRect: { west: -75, south: 39, east: -73, north: 41 } });
      t.mock.timers.tick(500);
      await settle();
      assert.equal(calls, 1);
      h.layer.disable();
      assert.equal(h.layer.releaseMemory(), true);
      h.layer.enable();
      assert.equal(await h.layer.update(), true);
      clock.seek(wall - 4 * HOUR);
      t.mock.timers.tick(6499);
      await settle();
      assert.equal(calls, 1);
      t.mock.timers.tick(102);
      await settle();
      assert.equal(calls, 2);
      assert.equal(
        h.snapshotCalls.at(-1).atMs,
        Math.floor(clock.now() / HOUR) * HOUR,
      );
    } finally {
      h.layer.destroy();
      clock.goLive();
    }
  }
});

test('auto mode evaluates held observations honestly on same-hour seek, play crossings and live boundary without refetches', async () => {
  const hourStart = Date.UTC(2026, 10, 26, 12, 0, 0);
  const wallNow = hourStart + 45 * 60_000;
  const { clock, advance } = steppedAutoClock(wallNow);
  // Pre-folded AQI stations matching Hosted's live snapshot contract, including
  // a multi-pollutant monitor and a low-cost sensor with distinct valueTimes.
  const heldStations = [
    {
      id: 'network:early:aqi',
      provider: 'network',
      stationId: 'early',
      name: 'Early Station',
      zone: 'Metro',
      lat: 40.5,
      lon: -74.0,
      parameter: 'aqi',
      scale: 'US AQI',
      kind: 'observation',
      monitor: true,
      values: { pm25: 10 },
      valueTimes: { pm25: hourStart + 5 * 60_000 },
      observedMs: hourStart + 5 * 60_000,
    },
    {
      id: 'network:late:aqi',
      provider: 'network',
      stationId: 'late',
      name: 'Late Station',
      zone: 'Metro',
      lat: 40.6,
      lon: -73.9,
      parameter: 'aqi',
      scale: 'US AQI',
      kind: 'observation',
      monitor: true,
      values: { pm25: 60 },
      valueTimes: { pm25: hourStart + 30 * 60_000 },
      observedMs: hourStart + 30 * 60_000,
    },
    {
      id: 'network:expiring:aqi',
      provider: 'network',
      stationId: 'expiring',
      name: 'Expiring Station',
      zone: 'Metro',
      lat: 40.7,
      lon: -73.8,
      parameter: 'aqi',
      scale: 'US AQI',
      kind: 'observation',
      monitor: true,
      values: { pm25: 20 },
      valueTimes: { pm25: hourStart - 6 * HOUR + 20 * 60_000 },
      observedMs: hourStart - 6 * HOUR + 20 * 60_000,
    },
    {
      id: 'network:mixed:aqi',
      provider: 'network',
      stationId: 'mixed',
      name: 'Mixed Monitor',
      zone: 'Metro',
      lat: 40.8,
      lon: -73.7,
      parameter: 'aqi',
      scale: 'US AQI',
      kind: 'observation',
      monitor: true,
      // PM2.5 (10 µg/m³ -> Good/Moderate ~53) at 12:05; high NO2 (~160) at 12:30.
      values: { pm25: 10, no2: 400 },
      hourValues: { pm25: 11, no2: 400 },
      valueTimes: {
        pm25: hourStart + 5 * 60_000,
        no2: hourStart + 30 * 60_000,
      },
      observedMs: hourStart + 30 * 60_000,
    },
    {
      id: 'network:sensor:aqi',
      provider: 'network',
      stationId: 'sensor',
      name: 'Mixed Sensor',
      zone: 'Metro',
      lat: 40.9,
      lon: -73.6,
      parameter: 'aqi',
      scale: 'US AQI',
      kind: 'observation',
      monitor: false,
      values: { pm25: 8, no2: 30 },
      valueTimes: {
        pm25: hourStart + 5 * 60_000,
        no2: hourStart + 30 * 60_000,
      },
      observedMs: hourStart + 30 * 60_000,
    },
  ];
  const h = makeHarness({
    clock,
    getSnapshot: async () => heldStations,
    getCoverage: () => ({ stale: false, partial: false, atMs: null }),
    viewRect: { west: -75.0, south: 39.8, east: -73.0, north: 41.5 },
    degPerPx: 0.0001,
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.enable();
    assert.equal(await h.layer.update(), true);
    assert.equal(h.snapshotCalls.length, 1);

    // Live at 12:45: early, late, mixed (led by 12:30 NO2) and sensor draw; expiring (06:20) is >6h old.
    assert.equal(h.points().items.has('air-quality:network:early:aqi'), true);
    assert.equal(h.points().items.has('air-quality:network:late:aqi'), true);
    assert.equal(
      h.points().items.has('air-quality:network:expiring:aqi'),
      false,
    );
    assert.equal(
      h.points().items.get('air-quality:network:mixed:aqi').meta.aqi?.leading,
      'no2',
    );
    assert.equal(
      h.points().items.get('air-quality:network:sensor:aqi').meta.observedMs,
      hourStart + 30 * 60_000,
    );

    // Seek back within the current hour to 12:15: no refetch, 12:30 observations drop,
    // 06:20 expiring observation is valid, and mixed/sensor stay at their honest 12:05 times.
    clock.seek(hourStart + 15 * 60_000);
    assert.equal(h.snapshotCalls.length, 1);
    assert.equal(h.points().items.has('air-quality:network:early:aqi'), true);
    assert.equal(h.points().items.has('air-quality:network:late:aqi'), false);
    assert.equal(
      h.points().items.has('air-quality:network:expiring:aqi'),
      true,
    );
    const mixedAt15 = h.points().items.get('air-quality:network:mixed:aqi');
    assert.ok(mixedAt15);
    assert.equal(mixedAt15.meta.aqi?.leading, 'pm25');
    const mixed = h.layer
      .getContextPopulation()
      .find((row) => row.stationId === 'mixed');
    assert.deepEqual(mixed.values, { pm25: 10 });
    assert.deepEqual(mixed.hourValues, { pm25: 11 });
    assert.deepEqual(mixed.valueTimes, { pm25: hourStart + 5 * 60_000 });
    assert.equal(mixedAt15.meta.observedMs, hourStart + 5 * 60_000);
    const sensorAt15 = h.points().items.get('air-quality:network:sensor:aqi');
    assert.ok(sensorAt15);
    assert.equal(sensorAt15.meta.observedMs, hourStart + 5 * 60_000);
    assert.equal(sensorAt15.color, AIR_QUALITY_UNRATED_COLOR);

    // Play forward from 12:15 at 60x: non-crossing ticks perform zero apply work.
    clock.play({ rate: 60 });
    const revStart = h.layer.getStats().recordsRevision;
    for (let m = 1; m <= 5; m++) advance(1000); // 12:16 .. 12:20:00 (still valid)
    assert.equal(h.layer.getStats().recordsRevision, revStart);
    assert.equal(
      h.points().items.has('air-quality:network:expiring:aqi'),
      true,
    );

    // Cross 12:20:00 -> 12:20:06: expiring leaves.
    advance(100);
    assert.equal(h.layer.getStats().recordsRevision, revStart + 1);
    assert.equal(
      h.points().items.has('air-quality:network:expiring:aqi'),
      false,
    );

    // Non-crossing ticks up to 12:29:06: zero apply work.
    const revMid = h.layer.getStats().recordsRevision;
    for (let m = 0; m < 9; m++) advance(1000);
    assert.equal(h.layer.getStats().recordsRevision, revMid);
    assert.equal(h.points().items.has('air-quality:network:late:aqi'), false);

    // Cross 12:30:00 -> 12:30:06: late appears, mixed updates to 12:30 NO2, sensor updates to 12:30.
    advance(1000);
    assert.equal(h.layer.getStats().recordsRevision, revMid + 1);
    assert.equal(h.points().items.has('air-quality:network:late:aqi'), true);
    assert.equal(
      h.points().items.get('air-quality:network:mixed:aqi').meta.aqi?.leading,
      'no2',
    );
    assert.equal(
      h.points().items.get('air-quality:network:sensor:aqi').meta.observedMs,
      hourStart + 30 * 60_000,
    );
    assert.equal(h.snapshotCalls.length, 1);

    // Seek back to 12:10, then goLive() -> live boundary restores 12:30 readings without refetching.
    clock.seek(hourStart + 10 * 60_000);
    assert.equal(h.points().items.has('air-quality:network:late:aqi'), false);
    clock.goLive();
    assert.equal(h.points().items.has('air-quality:network:late:aqi'), true);
    assert.equal(h.snapshotCalls.length, 1);
  } finally {
    h.layer.destroy();
  }
});

test('auto mode filters a live response arriving after same-hour rewind and drops one arriving after cross-hour rewind', async () => {
  const hourStart = Date.UTC(2026, 10, 26, 12, 0, 0);
  const wallNow = hourStart + 45 * 60_000;
  const { clock, advance } = steppedAutoClock(wallNow);
  const pending = [];
  let answeredAt = null;
  const h = makeHarness({
    clock,
    getSnapshot: (request) =>
      new Promise((resolve) => {
        pending.push({ request, resolve });
      }),
    getCoverage: () => ({ stale: false, partial: false, atMs: answeredAt }),
    viewRect: { west: -75.0, south: 39.8, east: -73.0, north: 41.5 },
    degPerPx: 0.0001,
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.enable();

    // Start a live request while live at 12:45, then rewind within the same hour to 12:15 before it lands.
    const liveUpdate = h.layer.update();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].request.atMs, undefined);

    clock.seek(hourStart + 15 * 60_000);
    assert.equal(
      pending.length,
      1,
      'same-hour rewind keeps the in-flight live request without starting another',
    );
    assert.equal(pending[0].request.signal.aborted, false);

    // Resolve the live response after rewind with both pre-cursor (12:05) and post-cursor (12:30) rows.
    answeredAt = null;
    pending[0].resolve(
      onAqiPeriods([
        stationRow('early', 40.5, -74.0, 12, {
          observedMs: hourStart + 5 * 60_000,
        }),
        stationRow('late', 40.6, -73.9, 45, {
          observedMs: hourStart + 30 * 60_000,
        }),
      ]),
    );
    assert.equal(await liveUpdate, true);

    // Only the 12:05 observation draws at 12:15; the 12:30 observation is held unshown.
    assert.equal(h.points().items.has('air-quality:network:early:aqi'), true);
    assert.equal(h.points().items.has('air-quality:network:late:aqi'), false);

    // Playing past 12:30 reveals the held 12:30 observation without another fetch.
    clock.play({ rate: 60 });
    advance(15_000); // 12:15 -> 12:30
    assert.equal(h.points().items.has('air-quality:network:late:aqi'), true);
    assert.equal(pending.length, 1);

    // Now go live and start another live request, then rewind across an hour boundary to 10:30.
    clock.goLive();
    const secondLive = h.layer.update();
    assert.equal(pending.length, 2);
    assert.equal(pending[1].request.atMs, undefined);

    const pastHour = hourStart - 2 * HOUR;
    clock.seek(pastHour + 30 * 60_000);
    assert.equal(pending.length, 3);
    assert.equal(pending[1].request.signal.aborted, true);
    assert.equal(pending[2].request.atMs, pastHour);
    assert.equal(h.points().show, false);

    // Even if the superseded live request ignores abort and resolves late, it never draws at 10:30.
    answeredAt = null;
    pending[1].resolve(
      onAqiPeriods([
        stationRow('late-live', 40.5, -74.0, 90, {
          observedMs: wallNow - 5 * 60_000,
        }),
      ]),
    );
    await secondLive;
    assert.equal(h.points().show, false);
    assert.equal(h.points().items.size, 0);

    // Resolving the 10:00 archive request draws the 10:00 observation.
    answeredAt = pastHour;
    pending[2].resolve(
      onAqiPeriods([
        stationRow('archived', 40.5, -74.0, 22, { observedMs: pastHour }),
      ]),
    );
    await settle();
    assert.equal(h.points().show, true);
    assert.equal(
      h.points().items.has('air-quality:network:archived:aqi'),
      true,
    );
  } finally {
    h.layer.destroy();
  }
});

test('auto mode keeps pill-only AQI symbols across all ambient bands and reveals full names on selection; manual mode clamps long station names cleanly', async () => {
  const h = makeHarness({
    rows: [
      stationRow('berkeley', 37.86, -122.3, 14, {
        name: 'Berkeley Aquatic Park',
      }),
      stationRow('sf', 37.78, -122.41, 9, {
        name: 'San Francisco',
      }),
    ],
    viewRect: { west: -123.5, south: 37.0, east: -121.5, north: 38.5 },
    eyeHeightM: 250_000, // G3 Regional (> 120 km)
    degPerPx: 0.0001,
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.enable();
    assert.equal(await h.layer.update(), true);

    const g3Overlays = h.currentOverlays();
    assert.ok(g3Overlays.length >= 1);
    for (const entry of g3Overlays) {
      assert.match(
        entry.badge?.text ?? '',
        /^AQI \d+/,
        'G3 Regional emits AQI-prefixed value pill',
      );
      assert.equal(
        entry.title,
        '',
        'G3 Regional hides station title to stay distinct from city names',
      );
    }

    // Zooming into G4 Metro (<= 120 km) stays pill-only in Auto mode with zero redundant publishes.
    const eventsBefore = h.overlayEvents.length;
    h.emitChanged(200_000);
    h.emitChanged(60_000);
    assert.equal(h.overlayEvents.length, eventsBefore);
    h.setCamera({ eyeHeightM: 40_000 });
    const g4Overlays = h.currentOverlays();
    assert.ok(g4Overlays.length >= 1);
    for (const entry of g4Overlays) {
      assert.match(
        entry.badge?.text ?? '',
        /^AQI \d+/,
        'G4 Metro keeps AQI-prefixed value pill',
      );
      assert.equal(
        entry.title,
        '',
        'G4 Metro stays pill-only for unselected Auto stations',
      );
    }

    // Selecting a station in Auto mode reveals its full official station name beside the AQI pill.
    h.layer.setParams({ station: 'network:berkeley:aqi' });
    const selectedAuto = h
      .currentOverlays()
      .find((entry) => entry.id === 'network:berkeley:aqi');
    assert.ok(selectedAuto);
    assert.match(selectedAuto.badge?.text ?? '', /^AQI \d+/);
    assert.equal(selectedAuto.title, '\u2068Berkeley Aquatic Park\u2069');

    // Manual AQI mode clamps unselected long station names to <= 16 chars with '…'
    // without mid-word clipping, while keeping short names intact and selected names full.
    h.layer.setParams({ station: null });
    h.layer.setAutoManaged(false, { promote: true });
    const manualById = new Map(
      h.currentOverlays().map((entry) => [entry.id, entry]),
    );
    const manualBerkeley = manualById.get('network:berkeley:aqi');
    const manualSf = manualById.get('network:sf:aqi');
    assert.ok(manualBerkeley);
    assert.ok(manualSf);
    assert.match(manualBerkeley.badge?.text ?? '', /^AQI \d+/);
    const bareBerkeley = manualBerkeley.title.replace(/[\u2068\u2069]/g, '');
    assert.ok(
      bareBerkeley.length <= 16,
      `expected manual label <= 16 chars, got "${bareBerkeley}" (${bareBerkeley.length})`,
    );
    assert.equal(bareBerkeley, 'Berkeley…');
    assert.equal(manualSf.title, '\u2068San Francisco\u2069');

    // Selecting the long-named station in manual mode restores its full unclamped name.
    h.layer.setParams({ station: 'network:berkeley:aqi' });
    const selectedManual = h
      .currentOverlays()
      .find((entry) => entry.id === 'network:berkeley:aqi');
    assert.equal(selectedManual.title, '\u2068Berkeley Aquatic Park\u2069');
  } finally {
    h.layer.destroy();
  }
});

test('historical 429 without retryAt computes cooldown from wall clock, not replay cursor', async () => {
  const wallBefore = Date.now();
  const oneDayAgo = wallBefore - 24 * HOUR;
  const source = createAirQualitySnapshotSource({
    endpoint: '/api/air-quality/stations',
    now: () => oneDayAgo,
    fetchImpl: async () => new Response('{}', { status: 429 }),
  });
  await assert.rejects(
    source.getSnapshot({
      view: [-123, 37, -122, 38],
      mode: 'aqi',
      atMs: oneDayAgo,
      automatic: true,
    }),
    (err) => {
      assert.equal(err.code, 'rate_limited');
      assert.ok(
        err.retryAt >= wallBefore + 55_000,
        `expected wall-clock cooldown (>= ${wallBefore + 55_000}), got ${err.retryAt}`,
      );
      return true;
    },
  );
});

test('auto mode suppresses unselected legacy AQI detection brackets and spatially declutters dense G3 pills', async () => {
  // 10 tightly clustered stations across SF Bay (~2 km apart)
  const rows = Array.from({ length: 10 }, (_, i) =>
    stationRow(
      `sf-${i}`,
      37.75 + i * 0.015,
      -122.42 + (i % 3) * 0.015,
      12 + i * 3,
    ),
  );
  const h = makeHarness({
    rows,
    viewRect: { west: -123.5, south: 37.0, east: -121.5, north: 38.5 },
    eyeHeightM: 260_000, // G3 Regional
    degPerPx: 0.0001,
  });
  try {
    h.layer.setAutoManaged(true);
    h.layer.setVolumeCap({ maxStations: 48 }); // Constrained mobile cap
    h.layer.enable();
    assert.equal(await h.layer.update(), true);

    // Zero unselected legacy AQI tactical detection callouts in auto mode.
    assert.equal(
      h.layer.getDetectableObjects().length,
      0,
      'auto mode suppresses unselected legacy AQI detection brackets',
    );
    // Selecting one station still allows its detection contact.
    h.layer.setParams({ station: 'network:sf-0:aqi' });
    assert.equal(h.layer.getDetectableObjects().length, 1);
    h.layer.setParams({ station: null });

    // Tightly clustered SF stations collapse to a single non-overlapping pill at 260 km constrained G3.
    const pills = h.currentOverlays();
    assert.ok(
      pills.length >= 1 && pills.length <= 2,
      `expected spatially decluttered G3 mobile pills (<=2), got ${pills.length}`,
    );

    // Manual promotion restores full detection contacts.
    h.layer.setAutoManaged(false, { promote: true });
    assert.ok(h.layer.getDetectableObjects().length >= 5);
  } finally {
    h.layer.destroy();
  }
});
