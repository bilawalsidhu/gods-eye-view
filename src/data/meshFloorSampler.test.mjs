// src/data/meshFloorSampler.test.mjs — the rendered-mesh sampler driven through
// its REAL validation boundary (2026-08-21).
//
// The sampler's acceptance rule was previously covered only through
// `reportValidatedMeshFloorCell` directly, which proves the gate but not the
// decision that feeds it. These tests call `sampleMeshFloorCells` with a fake
// renderer whose height query returns what a renderer can return — a number,
// `undefined`, NaN, or a throw — and assert that a cell latches if and only if
// a REAL DEM prior exists and the sample fits its window.
//
// That requirement is the load-bearing one: this round built a tier that kept
// the reading when no prior existed, and measured it recording a coarse-LOD
// 20.6 m for ground that is really ~122 m (see meshFloorSampler.js). Without a
// prior there is nothing to tell a surface from a mis-hit, and `tilesLoaded`
// is not that signal.
//
// The DEM priors are seeded the same way `terrainHeights.test.mjs` does: a fake
// `globalThis.fetch` in front of the real resolver, so the module's own
// real-vs-fallback bookkeeping is exercised rather than stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { sampleMeshFloorCells, MAX_SAMPLE_DIST_KM } from './meshFloorSampler.js';
import { createMeshFloorSampler } from '../services/meshFloorSampler.js';
import * as groundFloor from './groundFloor.js';
import { bindRenderer } from '../render/rendererOf.js';
import { resolveEllipsoidalGround } from './terrainHeights.js';
import {
  cachedGroundFloor, cachedMeshFloor, setMeshFloorPreferred,
  _clearMeshFloorCellsForTest, reportValidatedMeshFloorCell,
} from './groundFloor.js';

/** Distinct site per test — terrainHeights' cache is module-global and warm
 *  entries are permanent, so tests must not share coordinates. */
let siteLat = 40.0;
const nextSite = () => ({ lat: +(siteLat += 0.05).toFixed(3), lon: -97.66 });

/** Seeds a REAL ('reearth') DEM prior for a cell through the real resolver. */
async function seedDem(cell, ellipsoid) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ results: [{ ellipsoid }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
  try {
    await resolveEllipsoidalGround([{ lat: cell.lat, lon: cell.lon }]);
  } finally {
    globalThis.fetch = original;
  }
}

/** A viewer the sampler accepts: bound to a renderer with a low camera,
 *  drawn tiles that have settled, and heights under the test's control
 *  (`sampleHeight` is handed the point in radians, as a cartographic).
 *  Clearing `sampleHeightSupported` takes the renderer's `sampleHeight`
 *  capability away; `asked` records each probe. */
function fakeScene(
  sampleHeight,
  { cameraHeightM = 900, tilesLoaded = true, show = true, globeShown = false } = {},
) {
  const viewer = { sampleHeightSupported: true, asked: [] };
  bindRenderer(viewer, {
    capabilities: { has: (name) => name === 'sampleHeight' && viewer.sampleHeightSupported },
    camera: { pose: () => ({ lon: 0, lat: 0, height: cameraHeightM }) },
    globe: {
      isGlobeVisible: () => globeShown,
      // The globe's terrain while it is shown, else the drawn tiles.
      isSettled: (kind) => kind !== 'surface' || (globeShown || (show && tilesLoaded)),
    },
    query: {
      sampleHeightNow(point, options) {
        viewer.asked.push({ point: { ...point }, options });
        return sampleHeight({
          longitude: Cesium.Math.toRadians(point.lon),
          latitude: Cesium.Math.toRadians(point.lat),
        });
      },
    },
  });
  return viewer;
}

function reset() {
  _clearMeshFloorCellsForTest();
  setMeshFloorPreferred(true);
}

