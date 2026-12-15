import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrafficLayer } from './index.js';
import {
  ACTIVATION_ALTITUDE,
  CITY_ASCENT_FADE_MS,
  CITY_ASCENT_HOLD_MAX_M,
  CITY_DETAIL_HANDOFF_MIN_DOTS,
  CITY_DETAIL_HANDOFF_MIN_HEAT_LINES,
  CITY_OVERVIEW_MAX_ALTITUDE,
  CITY_OVERVIEW_MIN_ZOOM,
  CITY_PICK_MIN_ALPHA,
  CITY_XFADE_EASE_MS,
  CITY_XFADE_FLOOR_M,
  cityCrossfadeAlphas,
  cityOverviewBudget,
  isDetailReadyForCityHandoff,
} from './policy.js';
import { planCityOverviewRequest } from './flow.js';
import { buildCityOverviewLines, prepareCityOverview } from './rendering.js';
import { hitTestCitySegments } from './cityPick.js';
import { citySegmentToRecord, trafficAnalystRecords } from './records.js';
import { planSmartLayers } from '../../smartLayers/policy.js';
import { createVectorTileSource } from '../../sources/vectorTiles.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { CONTEXT_LINES } from '../../data/contextGeometry.js';
import { sceneSurfacePorts } from '../../testSupport/fakeSceneSurface.mjs';
import {
  claimSelection,
  currentSelection,
  releaseSelection,
} from '../../data/clickSelect.js';

function makeDrawSet(id, spec = {}) {
  let items = [];
  const options = { alpha: 1, ...spec };
  const alphaWrites = [];
  return {
    id,
    spec: options,
    show: spec.show ?? true,
    alphaWrites,
    get items() {
      return items;
    },
    size: () => items.length,
    set(next) {
      items = Array.isArray(next) ? next.slice() : [];
    },
    upsert(next) {
      items = Array.isArray(next) ? next.slice() : [];
    },
    clear() {
      items = [];
    },
    setOptions(patch) {
      Object.assign(options, patch);
      if (Object.hasOwn(patch, 'alpha')) alphaWrites.push(patch.alpha);
    },
    dispose() {
      items = [];
    },
  };
}

