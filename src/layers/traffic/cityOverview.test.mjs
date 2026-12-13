import test from 'node:test';
import assert from 'node:assert/strict';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { createTrafficLayer, createTrafficSource } from './index.js';
import {
  ACTIVATION_ALTITUDE,
  CITY_OVERVIEW_DEBOUNCE_MS,
  CITY_OVERVIEW_LINE_SPEC,
  CITY_OVERVIEW_MAX_ALTITUDE,
  CITY_OVERVIEW_MAX_TILES,
  CITY_OVERVIEW_MIN_ZOOM,
  TRAFFIC_TIER_BUDGETS,
  cityOverviewBudget,
} from './policy.js';
import { buildCityOverviewLines, prepareCityOverview } from './rendering.js';
import { isCityOverviewAltitude, planCityOverviewRequest } from './flow.js';
import { tilesForBounds, tileToBBox } from './footprint.js';
import {
  DIRECT_FLOW_MODE,
  ROAD_SOURCE_LABELS,
  TRAFFIC_ROAD_MODES,
} from './roadModes.js';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { bindRenderer } from '../../render/rendererOf.js';
import { layerFeedState } from '../../data/feedState.js';
import { reduceTrafficSyncFeedback } from '../../loadingFeedback.js';
import { setLocale } from '../../i18n/index.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSegment(
  lon,
  lat,
  {
    level = 0.9,
    roadType = 'Motorway',
    closure = false,
    points = 4,
    span = 0.04,
  } = {},
) {
  const coords = [];
  for (let i = 0; i < points; i++) {
    coords.push([lon + (span * i) / (points - 1), lat]);
  }
  return {
    coords,
    trafficLevel: level,
    roadType,
    roadCategory: roadType === 'Motorway' ? 'motorway' : 'primary',
    closure,
  };
}

function setupCityHarness(
  t,
  {
    createAdapter,
    height = 20_000,
    lat = 30.267,
    lon = -97.744,
    roadModes = [DIRECT_FLOW_MODE],
    getStatus = async () => ({ hasKey: true }),
    fetchCityFlow,
    withCityFlow = true,
    requestRoads,
    fetchFlowForBounds,
    fetchFlowDetail,
    localRoads = false,
    gpuDots = false,
    lineBreaks = true,
    mockTimers = true,
  } = {},
) {
  if (mockTimers) {
    try {
      t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    } catch {
      // Already enabled in this test context.
    }
    t.mock.timers.setTime(1_000_000);
  }
  const draw = fakeDrawPort();
  const camera = fakeCameraPort({
    pose: { lat, lon, height, heading: 0, pitch: -Math.PI / 2, roll: 0 },
    viewRectangle: {
      south: lat - 0.15,
      north: lat + 0.15,
      west: lon - 0.15,
      east: lon + 0.15,
    },
  });
  const renderCalls = [];
  const frameListeners = [];
  const canvas = {
    clientWidth: 1280,
    clientHeight: 720,
    width: 1280,
    height: 720,
  };
  const viewer = {
    scene: { canvas },
  };
  t.after(
    bindRenderer(viewer, {
      camera: camera.port,
      canvas,
      draw,
      capabilities: new Set([
        ...(lineBreaks ? ['lineBreaks'] : []),
        ...(gpuDots ? ['motionSegments'] : []),
      ]),
      frame: {
        on(phase, fn) {
          const entry = { phase, fn };
          frameListeners.push(entry);
          return () => {
            const idx = frameListeners.indexOf(entry);
            if (idx >= 0) frameListeners.splice(idx, 1);
          };
        },
        requestRender() {},
      },
      query: {
        ...(localRoads && { sampleHeightNow: () => 0 }),
        pickEllipsoid: (x, y) =>
          localRoads
            ? fromDegrees(lon + (x - 640) / 12000, lat + (360 - y) / 12000, 0)
            : null,
        pickPosition: () => null,
        pickRay: () => null,
        project: () => (localRoads ? { x: 640, y: 360 } : null),
      },
      globe: {
        isGlobeVisible: () => true,
        surfaceVersion: () => 1,
        isSettled: () => true,
        sampleHeight: () => 0,
      },
    }),
  );

  const counts = {
    status: 0,
    cityFlow: 0,
    flowDetail: 0,
    flowForBounds: 0,
    requestRoads: 0,
    requestOsmRoads: 0,
    prefetch: 0,
    ground: 0,
  };
  const cityRequests = [];
  const defaultCityFlow = async (bounds, opts) => ({
    segments: [
      makeSegment(lon - 0.02, lat, { level: 0.92, roadType: 'Motorway' }),
      makeSegment(lon - 0.02, lat + 0.01, {
        level: 0.65,
        roadType: 'Major road',
      }),
      makeSegment(lon - 0.02, lat + 0.02, {
        level: 0.25,
        roadType: 'Motorway',
      }),
    ],
    partial: false,
    stale: false,
    oldestTileAt: null,
    bounds,
    opts,
  });

  const source = {
    roadModes,
    prefetch() {
      counts.prefetch += 1;
    },
    async getStatus(opts) {
      counts.status += 1;
      return getStatus(opts);
    },
    async requestRoads(bounds, opts) {
      counts.requestRoads += 1;
      if (requestRoads) return requestRoads(bounds, opts);
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          roads: [
            {
              coordinates: [
                [lon - 0.002, lat],
                [lon + 0.002, lat],
              ],
              type: 'motorway',
              oneway: 1,
              directFlow: true,
              flow: { level: 0.8, closure: false },
            },
          ],
          roadSource: ROAD_SOURCE_LABELS[DIRECT_FLOW_MODE],
          roadMode: DIRECT_FLOW_MODE,
        }),
      };
    },
    async requestOsmRoads() {
      counts.requestOsmRoads += 1;
      return { ok: true, json: async () => ({ roads: [] }) };
    },
    async fetchFlowForBounds(bounds, opts) {
      counts.flowForBounds += 1;
      return fetchFlowForBounds ? fetchFlowForBounds(bounds, opts) : [];
    },
    async fetchFlowDetail(bounds, opts) {
      counts.flowDetail += 1;
      return fetchFlowDetail
        ? fetchFlowDetail(bounds, opts)
        : { segments: [], partial: false, stale: false, oldestTileAt: null };
    },
    ...(withCityFlow
      ? {
          async fetchCityFlow(bounds, opts) {
            counts.cityFlow += 1;
            cityRequests.push({
              bounds,
              ...opts,
            });
            return (fetchCityFlow || defaultCityFlow)(bounds, opts);
          },
        }
      : {}),
    getFlowSessionStats: () => ({ tilesFetched: counts.cityFlow }),
    resetFlowTileCache() {},
  };

  const layer = createTrafficLayer({
    source: createAdapter?.() ?? source,
    services: {
      credits: { registerDynamicCredit() {} },
      render: {
        holdContinuousRender: (id) => renderCalls.push(['hold', id]),
        releaseContinuousRender: (id) => renderCalls.push(['release', id]),
      },
      ground: {
        cachedGroundFloor() {
          counts.ground += 1;
          return 0;
        },
        sampleHeight() {
          counts.ground += 1;
          return 0;
        },
      },
    },
  });
  layer.init(viewer);
  t.after(() => layer.destroy(viewer));

  const citySet = () =>
    [...draw.sets.values()].find(
      (s) => !s.disposed && s.spec.id.endsWith(':city'),
    );
  const dotSet = () =>
    [...draw.sets.values()].find(
      (s) => !s.disposed && s.spec.id.endsWith(':dots'),
    );

  const setView = ({ nextLat = lat, nextLon = lon, nextHeight = height }) => {
    lat = nextLat;
    lon = nextLon;
    height = nextHeight;
    camera.setPose({
      lat,
      lon,
      height,
      heading: 0,
      pitch: -Math.PI / 2,
      roll: 0,
      ...(localRoads && { position: fromDegrees(lon, lat, height) }),
    });
    camera.setViewRectangle({
      south: lat - 0.15,
      north: lat + 0.15,
      west: lon - 0.15,
      east: lon + 0.15,
    });
  };

  const flush = async (ms = 0) => {
    if (mockTimers && ms >= 0) t.mock.timers.tick(ms);
    for (let i = 0; i < 24; i++) await Promise.resolve();
  };

  return {
    layer,
    viewer,
    camera,
    draw,
    counts,
    cityRequests,
    renderCalls,
    animate: () =>
      frameListeners.find(({ phase }) => phase === 'preRender').fn(),
    citySet,
    dotSet,
    setView,
    flush,
  };
}

// ─── 1. Pure altitude, tile-bound, zoom, and segment/point budget invariants ─

