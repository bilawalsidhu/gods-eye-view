/**
 * A followed aircraft's trail head moves every frame: keeping the points it
 * was drawn through, to compare the next frame's with, allocates nothing
 * once its buffers have grown to the line's length.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';
import { createTrail } from './trailRenderer.js';

// Sampled in a V8 that runs nothing on other threads (`--predictable`), as
// the detection allocation tests are: run otherwise, this file runs itself
// so, and passes as it does.
const PREDICTABLE = process.execArgv.includes('--predictable');

/** This process's environment, but the test runner's context for a child. */
function withoutTestContext() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}
const allocationTest = PREDICTABLE ? test : () => {};
if (!PREDICTABLE)
  test('the trail allocation tests pass in a predictable V8', () => {
    const run = spawnSync(
      process.execPath,
      [
        '--predictable',
        '--test',
        '--test-reporter=spec',
        fileURLToPath(import.meta.url),
      ],
      {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env: withoutTestContext(),
      },
    );
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  });

// What keeps and compares the points a line was drawn through.
const POINT_FUNCTIONS = new Set(['pointsInto', 'samePoints', 'sameCoordinate']);

allocationTest(
  'a head that moves every frame keeps its points allocating nothing',
  async (t) => {
    const viewer = { isDestroyed: () => false };
    const { unbind } = bindFakeDraw(viewer);
    t.after(unbind);
    const trail = createTrail(viewer, { color: '#ffb800' });
    trail.setPositions([
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
    ]);
    // The head given anew each frame, as the layers give it: points of the
    // same shape, the newest moving on.
    const head = [
      { x: 10, y: 0, z: 0 },
      { x: 11, y: 0.5, z: 0.25 },
      { x: 12, y: 1, z: 0.5 },
    ];
    const frame = (k) => {
      head[2].x = 12 + k * 0.01;
      head[2].y = 1 + k * 0.003;
      trail.setHead(head);
    };
    for (let k = 0; k < 3000; k++) frame(k);
    const session = new Session();
    session.connect();
    let profile;
    try {
      await session.post('HeapProfiler.enable');
      await session.post('HeapProfiler.startSampling', {
        samplingInterval: 16,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
      for (let k = 3000; k < 3300; k++) frame(k);
      ({ profile } = await session.post('HeapProfiler.stopSampling'));
    } finally {
      session.disconnect();
    }
    const found = [];
    const visit = (node) => {
      if (
        node.selfSize > 0 &&
        node.callFrame.url.endsWith('/trailRenderer.js') &&
        POINT_FUNCTIONS.has(node.callFrame.functionName)
      )
        found.push(
          `${node.callFrame.functionName}:${node.callFrame.lineNumber + 1} ${node.selfSize} B`,
        );
      for (const child of node.children ?? []) visit(child);
    };
    visit(profile.head);
    assert.deepEqual(found, []);
  },
);