function makeHarness({
  altitude = 18_000,
  lat = 37.7749,
  lon = -122.4194,
  eyeLat = lat,
  eyeLon = lon,
  fetchCityFlow,
  requestRoads,
  hasKey = true,
  roadModes = ['tomtom'],
} = {}) {
  let currentAlt = altitude;
  let curLat = lat;
  let curLon = lon;
  let curEyeLat = eyeLat;
  let curEyeLon = eyeLon;
  const sets = new Map();
  const cameraListeners = new Map();
  const frameListeners = new Map();
  const clickListeners = [];
  const clickClaims = new Map();
  const openedCards = [];
  let closedCards = 0;

  const emitCamera = (event) => {
    for (const cb of [...(cameraListeners.get(event) || [])]) cb();
  };
  const emitFrame = (event) => {
    for (const cb of [...(frameListeners.get(event) || [])]) cb();
  };

  const viewer = {
    scene: {
      requestRender() {},
      globe: { show: true, tilesLoaded: true, getHeight: () => 0 },
    },
    canvas: { clientWidth: 1200, clientHeight: 800 },
  };
  const surfacePorts = sceneSurfacePorts(viewer);
  const renderer = {
    capabilities: new Set(['lineBreaks']),
    canvas: viewer.canvas,
    globe: surfacePorts.globe,
    heights: surfacePorts.heights,
    draw: {
      lines(spec) {
        const s = makeDrawSet(spec.id, spec);
        sets.set(spec.id, s);
        return s;
      },
      points(spec) {
        const s = makeDrawSet(spec.id, spec);
        sets.set(spec.id, s);
        return s;
      },
      icons(spec) {
        const s = makeDrawSet(spec.id, spec);
        sets.set(spec.id, s);
        return s;
      },
    },
    camera: {
      pose: () => ({
        lat: curEyeLat,
        lon: curEyeLon,
        height: currentAlt,
        heading: 0,
        pitch: curEyeLat === curLat ? -Math.PI / 2 : -0.61,
        position: fromDegrees(curEyeLon, curEyeLat, currentAlt),
      }),
      viewRectangle: () => ({
        west: curLon - 0.2,
        east: curLon + 0.2,
        south: curLat - 0.15,
        north: curLat + 0.15,
      }),
      on(event, cb) {
        if (!cameraListeners.has(event)) cameraListeners.set(event, new Set());
        cameraListeners.get(event).add(cb);
        return () => cameraListeners.get(event)?.delete(cb);
      },
    },
    frame: {
      on(event, cb) {
        if (!frameListeners.has(event)) frameListeners.set(event, new Set());
        frameListeners.get(event).add(cb);
        return () => frameListeners.get(event)?.delete(cb);
      },
      requestRender() {},
    },
    query: {
      ...surfacePorts.query,
      pickEllipsoid(x, y) {
        // Simple linear screen-to-lon/lat projection around (600, 400): 1 px ≈ 0.0001°
        const dLon = (x - 600) * 0.0001;
        const dLat = (400 - y) * 0.0001;
        return fromDegrees(curLon + dLon, curLat + dLat, 0);
      },
      pickRay: () => ({ direction: { x: 0, y: 0, z: -1 } }),
      project: () => ({ x: 600, y: 400 }),
    },
  };
  bindRenderer(viewer, renderer);

  const cityCalls = [];
  const defaultCityFlow = async (bounds, opts) => {
    cityCalls.push({ bounds, ...opts });
    return {
      segments: [
        {
          coords: [
            [lon - 0.02, lat],
            [lon, lat],
            [lon + 0.02, lat],
          ],
          trafficLevel: 0.35,
          roadType: 'Motorway',
          roadCategory: 'motorway',
          closure: false,
          fetchedAt: 1_700_000_000_000,
          stale: false,
        },
        {
          coords: [
            [lon - 0.02, lat + 0.01],
            [lon + 0.02, lat + 0.01],
          ],
          trafficLevel: 0.92,
          roadType: 'Major road',
          roadCategory: 'primary',
          closure: false,
          fetchedAt: 1_700_000_000_000,
          stale: false,
        },
      ],
      partial: false,
      stale: false,
      oldestTileAt: 1_700_000_000_000,
    };
  };

  const source = {
    roadModes,
    getStatus: async () => ({ hasKey }),
    requestRoads:
      requestRoads ||
      (async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          roads: [
            {
              coordinates: [
                [lon - 0.01, lat],
                [lon + 0.01, lat],
              ],
              type: 'motorway',
              oneway: 1,
              directFlow: true,
              flow: {
                level: 0.4,
                closure: false,
                fetchedAt: 1_700_000_000_000,
              },
            },
          ],
          roadSource: 'TomTom',
          roadMode: 'tomtom',
        }),
      })),
    fetchFlowForBounds: async () => [],
    fetchFlowDetail: async () => ({
      segments: [],
      partial: false,
      stale: false,
      oldestTileAt: null,
    }),
    fetchCityFlow: fetchCityFlow || defaultCityFlow,
    getFlowSessionStats: () => ({ tilesFetched: cityCalls.length }),
    resetFlowTileCache: () => {},
  };

  const picking = {
    registerClickClaim(id, fn) {
      clickClaims.set(id, fn);
    },
    unregisterClickClaim(id) {
      clickClaims.delete(id);
    },
    clickCard(event) {
      for (const fn of clickClaims.values()) {
        const hit = fn(event);
        if (hit) return hit;
      }
      return null;
    },
  };

  const inputFor = () => ({
    onClick(cb) {
      clickListeners.push(cb);
      return () => {
        const idx = clickListeners.indexOf(cb);
        if (idx >= 0) clickListeners.splice(idx, 1);
      };
    },
  });

  let renderHeld = false;
  const services = {
    credits: { registerDynamicCredit() {}, TOMTOM_CREDIT: {} },
    render: {
      holdContinuousRender() {
        renderHeld = true;
      },
      releaseContinuousRender() {
        renderHeld = false;
      },
    },
    ground: {
      prepareRoadSurface: async (roads) => ({
        ready: roads,
        pending: [],
      }),
    },
    picking,
    inputFor,
    openContextCard(item) {
      openedCards.push(item);
      return true;
    },
    closeContextCard() {
      closedCards += 1;
    },
  };

  const layer = createTrafficLayer({ services, source });
  layer.init(viewer);

  const findSet = (suffix) => {
    for (const [id, set] of sets) if (id.endsWith(suffix)) return set;
    return null;
  };

  return {
    layer,
    viewer,
    cityCalls,
    openedCards,
    clickClaims,
    get closedCards() {
      return closedCards;
    },
    get renderHeld() {
      return renderHeld;
    },
    setAltitude(next) {
      currentAlt = next;
    },
    setTarget(nextLat, nextLon, nextEyeLat = nextLat, nextEyeLon = nextLon) {
      curLat = nextLat;
      curLon = nextLon;
      curEyeLat = nextEyeLat;
      curEyeLon = nextEyeLon;
    },
    emitCamera,
    emitFrame,
    dispatchClick(event) {
      for (const cb of [...clickListeners]) cb(event);
    },
    citySet: () => findSet(':city'),
    cityPickSet: () => findSet(':city-pick'),
    dotSet: () => findSet(':dots'),
    heatSet: () => findSet(':heat'),
    heatOverSet: () => findSet(':heat-over'),
  };
}