test('city overview altitude band spans strictly >8960 m to 50400 m', () => {
  assert.equal(ACTIVATION_ALTITUDE, 8_960);
  assert.equal(CITY_OVERVIEW_MAX_ALTITUDE, 50_400);
  assert.equal(isCityOverviewAltitude(8_960), false);
  assert.equal(isCityOverviewAltitude(8_961), true);
  assert.equal(isCityOverviewAltitude(25_000), true);
  assert.equal(isCityOverviewAltitude(50_400), true);
  assert.equal(isCityOverviewAltitude(50_401), false);
  assert.equal(isCityOverviewAltitude(Infinity), false);
  assert.equal(isCityOverviewAltitude(NaN), false);
});

test('planCityOverviewRequest bounds to 1–4 coarse tiles and service zooms across tiers, altitudes, and extreme views', () => {
  assert.equal(CITY_OVERVIEW_MIN_ZOOM, 9);
  const cases = [
    { alt: 9_200, lat: 37.77, lon: -122.42, span: 0.4 },
    { alt: 17_500, lat: 40.71, lon: -74.0, span: 1.5 },
    { alt: 30_000, lat: 51.5, lon: -0.12, span: 3.0 },
    { alt: 50_400, lat: 35.68, lon: 139.76, span: 6.0 },
    { alt: 45_000, lat: 74.0, lon: 20.0, span: 8.0 },
    { alt: 25_000, lat: -33.86, lon: 179.95, span: 1.0 },
  ];
  for (const tier of ['low', 'balanced', 'high', 'ultra']) {
    const budget = cityOverviewBudget(tier);
    for (const c of cases) {
      const plan = planCityOverviewRequest({
        viewBounds: {
          south: c.lat - c.span / 2,
          north: c.lat + c.span / 2,
          west: Math.max(-180, c.lon - c.span / 2),
          east: Math.min(180, c.lon + c.span / 2),
        },
        center: { lat: c.lat, lon: c.lon },
        altitude: c.alt,
        budget,
      });
      assert.ok(plan, `plan produced for tier=${tier} alt=${c.alt}`);
      assert.ok(
        plan.zoom >= CITY_OVERVIEW_MIN_ZOOM && plan.zoom <= budget.maxZoom,
        `zoom ${plan.zoom} in [${CITY_OVERVIEW_MIN_ZOOM}, ${budget.maxZoom}]`,
      );
      const covering = tilesForBounds(plan.bounds, plan.zoom);
      const actualTiles = plan.tiles;
      for (const tile of actualTiles)
        assert.ok(
          covering.some(
            ({ z, x, y }) => z === tile.z && x === tile.x && y === tile.y,
          ),
        );
      assert.equal(
        new Set(actualTiles.map((t) => `${t.x}/${t.y}`)).size,
        actualTiles.length,
      );
      assert.ok(
        actualTiles.length >= 1 &&
          actualTiles.length <= budget.maxTiles &&
          actualTiles.length <= CITY_OVERVIEW_MAX_TILES,
        `tile count ${actualTiles.length} <= ${budget.maxTiles} (tier=${tier}, lat=${c.lat}, alt=${c.alt})`,
      );
    }
  }
});

test('a city tile corner preserves the 46 km footprint and selects the largest intersections', () => {
  const corner = tileToBBox(9, 116, 210);
  for (const offset of [0, 0.01]) {
    const center = {
      lat: corner.north + offset,
      lon: corner.west + offset * 2,
    };
    for (const maxTiles of [1, 2, 4]) {
      const plan = planCityOverviewRequest({
        center,
        altitude: 40_000,
        budget: { maxTiles },
      });
      const { south, north, west, east } = plan.bounds;
      assert.ok(Math.abs((north - south) * 111.195 - 46) < 0.001);
      assert.ok(
        Math.abs(
          (east - west) * 111.195 * Math.cos((center.lat * Math.PI) / 180) - 46,
        ) < 0.001,
      );
      assert.equal(plan.tiles.length, maxTiles);
      if (offset && maxTiles <= 2) {
        assert.deepEqual(plan.tiles[0], { z: 9, x: 116, y: 209 });
        if (maxTiles === 2) assert.equal(plan.tiles[1].x, 116);
      }
    }
  }
});

test('the layer supplies only selected tiles and clips to the visible footprint', async (t) => {
  const h = setupCityHarness(t, { lat: 0, lon: 0, height: 40_000 });
  h.layer.setVolumeCap({ cityMaxTiles: 2 });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush();
  const [request] = h.cityRequests;
  assert.equal(request.tiles.length, 2);
  assert.equal(tilesForBounds(request.bounds, request.zoom).length, 4);
  assert.deepEqual(request.bounds, {
    south: -0.15,
    north: 0.15,
    west: -0.15,
    east: 0.15,
  });
});

test('buildCityOverviewLines enforces strict segment and point caps per tier, prioritizes jam > slow > free, and skips closures', () => {
  const segments = [];
  for (let i = 0; i < 400; i++) {
    segments.push(
      makeSegment(-97.8 + i * 0.0005, 30.25, {
        level: i % 3 === 0 ? 0.2 : i % 3 === 1 ? 0.6 : 0.95,
        roadType: i % 5 === 0 ? 'Motorway' : 'Major road',
        points: 30,
      }),
    );
  }
  segments.push(
    makeSegment(-97.75, 30.26, {
      level: 0.1,
      roadType: 'Motorway',
      closure: true,
    }),
  );
  // Local street should be dropped above 22 km.
  segments.push(
    makeSegment(-97.74, 30.27, {
      level: 0.15,
      roadType: 'Local road',
    }),
  );

  for (const tier of ['low', 'balanced', 'high', 'ultra']) {
    const budget = cityOverviewBudget(tier);
    const built = buildCityOverviewLines(segments, {
      altitude: 25_000,
      budget,
      styleProfile: 'normal',
      lineBreaks: true,
    });
    assert.ok(built.segmentCount <= budget.maxSegments);
    assert.ok(built.pointCount <= budget.maxPoints);
    assert.equal(built.closedCount, 1);
    assert.ok(built.items.length <= 3, 'single batched item per bucket');
    assert.deepEqual(
      built.items.map((item) => item.id),
      built.items
        .map((item) => item.id)
        .filter((id) => ['city:free', 'city:slow', 'city:jam'].includes(id)),
    );
    assert.ok(
      built.items.every(
        (item) =>
          item.mode === 'draped' &&
          item.clampTo === 'overlay' &&
          item.style.kind === 'solid',
      ),
    );
  }

  // Tight cap keeps jam corridors before free-flow ones.
  const tight = buildCityOverviewLines(segments, {
    altitude: 25_000,
    budget: { maxSegments: 50, maxPoints: 300 },
    lineBreaks: true,
  });
  assert.ok(tight.segmentCount <= 50);
  assert.ok(tight.pointCount <= 300);
  assert.equal(tight.bucketCounts.jam, tight.segmentCount);
  assert.equal(tight.bucketCounts.free, 0);

  // Fallback without lineBreaks emits per-run solid overlay items with no breaks.
  const noBreaks = buildCityOverviewLines(segments.slice(0, 10), {
    altitude: 15_000,
    budget: { maxSegments: 10, maxPoints: 200 },
    lineBreaks: false,
  });
  assert.equal(noBreaks.items.length, noBreaks.segmentCount);
  assert.ok(noBreaks.items.every((item) => item.breaks === undefined));
});

// ─── 2. Startup status race fix ─────────────────────────────────────────────

test('live-only startup before getStatus() resolves shows neutral localized syncing copy, never simulated or key prompt', async (t) => {
  const statusGate = deferred();
  const h = setupCityHarness(t, {
    height: 20_000,
    roadModes: [DIRECT_FLOW_MODE],
    getStatus: () => statusGate.promise,
  });

  // Before enable() and before getStatus() resolves:
  const boot = h.layer.getStats();
  assert.equal(boot.mode, 'live');
  assert.equal(boot.error, null);
  assert.equal(
    boot.loadingLabel,
    'Syncing flow · Roads: ' + ROAD_SOURCE_LABELS[DIRECT_FLOW_MODE],
  );
  assert.doesNotMatch(boot.loadingLabel, /SIMULATED|key/i);
  assert.notEqual(layerFeedState(boot), 'fallback');

  // Localized in es and ru via existing catalog key.
  for (const locale of ['es', 'ru']) {
    setLocale(locale);
    try {
      const localized = h.layer.getStats().loadingLabel;
      assert.notEqual(
        localized,
        'Syncing flow · Roads: ' + ROAD_SOURCE_LABELS[DIRECT_FLOW_MODE],
      );
      assert.doesNotMatch(localized, /SIMULATED|SIMULADO|СИМУЛЯЦИЯ/i);
    } finally {
      setLocale('en');
    }
  }

  // Enable while auto-managed at city scale: still syncing while probe is pending,
  // and fetchCityFlow must NOT run before authorization resolves.
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(h.counts.status, 1);
  assert.equal(
    h.counts.cityFlow,
    0,
    'no paid tile request before status resolves',
  );
  const pending = h.layer.getStats();
  assert.equal(pending.loading, true);
  assert.equal(pending.mode, 'live');
  assert.equal(pending.error, null);
  assert.equal(
    pending.loadingLabel,
    'Syncing flow · Roads: ' + ROAD_SOURCE_LABELS[DIRECT_FLOW_MODE],
  );

  // Now authorize: city flow runs and renders live lines.
  statusGate.resolve({ hasKey: true });
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 1);
  const live = h.layer.getStats();
  assert.equal(live.loading, false);
  assert.equal(live.mode, 'live');
  assert.equal(live.error, null);
  assert.equal(live.cityOverview, true);
  assert.equal(live.cityLines, 3);
  assert.match(live.loadingLabel, /^LIVE · Roads: .+/);
});

