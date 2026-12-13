import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBikeshareLayer } from './index.js';
import { createState } from './state.js';
import { createIngestion } from './ingestion.js';
import { createViewport } from './viewport.js';
import { createRendering } from './rendering.js';
import { createSelection } from './selection.js';
import { createQueries } from './queries.js';
import { createControls } from './controls.js';
import { createLifecycle } from './lifecycle.js';
import { CITY_BY_ID } from './registry.js';
import {
  AUTO_COLOR_OUTLINE,
  AUTO_MAX_STATIONS,
  AUTO_OUTLINE_WIDTH,
  AUTO_POINT_FADE_BY_DISTANCE,
  AUTO_POINT_SCALE_BY_DISTANCE,
  AUTO_POINT_SIZE_MAX,
  AUTO_POINT_SIZE_MIN,
  COLOR_GREEN,
  COLOR_MUTED,
  COLOR_NEUTRAL,
  COLOR_OUTLINE,
  COLOR_RED,
  COLOR_YELLOW,
  POINT_FADE_BY_DISTANCE,
  POINT_SCALE_BY_DISTANCE,
  POINT_SIZE_MAX,
  POINT_SIZE_MIN,
} from './policy.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';
import { until } from '../../testSupport/until.mjs';

globalThis.document ??= {
  addEventListener() {},
  removeEventListener() {},
};

const NYC_ID = 'nyc-citibike';
const BARCELONA_BICING_ID = 'barcelona-bicing';
const BARCELONA_AMBICI_ID = 'barcelona-ambici';
const ASPEN_ID = 'aspen-we-cycle';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Build a dense lat/lon grid of synthetic stations centered on `city`. */
function makeGridStations(cityId, rows, cols, spanDeg = 0.16) {
  const city = CITY_BY_ID.get(cityId);
  const info = [];
  const status = [];
  let idx = 0;
  for (let r = 0; r < rows; r++) {
    const lat =
      city.centerLat - spanDeg / 2 + (spanDeg * r) / Math.max(1, rows - 1);
    for (let c = 0; c < cols; c++) {
      const lon =
        city.centerLon - spanDeg / 2 + (spanDeg * c) / Math.max(1, cols - 1);
      const id = `${cityId}-s${idx}`;
      const capacity = 10 + (idx % 30);
      info.push({
        station_id: id,
        name: `Dock ${idx}`,
        lat,
        lon,
        capacity,
      });
      status.push({
        station_id: id,
        num_bikes_available: Math.floor(capacity * 0.8),
        num_docks_available: capacity - Math.floor(capacity * 0.8),
        is_installed: true,
        is_renting: true,
        is_returning: true,
      });
      idx += 1;
    }
  }
  return { info, status };
}

function makeHarness({
  initialCamera = { lat: 40.7484, lon: -73.9967, height: 25_000 },
  viewRect = null,
  cityFixtures = {},
  terrain = null,
  exposeState = false,
} = {}) {
  const owners = new Map();
  const overlays = new Map();
  const renders = [];
  let panelInvalidations = 0;

  const services = {
    render: {
      governorRequestRender: (reason) => renders.push(reason),
    },
    overlays: {
      setOverlayEntries: (id, entries) => overlays.set(id, entries),
      setOverlaySourceVisible: () => {},
      clearOverlaySource: (id) => overlays.delete(id),
    },
    sprites: {
      spriteDrawOrder: () => 0,
    },
    picking: {
      registerPickOwner: (id, fn) => owners.set(id, fn),
      unregisterPickOwner: (id) => owners.delete(id),
    },
    ...(terrain ? { terrain } : {}),
  };

  const requests = [];
  const gates = new Map();
  const ignoreAbort = new Set();

  const cityOfUrl = (url) => {
    for (const [id, city] of CITY_BY_ID) {
      if (url === city.stationInformationUrl) return { id, kind: 'info' };
      if (url === city.stationStatusUrl) return { id, kind: 'status' };
    }
    throw new Error(`unexpected GBFS url ${url}`);
  };

  const source = {
    requests,
    gates,
    ignoreAbort,
    fixtures: { ...cityFixtures },
    async getStations(url, { signal } = {}) {
      const { id, kind } = cityOfUrl(url);
      const req = { id, kind, signal, aborted: false };
      signal?.addEventListener('abort', () => {
        req.aborted = true;
      });
      requests.push(req);

      const gateKey = `${id}:${kind}`;
      const gate = gates.get(gateKey);
      if (gate) {
        await new Promise((resolve, reject) => {
          gate.promise.then(resolve, reject);
          if (!ignoreAbort.has(gateKey)) {
            signal?.addEventListener('abort', () =>
              reject(
                Object.assign(new Error('aborted'), { name: 'AbortError' }),
              ),
            );
          }
        });
      } else {
        await null;
      }

      if (!ignoreAbort.has(gateKey)) signal?.throwIfAborted();

      const fixture = source.fixtures[id];
      if (fixture) {
        return {
          data: {
            stations: kind === 'info' ? fixture.info : fixture.status,
          },
        };
      }
      const city = CITY_BY_ID.get(id);
      if (kind === 'info') {
        return {
          data: {
            stations: [
              {
                station_id: `${id}-1`,
                name: `${city.city} Central`,
                lat: city.centerLat,
                lon: city.centerLon,
                capacity: 20,
              },
            ],
          },
        };
      }
      return {
        data: {
          stations: [
            {
              station_id: `${id}-1`,
              num_bikes_available: 16,
              num_docks_available: 4,
              is_installed: true,
              is_renting: true,
              is_returning: true,
            },
          ],
        },
      };
    },
  };

  const camera = { ...initialCamera };
  let currentRect = viewRect;
  let cameraChangedCb = null;
  const viewer = { scene: { pick: () => undefined, canvas: {} } };
  const { draw } = bindFakeDraw(viewer, {
    camera: {
      pose: () => ({ ...camera }),
      viewRectangle: () => (currentRect ? { ...currentRect } : null),
      on: (_event, cb) => {
        cameraChangedCb = cb;
        return () => {
          cameraChangedCb = null;
        };
      },
      flyTo: () => {},
    },
  });
  fakeInput(viewer);

  let state = null;
  let layer;
  if (exposeState) {
    state = createState();
    const parts = {};
    const context = { state, services, parts, source };
    parts.ingestion = createIngestion(context);
    parts.viewport = createViewport(context);
    parts.rendering = createRendering(context);
    parts.selection = createSelection(context);
    parts.queries = createQueries(context);
    parts.controls = createControls(context);
    parts.lifecycle = createLifecycle(context);
    layer = Object.assign(
      {},
      parts.controls.methods,
      parts.lifecycle.methods,
      parts.ingestion.methods,
      {
        createBikeshareSelectedOverlayEntry:
          parts.selection.createBikeshareSelectedOverlayEntry,
        selectById: parts.selection.selectById,
        isSelected: parts.selection.isSelected,
        clearSelection: parts.selection._clearSelection,
      },
    );
  } else {
    layer = createBikeshareLayer({ services, source });
  }
  layer.init(viewer, {
    panel: {
      invalidate() {
        panelInvalidations += 1;
      },
    },
  });

  const findSet = (suffix) =>
    [...draw.sets.values()].find(
      (set) => !set.disposed && set.spec.id.endsWith(suffix),
    );

  const settleCameraMove = async () => {
    // Trigger the real debounced camera handler and wait for it to finish.
    // Tests that want immediate execution use `triggerCameraNow()`.
    cameraChangedCb?.();
    await new Promise((r) => setTimeout(r, 380));
  };

  return {
    layer,
    state,
    viewer,
    source,
    owners,
    overlays,
    renders,
    get panelInvalidations() {
      return panelInvalidations;
    },
    stationSet: () => findSet(':stations'),
    selectedSet: () => findSet(':selected'),
    coverageSet: () => findSet(':coverage'),
    async enable() {
      layer.enable(viewer);
      // Let proximity check and fetches settle.
      await new Promise((r) => setTimeout(r, 10));
    },
    setCamera(next, rect = currentRect) {
      Object.assign(camera, next);
      currentRect = rect;
    },
    setViewRect(rect) {
      currentRect = rect;
    },
    settleCameraMove,
  };
}

