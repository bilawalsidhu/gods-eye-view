import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { SCENES, runScene } from '../testSupport/detectionGolden.mjs';
import { useDetectionPhaseTimeline } from './detectionPhases.js';
import {
  DetectionSolveInput,
  DetectionSolveOutput,
  MOTION_REST,
  P_ALTITUDE,
  P_BOX_BUDGET,
  P_DENSITY,
  P_HEIGHT,
  P_KEYHOLE_RADIUS,
  P_KEYHOLE_X,
  P_KEYHOLE_Y,
  P_LABEL_BUDGET,
  P_LAST_SOLVE_ALTITUDE,
  P_METERS_PER_PX,
  P_MOTION,
  P_NOW,
  P_OUTSIDE_OPACITY,
  P_VIEW_REGIME,
  P_WIDTH,
  P_WORLD_LEVEL,
  ROW_LABEL_ELIGIBLE,
  packBoxState,
  solveDetection,
} from './detectionSolve.js';
import { VIEW_BAND_IDS } from './viewBands.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';

// Sampled in a predictable V8 of their own (testSupport/predictableV8.mjs).
const allocationTest = predictableTests(import.meta.url);
// The solve's test at globe view runs in a process of its own: its steady
// frames are those of one view, the solve optimized for it alone.
const solveAllocationTest = predictableTests(
  import.meta.url,
  "the solve's allocation test passes in a predictable V8 of its own",
);

// The sampling heap profiler, keeping what a collection freed: a sampled
// allocation is one some code made, however short it lived. A function that
// allocates nothing is never sampled, so no allocation found is not a matter
// of chance; one made each frame is sampled at this interval for certain.
const SAMPLING_INTERVAL_BYTES = 16;

async function sampleAllocations(run) {
  const session = new Session();
  session.connect();
  try {
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: SAMPLING_INTERVAL_BYTES,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    await run();
    const { profile } = await session.post('HeapProfiler.stopSampling');
    return profile;
  } finally {
    session.disconnect();
  }
}

/** Bytes sampled where `match(callFrame)` is the allocating frame. */
function sampledBytes(profile, match) {
  const found = [];
  const visit = (node) => {
    if (node.selfSize > 0 && match(node.callFrame))
      found.push(
        `${node.callFrame.functionName || '(anonymous)'} ${node.callFrame.url}:${node.callFrame.lineNumber + 1} ${node.selfSize} B`,
      );
    for (const child of node.children ?? []) visit(child);
  };
  visit(profile.head);
  return found;
}

function solveScene(count) {
  const input = new DetectionSolveInput();
  input.ensureRows(count);
  input.ensureLayers(2);
  input.rowCount = count;
  input.layerCount = 2;
  input.layerIds[0] = 'flights';
  input.layerIds[1] = 'ais-live-vessels';
  for (let l = 0; l < 2; l++) {
    input.layerWeight[l] = 1;
    input.layerPrevQuota[l] = Number.NaN;
  }
  for (let i = 0; i < count; i++) {
    input.x[i] = 40 + (i % 30) * 50;
    input.y[i] = 40 + Math.floor(i / 30) * 30;
    input.halfW[i] = 11;
    input.halfH[i] = 7;
    const lon = (i * 1000) / 6_371_000;
    input.wx[i] = 6_371_000 * Math.cos(lon);
    input.wy[i] = 6_371_000 * Math.sin(lon);
    input.keyholeAlpha[i] = 1;
    input.band[i] = 8;
    input.priority[i] = 25 + (i % 7);
    input.hash[i] = (i * 2654435761) >>> 0;
    input.layer[i] = i % 2;
    input.flags[i] = ROW_LABEL_ELIGIBLE;
    packBoxState(input, i, null);
  }
  const p = input.params;
  p[P_WIDTH] = 1600;
  p[P_HEIGHT] = 900;
  p[P_KEYHOLE_X] = 800;
  p[P_KEYHOLE_Y] = 450;
  p[P_KEYHOLE_RADIUS] = 400;
  p[P_OUTSIDE_OPACITY] = 0.01;
  p[P_ALTITUDE] = 1_000_000;
  p[P_METERS_PER_PX] = 500;
  p[P_BOX_BUDGET] = 60;
  p[P_LABEL_BUDGET] = 24;
  p[P_NOW] = 100_000;
  p[P_LAST_SOLVE_ALTITUDE] = Number.NaN;
  p[P_MOTION] = MOTION_REST;
  p[P_DENSITY] = 50;
  p[P_VIEW_REGIME] = VIEW_BAND_IDS.indexOf('country');
  p[P_WORLD_LEVEL] = -1;
  return input;
}

