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
 *     fall up to k frames apart (see `compareRuns`). Where both runs keep
 *     what each paint drew, every glyph must be drawn on the same frames,
 *     no box or label may flicker, and a click claims the same wherever the
 *     draw is the same (`presenceDifference`).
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
  readdirSync,
  realpathSync,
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
 * A code path with its paths made absolute against `cwd`: `main`,
 * `tree:<absolute path>` or a module's absolute path. A child is handed
 * this, never the spec as typed, as it runs in another directory.
 */
export function canonicalCodePath(spec, cwd = process.cwd()) {
  if (!spec)
    throw new Error('A code path is required: main, tree:<path> or a module');
  if (spec === 'main') return 'main';
  if (spec.startsWith('tree:'))
    return `tree:${path.resolve(cwd, spec.slice('tree:'.length))}`;
  return path.resolve(cwd, spec);
}

/**
 * Load a code path: `main`, `tree:<path>` or a variant module's path, each
 * relative to `cwd`. Throws when the module's default export (or the
 * module) has none of `VARIANT_KEYS`, has any other key, or has one of the
 * wrong kind. A module's `root` is taken relative to the module.
 */
export async function loadVariant(spec, cwd = process.cwd()) {
  const canonical = canonicalCodePath(spec, cwd);
  if (canonical === 'main') return {};
  if (canonical.startsWith('tree:'))
    return { root: canonical.slice('tree:'.length) };
  const mod = await import(pathToFileURL(canonical).href);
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
  if ('root' in variant)
    return {
      ...variant,
      root: path.resolve(path.dirname(canonical), variant.root),
    };
  return variant;
}

/** The `detection.js` a loaded code path runs, its real path. */
export function detectionFileOf(variant) {
  const file = path.join(variant.root ?? root, 'src/data/detection.js');
  if (!existsSync(file)) throw new Error(`No detection.js at ${file}`);
  return realpathSync(file);
}

/**
 * Throw when two code paths would run the same thing: the same
 * `detection.js` and neither with a hook or probe of its own (two spellings
 * of one checkout, `tree:.` beside `main`, say).
 */
export function assertDistinctCodePaths(a, b) {
  const own = (v) => Object.keys(v).some((k) => k !== 'root' && k !== 'name');
  const fileA = detectionFileOf(a);
  if (!own(a) && !own(b) && fileA === detectionFileOf(b))
    throw new Error(
      `Both code paths run ${fileA}: the comparison would be of one checkout with itself`,
    );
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
  variant = canonicalCodePath(variant);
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

/**
 * A Core tree that is this checkout with detection edited: a directory of
 * its own whose `src/` links every entry to this checkout's, but for copies
 * of `src/data/detection.js` and of each file an edit names, with each
 * `[find, replace, file]` of `edits` made wherever `find` is in `file` (a
 * path under `src/`, `data/detection.js` when none is named; `find` must be
 * there at least once). Every other module is this checkout's own (links
 * resolve to their real files): a copied module a linked one imports is
 * not the one it reads, so an edited module must be imported by
 * `detection.js` itself. For tests that prove a change to detection is
 * caught. `dispose()` takes it away.
 * @param {Array<[string, string, string?]>} edits
 */
export function mutantTree(edits) {
  const dir = mkdtempSync(path.join(tmpdir(), 'detection-golden-mutant-'));
  try {
    const src = path.join(root, 'src');
    // The files edited, by their path under `src/` (detection.js unless an
    // edit names another), each with its text as edited.
    const texts = new Map();
    texts.set(
      'data/detection.js',
      readFileSync(path.join(src, 'data', 'detection.js'), 'utf8'),
    );
    for (const [find, replace, file = 'data/detection.js'] of edits) {
      let text = texts.get(file);
      if (text === undefined)
        text = readFileSync(path.join(src, ...file.split('/')), 'utf8');
      if (!text.includes(find))
        throw new Error(`${file} no longer has ${JSON.stringify(find)}`);
      texts.set(file, text.split(find).join(replace));
    }
    // Every directory on the way to an edited file is made; everything else
    // is linked to this checkout's.
    const mirror = (from, to, relative) => {
      mkdirSync(to, { recursive: true });
      for (const entry of readdirSync(from)) {
        const rel = relative ? `${relative}/${entry}` : entry;
        if (texts.has(rel)) writeFileSync(path.join(to, entry), texts.get(rel));
        else if ([...texts.keys()].some((f) => f.startsWith(`${rel}/`)))
          mirror(path.join(from, entry), path.join(to, entry), rel);
        else symlinkSync(path.join(from, entry), path.join(to, entry));
      }
    };
    mirror(src, path.join(dir, 'src'), '');
    const modules = modulesDir(root);
    if (modules) symlinkSync(modules, path.join(dir, 'node_modules'));
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return {
    root: dir,
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function option(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(argv) {
  if (argv.includes('--emit')) {
    // The run goes to `--out`; what the code logs goes to standard error.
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
  const {
    compareRuns,
    compareWithGolden,
    goldenOf,
    presenceDifference,
    summarizeCoverage,
  } = await import('./detectionGolden.mjs');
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
    assertDistinctCodePaths(await loadVariant(a), await loadVariant(b));
    const lag = Number(option(argv, '--lag') ?? 0);
    let failed = 0;
    for (const { scene, renderer } of runs) {
      const [left, right] = await Promise.all([
        runInChild({ scene, renderer, variant: canonicalCodePath(a) }),
        runInChild({ scene, renderer, variant: canonicalCodePath(b) }),
      ]);
      // What each drew, contact by contact, where both code paths keep it
      // (an older Core does not: said, never passed over in silence).
      const kept = (run) => run.presence?.every(Boolean) === true;
      const d =
        compareRuns(left.frames, right.frames, {
          lag,
          presence: { expected: left.presence, actual: right.presence },
        }) ??
        (kept(left) && kept(right)
          ? presenceDifference(left, right, { lag })
          : null);
      if (!d && !(kept(left) && kept(right)))
        process.stdout.write(
          `${scene}/${renderer}: what each paint drew not kept by ${kept(left) ? b : a}: compared by the records alone\n`,
        );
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