test('sampler: a finite sample with NO DEM prior is stored NOWHERE', () => {
  reset();
  const cell = nextSite();
  sampleMeshFloorCells(fakeScene(() => 138.0), [cell], { viewerLat: cell.lat, viewerLon: cell.lon });
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), null, 'nothing may latch without a prior');
  assert.equal(cachedGroundFloor(cell.lat, cell.lon), null, 'the shared choke point stays clean');
});

test('sampler: a finite sample WITH a fitting DEM prior latches and becomes the shared floor', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  const scene = fakeScene(() => 137.0); // +17 m of mesh over bare earth — in window
  sampleMeshFloorCells(scene, [cell], { viewerLat: cell.lat, viewerLon: cell.lon });
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), 137.0);
  assert.equal(cachedGroundFloor(cell.lat, cell.lon), 137.0, 'and it is what every consumer reads');
});

test('sampler: a sample REJECTED against a real prior is stored nowhere', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  const scene = fakeScene(() => 400.0); // a tower hit — far outside the +80 m window
  sampleMeshFloorCells(scene, [cell], { viewerLat: cell.lat, viewerLon: cell.lon });
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), null);
  assert.equal(cachedGroundFloor(cell.lat, cell.lon), 120.0, 'the DEM prior still answers');
});

test('sampler: undefined, NaN and a throwing probe latch nothing and crash nothing', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  for (const bad of [() => undefined, () => Number.NaN, () => { throw new Error('mid-teardown'); }]) {
    sampleMeshFloorCells(fakeScene(bad), [cell], { viewerLat: cell.lat, viewerLon: cell.lon });
    assert.equal(cachedMeshFloor(cell.lat, cell.lon), null, 'no negative latch, no throw');
  }
  sampleMeshFloorCells(fakeScene(() => 133.0), [cell], { viewerLat: cell.lat, viewerLon: cell.lon });
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), 133.0, 'and a later good sample still lands');
});

test('sampler: a high camera or unloaded tiles produce no records at all', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  const opts = { viewerLat: cell.lat, viewerLon: cell.lon };
  sampleMeshFloorCells(fakeScene(() => 138.0, { cameraHeightM: 90_000 }), [cell], opts);
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), null, 'coarse LOD under a high camera');
  sampleMeshFloorCells(fakeScene(() => 138.0, { tilesLoaded: false }), [cell], opts);
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), null, 'mid-stream tiles read coarse');
  sampleMeshFloorCells(fakeScene(() => 138.0, { show: false }), [cell], opts);
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), null, 'no drawn surface, nothing to read');
  sampleMeshFloorCells(fakeScene(() => 121.0, { globeShown: true }), [cell], opts);
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), null, 'the globe is not the mesh');
});

test('sampler: outside the google-3d regime nothing is sampled at all', () => {
  reset();
  const cell = nextSite();
  setMeshFloorPreferred(false);
  let calls = 0;
  sampleMeshFloorCells(fakeScene(() => { calls += 1; return 138.0; }), [cell],
    { viewerLat: cell.lat, viewerLon: cell.lon });
  assert.equal(calls, 0, 'on a globe stack the DEM IS the rendered surface');
  setMeshFloorPreferred(true);
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), null);
});

test('sampler: a cell just across the antimeridian is still near the viewer', () => {
  reset();
  let calls = 0;
  const scene = fakeScene(() => { calls += 1; return undefined; });
  sampleMeshFloorCells(scene, [{ lat: -16.8, lon: -179.999 }], { viewerLat: -16.8, viewerLon: 179.999 });
  sampleMeshFloorCells(scene, [{ lat: -16.81, lon: 179.999 }], { viewerLat: -16.81, viewerLon: -179.999 });
  assert.equal(calls, 2, 'about 200 m apart, so both cells are probed');
});

test('sampler: a renderer without depth-texture support is never probed', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  let calls = 0;
  const scene = fakeScene(() => {
    calls++;
    throw new Error('depth textures unsupported');
  });
  scene.sampleHeightSupported = false;
  sampleMeshFloorCells(scene, [cell], { viewerLat: cell.lat, viewerLon: cell.lon });
  assert.equal(calls, 0);
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), null);
});

