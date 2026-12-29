import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createTrafficLayer } from './index.js';
import { findCamera } from '../../render/rendererOf.js';
import {
  bindFakeCesiumCamera,
  fakeCameraPort,
} from '../../testSupport/fakeCameraPort.mjs';
import { bindRenderer } from '../../render/rendererOf.js';
import { createLifecycle } from './lifecycle.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { sceneSurfacePorts } from '../../testSupport/fakeSceneSurface.mjs';

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(
  t,
  requestRoads,
  getStatus = async () => ({ hasKey: false }),
  ports = {},
) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const camera = {
    positionCartographic: Cesium.Cartographic.fromDegrees(
      -97.744,
      30.267,
      3200,
    ),
    get positionWC() {
      return Cesium.Cartesian3.fromRadians(
        this.positionCartographic.longitude,
        this.positionCartographic.latitude,
        this.positionCartographic.height,
      );
    },
    changed: new Cesium.Event(),
    moveStart: new Cesium.Event(),
    moveEnd: new Cesium.Event(),
    percentageChanged: 0.5,
    computeViewRectangle() {
      const { longitude, latitude } = this.positionCartographic;
      return new Cesium.Rectangle(
        longitude - 0.0002,
        latitude - 0.0002,
        longitude + 0.0002,
        latitude + 0.0002,
      );
    },
    pickEllipsoid: () => null,
  };
  const viewer = {
    camera,
    scene: {
      canvas: { width: 100, height: 100 },
      globe: { show: true, tilesLoaded: true, getHeight: () => 0 },
      preRender: new Cesium.Event(),
      primitives: { add: (value) => value, remove: () => true },
    },
  };
  // The layer reads the camera through its port.
  bindFakeCesiumCamera(viewer, {
    ...sceneSurfacePorts(viewer),
    draw: fakeDrawPort(),
    ...ports,
  });
  // The fake camera has view matrices only where a test gives it some.
  const cameraPort = findCamera(viewer);
  const matrices = cameraPort.matrices.bind(cameraPort);
  cameraPort.matrices = () => (camera.viewMatrix ? matrices() : undefined);
  const layer = createTrafficLayer({
    services: {
      credits: {},
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
    },
    source: {
      requestRoads,
      getStatus,
      fetchFlowForBounds: async () => [],
      getFlowSessionStats: () => ({ tilesFetched: 0 }),
      resetFlowTileCache() {},
    },
  });
  layer.init(viewer);
  t.after(() => layer.destroy(viewer));
  const move = (lon, lat, height = 3200) => {
    camera.positionCartographic = Cesium.Cartographic.fromDegrees(
      lon,
      lat,
      height,
    );
    camera.changed.raiseEvent();
    camera.moveEnd.raiseEvent();
  };
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    for (let i = 0; i < 30; i++) await Promise.resolve();
    t.mock.timers.tick(0);
    for (let i = 0; i < 30; i++) await Promise.resolve();
    t.mock.timers.tick(0);
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };
  // Run due timers a turn at a time until `condition` holds. A load yields
  // between surface slices of a wall-clock budget, so how many turns it takes
  // depends on the machine's load: wait on its result, not a count of turns.
  const until = async (condition, turns = 200) => {
    for (let i = 0; i < turns && !condition(); i++) {
      t.mock.timers.tick(0);
      for (let j = 0; j < 30; j++) await Promise.resolve();
    }
    return condition();
  };
  return { layer, viewer, move, tick, until };
}
function roads(bounds) {
  return {
    ok: true,
    json: async () => ({
      roads: [
        {
          type: 'primary',
          oneway: 0,
          coordinates: [
            [bounds.west, bounds.south],
            [bounds.west + 0.005, bounds.south + 0.005],
          ],
        },
      ],
    }),
  };
}

test('traffic recovers a failed destination request after another city has loaded', async (t) => {
  let londonCalls = 0;
  const { layer, viewer, move, tick } = setup(t, async (bounds) => {
    if (bounds.south > 50 && ++londonCalls === 1)
      throw new Error('temporary Overpass outage');
    return roads(bounds);
  });
  layer.enable(viewer);
  await tick(400);
  await tick(2000);
  assert.ok(layer.getStats().count > 0);
  move(-40, 40, 1000000);
  move(-0.1276, 51.5072);
  await tick(400);
  assert.equal(londonCalls, 1);
  for (let i = 0; i < 20; i++) await tick(1500);
  assert.ok(
    londonCalls >= 2,
    'the stationary destination must retry without a toggle',
  );
  assert.ok(layer.getStats().count > 0);
  assert.equal(layer.getStats().loading, false);
});

