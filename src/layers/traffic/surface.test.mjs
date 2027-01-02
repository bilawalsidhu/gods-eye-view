import { loadedSurfaceHeight } from '../../queries/heights.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from 'cesium';
import { surfaceViewer } from '../../testSupport/fakeSceneSurface.mjs';
import { findCamera } from '../../render/rendererOf.js';
import {
  detailBand,
  EYE_LOOK_MS,
  eyeMoved,
  renderedRoadHeight,
  prepareRoadSurfaces,
  roadSurfaceChunks,
  roadHeightStations,
  trafficSurfaceReady,
  trafficSurfaceKey,
  observeTrafficSurface,
} from './surface.js';
const road = (coords) => ({
  coords,
  waypoints: coords.map(() => new C.Cartesian3()),
  segmentDist: coords.slice(1).map(() => 0),
});
test('surface points preserve bends, bound spacing, and split rather than decimate long roads', () => {
  const chunks = roadSurfaceChunks([
    [0, 0],
    [0.2, 0],
    [0.2, 0.1],
  ]);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.length <= 80));
  for (const chunk of chunks) {
    let length = 0;
    for (let i = 1; i < chunk.length; i++)
      length +=
        Math.hypot(
          (chunk[i][0] - chunk[i - 1][0]) *
            Math.cos((chunk[i - 1][1] * Math.PI) / 180),
          chunk[i][1] - chunk[i - 1][1],
        ) * 111320;
    assert.ok(
      length <= 600.01,
      'short chunks keep the population budget near the visible road',
    );
  }
  assert.ok(chunks.flat().some((p) => p[0] === 0.2 && p[1] === 0));
  for (const c of chunks)
    for (let i = 1; i < c.length; i++)
      assert.ok(
        Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]) * 111320 <=
          150.01,
      );
});
test('per-vertex mesh heights follow terrain, reject invalid samples, and leave shared cache unmodified', async () => {
  const heights = [100, 200, NaN, 9001, -9001];
  let samples = 0;
  const r = road([
    [0, 0],
    [0.001, 0],
    [0.002, 0],
    [0.003, 0],
    [0.004, 0],
  ]);
  const tileset = { show: true, tilesLoaded: true };
  const scene = {
    globe: { show: false },
    primitives: { length: 1, get: () => tileset },
    sampleHeightSupported: true,
    sampleHeight: () => heights[samples++],
  };
  const viewer = surfaceViewer(scene);
  const ground = {
    cachedGroundFloor: () => 50,
    reportMeshFloorCell: () => assert.fail('raw sample poisoned shared floor'),
  };
  let metrics;
  const prepared = await prepareRoadSurfaces([r], viewer, ground, null, {
    onMetrics: (value) => (metrics = value),
  });
  assert.equal(metrics.sampleCount, 5);
  assert.equal(prepared.pending.length, 1);
  assert.equal(samples, 5);
  const actual = r.waypoints.map((p) =>
    Math.round(C.Cartographic.fromCartesian(p).height),
  );
  assert.deepEqual(actual, [103, 203, 53, 53, 53]);
  tileset.tilesLoaded = false;
  assert.equal(trafficSurfaceReady(viewer), false);
  scene.sampleHeight = () => 75;
  const resumed = await prepareRoadSurfaces([r], viewer, ground);
  assert.equal(
    resumed.ready.length,
    1,
    'other loading tiles do not block a local mesh',
  );
  let picks = 0;
  scene.sampleHeight = () => {
    picks++;
    return 75;
  };
  await prepareRoadSurfaces([r], viewer, ground);
  assert.equal(picks, 0, 'validated coordinate heights survive cache hits');
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(prepareRoadSurfaces([r], viewer, ground, abort.signal), {
    name: 'AbortError',
  });
});
test('visible-globe roads floor each vertex without mesh picks', async () => {
  const r = road([
    [0, 0],
    [0.001, 0],
  ]);
  let calls = 0;
  await prepareRoadSurfaces(
    [r],
    surfaceViewer({
      globe: { show: true, tilesLoaded: true, getHeight: () => ++calls * 100 },
      sampleHeightSupported: true,
      sampleHeight: () => assert.fail('mesh sampled'),
    }),
    { cachedGroundFloor: () => 20 },
  );
  assert.equal(calls, 2);
  assert.deepEqual(
    r.waypoints.map((p) => Math.round(C.Cartographic.fromCartesian(p).height)),
    [103, 203],
  );
});

