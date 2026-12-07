import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as Cesium from 'cesium';
import { MAP_STACKS } from '../maps/catalog.js';
import {
  BASE_CABLE_COLOR,
  BASE_LANDING_COLOR,
  CABLE_HUB_FADE_BY_DISTANCE,
  CABLE_HUB_NODE_SIZE_PX,
  CABLE_HUB_SCALE_BY_DISTANCE,
  CABLE_NODE_FADE_BY_DISTANCE,
  CABLE_NODE_SCALE_BY_DISTANCE,
  CABLE_NODE_SIZE_PX,
  CABLE_REFERENCE_LABEL_MAX_DISTANCE_M,
  CABLE_STEM_FULL_DISTANCE_M,
  CABLE_STEM_MAX_COUNT,
  CABLE_STEM_MAX_DISTANCE_M,
  HUB_LANDING_COLOR,
} from '../layers/submarineCables/policy.js';
import { fromDegrees, toLonLatH } from '../geo/ellipsoid.js';
import { bindRenderer } from '../render/rendererOf.js';
import {
  _resetSelectionForTest,
  claimSelection,
  currentSelection,
} from './clickSelect.js';
// A viewer with no renderer bound reads its globe through the unbound port.
import '../render/cesium/globe.js';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';
import { fakeCameraPort } from '../testSupport/fakeCameraPort.mjs';
import { fakeSceneFrame } from '../testSupport/fakeCesiumScene.mjs';
import {
  CABLE_OVERLAY_COLLISION_CAPACITY,
  CABLE_OVERLAY_SOURCE_ID,
  CABLE_REFERENCE_LABEL_WINNER_CAP,
  CABLE_STEM_TIP_EPSILON_M,
  CABLE_SWEEP_MOTION_EPSILON_M,
  CABLE_SWEEP_MOTION_PROBE_INTERVAL_MS,
  cableClassificationTypeForScene,
  cableClassificationTypeForStack,
  cableReferencePriority,
  cleanCableLabel,
  createCableOverlayEntry,
  createCableOverlayPublisher as createPublisher,
  createCableReferenceSweepGate,
  isCoordinateFallbackLabel,
  lineAlphaForHeightM,
  selectCableReferenceLabelWinners,
  stemElevationFactor,
  updateCableReferenceStem,
} from '../layers/submarineCables/index.js';
import { createBundledCableSource } from '../layers/submarineCables/bundledSource.js';
import { createApplicationCables } from '../app/layers/submarineCables.js';
import { overlayHost } from '../app/layers/overlayHost.js';

const createTeleGeographySubmarineCableLayer = (options = {}) =>
  createApplicationCables({ source: createBundledCableSource(), ...options });
const createCableOverlayPublisher = (options = {}) =>
  createPublisher({ host: overlayHost, ...options });

test('cable reference winners remain nearest-first and hard-capped', () => {
  const records = Array.from({ length: 300 }, (_, index) => ({
    id: `reference-${index}`,
    label: `Reference ${index}`,
    visible: true,
    distanceM: 1000 + index,
  }));

  let winners = selectCableReferenceLabelWinners(records);
  assert.equal(winners.length, CABLE_REFERENCE_LABEL_WINNER_CAP);
  assert.equal(winners[0], records[0]);
  assert.equal(winners.at(-1), records[CABLE_REFERENCE_LABEL_WINNER_CAP - 1]);

  for (let index = 0; index < 80; index++) records[index].visible = false;
  winners = selectCableReferenceLabelWinners(records);
  assert.equal(winners.length, CABLE_REFERENCE_LABEL_WINNER_CAP);
  assert.equal(
    winners[0],
    records[80],
    'hidden references release their slots to the next nearest',
  );

  records[90].distanceM = 10_000_000; // beyond the 9,000 km reference range
  winners = selectCableReferenceLabelWinners(records);
  assert.ok(
    !winners.includes(records[90]),
    'out-of-range references never reach the host',
  );
});

test('cable overlay entries satisfy the shared presentation contract', () => {
  const tip = fromDegrees(-40, 35, 2500);
  const record = {
    id: 'cable-reference-0-atlantic-1',
    kind: 'cable',
    label: 'Atlantic Crossing-1',
    tip,
    distanceM: 400_000,
  };
  const entry = createCableOverlayEntry(record);

  assert.equal(entry.id, 'cable-reference-0-atlantic-1');
  assert.equal(
    entry.position,
    tip,
    'entry stays attached to the mutable stem-tip Cartesian',
  );
  assert.equal(entry.variant, 'label');
  assert.equal(entry.title, 'Atlantic Crossing-1');
  assert.equal(entry.accent, BASE_CABLE_COLOR);
  assert.equal(entry.collisionGroup, 'ambient-label');
  assert.equal(entry.paintLane, 'ambient-label');
  assert.equal(
    entry.interactive,
    false,
    'point/stem/line picking stays with the renderer',
  );
  assert.equal(entry.maxDistance, CABLE_REFERENCE_LABEL_MAX_DISTANCE_M);
  assert.equal(entry.distanceFadeStartRatio, 0.65);
  assert.deepEqual(
    entry.distanceScale,
    {
      near: 150_000,
      nearValue: 1,
      far: CABLE_REFERENCE_LABEL_MAX_DISTANCE_M,
      farValue: 0.68,
    },
    'ambient label scale curve fits the regional zoom range',
  );
  assert.equal(entry.edgeFade, 'keyhole');
  assert.equal(entry.horizonCull, true);
  assert.equal(entry.terrainOcclusion, false);
  assert.equal(entry.verticalOnly, false);
  assert.equal(entry.placement, 'above');
  assert.equal(entry.gapPx, 10);

  const landing = createCableOverlayEntry({
    id: 'landing-point-reference-1-lisbon',
    kind: 'landing-point',
    label: 'Lisbon, Portugal',
    tip,
    distanceM: 100_000,
  });
  assert.equal(
    landing.accent,
    BASE_LANDING_COLOR,
    'landing points keep their coastal sea-glass accent',
  );
  assert.equal(landing.interactive, false);
});

test('cable reference priority is nearest-first and sweep-stable', () => {
  assert.ok(cableReferencePriority(1_000) > cableReferencePriority(1_000_000));
  assert.ok(
    cableReferencePriority(1_000_000) > cableReferencePriority(1_600_000),
  );
  assert.equal(
    cableReferencePriority(500_000),
    cableReferencePriority(500_000 + 10_000),
    '50 km quantization keeps slow camera drift from reshuffling ranks',
  );
  assert.equal(
    cableReferencePriority(undefined),
    cableReferencePriority(CABLE_REFERENCE_LABEL_MAX_DISTANCE_M),
    'missing distances rank like the range edge instead of jumping the queue',
  );
});

test('cable overlay publisher owns the production show/publish/hide lifecycle', () => {
  const calls = [];
  const publisher = createCableOverlayPublisher({
    host: {
      setVisible: (...args) => calls.push(['visible', ...args]),
      setEntries: (...args) => calls.push(['entries', ...args]),
      clearSource: (...args) => calls.push(['clear', ...args]),
    },
  });

  publisher.publish([{ id: 'ignored-before-show' }]);
  publisher.show();
  publisher.show();
  publisher.publish([{ id: 'cable-1' }]);
  publisher.hide();
  publisher.publish([{ id: 'dropped-while-hidden' }]);
  publisher.hide();

  assert.deepEqual(calls[0], ['visible', CABLE_OVERLAY_SOURCE_ID, true]);
  assert.deepEqual(calls[1].slice(0, 3), [
    'entries',
    CABLE_OVERLAY_SOURCE_ID,
    [{ id: 'cable-1' }],
  ]);
  assert.deepEqual(calls[1][3], {
    cohortLimit: CABLE_REFERENCE_LABEL_WINNER_CAP,
    collisionCapacity: CABLE_OVERLAY_COLLISION_CAPACITY,
    moving: false,
  });
  assert.deepEqual(calls[2], ['clear', CABLE_OVERLAY_SOURCE_ID]);
  assert.deepEqual(calls[3], ['visible', CABLE_OVERLAY_SOURCE_ID, false]);
  assert.equal(
    calls.length,
    4,
    'hidden publishers drop late publishes; repeat hide is a no-op',
  );

  // The production teardown (layer.destroy) is hide(): the publisher stays
  // reusable for the layer's supported re-init-after-destroy contract. There
  // is intentionally no permanent-destroy method to test.
  assert.equal(publisher.destroy, undefined);
  publisher.show();
  publisher.publish([{ id: 'cable-2' }]);
  assert.deepEqual(calls[4], ['visible', CABLE_OVERLAY_SOURCE_ID, true]);
  assert.deepEqual(calls[5].slice(0, 3), [
    'entries',
    CABLE_OVERLAY_SOURCE_ID,
    [{ id: 'cable-2' }],
  ]);
});

