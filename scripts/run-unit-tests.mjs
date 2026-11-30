import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ALLOCATION_TEST_FILES = Object.freeze([
  'src/data/focusAllocations.test.mjs',
  'src/overlays/worldOverlayAllocation.test.mjs',
]);

/** Whether this runtime matches a supported major the allocation budgets are calibrated on. */
export function isCalibratedAllocationRuntime(version = process.versions.node) {
  const major = Number.parseInt(String(version).split('.')[0], 10);
  return major === 24 || major === 26;
}

/** Require a runtime on which allocation budgets are calibrated. */
export function assertCalibratedAllocationRuntime(version = process.versions.node) {
  if (!isCalibratedAllocationRuntime(version)) {
    throw new Error(`Allocation budgets require calibrated Node 24 or 26; received ${version}`);
  }
  return version;
}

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
  const files = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map((entry) => entry.name);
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

/** Partition ordinary parallel tests from the two GC-bracketed probes. */
export function buildUnitTestPlan(files) {
  const known = new Set(files);
  const missingAllocationTests = ALLOCATION_TEST_FILES.filter((file) => !known.has(file));
  if (missingAllocationTests.length) {
    throw new Error(`Missing allocation microbenchmarks: ${missingAllocationTests.join(', ')}`);
  }
  const allocationSet = new Set(ALLOCATION_TEST_FILES);
  return {
    parallel: files.filter((file) => !allocationSet.has(file)).sort(),
    serializedAllocations: [...ALLOCATION_TEST_FILES],
  };
}

/** Build the isolated Node invocation for one GC-bracketed allocation probe. */
export function allocationTestArgs(file) {
  if (!ALLOCATION_TEST_FILES.includes(file)) {
    throw new Error(`Not an allocation microbenchmark: ${file}`);
  }
  return ['--expose-gc', '--test', '--test-concurrency=1', file];
}

/**
 * Default per-spawn argument-character budget for unit-test batches.
 *
 * Windows CreateProcess limits the full command line to 32,767 characters;
 * 16,384 leaves comfortable headroom for the Node binary path, flags, and quoting.
 */
export function defaultBatchCharLimit(platform = process.platform) {
  return platform === 'win32' ? 16_384 : 131_072;
}

/** Partition test files into command-line-safe batches while preserving order. */
export function batchUnitTestFiles(
  files,
  { maxChars = defaultBatchCharLimit() } = {},
) {
  if (!Number.isFinite(maxChars) || maxChars <= 0) {
    throw new RangeError('maxChars must be a positive number');
  }
  const batches = [];
  let batch = [];
  let batchChars = 0;

  for (const file of files) {
    const cost = file.length + 3; // Account for quotes and separating space.
    if (batch.length > 0 && batchChars + cost > maxChars) {
      batches.push(batch);
      batch = [];
      batchChars = 0;
    }
    batch.push(file);
    batchChars += cost;
  }

  if (batch.length > 0) batches.push(batch);
  return batches;
}

/** Node flags every unit-test process receives. */
export const UNIT_TEST_NODE_FLAGS = Object.freeze([
  // Single-file components compile on import.
  '--import=./build/registerVue.js',
  // Every translation catalog is loaded, so a test's setLocale applies at once.
  '--import=./src/testSupport/loadCatalogs.mjs',
]);

function runTests(args) {
  const result = spawnSync(process.execPath, [...UNIT_TEST_NODE_FLAGS, ...args], {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: process.env,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export function runUnitTests({
  files = discoverUnitTestFiles(),
  run = runTests,
  maxChars = defaultBatchCharLimit(),
} = {}) {
  const plan = buildUnitTestPlan(files);
  const batches = batchUnitTestFiles(plan.parallel, { maxChars });
  let parallelStatus = 0;
  for (let index = 0; index < batches.length; index++) {
    if (batches.length > 1) {
      const count = batches[index].length;
      console.log(
        `[unit] Running batch ${index + 1}/${batches.length} (${count} ${count === 1 ? 'file' : 'files'})...`,
      );
    }
    const status = run(['--test', ...batches[index]]);
    if (status !== 0 && parallelStatus === 0) parallelStatus = status;
  }
  if (parallelStatus !== 0) return parallelStatus;

  // The GC-bracketed budgets are calibrated on every supported Node major.
  // Unsupported runtimes may still run ordinary tests, so uncalibrated runtimes skip the
  // probes with a warning. Set GEV_REQUIRE_ALLOCATION_GATE=1 (pinned CI /
  // release batteries) to make an uncalibrated runtime a hard failure.
  if (!isCalibratedAllocationRuntime()) {
    if (process.env.GEV_REQUIRE_ALLOCATION_GATE === '1') {
      assertCalibratedAllocationRuntime();
    }
    console.warn(
      `[unit] SKIPPED ${ALLOCATION_TEST_FILES.length} allocation microbenchmarks: `
      + `budgets are calibrated for Node 24 and 26, running ${process.versions.node}. `
      + 'Run under Node 24 or 26 (or set GEV_REQUIRE_ALLOCATION_GATE=1 to fail instead).',
    );
    return 0;
  }
  for (const file of plan.serializedAllocations) {
    const status = run(allocationTestArgs(file));
    if (status !== 0) return status;
  }
  return 0;
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) process.exitCode = runUnitTests();