test('cached heights follow detail and provider; same-detail revisits sample nothing', async () => {
  const r = road([
    [0, 0],
    [0.001, 0],
  ]);
  const tileset = { show: true, tilesLoaded: true };
  let mesh = 40,
    samples = 0;
  const camera = (height) => ({
    positionCartographic: { longitude: 0, latitude: 0, height },
  });
  const scene = {
    globe: { show: false },
    primitives: { length: 1, get: () => tileset },
    sampleHeightSupported: true,
    sampleHeight: () => (samples++, mesh),
    camera: camera(3000),
  };
  const viewer = surfaceViewer(scene);
  const heightAt = () =>
    Math.round(C.Cartographic.fromCartesian(r.waypoints[0]).height);
  // Settled but coarse: sampled from 3 km.
  await prepareRoadSurfaces([r], viewer, null);
  assert.equal(samples, 2);
  assert.equal(heightAt(), 43);
  // Same detail band on a revisit: zero samples.
  await prepareRoadSurfaces([r], viewer, null);
  assert.equal(samples, 2);
  // Zooming out never re-samples a finer height either.
  scene.camera = camera(6000);
  await prepareRoadSurfaces([r], viewer, null);
  assert.equal(samples, 2);
  // Closer view, finer mesh: re-sampled and the waypoint follows it.
  mesh = 47;
  scene.camera = camera(250);
  await prepareRoadSurfaces([r], viewer, null);
  assert.equal(samples, 4);
  assert.equal(heightAt(), 50);
  await prepareRoadSurfaces([r], viewer, null);
  assert.equal(samples, 4, 'the finer sample is now the cached one');
  // A different photoreal tileset (map provider switch) invalidates all,
  // even from a coarser view that would otherwise reuse the finer sample.
  const other = { show: true, tilesLoaded: true };
  scene.primitives.get = () => other;
  scene.camera = camera(3000);
  mesh = 30;
  await prepareRoadSurfaces([r], viewer, null);
  assert.equal(samples, 6);
  assert.equal(heightAt(), 33);
  // A finer sample that fails keeps the coarser measured height.
  scene.camera = camera(250);
  mesh = NaN;
  const kept = await prepareRoadSurfaces([r], viewer, null);
  assert.equal(samples, 8);
  assert.equal(kept.ready.length, 1);
  assert.equal(heightAt(), 33);
});

test('detail bands double with distance and ignore a missing camera', () => {
  assert.equal(detailBand(0, 0, NaN, 0, 0), 0);
  assert.equal(detailBand(0, 0, 150, 0, 0), 0);
  assert.equal(detailBand(0, 0, 250, 0, 0), 1);
  assert.equal(detailBand(0, 0, 3000, 0, 0), 4);
  assert.ok(detailBand(0, 0, 250, 0.02, 0) > detailBand(0, 0, 250, 0, 0));
});