test('sampler: the probe sees through the caller’s `sets`', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  const viewer = fakeScene(() => 138.0);
  const { asked } = viewer;
  sampleMeshFloorCells(viewer, [cell], {
    sets: ['flights-models:1', 'flights-icons:1'],
    viewerLat: cell.lat,
    viewerLon: cell.lon,
  });
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].options.exclude, ['flights-models:1', 'flights-icons:1']);
  assert.ok(Math.abs(asked[0].point.lat - cell.lat) < 0.05);
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), 138.0);
});

test('sampler: the probe goes where the point is, not to the cell centre', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  const asked = [];
  const scene = fakeScene((carto) => {
    asked.push(Cesium.Math.toDegrees(carto.longitude));
    return 122.0;
  });
  const point = { lat: cell.lat + 0.0003, lon: cell.lon + 0.0004 };
  sampleMeshFloorCells(scene, [point], { viewerLat: cell.lat, viewerLon: cell.lon });
  assert.equal(asked.length, 1);
  assert.ok(Math.abs(asked[0] - point.lon) < 1e-9, `probed at ${asked[0]}, not ${point.lon}`);
});

test('sampler: a viaduct and the street beside it in one cell keep their own heights', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  // A viaduct deck 9 m up along one line of the cell, the street elsewhere.
  const deckLat = cell.lat + 0.0003;
  let calls = 0;
  const scene = fakeScene((carto) => {
    calls += 1;
    return Math.abs(Cesium.Math.toDegrees(carto.latitude) - deckLat) < 1e-7 ? 129.0 : 121.0;
  });
  const opts = { viewerLat: cell.lat, viewerLon: cell.lon };
  const onDeck = { lat: deckLat, lon: cell.lon };
  const street = { lat: cell.lat - 0.0003, lon: cell.lon };
  sampleMeshFloorCells(scene, [onDeck], opts);
  sampleMeshFloorCells(scene, [street], opts);
  assert.equal(calls, 2);
  assert.equal(cachedMeshFloor(onDeck.lat, onDeck.lon + 0.0001), 129.0, 'the train stays on the deck');
  assert.equal(cachedMeshFloor(street.lat, street.lon - 0.0001), 121.0, 'the bus stays on the street');
  assert.equal(cachedGroundFloor(street.lat, street.lon), 121.0);
  sampleMeshFloorCells(scene, [{ lat: deckLat, lon: cell.lon + 0.00001 }], opts);
  assert.equal(calls, 2, 'a point next to one already probed is not probed again');
});

test('sampler: a roof over the cell centre does not lift a bus on the street', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  // A roof 22 m up covering the cell's centre; the street 30 m west of it.
  const scene = fakeScene((carto) =>
    Math.abs(Cesium.Math.toDegrees(carto.longitude) - cell.lon) < 0.0001 ? 142.0 : 121.0);
  const bus = { lat: cell.lat, lon: cell.lon - 0.0003 };
  sampleMeshFloorCells(scene, [bus], { viewerLat: cell.lat, viewerLon: cell.lon });
  assert.equal(cachedGroundFloor(bus.lat, bus.lon), 121.0);
});

test('sampler: a second reading at the same spot keeps the lower one', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  assert.equal(reportValidatedMeshFloorCell(cell.lat, cell.lon, 131.0), true);
  assert.equal(reportValidatedMeshFloorCell(cell.lat + 0.00002, cell.lon, 122.0), true);
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), 122.0);
  assert.equal(reportValidatedMeshFloorCell(cell.lat, cell.lon + 0.00002, 140.0), true);
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), 122.0, 'a higher one never raises it');
});

test('sampler: a cell with a reading is probed a few times at most', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  let calls = 0;
  const scene = fakeScene(() => {
    calls += 1;
    return 121.0;
  });
  const opts = { viewerLat: cell.lat, viewerLon: cell.lon };
  for (let i = 0; i < 20; i++)
    sampleMeshFloorCells(
      scene,
      [{ lat: cell.lat - 0.0004 + (i % 5) * 0.0002, lon: cell.lon - 0.00045 + Math.floor(i / 5) * 0.0003 }],
      opts,
    );
  assert.equal(calls, 8);
});

