import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  LEGACY_LAYER_STATE_TOKENS,
  LAYER_STATE_REGISTRY,
  LAYER_STATE_TOKEN_ALPHABET,
  LAYER_STATE_TOKEN_RESERVATIONS,
  nextLayerStateToken,
  parseLayerStateTokenReservations,
  validateLayerStateAllocations,
} from './layerState.js';
import {
  checkLayerStateTokens,
  readPublishedLayerStateReservations,
} from '../../scripts/check-layer-state-tokens.mjs';

const LEDGER_PATH = 'src/data/layerStateTokenReservations.json';
const SOURCE_PATH = 'src/data/layerState.js';
const CODEC_SOURCE_PATH = fileURLToPath(
  new URL('./layerState.js', import.meta.url),
);
const CHECKER_PATH = fileURLToPath(
  new URL('../../scripts/check-layer-state-tokens.mjs', import.meta.url),
);
const NEXT_PATH = fileURLToPath(
  new URL('../../scripts/next-layer-state-token.mjs', import.meta.url),
);
// Every token published up to this snapshot. A layer added later is checked
// against it by the allocation rules instead of being listed here. A
// maintainer adds a layer's row when its pull request merges; a layer's own
// pull request leaves this list alone, so layer pull requests do not conflict
// here.
const PUBLISHED_LAYER_STATE_TOKENS = Object.freeze({
  ...LEGACY_LAYER_STATE_TOKENS,
  'street-level': '0',
  'gnss-integrity': '3',
  'air-quality': '4',
  's2-ghostmaps': '5',
  'sea-marks': '6',
  'ski-pistes': '7',
  'drone-airspace': '8',
  'wildlife-sightings': '9',
  news: '00',
  shipwrecks: '01',
  rail: '02',
});
const reservationRows = JSON.parse(
  readFileSync(
    new URL('./layerStateTokenReservations.json', import.meta.url),
    'utf8',
  ),
);

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function withPublishedBase(
  { rows, source = 'export const changed = true;\n' },
  check,
) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'gev-layer-token-ledger-'));
  try {
    git(cwd, 'init', '-q');
    mkdirSync(path.join(cwd, 'src/data'), { recursive: true });
    writeFileSync(path.join(cwd, SOURCE_PATH), source);
    if (rows !== undefined) {
      writeFileSync(path.join(cwd, LEDGER_PATH), JSON.stringify(rows));
    }
    git(cwd, 'add', 'src/data');
    git(
      cwd,
      '-c',
      'user.name=Layer Token Test',
      '-c',
      'user.email=layer-token-test@example.invalid',
      'commit',
      '-q',
      '-m',
      'published base',
    );
    check(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

// The ledger before any layer took the last digit or a pair, for the
// allocation rules written against it. Layers added later take pairs, so this
// set does not change as the production ledger grows.
const beforeLastDigitRows = reservationRows.filter(
  ([, token]) => token.length === 1 && token !== '9',
);

function writeCodecFixture(cwd, rows, entries) {
  mkdirSync(path.join(cwd, 'src/data'), { recursive: true });
  // The codec's own imports, beside it.
  for (const name of [
    'idSwitches.js',
    'satelliteClassMask.js',
    'imageryExtensions.js',
  ])
    writeFileSync(
      path.join(cwd, 'src/data', name),
      readFileSync(new URL(`./${name}`, import.meta.url)),
    );
  let source = readFileSync(CODEC_SOURCE_PATH, 'utf8');
  for (const { id } of LAYER_STATE_REGISTRY)
    if (!rows.some(([rowId]) => rowId === id))
      source = source.replace(
        new RegExp(
          `  Object\\.freeze\\(\\{\\s*id: '${id}',[\\s\\S]*?\\}\\),\\n`,
        ),
        '',
      );
  const registryEnd = ']);\n\nexport const REGISTERED_LAYER_IDS';
  assert.equal(source.split(registryEnd).length, 2);
  const additions = entries
    .map(
      ({ id, token }) =>
        `  Object.freeze({ id: '${id}', token: '${token}', disposition: 'enabled-only' }),`,
    )
    .join('\n');
  mkdirSync(path.join(cwd, 'src/data'), { recursive: true });
  writeFileSync(path.join(cwd, 'package.json'), '{"type":"module"}');
  writeFileSync(
    path.join(cwd, SOURCE_PATH),
    source.replace(registryEnd, `${additions}\n${registryEnd}`),
  );
  writeFileSync(path.join(cwd, LEDGER_PATH), JSON.stringify(rows));
  return path.join(cwd, SOURCE_PATH);
}

test('reservation ledger is complete, pinned, and rejects duplicate or malformed rows', () => {
  assert.deepEqual(
    { ...parseLayerStateTokenReservations(reservationRows) },
    { ...LAYER_STATE_TOKEN_RESERVATIONS },
  );
  assert.equal(
    Object.keys(LAYER_STATE_TOKEN_RESERVATIONS).length,
    reservationRows.length,
    'no ledger row is dropped',
  );
  assert.equal(
    new Set(Object.values(LAYER_STATE_TOKEN_RESERVATIONS)).size,
    reservationRows.length,
    'no token is reserved twice',
  );
  for (const { id, token } of LAYER_STATE_REGISTRY)
    assert.equal(LAYER_STATE_TOKEN_RESERVATIONS[id], token, id);
  assert.equal(
    validateLayerStateAllocations(
      PUBLISHED_LAYER_STATE_TOKENS,
      LAYER_STATE_TOKEN_RESERVATIONS,
    ),
    true,
    'the ledger keeps every published token and allocates new ones in order',
  );
  for (const id of Object.keys(PUBLISHED_LAYER_STATE_TOKENS))
    assert.ok(
      LAYER_STATE_REGISTRY.some((entry) => entry.id === id),
      `published layer ${id} is still registered`,
    );
  assert.throws(
    () =>
      parseLayerStateTokenReservations(
        // Drop a legacy row by id; the first row sorts as air-quality, which
        // is not a legacy reservation.
        reservationRows.filter(([id]) => id !== 'ais-live-vessels'),
      ),
    /Missing or changed legacy/,
  );
  assert.throws(
    () =>
      parseLayerStateTokenReservations([
        ...reservationRows,
        reservationRows[0],
      ]),
    /Duplicate layer-state token reservation id/,
  );
  assert.throws(
    () =>
      parseLayerStateTokenReservations([...reservationRows, ['future', 'a']]),
    /Duplicate layer-state token reservation/,
  );
  assert.equal(
    parseLayerStateTokenReservations([
      ...reservationRows,
      ['future', nextLayerStateToken()],
    ]).future,
    nextLayerStateToken(),
  );
  assert.throws(
    () =>
      parseLayerStateTokenReservations([
        ...reservationRows.filter(([id]) => id !== 'transit'),
        ['future', 'j'],
      ]),
    /Legacy layer-state token is immutable/,
  );
  assert.throws(
    () => parseLayerStateTokenReservations([...reservationRows, ['future']]),
    /Invalid layer-state token ledger row/,
  );
});

test('a published token cannot be reassigned or dropped, Rail included', () => {
  assert.ok(
    Object.hasOwn(PUBLISHED_LAYER_STATE_TOKENS, 'rail'),
    "the snapshot holds Rail's published token",
  );
  for (const id of Object.keys(PUBLISHED_LAYER_STATE_TOKENS)) {
    const changed = {
      ...LAYER_STATE_TOKEN_RESERVATIONS,
      [id]: nextLayerStateToken(),
    };
    const dropped = { ...LAYER_STATE_TOKEN_RESERVATIONS };
    delete dropped[id];
    for (const candidate of [changed, dropped])
      assert.throws(
        () =>
          validateLayerStateAllocations(
            PUBLISHED_LAYER_STATE_TOKENS,
            candidate,
          ),
        new RegExp(`changed or removed: ${id}$`),
      );
  }
});

test('published retired digits and competing PRs advance the merge-time allocation', () => {
  withPublishedBase(
    { rows: [...beforeLastDigitRows, ['retired-layer', '9']] },
    (cwd) => {
      const published = readPublishedLayerStateReservations('HEAD', cwd);
      assert.equal(nextLayerStateToken(published), '00');
      assert.equal(
        validateLayerStateAllocations(published, {
          ...published,
          newcomer: '00',
        }),
        true,
      );
      assert.throws(
        () =>
          validateLayerStateAllocations(published, {
            ...published,
            competing: '9',
          }),
        /next free token 00/,
      );
      assert.throws(
        () =>
          validateLayerStateAllocations(published, {
            ...LAYER_STATE_TOKEN_RESERVATIONS,
            newcomer: '9',
          }),
        /changed or removed: retired-layer/,
      );
    },
  );
});

test('PR B manually replaces provisional 9 with 00 after PR A publishes 9', () => {
  withPublishedBase(
    { rows: [...beforeLastDigitRows, ['pr-a', '9']] },
    (cwd) => {
      mkdirSync(path.join(cwd, 'scripts'));
      const fixtureChecker = path.join(
        cwd,
        'scripts/check-layer-state-tokens.mjs',
      );
      writeFileSync(fixtureChecker, readFileSync(CHECKER_PATH, 'utf8'));
      const fixtureNext = path.join(cwd, 'scripts/next-layer-state-token.mjs');
      writeFileSync(fixtureNext, readFileSync(NEXT_PATH, 'utf8'));
      const runCheck = () =>
        spawnSync(
          process.execPath,
          [realpathSync(fixtureChecker), '--base-ref', 'HEAD'],
          {
            cwd,
            encoding: 'utf8',
          },
        );

      writeCodecFixture(
        cwd,
        [...beforeLastDigitRows, ['pr-b', '9']],
        [{ id: 'pr-b', token: '9' }],
      );
      const beforeRebase = runCheck();
      assert.equal(beforeRebase.status, 1);
      assert.match(beforeRebase.stderr, /changed or removed: pr-a/);

      writeCodecFixture(
        cwd,
        [...beforeLastDigitRows, ['pr-a', '9'], ['pr-b', '9']],
        [
          { id: 'pr-a', token: '9' },
          { id: 'pr-b', token: '9' },
        ],
      );
      const staleRebase = runCheck();
      assert.equal(staleRebase.status, 1);
      assert.match(
        staleRebase.stderr,
        /Duplicate layer-state token reservation/,
      );

      const published = readPublishedLayerStateReservations('HEAD', cwd);
      assert.equal(nextLayerStateToken(published), '00');
      const validBaselineRows = [...beforeLastDigitRows, ['pr-a', '9']];
      writeCodecFixture(cwd, validBaselineRows, [{ id: 'pr-a', token: '9' }]);
      const helper = spawnSync(
        process.execPath,
        [realpathSync(fixtureNext), 'pr-b'],
        { cwd, encoding: 'utf8' },
      );
      assert.equal(helper.status, 0, helper.stderr);
      assert.match(helper.stdout, /pr-b: 00/);
      assert.deepEqual(
        JSON.parse(readFileSync(path.join(cwd, LEDGER_PATH), 'utf8')),
        validBaselineRows,
        'the helper reports a token without rewriting the ledger',
      );
      writeCodecFixture(
        cwd,
        [...beforeLastDigitRows, ['pr-a', '9'], ['pr-b', '00']],
        [
          { id: 'pr-a', token: '9' },
          { id: 'pr-b', token: '00' },
        ],
      );
      const corrected = runCheck();
      assert.equal(corrected.status, 0, corrected.stderr);
      assert.match(
        corrected.stdout,
        new RegExp(`${beforeLastDigitRows.length + 1} published, 1 new`),
      );
    },
  );
});

test('allocation batches cross the last digit and base-36 pair boundaries in order', () => {
  const digitRows = [...'9'].map((digit) => [`retired-${digit}`, digit]);
  const allDigits = parseLayerStateTokenReservations([
    ...beforeLastDigitRows,
    ...digitRows,
  ]);
  const beforeNine = { ...allDigits };
  delete beforeNine['retired-9'];
  assert.equal(
    validateLayerStateAllocations(beforeNine, {
      ...beforeNine,
      pair: '00',
      lastDigit: '9',
    }),
    true,
  );
  const baseBefore0a = {
    ...allDigits,
    ...Object.fromEntries(
      [...'012345678'].map((second) => [`retired-0${second}`, `0${second}`]),
    ),
  };
  assert.equal(nextLayerStateToken(baseBefore0a), '09');
  assert.equal(
    validateLayerStateAllocations(baseBefore0a, {
      ...baseBefore0a,
      after: '0a',
      before: '09',
    }),
    true,
  );
  const baseBefore10 = {
    ...allDigits,
    ...Object.fromEntries(
      [...LAYER_STATE_TOKEN_ALPHABET]
        .slice(0, -1)
        .map((second) => [`retired-0${second}`, `0${second}`]),
    ),
  };
  assert.equal(nextLayerStateToken(baseBefore10), '0z');
  assert.equal(
    validateLayerStateAllocations(baseBefore10, {
      ...baseBefore10,
      after: '10',
      before: '0z',
    }),
    true,
  );
});

test('an isolated valid two-character fixture round-trips an l field beyond the old 64-character cap', async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'gev-layer-token-width-'));
  try {
    const priorDigits = [...'9'].map((digit) => [
      `qa-prior-digit-${digit}`,
      digit,
    ]);
    const fixtureLayers = ['00', '01', '02', '03'].map((token) => ({
      id: `qa-layer-${token}`,
      token,
    }));
    const fixtureRows = [
      ...beforeLastDigitRows,
      ...priorDigits,
      ...fixtureLayers.map(({ id, token }) => [id, token]),
    ];
    const fixtureModule = writeCodecFixture(cwd, fixtureRows, fixtureLayers);
    const codec = await import(pathToFileURL(fixtureModule));
    assert.equal(codec.validateLayerStateRegistry(), true);
    assert.equal(
      nextLayerStateToken(
        parseLayerStateTokenReservations([
          ...beforeLastDigitRows,
          ...priorDigits,
        ]),
      ),
      '00',
    );
    assert.equal(
      validateLayerStateAllocations(
        parseLayerStateTokenReservations(beforeLastDigitRows),
        codec.LAYER_STATE_TOKEN_RESERVATIONS,
      ),
      true,
    );

    const expectedLayerIds = codec.REGISTERED_LAYER_IDS;
    const state = codec.normalizeLayerState({
      enabledLayerIds: expectedLayerIds,
    });
    const params = new URLSearchParams([['v', '2']]);
    codec.encodeLayerStateParams(params, state);
    assert.ok(params.get('l').length > 64, 'fixture must cross the old cap');
    assert.equal(params.get('l').length, 81);
    const restored = codec.decodeLayerStateParams(params);
    assert.deepEqual(restored?.enabledLayerIds, expectedLayerIds);
    assert.deepEqual(restored?.options, state.options);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('checker reads a complete future base ledger and rejects retired-token reuse', () => {
  const retiredToken = nextLayerStateToken();
  withPublishedBase(
    {
      rows: [...reservationRows, ['retired-layer', retiredToken]],
      source: `export const LAYER_STATE_TOKEN_RESERVATIONS = Object.freeze({ ["retired-layer"]: "${retiredToken}" });\n`,
    },
    (cwd) => {
      const published = readPublishedLayerStateReservations('HEAD', cwd);
      assert.equal(Object.keys(published).length, reservationRows.length + 1);
      assert.equal(published['retired-layer'], retiredToken);
      assert.throws(
        () =>
          validateLayerStateAllocations(published, {
            ...LAYER_STATE_TOKEN_RESERVATIONS,
            newcomer: retiredToken,
          }),
        /changed or removed/,
      );
      assert.throws(
        () => checkLayerStateTokens('HEAD', cwd),
        /changed or removed/,
      );
      const cli = spawnSync(
        process.execPath,
        [CHECKER_PATH, '--base-ref', 'HEAD'],
        {
          cwd,
          encoding: 'utf8',
        },
      );
      assert.equal(cli.status, 1);
      assert.match(cli.stderr, /changed or removed/);
    },
  );
});

test('checker fails closed on unknown or malformed published ledgers', () => {
  withPublishedBase({}, (cwd) => {
    assert.throws(
      () => readPublishedLayerStateReservations('HEAD', cwd),
      /no recognizable layer-state token ledger/,
    );
  });
  withPublishedBase({ rows: [...reservationRows, ['future', 'a']] }, (cwd) => {
    assert.throws(
      () => readPublishedLayerStateReservations('HEAD', cwd),
      /Duplicate layer-state token reservation/,
    );
  });
});