test('cable ground lines drape on exactly the active surface on every stack', () => {
  // Photorealistic tiles render with the globe hidden — the tiles only.
  assert.equal(cableClassificationTypeForStack('photoreal'), 'tiles');
  // Every globe stack renders imagery on the shown globe — terrain only.
  for (const stackId of ['bing-aerial', 'bing-labels', 'esri-imagery', 'osm']) {
    assert.equal(
      cableClassificationTypeForStack(stackId),
      'terrain',
      `${stackId} must drape on terrain so cables stay visible there`,
    );
  }
  // Unknown stack → both: visible on every surface, the shipped fallback.
  // A TRUTHY unknown id must reach it too — "not photoreal" is not the same
  // claim as "renders on the globe", and asserting terrain for an id this
  // module has never heard of would hide the cables on a future 3D-tile
  // stack instead of degrading to the documented safe behavior.
  for (const id of ['some-future-stack', 'photoreal-v2', '', undefined, null])
    assert.equal(cableClassificationTypeForStack(id), 'both');

  // Every id that actually ships must be a KNOWN id: a stack added to
  // MAP_STACKS without a mapping here silently loses its halved command set,
  // so the omission fails loudly instead of degrading quietly.
  for (const stack of MAP_STACKS) {
    assert.notEqual(
      cableClassificationTypeForStack(stack.id),
      'both',
      `MAP_STACKS id '${stack.id}' has no cable surface mapping`,
    );
  }

  // Boot fires no stack event; the initial value derives from live scene
  // state exactly like the height-datum listeners: photoreal ⇔ globe hidden.
  let globeShown = false;
  const host = {};
  const unbind = bindRenderer(host, {
    globe: { isGlobeVisible: () => globeShown },
  });
  assert.equal(cableClassificationTypeForScene(host), 'tiles');
  globeShown = true;
  assert.equal(cableClassificationTypeForScene(host), 'terrain');
  unbind();
  assert.equal(cableClassificationTypeForScene(null), 'both');
  // A scene that cannot say whether the globe is shown: every surface.
  const other = {};
  const unbindOther = bindRenderer(other, { globe: {} });
  assert.equal(cableClassificationTypeForScene(other), 'both');
  unbindOther();
  // A viewer of its own with no renderer bound reads its globe through the
  // unbound port; with no globe it gives no reading.
  assert.equal(
    cableClassificationTypeForScene({ scene: { globe: { show: false } } }),
    'tiles',
  );
  assert.equal(
    cableClassificationTypeForScene({ scene: { globe: { show: true } } }),
    'terrain',
  );
  assert.equal(cableClassificationTypeForScene({ scene: {} }), 'both');
});

test('cable reference sweep gate is dirty-only — no timer path', () => {
  const gate = createCableReferenceSweepGate();
  assert.equal(gate.shouldRun(), true, 'initial dirtiness covers enable/load');
  // However many frames render, an un-dirtied gate never runs the sweep —
  // the former 500 ms timer path is gone.
  for (let frame = 0; frame < 200; frame++) {
    assert.equal(gate.shouldRun(), false);
  }
  gate.markDirty();
  assert.equal(gate.shouldRun(), true, 'moveEnd dirtiness runs exactly once');
  assert.equal(gate.shouldRun(), false);
  gate.reset();
  assert.equal(gate.shouldRun(), true, 'reset restores the initial dirtiness');
});

test('the sweep gate falls back to motion probes for cameras that never emit moveEnd', () => {
  let clock = 0;
  const frameMs = 1000 / 60;
  const origin = Cesium.Cartesian3.fromDegrees(-40, 35, 4_500_000);
  const camera = { positionWC: Cesium.Cartesian3.clone(origin) };
  const gate = createCableReferenceSweepGate({ now: () => clock });
  const runFrames = (count, step = () => {}) => {
    let sweeps = 0;
    for (let frame = 0; frame < count; frame++) {
      clock += frameMs;
      step(frame);
      if (gate.shouldRun(camera)) sweeps++;
    }
    return sweeps;
  };

  assert.equal(
    gate.shouldRun(camera),
    true,
    'initial dirtiness still covers enable/load',
  );

  // PARKED: 100 s of frames on a camera that never moves must cost ZERO
  // sweeps — the fallback is motion-aware, not a reinstated timer.
  assert.equal(
    runFrames(6000),
    0,
    'a parked camera costs zero sweeps however long frames flow',
  );

  // Sub-epsilon jitter is not motion either: the probe compares against the
  // last SWEPT position, so numeric noise can never accumulate into a sweep.
  const jitter = runFrames(6000, (frame) => {
    camera.positionWC = Cesium.Cartesian3.add(
      origin,
      new Cesium.Cartesian3(
        0,
        0,
        (frame % 2) * (CABLE_SWEEP_MOTION_EPSILON_M / 10),
      ),
      new Cesium.Cartesian3(),
    );
  });
  assert.equal(jitter, 0, 'sub-epsilon camera jitter never earns a sweep');

  // TRACKING: a follow camera advances every frame and never emits moveEnd.
  // The sweep must land inside one probe window instead of starving forever.
  const timedGate = createCableReferenceSweepGate({ now: () => clock });
  const timedCamera = { positionWC: Cesium.Cartesian3.clone(origin) };
  assert.equal(timedGate.shouldRun(timedCamera), true, 'the gate starts dirty');
  const trackingStart = clock;
  let sweepAt = null;
  for (let frame = 0; frame < 600 && sweepAt === null; frame++) {
    clock += frameMs;
    timedCamera.positionWC = Cesium.Cartesian3.add(
      origin,
      new Cesium.Cartesian3(0, 0, 12 * (frame + 1)), // ~0.7 km/s: a tracked jet
      new Cesium.Cartesian3(),
    );
    if (timedGate.shouldRun(timedCamera)) sweepAt = clock;
  }
  assert.notEqual(
    sweepAt,
    null,
    'a continuously moving camera must not starve the sweep',
  );
  assert.ok(
    sweepAt - trackingStart <= CABLE_SWEEP_MOTION_PROBE_INTERVAL_MS + frameMs,
    `the fallback sweep must land inside one probe window (landed at ${sweepAt - trackingStart} ms)`,
  );
  assert.ok(
    sweepAt - trackingStart >= CABLE_SWEEP_MOTION_PROBE_INTERVAL_MS,
    'and never sooner — the probe stays bounded to one sample per window',
  );

  // moveEnd still wins immediately: an event-dirtied gate does not wait for
  // the probe window it is sitting inside.
  timedGate.markDirty();
  assert.equal(
    timedGate.shouldRun(timedCamera),
    true,
    'moveEnd dirtiness bypasses the probe window',
  );
  assert.equal(
    timedGate.shouldRun(timedCamera),
    false,
    'and still runs exactly once',
  );

  // A gate called without a camera keeps the pure dirty-only contract.
  const cameraless = createCableReferenceSweepGate({ now: () => clock });
  assert.equal(cameraless.shouldRun(), true);
  clock += CABLE_SWEEP_MOTION_PROBE_INTERVAL_MS * 10;
  assert.equal(
    cameraless.shouldRun(),
    false,
    'no camera state means no motion fallback',
  );
});

test('stems re-size only on real tip changes, moving the tip in place', () => {
  const lon = -40;
  const lat = 35;
  const tip = fromDegrees(lon, lat, 2500);
  const record = {
    base: fromDegrees(lon, lat, 0),
    tip,
    reference: { lon, lat },
  };
  const canvasHeight = 900;
  const fov = Math.PI / 3;
  const camera = Cesium.Cartesian3.fromDegrees(-40, 35, 500_000);

  assert.equal(
    updateCableReferenceStem(record, camera, canvasHeight, fov),
    true,
  );
  assert.equal(record.tip, tip, 'the overlay entry keeps its anchor object');
  const sized = { ...record.tip };

  // Sub-epsilon camera noise must not move anything.
  const jitter = Cesium.Cartesian3.add(
    camera,
    new Cesium.Cartesian3(CABLE_STEM_TIP_EPSILON_M / 10, 0, 0),
    new Cesium.Cartesian3(),
  );
  assert.equal(
    updateCableReferenceStem(record, jitter, canvasHeight, fov),
    false,
  );
  assert.deepEqual({ ...record.tip }, sized);

  const moved = Cesium.Cartesian3.add(
    camera,
    new Cesium.Cartesian3(0, 0, 400_000),
    new Cesium.Cartesian3(),
  );
  assert.equal(
    updateCableReferenceStem(record, moved, canvasHeight, fov),
    true,
  );
  assert.notDeepEqual({ ...record.tip }, sized);

  // Stem height honors the close-zoom clamp at full elevation.
  const { height } = toLonLatH(record.tip);
  assert.ok(height >= 120 && height <= 45_000);

  // Returning to flush (`factor: 0`) moves the exact same tip object back to
  // base in place so attached overlay labels settle at sea level.
  assert.equal(
    updateCableReferenceStem(record, moved, canvasHeight, fov, { factor: 0 }),
    true,
  );
  assert.equal(record.tip, tip, 'tip anchor object identity stays intact');
  assert.ok(Math.abs(toLonLatH(record.tip).height) < 1e-3);
  assert.equal(
    updateCableReferenceStem(record, moved, canvasHeight, fov, { factor: 0 }),
    false,
    'already-flush tip does not re-trigger writes',
  );
});

test('cables create no native labels and reach no renderer but through its ports', () => {
  const files = [
    'rendering.js',
    'overlay.js',
    'surface.js',
    'ingestion.js',
    'interaction.js',
    'geometry.js',
    'lifecycle.js',
    'policy.js',
    'state.js',
    'pin.js',
  ];
  for (const file of files) {
    const code = readFileSync(
      new URL('../layers/submarineCables/' + file, import.meta.url),
      'utf8',
    );
    assert.doesNotMatch(code, /from 'cesium'/, `${file} imports no Cesium`);
    assert.doesNotMatch(code, /render\/cesium\//, `${file} skips the adapter`);
  }
  assert.match(
    readFileSync(
      new URL('../app/layers/overlayHost.js', import.meta.url),
      'utf8',
    ),
    /setOverlayEntries/,
    'labels must flow through the shared world-overlay host',
  );
});

const CABLE_FIXTURE = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'ac1',
      properties: { id: 'ac1', name: 'Atlantic Crossing-1' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-40, 35],
          [-30, 40],
        ],
      },
    },
  ],
};
const LANDING_FIXTURE = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'lisbon',
      properties: { id: 'lisbon', name: 'Lisbon, Portugal' },
      geometry: { type: 'Point', coordinates: [-9.1, 38.7] },
    },
  ],
};

