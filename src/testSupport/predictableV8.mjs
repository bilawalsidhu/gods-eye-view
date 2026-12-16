/**
 * Allocation tests, run in a V8 that does nothing on other threads
 * (`--predictable`). Optimized code is compiled, and garbage collected, on
 * other threads when they get to it, later on a loaded machine (as under the
 * full suite), so a test sampling allocations could sample code not yet
 * optimized, or just let go, depending on time. In a predictable V8 code is
 * optimized on the thread that runs it, after the same number of calls on
 * any machine.
 *
 * A file names its allocation tests with the function `predictableTests`
 * returns. Run as usual, the file adds one test that runs it again in a
 * predictable V8 of its own, running only those tests, so no other test's
 * values reach their code first. In that V8 they run as plain tests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Whether this process is a predictable V8. */
export const PREDICTABLE = process.execArgv.includes('--predictable');

// The flags that load modules, which the file needs again in the child;
// the test runner's own flags are left out.
const LOADING = new Set([
  '--import',
  '--require',
  '-r',
  '--loader',
  '--experimental-loader',
  '--conditions',
  '-C',
]);

/** The parent's flags that load modules, each with its value. */
function loadingFlags() {
  const flags = [];
  const argv = process.execArgv;
  for (let i = 0; i < argv.length; i++) {
    const [name] = argv[i].split('=', 1);
    if (!LOADING.has(name)) continue;
    flags.push(argv[i]);
    if (!argv[i].includes('=') && i + 1 < argv.length) flags.push(argv[++i]);
  }
  return flags;
}

/** This process's environment, but the test runner's context for a child. */
function withoutTestContext() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** This module's path, where the child's named tests are registered. */
const HELPER = fileURLToPath(import.meta.url);

// The child's reporter: one JSON line for each top-level result.
const REPORTER = fileURLToPath(
  new URL('./predictableV8Reporter.mjs', import.meta.url),
);

/**
 * The top-level results the child's reporter wrote. A line that is not one
 * (a preloaded module's output) is left out: the names must still match.
 */
function topLevelResults(stdout) {
  const results = [];
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{')) continue;
    try {
      results.push(JSON.parse(line));
    } catch {
      // Not the reporter's.
    }
  }
  return results;
}

/**
 * Returns the function a file names its allocation tests with, as `test`.
 * @param {string} url The file's `import.meta.url`.
 * @param {string} [title] The name of the test that runs them.
 * @returns {(name: string, fn: Function) => void}
 */
export function predictableTests(
  url,
  title = 'the allocation tests pass in a predictable V8',
) {
  const names = [];
  if (!PREDICTABLE)
    test(title, () => {
      assert.ok(names.length > 0, 'no allocation tests named');
      const only = `^(?:${names.map(escapeRegExp).join('|')})$`;
      const run = spawnSync(
        process.execPath,
        [
          '--predictable',
          ...loadingFlags(),
          '--test',
          // Each file in a process of its own whatever NODE_OPTIONS says,
          // so a test's output reaches the reporter only as events.
          '--test-isolation=process',
          `--test-reporter=${REPORTER}`,
          '--test-reporter-destination=stdout',
          `--test-name-pattern=${only}`,
          fileURLToPath(url),
        ],
        {
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
          // A run of its own, not a part of this one's (whose reports go to
          // the runner, leaving the exit status 0).
          env: withoutTestContext(),
        },
      );
      const report = `${run.stdout}\n${run.stderr}`;
      assert.equal(run.status, 0, report);
      // Every one ran once and passed (a name the pattern missed would not
      // run). Only tests this module registered count: Node reports a file
      // none of whose tests ran as one passing result of its own.
      const results = topLevelResults(run.stdout).filter(
        (result) => result.file === HELPER,
      );
      assert.deepEqual(
        results.map((result) => result.name).sort(),
        [...names].sort(),
        report,
      );
      assert.ok(
        results.every((result) => result.passed),
        report,
      );
    });
  return (name, fn) => {
    // One report line a name: a second test of the same name could hide.
    if (names.includes(name))
      throw new Error(`allocation test named twice: ${name}`);
    names.push(name);
    if (PREDICTABLE) test(name, fn);
  };
}