test('a superseded road response cannot release the current request controller', async (t) => {
  const pending = [];
  const { layer, viewer, move, tick } = setup(t, (bounds, { signal }) => {
    const result = deferred();
    pending.push({ ...result, bounds, signal });
    return result.promise;
  });
  layer.enable(viewer);
  await tick(400);
  move(-0.1276, 51.5072);
  await tick(400);
  assert.equal(pending.length, 2);
  assert.equal(pending[0].signal.aborted, true);
  pending[0].resolve(roads(pending[0].bounds));
  await tick(0);
  layer.disable(viewer);
  assert.equal(
    pending[1].signal.aborted,
    true,
    'disable must still cancel the destination request',
  );
  pending[1].resolve(roads(pending[1].bounds));
  await tick(0);
  assert.equal(layer.getStats().count, 0);
  assert.equal(layer.getStats().loading, false);
});

test('leaving traffic altitude cancels queued and in-flight work', async (t) => {
  const pending = [];
  const { layer, viewer, move, tick } = setup(t, (bounds, { signal }) => {
    const result = deferred();
    pending.push({ ...result, bounds, signal });
    return result.promise;
  });
  layer.enable(viewer);
  move(-40, 40, 1000000);
  await tick(400);
  assert.equal(
    pending.length,
    0,
    'a departing city debounce must not fetch above traffic altitude',
  );
  move(-0.1276, 51.5072);
  await tick(400);
  assert.equal(pending.length, 1);
  move(-40, 40, 1000000);
  assert.equal(pending[0].signal.aborted, true);
  pending[0].resolve(roads(pending[0].bounds));
  await tick(0);
  assert.equal(layer.getStats().count, 0);
  assert.equal(layer.getStats().loading, false);
});

test('arrival below the camera change threshold loads the final city and unsubscribes on disable', async (t) => {
  const seen = [];
  const { layer, viewer, tick } = setup(t, async (bounds) => {
    seen.push(bounds);
    return roads(bounds);
  });
  // The camera port listens for itself; the layer's own listeners go.
  const ported = {
    moveEnd: viewer.camera.moveEnd.numberOfListeners,
    changed: viewer.camera.changed.numberOfListeners,
  };
  layer.enable(viewer);
  assert.ok(viewer.camera.moveEnd.numberOfListeners > ported.moveEnd);
  assert.ok(viewer.camera.changed.numberOfListeners > ported.changed);
  await tick(400);
  viewer.camera.positionCartographic = Cesium.Cartographic.fromDegrees(
    -0.1276,
    51.5072,
    3200,
  );
  viewer.camera.moveEnd.raiseEvent();
  await tick(400);
  assert.ok(seen.some((bounds) => bounds.south > 50));
  layer.disable(viewer);
  assert.equal(viewer.camera.moveEnd.numberOfListeners, ported.moveEnd);
  assert.equal(viewer.camera.changed.numberOfListeners, ported.changed);
});

test('the layer animates on the frame port and leaves the shared camera threshold alone', async (t) => {
  const frames = [];
  const frame = {
    on(phase, cb) {
      const entry = { phase, cb };
      frames.push(entry);
      return () => frames.splice(frames.indexOf(entry), 1);
    },
    requestRender() {},
  };
  const { layer, viewer, tick } = setup(
    t,
    async (bounds) => roads(bounds),
    undefined,
    { frame },
  );
  layer.enable(viewer);
  assert.deepEqual(
    frames.map((f) => f.phase),
    ['preRender'],
  );
  assert.equal(
    viewer.camera.percentageChanged,
    0.5,
    'the shared threshold is left alone',
  );
  await tick(400);
  layer.disable(viewer);
  assert.equal(frames.length, 0);
});