const abortError = () =>
  Object.assign(new Error('The operation was aborted'), {
    name: 'AbortError',
  });

/**
 * A source whose fetches stay PENDING until the test releases them, honoring
 * the abort signal like real fetch (reject with AbortError on abort). Load
 * lifecycle races are sequenced deterministically through it.
 */
function deferredSource(payload = {}) {
  const pending = [];
  return {
    pending,
    source: {
      label: 'TeleGeography',
      fetch(signal) {
        return new Promise((resolve, reject) => {
          const entry = {
            settled: false,
            release() {
              if (entry.settled) return;
              entry.settled = true;
              resolve({
                cables: payload.cables ?? CABLE_FIXTURE,
                landingPoints: payload.landingPoints ?? LANDING_FIXTURE,
              });
            },
          };
          if (signal?.aborted) {
            entry.settled = true;
            reject(abortError());
            return;
          }
          signal?.addEventListener(
            'abort',
            () => {
              if (entry.settled) return;
              entry.settled = true;
              reject(abortError());
            },
            { once: true },
          );
          pending.push(entry);
        });
      },
    },
    releaseAll() {
      for (const entry of pending.splice(0)) entry.release();
    },
  };
}

function geometrySource(cables, landingPoints = []) {
  return {
    label: 'Multipart test source',
    async fetch() {
      return {
        cables: { type: 'FeatureCollection', features: cables },
        landingPoints: { type: 'FeatureCollection', features: landingPoints },
      };
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 8; i++)
    await new Promise((resolve) => setTimeout(resolve, 0));
};

/**
 * A cable layer on a viewer double with a fake draw port and camera port
 * bound, as the application binds its renderer. Not loaded until a test
 * enables it (`load()` enables and waits).
 */
function createCableHarness({
  source = deferredSource().source,
  subscribeMapStack = null,
  paintRect = null,
} = {}) {
  const hostCalls = [];
  // The sweep gate's motion-fallback clock is FROZEN here and advanced only by
  // the tests that exercise it, so every other harness test observes the pure
  // event-dirty behavior with no wall-clock coupling.
  let clockMs = 0;
  let clickHandler = null;
  // The source's last read, so load() can await the load it feeds.
  let fetched = null;
  const watched = {
    ...source,
    fetch: (signal) => (fetched = source.fetch(signal)),
  };
  const overlayHost = {
    setVisible: (...args) => hostCalls.push(['visible', ...args]),
    setEntries: (...args) => hostCalls.push(['entries', ...args]),
    clearSource: (...args) => hostCalls.push(['clear', ...args]),
    ...(paintRect ? { paintRect } : {}),
  };
  const layer = createTeleGeographySubmarineCableLayer({
    overlayHost,
    inputFor: () => ({
      onClick: (fn) => {
        clickHandler = fn;
        return () => {
          if (clickHandler === fn) clickHandler = null;
        };
      },
    }),
    source: watched,
    subscribeMapStack,
    sweepClock: () => clockMs,
  });
  const preRender = new Set();
  const renderRequests = [];
  const viewer = {
    scene: {
      canvas: { clientHeight: 900 },
      requestRender(reason) {
        renderRequests.push(reason ?? 'render');
      },
      preRender: {
        addEventListener: (fn) => {
          preRender.add(fn);
          return () => preRender.delete(fn);
        },
      },
    },
  };
  const camera = fakeCameraPort({
    pose: {
      position: fromDegrees(-40, 35, 4_500_000),
      fovy: Math.PI / 3,
      aspectRatio: 1,
      heading: 0.25,
    },
  });
  const flights = [];
  camera.port.cancelFlight = () => flights.push('cancel');
  camera.port.flyTo = (destination, options) =>
    flights.push({ destination, options });
  const { draw } = bindFakeDraw(viewer, {
    camera: camera.port,
    frame: fakeSceneFrame(viewer),
  });
  layer.init(viewer);
  /** The layer's live set named `name` (`lines`, `pins`, …). */
  const set = (name) =>
    [...draw.sets.values()].find(
      (record) => !record.disposed && record.spec.id.endsWith(`:${name}`),
    );
  return {
    layer,
    viewer,
    draw,
    set,
    hostCalls,
    flights,
    renderRequests,
    setEye(lon, lat, height) {
      camera.setPose({ position: fromDegrees(lon, lat, height) });
    },
    moveEnd: () => camera.emit('moveEnd'),
    raiseSweep() {
      for (const fn of preRender) fn();
    },
    advanceClock(ms) {
      clockMs += ms;
    },
    click(drawHit, ground = null) {
      clickHandler?.({
        drawHit,
        pick: null,
        ground: () => ground,
        surface: !drawHit,
        // Nothing else drawn near the click.
        windowHit: () => ({ id: null, drawHit: null, surface: true }),
      });
    },
    async load() {
      layer.enable(viewer);
      // The load awaited this read first, and draws without awaiting again,
      // so it has finished once the read has settled for this await too.
      await fetched?.catch(() => {});
      assert.equal(layer.getStats().error, null, 'harness load must succeed');
    },
  };
}

/**
 * Where the name card of the last click stands, in degrees (rounded), or
 * null when no card shows. The harness's clicks carry no ground point, so
 * the card stands at the clicked feature's reference.
 */
function namedAt(env) {
  const entries = env.hostCalls.filter(([type]) => type === 'entries').at(-1);
  const card = entries?.[2].find((entry) => entry.selected);
  if (!card) return null;
  const { lon, lat } = toLonLatH(card.position);
  const round = (value) => Math.round(value * 1e9) / 1e9;
  return { lon: round(lon), lat: round(lat) };
}

/** A loaded harness over the fixtures (or `source`). */
async function loadedHarness(options = {}) {
  const deferred = deferredSource();
  const env = createCableHarness({ source: deferred.source, ...options });
  env.layer.enable(env.viewer);
  deferred.releaseAll();
  await settle();
  assert.equal(env.layer.getStats().error, null, 'harness load must succeed');
  return env;
}

test('a real enabled cable layer draws its sets, publishes host entries and has zero native labels', async () => {
  const env = await loadedHarness();
  env.raiseSweep();

  // At orbital height (4,500 km), ambient stems and reference dots stay empty
  // (no orbital stem soup), while lines and flush coastal micro-nodes draw.
  assert.equal(env.set('lines').items.size, 1);
  assert.equal(env.set('pins').items.size, 1);
  assert.equal(env.set('stems').items.size, 0, 'zero far-zoom ambient stems');
  assert.equal(
    env.set('references').items.size,
    0,
    'zero far-zoom reference dots',
  );

  // Move to close zoom over the cable reference: ambient labels and bounded
  // close-zoom stems materialize cleanly.
  env.setEye(-35, 37.5, 400_000);
  env.moveEnd();
  env.raiseSweep();

  const publishes = env.hostCalls.filter(([type]) => type === 'entries');
  assert.ok(publishes.length > 0, 'sweep must publish to the shared host');
  const [, sourceId, entries, options] = publishes.at(-1);
  assert.equal(sourceId, CABLE_OVERLAY_SOURCE_ID);
  assert.equal(entries.length, 1, 'cable reference within regional range');
  assert.ok(entries.every((entry) => entry.variant === 'label'));
  assert.deepEqual(options, {
    cohortLimit: CABLE_REFERENCE_LABEL_WINNER_CAP,
    collisionCapacity: CABLE_OVERLAY_COLLISION_CAPACITY,
    moving: false,
  });
  assert.equal(env.layer.getStats().referenceLabelCount, 1);

  // Each set id is the layer's own, and nothing draws text.
  const ids = [...env.draw.sets.keys()];
  assert.deepEqual(
    ids.map((id) => id.replace(/^submarine-cables:\d+:/, '')),
    ['lines', 'fills', 'pins', 'stems', 'references'],
  );
  assert.equal(env.set('stems').items.size, 1);
  assert.equal(env.set('references').items.size, 1);
  assert.ok(ids.every((id) => env.draw.set(id).show));

  env.layer.disable();
  assert.ok(
    env.hostCalls.some(
      ([type, id]) => type === 'clear' && id === CABLE_OVERLAY_SOURCE_ID,
    ),
    'disable must clear the host source',
  );
  assert.deepEqual(
    env.hostCalls.at(-1),
    ['visible', CABLE_OVERLAY_SOURCE_ID, false],
    'disable must hide the host source after clearing it',
  );
  assert.ok(
    ids.every((id) => env.draw.set(id).items.size === 0),
    'hidden items are not free; disable must clear the sets',
  );

  env.layer.destroy();
  assert.ok(
    ids.every((id) => env.draw.sets.get(id).disposed),
    'destroy must dispose every set',
  );
});

test('cables, flush coastal micro-nodes and close-zoom references draw cleanly', async () => {
  const env = await loadedHarness();
  assert.deepEqual(env.set('lines').spec.clampTo, 'both');
  assert.equal(env.set('pins').spec.blend, 'translucent');
  assert.equal(env.set('pins').spec.horizonCull, true);
  assert.equal(env.set('references').spec.blend, 'translucent');

  const [line] = env.set('lines').items.values();
  assert.equal(line.mode, 'draped');
  assert.equal(line.widthPx, 2.4);
  assert.deepEqual(line.style, {
    kind: 'solid',
    color: [0x3a / 255, 0xa0 / 255, 1, 0.88],
  });
  assert.equal(line.clampTo, undefined, 'cable lines follow the stack');
  // Along the rhumb line, as GeoJSON lines were, in steps under 10 km.
  const ends = [line.positions[0], line.positions.at(-1)].map(toLonLatH);
  assert.ok(
    Math.abs(ends[0].lon + 40) < 1e-9 && Math.abs(ends[0].lat - 35) < 1e-9,
  );
  assert.ok(
    Math.abs(ends[1].lon + 30) < 1e-9 && Math.abs(ends[1].lat - 40) < 1e-9,
  );
  assert.ok(line.positions.length > 100);
  const rhumb = new Cesium.EllipsoidRhumbLine(
    Cesium.Cartographic.fromDegrees(-40, 35),
    Cesium.Cartographic.fromDegrees(-30, 40),
  );
  const middle = toLonLatH(
    line.positions[Math.floor(line.positions.length / 2)],
  );
  const along = rhumb.findIntersectionWithLongitude(
    Cesium.Math.toRadians(middle.lon),
  );
  assert.ok(
    Math.abs(Cesium.Math.toDegrees(along.latitude) - middle.lat) < 1e-6,
  );

  const [pin] = env.set('pins').items.values();
  assert.deepEqual(pin.pos, { lon: -9.1, lat: 38.7, height: 0 });
  assert.equal(
    pin.height,
    'absolute',
    'sea-level absolute avoids clamp stalls',
  );
  assert.deepEqual(pin.size, [CABLE_NODE_SIZE_PX, CABLE_NODE_SIZE_PX]);
  assert.equal(pin.anchor, 'center');
  assert.equal(pin.disableDepthTest, Infinity);
  assert.deepEqual(pin.scaleByDistance, CABLE_NODE_SCALE_BY_DISTANCE);
  assert.deepEqual(pin.fadeByDistance, CABLE_NODE_FADE_BY_DISTANCE);
  assert.deepEqual(pin.color, [0xbf / 255, 0xf7 / 255, 0xe6 / 255, 0.92]);
  assert.ok(pin.image.svg?.includes('radialGradient'));

  // At close zoom over the cable reference, its stem and dot materialize.
  env.setEye(-35, 37.5, 250_000);
  env.moveEnd();
  env.raiseSweep();
  const [cableStem] = env.set('stems').items.values();
  assert.equal(cableStem.mode, '3d');
  assert.equal(cableStem.widthPx, 1.5);
  assert.equal(cableStem.style.color[3], 0.5);
  const [cablePoint] = env.set('references').items.values();
  assert.equal(cablePoint.pixelSize, 4.5);
  assert.equal(cablePoint.color[3], 0.88);
  assert.equal(cablePoint.disableDepthTest, undefined, 'depth-tested');

  // Close zoom over Lisbon materializes the landing stem and dot.
  env.setEye(-9.1, 38.7, 250_000);
  env.moveEnd();
  env.raiseSweep();
  const [landingStem] = env.set('stems').items.values();
  assert.equal(landingStem.widthPx, 1.75);
  assert.equal(landingStem.style.color[3], 0.6);
  const [landingPoint] = env.set('references').items.values();
  assert.equal(landingPoint.pixelSize, 5);
  assert.equal(landingPoint.color[3], 0.94);

  // Returning to orbital range clears ambient stems/dots with zero leftovers.
  env.setEye(-40, 35, 4_500_000);
  env.moveEnd();
  env.raiseSweep();
  assert.equal(env.set('stems').items.size, 0);
  assert.equal(env.set('references').items.size, 0);
  env.layer.destroy();
});

test('a map-stack change re-drapes the cable lines once, and destroy detaches the listener', async () => {
  const listeners = new Map();
  const subscribeMapStack = (fn) => {
    listeners.set('gev:map-stack-changed', fn);
    return () => listeners.delete('gev:map-stack-changed');
  };
  const env = await loadedHarness({ subscribeMapStack });
  // The harness scene has no globe → both at init (safe unknown fallback).
  assert.equal(env.set('lines').spec.clampTo, 'both');
  const listener = listeners.get('gev:map-stack-changed');
  assert.equal(typeof listener, 'function', 'init must subscribe');

  listener({ detail: { activeId: 'photoreal', status: 'ready' } });
  assert.equal(env.set('lines').spec.clampTo, 'tiles');
  listener({ detail: { activeId: 'osm', status: 'ready' } });
  assert.equal(env.set('lines').spec.clampTo, 'terrain');
  assert.equal(env.set('fills').spec.clampTo, 'both', 'fills never followed');

  env.layer.destroy();
  assert.equal(
    listeners.has('gev:map-stack-changed'),
    false,
    'destroy must detach the stack listener',
  );
});

test('a click on a cable, pin, stem or reference names it and centres it; others do nothing', async () => {
  const env = await loadedHarness();
  const [lineId] = env.set('lines').items.keys();
  const [pinId] = env.set('pins').items.keys();
  // Materialize cable stem at close zoom, then landing reference at close zoom.
  env.setEye(-35, 37.5, 400_000);
  env.moveEnd();
  env.raiseSweep();
  const [cableRef] = env.set('stems').items.keys();
  env.setEye(-9.1, 38.7, 400_000);
  env.moveEnd();
  env.raiseSweep();
  const [landingRef] = env.set('references').items.keys();
  const clicks = [
    { set: env.set('lines').spec.id, id: lineId },
    { set: env.set('pins').spec.id, id: pinId },
    { set: env.set('stems').spec.id, id: cableRef },
    { set: env.set('references').spec.id, id: landingRef },
  ];
  const named = clicks.map((hit) => {
    env.click(hit);
    return namedAt(env);
  });
  assert.deepEqual(named, [
    { lon: -35, lat: 37.5 },
    { lon: -9.1, lat: 38.7 },
    { lon: -35, lat: 37.5 },
    { lon: -9.1, lat: 38.7 },
  ]);
  const flights = env.flights.filter((flight) => flight !== 'cancel');
  assert.equal(flights.length, 4, 'each click centres the camera once');
  assert.equal(env.flights[0], 'cancel', 'a running flight is cancelled');

  env.flights.length = 0;
  env.click({ set: 'other-layer:lines', id: lineId });
  env.click({ set: env.set('lines').spec.id, id: 'gone' });
  env.click(null);
  env.layer.disable();
  env.click({ set: env.set('lines').spec.id, id: lineId });
  assert.deepEqual(env.flights, [], 'foreign, stale and disabled clicks');
  env.layer.destroy();
});

test('a click names its cable or landing point in a card until a click lands elsewhere', async () => {
  const env = await loadedHarness();
  env.setEye(-35, 37.5, 400_000);
  env.moveEnd();
  env.raiseSweep();
  const lastEntries = () =>
    env.hostCalls.filter(([type]) => type === 'entries').at(-1)[2];
  const cards = () => lastEntries().filter((entry) => entry.selected);
  assert.deepEqual(cards(), [], 'nothing is named before a click');

  const [lineId] = env.set('lines').items.keys();
  env.click({ set: env.set('lines').spec.id, id: lineId });
  let [card] = cards();
  assert.equal(card.title, 'CABLE · Atlantic Crossing-1');
  assert.equal(card.priority, Number.MAX_SAFE_INTEGER, 'ahead of every label');
  assert.equal(card.interactive, false);
  assert.equal(
    lastEntries().filter((entry) => entry.variant === 'label').length,
    1,
    'the nearest labels still show beside it',
  );

  // Far past the labels' reach, the named cable keeps its card and stem.
  env.setEye(120, -30, 20_000_000);
  env.moveEnd();
  env.raiseSweep();
  assert.equal(cards().length, 1, 'the card shows at any distance');

  const [pinId] = env.set('pins').items.keys();
  env.click({ set: env.set('pins').spec.id, id: pinId });
  [card] = cards();
  assert.equal(card.title, 'LANDING POINT · Lisbon, Portugal');
  assert.equal(cards().length, 1, 'one card at a time');

  env.click(null);
  assert.deepEqual(cards(), [], 'a click on nothing puts the card away');

  env.click({ set: env.set('lines').spec.id, id: lineId });
  env.layer.disable();
  env.layer.enable(env.viewer);
  await settle();
  env.raiseSweep();
  assert.deepEqual(cards(), [], 'turning the layer off forgets the card');
  env.layer.destroy();
});

test('the card stands where a line is clicked, and at the reference above a stem', async () => {
  _resetSelectionForTest();
  const env = await loadedHarness();
  env.setEye(-35, 37.5, 400_000);
  env.moveEnd();
  env.raiseSweep();
  const [lineId] = env.set('lines').items.keys();
  const [cableRef] = env.set('references').items.keys();
  const ground = fromDegrees(-30, 39, 0);
  env.click({ set: env.set('lines').spec.id, id: lineId }, ground);
  assert.deepEqual(namedAt(env), { lon: -30, lat: 39 }, 'on the line');
  env.click({ set: env.set('stems').spec.id, id: cableRef }, ground);
  assert.deepEqual(
    namedAt(env),
    { lon: -35, lat: 37.5 },
    'a stem stands above the ground: its reference, not the ground behind it',
  );
  env.layer.destroy();
});

test('the name card is the one map selection: it takes it, and gives it up', async () => {
  _resetSelectionForTest();
  const env = await loadedHarness();
  const [lineId] = env.set('lines').items.keys();
  env.click({ set: env.set('lines').spec.id, id: lineId });
  assert.equal(currentSelection()?.layerId, 'telegeography-submarine-cables');
  // Named by its record's id, as Nearby and search know it.
  assert.equal(currentSelection()?.id, 'cable:ac1');
  const [pinId] = env.set('pins').items.keys();
  env.click({ set: env.set('pins').spec.id, id: pinId });
  assert.equal(currentSelection()?.id, 'landing:lisbon');
  claimSelection('flights', 'abc123');
  assert.equal(namedAt(env), null, "another layer's selection puts it away");
  assert.equal(currentSelection()?.layerId, 'flights');

  env.click({ set: env.set('lines').spec.id, id: lineId });
  env.click(null);
  assert.equal(currentSelection(), null, 'putting it away lets it go');

  env.click({ set: env.set('lines').spec.id, id: lineId });
  env.layer.destroy();
  assert.equal(currentSelection(), null, 'destroy lets it go');
  claimSelection('flights', 'abc123');
  _resetSelectionForTest();
});

test('orbital drags write zero stems; close-zoom descents continuously bound stem pixel height without ballooning', async () => {
  const env = await loadedHarness();
  env.raiseSweep(); // initial orbital sweep: empty stems
  const stems = env.set('stems');
  const orbitalWrites = stems.writes;

  // Mid-drag at orbital altitude writes zero stems.
  for (let tick = 0; tick < 20; tick++) {
    env.setEye(-40, 35, 4_500_000 + 80_000 * (tick + 1));
    env.raiseSweep();
  }
  env.moveEnd();
  env.raiseSweep();
  assert.equal(
    stems.writes,
    orbitalWrites,
    'far-zoom sweeps never write stems',
  );

  // Enter close zoom over the cable reference so its stem materializes, then
  // descend smoothly from 800 km -> 183 km -> 115 km -> 50 km WITHOUT moveEnd:
  // continuous active-stem height tracking keeps projected height strictly
  // bounded (<= 30 px) with zero ballooning and zero snap-down on moveEnd.
  env.setEye(-35, 37.5, 800_000);
  env.moveEnd();
  env.raiseSweep();
  const canvasHeight = 900;
  const fovy = Math.PI / 3;
  const pxFactor = canvasHeight / (2 * Math.tan(fovy / 2));
  for (const alt of [600_000, 350_000, 183_000, 115_000, 50_000]) {
    env.setEye(-35, 37.5, alt);
    env.raiseSweep();
    const [stem] = stems.items.values();
    assert.ok(stem, `stem present at ${alt} m`);
    const tipHeightM = toLonLatH(stem.positions[1]).height;
    const screenPx = (tipHeightM / alt) * pxFactor;
    assert.ok(
      screenPx <= 30,
      `stem at ${alt} m stays bounded (${screenPx.toFixed(1)} px <= 30 px)`,
    );
  }
  const heightBeforeMoveEnd = toLonLatH(
    [...stems.items.values()][0].positions[1],
  ).height;
  env.moveEnd();
  env.raiseSweep();
  const heightAfterMoveEnd = toLonLatH(
    [...stems.items.values()][0].positions[1],
  ).height;
  assert.ok(
    Math.abs(heightAfterMoveEnd - heightBeforeMoveEnd) < 1,
    'moveEnd does not snap stem height down after smooth descent',
  );
  env.layer.destroy();
});

test('a tracked camera that never emits moveEnd is swept by the motion fallback', async () => {
  const env = await loadedHarness();
  env.setEye(-35, 37.5, 600_000);
  env.moveEnd();
  env.raiseSweep();
  const publishes = () =>
    env.hostCalls.filter(([type]) => type === 'entries').length;
  const before = publishes();
  const frameMs = 1000 / 60;
  const trackFrames = (from, to) => {
    for (let frame = from; frame < to; frame++) {
      env.advanceClock(frameMs);
      // Move > 50 km priority bucket without emitting moveEnd.
      env.setEye(-35, 37.5, 600_000 + 1_200 * (frame + 1));
      env.raiseSweep();
    }
  };
  trackFrames(0, 60);
  assert.equal(
    publishes(),
    before,
    'inside the probe window a tracked camera does not re-sweep labels',
  );
  trackFrames(60, 130);
  assert.equal(
    publishes(),
    before + 1,
    'the tracked camera earns a fallback sweep once the probe window opens',
  );
  env.layer.destroy();
});

test('an unchanged cohort never republishes, so a parked camera stays governor-idle', async () => {
  const env = await loadedHarness();
  const publishCount = () =>
    env.hostCalls.filter(([type]) => type === 'entries').length;

  env.setEye(-35, 37.5, 800_000);
  env.moveEnd();
  env.raiseSweep();
  assert.equal(publishCount(), 1, 'first sweep publishes the cohort');
  env.moveEnd();
  env.raiseSweep();
  env.moveEnd();
  env.raiseSweep();
  assert.equal(publishCount(), 1, 'identical cohorts are skipped');

  env.setEye(-35, 37.5, 1_600_000);
  env.moveEnd();
  env.raiseSweep();
  assert.equal(publishCount(), 2, 'a changed cohort publishes');

  env.layer.disable();
  env.layer.enable(env.viewer);
  await settle();
  env.raiseSweep();
  assert.equal(
    publishCount(),
    3,
    're-enable republishes after the hide cleared the source',
  );
  env.layer.destroy();
});

test('a toggle-off clears every set and a toggle-on redraws them without refetching', async () => {
  let reads = 0;
  const [cable] = CABLE_FIXTURE.features;
  const secondPiece = {
    ...cable,
    geometry: {
      type: 'GeometryCollection',
      geometries: [
        {
          type: 'LineString',
          coordinates: [
            [-30, 40],
            [-12, 39],
          ],
        },
      ],
    },
  };
  const collected = {
    ...secondPiece,
    properties: { id: 'reference-less', name: 'Reference-less cable' },
  };
  const source = {
    label: 'Test cable directory',
    async fetch(signal) {
      signal.throwIfAborted();
      reads += 1;
      return {
        cables: { ...CABLE_FIXTURE, features: [cable, secondPiece, collected] },
        landingPoints: LANDING_FIXTURE,
      };
    },
  };
  const env = createCableHarness({ source });
  await env.load();
  assert.equal(env.layer.source, source.label);
  assert.equal(reads, 1);
  const before = env.layer.getStats().count;
  assert.equal(before, 3);
  const records = new Map(
    env.layer.getAnalystRecords().map((record) => [record.id, record]),
  );
  assert.ok(
    records
      .get('cable:ac1')
      .parts.some(({ lon, lat }) => lon === -12 && lat === 39),
  );
  assert.ok(records.has('cable:reference-less'));
  env.layer.disable();
  assert.equal(env.set('lines').items.size, 0);
  env.layer.enable(env.viewer);
  await settle();
  assert.equal(reads, 1, 'the redraw must not touch the network');
  assert.equal(env.layer.getStats().count, before);
  assert.equal(env.set('lines').items.size, 3, 'all pieces are redrawn');
  assert.equal(
    env.set('references').items.size,
    0,
    'orbital references stay empty',
  );
  env.setEye(-35, 37.5, 400_000);
  env.moveEnd();
  env.raiseSweep();
  assert.equal(
    env.set('references').items.size,
    1,
    'close-zoom references materialize',
  );
  env.layer.destroy();
});

test('an abort landing at the post-fetch boundary stops the stale load before it draws', async () => {
  const deferred = deferredSource();
  const env = createCableHarness({ source: deferred.source });
  try {
    env.layer.enable(env.viewer);
    // Release A's fetches and abort in the SAME frame: A's continuation runs
    // with ownership already lost, and the post-fetch owns() check is the guard.
    deferred.releaseAll();
    env.layer.disable();
    env.layer.enable(env.viewer);
    const writes = env.set('lines').writes;
    await settle();
    assert.equal(env.set('lines').writes, writes, 'stale load A must not draw');
    assert.equal(env.set('lines').items.size, 0);
    deferred.releaseAll();
    await settle();
    assert.equal(env.set('lines').writes, writes + 1, 'load B alone draws');
    assert.equal(env.set('lines').items.size, 1);
    assert.equal(env.layer.getStats().count, 2);
  } finally {
    env.layer.destroy();
  }
});

test('a direct destroy of a published layer clears and hides its host source', async () => {
  const env = await loadedHarness();
  env.setEye(-35, 37.5, 400_000);
  env.moveEnd();
  env.raiseSweep();
  assert.ok(env.hostCalls.some(([type]) => type === 'entries'));
  env.hostCalls.length = 0;
  // Destroy DIRECTLY — no disable() first. The publisher teardown must
  // still clear the published source and hide it; skipping it would leave
  // a visible overlay source with orphan labels.
  env.layer.destroy();
  assert.ok(
    env.hostCalls.some(
      ([type, id]) => type === 'clear' && id === CABLE_OVERLAY_SOURCE_ID,
    ),
    'direct destroy must clear the published host source',
  );
  assert.deepEqual(
    env.hostCalls.at(-1),
    ['visible', CABLE_OVERLAY_SOURCE_ID, false],
    'direct destroy must hide the host source after clearing it',
  );
});

test("a stale aborted load never clobbers the next load's lifecycle (A/B/C toggle race)", async () => {
  const deferred = deferredSource();
  const env = createCableHarness({ source: deferred.source });
  try {
    env.layer.enable(env.viewer);
    assert.equal(deferred.pending.length, 1, 'load A is in flight');
    // Abort A and immediately start B before A's rejection lands.
    env.layer.disable();
    env.layer.enable(env.viewer);
    const writes = env.set('lines').writes;
    await settle(); // A's stale catch/finally runs here, after B began.
    // C: the layer still reports a load in flight, so update() must not
    // start a third load.
    void env.layer.update(env.viewer);
    await settle();
    assert.equal(
      deferred.pending.filter((entry) => !entry.settled).length,
      1,
      "only load B's fetch remains in flight — no duplicate load C",
    );
    deferred.releaseAll();
    await settle();
    assert.equal(env.set('lines').writes, writes + 1, 'drawn exactly once');
    assert.equal(env.layer.getStats().error, null);
    assert.equal(env.layer.getStats().count, 2);
  } finally {
    env.layer.destroy();
  }
});

test('destroy mid-load stays clean and a re-enabled layer reloads exactly once', async () => {
  const deferred = deferredSource();
  const env = createCableHarness({ source: deferred.source });
  try {
    env.layer.enable(env.viewer);
    assert.equal(deferred.pending.length, 1);
    const first = env.set('lines');
    env.layer.destroy();
    assert.equal(first.disposed, true);
    const firstWrites = first.writes;
    // Legacy contract: the layer supports re-init after destroy. Enable D
    // before A's aborted rejection lands.
    env.layer.enable(env.viewer);
    await settle();
    void env.layer.update(env.viewer);
    await settle();
    assert.equal(
      deferred.pending.filter((entry) => !entry.settled).length,
      1,
      "only load D's fetch remains in flight",
    );
    deferred.releaseAll();
    await settle();
    assert.equal(first.writes, firstWrites, 'the destroyed load drew nothing');
    assert.equal(env.set('lines').writes, 1, 'the re-enable drew once');
    assert.equal(env.layer.getStats().count, 2);
  } finally {
    env.layer.destroy();
  }
});

function multipartCableFixture() {
  return [
    {
      type: 'Feature',
      properties: {
        id: 'alpha',
        name: 'Alpha cable',
        color: '#ff0000',
        coordinates: [-40, 35],
      },
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [-40, 35],
            [-39, 36],
          ],
          [
            [-38, 37],
            [-37, 38],
          ],
          [
            [-36, 39],
            [-35, 40],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      properties: {
        id: 'beta',
        name: 'Beta cable',
        color: '#0000ff',
        coordinates: [140, -35],
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [140, -35],
          [141, -34],
        ],
      },
    },
  ];
}

