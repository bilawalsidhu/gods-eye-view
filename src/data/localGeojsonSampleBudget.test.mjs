import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GROUND_SAMPLE_BUDGET_MS,
  GROUND_SAMPLE_MAX_ARMED_RETRIES,
  GROUND_SAMPLE_MAX_PER_FRAME,
  createLocalGeoJsonLayer as createLayer,
} from './localGeojsonCore.js';
import { localGeoJsonServices } from '../app/localGeojsonServices.js';
import {
  parseGeojsonLines,
  parseGeojsonLinesAsync,
} from '../sources/infrastructureData.js';
import {
  installRenderGovernor,
  getRenderGovernorDiagnostics,
  _resetRenderGovernorForTest,
} from '../renderGovernor.js';
import { getContextStore } from './contextStore.js';
import { readEntityRecord } from './entityRecords.js';
import { framePortFor } from '../testSupport/fakeFramePort.mjs';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';
import { toLonLatH } from '../geo/ellipsoid.js';

const createLocalGeoJsonLayer = ({ services = null, ...options }) =>
  createLayer(options, {
    ...localGeoJsonServices,
    overlayHost: options.overlayHost ?? localGeoJsonServices.overlayHost,
    ...(services || {}),
  });

function installFakeClock(t, startMs = 1_000_000) {
  const original = performance.now;
  let nowMs = startMs;
  performance.now = () => nowMs;
  t.after(() => {
    performance.now = original;
  });
  return {
    get now() {
      return nowMs;
    },
    advance(ms) {
      nowMs += ms;
    },
  };
}

function makePointFeature(id, lon, lat, name = `Site ${id}`) {
  return {
    type: 'Feature',
    id,
    properties: { name },
    geometry: { type: 'Point', coordinates: [lon, lat] },
  };
}

async function createBudgetHarness(
  t,
  {
    features,
    sampleHeightSupported = true,
    sampleHeight = () => 125,
    eye = { lon: -77.45, lat: 38.95, height: 15_000 },
    layerOptions = null,
    selectedContext = null,
  },
) {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => features.map((f) => JSON.stringify(f)).join('\n'),
  });
  const hadWindow = globalThis.window !== undefined;
  if (!hadWindow) {
    globalThis.window = {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
    };
  }
  const viewer = {};
  const fake = bindFakeGroundRenderer(viewer, {
    sampleHeight: sampleHeightSupported,
    surface: sampleHeight,
    eye,
  });
  const layer = createLocalGeoJsonLayer({
    id: 'local-datacenters',
    url: '/datacenters.geojsonl',
    name: 'Datacenters',
    color: '#ffc83d',
    overlayHost: { setVisible() {}, setEntries() {}, clearSource() {} },
    projectToWindow: () => ({ x: 400, y: 300 }),
    inputFor: () => ({
      onClick: () => () => {},
      suspendCamera: () => () => {},
    }),
    services: selectedContext
      ? { getSelectedEntityContext: () => selectedContext() }
      : null,
    ...(layerOptions || {}),
  });
  t.after(() => {
    layer.destroy(viewer);
    fake.unbind();
    if (!hadWindow && originalWindow === undefined) delete globalThis.window;
    else if (!hadWindow) globalThis.window = originalWindow;
  });
  try {
    await layer.enable(viewer);
  } finally {
    globalThis.fetch = originalFetch;
  }
  return {
    layer,
    viewer,
    fake,
    stemBaseHeight(id) {
      const stem = fake.set('stems').items.get(id);
      if (!stem) return null;
      return Math.round(toLonLatH(stem.positions[0]).height * 1000) / 1000 || 0;
    },
    groundedCount(expectedHeight) {
      let count = 0;
      for (const stem of fake.set('stems').items.values()) {
        const h = toLonLatH(stem.positions[0]).height;
        if (Math.abs(h - expectedHeight) < 0.05) count += 1;
      }
      return count;
    },
    contextHeight(id) {
      const stem = fake.set('stems').items.get(id);
      const contextId = readEntityRecord(stem?.meta)?.contextId;
      const pos = getContextStore().entities.get(contextId)?.targetPosition;
      return pos ? Math.round(toLonLatH(pos).height * 1000) / 1000 || 0 : null;
    },
  };
}