test('the camera tells the layer once the view has moved 5%', (t) => {
  const noop = () => {};
  const calls = [];
  const lifecycle = createLifecycle({
    state: { _loadGeneration: 0 },
    services: {},
    source: {},
    parts: {
      animation: { animate: noop, clearDots: noop, syncRenderDemand: noop },
      viewport: { onCameraChanged: (options) => calls.push(options) },
      ingestion: { cancelActiveFetch: noop },
    },
  }).methods;
  const camera = fakeCameraPort({ pose: { height: 1000 } });
  const viewer = {};
  t.after(
    bindRenderer(viewer, {
      camera: camera.port,
      frame: { on: () => noop, requestRender: noop },
    }),
  );
  t.mock.timers.enable({ apis: ['setInterval'] });
  lifecycle.enable(viewer);
  calls.length = 0;
  camera.stepChanged();
  camera.setPose({ position: { x: 30, y: 0, z: 0 } });
  camera.stepChanged();
  assert.equal(calls.length, 0, '3% is not enough');
  camera.setPose({ position: { x: 70, y: 0, z: 0 } });
  camera.stepChanged();
  assert.deepEqual(calls, [undefined], '7% is, debounced as a camera move');
  camera.emit('moveEnd');
  assert.deepEqual(calls[1], { immediate: true }, 'arrival is immediate');
  lifecycle.disable(viewer);
  assert.equal(camera.listenerCount('changed'), 0);
  assert.equal(camera.listenerCount('moveEnd'), 0);
});

test('parked failures back off and disabling cancels the scheduled retry', async (t) => {
  let calls = 0;
  const { layer, viewer, tick } = setup(t, async () => {
    calls++;
    throw new Error('temporary Overpass outage');
  });
  layer.enable(viewer);
  await tick(400);
  assert.equal(calls, 1);
  assert.equal(layer.getStats().loading, false);
  assert.equal(layer.getStats().error, 'OpenFreeMap tiles unavailable');
  await tick(1500);
  await tick(400);
  assert.equal(calls, 2);
  await tick(1500);
  await tick(400);
  assert.equal(calls, 2, 'second failure waits longer than the first');
  layer.disable(viewer);
  await tick(60000);
  assert.equal(calls, 2);
  assert.equal(layer.getStats().error, null);
});

test('not-configured roads stop both parked retries and the enable-time kick', async (t) => {
  let requests = 0;
  const h = setup(t, async () => {
    requests++;
    return {
      ok: false,
      status: 503,
      headers: new Headers(),
      json: async () => ({ code: 'OVERPASS_NOT_CONFIGURED', retryable: false }),
    };
  });
  h.layer.enable(h.viewer);
  await h.tick(400);
  await h.tick(60_000);
  assert.equal(requests, 1);
  assert.equal(h.layer.getStats().loading, false);
  assert.match(h.layer.getStats().loadingLabel, /UNAVAILABLE/);
});

test('a declined road request reaches the row as the reason, not as a shrug', async (t) => {
  let status = 406;
  const { layer, viewer, tick } = setup(t, async () => ({ ok: false, status }));
  layer.enable(viewer);
  await tick(400);
  assert.equal(
    layer.getStats().error,
    'OpenFreeMap tiles unavailable (HTTP 406)',
  );

  status = 429;
  for (let i = 0; i < 20; i++) await tick(1500);
  assert.equal(
    layer.getStats().error,
    'OpenFreeMap tiles rate-limited',
    'a rate limit is a different instruction to the reader than a refusal',
  );
});

test('an unclassified road failure keeps the general line', async (t) => {
  const { layer, viewer, tick } = setup(t, async () => {
    throw new Error('socket hang up');
  });
  layer.enable(viewer);
  await tick(400);
  assert.equal(layer.getStats().error, 'OpenFreeMap tiles unavailable');
});

test('a stalled TomTom status never blocks road acquisition or first simulated dots', async (t) => {
  let calls = 0;
  const { layer, viewer, tick } = setup(
    t,
    async (box) => {
      calls++;
      return roads(box);
    },
    () => new Promise(() => {}),
  );
  // The source contract is exercised independently of status by the production
  // load path; the real source status cancellation case is in source.test.
  layer.enable(viewer);
  await tick(400);
  await tick(2000);
  assert.ok(calls > 0);
  assert.ok(layer.getStats().count > 0);
});

