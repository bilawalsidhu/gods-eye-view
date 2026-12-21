/**
 * Between solves, a layer after the satellites handing objects with no id
 * has the satellites' source collected whole again, its rows set aside
 * meanwhile (`_collectOrbitalWhole`). When that collection throws (the
 * satellites' order unreadable) and the later layer is then taken away,
 * with no paint after, detection lets go of its objects and module: none
 * kept among the rows set aside, nor among the rows past the count. Each
 * run is a process of its own, collected by hand
 * (src/testSupport/detectionOrbitalWholeReleased.child.mjs).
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
      path.join(here, '../testSupport/detectionOrbitalWholeReleased.child.mjs'),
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

test('satellites collected whole again throwing, the later layer then taken away with no paint after: the rows set aside keep nothing of it', () => {
  const got = run('same');
  assert.ok(got.seen > 0, 'painted first');
  assert.equal(got.thrown, 'order unreadable', 'a collection threw');
  assert.equal(got.whole, true, 'in the satellites collected whole again');
  assert.equal(got.markers, 0, `${got.markers} markers alive`);
  assert.equal(got.module, false, 'the markers module alive');
});

test('satellites collected whole again throwing with more rows than any collection before, the later layer then taken away: the rows past the count are emptied', () => {
  const got = run('more');
  assert.ok(got.seen > 0, 'painted first');
  assert.equal(got.thrown, 'order unreadable', 'a collection threw');
  assert.equal(got.whole, true, 'in the satellites collected whole again');
  assert.equal(got.markers, 0, `${got.markers} markers alive`);
  assert.equal(got.module, false, 'the markers module alive');
});
