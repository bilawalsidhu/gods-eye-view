/**
 * Steady paints over detection sources allocate nothing: each scene run
 * whole first, in a process of its own (a test file's), so what is sampled
 * runs optimized as it does after a few seconds in a page.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { runScene } from '../testSupport/detectionGolden.mjs';
import { useDetectionPhaseTimeline } from './detectionPhases.js';
import { PackedDetectionColumns } from './detectionSource.js';
import { threadTransport } from '../testSupport/detectionTransport.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Allocations are sampled in a V8 that runs nothing on other threads
// (`--predictable`): compiles and collections done elsewhere land whenever
// those threads get to them, later on a loaded machine (as under the full
// suite), so code not yet optimized, or let go, could be sampled depending
// on time. Run otherwise, this file runs itself so, and passes as it does.
const PREDICTABLE = process.execArgv.includes('--predictable');
// A run with inlining off (`--no-turbo-inlining --no-maglev-inlining`):
// every byte is charged to the function that allocates it. With inlining
// on, a callee V8 inlines is charged to its caller: the box releases a row
// below the horizon notes (`markRelease`, a key and a record each) are
// charged to `_rowAboveHorizon` where V8 inlines them, and are left out
// there; with it off, `_rowAboveHorizon` is sampled whole.
const INLINING = !process.execArgv.includes('--no-turbo-inlining');
/** What a run with inlining left out besides: `_rowAboveHorizon`. */
function withInlined(names = []) {
  return new Set(INLINING ? [...names, '_rowAboveHorizon'] : names);
}

/** This process's environment, but the test runner's context for a child. */
function withoutTestContext() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}
const allocationTest = PREDICTABLE ? test : () => {};
// The tests through a worker run in a process of their own (`WORKER_TESTS`):
// the page's JIT state there is theirs alone, as in a page (after the other
// tests, a global property changed between their runs throws out code many
// functions share, and the sampled frames could run it unoptimized).
const WORKER_TESTS = 'through a worker';
for (const [name, flags] of [
  ['the allocation tests pass in a predictable V8', []],
  [
    'the allocation tests pass in a predictable V8 with inlining off, each byte charged to the function allocating it',
    ['--no-turbo-inlining', '--no-maglev-inlining'],
  ],
])
  for (const [part, select] of [
    ['', `--test-skip-pattern=${WORKER_TESTS}`],
    [', through a worker in a process of their own', `--test-name-pattern=${WORKER_TESTS}`],
  ])
    if (!PREDICTABLE)
      test(`${name}${part}`, () => {
        const run = spawnSync(
          process.execPath,
          [
            '--predictable',
            ...flags,
            '--test',
            '--test-reporter=spec',
            select,
            fileURLToPath(import.meta.url),
          ],
          {
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
            // A run of its own, not a part of this one's (whose reports go
            // to the runner, leaving the exit status 0).
            env: withoutTestContext(),
          },
        );
        assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
        // Never a pass by running nothing.
        assert.match(run.stdout, /ℹ pass [1-9]/);
      });

// The sampling heap profiler, keeping what a collection freed: a sampled
// allocation is one some code made, however short it lived.
const SAMPLING_INTERVAL_BYTES = 16;

/** Sample what `run` allocates. */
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

// What reads a detection source's rows each frame, by name in detection.js.
const SOURCE_ROW_FUNCTIONS = new Set([
  '_pushRow',
  '_collectSourceSlot',
  '_liftedVisible',
  '_pushSourceRows',
  '_pushSourceSlot',
  '_sourceRowMoves',
  '_refreshSources',
  '_viewRows',
  '_readRow',
  '_rowSourceId',
  '_rowRecord',
  '_placeRecord',
  '_fillRecord',
  '_spotRecord',
  '_rowAboveHorizon',
  '_projectRowAt',
  '_rowBaseHalfExtents',
  '_rowObject',
  '_rowAmbientSurface',
  '_recordAirCacheRow',
  '_beginSweep',
  '_indexOf',
  '_markHeld',
  '_indexedCell',
  '_indexedCollect',
  '_indexedReuse',
  '_pushIndexedRow',
  '_pushWorkerSample',
  '_cellOffScreen',
  '_pushReadRow',
  '_sourceRowsFor',
  '_keepPrevRows',
]);

