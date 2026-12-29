import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Directories this runner searches for `*.test.mjs`, in stable order.
 *
 * `server/` belongs here because provider modules own tests of their own: a
 * suite placed beside the module it covers must run, and CI's unit-test job runs
 * `npm test`, so a directory missing from this list is a suite that never runs
 * there. `unitTestRunner.test.mjs` asserts the list covers every `*.test.mjs`
 * outside dependencies, build output and dot-directories, so adding a tree
 * without adding it here fails.
 */
export const UNIT_TEST_ROOTS = Object.freeze(['src', 'server']);

/** Discover repository unit tests in stable path order. */
export function discoverUnitTestFiles(root = process.cwd()) {
  const files = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile() && entry.name.endsWith('.test.mjs')) {
        files.push(path.relative(root, absolute).split(path.sep).join('/'));
      }
    }
  };
  for (const testRoot of UNIT_TEST_ROOTS) visit(path.join(root, testRoot));
  return files.sort();
}

/** Node flags every unit-test process receives. */
export const UNIT_TEST_NODE_FLAGS = Object.freeze([
  // Single-file components compile on import.
  '--import=./build/registerVue.js',
  // Every translation catalog is loaded, so a test's setLocale applies at once.
  '--import=./src/testSupport/loadCatalogs.mjs',
  // No network: a test that reaches past this machine fails at once.
  '--import=./src/testSupport/noNetwork.mjs',
]);

function runTests(args) {
  const result = spawnSync(
    process.execPath,
    [...UNIT_TEST_NODE_FLAGS, ...args],
    {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: process.env,
    },
  );
  if (result.error) throw result.error;
  return result.status ?? 1;
}

/** Each test file's time, measured by `npm test -- --record-times`. */
export const UNIT_TEST_TIMES = 'scripts/unit-test-times.json';

/**
 * This run's options: `--shard <index>/<total>` runs one share of the test
 * files, so CI can run the suite as several jobs side by side;
 * `--record-times` measures every file and rewrites `UNIT_TEST_TIMES`.
 * Anything else is refused, so a mistyped flag never quietly runs the whole
 * suite or none of it.
 */
export function unitTestOptions(argv = []) {
  const options = { shard: null, recordTimes: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--record-times') {
      options.recordTimes = true;
      continue;
    }
    if (argv[i] !== '--shard') throw new Error(`Unknown argument: ${argv[i]}`);
    const value = argv[++i] ?? '';
    const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value);
    if (!match || Number(match[1]) > Number(match[2])) {
      throw new Error(
        `--shard takes <index>/<total>, index 1 to total: got ${value || 'nothing'}`,
      );
    }
    options.shard = { index: Number(match[1]), total: Number(match[2]) };
  }
  if (options.shard && options.recordTimes)
    throw new Error('--record-times measures the whole suite: no --shard');
  return options;
}

/**
 * The files of share `index` of `total`, so that the shares take about the
 * same time: the files, longest first, each go to the share with the least
 * time so far. A file `times` has no time for counts as the median of those it
 * has, so a new test lands somewhere sensible before times are recorded again.
 * The same files and times always give the same shares, on every job.
 */
export function shardFiles(files, times, { index, total }) {
  const known = files
    .map((file) => times[file])
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)] : 1;
  const weight = (file) =>
    Number.isFinite(times[file]) ? times[file] : median;
  const order = [...files].sort(
    (a, b) => weight(b) - weight(a) || (a < b ? -1 : 1),
  );
  const shares = Array.from({ length: total }, () => ({ time: 0, files: [] }));
  for (const file of order) {
    let lightest = shares[0];
    for (const share of shares)
      if (share.time < lightest.time) lightest = share;
    lightest.time += weight(file);
    lightest.files.push(file);
  }
  return shares[index - 1].files.sort();
}

/** The recorded times, or none when the file is missing. */
export function readUnitTestTimes(root = process.cwd()) {
  try {
    return (
      JSON.parse(readFileSync(path.join(root, UNIT_TEST_TIMES), 'utf8'))
        .files ?? {}
    );
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export function runUnitTests(argv = []) {
  const options = unitTestOptions(argv);
  const files = discoverUnitTestFiles();
  if (options.shard)
    return runTests([
      '--test',
      ...shardFiles(files, readUnitTestTimes(), options.shard),
    ]);
  if (!options.recordTimes) return runTests(['--test', ...files]);
  const directory = mkdtempSync(path.join(tmpdir(), 'unit-test-times-'));
  const destination = path.join(directory, 'times.json');
  try {
    const status = runTests([
      '--test',
      // Three files at a time, as on CI's four-core runners: with more at once
      // they contend, and the heavy files look heavier than they are there.
      '--test-concurrency=3',
      '--test-reporter=spec',
      '--test-reporter-destination=stdout',
      '--test-reporter=./scripts/unit-test-times-reporter.mjs',
      `--test-reporter-destination=${destination}`,
      ...files,
    ]);
    const measured = JSON.parse(readFileSync(destination, 'utf8'));
    const sorted = Object.fromEntries(
      Object.keys(measured)
        .sort()
        .map((file) => [file, measured[file]]),
    );
    writeFileSync(
      UNIT_TEST_TIMES,
      `${JSON.stringify({ files: sorted }, null, 2)}\n`,
    );
    console.log(
      `wrote ${UNIT_TEST_TIMES}: ${Object.keys(sorted).length} files`,
    );
    return status;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : '';
if (import.meta.url === invokedPath)
  process.exitCode = runUnitTests(process.argv.slice(2));