test('per-frame ground sample cap is enforced on initial refresh and budget-continuation retry path', async (t) => {
  const features = Array.from({ length: 24 }, (_, i) =>
    makePointFeature(`dc-${i}`, -77.45 + (i - 12) * 0.004, 38.95, `DC ${i}`),
  );
  const env = await createBudgetHarness(t, {
    features,
    sampleHeightSupported: true,
    sampleHeight: () => 140,
    layerOptions: {
      markerStyle: 'badge',
      badgeGlyph: 'datacenter',
      atlasTiers: { metroStemPx: 30 },
    },
  });
  const clock = installFakeClock(t);

  // Frame 1 (initial refreshStemGeometry walk via updateLocalStemGeometry):
  env.fake.preRender.raise();
  assert.equal(
    env.fake.sampleCalls.count,
    GROUND_SAMPLE_MAX_PER_FRAME,
    'initial geometry walk must respect per-frame sample cap',
  );
  assert.equal(env.groundedCount(140), GROUND_SAMPLE_MAX_PER_FRAME);

  // Frame 2 (16 ms later: budget continuation runs without waiting 450 ms or 2 s):
  const beforeF2 = env.fake.sampleCalls.count;
  clock.advance(16);
  env.fake.preRender.raise();
  assert.equal(
    env.fake.sampleCalls.count - beforeF2,
    GROUND_SAMPLE_MAX_PER_FRAME,
    'continuation walk must also respect per-frame sample cap',
  );
  assert.equal(env.groundedCount(140), GROUND_SAMPLE_MAX_PER_FRAME * 2);
});

test('per-frame ground sample cap is enforced on Atlas stemsOnly animation frames', async (t) => {
  const features = Array.from({ length: 18 }, (_, i) =>
    makePointFeature(`st-${i}`, -77.45 + (i - 9) * 0.003, 38.95, `ST ${i}`),
  );
  const env = await createBudgetHarness(t, {
    features,
    sampleHeightSupported: true,
    sampleHeight: () => null,
    eye: { lon: -77.45, lat: 38.95, height: 15_000 },
    layerOptions: {
      markerStyle: 'badge',
      badgeGlyph: 'datacenter',
      atlasTiers: { metroStemPx: 30 },
    },
  });
  const clock = installFakeClock(t);

  // Drain the initial failed sweep so _groundBudgetContinuation is false.
  env.fake.preRender.raise();
  for (let i = 0; i < 6; i++) {
    clock.advance(16);
    env.fake.preRender.raise();
  }

  // Advance past the 2 s cooldown, then trigger a pure stemsOnly frame (< 450 ms
  // since last visibility update) by starting a metro-tier altitude change.
  clock.advance(2_100);
  env.fake.setEye(-77.45, 38.95, 30_000); // above metro tier -> stems flush
  env.fake.preRender.raise();
  // Now drop into metro tier and advance 16 ms (< 450 ms) with surface ready:
  // stemsOnly runs because stemMoved is true while !due && !tierChanged.
  env.fake.setSurface(() => 95);
  env.fake.setEye(-77.45, 38.95, 15_000);
  clock.advance(16);
  const beforeStemsOnly = env.fake.sampleCalls.count;
  env.fake.preRender.raise();
  assert.equal(
    env.fake.sampleCalls.count - beforeStemsOnly,
    GROUND_SAMPLE_MAX_PER_FRAME,
    'stemsOnly path must enforce the shared per-frame sample cap',
  );
  assert.equal(env.groundedCount(95), GROUND_SAMPLE_MAX_PER_FRAME);
});

test('wall-clock sample budget stops further samples on slow frames without stamping deferred records', async (t) => {
  const clock = installFakeClock(t);
  const features = Array.from({ length: 12 }, (_, i) =>
    makePointFeature(`slow-${i}`, -77.45 + i * 0.002, 38.95),
  );
  const env = await createBudgetHarness(t, {
    features,
    sampleHeightSupported: true,
    sampleHeight: () => {
      // Simulate a slow GPU readback exceeding GROUND_SAMPLE_BUDGET_MS.
      clock.advance(GROUND_SAMPLE_BUDGET_MS + 1);
      return 88;
    },
  });

  env.fake.preRender.raise();
  assert.equal(
    env.fake.sampleCalls.count,
    1,
    'a single sample exceeding GROUND_SAMPLE_BUDGET_MS must stop further samples this frame',
  );
  assert.equal(env.groundedCount(88), 1);

  // Next frame (only 16 ms later, NOT 2 s cooldown) must immediately sample the next pin.
  clock.advance(16);
  env.fake.preRender.raise();
  assert.equal(env.fake.sampleCalls.count, 2);
  assert.equal(env.groundedCount(88), 2);
});