test('sampler: a cell with no accepted reading is probed again on every call', async () => {
  reset();
  const cell = nextSite();
  let calls = 0;
  const scene = fakeScene(() => {
    calls += 1;
    return 138.0;
  });
  const opts = { viewerLat: cell.lat, viewerLon: cell.lon };
  for (let i = 0; i < 3; i++) sampleMeshFloorCells(scene, [cell], opts);
  assert.equal(calls, 3, 'no DEM prior yet, so nothing is kept and the cell is retried');
  await seedDem(cell, 120.0);
  sampleMeshFloorCells(scene, [cell], opts);
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), 138.0, 'and lands once the prior is warm');
});

test('sampler: a spot whose reading is refused does not use up the cell', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  // A tower 260 m up where the first vehicle waits; the street elsewhere and
  // a deck 9 m up along one line of the cell.
  const towerLon = cell.lon + 0.0004;
  const deckLat = cell.lat + 0.0003;
  const scene = fakeScene((carto) => {
    if (Math.abs(Cesium.Math.toDegrees(carto.longitude) - towerLon) < 1e-7) return 380.0;
    return Math.abs(Cesium.Math.toDegrees(carto.latitude) - deckLat) < 1e-7 ? 129.0 : 121.0;
  });
  const opts = { viewerLat: cell.lat, viewerLon: cell.lon };
  for (let i = 0; i < 10; i++) sampleMeshFloorCells(scene, [{ lat: cell.lat, lon: towerLon }], opts);
  assert.equal(cachedMeshFloor(cell.lat, cell.lon), null, 'the tower is refused every time');
  sampleMeshFloorCells(scene, [{ lat: cell.lat - 0.0003, lon: cell.lon }], opts);
  sampleMeshFloorCells(scene, [{ lat: deckLat, lon: cell.lon - 0.0003 }], opts);
  assert.equal(cachedMeshFloor(deckLat, cell.lon - 0.0003), 129.0, 'the deck is still probed');
});

test('ground floor: a cell keeps at most sixteen readings', async () => {
  reset();
  const cell = nextSite();
  await seedDem(cell, 120.0);
  for (let i = 0; i < 40; i++) {
    const lat = cell.lat - 0.00045 + (i % 8) * 0.0001;
    const lon = cell.lon - 0.00045 + Math.floor(i / 8) * 0.0002;
    reportValidatedMeshFloorCell(lat, lon, 121.0 + i);
  }
  // Readings 0..15 are kept; reading 39 (at the far corner) is not, so that
  // spot answers from the nearest kept one.
  assert.equal(cachedMeshFloor(cell.lat - 0.00045, cell.lon - 0.00045), 121.0);
  assert.equal(cachedMeshFloor(cell.lat + 0.00025, cell.lon + 0.00035), 121.0 + 15);
});

test('sampler: a spot refused while the DEM was cold is probed again once it is warm', async () => {
  reset();
  const cell = nextSite();
  const deckLat = cell.lat + 0.0003;
  let calls = 0;
  const scene = fakeScene((carto) => {
    calls += 1;
    return Math.abs(Cesium.Math.toDegrees(carto.latitude) - deckLat) < 1e-7 ? 129.0 : 121.0;
  });
  const opts = { viewerLat: cell.lat, viewerLon: cell.lon };
  const onDeck = { lat: deckLat, lon: cell.lon };
  sampleMeshFloorCells(scene, [onDeck], opts);
  assert.equal(cachedMeshFloor(onDeck.lat, onDeck.lon), null, 'no prior, nothing kept');
  await seedDem(cell, 120.0);
  sampleMeshFloorCells(scene, [{ lat: cell.lat - 0.0003, lon: cell.lon }], opts);
  sampleMeshFloorCells(scene, [onDeck], opts);
  assert.equal(calls, 3);
  assert.equal(cachedMeshFloor(onDeck.lat, onDeck.lon), 129.0);
});