test('live-only keyless or unreachable status never calls fetchCityFlow and never simulates', async (t) => {
  for (const [label, getStatus, expectedPattern] of [
    ['keyless', async () => ({ hasKey: false }), /key required/],
    [
      'unreachable',
      async () => {
        throw new Error('network down');
      },
      /service unavailable/,
    ],
  ]) {
    const h = setupCityHarness(t, {
      height: 20_000,
      roadModes: [DIRECT_FLOW_MODE],
      getStatus,
    });
    h.layer.setAutoManaged(true);
    h.layer.enable(h.viewer);
    await h.flush(0);
    assert.equal(h.counts.cityFlow, 0, `${label}: zero city flow calls`);
    assert.equal(h.counts.requestRoads, 0, `${label}: zero road calls`);
    assert.equal(h.counts.requestOsmRoads, 0, `${label}: zero OSM calls`);
    assert.equal(h.citySet().show, false);
    const stats = h.layer.getStats();
    assert.equal(stats.cityOverview, false);
    assert.match(String(stats.error), expectedPattern, label);
    assert.doesNotMatch(String(stats.error), /SIMULATED/i, label);
  }
});

for (const hasKey of [true, false]) {
  test(`a parked retry recovers from a transient status failure and caches hasKey=${hasKey}`, async (t) => {
    let attempts = 0;
    const h = setupCityHarness(t, {
      getStatus: async () => {
        if (++attempts === 1) throw new Error('offline');
        return { hasKey };
      },
    });
    h.layer.setAutoManaged(true);
    h.layer.enable(h.viewer);
    await h.flush();
    assert.match(h.layer.getStats().error, /service unavailable/);
    assert.equal(h.counts.cityFlow, 0);
    await h.flush(1500);
    await h.flush();
    assert.equal(h.counts.status, 2);
    assert.equal(h.counts.cityFlow, hasKey ? 1 : 0);
    if (hasKey) assert.equal(h.layer.getStats().error, null);
    else assert.match(h.layer.getStats().error, /key required/);
    await h.flush(5000);
    h.setView({ nextLon: -90 });
    h.camera.emit('moveEnd');
    await h.flush();
    assert.equal(h.counts.status, 2);
    assert.equal(h.counts.cityFlow, hasKey ? 2 : 0);
  });
}

test('motion during a status probe blocks paid requests until the new view settles', async (t) => {
  const pending = deferred();
  let attempts = 0;
  const h = setupCityHarness(t, {
    getStatus: () =>
      ++attempts === 1 ? pending.promise : Promise.resolve({ hasKey: true }),
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush();
  h.camera.emit('moveStart');
  pending.resolve({ hasKey: true });
  await h.flush(5000);
  assert.equal(h.counts.cityFlow, 0);
  h.setView({ nextLon: -90 });
  h.camera.emit('moveEnd');
  await h.flush();
  assert.equal(h.counts.cityFlow, 1);
  assert.ok(h.cityRequests[0].bounds.west > -91);
});

// ─── 3. Manual isolation, opt-in gate, and zero district work at city scale ─

test('manual mode and non-opt-in sources never fetch or draw city overview', async (t) => {
  // Manual mode (autoManaged = false) at 20 km:
  const manual = setupCityHarness(t, { height: 20_000 });
  assert.equal(manual.layer.canShowCityFlow(), true);
  manual.layer.enable(manual.viewer);
  await manual.flush(1_000);
  assert.equal(manual.counts.cityFlow, 0);
  assert.equal(manual.counts.requestRoads, 0);
  assert.equal(manual.counts.status, 0);
  assert.equal(manual.citySet().show, false);
  assert.equal(manual.layer.getStats().cityOverview, false);

  // Auto-managed without source.fetchCityFlow opt-in:
  const noOptIn = setupCityHarness(t, {
    height: 20_000,
    withCityFlow: false,
  });
  assert.equal(noOptIn.layer.canShowCityFlow(), false);
  noOptIn.layer.setAutoManaged(true);
  noOptIn.layer.enable(noOptIn.viewer);
  await noOptIn.flush(1_000);
  assert.equal(
    noOptIn.counts.flowDetail,
    0,
    'never falls back to fetchFlowDetail',
  );
  assert.equal(
    noOptIn.counts.flowForBounds,
    0,
    'never falls back to fetchFlowForBounds',
  );
  assert.equal(noOptIn.counts.requestRoads, 0);
  assert.equal(noOptIn.citySet().show, false);

  // Auto-managed on OSM-only host:
  const osmOnly = setupCityHarness(t, {
    height: 20_000,
    roadModes: ['osm'],
  });
  assert.equal(osmOnly.layer.canShowCityFlow(), false);
  osmOnly.layer.setAutoManaged(true);
  osmOnly.layer.enable(osmOnly.viewer);
  await osmOnly.flush(1_000);
  assert.equal(osmOnly.counts.cityFlow, 0);
  assert.equal(osmOnly.counts.requestRoads, 0);
});

test('city overview performs zero district vehicle, geometry, terrain, prefetch, or animation-loop work', async (t) => {
  const h = setupCityHarness(t, {
    height: 18_000,
    roadModes: TRAFFIC_ROAD_MODES,
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);

  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.counts.requestRoads, 0);
  assert.equal(h.counts.requestOsmRoads, 0);
  assert.equal(h.counts.flowDetail, 0);
  assert.equal(h.counts.flowForBounds, 0);
  assert.equal(h.counts.prefetch, 0);
  assert.equal(h.counts.ground, 0);
  assert.deepEqual(h.renderCalls, [], '0 Hz idle — no continuous render hold');
  assert.equal(h.dotSet().items.size, 0);
  assert.equal(h.citySet().show, true);
  assert.equal(h.citySet().items.size, 3, 'one batched item per flow bucket');
  assert.deepEqual(h.layer.getDetectableObjects(), []);
  assert.deepEqual(h.layer.getAnalystRecords(), []);
  const stats = h.layer.getStats();
  assert.equal(stats.count, 3);
  assert.equal(stats.cityOverview, true);
  assert.equal(stats.cityLines, 3);
  assert.ok(stats.cityPoints > 0);
  assert.ok(stats.cityTiles >= 1 && stats.cityTiles <= 4);
  assert.ok(stats.cityZoom >= CITY_OVERVIEW_MIN_ZOOM);
});

// ─── 4. No sustained requests while moving & cadence/overlap throttling ────

test('continuous camera movement at city scale issues zero requests until settled on moveEnd', async (t) => {
  const h = setupCityHarness(t, { height: 22_000 });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 1);

  // Start moving and fire many camera.changed events over 5 seconds across cities.
  h.camera.emit('moveStart');
  for (let i = 1; i <= 10; i++) {
    h.setView({
      nextLon: -97.744 + i * 0.6,
      nextLat: 30.267,
      nextHeight: 22_000,
    });
    h.camera.emit('changed');
    await h.flush(500);
  }
  assert.equal(h.counts.cityFlow, 1, 'zero requests while moving');
  assert.equal(
    h.citySet().show,
    true,
    'previous overview stays visible during drag',
  );

  // Settle on moveEnd: one fetch for the final view.
  h.camera.emit('moveEnd');
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 2, 'exactly one fetch after settling');

  // Slight pan inside the exact same tile set skips redundant refetch.
  await h.flush(5_000);
  h.setView({ nextLon: -97.744 + 6.001, nextLat: 30.268, nextHeight: 22_000 });
  h.camera.emit('moveEnd');
  await h.flush(0);
  assert.equal(
    h.counts.cityFlow,
    2,
    'same tile set + high overlap skips refetch',
  );
});