/**
 * The point shader applies `pow(clamp(t, 0, 1), 0.2)` to squared distances
 * for both opacity and size.
 */
function pointDistanceFactor(curve, distanceM) {
  const nearSq = curve.near * curve.near;
  const farSq = curve.far * curve.far;
  const distSq = distanceM * distanceM;
  const raw =
    farSq === nearSq
      ? distSq >= farSq
        ? 1
        : 0
      : (distSq - nearSq) / (farSq - nearSq);
  const t = Math.pow(Math.max(0, Math.min(1, raw)), 0.2);
  return curve.nearValue + t * (curve.farValue - curve.nearValue);
}

test('setAutoManaged is idempotent before enable and while enabled', async () => {
  const h = makeHarness({
    initialCamera: { lat: 41.387, lon: 2.17, height: 20_000 },
  });

  // Repeated calls before enable are safe no-ops.
  h.layer.setAutoManaged(true);
  h.layer.setAutoManaged(true);
  assert.equal(h.source.requests.length, 0);

  await h.enable();
  const reqsAfterEnable = h.source.requests.length;
  const rendersAfterEnable = h.renders.length;

  // Repeat true while already auto-managed does nothing.
  h.layer.setAutoManaged(true);
  h.layer.setAutoManaged(true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.source.requests.length, reqsAfterEnable);
  assert.equal(h.renders.length, rendersAfterEnable);

  // Repeat false after release does nothing.
  h.layer.setAutoManaged(false);
  const rendersAfterFalse = h.renders.length;
  h.layer.setAutoManaged(false);
  assert.equal(h.renders.length, rendersAfterFalse);

  h.layer.destroy();
});

test('automatic mode loads only the nearest eligible city within min(loadRadiusKm, 60km) with exit slack and switch hysteresis', async () => {
  const nyc = CITY_BY_ID.get(NYC_ID);
  // Start 55 km north of NYC (inside min(140, 60) = 60 km enter radius).
  const h = makeHarness({
    initialCamera: {
      lat: nyc.centerLat + 55 / 111.32,
      lon: nyc.centerLon,
      height: 25_000,
    },
  });
  h.layer.setAutoManaged(true);
  await h.enable();
  assert.equal(h.layer.getStats().count, 1, 'NYC activates at 55 km');

  // Pan to 68 km north: outside 60 km enter radius, inside 60 + 15 = 75 km exit slack.
  h.setCamera({ lat: nyc.centerLat + 68 / 111.32, lon: nyc.centerLon });
  await h.settleCameraMove();
  assert.equal(
    h.layer.getStats().count,
    1,
    'active auto city stays loaded inside exit slack',
  );

  // Pan to 78 km north: beyond exit slack -> deactivates.
  h.setCamera({ lat: nyc.centerLat + 78 / 111.32, lon: nyc.centerLon });
  await h.settleCameraMove();
  assert.equal(h.layer.getStats().count, 0, 'deactivates past exit slack');

  // Pan back to 68 km: still outside strict 60 km enter radius -> stays off.
  h.setCamera({ lat: nyc.centerLat + 68 / 111.32, lon: nyc.centerLon });
  await h.settleCameraMove();
  assert.equal(
    h.layer.getStats().count,
    0,
    'does not re-enter until inside strict 60 km radius',
  );

  // Move to Barcelona Bicing center (8.2 km from AMBici).
  const bicing = CITY_BY_ID.get(BARCELONA_BICING_ID);
  const ambici = CITY_BY_ID.get(BARCELONA_AMBICI_ID);
  h.setCamera({ lat: bicing.centerLat, lon: bicing.centerLon, height: 20_000 });
  await h.settleCameraMove();
  const loadedCities1 = new Set(h.layer.getAnalystRecords().map((r) => r.city));
  assert.deepEqual(
    [...loadedCities1],
    [BARCELONA_BICING_ID],
    'auto loads only nearest Barcelona system',
  );

  // Pan slightly past midpoint toward AMBici (closer to AMBici by ~1 km < 5 km hysteresis).
  const nearMidLat =
    bicing.centerLat + (ambici.centerLat - bicing.centerLat) * 0.56;
  const nearMidLon =
    bicing.centerLon + (ambici.centerLon - bicing.centerLon) * 0.56;
  h.setCamera({ lat: nearMidLat, lon: nearMidLon });
  await h.settleCameraMove();
  const loadedCities2 = new Set(h.layer.getAnalystRecords().map((r) => r.city));
  assert.deepEqual(
    [...loadedCities2],
    [BARCELONA_BICING_ID],
    'hysteresis prevents churning to AMBici near the midpoint',
  );

  // Pan directly over AMBici center (~8.2 km closer to AMBici > 5 km hysteresis).
  h.setCamera({ lat: ambici.centerLat, lon: ambici.centerLon });
  await h.settleCameraMove();
  const loadedCities3 = new Set(h.layer.getAnalystRecords().map((r) => r.city));
  assert.deepEqual(
    [...loadedCities3],
    [BARCELONA_AMBICI_ID],
    'switches cleanly once AMBici is decisively closer',
  );

  h.layer.destroy();
});