test('sampler: a spot refused while the DEM prior was evicted is probed again', async () => {
  const { createGroundFloor } = await import('../services/groundFloor.js');
  const { createMeshFloorSampler } = await import('../services/meshFloorSampler.js');
  let prior = 120.0;
  const terrain = {
    cachedRealEllipsoidalGround: () => prior,
    resolveEllipsoidalGround: async () => {},
  };
  const groundFloor = createGroundFloor({ terrain });
  const sampler = createMeshFloorSampler({ groundFloor });
  const cell = { lat: 41.5, lon: -97.66 };
  const deckLat = cell.lat + 0.0003;
  const scene = fakeScene((carto) =>
    Math.abs(Cesium.Math.toDegrees(carto.latitude) - deckLat) < 1e-7 ? 129.0 : 121.0);
  const opts = { viewerLat: cell.lat, viewerLon: cell.lon };
  const onDeck = { lat: deckLat, lon: cell.lon };
  sampler.sampleMeshFloorCells(scene, [{ lat: cell.lat - 0.0003, lon: cell.lon }], opts);
  prior = null; // the cell's DEM entry is evicted; the street reading stays
  sampler.sampleMeshFloorCells(scene, [onDeck], opts);
  assert.equal(groundFloor.cachedMeshFloor(onDeck.lat, onDeck.lon), 121.0);
  prior = 120.0;
  sampler.sampleMeshFloorCells(scene, [onDeck], opts);
  assert.equal(groundFloor.cachedMeshFloor(onDeck.lat, onDeck.lon), 129.0);
});

/** The callbacks' reports, as the sampler makes them. */
function reports() {
  const missed = [];
  const refused = [];
  return {
    missed,
    refused,
    onMissed: (point) => missed.push(point),
    onRefused: (point) => refused.push(point),
  };
}

test('sampler: tells the caller of the points it probed and kept no reading for', async () => {
  reset();
  const kept = nextSite();
  const refused = nextSite();
  const unloaded = nextSite();
  for (const cell of [kept, refused, unloaded]) await seedDem(cell, 120.0);
  const heights = new Map([[kept.lat, 137.0], [refused.lat, 400.0]]);
  const scene = fakeScene(({ latitude }) =>
    heights.get(+Cesium.Math.toDegrees(latitude).toFixed(3)));
  const out = reports();
  const returned = sampleMeshFloorCells(scene, [kept, refused, unloaded], {
    viewerLat: kept.lat,
    viewerLon: kept.lon,
    onMissed: out.onMissed,
  });
  assert.equal(returned, undefined, 'reports come through the callbacks only');
  assert.deepEqual(out.missed, [refused, unloaded]);
  const none = reports();
  sampleMeshFloorCells(undefined, [kept], none);
  assert.deepEqual(none.missed, []);
  assert.equal(MAX_SAMPLE_DIST_KM, 15);
});

test('sampler: names the points the gate refused against a known DEM, not the ones with no tiles loaded or no DEM yet', async () => {
  reset();
  const refused = nextSite();
  const unloaded = nextSite();
  const cold = nextSite();
  for (const cell of [refused, unloaded]) await seedDem(cell, 120.0);
  const heights = new Map([[refused.lat, 400.0], [cold.lat, 400.0]]);
  const scene = fakeScene(({ latitude }) =>
    heights.get(+Cesium.Math.toDegrees(latitude).toFixed(3)));
  const out = reports();
  sampleMeshFloorCells(scene, [refused, unloaded, cold], {
    viewerLat: refused.lat,
    viewerLon: refused.lon,
    onMissed: out.onMissed,
    onRefused: out.onRefused,
  });
  assert.deepEqual(out.missed, [refused, unloaded, cold]);
  assert.deepEqual(out.refused, [refused]);
});