test('planCityOverviewRequest enforces z9-z10 (never z8) and max 4 tiles', () => {
  const sf = { lat: 37.7749, lon: -122.4194 };
  const lowCity = planCityOverviewRequest({ center: sf, altitude: 14_000 });
  assert.equal(lowCity.zoom, 10);
  assert.ok(lowCity.tiles.length >= 1 && lowCity.tiles.length <= 4);

  const midCity = planCityOverviewRequest({ center: sf, altitude: 24_000 });
  assert.equal(midCity.zoom, 9);
  assert.ok(midCity.tiles.length >= 1 && midCity.tiles.length <= 4);

  // Even near the 50.4 km ceiling, zoom stays >= 9 (never unsupported zoom 8).
  const highCity = planCityOverviewRequest({ center: sf, altitude: 48_000 });
  assert.equal(highCity.zoom, CITY_OVERVIEW_MIN_ZOOM);
  assert.equal(highCity.zoom, 9);
  assert.ok(highCity.tiles.length <= 4);

  const lowTier = planCityOverviewRequest({
    center: sf,
    altitude: 14_000,
    budget: cityOverviewBudget('low'),
  });
  assert.equal(lowTier.zoom, 9);
  assert.ok(lowTier.tiles.length <= 2);

  assert.equal(
    planCityOverviewRequest({ center: sf, altitude: CITY_XFADE_FLOOR_M - 1 }),
    null,
  );
  assert.equal(
    planCityOverviewRequest({
      center: sf,
      altitude: CITY_OVERVIEW_MAX_ALTITUDE + 1,
    }),
    null,
  );
});

test('cityCrossfadeAlphas is smoothstep log-altitude symmetric on descent and ascent', () => {
  assert.deepEqual(cityCrossfadeAlphas(CITY_XFADE_FLOOR_M), {
    cityAlpha: 0,
    detailAlpha: 1,
  });
  assert.deepEqual(cityCrossfadeAlphas(ACTIVATION_ALTITUDE), {
    cityAlpha: 1,
    detailAlpha: 0,
  });

  const geoMid = Math.sqrt(CITY_XFADE_FLOOR_M * ACTIVATION_ALTITUDE);
  const mid = cityCrossfadeAlphas(geoMid);
  assert.ok(Math.abs(mid.cityAlpha - 0.5) < 1e-6);
  assert.ok(Math.abs(mid.detailAlpha - 0.5) < 1e-6);

  // Monotonic across the band and complementary (sum === 1).
  let prevCity = 0;
  for (let alt = 5600; alt <= 8900; alt += 300) {
    const { cityAlpha, detailAlpha } = cityCrossfadeAlphas(alt);
    assert.ok(cityAlpha > prevCity);
    assert.ok(Math.abs(cityAlpha + detailAlpha - 1) < 1e-12);
    prevCity = cityAlpha;
  }
});