test('automatic mode never shows worldwide coverage markers on enable, pullback, or non-promoting release', async () => {
  const bicing = CITY_BY_ID.get(BARCELONA_BICING_ID);
  const h = makeHarness({
    initialCamera: {
      lat: bicing.centerLat,
      lon: bicing.centerLon,
      height: 200_000,
    },
  });

  // Enable while high in auto mode: no coverage markers, not pick-owned.
  h.layer.setAutoManaged(true);
  await h.enable();
  assert.equal(h.coverageSet().show, false);
  assert.equal(h.owners.get('bikeshare')(`city:${BARCELONA_BICING_ID}`), false);

  // Descend into city -> stations appear, coverage still hidden.
  h.setCamera({ height: 20_000 });
  await h.settleCameraMove();
  assert.equal(h.layer.getStats().count, 1);
  assert.equal(h.coverageSet().show, false);

  // Pull back above altitude gate while auto-managed -> stations drop, coverage stays hidden!
  h.setCamera({ height: 200_000 });
  await h.settleCameraMove();
  assert.equal(h.layer.getStats().count, 0);
  assert.equal(
    h.coverageSet().show,
    false,
    'pullback in auto mode must never flash worldwide coverage markers',
  );

  // Non-promoting setAutoManaged(false) while high must not flash coverage markers.
  h.layer.setAutoManaged(false);
  assert.equal(h.coverageSet().show, false);

  // Re-enter auto, then promote explicitly while high -> manual coverage markers appear.
  h.layer.setAutoManaged(true);
  h.layer.setAutoManaged(false, { promote: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    h.coverageSet().show,
    true,
    'explicit promotion restores manual worldwide coverage markers above gate',
  );
  assert.equal(h.owners.get('bikeshare')(`city:${BARCELONA_BICING_ID}`), true);

  // Demoting back to auto while high immediately hides coverage markers.
  h.layer.setAutoManaged(true);
  assert.equal(h.coverageSet().show, false);
  assert.equal(h.owners.get('bikeshare')(`city:${BARCELONA_BICING_ID}`), false);

  h.layer.destroy();
});

test('automatic desktop and constrained caps bound drawn and retained stations with a well-dispersed panning-aware subset', async () => {
  const nyc = CITY_BY_ID.get(NYC_ID);
  const nycGrid = makeGridStations(NYC_ID, 25, 24, 0.2); // 600 stations across 0.2 deg
  const aspenFixture = makeGridStations(ASPEN_ID, 3, 4, 0.02); // 12 stations (sparse)

  const h = makeHarness({
    initialCamera: { lat: nyc.centerLat, lon: nyc.centerLon, height: 38_000 },
    cityFixtures: {
      [NYC_ID]: nycGrid,
      [ASPEN_ID]: aspenFixture,
    },
  });

  h.layer.setAutoManaged(true);
  await h.enable();

  // Desktop auto cap = 256 for both drawn and retained stations.
  assert.equal(h.stationSet().items.size, AUTO_MAX_STATIONS);
  assert.equal(h.layer.getStats().count, AUTO_MAX_STATIONS);
  assert.equal(h.layer.getAnalystRecords().length, AUTO_MAX_STATIONS);

  // Well-dispersed: all 4 geographic quadrants around NYC center are well represented.
  const desktopRecords = h.layer.getAnalystRecords();
  const quadrants = { nw: 0, ne: 0, sw: 0, se: 0 };
  for (const r of desktopRecords) {
    const q = `${r.lat >= nyc.centerLat ? 'n' : 's'}${r.lon >= nyc.centerLon ? 'e' : 'w'}`;
    quadrants[q] += 1;
  }
  for (const [q, count] of Object.entries(quadrants)) {
    assert.ok(
      count >= 40,
      `quadrant ${q} should be well represented (got ${count})`,
    );
  }

  // Runtime constrained cap (96) tightens drawn & retained immediately with zero extra network fetches.
  const reqsBeforeCap = h.source.requests.length;
  h.layer.setVolumeCap({ maxStations: 96 });
  assert.equal(h.stationSet().items.size, 96);
  assert.equal(h.layer.getStats().count, 96);
  assert.equal(h.layer.getAnalystRecords().length, 96);
  assert.equal(h.source.requests.length, reqsBeforeCap);

  // Panning-aware when zoomed into a dense city: zoom to SW corner, then pan to NE corner.
  const swRect = {
    south: nyc.centerLat - 0.1,
    north: nyc.centerLat - 0.03,
    west: nyc.centerLon - 0.1,
    east: nyc.centerLon - 0.03,
  };
  h.setCamera(
    { lat: nyc.centerLat - 0.065, lon: nyc.centerLon - 0.065, height: 4_000 },
    swRect,
  );
  await h.settleCameraMove();
  const swRecords = h.layer.getAnalystRecords();
  assert.equal(swRecords.length, 96);
  const swAvgLat =
    swRecords.reduce((sum, r) => sum + r.lat, 0) / swRecords.length;
  const swAvgLon =
    swRecords.reduce((sum, r) => sum + r.lon, 0) / swRecords.length;

  const neRect = {
    south: nyc.centerLat + 0.03,
    north: nyc.centerLat + 0.1,
    west: nyc.centerLon + 0.03,
    east: nyc.centerLon + 0.1,
  };
  const infoReqsBeforePan = h.source.requests.filter(
    (r) => r.kind === 'info',
  ).length;
  h.setCamera(
    { lat: nyc.centerLat + 0.065, lon: nyc.centerLon + 0.065, height: 4_000 },
    neRect,
  );
  await h.settleCameraMove();
  const neRecords = h.layer.getAnalystRecords();
  assert.equal(neRecords.length, 96);
  const neAvgLat =
    neRecords.reduce((sum, r) => sum + r.lat, 0) / neRecords.length;
  const neAvgLon =
    neRecords.reduce((sum, r) => sum + r.lon, 0) / neRecords.length;

  assert.ok(
    neAvgLat > swAvgLat + 0.06 && neAvgLon > swAvgLon + 0.06,
    'panning shifts the capped subset into the newly viewed neighborhood',
  );
  assert.equal(
    h.source.requests.filter((r) => r.kind === 'info').length,
    infoReqsBeforePan,
    'panning inside the active city performs no extra station_information fetches',
  );

  // Sparse city (12 stations <= 96 cap) keeps every station.
  const aspen = CITY_BY_ID.get(ASPEN_ID);
  h.setCamera(
    { lat: aspen.centerLat, lon: aspen.centerLon, height: 15_000 },
    null,
  );
  await h.settleCameraMove();
  assert.equal(h.stationSet().items.size, 12);
  assert.equal(h.layer.getStats().count, 12);

  h.layer.destroy();
});

test('automatic presentation preserves 35-45 km legibility, contrast, and offline/unknown status distinction', async () => {
  const nyc = CITY_BY_ID.get(NYC_ID);
  const fixture = {
    info: [
      {
        station_id: 's-green',
        name: 'High Bikes',
        lat: nyc.centerLat,
        lon: nyc.centerLon,
        capacity: 40,
      },
      {
        station_id: 's-yellow',
        name: 'Mid Bikes',
        lat: nyc.centerLat + 0.005,
        lon: nyc.centerLon,
        capacity: 20,
      },
      {
        station_id: 's-red',
        name: 'Low Bikes',
        lat: nyc.centerLat + 0.01,
        lon: nyc.centerLon,
        capacity: 20,
      },
      {
        station_id: 's-offline',
        name: 'Offline Dock',
        lat: nyc.centerLat + 0.015,
        lon: nyc.centerLon,
        capacity: 20,
      },
      {
        station_id: 's-unknown-missing',
        name: 'No Status Row',
        lat: nyc.centerLat + 0.02,
        lon: nyc.centerLon,
        capacity: 20,
      },
      {
        station_id: 's-unknown-counts',
        name: 'Null Counts',
        lat: nyc.centerLat + 0.025,
        lon: nyc.centerLon,
        capacity: 20,
      },
    ],
    status: [
      {
        station_id: 's-green',
        num_bikes_available: 32,
        num_docks_available: 8,
        is_installed: true,
        is_renting: true,
        is_returning: true,
      },
      {
        station_id: 's-yellow',
        num_bikes_available: 9,
        num_docks_available: 11,
        is_installed: true,
        is_renting: true,
        is_returning: true,
      },
      {
        station_id: 's-red',
        num_bikes_available: 2,
        num_docks_available: 18,
        is_installed: true,
        is_renting: true,
        is_returning: true,
      },
      {
        station_id: 's-offline',
        num_bikes_available: 10,
        num_docks_available: 10,
        is_installed: true,
        is_renting: false,
        is_returning: true,
      },
      {
        station_id: 's-unknown-counts',
        is_installed: true,
        is_renting: true,
        is_returning: true,
      },
    ],
  };

  const h = makeHarness({
    initialCamera: { lat: nyc.centerLat, lon: nyc.centerLon, height: 40_000 },
    cityFixtures: { [NYC_ID]: fixture },
  });

  h.layer.setAutoManaged(true);
  await h.enable();

  const items = h.stationSet().items;
  const green = items.get(`${NYC_ID}:s-green`);
  const yellow = items.get(`${NYC_ID}:s-yellow`);
  const red = items.get(`${NYC_ID}:s-red`);
  const offline = items.get(`${NYC_ID}:s-offline`);
  const unknownMissing = items.get(`${NYC_ID}:s-unknown-missing`);
  const unknownCounts = items.get(`${NYC_ID}:s-unknown-counts`);

  // Availability colors & offline/unknown distinction preserved without inventing data.
  assert.deepEqual(green.color, COLOR_GREEN);
  assert.deepEqual(yellow.color, COLOR_YELLOW);
  assert.deepEqual(red.color, COLOR_RED);
  assert.deepEqual(offline.color, COLOR_MUTED);
  assert.deepEqual(unknownMissing.color, COLOR_NEUTRAL);
  assert.deepEqual(unknownCounts.color, COLOR_NEUTRAL);

  const recordsById = new Map(
    h.layer.getAnalystRecords().map((r) => [r.id, r]),
  );
  assert.equal(
    recordsById.get(`${NYC_ID}:s-unknown-missing`).bikesAvailable,
    null,
  );
  assert.equal(
    recordsById.get(`${NYC_ID}:s-unknown-counts`).bikesAvailable,
    null,
  );
  assert.equal(recordsById.get(`${NYC_ID}:s-offline`).renting, false);

  // Auto presentation: compact size, stronger dark rim, legible fade at 35-45 km.
  assert.ok(
    green.pixelSize >= AUTO_POINT_SIZE_MIN &&
      green.pixelSize <= AUTO_POINT_SIZE_MAX,
  );
  assert.deepEqual(green.outlineColor, AUTO_COLOR_OUTLINE);
  assert.equal(green.outlineWidth, AUTO_OUTLINE_WIDTH);
  assert.deepEqual(green.scaleByDistance, AUTO_POINT_SCALE_BY_DISTANCE);
  assert.deepEqual(green.fadeByDistance, AUTO_POINT_FADE_BY_DISTANCE);

  // A 35–65 km curve under the point shader
  // collapses to ~0.21 at 45 km under squared distance + pow(t, 0.2).
  const legacyTooEarlyFade = pointDistanceFactor(
    { near: 35_000, nearValue: 0.92, far: 65_000, farValue: 0.0 },
    45_000,
  );
  assert.ok(
    Math.abs(legacyTooEarlyFade - 0.2137) < 0.005,
    `expected real shader math to reproduce ~0.21 at 45 km for near=35km (got ${legacyTooEarlyFade})`,
  );

  // Across the entire nominal City band (8–45 km) and 48 km activation enter,
  // auto fade holds >= 0.65 (and effective fill alpha >= 0.65) under the real shader.
  for (const distM of [8_000, 20_000, 35_000, 40_000, 45_000, 48_000]) {
    const autoFade = pointDistanceFactor(green.fadeByDistance, distM);
    const effectiveAlpha = green.color[3] * autoFade;
    assert.ok(
      autoFade >= 0.65,
      `auto fade at ${distM / 1000} km should stay >= 0.65 under real shader (got ${autoFade})`,
    );
    assert.ok(
      effectiveAlpha >= 0.65,
      `effective alpha at ${distM / 1000} km should stay >= 0.65 (got ${effectiveAlpha})`,
    );
  }
  for (const distM of [35_000, 40_000, 45_000]) {
    const autoFade = pointDistanceFactor(green.fadeByDistance, distM);
    const manualFade = pointDistanceFactor(POINT_FADE_BY_DISTANCE, distM);
    assert.ok(
      autoFade > manualFade * 5,
      `auto fade at ${distM / 1000} km (${autoFade.toFixed(2)}) improves sharply over manual (${manualFade.toFixed(2)})`,
    );
  }
  // Smooth pullback fade above activation threshold reaches zero at far.
  const pullbackFade = pointDistanceFactor(green.fadeByDistance, 52_000);
  assert.ok(
    pullbackFade > 0.1 && pullbackFade < 0.5,
    `pullback at 52 km should be mid-fade (got ${pullbackFade})`,
  );
  assert.equal(
    pointDistanceFactor(green.fadeByDistance, green.fadeByDistance.far),
    0,
  );

  // Promoting to manual restores exact manual styling.
  h.layer.setAutoManaged(false, { promote: true });
  await new Promise((r) => setTimeout(r, 10));
  const manualGreen = h.stationSet().items.get(`${NYC_ID}:s-green`);
  assert.ok(
    manualGreen.pixelSize > AUTO_POINT_SIZE_MAX &&
      manualGreen.pixelSize <= POINT_SIZE_MAX &&
      manualGreen.pixelSize >= POINT_SIZE_MIN,
  );
  assert.deepEqual(manualGreen.outlineColor, COLOR_OUTLINE);
  assert.equal(manualGreen.outlineWidth, 1);
  assert.deepEqual(manualGreen.scaleByDistance, POINT_SCALE_BY_DISTANCE);
  assert.deepEqual(manualGreen.fadeByDistance, POINT_FADE_BY_DISTANCE);

  h.layer.destroy();
});

test('selected station is preserved across panning, runtime cap switches, and lock/unlock transitions', async () => {
  const nyc = CITY_BY_ID.get(NYC_ID);
  const nycGrid = makeGridStations(NYC_ID, 20, 20, 0.2); // 400 stations
  const h = makeHarness({
    initialCamera: { lat: nyc.centerLat, lon: nyc.centerLon, height: 25_000 },
    cityFixtures: { [NYC_ID]: nycGrid },
  });

  h.layer.setAutoManaged(true);
  await h.enable();

  // Select a station from the currently rendered subset.
  const pickedKey = h.layer.getAnalystRecords()[10].id;
  assert.equal(h.layer.selectById(pickedKey), true);
  assert.equal(h.layer.isSelected(pickedKey), true);
  assert.equal(h.selectedSet().items.size, 1);
  assert.equal(h.stationSet().items.get(pickedKey).show, false);

  // Tighten cap dramatically (256 -> 96 -> 24): selected station stays retained & selected.
  h.layer.setVolumeCap({ maxStations: 96 });
  assert.equal(h.layer.isSelected(pickedKey), true);
  assert.equal(h.stationSet().items.has(pickedKey), true);
  assert.equal(h.stationSet().items.get(pickedKey).show, false);

  h.layer.setVolumeCap({ maxStations: 24 });
  assert.equal(h.stationSet().items.size, 24);
  assert.equal(h.layer.isSelected(pickedKey), true);
  assert.equal(h.stationSet().items.has(pickedKey), true);

  // Pan to the far corner of NYC: selected station is still preserved while NYC stays active.
  h.setCamera(
    { lat: nyc.centerLat + 0.09, lon: nyc.centerLon + 0.09, height: 3_000 },
    {
      south: nyc.centerLat + 0.07,
      north: nyc.centerLat + 0.11,
      west: nyc.centerLon + 0.07,
      east: nyc.centerLon + 0.11,
    },
  );
  await h.settleCameraMove();
  assert.equal(h.layer.isSelected(pickedKey), true);
  assert.equal(h.stationSet().items.has(pickedKey), true);

  // Lock/promote to manual (uncap), then unlock back to auto constrained: selection survives both.
  h.layer.setAutoManaged(false, { promote: true });
  h.layer.setVolumeCap(null);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.stationSet().items.size, 400);
  assert.equal(h.layer.isSelected(pickedKey), true);

  h.layer.setAutoManaged(true);
  h.layer.setVolumeCap({ maxStations: 96 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.stationSet().items.size, 96);
  assert.equal(h.layer.isSelected(pickedKey), true);
  assert.equal(h.selectedSet().items.size, 1);

  // Disable clears selection cleanly.
  h.layer.disable();
  assert.equal(h.layer.isSelected(pickedKey), false);
  assert.equal(h.selectedSet().items.size, 0);

  h.layer.destroy();
});

test('promotion, controller lock/unlock, and mid-flight cap switches preserve full manual behavior', async () => {
  const bicing = CITY_BY_ID.get(BARCELONA_BICING_ID);
  const bicingGrid = makeGridStations(BARCELONA_BICING_ID, 20, 20, 0.08); // 400
  const ambiciGrid = makeGridStations(BARCELONA_AMBICI_ID, 10, 15, 0.1); // 150

  const h = makeHarness({
    initialCamera: {
      lat: bicing.centerLat,
      lon: bicing.centerLon,
      height: 20_000,
    },
    cityFixtures: {
      [BARCELONA_BICING_ID]: bicingGrid,
      [BARCELONA_AMBICI_ID]: ambiciGrid,
    },
  });

  // Gate Bicing info to test mid-flight cap switch before arrival.
  const infoGate = deferred();
  h.source.gates.set(`${BARCELONA_BICING_ID}:info`, infoGate);

  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await until(() =>
    h.source.requests.some((r) => r.id === BARCELONA_BICING_ID),
  );

  // Switch cap to 96 while initial load is still in flight.
  h.layer.setVolumeCap({ maxStations: 96 });
  infoGate.resolve();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(
    h.stationSet().items.size,
    96,
    'mid-flight cap applies on arrival',
  );
  assert.deepEqual(
    [...new Set(h.layer.getAnalystRecords().map((r) => r.city))],
    [BARCELONA_BICING_ID],
  );

  // Controller lock/promote: setAutoManaged(false, { promote: true }) followed by setVolumeCap(null).
  h.layer.setAutoManaged(false, { promote: true });
  h.layer.setVolumeCap(null);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(
    h.stationSet().items.size,
    550,
    'promotion restores all manual cities and uncapped stations',
  );
  assert.deepEqual(
    [...new Set(h.layer.getAnalystRecords().map((r) => r.city))].sort(),
    [BARCELONA_AMBICI_ID, BARCELONA_BICING_ID],
  );

  // Controller unlock back to auto constrained: drops secondary city and caps back to 96.
  h.layer.setAutoManaged(true);
  h.layer.setVolumeCap({ maxStations: 96 });
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(h.stationSet().items.size, 96);
  assert.deepEqual(
    [...new Set(h.layer.getAnalystRecords().map((r) => r.city))],
    [BARCELONA_BICING_ID],
  );

  h.layer.destroy();
});

test('teardown cancels in-flight fetches, prevents stale data across re-enable, and releaseMemory reclaims caches while disabled', async () => {
  const nyc = CITY_BY_ID.get(NYC_ID);
  const h = makeHarness({
    initialCamera: { lat: nyc.centerLat, lon: nyc.centerLon, height: 20_000 },
  });

  // 1. Mid-flight info request is aborted on disable() and a late resolution writes nothing.
  const infoGate = deferred();
  h.source.gates.set(`${NYC_ID}:info`, infoGate);
  h.source.ignoreAbort.add(`${NYC_ID}:info`);

  h.layer.setAutoManaged(true);
  h.layer.enable(h.viewer);
  await until(() => h.source.requests.length === 1);
  const firstReq = h.source.requests[0];
  assert.equal(firstReq.aborted, false);

  h.layer.disable();
  assert.equal(firstReq.aborted, true, 'disable aborts in-flight info signal');

  // Even if the transport ignores abort and resolves late, nothing is drawn or cached.
  infoGate.resolve();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(h.stationSet().items.size, 0);
  assert.equal(h.layer.getStats().count, 0);

  // Clean up gates for normal load.
  h.source.gates.clear();
  h.source.ignoreAbort.clear();

  // 2. Load normally (bikesAvailable = 16, green), then disable and re-enable with status gated:
  //    must NOT flash stale availability counts/color from before teardown.
  await h.enable();
  assert.equal(
    h.stationSet().items.get(`${NYC_ID}:${NYC_ID}-1`).color,
    COLOR_GREEN,
  );
  assert.equal(h.layer.getAnalystRecords()[0].bikesAvailable, 16);

  // releaseMemory refuses while enabled.
  assert.equal(h.layer.releaseMemory(), false);

  h.layer.disable();

  const statusGate = deferred();
  h.source.gates.set(`${NYC_ID}:status`, statusGate);
  h.layer.enable(h.viewer);
  await until(() => h.stationSet().items.size === 1);

  // Before fresh status arrives, station must show unknown/neutral, NOT stale green/16.
  const dotWhilePending = h.stationSet().items.get(`${NYC_ID}:${NYC_ID}-1`);
  assert.deepEqual(
    dotWhilePending.color,
    COLOR_NEUTRAL,
    're-enable after teardown must not paint stale availability before fresh status arrives',
  );
  assert.equal(h.layer.getAnalystRecords()[0].bikesAvailable, null);

  // Aborting in-flight status on disable cancels its AbortSignal.
  const statusReq = h.source.requests.findLast((r) => r.kind === 'status');
  h.layer.disable();
  assert.equal(
    statusReq.aborted,
    true,
    'disable aborts in-flight status signal',
  );
  statusGate.resolve();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.stationSet().items.size, 0);

  // 3. releaseMemory while disabled clears cached station info so next enable re-fetches.
  h.source.gates.clear();
  assert.equal(h.layer.releaseMemory(), true);
  const infoCountBefore = h.source.requests.filter(
    (r) => r.kind === 'info',
  ).length;
  await h.enable();
  const infoCountAfter = h.source.requests.filter(
    (r) => r.kind === 'info',
  ).length;
  assert.equal(
    infoCountAfter,
    infoCountBefore + 1,
    'releaseMemory cleared station info cache so next enable fetches fresh info',
  );

  h.layer.destroy();
});