/** A sampler whose frames the test runs by hand. */
function framedSampler() {
  const frames = [];
  const sampler = createMeshFloorSampler({ groundFloor, requestFrame: (fn) => frames.push(fn) });
  const runFrame = () => {
    const due = frames.splice(0);
    for (const fn of due) fn();
    return due.length;
  };
  return { ...sampler, runFrame, frames };
}

/** A viewer whose camera the test moves; `asked` records each probe. */
function movableViewer(camera) {
  const viewer = { asked: [] };
  bindRenderer(viewer, {
    capabilities: { has: (name) => name === 'sampleHeight' },
    camera: { pose: () => ({ ...camera }) },
    globe: { isGlobeVisible: () => false, isSettled: () => true },
    query: { sampleHeightNow: (point) => (viewer.asked.push({ ...point }), undefined) },
  });
  return viewer;
}

/** `n` points in cells apart from one another, beside `cell`. */
const apartPoints = (cell, n, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ lat: cell.lat, lon: cell.lon + (from + i) * 0.002 }));

test('sampler: a call samples one point at once and the rest one a frame', () => {
  reset();
  const cell = nextSite();
  const { sampleMeshFloorCells: sample, runFrame } = framedSampler();
  const scene = movableViewer({ lat: cell.lat, lon: cell.lon, height: 900 });
  sample(scene, apartPoints(cell, 5), { viewerLat: cell.lat, viewerLon: cell.lon });
  assert.equal(scene.asked.length, 1, 'one now');
  for (let frame = 2; frame <= 5; frame++) {
    runFrame();
    assert.equal(scene.asked.length, frame, `one more on frame ${frame - 1}`);
  }
  assert.equal(runFrame(), 0, 'no frame is asked for once every point is walked');
  assert.equal(scene.asked.length, 5);
});

test('sampler: a call still takes forty samples at most, over forty frames', () => {
  reset();
  const cell = nextSite();
  const { sampleMeshFloorCells: sample, runFrame } = framedSampler();
  const scene = movableViewer({ lat: cell.lat, lon: cell.lon, height: 900 });
  sample(scene, apartPoints(cell, 60), { viewerLat: cell.lat, viewerLon: cell.lon });
  let frames = 0;
  while (runFrame()) frames += 1;
  assert.equal(scene.asked.length, 40);
  assert.ok(frames >= 39 && frames <= 40, `${frames} frames`);
});

test('sampler: a caller’s next call takes the place of its leftovers; callers take turns', () => {
  reset();
  const cell = nextSite();
  const { sampleMeshFloorCells: sample, runFrame } = framedSampler();
  const scene = movableViewer({ lat: cell.lat, lon: cell.lon, height: 900 });
  const opts = { viewerLat: cell.lat, viewerLon: cell.lon };
  const lons = () => scene.asked.map((a) => Math.round((a.lon - cell.lon) / 0.002));
  sample(scene, apartPoints(cell, 3, 0), { ...opts, sets: ['flights'] });
  sample(scene, apartPoints(cell, 3, 10), { ...opts, sets: ['military'] });
  assert.deepEqual(lons(), [0, 10]);
  runFrame();
  sample(scene, apartPoints(cell, 2, 20), { ...opts, sets: ['flights'] });
  while (runFrame());
  // Flights' leftover (2) gave way to its next call (20, 21); military went on.
  assert.deepEqual(lons(), [0, 10, 1, 20, 11, 21, 12]);
});

test('sampler: leftovers are dropped when the camera goes up', () => {
  reset();
  const cell = nextSite();
  const { sampleMeshFloorCells: sample, runFrame } = framedSampler();
  let height = 900;
  const viewer = { sampleHeightSupported: true, asked: [] };
  bindRenderer(viewer, {
    capabilities: { has: (name) => name === 'sampleHeight' },
    camera: { pose: () => ({ lon: 0, lat: 0, height }) },
    globe: { isGlobeVisible: () => false, isSettled: () => true },
    query: { sampleHeightNow: (point) => (viewer.asked.push(point), undefined) },
  });
  sample(viewer, apartPoints(cell, 4), { viewerLat: cell.lat, viewerLon: cell.lon });
  height = 90_000;
  runFrame();
  assert.equal(runFrame(), 0);
  assert.equal(viewer.asked.length, 1);
});