test('explicit enable starts roads without the camera debounce', async (t) => {
  let calls = 0;
  const { layer, viewer, tick } = setup(t, async (box) => {
    calls++;
    return roads(box);
  });
  layer.enable(viewer);
  await tick(0);
  assert.ok(calls > 0, 'the first load starts before 320 ms');
});

test('moveEnd starts the destination request without another gesture debounce', async (t) => {
  let calls = 0;
  const { layer, viewer, move, tick } = setup(t, async (bounds) => {
    calls++;
    return roads(bounds);
  });
  layer.enable(viewer);
  await tick(400);
  const before = calls;
  move(-0.1276, 51.5072);
  await tick(0);
  assert.ok(calls > before, 'arrival loads in the next task, before 320 ms');
});

/** A loaded layer whose camera starts moving, and a way to step it on. */
async function movingLayer(t) {
  const centers = [];
  const kit = setup(t, async (bounds) => {
    centers.push((bounds.west + bounds.east) / 2);
    return roads(bounds);
  });
  const { layer, viewer, tick, until } = kit;
  const { camera } = viewer;
  layer.enable(viewer);
  await tick(400);
  assert.ok(await until(() => layer.getStats().count > 0), 'roads are drawn');
  await tick(2000);
  let lon = -97.744;
  // One slow step of a moving view: far enough for new roads, and longer than
  // the debounce before the next.
  const step = async (ms = 200) => {
    lon += 0.03;
    camera.positionCartographic = Cesium.Cartographic.fromDegrees(
      lon,
      30.267,
      3200,
    );
    camera.changed.raiseEvent();
    await tick(ms);
  };
  centers.length = 0;
  return { ...kit, camera, centers, step, lon: () => lon };
}

test('a slow stretch of a drag loads nothing; coming to rest loads the final view at once', async (t) => {
  const { camera, centers, step, tick, lon } = await movingLayer(t);
  camera.moveStart.raiseEvent();
  for (let i = 0; i < 10; i++) await step();
  assert.deepEqual(centers, [], 'the view is still moving');
  camera.moveEnd.raiseEvent();
  await tick(0);
  assert.ok(centers.length > 0, 'the final view loads');
  assert.ok(centers.every((center) => Math.abs(center - lon()) < 0.01));
});

test('a view that never comes to rest still loads roads every few seconds', async (t) => {
  const { camera, centers, step } = await movingLayer(t);
  camera.moveStart.raiseEvent();
  // 20 seconds behind a moving target.
  for (let i = 0; i < 100; i++) await step();
  const places = new Set(centers.map((center) => center.toFixed(2)));
  assert.ok(places.size >= 3 && places.size <= 4, `${places.size} loads`);
});

test('a view that changes too often to settle still loads roads', async (t) => {
  const { camera, centers, step } = await movingLayer(t);
  camera.moveStart.raiseEvent();
  // 12 seconds with no gap as long as the debounce.
  for (let i = 0; i < 120; i++) await step(100);
  assert.equal(new Set(centers.map((center) => center.toFixed(2))).size, 2);
});

test('a followed view that stands still does not load again', async (t) => {
  const { camera, centers, tick, step } = await movingLayer(t);
  camera.moveStart.raiseEvent();
  await step();
  await tick(5000);
  assert.ok(centers.length > 0, 'the change loads once its wait is over');
  centers.length = 0;
  // It drifts by less than the changed event reports, and never rests.
  for (let i = 0; i < 4; i++) {
    camera.positionCartographic.longitude += 1e-6;
    await tick(5000);
  }
  assert.deepEqual(centers, []);
});

test('a view moving with no roads drawn loads as soon as it slows', async (t) => {
  const { layer, viewer, camera, centers, step } = await movingLayer(t);
  layer.disable(viewer);
  camera.positionCartographic = Cesium.Cartographic.fromDegrees(0, 0, 1e6);
  layer.enable(viewer);
  camera.moveStart.raiseEvent();
  centers.length = 0;
  await step();
  assert.ok(centers.length > 0);
});

test('the change that starts a move loads though nothing after it is large enough to report', async (t) => {
  const { camera, centers, step, tick } = await movingLayer(t);
  // The renderer reports the change first, then the start of the move.
  await step(0);
  camera.moveStart.raiseEvent();
  await tick(200);
  assert.deepEqual(centers, [], 'the view is still moving');
  await tick(5000);
  assert.ok(centers.length > 0);
});