test('automatic mode bounds _stationInfoCache to active city metadata across city switches, pullback, demotion, and retirement', async () => {
  const nyc = CITY_BY_ID.get(NYC_ID);
  const bicing = CITY_BY_ID.get(BARCELONA_BICING_ID);
  const ambici = CITY_BY_ID.get(BARCELONA_AMBICI_ID);
  const aspen = CITY_BY_ID.get(ASPEN_ID);

  const h = makeHarness({
    initialCamera: { lat: nyc.centerLat, lon: nyc.centerLon, height: 20_000 },
    cityFixtures: {
      [NYC_ID]: makeGridStations(NYC_ID, 20, 20, 0.2), // 400 stations
      [BARCELONA_BICING_ID]: makeGridStations(BARCELONA_BICING_ID, 15, 15, 0.1),
      [BARCELONA_AMBICI_ID]: makeGridStations(BARCELONA_AMBICI_ID, 10, 10, 0.1),
      [ASPEN_ID]: makeGridStations(ASPEN_ID, 3, 4, 0.02),
    },
    exposeState: true,
  });

  h.layer.setAutoManaged(true);
  await h.enable();
  assert.deepEqual([...h.state._stationInfoCache.keys()], [NYC_ID]);

  // Panning within NYC retains NYC metadata with zero extra info requests.
  const nycInfoBeforePan = h.source.requests.filter(
    (r) => r.id === NYC_ID && r.kind === 'info',
  ).length;
  h.setCamera({ lat: nyc.centerLat + 0.04, lon: nyc.centerLon + 0.04 });
  await h.settleCameraMove();
  assert.deepEqual([...h.state._stationInfoCache.keys()], [NYC_ID]);
  assert.equal(
    h.source.requests.filter((r) => r.id === NYC_ID && r.kind === 'info')
      .length,
    nycInfoBeforePan,
  );

  // Flying NYC -> Barcelona Bicing -> AMBici -> Aspen evicts every inactive city map.
  h.setCamera({ lat: bicing.centerLat, lon: bicing.centerLon });
  await h.settleCameraMove();
  assert.deepEqual(
    [...h.state._stationInfoCache.keys()],
    [BARCELONA_BICING_ID],
  );

  h.setCamera({ lat: ambici.centerLat, lon: ambici.centerLon });
  await h.settleCameraMove();
  assert.deepEqual(
    [...h.state._stationInfoCache.keys()],
    [BARCELONA_AMBICI_ID],
  );

  h.setCamera({ lat: aspen.centerLat, lon: aspen.centerLon });
  await h.settleCameraMove();
  assert.deepEqual([...h.state._stationInfoCache.keys()], [ASPEN_ID]);

  // Pulling back above altitude gate clears active city metadata.
  h.setCamera({ height: 200_000 });
  await h.settleCameraMove();
  assert.equal(h.state._stationInfoCache.size, 0);

  // Returning to NYC re-fetches station_information (evicted earlier).
  h.setCamera({ lat: nyc.centerLat, lon: nyc.centerLon, height: 20_000 });
  await h.settleCameraMove();
  assert.deepEqual([...h.state._stationInfoCache.keys()], [NYC_ID]);
  assert.equal(
    h.source.requests.filter((r) => r.id === NYC_ID && r.kind === 'info')
      .length,
    nycInfoBeforePan + 1,
    'evicted city must re-fetch station info when re-entered',
  );

  // Unpromoted retirement + disable clears cached metadata even without releaseMemory().
  h.layer.setAutoManaged(false);
  h.layer.setVolumeCap(null);
  h.layer.disable();
  assert.equal(h.state._stationInfoCache.size, 0);

  // Manual mode loads both Barcelona systems and keeps them across disable until releaseMemory();
  // demoting back to automatic mode prunes inactive city metadata immediately.
  h.setCamera({ lat: bicing.centerLat, lon: bicing.centerLon, height: 20_000 });
  await h.enable();
  assert.deepEqual([...h.state._stationInfoCache.keys()].sort(), [
    BARCELONA_AMBICI_ID,
    BARCELONA_BICING_ID,
  ]);

  h.layer.setAutoManaged(true);
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(
    [...h.state._stationInfoCache.keys()],
    [BARCELONA_BICING_ID],
    'demoting manual -> auto immediately prunes inactive city metadata',
  );

  // Manual mode disable retains cache until explicit releaseMemory().
  h.layer.setAutoManaged(false, { promote: true });
  await new Promise((r) => setTimeout(r, 15));
  h.layer.disable();
  assert.equal(h.state._stationInfoCache.size, 2);
  assert.equal(h.layer.releaseMemory(), true);
  assert.equal(h.state._stationInfoCache.size, 0);

  h.layer.destroy();
});

