/**
 * Runs the detection goldens' scenes (`detectionGolden.mjs`), each in
 * a process of its own, so no run inherits another's module state.
 *
 *   node src/testSupport/detectionGoldenRun.mjs --check
 *     Run every scene on every renderer and compare with the goldens.
 *   node src/testSupport/detectionGoldenRun.mjs --update
 *     Rewrite the goldens from this code: one a scene, which every renderer's
 *     run must match (it refuses when two renderers' runs differ).
 *   node src/testSupport/detectionGoldenRun.mjs --compare <variantA> <variantB>
 *     Run every scene with both code paths and report, per scene, the first
 *     frame they differ at, field by field. A variant is a module path (see
 *     the harness on what it exports) or `main` for the code as it is.
 *
 * `--scene <name>` narrows any of them to one scene, `--renderer <name>`
 * `--check` and `--compare` to one renderer. `--emit` is the child's own mode: one run, JSON out.
 */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { UNIT_TEST_NODE_FLAGS } from '../../scripts/run-unit-tests.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

/** Where the goldens are kept. */
export const GOLDEN_PATH = path.join(
  root,
  'src/data/fixtures/detection-golden.json',
);

/** The scenes' names and the renderers' names. */
export async function sceneNames() {
  const { SCENES, RENDERERS } = await import('./detectionGolden.mjs');
  return { scenes: Object.keys(SCENES), renderers: Object.values(RENDERERS) };
}

/**
 * Run one scene in a child process. `variant` is a module path, or `main`
 * (or nothing) for the code as it is.
 * @returns {Promise<{frames: object[], horizonCalls: object}>}
 */
export function runInChild({ scene, renderer, variant = 'main' }) {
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
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `${scene}/${renderer}/${variant} exited ${code}:\n${Buffer.concat(err)}`,
          ),
        );
        return;
      }
      resolve(JSON.parse(Buffer.concat(out).toString('utf8')));
    });
  });
}

/** Read the goldens. */
export function readGoldens() {
  return JSON.parse(readFileSync(GOLDEN_PATH, 'utf8'));
}

async function loadVariant(spec) {
  if (!spec || spec === 'main') return {};
  const mod = await import(pathToFileURL(path.resolve(root, spec)).href);
  return mod.default ?? mod;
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
      variant: await loadVariant(option(argv, '--variant')),
    });
    process.stdout.write(JSON.stringify(result));
    return 0;
  }
  const { compareRuns, compareWithGolden, goldenOf } =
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
    // One golden a scene: every renderer's run must be that run.
    const goldens = { version: 1, scenes: {} };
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
      goldens.scenes[scene] = goldenOf(first.frames);
      process.stdout.write(`${scene}: ${first.frames.length} frames\n`);
    }
    if (failed) return 1;
    const kept = scenes.length === all.scenes.length ? goldens : readGoldens();
    Object.assign(kept.scenes, goldens.scenes);
    writeFileSync(GOLDEN_PATH, `${JSON.stringify(kept)}\n`);
    return 0;
  }

  if (argv.includes('--compare')) {
    const i = argv.indexOf('--compare');
    const [a, b] = [argv[i + 1], argv[i + 2]];
    let failed = 0;
    for (const { scene, renderer } of runs) {
      const [left, right] = await Promise.all([
        runInChild({ scene, renderer, variant: a }),
        runInChild({ scene, renderer, variant: b }),
      ]);
      const d = compareRuns(left.frames, right.frames);
      process.stdout.write(
        `${scene}/${renderer}: ${d ? 'DIFFERS' : `same over ${left.frames.length} frames`}\n`,
      );
      if (d) {
        failed++;
        process.stdout.write(`${d.text}\n`);
      }
    }
    return failed ? 1 : 0;
  }

  // --check (the default)
  const goldens = readGoldens();
  let failed = 0;
  for (const { scene, renderer } of runs) {
    const { frames } = await runInChild({ scene, renderer });
    const golden = goldens.scenes[scene];
    const d = golden
      ? compareWithGolden(golden, frames)
      : { text: 'no golden for this scene and renderer' };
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