/** What a click on each item of a set names. */
const picksOf = (env, name) =>
  [...env.set(name).items.keys()].map((id) => {
    env.click(null);
    env.click({ set: env.set(name).spec.id, id });
    return namedAt(env);
  });

test('multipart cables keep their own styling, picking and culling on every segment', async () => {
  const features = multipartCableFixture();
  const before = JSON.stringify(features);
  const env = createCableHarness({ source: geometrySource(features) });
  await env.load();
  const lines = [...env.set('lines').items.values()];
  assert.equal(lines.length, 4);
  for (const [index, line] of lines.entries()) {
    const feature = features[index < 3 ? 0 : 1];
    const hex = Number.parseInt(feature.properties.color.slice(1), 16);
    assert.deepEqual(line.style.color, [
      ((hex >> 16) & 255) / 255,
      ((hex >> 8) & 255) / 255,
      (hex & 255) / 255,
      0.88,
    ]);
    assert.equal(line.widthPx, 2.4);
  }
  assert.deepEqual(picksOf(env, 'lines'), [
    { lon: -40, lat: 35 },
    { lon: -40, lat: 35 },
    { lon: -40, lat: 35 },
    { lon: 140, lat: -35 },
  ]);
  // Culled by the feature's reference: Beta is on the far side.
  assert.deepEqual(
    lines.map((line) => line.show),
    [true, true, true, false],
  );
  env.raiseSweep();
  assert.deepEqual(
    [...env.set('lines').items.values()].map((line) => line.show),
    [true, true, true, false],
  );
  // Turning the globe brings Beta round and sends Alpha away: only the
  // lines that changed are sent.
  env.setEye(140, -35, 4_500_000);
  env.moveEnd();
  const writes = env.set('lines').writes;
  env.raiseSweep();
  assert.equal(env.set('lines').writes, writes + 1);
  assert.deepEqual(
    [...env.set('lines').items.values()].map((line) => line.show),
    [false, false, false, true],
  );
  env.setEye(140, -35, 400_000);
  env.moveEnd();
  env.raiseSweep();
  assert.equal(
    env.set('references').items.size,
    1,
    'close-zoom Beta reference',
  );
  assert.equal(JSON.stringify(features), before, 'features stay unchanged');
  env.layer.destroy();
});