test('shared per-frame budget caps total samples across multiple layers on one viewer frame', async (t) => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const dcFeatures = Array.from({ length: 10 }, (_, i) =>
    makePointFeature(`dc-${i}`, -77.45 + i * 0.002, 38.95),
  );
  const damFeatures = Array.from({ length: 10 }, (_, i) =>
    makePointFeature(`dam-${i}`, -77.45 + i * 0.002, 38.96),
  );
  globalThis.fetch = async (url) => ({
    ok: true,
    status: 200,
    text: async () =>
      (String(url).includes('dams') ? damFeatures : dcFeatures)
        .map((f) => JSON.stringify(f))
        .join('\n'),
  });
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
  };
  const viewer = {};
  const fake = bindFakeGroundRenderer(viewer, {
    sampleHeight: true,
    surface: () => 110,
    eye: { lon: -77.45, lat: 38.95, height: 15_000 },
  });
  const makeLayer = (id, url) =>
    createLocalGeoJsonLayer({
      id,
      url,
      name: id,
      color: '#ffc83d',
      overlayHost: { setVisible() {}, setEntries() {}, clearSource() {} },
      projectToWindow: () => ({ x: 400, y: 300 }),
      inputFor: () => ({
        onClick: () => () => {},
        suspendCamera: () => () => {},
      }),
    });
  const layerA = makeLayer('local-datacenters', '/datacenters.geojsonl');
  const layerB = makeLayer('local-dams', '/dams.geojsonl');
  t.after(() => {
    layerA.destroy(viewer);
    layerB.destroy(viewer);
    fake.unbind();
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });
  try {
    await layerA.enable(viewer);
    await layerB.enable(viewer);
  } finally {
    globalThis.fetch = originalFetch;
  }

  const clock = installFakeClock(t);
  fake.preRender.raise({ frame: 1 });
  assert.equal(
    fake.sampleCalls.count,
    GROUND_SAMPLE_MAX_PER_FRAME,
    'two layers on the same viewer frame share one per-frame sample cap',
  );

  // Subsequent frames converge both layers cleanly.
  for (let frame = 2; frame <= 6; frame++) {
    clock.advance(16);
    fake.preRender.raise({ frame });
  }
  assert.equal(fake.sampleCalls.count, 20);
});

test('selected and nearest visible pins are grounded first within the per-frame budget', async (t) => {
  // All pins sit inside the 15 km nadir frustum (~8.6 km half-width ≈ 0.09° lon).
  // Place farther pins FIRST in dataset order so naive iteration would sample them first.
  const features = [
    makePointFeature('far-0', -77.52, 38.95, 'Far 0'),
    makePointFeature('far-1', -77.515, 38.95, 'Far 1'),
    makePointFeature('far-2', -77.51, 38.95, 'Far 2'),
    makePointFeature('far-selected', -77.505, 38.95, 'Selected Far'),
    makePointFeature('mid-0', -77.48, 38.95, 'Mid 0'),
    makePointFeature('mid-1', -77.475, 38.95, 'Mid 1'),
    makePointFeature('near-3', -77.458, 38.95, 'Near 3'),
    makePointFeature('near-2', -77.454, 38.95, 'Near 2'),
    makePointFeature('near-1', -77.452, 38.95, 'Near 1'),
    makePointFeature('near-0', -77.45, 38.95, 'Near 0'),
  ];
  const selected = {
    layerId: 'local-datacenters',
    id: 'local-datacenters:far-selected',
  };
  const env = await createBudgetHarness(t, {
    features,
    sampleHeightSupported: true,
    sampleHeight: () => 222,
    eye: { lon: -77.45, lat: 38.95, height: 15_000 },
    selectedContext: () => selected,
  });
  installFakeClock(t);

  env.fake.preRender.raise();
  assert.equal(env.fake.sampleCalls.count, GROUND_SAMPLE_MAX_PER_FRAME);

  // Frame 1 must ground the selected pin + the (GROUND_SAMPLE_MAX_PER_FRAME - 1) nearest pins.
  assert.equal(
    env.stemBaseHeight('far-selected'),
    222,
    'selected pin must be grounded on the very first frame regardless of distance',
  );
  const expectedNearest = ['near-0', 'near-1', 'near-2', 'near-3'].slice(
    0,
    GROUND_SAMPLE_MAX_PER_FRAME - 1,
  );
  for (const id of expectedNearest) {
    assert.equal(
      env.stemBaseHeight(id),
      222,
      `nearest visible pin ${id} must be grounded within Frame 1 budget`,
    );
  }
  assert.equal(
    env.stemBaseHeight('far-0'),
    0,
    'far unselected pin appearing first in file order must be deferred',
  );
});