test('a fast move with no roads drawn waits for a slow stretch', async (t) => {
  const { layer, viewer, camera, centers, step } = await movingLayer(t);
  layer.disable(viewer);
  camera.positionCartographic = Cesium.Cartographic.fromDegrees(0, 0, 1e6);
  layer.enable(viewer);
  camera.moveStart.raiseEvent();
  centers.length = 0;
  for (let i = 0; i < 20; i++) await step(100);
  assert.deepEqual(centers, []);
  await step();
  assert.ok(centers.length > 0);
});

test('turning the layer off drops a load that waits for the view to rest', async (t) => {
  const { layer, viewer, camera, centers, step, tick } = await movingLayer(t);
  camera.moveStart.raiseEvent();
  await step();
  layer.disable(viewer);
  camera.moveStart.raiseEvent();
  layer.enable(viewer);
  await tick(400);
  centers.length = 0;
  // Nothing of the move before is left: a timer would load this view.
  camera.positionCartographic = Cesium.Cartographic.fromDegrees(
    -97.5,
    30.267,
    3200,
  );
  await tick(20000);
  assert.deepEqual(centers, []);
});

test('traffic surface observers belong to enable and leave no listener after disable or destroy', async (t) => {
  const { layer, viewer, tick } = setup(t, async (bounds) => roads(bounds));
  viewer.camera.viewMatrix = Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY);
  viewer.camera.frustum = {
    projectionMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
  };
  viewer.scene.camera = viewer.camera;
  viewer.scene.postRender = new Cesium.Event();
  assert.equal(viewer.scene.postRender.numberOfListeners, 0);
  for (let i = 0; i < 3; i++) {
    layer.enable(viewer);
    layer.enable(viewer);
    assert.equal(viewer.scene.postRender.numberOfListeners, 1);
    viewer.scene.postRender.raiseEvent();
    await tick(1);
    layer.disable(viewer);
    assert.equal(viewer.scene.postRender.numberOfListeners, 0);
    await tick(5000);
    assert.equal(
      viewer.scene.postRender.numberOfListeners,
      0,
      'late work cannot resubscribe',
    );
  }
  layer.enable(viewer);
  assert.equal(viewer.scene.postRender.numberOfListeners, 1);
  layer.destroy(viewer);
  assert.equal(viewer.scene.postRender.numberOfListeners, 0);
  assert.equal(viewer.scene.preRender.numberOfListeners, 0);
});

test('coverage changes at the same center reload and disabling invalidates coverage without dropping source caches', async (t) => {
  const calls = [];
  const { layer, viewer, tick } = setup(t, async (bounds) => {
    calls.push(bounds);
    return roads(bounds);
  });
  layer.enable(viewer);
  await tick(1000);
  await tick(2000);
  assert.ok(layer.getStats().count > 0);
  const before = calls.length;
  layer.disable(viewer);
  layer.enable(viewer);
  await tick(1000);
  await tick(2000);
  assert.ok(layer.getStats().count > 0, 'enable must repaint the same view');
  assert.ok(calls.length >= before);
});

test('a settled footprint loads new tiles even when the camera centre stays put', async (t) => {
  const seen = [];
  // The footprint asks the query port where the reticle meets the ground.
  const query = {
    pickEllipsoid: (x, y) =>
      viewer.camera.pickEllipsoid({ x, y }, Cesium.Ellipsoid.WGS84),
    pickRay: () => null,
  };
  const { layer, viewer, tick, until } = setup(
    t,
    async (bounds, { majorOnly, coverage }) => {
      if (!majorOnly) seen.push({ ...bounds, coverage });
      return roads(bounds);
    },
    undefined,
    { query },
  );
  layer.setParams({ roadMode: 'osm' });
  let reach = 0.005;
  const camera = viewer.camera;
  camera.heading = 0;
  camera.pitch = -Math.PI / 2;
  camera.pickEllipsoid = (pixel, ellipsoid, result) =>
    Cesium.Cartesian3.fromDegrees(
      -97.744 + (pixel.x - 50) / 10000,
      30.267 + (pixel.y / 100) * reach,
      0,
      ellipsoid,
      result,
    );
  layer.enable(viewer);
  await tick(400);
  assert.ok(await until(() => seen.length > 0), 'the first view loads');
  assert.equal(seen.length, 1);
  const firstKey = seen[0].coverage.key;
  camera.changed.raiseEvent();
  // The final flight step occurs below the changed-event threshold.
  reach = 0.08;
  camera.pitch = -Math.PI / 12;
  await tick(400);
  assert.ok(await until(() => seen.length > 1), 'the settled view loads');
  assert.equal(seen.length, 2);
  assert.notEqual(seen[1].coverage.key, firstKey);
  assert.ok(
    seen[1].north > 30.33,
    'sample the final view when the debounce fires',
  );
  camera.moveEnd.raiseEvent();
  await tick(400);
  assert.equal(
    seen.length,
    2,
    'an identical settled footprint does not reload',
  );
});

