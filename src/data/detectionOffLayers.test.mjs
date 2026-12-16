/**
 * Detection lets go at once of a layer switched off or taken away: the rows,
 * ranges, cached aircraft and packed objects its last collection kept of it,
 * even when no paint follows (a still scene), so nothing of the layer's is
 * kept alive by the overlay. Each run is a process of its own, collected by
 * hand (detectionOffLayers.child.mjs).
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
      path.join(here, 'detectionOffLayers.child.mjs'),
      mode,
      how,
    ],
    { encoding: 'utf8', cwd: path.resolve(here, '../..') },
  );
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout.trim().split('\n').pop());
}

for (const mode of ['sources', 'objects'])
  for (const how of ['off', 'removed'])
    test(`a layer handing ${mode}, ${how === 'off' ? 'switched off' : 'taken away'}: detection keeps none of it, with no paint after`, () => {
      const got = run(mode, how);
      assert.ok(got.seen > 10, `${got.seen} contacts seen while on`);
      assert.equal(got.alive, 0, `${got.alive} of ${got.made} alive`);
      assert.deepEqual(got.asked, { source: 0, objects: 0 });
    });