test('landing geometry keeps every pick, its GeoJSON styling and one reference per feature', async () => {
  const features = multipartCableFixture();
  features[1].properties.stroke = '#00ff00';
  features[1].properties['stroke-width'] = 4;
  const env = createCableHarness({ source: geometrySource([], features) });
  await env.load();
  const lines = [...env.set('lines').items.values()];
  assert.equal(lines.length, 4);
  assert.ok(lines.every((line) => line.clampTo === 'both'));
  assert.deepEqual(lines[0].style.color, [
    0xbf / 255,
    0xf7 / 255,
    0xe6 / 255,
    0.9,
  ]);
  assert.equal(lines[0].widthPx, 2);
  assert.deepEqual(lines[3].style.color, [0, 1, 0, 1]);
  assert.equal(lines[3].widthPx, 4);
  env.setEye(-40, 35, 400_000);
  env.moveEnd();
  env.raiseSweep();
  assert.equal(env.set('references').items.size, 1);
  assert.ok(
    [...env.set('references').items.keys()].every((id) =>
      id.startsWith('landing-point-reference-'),
    ),
  );
  env.layer.destroy();
});

test('polygons and reference-less features draw as the GeoJSON loader drew them', async () => {
  const square = (lon, lat, height) =>
    [
      [lon, lat],
      [lon + 1, lat],
      [lon + 1, lat + 1],
      [lon, lat + 1],
      [lon, lat],
    ].map((c) => (height === undefined ? c : [...c, height]));
  const landings = [
    {
      type: 'Feature',
      properties: { id: 'plain', name: 'Plain' },
      geometry: { type: 'Polygon', coordinates: [square(-40, 35)] },
    },
    {
      type: 'Feature',
      properties: { id: 'red', name: 'Red', fill: '#ff0000' },
      geometry: { type: 'Polygon', coordinates: [square(-38, 35)] },
    },
    {
      type: 'Feature',
      properties: { id: 'solid', name: 'Solid', 'fill-opacity': 1 },
      geometry: { type: 'Polygon', coordinates: [square(-36, 35)] },
    },
    {
      type: 'Feature',
      properties: { id: 'raised', name: 'Raised', stroke: '#0000ff' },
      geometry: { type: 'Polygon', coordinates: [square(-34, 35, 500)] },
    },
    {
      type: 'Feature',
      properties: { name: 'Collection' },
      geometry: {
        type: 'GeometryCollection',
        geometries: [
          {
            type: 'LineString',
            coordinates: [
              [-30, 35],
              [-29, 36],
            ],
          },
        ],
      },
    },
  ];
  const env = createCableHarness({ source: geometrySource([], landings) });
  await env.load();
  const fills = [...env.set('fills').items.values()];
  assert.equal(fills.length, 4);
  const landing = [0xbf / 255, 0xf7 / 255, 0xe6 / 255];
  // The fill keeps the source's alpha; fill-opacity replaces it.
  assert.deepEqual(fills[0].fill, [...landing, 0.35]);
  assert.deepEqual(fills[1].fill, [1, 0, 0, 0.35]);
  assert.deepEqual(fills[2].fill, [...landing, 1]);
  assert.ok(fills.slice(0, 3).every((fill) => fill.height === 'clampGround'));
  // Heights keep a polygon off the ground, outlined in its stroke.
  assert.equal(fills[3].height, 'absolute');
  assert.equal(fills[3].geometry.perPositionHeight, true);
  assert.equal(fills[3].lit, true);
  assert.deepEqual(fills[3].outline, [0, 0, 1, 1]);
  assert.equal(fills[3].geometry.rings[0].length, 5);
  // A feature with no reference still draws, unpicked and with no reference.
  const lines = [...env.set('lines').items.values()];
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].style.color, [...landing, 0.9]);
  env.setEye(-37, 35.5, 400_000);
  env.moveEnd();
  env.raiseSweep();
  assert.equal(env.set('references').items.size, 4);
  assert.deepEqual(picksOf(env, 'lines'), [null]);
  env.layer.destroy();
});

