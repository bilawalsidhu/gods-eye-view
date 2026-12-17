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
    { encoding: 'utf8', cwd: path.resolve(here, '../..') },
  );
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout.trim().split('\n').pop());
}

const HOW = {
  off: 'switched off',
  removed: 'taken away',
  shrink: 'its aircraft made anew, 1 of them, and painted, then switched off',
  cut: 'its aircraft cut from 30 to 3 and painted, then switched off',
  replaced: 'replaced by another module under its id',
  superseded: 'handed at start, registered by the manager, then taken away',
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