allocationTest(
  'a steady solve allocates nothing in detectionSolve.js',
  async () => {
    const input = solveScene(600);
    const output = new DetectionSolveOutput();
    // Its columns, tables and maps grow to the scene first.
    for (let i = 0; i < 3000; i++) solveDetection(input, output);
    const profile = await sampleAllocations(() => {
      for (let i = 0; i < 200; i++) {
        input.params[P_NOW] += 16;
        solveDetection(input, output);
      }
    });
    assert.deepEqual(
      sampledBytes(profile, (frame) =>
        frame.url.endsWith('/detectionSolve.js'),
      ),
      [],
    );
  },
);

// The phases' measures (detectionPhases.js).
const PHASE_FUNCTIONS = new Set(['phaseBegin', 'phaseEnd', 'clearPhases']);

// The paint rows' arrays keep their backing stores between frames.
const PAINT_ROW_FUNCTIONS = new Set([
  '_pushPaintRow',
  '_pushSampleRow',
  '_pushProtectedRow',
  '_pushGlyphRow',
  '_pushBoxRow',
  '_releasePaintRows',
]);

allocationTest(
  'steady frames grow none of the paint rows’ arrays, and their phases allocate nothing',
  async (t) => {
    // `still` (48 frames): its contacts and camera hold, so after a few
    // frames every row array has grown to the scene.
    const warmFrames = 12;
    // A timeline whose measures keep nothing, so what is sampled in the
    // phases' functions is theirs (a page's `performance.measure` makes an
    // entry each call, a few a paint, in its own code).
    const clock = new Float64Array(1);
    const before = useDetectionPhaseTimeline({
      now: () => (clock[0] += 0.25),
      measure() {},
      clearMeasures() {},
    });
    t.after(() => useDetectionPhaseTimeline(before));
    // Whole runs first, so what is sampled runs optimized (including TurboFan
    // tier-up on V8 14 / Node 26), as after a few seconds in a page.
    for (let run = 0; run < 8; run++) await runScene('still');
    let session = null;
    let started = null;
    let profile = null;
    await runScene('still', {
      variant: {
        async afterFrame({ frame }) {
          if (frame === warmFrames - 1) {
            session = new Session();
            session.connect();
            await session.post('HeapProfiler.enable');
            await session.post('HeapProfiler.startSampling', {
              samplingInterval: SAMPLING_INTERVAL_BYTES,
              includeObjectsCollectedByMajorGC: true,
              includeObjectsCollectedByMinorGC: true,
            });
            started = frame;
          } else if (frame === 47) {
            ({ profile } = await session.post('HeapProfiler.stopSampling'));
            session.disconnect();
          }
        },
      },
    });
    assert.equal(started, warmFrames - 1);
    assert.ok(profile, 'the scene ran to its last frame');
    assert.deepEqual(
      sampledBytes(
        profile,
        (frame) =>
          (frame.url.endsWith('/detection.js') &&
            PAINT_ROW_FUNCTIONS.has(frame.functionName)) ||
          (frame.url.endsWith('/detectionPhases.js') &&
            PHASE_FUNCTIONS.has(frame.functionName)),
      ),
      [],
    );
  },
);

// What a solve and its label placement run (detection.js, labelArbiter.js).
const SOLVE_FUNCTIONS = new Set([
  '_solveOverlay',
  '_buildLabelPlacementsInto',
  '_materializeCandidate',
]);
const ARBITER_FUNCTIONS = new Set(['collidesExcludingOwner']);

solveAllocationTest(
  'steady frames at globe view build and place label candidates allocating nothing, the solve under a kilobyte',
  async (t) => {
    // `portSatellites`' satellites and aircraft standing still, the camera
    // parked at 12,000 km: solves on their cadence, labels placed by their corners
    // each paint. Sampled from frame 30 to 47, after 40 whole runs: the
    // solve is a large function, optimized only once it has run a while,
    // as after a few seconds in a page.
    const scene = {
      ...SCENES.portSatellites,
      frames: 48,
      build(random, view) {
        // Every contact where it stands (no segment), as a view at rest
        // between feed updates: no contact comes into or leaves the labels.
        const layers = SCENES.portSatellites.build(random, view);
        for (const layer of layers)
          for (const obj of layer.objects) obj._seg = undefined;
        return layers;
      },
      step(_f, world) {
        world.aim({ lon: 20, lat: 10, height: 12_000_000 });
      },
    };
    const clock = new Float64Array(1);
    const before = useDetectionPhaseTimeline({
      now: () => (clock[0] += 0.25),
      measure() {},
      clearMeasures() {},
    });
    t.after(() => useDetectionPhaseTimeline(before));
    for (let run = 0; run < 40; run++)
      await runScene('portSatellitesParked', { scene });
    let session = null;
    let profile = null;
    await runScene('portSatellitesParked', {
      scene,
      variant: {
        async afterFrame({ frame }) {
          if (frame === 29) {
            session = new Session();
            session.connect();
            await session.post('HeapProfiler.enable');
            await session.post('HeapProfiler.startSampling', {
              samplingInterval: SAMPLING_INTERVAL_BYTES,
              includeObjectsCollectedByMajorGC: true,
              includeObjectsCollectedByMinorGC: true,
            });
          } else if (frame === 47) {
            ({ profile } = await session.post('HeapProfiler.stopSampling'));
            session.disconnect();
          }
        },
      },
    });
    assert.ok(profile, 'the scene ran to its last frame');
    const sampled = sampledBytes(
      profile,
      (frame) =>
        (frame.url.endsWith('/detection.js') &&
          SOLVE_FUNCTIONS.has(frame.functionName)) ||
        (frame.url.endsWith('/labelArbiter.js') &&
          ARBITER_FUNCTIONS.has(frame.functionName)),
    );
    // Building a candidate and testing its corners against the occupied
    // rectangles allocate nothing.
    assert.deepEqual(
      sampled.filter((line) =>
        /^(_materializeCandidate|collidesExcludingOwner) /.test(line),
      ),
      [],
    );
    // The solve and the corners' placement allocate a few hundred bytes over
    // these 18 frames (about 150 KB before they kept their numbers out of
    // boxes, their arrays' stores and their maps' tables): what is left is
    // not yet found, and is held under a kilobyte.
    const bytes = sampled.reduce(
      (sum, line) => sum + Number(/ (\d+) B$/.exec(line)?.[1] ?? 0),
      0,
    );
    assert.ok(bytes < 1024, `${bytes} B: ${sampled.join('; ')}`);
  },
);

