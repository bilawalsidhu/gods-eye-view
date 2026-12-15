/**
 * Runs the detection goldens' scenes (`detectionGolden.mjs`), each in a
 * process of its own, so no run inherits another's module state.
 *
 *   node src/testSupport/detectionGoldenRun.mjs --check
 *     Run every scene on every renderer and compare with the goldens,
 *     printing the first difference field by field.
 *   node src/testSupport/detectionGoldenRun.mjs --update
 *     Rewrite the goldens from this code (refused when two renderers'
 *     runs of a scene differ).
 *   node src/testSupport/detectionGoldenRun.mjs --compare <A> <B> [--lag k]
 *     Run every scene with both code paths and report, per scene, the
 *     first frame they differ at. With `--lag k`, selection decisions may
 *     fall up to k frames apart (see `compareRuns`).
 *   node src/testSupport/detectionGoldenRun.mjs --coverage
 *     Print each scene's coverage (`summarizeCoverage`).
 *
 * A code path (`<A>`, `<B>`) is `main` (this checkout as it is),
 * `tree:<path>` (the `src/` of the Core checkout at `<path>`, an older one,
 * say) or the path of a variant module (see `detectionGolden.mjs`): its
 * default export must have at least one of `root`, `beforeInit`,
 * `afterInit`, `afterFrame` and `probe`, and nothing else.
 *
 * `--scene <name>` narrows any of them to one scene, `--renderer <name>`
 * `--check`, `--compare` and `--coverage` to one renderer. `--emit` is the
 * child's own mode: one run, written as JSON to the file `--out` names.
 *
 * The goldens are one JSON file a scene under
 * `src/data/fixtures/detection-golden/`: every frame's hash line and the
 * first frame whole (`goldenOf`). When a frame after the first differs,
 * `--check` makes the golden's full records on demand: it exports the
 * Core `src/` of the commit that last wrote that golden (or of
 * `--against <ref>`) with `git archive`, runs the scene on it and compares
 * the two runs field by field.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { UNIT_TEST_NODE_FLAGS } from '../../scripts/run-unit-tests.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

/** Where the goldens are kept, one file a scene. */
export const GOLDEN_DIR = path.join(root, 'src/data/fixtures/detection-golden');

/** Keys a variant may have. */
const VARIANT_KEYS = Object.freeze([
  'root',
  'beforeInit',
  'afterInit',
  'afterFrame',
  'probe',
]);

/**
 * Load a code path: `main`, `tree:<path>` or a variant module's path.
 * Throws when the module's default export (or the module) has none of
 * `VARIANT_KEYS`, has any other key, or has one of the wrong kind.
 */
export async function loadVariant(spec) {
  if (!spec)
    throw new Error('A code path is required: main, tree:<path> or a module');
  if (spec === 'main') return {};
  if (spec.startsWith('tree:')) {
    const tree = path.resolve(spec.slice('tree:'.length));
    return { root: tree };
  }
  const mod = await import(pathToFileURL(path.resolve(spec)).href);
  const variant = mod.default ?? mod;
  const keys = Object.keys(variant).filter((k) => k !== 'name');
  const unknown = keys.filter((k) => !VARIANT_KEYS.includes(k));
  if (unknown.length)
    throw new Error(`${spec}: unrecognised variant keys ${unknown.join(', ')}`);
  if (!keys.some((k) => VARIANT_KEYS.includes(k)))
    throw new Error(
      `${spec}: exports none of ${VARIANT_KEYS.join(', ')}, so it would run the code as it is`,
    );
  for (const name of ['beforeInit', 'afterInit', 'afterFrame'])
    if (name in variant && typeof variant[name] !== 'function')
      throw new Error(`${spec}: ${name} is not a function`);
  if ('probe' in variant && typeof variant.probe?.install !== 'function')
    throw new Error(`${spec}: probe has no install()`);
  if ('root' in variant && typeof variant.root !== 'string')
    throw new Error(`${spec}: root is not a path`);
  return variant;
}