test('partial coverage retries while coarse roads render, then stops after three retries', async (t) => {
  let calls = 0;
  const { layer, viewer, tick } = setup(t, async (bounds) => {
    calls++;
    const response = roads(bounds);
    const data = await response.json();
    return { ok: true, json: async () => ({ ...data, partial: true }) };
  });
  layer.enable(viewer);
  await tick(400);
  await tick(0);
  assert.ok(layer.getStats().count > 0);
  const initial = calls;
  for (let i = 0; i < 12; i++) {
    await tick(30000);
    await tick(400);
  }
  assert.equal(calls, initial * 4, 'initial load plus three bounded retries');
  assert.ok(layer.getStats().count > 0);
});

test('an unready surface waits for drawn frames through the frame port, then refines once', async (t) => {
  const listeners = new Set();
  // The drawn frames; the animation runs on preRender.
  const frame = {
    on(phase, cb) {
      if (phase === 'preRender') return () => {};
      assert.equal(phase, 'postRender');
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    requestRender() {},
  };
  const { layer, viewer, tick } = setup(
    t,
    async (bounds) => roads(bounds),
    undefined,
    { frame },
  );
  // The rendered-frame observer records on the frame port too, from the
  // camera's matrices.
  viewer.camera.viewMatrix = Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY);
  viewer.camera.frustum = {
    projectionMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
  };
  const drawn = (n) => {
    for (const cb of [...listeners]) cb({ frame: n });
  };
  let samples = 0;
  viewer.scene.globe.getHeight = () => (samples++, 0);
  viewer.scene.globe.tilesLoaded = false;
  layer.enable(viewer);
  // The observer, while the layer is enabled.
  const observer = listeners.size;
  assert.equal(observer, 1);
  const waiting = () => listeners.size - observer;
  await tick(400);
  await tick(400);
  assert.equal(waiting(), 1, 'a drawn frame is awaited');
  drawn(1);
  await tick(400);
  assert.equal(waiting(), 1, 'still loading: keep waiting');
  // The frame that finishes loading refines.
  viewer.scene.globe.tilesLoaded = true;
  const before = samples;
  drawn(2);
  assert.equal(waiting(), 0, 'a ready frame starts the refinement');
  await tick(400);
  await tick(400);
  assert.ok(samples > before, 'the refinement samples the surface again');
  const after = samples;
  await tick(5000);
  assert.equal(waiting(), 0, 'and refines only once');
  assert.equal(samples, after);
  layer.disable(viewer);
  await tick(5000);
  assert.equal(listeners.size, 0, 'late work cannot resubscribe');
});

test('disabling while a refinement waits drops its frame listener', async (t) => {
  const listeners = new Set();
  const frame = {
    on(phase, cb) {
      if (phase === 'preRender') return () => {};
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    requestRender() {},
  };
  const { layer, viewer, tick } = setup(
    t,
    async (bounds) => roads(bounds),
    undefined,
    { frame },
  );
  viewer.scene.globe.tilesLoaded = false;
  layer.enable(viewer);
  await tick(400);
  await tick(400);
  assert.equal(listeners.size, 1);
  layer.disable(viewer);
  assert.equal(listeners.size, 0);
  await tick(5000);
  assert.equal(listeners.size, 0, 'late work cannot resubscribe');
});