test('reference ids follow the features, missing and repeated ids included', async () => {
  const features = multipartCableFixture();
  features[1].properties.coordinates = [-39, 35];
  features[1].id = 'alpha_2';
  delete features[1].properties.id;
  const generated = structuredClone(features[1]);
  delete generated.id;
  generated.properties.name = 'Generated cable';
  features.push(generated);
  const repeated = structuredClone(features[1]);
  repeated.properties.id = 'alpha';
  repeated.properties.name = 'Repeated ID cable';
  features.push(repeated);
  const env = createCableHarness({ source: geometrySource(features) });
  await env.load();
  env.setEye(-39.5, 35, 400_000);
  env.moveEnd();
  env.raiseSweep();
  assert.deepEqual([...env.set('references').items.keys()].sort(), [
    'cable-reference-0-alpha',
    'cable-reference-1-alpha_2',
    'cable-reference-2-cable-2',
    'cable-reference-3-alpha',
  ]);
  assert.equal(env.set('lines').items.size, 6);
  env.layer.destroy();
});

test('every bundled cable segment is drawn with its source feature', async () => {
  const { features } = JSON.parse(
    readFileSync(
      new URL(
        './local_data/telegeography_submarine_cables/cable-geo.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  const expandedFeatures = features.flatMap((feature) =>
    feature.geometry.coordinates.map(() => feature),
  );
  assert.ok(expandedFeatures.length > features.length);
  const env = createCableHarness({ source: geometrySource(features) });
  await env.load();
  const lineSet = env.set('lines');
  assert.equal(lineSet.items.size, expandedFeatures.length);
  const destinations = picksOf(env, 'lines');
  for (const [index, feature] of expandedFeatures.entries()) {
    const round = (value) => Math.round(value * 1e9) / 1e9;
    assert.deepEqual(destinations[index], {
      lon: round(feature.properties.coordinates[0]),
      lat: round(feature.properties.coordinates[1]),
    });
  }
  assert.equal(
    env.set('references').items.size,
    0,
    'orbital view does not materialize 700+ ambient stems',
  );
  env.layer.destroy();
});

test('all coastal landing micro-nodes upload in one absolute-height batch with zero reveal frames', async () => {
  const count = 120;
  const point = (i, lon, lat) => ({
    type: 'Feature',
    id: `landing-${i}`,
    properties: { id: `landing-${i}`, name: `Landing ${i}` },
    geometry: { type: 'Point', coordinates: [lon, lat] },
  });
  const landingPoints = Array.from({ length: count }, (_, i) =>
    point(i, -45 + (i % 20) * 0.25, 30 + Math.floor(i / 20) * 0.25),
  );
  const env = createCableHarness({ source: geometrySource([], landingPoints) });
  let renderRequests = 0;
  env.viewer.scene.requestRender = () => {
    renderRequests++;
  };
  const pins = env.set('pins');
  await env.load();
  assert.equal(
    pins.items.size,
    count,
    'every landing micro-node uploads at once',
  );
  assert.equal(pins.writes, 1, 'exactly one batch write on load');
  for (const pin of pins.items.values()) {
    assert.equal(pin.height, 'absolute');
    assert.equal(pin.pos.height, 0);
    assert.equal(pin.anchor, 'center');
    assert.equal(pin.disableDepthTest, Infinity);
  }
  renderRequests = 0;
  env.raiseSweep();
  env.raiseSweep();
  assert.equal(pins.writes, 1, 'no per-frame reveal upserts');
  assert.equal(renderRequests, 0, 'zero reveal-driven render requests');

  // Close zoom caps materialized stems at CABLE_STEM_MAX_COUNT and eases
  // trailing ranks so dense hubs do not hard-pop stems while panning.
  env.setEye(-42.5, 30.5, 300_000);
  env.moveEnd();
  env.raiseSweep();
  assert.equal(env.set('stems').items.size, CABLE_STEM_MAX_COUNT);
  assert.equal(env.set('references').items.size, CABLE_STEM_MAX_COUNT);
  const stemAlphas = [...env.set('stems').items.values()].map(
    (s) => s.style.color[3],
  );
  assert.ok(
    Math.min(...stemAlphas) < Math.max(...stemAlphas),
    'trailing rank slots fade smoothly below full close-zoom alpha',
  );
  env.layer.destroy();
});

test('split-feature selection avoids duplicate stems, follows cable hue, and skips unchanged orbital upserts', async () => {
  _resetSelectionForTest();
  const split = [
    {
      type: 'Feature',
      properties: {
        id: 'hybrid',
        name: 'Hybrid Cable',
        color: '#ffb648',
        quality: 'partial',
        coordinates: [-55, 35],
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-55, 35],
          [-54, 35],
        ],
      },
    },
    {
      type: 'Feature',
      properties: {
        id: 'hybrid',
        name: 'Hybrid Cable',
        color: '#ffb648',
        quality: 'stylized',
        coordinates: [-36, 35],
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-36, 35],
          [-35, 35],
        ],
      },
    },
  ];
  const env = createCableHarness({ source: geometrySource(split) });
  await env.load();
  // Zoom in over the 2nd feature's reference and click its line (no ground
  // point → anchors at its own reference, not feature 0's).
  env.setEye(-36, 35, 400_000);
  env.moveEnd();
  env.raiseSweep();
  const [, secondLineId] = env.set('lines').items.keys();
  env.click({ set: env.set('lines').spec.id, id: secondLineId });
  assert.equal(
    env.set('stems').items.size,
    1,
    'clicking the 2nd split feature promotes its stem instead of drawing two',
  );
  assert.equal(
    env.set('stems').items.has('selected-cable-reference'),
    false,
    'no duplicate dedicated anchor stem on top of the promoted feature stem',
  );
  const lastEntries = env.hostCalls
    .filter(([type]) => type === 'entries')
    .at(-1)[2];
  const card = lastEntries.find((e) => e.selected);
  assert.equal(card.accent, '#ffb648', 'selected card follows cable hue');
  const [promotedStem] = env.set('stems').items.values();
  assert.deepEqual(promotedStem.style.color.slice(0, 3), [
    1,
    0xb6 / 255,
    0x48 / 255,
  ]);

  // Clicking a distant ground stretch at orbit skips redundant stem writes on
  // repeat sweeps with the camera parked.
  env.setEye(-38, 35, 5_000_000);
  env.moveEnd();
  env.raiseSweep();
  env.click(
    { set: env.set('lines').spec.id, id: secondLineId },
    fromDegrees(-35.5, 35, 0),
  );
  assert.equal(env.set('stems').items.size, 1);
  const writesAfterSelect = env.set('stems').writes;
  env.moveEnd();
  env.raiseSweep();
  assert.equal(
    env.set('stems').writes,
    writesAfterSelect,
    'unchanged selected stretch does not rewrite stems on repeat moveEnd',
  );
  env.layer.destroy();
  _resetSelectionForTest();
});