test('a camera jump cannot certify old rendered depth or cache coarse heights as settled', async () => {
  const tileset = { show: true, tilesLoaded: true };
  let height = 20,
    samples = 0;
  const scene = {
    postRender: new C.Event(),
    camera: {
      viewMatrix: C.Matrix4.clone(C.Matrix4.IDENTITY),
      frustum: { projectionMatrix: C.Matrix4.clone(C.Matrix4.IDENTITY) },
    },
    globe: { show: false },
    primitives: { length: 1, get: () => tileset },
    sampleHeightSupported: true,
    sampleHeight: () => (samples++, height),
  };
  const viewer = surfaceViewer(scene);
  assert.equal(trafficSurfaceReady(viewer), false);
  const removeSurfaceObserver = observeTrafficSurface(viewer);
  scene.postRender.raiseEvent();
  assert.equal(trafficSurfaceReady(viewer), true);
  scene.camera.viewMatrix[12] = 100;
  assert.equal(
    trafficSurfaceReady(viewer),
    false,
    'old camera readiness is stale',
  );
  const r = road([
    [0, 0],
    [0.001, 0],
  ]);
  await prepareRoadSurfaces([r], viewer, null);
  assert.equal(r.surfaceSettled, false);
  height = 80;
  scene.postRender.raiseEvent();
  await prepareRoadSurfaces([r], viewer, null);
  assert.equal(samples, 4, 'the first fresh render revalidates coarse heights');
  assert.equal(r.surfaceSettled, true);
  assert.ok(
    Math.abs(C.Cartographic.fromCartesian(r.waypoints[0]).height - 83) < 0.01,
  );
  height = 100;
  await prepareRoadSurfaces([r, r], viewer, null, null, {
    revalidate: true,
  });
  assert.equal(
    samples,
    6,
    'the bounded refinement replaces initially settled coarse samples too',
  );
  removeSurfaceObserver();
  assert.ok(
    Math.abs(C.Cartographic.fromCartesian(r.waypoints[0]).height - 103) < 0.01,
  );
  await prepareRoadSurfaces([r], viewer, null);
  assert.equal(samples, 6, 'ordinary same-band revisits still reuse the cache');
  await prepareRoadSurfaces([r], viewer, null, null, { revalidate: true });
  assert.equal(
    samples,
    6,
    'already refined same-band coordinates are not sampled twice',
  );
});

test('height stations preserve bends while bounding sample spacing along the road', async () => {
  const coords = Array.from({ length: 31 }, (_, i) => [
    i * 0.0001,
    (i % 2) * 0.00001,
  ]);
  const { indices, distances } = roadHeightStations(coords);
  assert.ok(indices.length <= 4);
  for (let i = 1; i < indices.length; i++)
    assert.ok(distances[indices[i]] - distances[indices[i - 1]] <= 150.001);
  const r = road(coords);
  let picks = 0;
  await prepareRoadSurfaces(
    [r],
    surfaceViewer({
      globe: {
        show: true,
        tilesLoaded: true,
        getHeight: (c) => {
          picks++;
          return C.Math.toDegrees(c.longitude) * 1000;
        },
      },
    }),
    null,
  );
  assert.equal(picks, indices.length);
  for (let i = 0; i < coords.length; i++) {
    const c = C.Cartographic.fromCartesian(r.waypoints[i]);
    assert.ok(Math.abs(C.Math.toDegrees(c.longitude) - coords[i][0]) < 1e-9);
    assert.ok(Math.abs(C.Math.toDegrees(c.latitude) - coords[i][1]) < 1e-9);
    assert.ok(Math.abs(c.height - (coords[i][0] * 1000 + 3)) < 0.01);
  }
});