// The horizon's test of each row: the collection's (`_liftedVisible`), the
// paint's and the solve's (`_rowAboveHorizon`) and a kept glyph's, on the
// numbers taken once a pass (`horizonInto`), and what they reach.
const ROW_HORIZON_FUNCTIONS = new Set([
  '_rowHorizonHides',
  '_liftedVisible',
  'isOccludedAt',
  'isPointVisibleAt',
]);
const PASS_HORIZON_FUNCTIONS = new Set([
  '_takeRowHorizon',
  'horizonInto',
  'horizonNumbers',
]);

/**
 * Bytes sampled under (or in) a function of `names`, as found; not those
 * under a function of `apart` called from one.
 */
function bytesUnder(profile, names, apart = new Set()) {
  const found = [];
  let total = 0;
  const visit = (node, under) => {
    const name = node.callFrame.functionName;
    const inside = !apart.has(name) && (under || names.has(name));
    if (node.selfSize > 0 && inside) {
      total += node.selfSize;
      found.push(
        `${node.callFrame.functionName || '(anonymous)'} ${node.callFrame.url}:${node.callFrame.lineNumber + 1} ${node.selfSize} B`,
      );
    }
    for (const child of node.children ?? []) visit(child, inside);
  };
  visit(profile.head, false);
  return { found, total };
}

allocationTest(
  'the rows’ horizon tests allocate nothing, the numbers taken once a pass',
  async () => {
    // `portLimb`: source rows about the limb, culled at the horizon in the
    // collection and tested again in each paint and solve.
    const warmFrames = 10;
    for (let run = 0; run < 4; run++) await runScene('portLimb');
    let session = null;
    let profile = null;
    const { horizonCalls, frames } = await runScene('portLimb', {
      variant: {
        async afterFrame({ frame }) {
          if (frame === warmFrames - 1) {
            session = new Session();
            session.connect();
            await session.post('HeapProfiler.enable');
            await session.post('HeapProfiler.startSampling', {
              samplingInterval: SAMPLING_INTERVAL_BYTES,
              includeObjectsCollectedByMajorGC: true,
              includeObjectsCollectedByMinorGC: true,
            });
          } else if (frame === 39) {
            ({ profile } = await session.post('HeapProfiler.stopSampling'));
            session.disconnect();
          }
        },
      },
    });
    assert.ok(profile, 'the scene ran to its last frame');
    // Counted: no row asks the port; the numbers are taken a few times a
    // frame (a pass each), not once a row.
    assert.equal(horizonCalls.isOccludedAt, 0);
    assert.ok(horizonCalls.horizonInto > 0);
    assert.ok(
      horizonCalls.horizonInto <= 4 * frames.length,
      `${horizonCalls.horizonInto} over ${frames.length} frames`,
    );
    // Nothing a row. A pass's taking runs once or twice a frame, so it is
    // never optimized: the eye's numbers it reads (Cesium's
    // `Cartesian3.equals`) are boxed, a few a taking, not a row's worth (the
    // scene has 120 rows).
    assert.deepEqual(
      bytesUnder(profile, ROW_HORIZON_FUNCTIONS, PASS_HORIZON_FUNCTIONS).found,
      [],
    );
    const pass = bytesUnder(profile, PASS_HORIZON_FUNCTIONS);
    assert.ok(
      pass.total <= 256 * horizonCalls.horizonInto,
      `${pass.total} B over ${horizonCalls.horizonInto} takings: ${pass.found.join(', ')}`,
    );
  },
);