test('sampler: a caller’s empty call takes the place of its leftovers too', () => {
  reset();
  const cell = nextSite();
  const { sampleMeshFloorCells: sample, runFrame } = framedSampler();
  const scene = movableViewer({ lat: cell.lat, lon: cell.lon, height: 900 });
  const opts = { viewerLat: cell.lat, viewerLon: cell.lon, sets: ['transit'] };
  sample(scene, apartPoints(cell, 4), opts);
  sample(scene, [], opts);
  while (runFrame());
  assert.equal(scene.asked.length, 1);
});

test('sampler: a later read is near the camera where it is now', () => {
  reset();
  const cell = nextSite();
  const { sampleMeshFloorCells: sample, runFrame } = framedSampler();
  const camera = { lat: cell.lat, lon: cell.lon, height: 900 };
  const viewer = movableViewer(camera);
  sample(viewer, apartPoints(cell, 4), { viewerLat: cell.lat, viewerLon: cell.lon });
  // Flown 50 km east, still low: the points left are now far from the camera.
  camera.lon = cell.lon + 0.6;
  while (runFrame());
  assert.equal(viewer.asked.length, 1);
});

test('sampler: with no frames to spread over, a call takes every read at once', () => {
  reset();
  const cell = nextSite();
  const { sampleMeshFloorCells: sample } = createMeshFloorSampler({ groundFloor, requestFrame: null });
  const scene = fakeScene(() => undefined);
  sample(scene, apartPoints(cell, 5), { viewerLat: cell.lat, viewerLon: cell.lon });
  assert.equal(scene.asked.length, 5);
});

test('sampler: refusals spread over frames reach the caller as each probe is taken', async () => {
  reset();
  const refused = nextSite();
  const unloaded = nextSite();
  const cold = nextSite();
  const later = nextSite();
  for (const cell of [refused, unloaded, later]) await seedDem(cell, 120.0);
  const heights = new Map([[refused.lat, 400.0], [cold.lat, 400.0], [later.lat, 400.0]]);
  const { sampleMeshFloorCells: sample, runFrame } = framedSampler();
  const viewer = { asked: [] };
  bindRenderer(viewer, {
    capabilities: { has: (name) => name === 'sampleHeight' },
    // Among the four sites, each within the sampler's reach of it.
    camera: { pose: () => ({ lat: cold.lat, lon: cold.lon, height: 900 }) },
    globe: { isGlobeVisible: () => false, isSettled: () => true },
    query: {
      sampleHeightNow: (point) => (viewer.asked.push(point), heights.get(+point.lat.toFixed(3))),
    },
  });
  const out = reports();
  // A callback that throws holds up neither the walk nor the next report.
  let threw = false;
  const warn = console.warn;
  console.warn = () => {};
  try {
    sample(viewer, [unloaded, refused, cold, later], {
      viewerLat: cold.lat,
      viewerLon: cold.lon,
      sets: ['flights'],
      onMissed: out.onMissed,
      onRefused: (point) => {
        out.onRefused(point);
        if (!threw) {
          threw = true;
          throw new Error('caller failed');
        }
      },
    });
    assert.deepEqual(out.missed, [unloaded], 'the first probe at once');
    assert.deepEqual(out.refused, []);
    runFrame();
    assert.deepEqual(out.missed, [unloaded, refused]);
    assert.deepEqual(out.refused, [refused], 'a refusal lands on the frame its probe is taken');
    while (runFrame());
  } finally {
    console.warn = warn;
  }
  assert.equal(viewer.asked.length, 4);
  assert.deepEqual(out.missed, [unloaded, refused, cold, later]);
  assert.deepEqual(out.refused, [refused, later], 'a cold DEM or unloaded tiles are no refusal');
});
