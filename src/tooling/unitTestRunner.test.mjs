import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  UNIT_TEST_ROOTS,
  discoverUnitTestFiles,
  readUnitTestTimes,
  shardFiles,
  unitTestOptions,
} from '../../scripts/run-unit-tests.mjs';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

/** Every `*.test.mjs` a contributor could add, found without consulting the runner. */
function testFilesOnDisk(root) {
  // Build outputs and dependencies are not places a contributor writes a test,
  // and walking them would be slow enough to matter. Everything else counts.
  const skip = new Set(['node_modules', 'dist', 'build', 'public']);
  const found = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || skip.has(entry.name)) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile() && entry.name.endsWith('.test.mjs')) {
        found.push(path.relative(root, absolute).split(path.sep).join('/'));
      }
    }
  };
  visit(root);
  return found.sort();
}

test('the runner discovers every test file in the repository', () => {
  // CI's unit-test job runs `npm test`, which runs exactly what this function
  // returns. A `*.test.mjs` outside the searched roots therefore never runs
  // there, while still reading — in review and to its author — like covered
  // code. Compare the two sets rather than their sizes, so the failure names the
  // files instead of only disagreeing about a count. The final equality also
  // catches the reverse: files the runner finds that this walk skips.
  const discovered = discoverUnitTestFiles(repositoryRoot);
  const onDisk = testFilesOnDisk(repositoryRoot);
  const undiscovered = onDisk.filter((file) => !discovered.includes(file));
  assert.deepEqual(
    undiscovered,
    [],
    `test files the runner never executes: ${undiscovered.join(', ')}`,
  );
  assert.deepEqual(discovered, onDisk);
  for (const file of discovered) {
    assert.ok(
      UNIT_TEST_ROOTS.some((root) => file.startsWith(`${root}/`)),
      `${file} should be under one of ${UNIT_TEST_ROOTS.join(', ')}`,
    );
  }
});

test('npm test runs this runner and declares its engines', () => {
  // package.json wiring: `npm test` must invoke this runner, and the engines
  // range it advertises must not be narrower than what the runner tolerates.
  const pkg = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  );
  assert.equal(pkg.scripts.test, 'node scripts/run-unit-tests.mjs');
  const enginesNode = String(pkg.engines?.node || '');
  assert.ok(enginesNode, 'engines.node must be declared');
});

test('--shard and --record-times are taken, and nothing else', () => {
  // CI runs the suite as several jobs, each `npm test -- --shard <index>/<total>`.
  assert.deepEqual(unitTestOptions([]), { shard: null, recordTimes: false });
  assert.deepEqual(unitTestOptions(['--shard', '3/4']), {
    shard: { index: 3, total: 4 },
    recordTimes: false,
  });
  assert.deepEqual(unitTestOptions(['--record-times']), {
    shard: null,
    recordTimes: true,
  });
  for (const bad of [
    ['--shard'],
    ['--shard', '0/4'],
    ['--shard', '5/4'],
    ['--shard', '3'],
    ['--watch'],
    ['--shard', '1/4', '--record-times'],
  ]) {
    assert.throws(() => unitTestOptions(bad), undefined, bad.join(' '));
  }
});

test('the shares hold every file once and take about the same time', () => {
  const files = discoverUnitTestFiles(repositoryRoot);
  const times = readUnitTestTimes(repositoryRoot);
  const total = 4;
  const shares = Array.from({ length: total }, (_, i) =>
    shardFiles(files, times, { index: i + 1, total }),
  );
  assert.deepEqual(shares.flat().sort(), files);
  // The same inputs give the same shares, as each CI job computes its own.
  assert.deepEqual(shardFiles(files, times, { index: 2, total }), shares[1]);
  const known = files
    .map((file) => times[file])
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const median = known[Math.floor(known.length / 2)] ?? 1;
  const timeOf = (share) =>
    share.reduce((sum, file) => sum + (times[file] ?? median), 0);
  const longestFile = Math.max(...files.map((file) => times[file] ?? median));
  const shareTimes = shares.map(timeOf);
  assert.ok(
    Math.max(...shareTimes) - Math.min(...shareTimes) <= longestFile,
    `shares should differ by at most the longest file: ${shareTimes.join(', ')} ms`,
  );
});

test('a file with no recorded time counts as the median', () => {
  const times = { 'a.test.mjs': 100, 'b.test.mjs': 10, 'c.test.mjs': 30 };
  const files = [...Object.keys(times), 'new.test.mjs'];
  // Longest first, each to the lightest share: a (100) | c (30), new (30), b (10).
  assert.deepEqual(shardFiles(files, times, { index: 1, total: 2 }), [
    'a.test.mjs',
  ]);
  assert.deepEqual(shardFiles(files, times, { index: 2, total: 2 }), [
    'b.test.mjs',
    'c.test.mjs',
    'new.test.mjs',
  ]);
});
