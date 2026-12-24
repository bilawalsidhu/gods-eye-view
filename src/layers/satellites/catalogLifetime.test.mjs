/**
 * A catalog entry is valid until the catalog's next read or step (state.js):
 * a catalog may answer `get` with one reused view. The layer's own tests run
 * here again with every catalog the layer reads lending its entries
 * (src/testSupport/leasedCatalog.mjs): poisoned once stale, and then as one
 * re-aimed object. A reader that keeps an entry past its turn fails them.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  StaleEntryError,
  leaseCatalog,
} from '../../testSupport/leasedCatalog.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * The tests run again: tracking and docking, the Cockpit subject, records
 * and Nearby, picking, the view sprites (their scene, value for value), the
 * station models and their companions, and the analyst records.
 */
const FILES = [
  'src/layers/satellites/cockpitSubject.test.mjs',
  'src/layers/satellites/clickSelect.test.mjs',
  'src/layers/satellites/interaction.test.mjs',
  'src/layers/satellites/nearestPositions.test.mjs',
  'src/layers/satellites/positionsWorker.test.mjs',
  'src/layers/satellites/viewSprites.test.mjs',
  'src/layers/satellites/viewSpritesScan.test.mjs',
  'src/layers/satellites/stationModel.test.mjs',
  'src/layers/satellites/stationModels.test.mjs',
  'src/layers/satellites/stationModelUpdate.test.mjs',
  'src/layers/satellites/companionShell.test.mjs',
  'src/layers/satellites/orbitChevrons.test.mjs',
  'src/data/satellites.analyst.test.mjs',
];

/** The module-loading flags this process was started with. */
function loadingFlags() {
  return process.execArgv.filter((flag) => flag.startsWith('--import='));
}

function runLeased(t, mode) {
  const dir = mkdtempSync(join(tmpdir(), 'leased-catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, 'reads.txt');
  const env = { ...process.env, LEASED_CATALOG_LOG: log };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  if (mode === 'reuse') env.LEASED_CATALOG = 'reuse';
  else delete env.LEASED_CATALOG;
  const run = spawnSync(
    process.execPath,
    [
      ...loadingFlags(),
      '--import=./src/testSupport/registerLeasedCatalog.mjs',
      '--test',
      '--test-reporter=dot',
      // The stand-in's own views allocate.
      '--test-skip-pattern=allocation tests pass',
      ...FILES,
    ],
    { cwd: ROOT, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 },
  );
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const reads = readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .reduce((sum, line) => sum + Number(line), 0);
  assert.ok(reads > 0, 'the layer read its catalog through the stand-in');
}

test('the stand-in poisons an entry read after the next read or step', () => {
  const catalog = leaseCatalog(
    new Map([
      [1, { name: 'ONE', satrec: { satnum: '1' }, ucs: { operator: 'A' } }],
      [2, { name: 'TWO', satrec: { satnum: '2' }, ucs: null }],
    ]),
  );
  const one = catalog.get(1);
  const satrec = one.satrec;
  const ucs = one.ucs;
  assert.equal(one.name, 'ONE');
  assert.equal(ucs.operator, 'A');
  catalog.get(2);
  assert.throws(() => one.name, StaleEntryError);
  assert.throws(() => ucs.operator, StaleEntryError);
  assert.equal(satrec.satnum, '1', 'a satrec may be kept');
  assert.equal(catalog.has(1), true);
  let first = null;
  catalog.forEach((sat, id) => {
    if (id === 1) first = sat;
    else assert.throws(() => first.name, StaleEntryError);
  });
  const [[, viaIterator]] = catalog;
  assert.equal(viaIterator.name, 'ONE');
  assert.equal(leaseCatalog(catalog.map), catalog, 'one stand-in a Map');
});

test('reused, every read answers one object aimed at the entry read', () => {
  const catalog = leaseCatalog.reuse(
    new Map([
      [1, { name: 'ONE' }],
      [2, { name: 'TWO' }],
    ]),
  );
  const one = catalog.get(1);
  const two = catalog.get(2);
  assert.equal(one, two);
  assert.equal(one.name, 'TWO');
});

test('the layer reads no entry after its turn (entries poisoned once stale)', (t) => {
  runLeased(t, 'poison');
});

test('the layer reads no entry after its turn (one reused view)', (t) => {
  runLeased(t, 'reuse');
});
