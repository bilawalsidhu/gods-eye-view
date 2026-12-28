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
 *
 * A file may give that V8 flags of its own (`v8Flags`): `--no-turbofan`
 * runs its code in Maglev at most, as most code runs on a phone.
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

/**
 * This process's environment for a child of its own: without the test
 * runner's context, and without NODE_OPTIONS, whose test flags (filters,
 * reruns, shards, isolation) would choose what the child runs. The flags
 * that load modules come from this process's command line.
 */
function childEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return env;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** This module's path, where the child's named tests are registered. */
const HELPER = fileURLToPath(import.meta.url);

// The child's reporter: one JSON line for each top-level result. A URL, not
// a path: Node imports it, and a Windows path (`C:\…`) is no import.
const REPORTER = new URL('./predictableV8Reporter.mjs', import.meta.url).href;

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
 * @param {{v8Flags?: string[]}} [options] `v8Flags`: flags the predictable
 *   V8 starts with besides `--predictable` (`--no-turbofan`, say).
 * @returns {(name: string, fn: Function) => void}
 */
export function predictableTests(
  url,
  title = 'the allocation tests pass in a predictable V8',
  { v8Flags = [] } = {},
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
          ...v8Flags,
          ...loadingFlags(),
          '--test',
          // The file in a process of its own, so a test's output reaches
          // the reporter only as events.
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
          env: childEnv(),
        },
      );
      const report = `${run.stdout}\n${run.stderr}`;
      assert.equal(run.status, 0, report);
      // The child ran the named tests, each once, and nothing else: a name
      // the pattern missed would not run, and any other result (Node's for
      // a file none of whose tests ran, say) is another file's.
      let written = '';
      try {
        written = readFileSync(resultsFile, 'utf8');
      } catch {
        // No results written: the names will not match.
      }
      const results = topLevelResults(written);
      const detail = `${report}\n${written}`;
      assert.deepEqual(
        results
          .map((result) =>
            result.file === HELPER
              ? result.name
              : `${result.file}: ${result.name}`,
          )
          .sort(),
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
    // a generator's body would not run either.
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
