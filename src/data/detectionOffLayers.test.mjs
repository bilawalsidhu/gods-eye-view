/**
 * Detection lets go at once of a layer switched off, taken away or replaced
 * by another module under its id: the rows, ranges, cached aircraft (the
 * whole cache, past its count too) and packed objects its last collection
 * kept of it, even when no paint follows (a still scene), so nothing of the
 * layer's is kept alive by the overlay. Each run is a process of its own, collected by
 * hand (src/testSupport/detectionOffLayers.child.mjs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UNIT_TEST_NODE_FLAGS } from '../../scripts/run-unit-tests.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * A child's counts: the last line of its output that is a JSON object.
 * Fails with what it wrote when there is none (a child that wrote nothing,
 * or only its own logging).
 */
function countsOf(child) {
  const lines = `${child.stdout ?? ''}`.trim().split('\n');
  for (let i = lines.length - 1; i >= 0; i--)
    if (lines[i].startsWith('{')) return JSON.parse(lines[i]);
  assert.fail(
    `no counts from the child (status ${child.status}, signal ${child.signal})\nstdout:\n${child.stdout}\nstderr:\n${child.stderr}`,
  );
}

function run(mode, how) {
  const child = spawnSync(
    process.execPath,
    [
      '--expose-gc',
      ...UNIT_TEST_NODE_FLAGS,
      path.join(here, '../testSupport/detectionOffLayers.child.mjs'),
      mode,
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

const HOW = {
  off: 'switched off',
  removed: 'taken away',
  shrink: 'its aircraft made anew, 1 of them, and painted, then switched off',
  cut: 'its aircraft cut from 30 to 3 and painted, then switched off',
  replaced: 'replaced by another module under its id',
};

for (const mode of ['sources', 'objects'])
  for (const [how, what] of Object.entries(HOW))
    test(`a layer handing ${mode}, ${what}: detection keeps none of what it made, with no paint after`, () => {
      const got = run(mode, how);
      // Painted: 30 aircraft seen (1 or 3 once cut).
      assert.equal(got.seen, { shrink: 1, cut: 3 }[how] ?? 30);
      assert.equal(got.alive, 0, `${got.alive} of ${got.made} alive`);
      assert.deepEqual(got.asked, { source: 0, objects: 0 });
    });