// What reads a source's slots in detectionSource.js (`DetectionRowReader`),
// and what packs a layer's objects into columns (`PackedDetectionColumns`).
const SOURCE_READER_FUNCTIONS = new Set([
  'horizonPoint',
  'position',
  'course',
  'bracket',
  '_measure',
  '_fill',
  'begin',
  'add',
  'trim',
  'pack',
  '_typeCode',
]);

// The phases' measures (detectionPhases.js): what `performance.measure`
// keeps of each is the timeline's, allocated in its own code, not here.
const PHASE_FUNCTIONS = new Set(['phaseBegin', 'phaseEnd', 'clearPhases']);

/** Runs of a scene before the one sampled. */
const WARM_RUNS = Number(process.env.WARM ?? 12);

/**
 * What detection allocates reading sources (`SOURCE_ROW_FUNCTIONS`,
 * `SOURCE_READER_FUNCTIONS`) on frames `from` to `last` of `scene`, after
 * whole runs that warm (optimize) what it calls, as a few seconds in a page
 * do.
 */
async function sourceAllocations(
  scene,
  from,
  last,
  leaveOut = null,
  { worker = false } = {},
) {
  // A timeline whose measures keep nothing, so what is sampled in the
  // phases' functions is theirs: a page's `performance.measure` makes an
  // entry each call (a few a paint), in its own code.
  const clock = new Float64Array(1);
  const before = useDetectionPhaseTimeline({
    now: () => (clock[0] += 0.25),
    measure() {},
    clearMeasures() {},
  });
  try {
    return await sampleScene(scene, from, last, leaveOut, worker);
  } finally {
    useDetectionPhaseTimeline(before);
  }
}

/**
 * A variant giving the index its module worker in a worker thread, an
 * isolate of its own as in a page (so what is sampled is the page's thread
 * alone), each frame's answer waited for before the next.
 */
function workerHooks() {
  let transport = null;
  return {
    beforeInit(ctx) {
      transport = threadTransport();
      ctx.core.detection.useDetectionSweepTransport(transport);
    },
    async afterFrame() {
      await transport.settled();
    },
    async afterRun() {
      await transport?.close();
    },
  };
}

async function sampleScene(scene, from, last, leaveOut, worker) {
  for (let run = 0; run < WARM_RUNS; run++) {
    const hooks = worker ? workerHooks() : {};
    await runScene(scene, { variant: hooks });
    await hooks.afterRun?.();
  }
  let session = null;
  let profile = null;
  const hooks = worker ? workerHooks() : {};
  await runScene(scene, {
    variant: {
      beforeInit: hooks.beforeInit,
      async afterFrame({ frame }) {
        await hooks.afterFrame?.();
        if (frame === from - 1) {
          session = new Session();
          session.connect();
          await session.post('HeapProfiler.enable');
          await session.post('HeapProfiler.startSampling', {
            samplingInterval: SAMPLING_INTERVAL_BYTES,
            includeObjectsCollectedByMajorGC: true,
            includeObjectsCollectedByMinorGC: true,
          });
        } else if (frame === last) {
          ({ profile } = await session.post('HeapProfiler.stopSampling'));
          session.disconnect();
        }
      },
    },
  });
  await hooks.afterRun?.();
  assert.ok(profile, `the scene ran to frame ${last}`);
  return sampledBytes(
    profile,
    (frame) =>
      (frame.url.endsWith('/detection.js') &&
        SOURCE_ROW_FUNCTIONS.has(frame.functionName) &&
        !leaveOut?.has(frame.functionName)) ||
      (frame.url.endsWith('/detectionSource.js') &&
        SOURCE_READER_FUNCTIONS.has(frame.functionName) &&
        !leaveOut?.has(frame.functionName)) ||
      (frame.url.endsWith('/detectionPhases.js') &&
        PHASE_FUNCTIONS.has(frame.functionName)) ||
      // The sweep of the sources' rows (`detectionSweep.js`), in place
      // here, and its client: every function of theirs.
      ((frame.url.endsWith('/detectionSweep.js') ||
        frame.url.endsWith('/detectionSweepClient.js')) &&
        !leaveOut?.has(frame.functionName)),
  );
}

