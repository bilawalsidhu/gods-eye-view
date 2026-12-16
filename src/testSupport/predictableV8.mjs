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
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Whether this process is a predictable V8. */
export const PREDICTABLE =
  process.execArgv.lastIndexOf('--predictable') >
  process.execArgv.lastIndexOf('--no-predictable');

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
  // Only the named tests run: a filter of the parent's would add tests.
  if (env.NODE_OPTIONS) {
    const kept = [];
    const flags = env.NODE_OPTIONS.split(/\s+/);
    for (let i = 0; i < flags.length; i++) {
      const match = TEST_FILTERS.exec(flags[i]);
      if (!match) kept.push(flags[i]);
      // A pattern given apart from its flag goes with it.
      else if (match[1] !== 'test-only' && !flags[i].includes('=')) i++;
    }
    env.NODE_OPTIONS = kept.join(' ');
  }
  return env;
}

/** The test runner's flags that choose which tests run. */
const TEST_FILTERS =
  /^--(test-name-pattern|test-skip-pattern|test-only)(?:=|$)/;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** This module's path, where the child's named tests are registered. */
const HELPER = fileURLToPath(import.meta.url);

// The child's reporter: one JSON line for each top-level result.
const REPORTER = fileURLToPath(
  new URL('./predictableV8Reporter.mjs', import.meta.url),
);

/** The top-level results the child's reporter wrote to its file. */
function topLevelResults(text) {
  const results = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    try {
      results.push(JSON.parse(line));
    } catch {
      // A line cut short: the names must still match.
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
    test(title, (t) => {
      assert.ok(names.length > 0, 'no allocation tests named');
      const dir = mkdtempSync(join(tmpdir(), 'predictable-v8-'));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const resultsFile = join(dir, 'results.jsonl');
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
          // A file only the reporter writes: what the child prints, a
          // preloaded module's output included, cannot reach it.
          `--test-reporter-destination=${resultsFile}`,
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
      let written = '';
      try {
        written = readFileSync(resultsFile, 'utf8');
      } catch {
        // No results written: the names will not match.
      }
      const results = topLevelResults(written).filter(
        (result) => result.file === HELPER,
      );
      const detail = `${report}\n${written}`;
      assert.deepEqual(
        results.map((result) => result.name).sort(),
        [...names].sort(),
        detail,
      );
      assert.ok(
        results.every((result) => result.passed),
        detail,
      );
    });
  return (name, fn) => {
    // Without a function, Node would pass the test without running anything;
    // A generator's body would not run either.
    const kind = Object.prototype.toString.call(fn);
    if (kind !== '[object Function]' && kind !== '[object AsyncFunction]')
      throw new TypeError(`allocation test without a function: ${name}`);
    // One report line a name: a second test of the same name could hide.
    if (names.includes(name))
      throw new Error(`allocation test named twice: ${name}`);
    names.push(name);
    if (PREDICTABLE) test(name, fn);
  };
}