test('city overview stays unpickable 3-bucket batched while CPU click-claim picks & highlights segments', async (t) => {
  const h = makeHarness({ altitude: 18_000 });
  t.after(() => {
    h.layer.destroy(h.viewer);
    releaseSelection('traffic');
  });

  // Works for manual enable (no setAutoManaged(true) required).
  h.layer.enable(h.viewer);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.renderHeld, true); // smooth arrival ease-in holds render demand
  await new Promise((r) => setTimeout(r, CITY_XFADE_EASE_MS + 30));
  h.emitFrame('preRender');

  const citySet = h.citySet();
  assert.equal(citySet.spec.pickable, false);
  assert.equal(citySet.show, true);
  assert.equal(h.layer.getStats().cityEffAlpha, 1);
  assert.equal(citySet.items.length, 2); // jam + free buckets
  assert.equal(h.layer.getStats().cityOverview, true);
  assert.equal(h.layer.getStats().cityLines, 2);

  // Click right on the Motorway at (600, 400) — surface click claimed via CPU hit-test.
  const clickEvent = {
    surface: true,
    position: { x: 600, y: 400 },
    screenPosition: { x: 600, y: 400 },
    gesture: { travelPx: 1, durationMs: 80 },
  };
  const claimed = h.clickClaims.get('traffic')(clickEvent);
  assert.ok(claimed);
  assert.equal(claimed.sourceId, 'traffic');
  assert.ok(claimed.entryId);

  h.dispatchClick(clickEvent);
  assert.equal(h.openedCards.length, 1);
  const card = h.openedCards[0];
  assert.equal(card.layerId, 'traffic');
  assert.equal(card.id, claimed.entryId);
  assert.equal(card.record.name, 'Motorway');
  assert.equal(card.record.roadType, 'motorway');
  assert.equal(card.record.flow, 'jam');
  assert.equal(card.record.flowPct, 35);
  assert.equal(card.record.source, 'tomtom-live');
  assert.equal(card.record.observedAtMs, 1_700_000_000_000);
  assert.ok(Array.isArray(card.record[CONTEXT_LINES]));

  // Dedicated 2-item unpickable highlight set lights up without touching _citySet.
  const pickSet = h.cityPickSet();
  assert.equal(pickSet.spec.pickable, false);
  assert.equal(pickSet.show, true);
  assert.equal(pickSet.items.length, 2);

  // 2s Context card refresh lookup succeeds via getContextRecord + getAnalystRecords.
  const refreshed = h.layer.getContextRecord(card.id);
  assert.equal(refreshed.id, card.id);
  assert.equal(refreshed.flowPct, 35);
  assert.ok(
    h.layer.getAnalystRecords().some((rec) => rec.id === card.id),
    'city segments appear in analyst records',
  );
  assert.equal(h.layer.isSelected(card.id), true);

  // Direct hit on another layer (surface: false) is NEVER claimed by traffic.
  assert.equal(
    h.clickClaims.get('traffic')({
      ...clickEvent,
      surface: false,
    }),
    null,
  );

  // Camera drag is NEVER claimed.
  assert.equal(
    h.clickClaims.get('traffic')({
      ...clickEvent,
      gesture: { travelPx: 25, durationMs: 300 },
    }),
    null,
  );

  // Card close calls clearSelection(id) and removes highlight cleanly.
  h.layer.clearSelection(card.id);
  assert.equal(h.layer.isSelected(), false);
  assert.equal(pickSet.show, false);
  assert.equal(pickSet.items.length, 0);

  // Re-select then another layer claims selection -> traffic yields highlight.
  h.dispatchClick({
    surface: true,
    position: { x: 600, y: 400 },
    screenPosition: { x: 600, y: 400 },
    gesture: { travelPx: 0, durationMs: 50 },
  });
  assert.equal(h.layer.isSelected(), true);
  claimSelection('flights', 'abc123');
  assert.equal(h.layer.isSelected(), false);
  assert.equal(pickSet.show, false);
  releaseSelection('flights');
});

test('hitTestCitySegments prefers jam over free on overlapping corridors', () => {
  const segs = buildCityOverviewLines(
    prepareCityOverview([
      {
        coords: [
          [-122.42, 37.77],
          [-122.4, 37.77],
        ],
        trafficLevel: 0.95,
        roadType: 'Major road',
        roadCategory: 'primary',
        closure: false,
      },
      {
        coords: [
          [-122.42, 37.77005],
          [-122.4, 37.77005],
        ],
        trafficLevel: 0.25,
        roadType: 'Motorway',
        roadCategory: 'motorway',
        closure: false,
      },
    ]),
    { altitude: 14_000, lineBreaks: true },
  ).drawnSegments;

  const hit = hitTestCitySegments(segs, { lat: 37.77001, lon: -122.41 }, 80);
  assert.equal(hit.bucket, 'jam');
  assert.equal(hit.osmType, 'motorway');
  assert.equal(
    hitTestCitySegments(segs, { lat: 37.78, lon: -122.41 }, 80),
    null,
  );
});