allocationTest(
  "packing a layer's objects of one shape allocates nothing",
  async () => {
    const objects = Array.from({ length: 80 }, (_, i) => ({
      sourceId: `f${i}`,
      id: 'FIRE',
      type: 'FIRE',
      tier: 'fire',
      frp: 10 + i * 1.5,
      position: { x: 6_371_000 + i, y: 0.25 * i, z: 1.5 },
      positionXYZ: i % 2 === 0 ? new Float64Array(3) : null,
    }));
    // First in this file: what `pack` has read before is these objects
    // alone, as in a page whose packed layers hand one shape each.
    const cols = new PackedDetectionColumns();
    const frame = (k) => {
      cols.begin();
      for (let i = 0; i < objects.length; i++) {
        const o = objects[i];
        o.position.x = 6_371_000 + i + k;
        if (o.positionXYZ) o.positionXYZ[0] = o.position.x;
        cols.pack(cols.add(o), i);
      }
      cols.trim();
    };
    for (let k = 0; k < 5000; k++) frame(k * 0.01);
    const profile = await sampleAllocations(() => {
      for (let k = 0; k < 200; k++) frame(k * 0.013);
    });
    assert.deepEqual(
      sampledBytes(profile, (f) => f.url.endsWith('/detectionSource.js')),
      [],
    );
  },
);

allocationTest(
  'steady frames read detection sources allocating nothing',
  async () => {
    // `portTraffic` (52 frames): sources on lerps and arcs, read by slot
    // between solves and whole at each; icons sized by the camera, some
    // turned; the tracked aircraft and another moved on the CPU. Sampled
    // from frame 34 to 49: after the glides made anew at frame 25 and the
    // satellites they bring into view (a contact first seen has its record
    // made), before those of frame 50. Contacts here cross the horizon
    // while holding boxes, whose releases are noted (`markRelease`, made
    // where `_rowAboveHorizon` lets them go, as before sources): that test is
    // left out here, and sampled whole in `portRegional` below. So is `pack`
    // for the fires handed as objects, a layer's objects not a source's:
    // detection's own fields, added to each at its own moment, give them a
    // dozen shapes, so the FRP read each pack (a layer may revise it on the
    // same object) is made anew, and V8 makes a handler now and then for a
    // property they lack, as reading them did before sources; objects of a
    // layer's own shape are sampled whole below.
    assert.deepEqual(
      await sourceAllocations(
        'portTraffic',
        34,
        49,
        new Set(['_rowAboveHorizon', 'pack']),
      ),
      [],
    );
  },
);

allocationTest(
  'steady frames read sources again between solves allocating nothing',
  async () => {
    // `portRegional` (48 frames): every glyph drawn, the collection read
    // again between solves, military moved on the CPU; boxes released below
    // the horizon (`withInlined`).
    assert.deepEqual(
      await sourceAllocations('portRegional', 12, 47, withInlined()),
      [],
    );
  },
);

allocationTest(
  'steady frames sweep sources, off-screen rows counted for their groups, allocating nothing',
  async () => {
    // `portGroups` (48 frames): every glyph drawn, bracket groups counting
    // aircraft off the screen from the sweep's samples, the collection
    // swept again between solves while the camera pans; sampled after the
    // move end at frame 24, which takes its own paths once. The pan brings
    // aircraft onto the screen, whose records are made as they first are
    // (`_rowRecord`), as before the sweep: left out here; boxes released
    // below the horizon (`withInlined`).
    assert.deepEqual(
      await sourceAllocations('portGroups', 36, 47, withInlined(['_rowRecord'])),
      [],
    );
  },
);

allocationTest(
  'steady frames through a worker read the index and sources allocating nothing',
  async () => {
    // `portGroups` and `portSatellites` with a worker: each paint reads the
    // index (its cells' horizons, the slots written since), collects through
    // it and reads collections again. What the host does (the worker's
    // side, `receive`, and the index it makes) is sampled too. As in
    // place, records made for contacts first seen (`_rowRecord`, read as
    // objects by `_rowObject`) and boxes released below the horizon are
    // left out; in place `portSatellites` makes the same records.
    assert.deepEqual(
      await sourceAllocations(
        'portGroups',
        36,
        47,
        withInlined(['_rowRecord']),
        { worker: true },
      ),
      [],
    );
    assert.deepEqual(
      await sourceAllocations(
        'portSatellites',
        30,
        43,
        withInlined(['_rowRecord', '_rowObject']),
        { worker: true },
      ),
      [],
    );
  },
);