test('status refresh uses runtime identity: same-city pan succeeds while rapid departure/re-entry rejects stale responses and errors', async () => {
  const nyc = CITY_BY_ID.get(NYC_ID);
  const fixture = makeGridStations(NYC_ID, 20, 20, 0.2); // 400 stations
  const h = makeHarness({
    initialCamera: { lat: nyc.centerLat, lon: nyc.centerLon, height: 20_000 },
    cityFixtures: { [NYC_ID]: fixture },
    exposeState: true,
  });

  h.layer.setAutoManaged(true);
  h.layer.setVolumeCap({ maxStations: 64 });
  await h.enable();

  const initialRuntime = h.state._cityRuntime.get(NYC_ID);
  assert.ok(initialRuntime);
  const initialKey = h.layer.getAnalystRecords()[0].id;
  assert.deepEqual(h.stationSet().items.get(initialKey).color, COLOR_GREEN);

  // 1. Start a status poll, pan within NYC (bumping _proximityGeneration while
  //    keeping the same runtime), then resolve with low availability -> MUST apply.
  const panStatusGate = deferred();
  h.source.gates.set(`${NYC_ID}:status`, panStatusGate);
  // Mutate fixture status so the refreshed poll reports low bikes (red).
  const lowStatus = fixture.status.map((s) => ({
    ...s,
    num_bikes_available: 1,
    num_docks_available: 19,
  }));
  h.source.fixtures[NYC_ID] = { info: fixture.info, status: lowStatus };

  const genBeforePan = h.state._proximityGeneration;
  const pollDuringPan = h.layer.update();
  await until(() =>
    h.source.requests.some((r) => r.id === NYC_ID && r.kind === 'status'),
  );

  // Pan within NYC so _proximityGeneration increments and subset shifts.
  h.setCamera(
    { lat: nyc.centerLat + 0.05, lon: nyc.centerLon + 0.05, height: 4_000 },
    {
      south: nyc.centerLat + 0.02,
      north: nyc.centerLat + 0.08,
      west: nyc.centerLon + 0.02,
      east: nyc.centerLon + 0.08,
    },
  );
  await h.settleCameraMove();
  assert.ok(
    h.state._proximityGeneration > genBeforePan,
    'same-city pan incremented proximity generation',
  );
  assert.equal(
    h.state._cityRuntime.get(NYC_ID),
    initialRuntime,
    'same-city pan preserved the active city runtime',
  );

  panStatusGate.resolve();
  await pollDuringPan;
  const refreshedRecord = h.layer.getAnalystRecords()[0];
  assert.equal(
    refreshedRecord.bikesAvailable,
    1,
    'status poll across a same-city pan must apply fresh availability',
  );
  assert.deepEqual(
    h.stationSet().items.get(refreshedRecord.id).color,
    COLOR_RED,
    'status poll across a same-city pan must repaint station colors',
  );

  // 2. Rapid departure + re-entry while an older status poll ignores abort and resolves late:
  //    the stale poll from the departed runtime must NOT overwrite the re-entered runtime.
  h.source.gates.clear();
  const staleResolveGate = deferred();
  h.source.gates.set(`${NYC_ID}:status`, staleResolveGate);
  h.source.ignoreAbort.add(`${NYC_ID}:status`);
  const stalePollResolve = h.layer.update();
  await new Promise((r) => setTimeout(r, 5));

  // Rapidly depart NYC (open ocean) -> deactivates initialRuntime.
  h.setCamera({ lat: 30, lon: -40, height: 20_000 }, null);
  await h.settleCameraMove();
  assert.equal(h.state._cityRuntime.has(NYC_ID), false);

  // Re-enter NYC with fresh green status (new runtime).
  h.source.gates.delete(`${NYC_ID}:status`);
  h.source.ignoreAbort.delete(`${NYC_ID}:status`);
  h.source.fixtures[NYC_ID] = { info: fixture.info, status: fixture.status };
  h.setCamera({ lat: nyc.centerLat, lon: nyc.centerLon, height: 20_000 }, null);
  await h.settleCameraMove();

  const reenteredRuntime = h.state._cityRuntime.get(NYC_ID);
  assert.ok(reenteredRuntime && reenteredRuntime !== initialRuntime);
  const reenteredKey = h.layer.getAnalystRecords()[0].id;
  assert.deepEqual(h.stationSet().items.get(reenteredKey).color, COLOR_GREEN);

  // Now resolve the stale poll from before departure (even if fixture turned red):
  h.source.fixtures[NYC_ID] = { info: fixture.info, status: lowStatus };
  staleResolveGate.resolve();
  await stalePollResolve;
  assert.deepEqual(
    h.stationSet().items.get(reenteredKey).color,
    COLOR_GREEN,
    'stale status resolution from before departure must not overwrite re-entered runtime',
  );

  // 3. Rapid departure + re-entry while an older status poll rejects late:
  //    the stale rejection must NOT mark the new runtime degraded/stale.
  const staleRejectGate = deferred();
  h.source.gates.set(`${NYC_ID}:status`, staleRejectGate);
  h.source.ignoreAbort.add(`${NYC_ID}:status`);
  const stalePollReject = h.layer.update();
  await new Promise((r) => setTimeout(r, 5));

  h.setCamera({ lat: 30, lon: -40, height: 20_000 }, null);
  await h.settleCameraMove();

  h.source.gates.delete(`${NYC_ID}:status`);
  h.source.ignoreAbort.delete(`${NYC_ID}:status`);
  h.source.fixtures[NYC_ID] = { info: fixture.info, status: fixture.status };
  h.setCamera({ lat: nyc.centerLat, lon: nyc.centerLon, height: 20_000 }, null);
  await h.settleCameraMove();

  staleRejectGate.reject(new Error('GBFS HTTP 503'));
  await stalePollReject;
  assert.equal(h.layer.getStats().count, 64);
  assert.equal(h.layer.getStats().degraded, undefined);
  assert.equal(h.layer.getStats().stale, undefined);
  assert.equal(h.layer.getStats().error, undefined);

  h.layer.destroy();
});