test('closed city segment omits flowPct (null) and formats as closed', () => {
  const rec = citySegmentToRecord(
    {
      id: 'seg-closed',
      coords: [
        [-122.42, 37.77],
        [-122.41, 37.77],
      ],
      lat: 37.77,
      lon: -122.415,
      osmType: 'motorway',
      roadType: 'Motorway',
      trafficLevel: 0,
      closure: true,
      fetchedAt: 1_700_000_000_000,
      stale: true,
    },
    {},
  );
  assert.equal(rec.flow, 'closed');
  assert.equal(rec.flowPct, null);
  assert.equal(rec.source, 'tomtom-cached');
  assert.equal(rec.observedAtMs, 1_700_000_000_000);
});

test('descent holds city strokes until detail lands, cross-fades smoothly, dismisses pick below 0.5, and reverses cleanly', async (t) => {
  let resolveRoads;
  const h = makeHarness({
    altitude: 16_000,
    requestRoads: () =>
      new Promise((resolve) => {
        resolveRoads = resolve;
      }),
  });
  t.after(() => h.layer.destroy(h.viewer));

  h.layer.enable(h.viewer);
  await new Promise((r) => setTimeout(r, CITY_XFADE_EASE_MS + 40));
  h.emitFrame('preRender');
  assert.equal(h.citySet().show, true);
  assert.equal(h.layer.getStats().cityEffAlpha, 1);

  // Select a city segment while at 16 km.
  h.dispatchClick({
    surface: true,
    position: { x: 600, y: 400 },
    screenPosition: { x: 600, y: 400 },
    gesture: { travelPx: 0, durationMs: 40 },
  });
  assert.equal(h.layer.isSelected(), true);

  // Descend to 7.0 km (mid-cross-fade) while detail fetch is still pending ->
  // cityEff MUST stay held at 1 (zero empty gap!) until detail lands.
  h.setAltitude(7_000);
  h.emitCamera('changed');
  h.emitFrame('preRender');
  assert.equal(h.layer.getStats().cityEffAlpha, 1);
  assert.equal(h.citySet().show, true);

  // Simulate detail fetch settling at 6.0 km -> detail lands & cross-fade applies.
  h.setAltitude(6_000);
  h.emitCamera('moveEnd');
  await new Promise((r) => setTimeout(r, 15));
  resolveRoads?.({
    ok: true,
    status: 200,
    json: async () => ({
      roads: [
        {
          coordinates: [
            [-122.4294, 37.7749],
            [-122.4094, 37.7749],
          ],
          type: 'motorway',
          oneway: 1,
          directFlow: true,
          flow: { level: 0.4, closure: false },
        },
      ],
      roadSource: 'TomTom',
      roadMode: 'tomtom',
    }),
  });
  await new Promise((r) => setTimeout(r, CITY_XFADE_EASE_MS + 40));
  h.emitFrame('preRender');

  // At 6.0 km, cityAlpha is ~0.08 (< CITY_PICK_MIN_ALPHA): selection dismissed,
  // detail is dominant, and city strokes are gracefully faded down.
  const stats6k = h.layer.getStats();
  assert.ok(stats6k.cityEffAlpha < CITY_PICK_MIN_ALPHA);
  assert.ok(stats6k.detailEffAlpha > 0.8);
  assert.equal(h.layer.isSelected(), false);

  // Descend below floor (4 km): city hidden (show: false) but retained in memory.
  h.setAltitude(4_000);
  h.emitFrame('preRender');
  assert.equal(h.citySet().show, false);
  assert.equal(h.layer.getStats().cityEffAlpha, 0);
  assert.equal(h.layer.getStats().detailEffAlpha, 1);

  // Reverse back up to 7.5 km: retained city strokes smoothly reappear with ZERO extra fetch!
  const fetchesBeforeReascent = h.cityCalls.length;
  h.setAltitude(7_500);
  h.emitFrame('preRender');
  assert.equal(h.cityCalls.length, fetchesBeforeReascent);
  const stats75 = h.layer.getStats();
  assert.ok(stats75.cityEffAlpha > 0.5 && stats75.cityEffAlpha < 0.9);
  assert.ok(stats75.detailEffAlpha > 0.1 && stats75.detailEffAlpha < 0.5);
  assert.equal(h.citySet().show, true);
});