test('parked camera converges > 150 pins across consecutive frames without hitting 2 s cooldown or exhausting retry arms', async (t) => {
  // Pick a pin count strictly larger than GROUND_SAMPLE_MAX_ARMED_RETRIES * GROUND_SAMPLE_MAX_PER_FRAME
  // so any bug that increments _groundRetryArms on budget-deferred frames would stall early.
  const pinCount =
    GROUND_SAMPLE_MAX_ARMED_RETRIES * GROUND_SAMPLE_MAX_PER_FRAME + 25;
  const features = Array.from({ length: pinCount }, (_, i) => {
    const col = i % 20;
    const row = Math.floor(i / 20);
    return makePointFeature(
      `pin-${i}`,
      -77.48 + col * 0.003,
      38.92 + row * 0.003,
    );
  });

  _resetRenderGovernorForTest();
  let renderRequests = 0;
  const governorScene = {
    requestRender() {
      renderRequests += 1;
    },
  };
  installRenderGovernor(framePortFor(governorScene));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = installFakeClock(t);
  t.after(() => _resetRenderGovernorForTest());

  const env = await createBudgetHarness(t, {
    features,
    sampleHeightSupported: true,
    sampleHeight: () => 175,
    eye: { lon: -77.45, lat: 38.95, height: 15_000 },
  });
  renderRequests = 0;

  // Pump parked-camera frames at 16 ms (well below both 450 ms walk throttle and 2 s miss cooldown).
  // Do NOT tick 2 s timers — convergence must proceed solely from deferred frame requests.
  let frames = 0;
  const maxFrames = Math.ceil(pinCount / GROUND_SAMPLE_MAX_PER_FRAME) + 2;
  env.fake.preRender.raise();
  frames += 1;
  while (renderRequests > 0 && frames < maxFrames) {
    renderRequests = 0;
    clock.advance(16);
    env.fake.preRender.raise();
    frames += 1;
  }

  assert.equal(
    env.groundedCount(175),
    pinCount,
    `all ${pinCount} visible pins must converge on a parked camera without exhausting retry arms`,
  );
  assert.equal(
    frames,
    Math.ceil(pinCount / GROUND_SAMPLE_MAX_PER_FRAME),
    'convergence takes exactly ceil(N / GROUND_SAMPLE_MAX_PER_FRAME) consecutive frames',
  );
  assert.equal(
    renderRequests,
    0,
    'once all visible pins are grounded, no further render frames are requested',
  );
  // Ticking timers afterwards also produces zero late retry renders.
  t.mock.timers.tick(5_000);
  assert.equal(renderRequests, 0);
});

test('when all samples fail, budget sweeps do not exhaust retry arms prematurely and still stop after GROUND_SAMPLE_MAX_ARMED_RETRIES rounds', async (t) => {
  const pinCount = GROUND_SAMPLE_MAX_PER_FRAME * 3; // 3 frames per sweep
  const features = Array.from({ length: pinCount }, (_, i) =>
    makePointFeature(`miss-${i}`, -77.45 + i * 0.002, 38.95),
  );

  _resetRenderGovernorForTest();
  let renderRequests = 0;
  const governorScene = {
    requestRender() {
      renderRequests += 1;
    },
  };
  installRenderGovernor(framePortFor(governorScene));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = installFakeClock(t);
  t.after(() => _resetRenderGovernorForTest());

  const env = await createBudgetHarness(t, {
    features,
    sampleHeightSupported: true,
    sampleHeight: () => null, // tiles never ready
    eye: { lon: -77.45, lat: 38.95, height: 15_000 },
  });
  renderRequests = 0;

  let rounds = 0;
  for (let round = 0; round < GROUND_SAMPLE_MAX_ARMED_RETRIES + 5; round++) {
    // Run the sweep for this round.
    env.fake.preRender.raise();
    let sweepFrames = 1;
    while (renderRequests > 0 && sweepFrames < 10) {
      renderRequests = 0;
      clock.advance(16);
      env.fake.preRender.raise();
      sweepFrames += 1;
    }
    if (round < GROUND_SAMPLE_MAX_ARMED_RETRIES) {
      assert.equal(
        sweepFrames,
        3,
        `round ${round} must sweep all deferred pins across 3 budgeted frames`,
      );
    }
    // Wait for the 2 s miss-retry timer to fire.
    renderRequests = 0;
    clock.advance(2_100);
    t.mock.timers.tick(2_100);
    if (renderRequests > 0) {
      rounds += 1;
      renderRequests = 0;
    } else {
      break;
    }
  }

  assert.equal(
    rounds,
    GROUND_SAMPLE_MAX_ARMED_RETRIES,
    'failed sweeps must arm exactly GROUND_SAMPLE_MAX_ARMED_RETRIES 2 s retry rounds before going idle',
  );
  assert.ok(
    getRenderGovernorDiagnostics().recentRequests.some((entry) =>
      entry.reason.startsWith('local-ground-retry:'),
    ),
  );
});