test('constrained unpromoted retirement (setAutoManaged(false) + setVolumeCap(null)) avoids 64->1600 flash, cap redraw, and new requests until promoted or re-enabled', async () => {
  const nyc = CITY_BY_ID.get(NYC_ID);
  const nycDense = makeGridStations(NYC_ID, 40, 40, 0.24); // 1600 stations
  let terrainCalls = 0;
  const terrain = {
    cachedRealEllipsoidalGround: () => null,
    async resolveEllipsoidalGround(points) {
      terrainCalls += 1;
      return points.map(() => ({ ellipsoid: 12, source: 'reearth' }));
    },
  };

  const h = makeHarness({
    initialCamera: { lat: nyc.centerLat, lon: nyc.centerLon, height: 25_000 },
    cityFixtures: { [NYC_ID]: nycDense },
    terrain,
  });

  h.layer.setAutoManaged(true);
  h.layer.setVolumeCap({ maxStations: 64 });
  await h.enable();
  assert.equal(h.stationSet().items.size, 64);
  assert.equal(h.layer.getStats().count, 64);

  const stationSet = h.stationSet();
  const writesBefore = stationSet.writes;
  const rendersBefore = h.renders.length;
  const invalidationsBefore = h.panelInvalidations;
  const reqsBefore = h.source.requests.length;
  const terrainBefore = terrainCalls;

  // Exact Smart Layers constrained retirement sequence: unpromoted release + cap clear.
  assert.equal(h.layer.hasRetainedAutoPresentation(), false);
  h.layer.setAutoManaged(false);
  h.layer.setVolumeCap(null);
  assert.equal(h.layer.hasRetainedAutoPresentation(), true);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(
    stationSet.items.size,
    64,
    'unpromoted retirement + setVolumeCap(null) must stay at 64, never jump to 1600',
  );
  assert.equal(
    stationSet.writes,
    writesBefore,
    'no cap redraw or point upsert on retirement',
  );
  assert.equal(
    h.renders.length,
    rendersBefore,
    'no render flash on retirement',
  );
  assert.equal(
    h.panelInvalidations,
    invalidationsBefore,
    'no panel invalidation on retirement',
  );
  assert.equal(
    h.source.requests.length,
    reqsBefore,
    'no new GBFS requests on retirement',
  );
  assert.equal(
    terrainCalls,
    terrainBefore,
    'no new terrain requests on retirement',
  );
  assert.equal(h.coverageSet().show, false);

  // Even a camera move (or pullback above 52 km) and periodic update() during
  // unpromoted retirement must not flash coverage, expand points, or start requests.
  h.setCamera({ lat: nyc.centerLat, lon: nyc.centerLon, height: 200_000 });
  await h.settleCameraMove();
  await h.layer.update();
  assert.equal(stationSet.items.size, 64);
  assert.equal(stationSet.writes, writesBefore);
  assert.equal(h.coverageSet().show, false);
  assert.equal(h.source.requests.length, reqsBefore);
  assert.equal(terrainCalls, terrainBefore);

  // Path A: explicit manual promotion after unpromoted release cleanly restores
  // full manual 1600 stations and manual styling.
  h.setCamera({ lat: nyc.centerLat, lon: nyc.centerLon, height: 25_000 });
  h.layer.setAutoManaged(false, { promote: true });
  assert.equal(h.layer.hasRetainedAutoPresentation(), false);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    stationSet.items.size,
    1600,
    'explicit promotion after unpromoted release restores all 1600 stations',
  );
  const promotedSample = stationSet.items.values().next().value;
  assert.deepEqual(promotedSample.fadeByDistance, POINT_FADE_BY_DISTANCE);
  assert.deepEqual(promotedSample.outlineColor, COLOR_OUTLINE);

  // Path B: back to constrained auto (64), unpromoted release + cap clear + disable(),
  // then explicit manual enable() cleanly restores full 1600 manual stations.
  h.layer.setAutoManaged(true);
  h.layer.setVolumeCap({ maxStations: 64 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(stationSet.items.size, 64);

  const writesBeforeRetire2 = stationSet.writes;
  const reqsBeforeRetire2 = h.source.requests.length;
  h.layer.setAutoManaged(false);
  h.layer.setVolumeCap(null);
  assert.equal(stationSet.items.size, 64);
  assert.equal(stationSet.writes, writesBeforeRetire2);
  assert.equal(h.source.requests.length, reqsBeforeRetire2);

  assert.equal(h.layer.hasRetainedAutoPresentation(), true);
  h.layer.disable();
  assert.equal(h.layer.hasRetainedAutoPresentation(), false);
  assert.equal(stationSet.items.size, 0);

  await h.enable();
  assert.equal(
    stationSet.items.size,
    1600,
    'explicit enable() after retirement runs in full uncapped manual mode',
  );
  const manualSample = stationSet.items.values().next().value;
  assert.deepEqual(manualSample.fadeByDistance, POINT_FADE_BY_DISTANCE);

  h.layer.destroy();
});
