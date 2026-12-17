import { readdirSync } from 'node:fs';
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

/**
 * Node flags for this run's arguments: `--shard <index>/<total>` runs only that
 * share of the test files, split as Node's `--test-shard` splits them, so CI
 * can run the suite as several jobs side by side. Anything else is refused, so
 * a mistyped flag never quietly runs the whole suite or none of it.
 */
export function unitTestArgs(argv = []) {
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--shard') throw new Error(`Unknown argument: ${argv[i]}`);
    const value = argv[++i] ?? '';
    const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value);
    if (!match || Number(match[1]) > Number(match[2])) {
      throw new Error(`--shard takes <index>/<total>, index 1 to total: got ${value || 'nothing'}`);
    }
    args.push(`--test-shard=${match[1]}/${match[2]}`);
  }
  return args;
}

export function runUnitTests(argv = []) {
  return runTests(['--test', ...unitTestArgs(argv), ...discoverUnitTestFiles()]);
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) process.exitCode = runUnitTests(process.argv.slice(2));