test('cold ascent from District holds detail up to 18 km and clears detail after fade past 18 km', async (t) => {
  const h = makeHarness({
    altitude: 3_000,
    fetchCityFlow: () => new Promise(() => {}), // city not ready yet
  });
  t.after(() => h.layer.destroy(h.viewer));

  h.layer.enable(h.viewer);
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(h.layer.getStats().count > 0);

  // Climb through 7.5 km, 8.96 km, 12.7 km, and 18 km without city geometry:
  // street detail MUST stay at full opacity (never voids before city arrives).
  for (const alt of [7_500, ACTIVATION_ALTITUDE, 12_700, 18_000]) {
    h.setAltitude(alt);
    h.emitCamera('changed');
    h.emitFrame('preRender');
    assert.equal(h.layer.getStats().detailEffAlpha, 1, `alt=${alt}`);
    assert.ok(h.layer.getStats().count > 0, `alt=${alt}`);
  }

  // Climb past 18 km: detail begins 250 ms fade-out and clears cleanly once done.
  h.setAltitude(CITY_ASCENT_HOLD_MAX_M + 1_000);
  h.emitFrame('preRender');
  assert.equal(h.renderHeld, true);
  await new Promise((r) => setTimeout(r, CITY_ASCENT_FADE_MS + 40));
  h.emitFrame('preRender');
  assert.equal(h.layer.getStats().detailEffAlpha, 0);
  assert.equal(h.layer.getStats().count, 0);
});

test('P1-2 regression: aborted detail load on rapid 16km->4km->16km->4km reversal does not poison sameCoverage', async (t) => {
  let detailCalls = 0;
  let resolveFirst;
  const h = makeHarness({
    altitude: 16_000,
    requestRoads: () => {
      detailCalls += 1;
      if (detailCalls === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          roads: [
            {
              coordinates: [
                [-122.4294, 37.7749],
                [-122.4094, 37.7749],
              ],
              type: 'motorway',
              oneway: 1,
              directFlow: true,
              flow: { level: 0.4, closure: false },
            },
          ],
          roadSource: 'TomTom',
          roadMode: 'tomtom',
        }),
      });
    },
  });
  t.after(() => h.layer.destroy(h.viewer));

  h.layer.enable(h.viewer);
  await new Promise((r) => setTimeout(r, 30));

  // Descend to 4 km -> starts detail request #1 (pending).
  h.setAltitude(4_000);
  h.emitCamera('moveEnd');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(detailCalls, 1);

  // Reverse back to 16 km before request #1 resolves -> aborts it.
  h.setAltitude(16_000);
  h.emitCamera('moveEnd');
  await new Promise((r) => setTimeout(r, 20));
  resolveFirst?.({ ok: true, status: 200, json: async () => ({ roads: [] }) });

  // Descend back to the exact same 4 km footprint -> MUST trigger detail request #2!
  h.setAltitude(4_000);
  h.emitCamera('moveEnd');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(detailCalls, 2);
  assert.ok(h.layer.getStats().count > 0);
});

test('P1-3 regression: setActivityTier while in District never deletes active street traffic', async (t) => {
  const h = makeHarness({ altitude: 16_000 });
  t.after(() => h.layer.destroy(h.viewer));

  h.layer.enable(h.viewer);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.layer.getStats().cityOverview, true);

  // Descend to 4 km and wait for street dots + arrival ease-in to finish.
  h.setAltitude(4_000);
  h.emitCamera('moveEnd');
  await new Promise((r) => setTimeout(r, CITY_XFADE_EASE_MS + 80));
  h.emitFrame('preRender');
  const streetCount = h.layer.getStats().count;
  assert.ok(streetCount > 0);

  // Switching activity tier repaints cached city overview, but MUST sync
  // against live 4 km camera altitude (NOT cached 16 km city altitude!).
  h.layer.setActivityTier('low');
  h.emitFrame('preRender');
  assert.equal(h.layer.getStats().count, streetCount);
  assert.equal(h.layer.getStats().detailEffAlpha, 1);
  assert.equal(h.layer.getStats().cityEffAlpha, 0);

  // Warm ascent back to 16 km reports city segment count (2), not stale street dot count.
  h.setAltitude(16_000);
  h.emitCamera('moveEnd');
  h.emitFrame('preRender');
  assert.equal(h.layer.getStats().count, 2);
});