test('geometry_quality defaults and source.cableStyle hook differentiate surveyed, partial and stylized routes', async () => {
  const routes = [
    {
      type: 'Feature',
      properties: {
        id: 'c-surveyed',
        name: 'Surveyed Cable',
        color: '#22aa88',
        quality: 'surveyed',
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-40, 35],
          [-39, 35],
        ],
      },
    },
    {
      type: 'Feature',
      properties: {
        id: 'c-partial',
        name: 'Partial Cable',
        color: '#22aa88',
        quality: 'partial',
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-40, 36],
          [-39, 36],
        ],
      },
    },
    {
      type: 'Feature',
      properties: {
        id: 'c-stylized',
        name: 'Stylized Cable',
        color: '#22aa88',
        quality: 'stylized',
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-40, 37],
          [-39.75, 37],
          [-39.75, 37.25],
          [-39.5, 37.25],
        ],
      },
    },
  ];
  const coreEnv = createCableHarness({ source: geometrySource(routes) });
  await coreEnv.load();
  const [surveyed, partial, stylized] = [
    ...coreEnv.set('lines').items.values(),
  ];
  assert.equal(surveyed.widthPx, 2.4);
  assert.equal(surveyed.style.color[3], 0.88);
  assert.equal(partial.widthPx, 2.2);
  assert.equal(partial.style.color[3], 0.68);
  assert.equal(stylized.widthPx, 2.0);
  assert.equal(stylized.style.color[3], 0.44);
  // All-solid line sets skip setOptions({ alpha }) traversals.
  coreEnv.setEye(-40, 35, 9_000_000);
  coreEnv.moveEnd();
  coreEnv.raiseSweep();
  assert.equal(coreEnv.set('lines').spec.alpha, undefined);
  coreEnv.layer.destroy();

  // Custom source.cableStyle hook overrides styling per feature quality.
  const hookSource = {
    ...geometrySource(routes),
    cableStyle(feature, { quality }) {
      if (quality === 'surveyed') {
        return {
          widthPx: 7.5,
          style: {
            kind: 'glow',
            color: [0.1, 0.76, 0.7, 0.9],
            power: 0.3,
            taper: 1,
          },
        };
      }
      return {
        widthPx: 1.35,
        style: { kind: 'solid', color: [0.44, 0.62, 0.71, 0.28] },
      };
    },
  };
  const customEnv = createCableHarness({ source: hookSource });
  await customEnv.load();
  const [hSurveyed, hPartial, hStylized] = [
    ...customEnv.set('lines').items.values(),
  ];
  assert.equal(hSurveyed.widthPx, 7.5);
  assert.equal(hSurveyed.style.kind, 'glow');
  assert.equal(hPartial.widthPx, 1.35);
  assert.equal(hStylized.style.kind, 'solid');

  // Eye-height distance attenuation updates glow line sets in place.
  assert.ok(lineAlphaForHeightM(300_000) === 1);
  assert.ok(lineAlphaForHeightM(8_000_000) < lineAlphaForHeightM(2_000_000));
  assert.ok(stemElevationFactor(CABLE_STEM_MAX_DISTANCE_M) === 0);
  assert.ok(stemElevationFactor(CABLE_STEM_FULL_DISTANCE_M) === 1);
  customEnv.setEye(-40, 35, 300_000);
  customEnv.moveEnd();
  customEnv.raiseSweep();
  assert.equal(customEnv.set('lines').spec.alpha, 1);
  customEnv.setEye(-40, 35, 9_000_000);
  customEnv.moveEnd();
  customEnv.raiseSweep();
  assert.equal(customEnv.set('lines').spec.alpha, 0.6);
  customEnv.layer.destroy();
});