test('rendered road depth is geographically checked, bounded, and avoids mesh redraws', async (t) => {
  t.mock.method(
    C.SceneTransforms,
    'worldToWindowCoordinates',
    (scene, point, out) => {
      out.x = 100;
      out.y = 100;
      return out;
    },
  );
  const scene = {
    globe: { show: false },
    frameState: {},
    canvas: { clientWidth: 800, clientHeight: 600 },
    pickPositionSupported: true,
    sampleHeightSupported: true,
    pickPosition: () => C.Cartesian3.fromDegrees(-97, 30, 100),
    sampleHeight: () =>
      assert.fail('valid depth must not draw another pick frustum'),
  };
  const viewer = surfaceViewer(scene);
  assert.ok(Math.abs(renderedRoadHeight(viewer, -97, 30, 0) - 100) < 0.001);
  const r = road([
    [-97, 30],
    [-97, 30.000005],
  ]);
  r.waypoints = r.coords.map(([lon, lat]) =>
    C.Cartesian3.fromDegrees(lon, lat, 50),
  );
  const result = await prepareRoadSurfaces([r], viewer, null);
  assert.equal(result.metrics.depthHits, 2);
  assert.equal(result.metrics.sampleCount, 0);
  let calls = 0;
  scene.pickPosition = () => {
    calls++;
    return C.Cartesian3.fromDegrees(-97.001, 30, 150);
  };
  assert.equal(
    renderedRoadHeight(viewer, -97, 30, 0),
    undefined,
    'foreground roof is not the road coordinate',
  );
  assert.equal(calls, 4);
  scene.pickPosition = () => C.Cartesian3.fromDegrees(-97, 30, 10000);
  assert.equal(renderedRoadHeight(viewer, -97, 30, 0), undefined);
  scene.pickPosition = () => {
    throw new Error('depth unavailable');
  };
  assert.equal(renderedRoadHeight(viewer, -97, 30, 0), undefined);
  scene.pickPositionSupported = false;
  scene.pickPosition = () => C.Cartesian3.fromDegrees(-97, 30, 100);
  assert.equal(
    renderedRoadHeight(viewer, -97, 30, 0),
    undefined,
    'no depth pick, no depth height',
  );
});

test('surface keys follow the globe port’s surface identity, building nothing on unchanged frames', (t) => {
  const tiles = [
    { show: true, tilesLoaded: true },
    { show: true, tilesLoaded: false },
  ];
  const scene = {
    globe: { show: false, terrainProvider: {} },
    primitives: {
      get: (i) => tiles[i],
      get length() {
        return tiles.length;
      },
    },
    camera: {
      viewMatrix: C.Matrix4.clone(C.Matrix4.IDENTITY),
      frustum: { projectionMatrix: C.Matrix4.clone(C.Matrix4.IDENTITY) },
    },
    postRender: new C.Event(),
  };
  const viewer = surfaceViewer(scene);
  const first = trafficSurfaceKey(viewer);
  const remove = observeTrafficSurface(viewer);
  const originalMap = Array.prototype.map;
  const originalJoin = Array.prototype.join;
  let maps = 0,
    joins = 0;
  Array.prototype.map = function (...args) {
    maps++;
    return originalMap.apply(this, args);
  };
  Array.prototype.join = function (...args) {
    joins++;
    return originalJoin.apply(this, args);
  };
  try {
    for (let i = 0; i < 1000; i++) {
      scene.postRender.raiseEvent();
      assert.equal(trafficSurfaceKey(viewer), first);
    }
  } finally {
    Array.prototype.map = originalMap;
    Array.prototype.join = originalJoin;
  }
  assert.equal(maps, 0);
  assert.equal(joins, 0);
  tiles[1].show = false;
  const hidden = trafficSurfaceKey(viewer);
  assert.notEqual(hidden, first);
  tiles[1] = { show: true, tilesLoaded: true };
  assert.notEqual(
    trafficSurfaceKey(viewer),
    first,
    'same-count tileset replacement is a new surface',
  );
  scene.globe.show = true;
  const terrain = trafficSurfaceKey(viewer);
  scene.globe.terrainProvider = {};
  assert.notEqual(trafficSurfaceKey(viewer), terrain);
  remove();
  remove();
  assert.equal(scene.postRender.numberOfListeners, 0);
  assert.equal(
    trafficSurfaceReady(viewer),
    false,
    'readiness cannot recreate a subscription',
  );
});