test('P2 regressions: setLayerOpacity(0) blocks picking and dismisses selection; antimeridian hit-test wraps cleanly', async (t) => {
  const h = makeHarness({ altitude: 16_000 });
  t.after(() => {
    h.layer.destroy(h.viewer);
    releaseSelection('traffic');
  });

  h.layer.enable(h.viewer);
  await new Promise((r) => setTimeout(r, CITY_XFADE_EASE_MS + 40));
  h.emitFrame('preRender');

  const clickEvent = {
    surface: true,
    position: { x: 600, y: 400 },
    screenPosition: { x: 600, y: 400 },
    gesture: { travelPx: 0, durationMs: 40 },
  };
  h.dispatchClick(clickEvent);
  assert.equal(h.layer.isSelected(), true);

  // Fading layer opacity to 0 dismisses selection and stops invisible roads claiming clicks.
  h.layer.setLayerOpacity(0);
  assert.equal(h.layer.isSelected(), false);
  assert.equal(h.citySet().show, false);
  assert.equal(h.clickClaims.get('traffic')(clickEvent), null);

  // Antimeridian-crossing hit-test matches nearby segment and rejects distant one.
  const antiSegs = buildCityOverviewLines(
    prepareCityOverview([
      {
        coords: [
          [179.999, 10.0],
          [179.9995, 10.01],
        ],
        trafficLevel: 0.4,
        roadType: 'Motorway',
        roadCategory: 'motorway',
        closure: false,
      },
    ]),
    { altitude: 16_000, lineBreaks: true },
  ).drawnSegments;
  assert.ok(
    hitTestCitySegments(antiSegs, { lat: 10.005, lon: -179.9995 }, 250),
  );
  assert.equal(
    hitTestCitySegments(antiSegs, { lat: 10.005, lon: -179.95 }, 250),
    null,
  );
});

test('cancelled reads while camera moves never emit false empty-streets notice', async (t) => {
  const h = makeHarness({
    altitude: 18_000,
    fetchCityFlow: () => new Promise(() => {}), // hangs / cancelled by moveStart
  });
  t.after(() => h.layer.destroy(h.viewer));

  h.layer.enable(h.viewer);
  await new Promise((r) => setTimeout(r, 20));
  h.emitCamera('moveStart');
  const stats = h.layer.getStats();
  assert.equal(stats.loadingLabel, '');
  assert.ok(!stats.loadingLabel.includes('No flow roads in view'));
});

test('Smart Layers enables traffic at City (G5) when cityFlow is supported and keeps it clean when unsupported', () => {
  const withCity = planSmartLayers({
    band: 5,
    cityFlow: true,
    lookAt: { lat: 37.7749, lon: -122.4194 },
    registeredIds: ['flights', 'transit', 'traffic'],
  });
  assert.ok(withCity.enable.includes('traffic'));

  const withoutCity = planSmartLayers({
    band: 5,
    cityFlow: false,
    lookAt: { lat: 37.7749, lon: -122.4194 },
    registeredIds: ['flights', 'transit', 'traffic'],
  });
  assert.ok(!withoutCity.enable.includes('traffic'));
});

test('vectorTiles setCacheLimits trims cached tiles in place', async () => {
  const source = createVectorTileSource({
    template: 'http://localhost/t/{z}/{x}/{y}.pbf',
    allowedOrigin: 'http://localhost',
    decode: () => [{ id: 1 }],
    fetchImpl: async () => new Response(new Uint8Array(100), { status: 200 }),
    maxEntries: 16,
  });
  await source.fetchBounds(
    { west: -122.5, east: -122.3, south: 37.7, north: 37.85 },
    { zoom: 10 },
  );
  source.setCacheLimits({ maxEntries: 1 });
  assert.equal(source.getStats().cacheEntries, 1);
});