test('paintRect gating suppresses naked unlabeled poles and skewered below-placed pills', async () => {
  const landings = [
    {
      type: 'Feature',
      id: 'above-ok',
      properties: { id: 'above-ok', name: 'Bude, UK, United Kingdom', n: 8 },
      geometry: { type: 'Point', coordinates: [-4.55, 50.83] },
    },
    {
      type: 'Feature',
      id: 'below-skewered',
      properties: {
        id: 'below-skewered',
        name: 'Swansea, UK, United Kingdom',
        n: 2,
      },
      geometry: { type: 'Point', coordinates: [-4.0, 51.6] },
    },
    {
      type: 'Feature',
      id: 'collision-hidden',
      properties: {
        id: 'collision-hidden',
        name: 'Brean, United Kingdom',
        n: 1,
      },
      geometry: { type: 'Point', coordinates: [-3.01, 51.29] },
    },
    {
      type: 'Feature',
      id: 'raw-coord',
      properties: { id: 'raw-coord', name: '52.31°N 6.10°W, Ireland', n: 1 },
      geometry: { type: 'Point', coordinates: [-6.1, 52.31] },
    },
  ];
  const rects = new Map([
    [
      'landing-point-reference-0-above-ok',
      { anchorX: 400, anchorY: 300, x: 350, y: 268, w: 100, h: 22 },
    ],
    [
      'landing-point-reference-1-below-skewered',
      { anchorX: 420, anchorY: 310, x: 370, y: 320, w: 100, h: 22 },
    ],
  ]);
  const env = createCableHarness({
    source: geometrySource([], landings),
    paintRect: (_sourceId, entryId) => rects.get(entryId) ?? null,
  });
  await env.load();

  assert.equal(isCoordinateFallbackLabel('52.31°N 6.10°W'), true);
  assert.equal(isCoordinateFallbackLabel('52.31°N 6.10°W, Ireland'), true);
  assert.equal(isCoordinateFallbackLabel('Bude, United Kingdom'), false);
  assert.equal(
    cleanCableLabel('Oxwich Bay, UK, United Kingdom'),
    'Oxwich Bay, United Kingdom',
  );

  // Major hub (`n >= 4`) gets cyan orbital hub styling; minor landings stay subtle.
  const [hubPin, minorPin] = env.set('pins').items.values();
  assert.deepEqual(hubPin.size, [
    CABLE_HUB_NODE_SIZE_PX,
    CABLE_HUB_NODE_SIZE_PX,
  ]);
  assert.deepEqual(hubPin.scaleByDistance, CABLE_HUB_SCALE_BY_DISTANCE);
  assert.deepEqual(hubPin.fadeByDistance, CABLE_HUB_FADE_BY_DISTANCE);
  assert.equal(
    `#${hubPin.color
      .slice(0, 3)
      .map((v) =>
        Math.round(v * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')}`,
    HUB_LANDING_COLOR,
  );
  assert.deepEqual(minorPin.size, [CABLE_NODE_SIZE_PX, CABLE_NODE_SIZE_PX]);

  // Move to close zoom over the Celtic Sea: ONLY `above-ok` gets a stem.
  env.setEye(-4.2, 51.3, 250_000);
  env.moveEnd();
  env.raiseSweep();
  const stems = [...env.set('stems').items.keys()];
  assert.deepEqual(
    stems,
    ['landing-point-reference-0-above-ok'],
    'only cleanly above-placed named labels materialize a stem',
  );
  const entries = env.hostCalls
    .filter(([type]) => type === 'entries')
    .at(-1)[2];
  assert.ok(
    entries.every((e) => !e.id.includes('raw-coord')),
    'raw coordinate fallback labels are suppressed',
  );
  const bude = entries.find((e) => e.id.includes('above-ok'));
  assert.equal(bude?.title, 'Bude, United Kingdom');

  // Transient 1-2 frame paintRect misses and viewport-clamped above pills never
  // collapse an already-active close-up stem (prevents Bude 11-17 km snap).
  rects.delete('landing-point-reference-0-above-ok');
  env.setEye(-4.55, 50.83, 13_500);
  env.raiseSweep();
  env.setEye(-4.55, 50.83, 11_000);
  env.raiseSweep();
  assert.equal(
    env.set('stems').items.has('landing-point-reference-0-above-ok'),
    true,
    'transient 1-2 frame paintRect misses do not collapse an active stem',
  );
  // Restoring a viewport-top-clamped above rect keeps the stem rock-solid.
  rects.set('landing-point-reference-0-above-ok', {
    anchorX: 400,
    anchorY: 22,
    x: 350,
    y: 4,
    w: 100,
    h: 22,
  });
  env.setEye(-4.55, 50.83, 15_000);
  env.raiseSweep();
  assert.equal(
    env.set('stems').items.has('landing-point-reference-0-above-ok'),
    true,
    'viewport-top-clamped above pill keeps its stem without collapsing',
  );
  env.layer.destroy();
});

test('transatlantic cables stay visible at close coastal zoom over Bude (11-27 km) and NY (50-350 km)', async () => {
  const transatlantic = [
    {
      type: 'Feature',
      properties: {
        id: 'tat-bude-ny',
        name: 'TAT Bude-NY',
        quality: 'surveyed',
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-72.87, 40.77], // Shirley, NY
          [-50.0, 45.0],
          [-25.0, 49.0],
          [-4.55, 50.83], // Bude, UK
        ],
      },
    },
    {
      type: 'Feature',
      properties: {
        id: 'pacific-far',
        name: 'Far Pacific',
        quality: 'surveyed',
      },
      geometry: {
        type: 'LineString',
        coordinates: [
          [140.0, -35.0],
          [145.0, -35.0],
        ],
      },
    },
  ];
  const env = createCableHarness({ source: geometrySource(transatlantic) });
  await env.load();

  // Over Bude at 27 km and 11 km (mid-Atlantic centroid is ~2,700 km away, far past horizon!).
  for (const alt of [45_000, 27_300, 11_000, 102_000]) {
    env.setEye(-4.55, 50.83, alt);
    env.moveEnd();
    env.raiseSweep();
    const [tat, pacific] = env.set('lines').items.values();
    assert.equal(
      tat.show,
      true,
      `Bude transatlantic cable stays visible at ${alt} m`,
    );
    assert.equal(
      pacific.show,
      false,
      `antipodal Pacific cable stays culled at ${alt} m`,
    );
  }

  // Over Shirley, NY at 350 km and 50 km (no single-frame dropout crossing 350 km).
  for (const alt of [600_000, 350_000, 180_000, 50_000]) {
    env.setEye(-72.87, 40.77, alt);
    env.moveEnd();
    env.raiseSweep();
    const [tat] = env.set('lines').items.values();
    assert.equal(
      tat.show,
      true,
      `NY transatlantic cable stays visible at ${alt} m`,
    );
  }
  env.layer.destroy();
});

test('Bude stem stays monotonic across moveEnd / LOAD COMPLETE paintRect invalidation bursts', async () => {
  const landings = [
    {
      type: 'Feature',
      id: 'bude-uk',
      properties: { id: 'bude-uk', name: 'Bude, United Kingdom', n: 8 },
      geometry: { type: 'Point', coordinates: [-4.55, 50.83] },
    },
  ];
  const budeId = 'landing-point-reference-0-bude-uk';
  const rects = new Map([
    [budeId, { anchorX: 640, anchorY: 360, x: 580, y: 326, w: 120, h: 22 }],
  ]);
  const env = createCableHarness({
    source: geometrySource([], landings),
    paintRect: (_sourceId, entryId) => rects.get(entryId) ?? null,
  });
  await env.load();

  // Descend to Bude at 11,048 m and simulate worldOverlay postRender reporting
  // Bude painted via `onVisibilityChange`.
  env.setEye(-4.55, 50.83, 11_048);
  env.moveEnd();
  env.raiseSweep();
  const lastEntriesCall = env.hostCalls
    .filter(([type]) => type === 'entries')
    .at(-1);
  const onVisibilityChange = lastEntriesCall?.[3]?.onVisibilityChange;
  assert.equal(
    typeof onVisibilityChange,
    'function',
    'paintRect-capable host registers onVisibilityChange for durable stem continuity',
  );
  onVisibilityChange(new Set([budeId]));

  // Simulate worldOverlay.invalidateHost() clearing _paintRectByKey between
  // postRender and preRender across 8 consecutive moveEnd / LOAD COMPLETE
  // frames from 11,048 m through 16,300 m.
  rects.clear();
  const altitudes = [
    11_048, 11_300, 11_600, 12_000, 12_400, 12_800, 14_500, 16_300,
  ];
  let prevTipH = 0;
  for (let i = 0; i < altitudes.length; i++) {
    const alt = altitudes[i];
    env.setEye(-4.55, 50.83, alt);
    if (i % 2 === 0) env.moveEnd();
    env.raiseSweep();
    const stem = env.set('stems').items.get(budeId);
    assert.ok(
      stem,
      `Bude stem must not collapse at ALT ${alt} m during paintRect invalidation burst`,
    );
    const tipH = toLonLatH(stem.positions[1]).height;
    assert.ok(
      tipH > 200,
      `Bude stem tip height (${tipH.toFixed(1)} m) must stay elevated at ALT ${alt} m`,
    );
    assert.ok(
      tipH >= prevTipH,
      `Bude stem tip height must stay monotonic (${tipH.toFixed(1)} m >= ${prevTipH.toFixed(1)} m) at ALT ${alt} m`,
    );
    prevTipH = tipH;
  }

  // Genuine disappearance reported by onVisibilityChange drops the stem cleanly
  // (no naked pole) and requests a render on a settled camera.
  const rendersBeforeHide = env.renderRequests.length;
  onVisibilityChange(new Set());
  assert.ok(
    env.renderRequests.length > rendersBeforeHide,
    'hiding a painted close-zoom label requests a sync render',
  );
  env.raiseSweep();
  assert.equal(
    env.set('stems').items.has(budeId),
    false,
    'genuinely hidden label drops its stem cleanly',
  );

  // Re-appearing on a settled camera requests one render and restores the stem.
  rects.set(budeId, {
    anchorX: 640,
    anchorY: 360,
    x: 580,
    y: 326,
    w: 120,
    h: 22,
  });
  const rendersBeforeShow = env.renderRequests.length;
  onVisibilityChange(new Set([budeId]));
  assert.ok(
    env.renderRequests.length > rendersBeforeShow,
    're-appearing close-zoom label requests a sync render',
  );
  env.raiseSweep();
  assert.equal(
    env.set('stems').items.has(budeId),
    true,
    're-appearing close-zoom label restores its stem immediately',
  );
  // Steady-state repeat notification with identical membership requests zero renders.
  const rendersAtSteady = env.renderRequests.length;
  onVisibilityChange(new Set([budeId]));
  assert.equal(
    env.renderRequests.length,
    rendersAtSteady,
    'steady-state visibility snapshot requests zero extra renders',
  );

  env.layer.destroy();
});