/** The scenes' names and the renderers' names. */
export async function sceneNames() {
  const { SCENES, RENDERERS } = await import('./detectionGolden.mjs');
  return { scenes: Object.keys(SCENES), renderers: Object.values(RENDERERS) };
}

/**
 * Run one scene in a child process. `variant` is a code path (see above).
 * The child writes its run to a file of its own, read back here whole: a
 * run is megabytes, more than a pipe is sure to carry before the child
 * exits. A missing, empty or cut-short file fails loudly.
 * @returns {Promise<{frames: object[], coverage: object[], horizonCalls: object}>}
 */
export function runInChild({ scene, renderer, variant = 'main' }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'detection-golden-run-'));
  const out = path.join(dir, 'run.json');
  const args = [
    ...UNIT_TEST_NODE_FLAGS,
    fileURLToPath(import.meta.url),
    '--emit',
    '--scene',
    scene,
    '--renderer',
    renderer,
    '--variant',
    variant,
    '--out',
    out,
  ];
  const what = `${scene}/${renderer}/${variant}`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const err = [];
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      try {
        if (code !== 0)
          throw new Error(`${what} exited ${code}:\n${Buffer.concat(err)}`);
        if (!existsSync(out)) throw new Error(`${what} wrote no run to ${out}`);
        const text = readFileSync(out, 'utf8');
        let run;
        try {
          run = JSON.parse(text);
        } catch (error) {
          throw new Error(
            `${what}: its run (${statSync(out).size} bytes) is not whole JSON: ${error.message}`,
          );
        }
        if (!Array.isArray(run?.frames) || !Array.isArray(run?.coverage))
          throw new Error(`${what}: its run has no frames or coverage`);
        resolve(run);
      } catch (error) {
        reject(error);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
}

const goldenPath = (scene) => path.join(GOLDEN_DIR, `${scene}.json`);

/** A scene's golden (`goldenOf`). */
export function readGolden(scene) {
  return JSON.parse(readFileSync(goldenPath(scene), 'utf8'));
}

/** Write a scene's golden. */
export function writeGolden(scene, golden) {
  mkdirSync(GOLDEN_DIR, { recursive: true });
  writeFileSync(goldenPath(scene), `${JSON.stringify(golden)}\n`);
}

/** The commit that last wrote a scene's golden, if git knows one. */
function goldenCommit(scene) {
  try {
    const sha = execFileSync(
      'git',
      ['log', '-1', '--format=%H', '--', goldenPath(scene)],
      { cwd: root, encoding: 'utf8' },
    ).trim();
    return sha || null;
  } catch {
    return null;
  }
}

/** The nearest `node_modules` above `from` with Cesium in it. */
function modulesDir(from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules');
    if (existsSync(path.join(candidate, 'cesium'))) return candidate;
    if (path.dirname(dir) === dir) return null;
  }
}

/**
 * Make a golden's full records on demand: export `ref`'s Core `src/` to a
 * directory of its own, run `scene` on it, and give back that run's frames.
 */