test('oblique city view stays visible when camera eye stands 35 km south of look-at target, and hides on teleport', async (t) => {
  const h = makeHarness({
    altitude: 20_000,
    lat: 37.7749,
    lon: -122.4194,
    eyeLat: 37.45, // ~36 km south of San Francisco look-at target (strictly outside padded bounds)
    eyeLon: -122.4194,
  });
  t.after(() => h.layer.destroy(h.viewer));

  h.layer.enable(h.viewer);
  await new Promise((r) => setTimeout(r, 40));
  h.emitFrame('preRender');
  const midAlpha = h.layer.getStats().cityEffAlpha;
  assert.ok(
    midAlpha > 0 && midAlpha < 1,
    `expected smooth ease-in, got ${midAlpha}`,
  );
  await new Promise((r) => setTimeout(r, CITY_XFADE_EASE_MS + 20));
  h.emitFrame('preRender');
  assert.equal(h.citySet().show, true);
  assert.equal(h.layer.getStats().cityEffAlpha, 1);

  // Teleporting across the globe immediately hides retained SF city geometry.
  h.setTarget(35.6762, 139.6503, 35.35, 139.6503);
  h.emitFrame('preRender');
  assert.equal(h.citySet().show, false);
  assert.equal(h.layer.getStats().cityEffAlpha, 0);
});

test('progressive street-traffic trickle does not drop city arterials before detail is populated or fetch finishes', async (t) => {
  assert.equal(
    isDetailReadyForCityHandoff({
      _fetching: true,
      _dots: new Array(5),
      _heatLineCount: 2,
    }),
    false,
    'small mid-fetch trickle must hold city arterials',
  );
  assert.equal(
    isDetailReadyForCityHandoff({
      _fetching: true,
      _dots: new Array(CITY_DETAIL_HANDOFF_MIN_DOTS),
      _heatLineCount: 2,
    }),
    true,
    'populated mid-fetch detail enables handoff',
  );
  assert.equal(
    isDetailReadyForCityHandoff({
      _fetching: true,
      _dots: new Array(5),
      _heatLineCount: CITY_DETAIL_HANDOFF_MIN_HEAT_LINES,
    }),
    true,
    'populated mid-fetch heat lines enable handoff',
  );
  assert.equal(
    isDetailReadyForCityHandoff({
      _fetching: false,
      _dots: new Array(5),
      _heatLineCount: 2,
    }),
    true,
    'completed fetch hands off even in sparse towns',
  );

  let finishStreetFetch = null;
  const trickleRoad = {
    coordinates: [
      [-122.4194, 37.7749],
      [-122.4184, 37.7755],
    ],
    type: 'secondary',
    oneway: 1,
    directFlow: true,
    trafficLevel: 0.7,
    closure: false,
  };
  const h = makeHarness({
    altitude: 18_000,
    requestRoads: (_bounds, opts = {}) =>
      new Promise((resolve) => {
        // First streamed tile lands via onTile with only 1 short road (few dots)
        // while the remaining street tiles are still in flight.
        opts.onTile?.({ roads: [trickleRoad] });
        finishStreetFetch = () =>
          resolve({
            ok: true,
            status: 200,
            json: async () => ({ roads: [trickleRoad] }),
          });
      }),
  });
  t.after(() => h.layer.destroy(h.viewer));

  h.layer.enable(h.viewer);
  await new Promise((r) => setTimeout(r, CITY_XFADE_EASE_MS + 40));
  h.emitFrame('preRender');
  assert.equal(h.layer.getStats().cityEffAlpha, 1);

  // Descend into street altitude: the first 1-road streamed tile lands while
  // _fetching is still true. City arterials must stay at full opacity with zero gap.
  h.setAltitude(4_000);
  h.emitCamera('changed');
  await new Promise((r) => setTimeout(r, 420));
  h.emitFrame('preRender');
  assert.equal(h.layer.getStats().loading, true);
  assert.equal(
    h.layer.getStats().cityEffAlpha,
    1,
    'city arterials stay held at alpha=1 during partial trickle fetch',
  );
  assert.equal(h.layer.getStats().detailEffAlpha, 0);

  // Once the remaining tiles complete, the smooth handoff cross-fades to street.
  finishStreetFetch?.();
  await new Promise((r) => setTimeout(r, CITY_XFADE_EASE_MS + 80));
  h.emitFrame('preRender');
  assert.equal(h.layer.getStats().loading, false);
  assert.equal(h.layer.getStats().detailEffAlpha, 1);
  assert.equal(h.layer.getStats().cityEffAlpha, 0);
});
