/**
 * Steady paints over detection sources allocate nothing: each scene run
 * whole first, in a process of its own (a test file's), so what is sampled
 * runs optimized as it does after a few seconds in a page.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import v8 from 'node:v8';
import { runScene } from '../testSupport/detectionGolden.mjs';

// What is sampled runs optimized, and optimized at the same point every run:
// functions go from the interpreter to the optimizing compiler, which keeps
// doubles unboxed, compiling on this thread (a mid tier that boxes some,
// and a compile that lands whenever another thread finishes, would make
// what is sampled depend on time).
v8.setFlagsFromString('--no-maglev');
v8.setFlagsFromString('--no-concurrent-recompilation');

// The sampling heap profiler, keeping what a collection freed: a sampled
// allocation is one some code made, however short it lived.
const SAMPLING_INTERVAL_BYTES = 16;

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
  '_visibleAt',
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
]);

// What reads a source's slots in detectionSource.js (`DetectionRowReader`).
const SOURCE_READER_FUNCTIONS = new Set([
  'position',
  'course',
  'bracket',
  '_measure',
  '_fill',
]);

/** Runs of a scene before the one sampled. */
const WARM_RUNS = 12;

/**
 * What detection allocates reading sources (`SOURCE_ROW_FUNCTIONS`,
 * `SOURCE_READER_FUNCTIONS`) on frames `from` to `last` of `scene`, after
 * whole runs that warm (optimize) what it calls, as a few seconds in a page
 * do.
 */
async function sourceAllocations(scene, from, last, leaveOut = null) {
  for (let run = 0; run < WARM_RUNS; run++) await runScene(scene);
  let session = null;
  let profile = null;
  await runScene(scene, {
    variant: {
      async afterFrame({ frame }) {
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
  assert.ok(profile, `the scene ran to frame ${last}`);
  return sampledBytes(
    profile,
    (frame) =>
      (frame.url.endsWith('/detection.js') &&
        SOURCE_ROW_FUNCTIONS.has(frame.functionName) &&
        frame.functionName !== leaveOut) ||
      (frame.url.endsWith('/detectionSource.js') &&
        SOURCE_READER_FUNCTIONS.has(frame.functionName)),
  );
}

test('steady frames read detection sources allocating nothing', async () => {
  // `portTraffic` (52 frames): sources on lerps and arcs, read by slot
  // between solves and whole at each; icons sized by the camera, some
  // turned; the tracked aircraft and another moved on the CPU. Sampled
  // from frame 34 to 49: after the glides made anew at frame 25 and the
  // satellites they bring into view (a contact first seen has its record
  // made), before those of frame 50. Contacts here cross the horizon
  // while holding boxes, whose releases are noted (`markRelease`, made
  // where `_rowAboveHorizon` lets them go, as before sources): that test is
  // left out here, and sampled whole in `portRegional` below.
  assert.deepEqual(
    await sourceAllocations('portTraffic', 34, 49, '_rowAboveHorizon'),
    [],
  );
});

test('steady frames read sources again between solves allocating nothing', async () => {
  // `portRegional` (48 frames): every glyph drawn, the collection read
  // again between solves, military moved on the CPU.
  assert.deepEqual(await sourceAllocations('portRegional', 12, 47), []);
});