test('parseGeojsonLinesAsync matches parseGeojsonLines exactly across edge cases', async () => {
  const sample = [
    '',
    '  ',
    JSON.stringify(makePointFeature('a', -77.45, 38.95, 'Alpha')),
    '\t',
    `${JSON.stringify(makePointFeature('b', -122.4, 37.79, 'Beta'))}\r`,
    JSON.stringify(makePointFeature('c', 2.35, 48.85, 'Gamma')),
    '',
  ].join('\n');

  assert.deepEqual(
    await parseGeojsonLinesAsync(sample),
    parseGeojsonLines(sample),
  );
  assert.deepEqual(await parseGeojsonLinesAsync(''), parseGeojsonLines(''));
  assert.deepEqual(
    await parseGeojsonLinesAsync('{"id":1}'),
    parseGeojsonLines('{"id":1}'),
  );
  await assert.rejects(
    parseGeojsonLinesAsync('{"id":1}\n{not-json}\n'),
    (error) => error?.name === 'SyntaxError',
  );
});

test('parseGeojsonLinesAsync yields on 5,000-line GeoJSONL with max synchronous chunk duration < 15 ms', async () => {
  const lineCount = 5_000;
  const lines = new Array(lineCount);
  for (let i = 0; i < lineCount; i++) {
    lines[i] = JSON.stringify({
      type: 'Feature',
      id: `dc-${i}`,
      properties: {
        name: `Metro Facility Campus ${i}`,
        tags: {
          operator: `Operator ${i % 40}`,
          'capacity:it_load': `${10 + (i % 90)} MW`,
          building: 'data_center',
          addr_city: 'Ashburn',
        },
      },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-77.45 + (i % 100) * 0.001, 38.95 + Math.floor(i / 100) * 0.001],
            [-77.449 + (i % 100) * 0.001, 38.95 + Math.floor(i / 100) * 0.001],
            [-77.449 + (i % 100) * 0.001, 38.951 + Math.floor(i / 100) * 0.001],
            [-77.45 + (i % 100) * 0.001, 38.95 + Math.floor(i / 100) * 0.001],
          ],
        ],
      },
    });
  }
  const payload = lines.join('\n');

  // Instrument setTimeout to measure exact synchronous chunk durations between yields.
  const originalSetTimeout = globalThis.setTimeout;
  const chunkDurations = [];
  let sliceStart = performance.now();
  let yields = 0;
  globalThis.setTimeout = (fn, delay, ...args) => {
    chunkDurations.push(performance.now() - sliceStart);
    yields += 1;
    return originalSetTimeout(() => {
      sliceStart = performance.now();
      fn(...args);
    }, delay);
  };

  let parsed;
  try {
    sliceStart = performance.now();
    parsed = await parseGeojsonLinesAsync(payload, { budgetMs: 4 });
    chunkDurations.push(performance.now() - sliceStart);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }

  assert.equal(parsed.length, lineCount);
  assert.deepEqual(parsed[0], JSON.parse(lines[0]));
  assert.deepEqual(parsed[lineCount - 1], JSON.parse(lines[lineCount - 1]));
  assert.ok(yields > 0, '5,000-line parse must yield at least once');
  const maxChunkMs = Math.max(...chunkDurations);
  assert.ok(
    maxChunkMs < 15,
    `max synchronous chunk duration must stay under 15 ms (measured ${maxChunkMs.toFixed(2)} ms across ${chunkDurations.length} chunks)`,
  );
});