test('the view-height estimate reads terrain under a shown globe, else the drawn surface past the dots', () => {
  const at = { lon: -97.7431, lat: 30.2672 };
  const seen = [];
  const terrain = surfaceViewer({
    globe: { show: true, getHeight: (carto) => (seen.push(carto), 151) },
    // A shown globe wins even where the scene could sample what is drawn.
    sampleHeightSupported: true,
    sampleHeight: () => assert.fail('terrain, not the drawn surface'),
  });
  assert.equal(loadedSurfaceHeight(terrain, at), 151);
  assert.ok(Math.abs(C.Math.toDegrees(seen[0].longitude) - at.lon) < 1e-12);
  // The query port sees through draw sets (the dots among them) itself.
  const tiles = surfaceViewer({
    globe: { show: false },
    sampleHeightSupported: true,
    sampleHeight: () => 188,
  });
  assert.equal(loadedSurfaceHeight(tiles, at), 188);
  assert.equal(
    loadedSurfaceHeight(surfaceViewer({ globe: { show: false } }), at),
    undefined,
  );
  assert.equal(loadedSurfaceHeight(undefined, at), undefined);
});

test('prepareRoadSurfaces yields after each synchronous sampleHeight fallback to avoid drag/zoom stalls', async () => {
  let samples = 0;
  let maxSamplesPerTurn = 0;
  let samplesThisTurn = 0;
  const origSetTimeout = globalThis.setTimeout;
  let yields = 0;
  globalThis.setTimeout = (fn, ms, ...args) => {
    yields++;
    maxSamplesPerTurn = Math.max(maxSamplesPerTurn, samplesThisTurn);
    samplesThisTurn = 0;
    return origSetTimeout(fn, ms, ...args);
  };
  try {
    const scene = {
      globe: { show: false },
      sampleHeightSupported: true,
      sampleHeight: () => {
        samples++;
        samplesThisTurn++;
        return 160;
      },
    };
    const viewer = surfaceViewer(scene);
    const r = road([
      [-97.74, 30.27],
      [-97.737, 30.27],
      [-97.734, 30.27],
    ]);
    const result = await prepareRoadSurfaces([r], viewer, null, null, {
      frameBudgetMs: 1000,
    });
    maxSamplesPerTurn = Math.max(maxSamplesPerTurn, samplesThisTurn);
    assert.equal(result.ready.length, 1);
    assert.ok(samples >= 3);
    assert.equal(
      maxSamplesPerTurn,
      1,
      'must yield between synchronous sampleHeight calls even inside a large frameBudgetMs',
    );
    assert.ok(yields >= 2);
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});

test('a moving eye is told from a still one, and a follow never counts as moving', () => {
  const pose = {
    position: { x: 1, y: 2, z: 3 },
    direction: { x: 0, y: 0, z: 1 },
  };
  const camera = { followed: null, pose: () => pose };
  assert.equal(eyeMoved(camera), false, 'first look: nothing to compare');
  assert.equal(eyeMoved(camera), false);
  pose.position = { x: 1, y: 2, z: 4 };
  assert.equal(eyeMoved(camera), true);
  assert.equal(eyeMoved(camera), false);
  pose.direction = { x: 0, y: 1, z: 0 };
  assert.equal(eyeMoved(camera), true);
  camera.followed = {};
  pose.position = { x: 9, y: 9, z: 9 };
  assert.equal(eyeMoved(camera), false, 'following');
  assert.equal(eyeMoved(null), false);
});

test('heights are measured only once the user stops moving the eye; a follow keeps measuring', async () => {
  const r = road([
    [0, 0],
    [0.0005, 0],
    [0.001, 0],
    [0.0015, 0],
  ]);
  const tileset = { show: true, tilesLoaded: true };
  const cam = {
    positionCartographic: { longitude: 0, latitude: 0, height: 3000 },
    direction: { x: 0, y: 0, z: -1 },
    followed: null,
  };
  let moving = true;
  const sampledWhileMoving = [];
  let samples = 0;
  const scene = {
    globe: { show: false },
    primitives: { length: 1, get: () => tileset },
    sampleHeightSupported: true,
    sampleHeight: () => {
      samples++;
      if (moving) sampledWhileMoving.push(samples);
      return 40;
    },
    camera: cam,
  };
  const viewer = surfaceViewer(scene);
  // An earlier pass looked at the eye as it stood.
  eyeMoved(findCamera(viewer));
  // The eye moves every 10 ms for four looks' worth, then stands still.
  let step = 0;
  const motion = setInterval(() => {
    cam.positionCartographic = {
      ...cam.positionCartographic,
      height: 3000 - ++step,
    };
  }, 10);
  setTimeout(() => {
    clearInterval(motion);
    moving = false;
  }, EYE_LOOK_MS * 4);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const result = await prepareRoadSurfaces([r], viewer, null);
  clearInterval(motion);
  assert.equal(result.ready.length, 1);
  assert.ok(samples >= 2, 'every station measured in the end');
  assert.deepEqual(sampledWhileMoving, [], 'nothing measured while it moves');
  // Following: measured though the eye moves the whole time.
  const followed = road([
    [0.01, 0],
    [0.0105, 0],
    [0.011, 0],
  ]);
  cam.followed = {};
  moving = true;
  sampledWhileMoving.length = 0;
  const follow = setInterval(() => {
    cam.positionCartographic = {
      ...cam.positionCartographic,
      height: 2000 + ++step,
    };
  }, 10);
  try {
    const kept = await prepareRoadSurfaces([followed], viewer, null);
    assert.equal(kept.ready.length, 1);
  } finally {
    clearInterval(follow);
  }
  assert.ok(sampledWhileMoving.length >= 2, 'a follow keeps measuring');
});

test('an eye that never rests still has its heights measured, and known ones are placed at once', async () => {
  const stations = [
    [0.02, 0],
    [0.0205, 0],
    [0.021, 0],
  ];
  const tileset = { show: true, tilesLoaded: true };
  const cam = {
    positionCartographic: { longitude: 0, latitude: 0, height: 3000 },
    direction: { x: 0, y: 0, z: -1 },
    followed: null,
  };
  let samples = 0;
  const scene = {
    globe: { show: false },
    primitives: { length: 1, get: () => tileset },
    sampleHeightSupported: true,
    sampleHeight: () => {
      samples++;
      return 40;
    },
    camera: cam,
  };
  const viewer = surfaceViewer(scene);
  eyeMoved(findCamera(viewer));
  // An orbit: the eye moves every 10 ms and never stops.
  let step = 0;
  const orbit = setInterval(() => {
    cam.positionCartographic = {
      ...cam.positionCartographic,
      height: 3000 - ++step,
    };
  }, 10);
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const first = await prepareRoadSurfaces([road(stations)], viewer, null);
    assert.equal(first.ready.length, 1, 'measured though the eye never rests');
    assert.ok(samples >= 2);
    // The same road again while it moves: its heights are known, so it is
    // placed without waiting for the eye or measuring.
    const measured = samples;
    const again = await prepareRoadSurfaces([road(stations)], viewer, null);
    assert.equal(again.ready.length, 1);
    assert.equal(samples, measured, 'nothing measured again');
  } finally {
    clearInterval(orbit);
  }
});

test('an eye that drifts by a rounding error is still', () => {
  const pose = {
    position: { x: 1e6, y: 2e6, z: 3e6 },
    direction: { x: 0, y: 0, z: 1 },
  };
  const camera = { followed: null, pose: () => pose };
  eyeMoved(camera);
  pose.position = { x: 1e6 + 1e-7, y: 2e6, z: 3e6 - 1e-7 };
  pose.direction = { x: 1e-12, y: 0, z: 1 };
  assert.equal(eyeMoved(camera), false);
  pose.position = { x: 1e6 + 0.5, y: 2e6, z: 3e6 };
  assert.equal(eyeMoved(camera), true);
});
