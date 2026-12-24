/**
 * A collection writes the last one's rows again in place and empties those
 * past its count when it ends. One that throws part way (a layer's source
 * order unreadable) leaves the last collection's rows past its count; when
 * the layers are then switched off, with no paint after, detection still
 * lets go of their sources; and of the module it was reading when it threw
 * once the layers are taken away. Each run is a process of its own,
 * collected by hand (src/testSupport/detectionRowsReleased.child.mjs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UNIT_TEST_NODE_FLAGS } from '../../scripts/run-unit-tests.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** A child's counts: the last line of its output that is a JSON object. */
function countsOf(child) {
  const lines = `${child.stdout ?? ''}`.trim().split('\n');
  for (let i = lines.length - 1; i >= 0; i--)
    if (lines[i].startsWith('{')) return JSON.parse(lines[i]);
  assert.fail(
    `no counts from the child (status ${child.status}, signal ${child.signal})\nstdout:\n${child.stdout}\nstderr:\n${child.stderr}`,
  );
}

function run(how) {
  const child = spawnSync(
    process.execPath,
    [
      '--expose-gc',
      ...UNIT_TEST_NODE_FLAGS,
      path.join(here, '../testSupport/detectionRowsReleased.child.mjs'),
      how,
    ],
    {
      encoding: 'utf8',
      cwd: path.resolve(here, '../..'),
      // A child that hangs fails, not waits.
      timeout: 90_000,
      killSignal: 'SIGKILL',
    },
  );
  assert.equal(child.status, 0, child.stderr);
  return countsOf(child);
}

test('two layers, a collection throwing on the second, then both switched off with no paint after: neither source is kept', () => {
  const got = run('off');
  assert.equal(got.seen, 30, 'both painted first');
  assert.equal(got.thrown, 'order unreadable', 'a collection threw');
  assert.equal(got.sources, 0, `${got.sources} of 2 sources alive`);
  // Still registered, off: the page holds the modules.
  assert.equal(got.modules, 2);
});

test('two layers, a collection throwing on the second, then both taken away with no paint after: nothing of either is kept', () => {
  const got = run('removed');
  assert.equal(got.seen, 30, 'both painted first');
  assert.equal(got.thrown, 'order unreadable', 'a collection threw');
  assert.equal(got.sources, 0, `${got.sources} of 2 sources alive`);
  assert.equal(got.modules, 0, `${got.modules} of 2 modules alive`);
});