test('returning to a cached city aborts the intervening request before debounce or cooldown', async (t) => {
  for (const event of ['moveEnd', 'changed']) {
    const pending = deferred();
    const h = setupCityHarness(t, {
      fetchCityFlow: async (bounds) =>
        bounds.west < -95
          ? { segments: [makeSegment(-97.75, 30.26)] }
          : pending.promise,
    });
    h.layer.setAutoManaged(true);
    h.layer.enable(h.viewer);
    await h.flush();
    assert.equal(h.layer.getStats().cityLines, 1);
    await h.flush(5000);
    h.setView({ nextLon: -90 });
    h.camera.emit('moveEnd');
    await h.flush();
    assert.equal(h.layer.getStats().loading, true);
    h.setView({ nextLon: -97.744 });
    h.camera.emit(event);
    assert.equal(h.cityRequests[1].signal.aborted, true);
    pending.resolve({ segments: [] });
    await h.flush(CITY_OVERVIEW_DEBOUNCE_MS);
    await h.flush(5000);
    assert.equal(h.layer.getStats().loading, false);
    assert.equal(h.layer.getStats().cityLines, 1);
    assert.equal(h.counts.cityFlow, 2);
  }
});

test('a cancelled City read cannot announce empty coverage borrowed from another city', async (t) => {
  const pending = deferred();
  const h = setupCityHarness(t, {
    fetchCityFlow: async (bounds) =>
      bounds.west < -95 ? { segments: [] } : pending.promise,
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await settleTraffic(h);
  assert.match(h.layer.getStats().loadingLabel, /No flow roads in view/);
  await h.flush(5000);
  h.setView({ nextLon: -90 });
  h.camera.emit('moveEnd');
  await h.flush();
  const busy = reduceTrafficSyncFeedback(null, {
    enabled: true,
    stats: h.layer.getStats(),
  });
  assert.equal(busy.busy, true);
  h.setView({ nextLon: -88 });
  h.camera.emit('changed');
  assert.equal(h.cityRequests[1].signal.aborted, true);
  pending.resolve({ segments: [] });
  await h.flush(CITY_OVERVIEW_DEBOUNCE_MS);
  const stats = h.layer.getStats();
  assert.equal(stats.loading, false);
  assert.equal(stats.loadingLabel, '');
  assert.equal(
    reduceTrafficSyncFeedback(busy, { enabled: true, stats }).visible,
    false,
  );
  // Settling back in the original area verifies the cached empty view.
  h.setView({ nextLon: -97.744 });
  h.camera.emit('moveEnd');
  await h.flush();
  assert.match(h.layer.getStats().loadingLabel, /No flow roads in view/);
  assert.equal(h.counts.cityFlow, 2);
});

test('camera.changed without moveStart debounces and enforces per-tier request cooldown', async (t) => {
  const h = setupCityHarness(t, { height: 22_000 });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 1);

  // Repeated changed events shorter than CITY_OVERVIEW_DEBOUNCE_MS never fire mid-pan.
  for (let i = 1; i <= 4; i++) {
    h.setView({
      nextLon: -97.744 + i * 1.0,
      nextLat: 30.267,
      nextHeight: 22_000,
    });
    h.camera.emit('changed');
    await h.flush(CITY_OVERVIEW_DEBOUNCE_MS - 100);
  }
  assert.equal(h.counts.cityFlow, 1, 'no fetch while debounce keeps resetting');

  // Letting debounce + cooldown finish triggers exactly one fetch.
  await h.flush(CITY_OVERVIEW_DEBOUNCE_MS + 1_000);
  assert.equal(h.counts.cityFlow, 2);
});

// ─── 5. Quality, volume cap, style preset, and layer opacity ───────────────

test('quality tier, volume cap, style preset, and layer opacity update city overview without refetching', async (t) => {
  const manySegments = Array.from({ length: 300 }, (_, i) =>
    makeSegment(-97.8 + i * 0.0005, 30.25, {
      level: i % 2 === 0 ? 0.25 : 0.9,
      roadType: 'Motorway',
      points: 10,
    }),
  );
  const h = setupCityHarness(t, {
    height: 15_000,
    fetchCityFlow: async () => ({
      segments: manySegments,
      partial: false,
      stale: false,
      oldestTileAt: null,
    }),
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.layer.getStats().cityLines, 300);

  h.layer.setActivityTier('low');
  assert.ok(
    h.layer.getStats().cityLines <= TRAFFIC_TIER_BUDGETS.low.cityMaxSegments,
  );
  assert.ok(
    h.layer.getStats().cityPoints <= TRAFFIC_TIER_BUDGETS.low.cityMaxPoints,
  );
  h.layer.setActivityTier('ultra');
  assert.equal(h.layer.getStats().cityLines, 300);
  assert.equal(h.counts.cityFlow, 1);

  // Constrained volume cap shrinks rendered lines & points in place (0 fetches).
  h.layer.setVolumeCap({ cityMaxSegments: 40, cityMaxPoints: 240 });
  assert.equal(h.counts.cityFlow, 1);
  assert.ok(h.layer.getStats().cityLines <= 40);
  assert.ok(h.layer.getStats().cityPoints <= 240);

  // Layer opacity applies directly to _citySet without rebuilding or refetching.
  assert.equal(h.layer.setLayerOpacity(0.45), true);
  assert.equal(h.citySet().spec.alpha, 0.45);
  assert.equal(h.dotSet().spec.alpha, 0.45);
  assert.ok(h.citySet().spec.id.startsWith('traffic:'));
  assert.equal(h.counts.cityFlow, 1);

  // Clearing volume cap restores fuller lines from cached segments.
  h.layer.setVolumeCap(null);
  assert.equal(h.layer.getStats().cityLines, 300);
  assert.equal(h.counts.cityFlow, 1);

  // Preset styling switches colors cleanly (mono/crt) with 0 fetches.
  const builtMono = buildCityOverviewLines(manySegments.slice(0, 4), {
    altitude: 15_000,
    budget: cityOverviewBudget('low'),
    styleProfile: 'mono',
  });
  assert.deepEqual(
    builtMono.items.find((i) => i.id === 'city:jam').style.color,
    CITY_OVERVIEW_LINE_SPEC.mono.jam.color,
  );
  assert.equal(
    cityOverviewBudget('low').maxSegments,
    TRAFFIC_TIER_BUDGETS.low.cityMaxSegments,
  );
});

// ─── 6. Staleness, empty data, partial coverage, errors, limits, timeouts ──

test('city overview preserves stale tiles, empty coverage, partial coverage, and error/limit handling', async (t) => {
  let reply = {
    segments: [makeSegment(-97.75, 30.26, { level: 0.4 })],
    partial: false,
    stale: true,
    oldestTileAt: 123_456,
  };
  let nextError = null;
  const h = setupCityHarness(t, {
    height: 20_000,
    fetchCityFlow: async () => {
      if (nextError) throw nextError;
      return reply;
    },
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);

  // Stale cached tiles
  const staleStats = h.layer.getStats();
  assert.equal(staleStats.stale, true);
  assert.equal(staleStats.oldestTileAt, 123_456);
  assert.equal(layerFeedState(staleStats), 'stale');
  assert.match(staleStats.loadingLabel, /^STALE · Roads: .+/);
  assert.equal(h.citySet().show, true);

  // Valid empty coverage (no error, no retry loop)
  await h.flush(5_000);
  reply = { segments: [], partial: false, stale: false, oldestTileAt: null };
  h.setView({ nextLon: -96.0, nextLat: 30.267, nextHeight: 20_000 });
  h.camera.emit('moveEnd');
  await h.flush(0);
  const emptyStats = h.layer.getStats();
  assert.equal(emptyStats.count, 0);
  assert.equal(emptyStats.error, null);
  assert.equal(emptyStats.stale, false);
  assert.equal(h.citySet().show, false);
  assert.match(emptyStats.loadingLabel, /No flow roads in view/);
  const callsAfterEmpty = h.counts.cityFlow;
  await h.flush(10_000);
  assert.equal(
    h.counts.cityFlow,
    callsAfterEmpty,
    'empty coverage never auto-retries',
  );

  // Rate/usage limit error surfaces reason and stops auto-retry
  nextError = Object.assign(new Error('Traffic flow unavailable (HTTP 429)'), {
    status: 429,
    code: 'USAGE_LIMIT_REACHED',
  });
  h.setView({ nextLon: -94.0, nextLat: 30.267, nextHeight: 20_000 });
  h.camera.emit('moveEnd');
  await h.flush(0);
  const limitStats = h.layer.getStats();
  assert.equal(limitStats.error, 'Monthly traffic allowance used');
  assert.match(limitStats.loadingLabel, /Monthly traffic allowance used/);
  assert.equal(h.citySet().show, false);
  const callsAfterLimit = h.counts.cityFlow;
  await h.flush(20_000);
  assert.equal(
    h.counts.cityFlow,
    callsAfterLimit,
    'usage/rate limit must not hammer retries',
  );

  // Transient 503 error performs bounded retry backoff and recovers
  nextError = Object.assign(new Error('Traffic flow unavailable (HTTP 504)'), {
    status: 504,
  });
  h.setView({ nextLon: -92.0, nextLat: 30.267, nextHeight: 20_000 });
  h.camera.emit('moveEnd');
  await h.flush(0);
  const callsAfter504 = h.counts.cityFlow;
  nextError = null;
  reply = {
    segments: [makeSegment(-92.0, 30.267, { level: 0.7 })],
    partial: true,
    stale: false,
    oldestTileAt: null,
  };
  await h.flush(2_000);
  assert.equal(h.counts.cityFlow, callsAfter504 + 1, 'transient error retried');
  const partialStats = h.layer.getStats();
  assert.equal(partialStats.error, null);
  assert.equal(partialStats.cityLines, 1);
  assert.match(partialStats.loadingLabel, /Partial coverage/);
});

// ─── 7. Altitude reversals, District handoff, races, teardown, re-admission ─

async function descendFromCity(t, options = {}) {
  const h = setupCityHarness(t, options);
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush();
  h.camera.emit('moveStart');
  h.setView({ nextHeight: ACTIVATION_ALTITUDE });
  h.camera.emit('changed');
  return h;
}

test('a continuous descent holds the same fresh lines until the first District publication', async (t) => {
  const h = await descendFromCity(t, {
    localRoads: true,
    fetchFlowDetail: async () => ({
      segments: [makeSegment(-97.75, 30.267)],
      oldestTileAt: Date.now(),
    }),
  });
  const lines = [...h.citySet().items.values()];
  assert.ok(lines.length);
  assert.doesNotMatch(h.layer.getStats().loadingLabel, /No flow roads in view/);
  for (const nextHeight of [8500, 7500, 6500]) {
    h.setView({ nextHeight });
    h.camera.emit('changed');
    await h.flush(350);
    assert.equal(h.citySet().show, true);
    assert.equal(h.citySet().items.values().next().value, lines[0]);
    assert.equal(h.counts.requestRoads, 0);
    assert.equal(h.counts.flowDetail, 0);
    assert.equal(h.counts.ground, 0);
  }
  h.camera.emit('moveEnd');
  await h.flush();
  assert.equal(h.counts.flowDetail, 1);
  assert.equal(h.dotSet().items.size, 0);
  assert.equal(
    h.citySet().show,
    true,
    'a flow response alone is not a publication',
  );
  h.camera.emit('moveEnd');
  for (let i = 0; i < 10 && !h.dotSet().items.size; i++) await h.flush();
  assert.ok(h.dotSet().items.size > 0);
  assert.equal(h.citySet().items.size, 0);
  assert.equal(h.citySet().show, false);
  const stats = h.layer.getStats();
  assert.ok(stats.count > 0);
  assert.equal(stats.oldestTileAt, Date.now());
  await h.flush(5000);
  assert.equal(h.layer.getStats().count, stats.count);
  assert.equal(h.counts.status, 1);
  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.counts.flowDetail, 1);
  assert.equal(h.counts.requestRoads, 1);
});

test('a newly allocated invisible icon does not retire the held lines', async (t) => {
  const h = await descendFromCity(t, {
    localRoads: true,
    gpuDots: true,
    fetchFlowDetail: async () => ({ segments: [makeSegment(-97.75, 30.267)] }),
  });
  h.camera.emit('moveEnd');
  for (let i = 0; i < 10; i++) await h.flush();
  const firstIcon = () => h.dotSet().items.values().next().value;
  assert.equal(firstIcon().show, false);
  assert.equal(h.citySet().show, true);
  // The next scheduled frame can miss the entire birth fade.
  await h.flush(250);
  h.animate();
  assert.equal(firstIcon().show, true);
  assert.equal(h.citySet().show, false);
});

test('an empty District message waits for a cached footprint to be checked after motion', async (t) => {
  const h = setupCityHarness(t, {
    height: 5_000,
    requestRoads: emptyDistrictRoads,
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await settleTraffic(h);
  assert.match(h.layer.getStats().loadingLabel, /No flow roads in view/);
  h.camera.emit('moveStart');
  assert.equal(h.layer.getStats().loadingLabel, '');
  h.setView({ nextLon: -90 });
  h.camera.emit('changed');
  h.setView({ nextLon: -97.744 });
  h.camera.emit('moveEnd');
  assert.equal(h.layer.getStats().loadingLabel, '');
  await settleTraffic(h);
  assert.match(h.layer.getStats().loadingLabel, /No flow roads in view/);
  assert.equal(h.counts.flowDetail, 1);
  h.setView({ nextLon: -90 });
  h.camera.emit('changed');
  assert.equal(h.layer.getStats().loadingLabel, '');
});

test('a late empty District reply cannot describe a pan still in debounce', async (t) => {
  const pending = deferred();
  const h = setupCityHarness(t, {
    height: 5_000,
    fetchFlowDetail: () => pending.promise,
    requestRoads: async (_, opts) => {
      await opts.flowSnapshot;
      return emptyDistrictRoads();
    },
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush();
  assert.equal(h.counts.flowDetail, 1);
  h.setView({ nextLon: -90 });
  h.camera.emit('changed');
  pending.resolve({ segments: [] });
  await settleTraffic(h);
  assert.equal(h.layer.getStats().loadingLabel, '');
  h.camera.emit('moveEnd');
  await settleTraffic(h);
  assert.equal(h.counts.flowDetail, 2);
  assert.match(h.layer.getStats().loadingLabel, /No flow roads in view/);
});

test('a short reversal has no completion flash until a City or District reply commits', async (t) => {
  const waiting = deferred();
  const h = setupCityHarness(t, {
    height: 5_000,
    requestRoads: emptyDistrictRoads,
    fetchCityFlow: () => waiting.promise,
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await settleTraffic(h);
  assert.match(h.layer.getStats().loadingLabel, /No flow roads in view/);

  h.camera.emit('moveStart');
  h.setView({ nextHeight: 36_200 });
  h.camera.emit('changed');
  assert.equal(h.layer.getStats().loadingLabel, '');
  assert.equal(h.counts.cityFlow, 0);
  h.camera.emit('moveEnd');
  await h.flush();
  const feedback = (previous, stats) =>
    reduceTrafficSyncFeedback(previous, { enabled: true, stats }, Date.now());
  const fetching = feedback(null, h.layer.getStats());
  assert.equal(fetching.busy, true);
  assert.match(fetching.label, /^Syncing flow/);
  await h.flush(52);
  h.camera.emit('moveStart');
  assert.equal(h.cityRequests[0].signal.aborted, true);
  waiting.resolve({ segments: [] });
  await h.flush();
  const cancelled = h.layer.getStats();
  assert.equal(cancelled.loading, false);
  assert.equal(cancelled.error, null);
  assert.equal(feedback(fetching, cancelled).visible, false);
  assert.equal(cancelled.loadingLabel, '');
  h.setView({ nextHeight: 65_000 });
  h.camera.emit('changed');
  assert.equal(h.layer.getStats().loadingLabel, '');
  h.setView({ nextHeight: 5_000 });
  h.camera.emit('moveEnd');
  await settleTraffic(h);
  assert.match(h.layer.getStats().loadingLabel, /No flow roads in view/);
  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.counts.flowDetail, 2);
});

test('a reversal aborts District and its old deadline cannot erase the next City snapshot', async (t) => {
  const pending = deferred();
  let signal;
  const h = await descendFromCity(t, {
    fetchFlowDetail: (_, opts) => {
      signal = opts.signal;
      return pending.promise;
    },
    requestRoads: async (_, opts) => {
      await opts.flowSnapshot;
      return emptyDistrictRoads();
    },
  });
  h.camera.emit('moveEnd');
  await h.flush();
  assert.equal(h.citySet().show, true);
  h.camera.emit('moveStart');
  h.setView({ nextHeight: 20000 });
  h.camera.emit('changed');
  assert.equal(signal.aborted, true);
  assert.equal(h.citySet().show, false);
  h.camera.emit('moveEnd');
  await h.flush();
  assert.equal(h.citySet().show, true);
  pending.resolve({ segments: [], stale: true });
  await h.flush(5000);
  assert.equal(h.citySet().show, true);
  assert.equal(h.layer.getStats().stale, false);
  assert.equal(h.counts.flowDetail, 1);
});

test('motion cannot renew a handoff or trigger reads at its deadline', async (t) => {
  const h = await descendFromCity(t);
  await h.flush(2000);
  h.camera.emit('changed');
  await h.flush(499);
  assert.equal(h.citySet().show, true);
  await h.flush(1);
  assert.equal(h.citySet().items.size, 0);
  await h.flush(30000);
  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.counts.flowDetail, 0);
  assert.equal(h.counts.requestRoads, 0);
});

test('a nearly expired City tile shortens the handoff without refreshing', async (t) => {
  const h = await descendFromCity(t, {
    fetchCityFlow: async () => ({
      segments: [makeSegment(-97.75, 30.267)],
      oldestTileAt: Date.now() - 119900,
    }),
  });
  await h.flush(99);
  assert.equal(h.citySet().show, true);
  await h.flush(1);
  assert.equal(h.citySet().show, false);
  assert.equal(h.counts.cityFlow, 1);
});

for (const reason of ['stale', 'partial', 'empty']) {
  test(`${reason} City coverage cannot enter the handoff`, async (t) => {
    const h = await descendFromCity(t, {
      fetchCityFlow: async () => ({
        segments: reason === 'empty' ? [] : [makeSegment(-97.75, 30.267)],
        stale: reason === 'stale',
        partial: reason === 'partial',
      }),
    });
    assert.equal(h.citySet().items.size, 0);
    assert.equal(h.citySet().show, false);
  });
}

for (const [reason, change] of [
  ['diversion', (h) => h.setView({ nextLon: -96 })],
  ['local streets', (h) => h.setView({ nextHeight: 4500 })],
  ['reversal', (h) => h.setView({ nextHeight: 12000 })],
  ['clock rewind', (_, t) => t.mock.timers.setTime(Date.now() - 1)],
  ['disable', (h) => h.layer.disable(h.viewer)],
  ['manual ownership', (h) => h.layer.setAutoManaged(false)],
]) {
  test(`${reason} retires the handoff immediately`, async (t) => {
    const h = await descendFromCity(t);
    assert.equal(h.citySet().show, true);
    change(h, t);
    h.camera.emit('changed');
    assert.equal(h.citySet().items.size, 0);
    await h.flush(3000);
    assert.equal(h.counts.cityFlow, 1);
    assert.equal(h.counts.requestRoads, 0);
    assert.equal(h.counts.flowDetail, 0);
  });
}

test('promotion removes only the handoff and preserves the pending District request', async (t) => {
  const pending = deferred();
  let signal;
  const h = await descendFromCity(t, {
    fetchFlowDetail: () => pending.promise,
    requestRoads: async (_, opts) => {
      signal = opts.signal;
      await opts.flowSnapshot;
      return emptyDistrictRoads();
    },
  });
  h.camera.emit('moveEnd');
  await h.flush();
  assert.equal(h.citySet().show, true);
  h.layer.setAutoManaged(false, { promote: true });
  assert.equal(h.citySet().show, false);
  assert.equal(signal.aborted, false);
  pending.resolve({ segments: [] });
  await settleTraffic(h);
  assert.equal(h.counts.flowDetail, 1);
  assert.equal(h.counts.requestRoads, 1);
});

for (const reason of ['denied', 'empty', 'stale', 'failed']) {
  test(`${reason} District response drops held lines while roads are pending`, async (t) => {
    const roads = deferred();
    const h = await descendFromCity(t, {
      requestRoads: () => roads.promise,
      fetchFlowDetail: async () => {
        if (reason === 'denied')
          throw Object.assign(new Error(), { status: 403 });
        if (reason === 'failed') throw new Error('offline');
        return {
          segments: reason === 'empty' ? [] : [makeSegment(-97.75, 30.267)],
          stale: reason === 'stale',
        };
      },
    });
    assert.equal(h.citySet().show, true);
    h.camera.emit('moveEnd');
    await h.flush();
    assert.equal(h.citySet().items.size, 0);
    roads.resolve(await emptyDistrictRoads());
    await settleTraffic(h);
    await h.flush(10000);
    assert.equal(h.counts.flowDetail, 1);
    assert.equal(h.counts.requestRoads, 1);
  });
}

test('city -> district handoff aborts in-flight city fetch, discards late reply, and loads district cleanly', async (t) => {
  const inflight = deferred();
  const h = setupCityHarness(t, {
    height: 20_000,
    fetchCityFlow: () => inflight.promise,
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.layer.getStats().loading, true);
  const citySignal = h.cityRequests[0].signal;
  assert.equal(citySignal.aborted, false);

  // Dive into District (4 km) while city fetch is still pending.
  h.setView({ nextHeight: 4_000 });
  h.camera.emit('moveEnd');
  assert.equal(
    citySignal.aborted,
    true,
    'in-flight city fetch aborted immediately',
  );
  assert.equal(h.citySet().show, false);

  // Late city response arrives after entering District: must be ignored.
  inflight.resolve({
    segments: [makeSegment(-97.75, 30.26, { level: 0.2 })],
    partial: false,
    stale: false,
    oldestTileAt: null,
  });
  await h.flush(0);
  assert.equal(h.citySet().items.size, 0, 'late city reply discarded');
  assert.equal(h.citySet().show, false);
  assert.equal(h.counts.requestRoads, 1, 'district road request ran');
  assert.equal(h.layer.getStats().cityOverview, false);
});

test('altitude reversals (District -> City -> >50400 -> City) and setAutoManaged(false) clean up and re-admit cleanly', async (t) => {
  const h = setupCityHarness(t, { height: 20_000 });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.citySet().show, true);

  // Climb above 50 400 m -> city overview clears immediately.
  h.setView({ nextHeight: 55_000 });
  h.camera.emit('moveEnd');
  await h.flush(0);
  assert.equal(h.citySet().show, false);
  assert.equal(h.citySet().items.size, 0);
  assert.equal(h.layer.getStats().cityOverview, false);
  assert.equal(h.layer.getStats().count, 0);

  // Descend back into City -> reloads cleanly.
  h.setView({ nextHeight: 25_000 });
  h.camera.emit('moveEnd');
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 2);
  assert.equal(h.citySet().show, true);

  // Switching to manual (setAutoManaged(false)) at city scale clears immediately.
  h.layer.setAutoManaged(false);
  assert.equal(h.citySet().show, false);
  assert.equal(h.citySet().items.size, 0);
  assert.equal(h.layer.getStats().cityOverview, false);

  // Switching back to auto-managed reloads cleanly.
  h.layer.setAutoManaged(true);
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 3);
  assert.equal(h.citySet().show, true);

  // Disable -> releaseMemory -> re-enable (re-admission).
  h.layer.disable(h.viewer);
  assert.equal(h.citySet().show, false);
  assert.equal(h.camera.listenerCount('moveStart'), 0);
  assert.equal(h.camera.listenerCount('changed'), 0);
  assert.equal(h.camera.listenerCount('moveEnd'), 0);
  assert.equal(h.layer.releaseMemory(), true);

  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 4);
  assert.equal(h.citySet().show, true);

  // Destroy disposes city draw set and leaves no listeners.
  const setBeforeDestroy = h.citySet();
  h.layer.destroy(h.viewer);
  assert.equal(setBeforeDestroy.disposed, true);
  assert.equal(h.camera.listenerCount('moveStart'), 0);
  assert.equal(h.camera.listenerCount('changed'), 0);
  assert.equal(h.camera.listenerCount('moveEnd'), 0);
});

test('setAutoManaged(false, { promote: true }) at district scale preserves active district work', async (t) => {
  const h = setupCityHarness(t, { height: 4_000 });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(50);
  assert.equal(h.counts.requestRoads, 1);
  assert.equal(h.counts.cityFlow, 0);

  // Promoting to manual in District does not trigger a reload or clear District.
  h.layer.setAutoManaged(false, { promote: true });
  await h.flush(50);
  assert.equal(h.counts.requestRoads, 1);
  assert.equal(h.counts.cityFlow, 0);
});

test('city overview request deadline releases an uncooperative hanging transport cleanly', async (t) => {
  const hung = deferred();
  const h = setupCityHarness(t, {
    height: 20_000,
    fetchCityFlow: () => hung.promise,
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.layer.getStats().loading, true);

  // Advance past the 12 s city fetch timeout.
  await h.flush(12_100);
  const stats = h.layer.getStats();
  assert.equal(stats.loading, false, 'deadline releases loading state');
  assert.ok(stats.error, 'timeout surfaces error');
  assert.equal(h.citySet().show, false);

  // Late resolution of the timed-out transport is discarded.
  hung.resolve({
    segments: [makeSegment(-97.75, 30.26, { level: 0.2 })],
    partial: false,
    stale: false,
    oldestTileAt: null,
  });
  await h.flush(0);
  assert.equal(h.citySet().show, false);
});

test('district -> city climb clears district visuals immediately and loads city overview on settle', async (t) => {
  const h = setupCityHarness(t, { height: 4_000 });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(50);
  assert.equal(h.counts.requestRoads, 1);
  assert.equal(h.counts.cityFlow, 0);

  // Climb from District (4 km) into City (20 km) while moving.
  h.camera.emit('moveStart');
  h.setView({ nextHeight: 20_000 });
  h.camera.emit('changed');
  await h.flush(100);
  assert.equal(h.dotSet().items.size, 0, 'district dots cleared on climb');
  assert.equal(h.counts.cityFlow, 0, 'still moving — no city fetch yet');

  // Settle in City -> city overview loads cleanly.
  h.camera.emit('moveEnd');
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.citySet().show, true);
  assert.equal(h.layer.getStats().cityOverview, true);
});

test('aborting getStatus() on disable allows clean re-probe and city overview load on re-admission', async (t) => {
  let attempt = 0;
  const h = setupCityHarness(t, {
    height: 20_000,
    getStatus: ({ signal }) => {
      attempt += 1;
      if (attempt === 1) {
        return new Promise((_res, rej) => {
          signal.addEventListener(
            'abort',
            () => rej(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        });
      }
      return Promise.resolve({ hasKey: true });
    },
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(attempt, 1);
  assert.equal(h.counts.cityFlow, 0);

  // Disable aborts the initial getStatus() probe.
  h.layer.disable(h.viewer);
  await h.flush(0);

  // Re-admission re-probes status cleanly and paints city overview.
  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(attempt, 2);
  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.citySet().show, true);
});

test('switching to osm roadMode clears active city overview immediately', async (t) => {
  const h = setupCityHarness(t, {
    height: 20_000,
    roadModes: TRAFFIC_ROAD_MODES,
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.citySet().show, true);

  // Forcing osm roadMode disables direct-flow city overview without touching OSM at city scale.
  assert.equal(h.layer.canShowCityFlow(), true);
  h.layer.setParams({ roadMode: 'osm' }, { origin: 'user' });
  assert.equal(h.layer.canShowCityFlow(), false);
  await h.flush(0);
  assert.equal(h.citySet().show, false);
  assert.equal(h.citySet().items.size, 0);
  assert.equal(h.counts.requestRoads, 0);
  assert.equal(h.counts.cityFlow, 1);
});

test('hostModes live-only startup never claims SIMULATED before getStatus settles', async (t) => {
  const h = setupCityHarness(t, {
    height: 4_000,
    roadModes: [DIRECT_FLOW_MODE],
    getStatus: () => new Promise(() => {}),
  });
  const stats = h.layer.getStats();
  assert.equal(stats.mode, 'live');
  assert.equal(stats.error, null);
  assert.equal(
    stats.loadingLabel,
    'Syncing flow · Roads: ' + ROAD_SOURCE_LABELS[DIRECT_FLOW_MODE],
  );
});

test('only bounded line geometry survives a dense response and changing altitude restores major roads', () => {
  const budget = cityOverviewBudget('ultra');
  const many = Array.from({ length: 4000 }, (_, i) => ({
    ...makeSegment(-97.75, 30.267, { level: i < 2000 ? 0.1 : 0.9 }),
    roadType: i < 2000 ? 'Local road' : 'Motorway',
    coords: Array.from({ length: 90 }, (_, j) => [
      -97.75 + j * 0.0002,
      30.267 + 0.001 * (i % 10),
    ]),
    line: { unclipped: true },
  }));
  const prepared = prepareCityOverview(many);
  assert.ok(prepared.candidates.length <= budget.maxSegments * 2);
  assert.ok(
    prepared.candidates.every((c) => c.coords.length <= 16 && !('line' in c)),
  );
  const close = buildCityOverviewLines(prepared, { altitude: 14000, budget });
  const wide = buildCityOverviewLines(prepared, { altitude: 42000, budget });
  assert.ok(close.segmentCount && wide.segmentCount);
  assert.ok(wide.segmentCount <= budget.maxSegments);
  assert.equal(wide.bucketCounts.jam, 0);
  assert.equal(wide.bucketCounts.free, wide.segmentCount);
  assert.ok(wide.pointCount <= budget.maxPoints);
});

test('a parked city view ages without spending requests and moving back refreshes expired tiles', async (t) => {
  const h = setupCityHarness(t, { height: 22000 });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 1);
  assert.deepEqual(h.layer.getRowControls().chips, []);
  assert.equal(h.layer.getStats().stale, false);
  await h.flush(121000);
  assert.equal(h.counts.cityFlow, 1);
  assert.equal(h.layer.getStats().stale, true);
  h.camera.emit('moveEnd');
  await h.flush(0);
  assert.equal(h.counts.cityFlow, 2);
  assert.equal(h.layer.getStats().stale, false);
  h.setView({ nextHeight: 5000 });
  h.camera.emit('moveEnd');
  await h.flush(0);
  assert.ok(h.layer.getRowControls().chips.some((c) => c.id === 'dots'));
});

async function emptyDistrictRoads() {
  return { ok: true, json: async () => ({ roads: [] }) };
}

async function settleTraffic(h) {
  await h.flush();
  for (let i = 0; i < 20 && h.layer.getStats().loading; i++) await h.flush();
  assert.equal(h.layer.getStats().loading, false);
}

test('parked District ages from the oldest tile and rechecks identical coverage only on arrival', async (t) => {
  const pending = deferred();
  let calls = 0;
  const h = setupCityHarness(t, {
    height: 5000,
    requestRoads: emptyDistrictRoads,
    fetchFlowDetail: async () => {
      if (++calls === 2) return pending.promise;
      return { segments: [], oldestTileAt: Date.now() - 90_000 };
    },
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await settleTraffic(h);
  const live = h.layer.getStats();
  assert.equal(live.stale, false);
  await h.flush(29_999);
  h.setView({ nextHeight: 5200 });
  h.camera.emit('moveEnd');
  await settleTraffic(h);
  assert.equal(h.layer.getStats().stale, false);
  assert.equal(h.counts.flowDetail, 1);
  await h.flush(1);
  const expired = h.layer.getStats();
  assert.equal(expired.stale, true);
  assert.match(expired.loadingLabel, /^STALE/);
  assert.notEqual(expired.recordsRevision, live.recordsRevision);
  await h.flush(360_000);
  assert.equal(h.counts.flowDetail, 1);
  h.camera.emit('moveStart');
  h.setView({ nextLon: -97.9 });
  h.camera.emit('changed');
  await h.flush(1000);
  assert.equal(h.counts.flowDetail, 1);
  h.setView({ nextLon: -97.744 });
  h.camera.emit('moveEnd');
  await h.flush();
  assert.equal(h.counts.flowDetail, 2);
  h.camera.emit('moveEnd');
  await h.flush();
  assert.equal(h.counts.flowDetail, 2);
  pending.resolve({ segments: [], oldestTileAt: Date.now() });
  await settleTraffic(h);
  assert.equal(h.layer.getStats().stale, false);
  assert.equal(h.counts.status, 1);
  assert.equal(h.counts.cityFlow, 0);
});

test('manual District ages missing timestamps and keeps stale responses on a bounded cadence', async (t) => {
  let stale = false;
  const h = setupCityHarness(t, {
    height: 5000,
    withCityFlow: false,
    requestRoads: emptyDistrictRoads,
    fetchFlowDetail: async () => ({ segments: [], stale }),
  });
  h.layer.enable(h.viewer);
  await settleTraffic(h);
  await h.flush(120_000);
  assert.equal(h.layer.getStats().stale, true);
  assert.equal(h.layer.getStats().oldestTileAt, null);
  h.camera.emit('changed');
  await h.flush(1000);
  assert.equal(h.counts.flowDetail, 1);
  stale = true;
  h.camera.emit('moveEnd');
  await settleTraffic(h);
  assert.equal(h.counts.flowDetail, 2);
  assert.equal(h.layer.getStats().stale, true);
  h.camera.emit('moveEnd');
  await settleTraffic(h);
  assert.equal(h.counts.flowDetail, 2);
  h.layer.disable(h.viewer);
  await h.flush(360_000);
  assert.equal(h.layer.getStats().stale, false);
  assert.equal(h.counts.flowDetail, 2);
});

test('a denied District recheck spends no further requests while parked or on repeat arrivals', async (t) => {
  let allowed = true;
  const h = setupCityHarness(t, {
    height: 5000,
    requestRoads: async (_, { flowSnapshot }) => {
      const flow = await flowSnapshot;
      if (flow.error) throw new Error(flow.error);
      return emptyDistrictRoads();
    },
    fetchFlowDetail: async () => {
      if (!allowed) throw Object.assign(new Error('denied'), { status: 403 });
      return { segments: [] };
    },
  });
  h.layer.enable(h.viewer);
  await settleTraffic(h);
  await h.flush(120_000);
  allowed = false;
  h.camera.emit('moveEnd');
  await settleTraffic(h);
  assert.equal(h.counts.flowDetail, 2);
  assert.ok(h.layer.getStats().error);
  await h.flush(1500);
  await h.flush(1000);
  assert.equal(h.counts.flowDetail, 2);
  h.camera.emit('moveEnd');
  await settleTraffic(h);
  assert.equal(h.counts.flowDetail, 2);
  allowed = true;
  h.setView({ nextLon: -97.9 });
  h.camera.emit('moveEnd');
  await settleTraffic(h);
  assert.equal(h.layer.getStats().error, null);
  assert.equal(h.counts.flowDetail, 3);
});

test('an empty District snapshot cannot age a later City view', async (t) => {
  const h = setupCityHarness(t, {
    height: 5000,
    requestRoads: emptyDistrictRoads,
  });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await settleTraffic(h);
  await h.flush(119_999);
  h.setView({ nextHeight: 20_000 });
  h.camera.emit('moveEnd');
  await h.flush();
  await h.flush(1);
  assert.equal(h.layer.getStats().cityOverview, true);
  assert.equal(h.layer.getStats().stale, false);
  assert.equal(h.counts.flowDetail, 1);
  assert.equal(h.counts.cityFlow, 1);
});

for (const status of ['keyless', 'unreachable']) {
  test(`District with ${status} status has no live expiry or repeat acquisition`, async (t) => {
    const h = setupCityHarness(t, {
      height: 5000,
      roadModes: TRAFFIC_ROAD_MODES,
      getStatus: async () => {
        if (status === 'unreachable') throw new Error('unavailable');
        return { hasKey: false };
      },
      requestRoads: emptyDistrictRoads,
    });
    h.layer.enable(h.viewer);
    await settleTraffic(h);
    await h.flush(240_000);
    h.camera.emit('moveEnd');
    await settleTraffic(h);
    assert.equal(h.layer.getStats().mode, 'sim');
    assert.equal(h.layer.getStats().stale, false);
    assert.equal(h.counts.status, 1);
    assert.equal(h.counts.requestRoads, 1);
    assert.equal(h.counts.flowDetail, 0);
    assert.equal(h.counts.flowForBounds, 0);
  });
}

function flowTileResponse(age, stale = false) {
  return new Response(new Uint8Array(), {
    headers: {
      [`x-${DIRECT_FLOW_MODE}-fetched-at`]: String(Date.now() - age),
      [`x-${DIRECT_FLOW_MODE}-cache`]: stale ? 'STALE-ERROR' : 'HIT',
    },
  });
}

function setupDirectFlow(t, height, respond) {
  const calls = { status: 0, tile: 0 };
  function createAdapter() {
    const adapter = createTrafficSource({
      roadModes: [DIRECT_FLOW_MODE],
      fetchImpl: async (url, { signal }) => {
        signal.throwIfAborted();
        const kind = url.endsWith('/status') ? 'status' : 'tile';
        calls[kind]++;
        return (
          respond(kind) ??
          (kind === 'status'
            ? Response.json({ hasKey: true })
            : new Response(new Uint8Array()))
        );
      },
    });
    return { ...adapter, fetchCityFlow: adapter.fetchFlowDetail };
  }
  const h = setupCityHarness(t, { height, createAdapter });
  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  return { ...h, calls };
}

for (const [view, height] of [
  ['District', 5000],
  ['City', 20_000],
]) {
  test(`${view} revalidates decoded tiles on the first arrival after upstream expiry`, async (t) => {
    let age = 90_000;
    let stale = false;
    const h = setupDirectFlow(t, height, (kind) => {
      if (kind === 'tile') return flowTileResponse(age, stale);
    });
    await settleTraffic(h);
    const batch = h.calls.tile;
    assert.ok(batch > 0);
    const arrive = async () => {
      h.camera.emit('moveEnd');
      await settleTraffic(h);
    };
    assert.equal(h.layer.getStats().oldestTileAt, Date.now() - age);
    await h.flush(29_999);
    await arrive();
    assert.equal(h.layer.getStats().stale, false);
    assert.equal(h.calls.tile, batch);
    await h.flush(1001);
    assert.equal(h.layer.getStats().stale, true);
    assert.equal(h.calls.tile, batch, 'parked expiry is passive');
    age = 0;
    await arrive();
    assert.equal(h.calls.tile, 2 * batch);
    assert.equal(h.layer.getStats().stale, false);
    assert.equal(h.layer.getStats().oldestTileAt, Date.now());
    await h.flush(90_000);
    await arrive();
    assert.equal(h.calls.tile, 2 * batch);
    await h.flush(30_000);
    for (const explicit of [true, false]) {
      stale = explicit;
      age = explicit ? 0 : 130_000;
      const before = h.calls.tile;
      await arrive();
      assert.equal(h.calls.tile, before + batch);
      assert.equal(h.layer.getStats().stale, true);
      await h.flush(29_999);
      await arrive();
      assert.equal(
        h.calls.tile,
        before + batch,
        'stale response holds briefly',
      );
      await h.flush(1);
    }
    age = 0;
    await arrive();
    assert.equal(h.layer.getStats().stale, false);
    assert.equal(h.calls.status, 1);
  });

  for (const endpoint of ['status', 'tile']) {
    for (const [status, code] of [
      [403, null],
      [429, 'RATE_LIMITED'],
      [503, 'USAGE_LIMIT_REACHED'],
    ]) {
      test(`${view} holds initial ${endpoint} ${code ?? status} across parked time and repeat arrivals`, async (t) => {
        let refused = true;
        const h = setupDirectFlow(t, height, (kind) => {
          if (kind === endpoint && refused)
            return Response.json({ code }, { status });
        });
        await settleTraffic(h);
        assert.ok(h.layer.getStats().error);
        assert.equal(h.calls.status, 1);
        if (endpoint === 'status') assert.equal(h.calls.tile, 0);
        else assert.ok(h.calls.tile > 0);
        const initial = { ...h.calls };
        for (let i = 0; i < 20; i++) await h.flush(1000);
        assert.deepEqual(h.calls, initial);
        for (let i = 0; i < 3; i++) {
          h.camera.emit('moveEnd');
          await settleTraffic(h);
          await h.flush(5000);
        }
        assert.deepEqual(h.calls, initial);
        refused = false;
        h.setView({ nextLon: -90 });
        h.camera.emit('moveEnd');
        await settleTraffic(h);
        assert.ok(h.calls.tile > initial.tile);
        assert.equal(h.layer.getStats().error, null);
      });
    }

    test(`${view} recovers from a transient ${endpoint} failure while parked`, async (t) => {
      let unavailable = true;
      const h = setupDirectFlow(t, height, (kind) => {
        if (kind === endpoint && unavailable)
          return Response.json(
            { error: 'service temporarily unavailable' },
            { status: 503 },
          );
      });
      await settleTraffic(h);
      assert.ok(h.layer.getStats().error);
      const initial = h.calls[endpoint];
      unavailable = false;
      await h.flush(1499);
      assert.equal(h.calls[endpoint], initial);
      for (let i = 0; i < 6; i++) await h.flush(1000);
      await settleTraffic(h);
      assert.equal(h.calls[endpoint], initial * 2);
      assert.equal(h.layer.getStats().error, null);
      const recovered = { ...h.calls };
      await h.flush(60_000);
      assert.deepEqual(h.calls, recovered);
    });
  }
}

test('a mixed-age view revalidates only the expired tile', async (t) => {
  let first = true;
  const h = setupDirectFlow(t, 5000, (kind) => {
    if (kind !== 'tile') return;
    const age = first ? 90_000 : 0;
    first = false;
    return flowTileResponse(age);
  });
  await settleTraffic(h);
  const batch = h.calls.tile;
  assert.ok(batch > 1);
  await h.flush(31_000);
  h.camera.emit('moveEnd');
  await settleTraffic(h);
  assert.equal(h.calls.tile, batch + 1);
  assert.equal(h.layer.getStats().stale, false);
  assert.equal(h.layer.getStats().oldestTileAt, Date.now() - 31_000);
});

for (const endpoint of ['status', 'tile']) {
  test(`disabling aborts pending ${endpoint} error reads and allows a clean restart`, async (t) => {
    let cancelled = 0;
    let blocked = true;
    const h = setupDirectFlow(t, 5000, (kind) => {
      if (kind === endpoint && blocked)
        return new Response(
          new ReadableStream({
            cancel() {
              cancelled++;
            },
          }),
          {
            status: 403,
            headers: { 'content-type': 'application/json' },
          },
        );
    });
    for (let i = 0; i < 4; i++) await h.flush();
    const started = h.calls[endpoint];
    assert.ok(started > 0);
    assert.equal(h.layer.getStats().loading, true);
    h.layer.disable(h.viewer);
    await h.flush(20_000);
    assert.equal(cancelled, started);
    assert.equal(h.calls[endpoint], started);
    blocked = false;
    h.layer.enable(h.viewer);
    await settleTraffic(h);
    assert.equal(h.layer.getStats().error, null);
    assert.ok(h.calls[endpoint] > started);
  });
}