test('parseGeojsonLinesAsync and localGeojsonCore abort cleanly on cancellation/disable mid-parse without leaking state', async (t) => {
  // 1. Direct AbortSignal cancellation mid-parse.
  const controller = new AbortController();
  const lines = Array.from({ length: 400 }, (_, i) =>
    JSON.stringify(makePointFeature(`c-${i}`, -77.45, 38.95)),
  ).join('\n');

  const originalSetTimeout = globalThis.setTimeout;
  let scheduledYields = 0;
  globalThis.setTimeout = (fn, delay, ...args) => {
    scheduledYields += 1;
    if (scheduledYields === 1) {
      queueMicrotask(() => controller.abort());
    }
    return originalSetTimeout(fn, delay, ...args);
  };
  try {
    await assert.rejects(
      parseGeojsonLinesAsync(lines, { budgetMs: 0, signal: controller.signal }),
      (error) => error?.name === 'AbortError',
    );
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
  assert.equal(
    scheduledYields,
    1,
    'aborted parse must stop after the first yield instead of parsing remaining chunks',
  );

  // 2. Disabling localGeojsonCore mid-parse aborts cleanly without setting error
  // or mutating sets/contexts, and re-enabling finishes without refetching.
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  let fetchCount = 0;
  const bigLines = Array.from({ length: 5_000 }, (_, i) =>
    JSON.stringify({
      type: 'Feature',
      id: `big-${i}`,
      properties: {
        name: `Metro Facility Campus ${i}`,
        tags: {
          operator: `Operator ${i % 40}`,
          'capacity:it_load': `${10 + (i % 90)} MW`,
          building: 'data_center',
          addr_city: 'Ashburn',
        },
      },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-77.45 + (i % 50) * 0.002, 38.95 + Math.floor(i / 50) * 0.002],
            [-77.449 + (i % 50) * 0.002, 38.95 + Math.floor(i / 50) * 0.002],
            [-77.449 + (i % 50) * 0.002, 38.951 + Math.floor(i / 50) * 0.002],
            [-77.45 + (i % 50) * 0.002, 38.95 + Math.floor(i / 50) * 0.002],
          ],
        ],
      },
    }),
  ).join('\n');
  globalThis.fetch = async () => {
    fetchCount += 1;
    return { ok: true, status: 200, text: async () => bigLines };
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
  };
  const viewer = {};
  const fake = bindFakeGroundRenderer(viewer);
  const layer = createLocalGeoJsonLayer({
    id: 'local-datacenters',
    url: '/big-datacenters.geojsonl',
    name: 'Datacenters',
    color: '#ffc83d',
    overlayHost: { setVisible() {}, setEntries() {}, clearSource() {} },
    inputFor: () => ({
      onClick: () => () => {},
      suspendCamera: () => () => {},
    }),
  });
  t.after(() => {
    layer.destroy(viewer);
    fake.unbind();
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });

  // Trigger layer.disable() right as the first parse yield fires.
  let disabledOnYield = false;
  const savedTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => {
    const id = savedTimeout(fn, delay, ...args);
    if (!disabledOnYield) {
      disabledOnYield = true;
      queueMicrotask(() => layer.disable(viewer));
    }
    return id;
  };
  try {
    await layer.enable(viewer);
  } finally {
    globalThis.setTimeout = savedTimeout;
  }

  assert.equal(
    disabledOnYield,
    true,
    'precondition: parse yielded and disable ran mid-parse',
  );
  assert.equal(fake.liveSets().length, 0, 'aborted parse leaves no drawn sets');
  assert.equal(
    getContextStore().entities.size,
    0,
    'aborted parse registers no entity contexts',
  );
  assert.deepEqual(layer.getStats(), {
    count: 0,
    lastUpdate: null,
    error: null,
  });

  // Re-enable resumes from cached raw text without re-fetching and completes cleanly.
  await layer.enable(viewer);
  assert.equal(fetchCount, 1, 're-enable must not refetch cached raw text');
  assert.equal(layer.getStats().count, 5_000);
  assert.equal(layer.getStats().error, null);
  assert.ok(fake.liveSets().length > 0);
});
