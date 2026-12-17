/**
 * A layer switched off lets go of what it handed detection: the vessels'
 * objects (their records kept until its memory is freed), the FIRMS pool,
 * Bike Share's stations and pool, and the rail pool with its trains' marker
 * positions. Each run is a process of its own, collected by hand
 * (src/testSupport/offDetection.child.mjs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UNIT_TEST_NODE_FLAGS } from '../../scripts/run-unit-tests.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

for (const layer of ['vessels', 'firms', 'bikeshare', 'rail'])
  test(`${layer} switched off: none of the objects it handed detection is alive`, () => {
    const child = spawnSync(
      process.execPath,
      [
        '--expose-gc',
        ...UNIT_TEST_NODE_FLAGS,
        path.join(here, '../testSupport/offDetection.child.mjs'),
        layer,
      ],
      { encoding: 'utf8', cwd: path.resolve(here, '../..') },
    );
    assert.equal(child.status, 0, child.stderr);
    const got = JSON.parse(child.stdout.trim().split('\n').pop());
    assert.ok(got.made > 10, `${got.made} handed`);
    assert.equal(got.alive, 0, `${got.alive} of ${got.made} alive`);
  });