export async function goldenRecords(scene, renderer, ref) {
  const dir = mkdtempSync(path.join(tmpdir(), 'detection-golden-tree-'));
  try {
    const archive = execFileSync('git', ['archive', ref, 'src'], {
      cwd: root,
      maxBuffer: 1 << 30,
    });
    execFileSync('tar', ['-x', '-C', dir], { input: archive });
    const modules = modulesDir(root);
    if (modules) symlinkSync(modules, path.join(dir, 'node_modules'));
    const { frames } = await runInChild({
      scene,
      renderer,
      variant: `tree:${dir}`,
    });
    return frames;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function option(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(argv) {
  if (argv.includes('--emit')) {
    // Standard output carries the run alone: what the code logs goes to
    // standard error.
    for (const name of ['log', 'info', 'debug'])
      console[name] = (...args) => console.error(...args);
    const { runScene } = await import('./detectionGolden.mjs');
    const result = await runScene(option(argv, '--scene'), {
      renderer: option(argv, '--renderer'),
      variant: await loadVariant(option(argv, '--variant') ?? 'main'),
    });
    const out = option(argv, '--out');
    if (!out) throw new Error('--emit needs --out <file>');
    writeFileSync(out, JSON.stringify(result));
    return 0;
  }
  const { compareRuns, compareWithGolden, goldenOf, summarizeCoverage } =
    await import('./detectionGolden.mjs');
  const all = await sceneNames();
  const scenes = option(argv, '--scene')
    ? [option(argv, '--scene')]
    : all.scenes;
  const renderers = option(argv, '--renderer')
    ? [option(argv, '--renderer')]
    : all.renderers;
  const runs = [];
  for (const scene of scenes)
    for (const renderer of renderers) runs.push({ scene, renderer });

  if (argv.includes('--update')) {
    let failed = 0;
    for (const scene of scenes) {
      const [first, ...rest] = await Promise.all(
        all.renderers.map((renderer) => runInChild({ scene, renderer })),
      );
      for (let i = 0; i < rest.length; i++) {
        const d = compareRuns(first.frames, rest[i].frames);
        if (!d) continue;
        failed++;
        process.stdout.write(
          `${scene}: ${all.renderers[i + 1]} differs from ${all.renderers[0]}\n${d.text}\n`,
        );
      }
      if (failed) continue;
      writeGolden(scene, goldenOf(first.frames));
      process.stdout.write(`${scene}: ${first.frames.length} frames\n`);
    }
    return failed ? 1 : 0;
  }

  if (argv.includes('--compare')) {
    const i = argv.indexOf('--compare');
    const [a, b] = [argv[i + 1], argv[i + 2]];
    if (!a || !b || a.startsWith('--') || b.startsWith('--'))
      throw new Error(
        '--compare needs two code paths: main, tree:<path> or a module',
      );
    await loadVariant(a);
    await loadVariant(b);
    const lag = Number(option(argv, '--lag') ?? 0);
    let failed = 0;
    for (const { scene, renderer } of runs) {
      const [left, right] = await Promise.all([
        runInChild({ scene, renderer, variant: a }),
        runInChild({ scene, renderer, variant: b }),
      ]);
      const d = compareRuns(left.frames, right.frames, { lag });
      process.stdout.write(
        `${scene}/${renderer}: ${d ? 'DIFFERS' : `same over ${left.frames.length} frames${lag ? ` (lag ${lag})` : ''}`}\n`,
      );
      if (d) {
        failed++;
        process.stdout.write(`${d.text}\n`);
      }
    }
    return failed ? 1 : 0;
  }

  if (argv.includes('--coverage')) {
    for (const { scene, renderer } of runs) {
      const { coverage } = await runInChild({ scene, renderer });
      process.stdout.write(
        `${scene}/${renderer}: ${JSON.stringify(summarizeCoverage(coverage))}\n`,
      );
    }
    return 0;
  }

  // --check (the default)
  let failed = 0;
  for (const { scene, renderer } of runs) {
    const { frames } = await runInChild({ scene, renderer });
    let d = compareWithGolden(readGolden(scene), frames);
    if (d?.byHash) {
      // Past the first frame the golden keeps hashes: make its full records
      // from the code that wrote it, and tell the difference field by field.
      const ref = option(argv, '--against') ?? goldenCommit(scene);
      if (ref) {
        const expected = await goldenRecords(scene, renderer, ref);
        const full = compareRuns(expected, frames);
        d = full
          ? {
              ...full,
              text: `${full.text}\n  (golden records made from ${ref})`,
            }
          : {
              ...d,
              text: `${d.text}; ${ref}'s code reproduces this run, so the golden is not ${ref}'s`,
            };
      } else {
        d.text += '; no commit wrote this golden, so pass --against <ref>';
      }
    }
    process.stdout.write(
      `${scene}/${renderer}: ${d ? 'DIFFERS' : `matches over ${frames.length} frames`}\n`,
    );
    if (d) {
      failed++;
      process.stdout.write(`${d.text}\n`);
    }
  }
  return failed ? 1 : 0;
}

const invoked = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : '';
if (import.meta.url === invoked)
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`${error?.stack ?? error}\n`);
      process.exitCode = 1;
    },
  );
