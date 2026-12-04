import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { knownKeySetupEnvVars } from '../src/keySetupCore.mjs';
import {
  ASSET_HOST,
  DEFAULT_DEBUG_PORT,
  KNOWN_FLAGS,
  SAVE_ROUTE,
  STATUS_ROUTE,
  checkExpression,
  checkOutcome,
  checkPhoneKeys,
  devtoolsSocket,
  envCandidates,
  parseSeedEnv,
  planSeed,
  providerDelta,
  providerSummary,
  saveExpression,
  saveOutcome,
  seedPhoneKeys,
  selectSeedKeys,
  usage,
} from './seed-phone-keys.mjs';
import { parseArgs } from './install-latest-apk.mjs';

const tempEnv = (text) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gev-seed-keys-'));
  const file = path.join(dir, '.env');
  writeFileSync(file, text);
  return { file, dir };
};

test('only the documented flags are accepted', () => {
  assert.deepEqual(parseArgs(['--dry-run'], KNOWN_FLAGS), { 'dry-run': true });
  assert.deepEqual(parseArgs(['--check'], KNOWN_FLAGS), { check: true });
  assert.deepEqual(
    parseArgs(
      ['--from', '.env', '--port=9333', '--serial', 'R58M'],
      KNOWN_FLAGS,
    ),
    { from: '.env', port: '9333', serial: 'R58M' },
  );
  assert.throws(
    () => parseArgs(['--everywhere'], KNOWN_FLAGS),
    /unknown option/,
  );
});

test('the usage text lists every flag the parser takes', () => {
  const text = usage();
  for (const flag of KNOWN_FLAGS) assert.match(text, new RegExp(`--${flag}`));
});

test('the installed desktop app is looked at before the checkout', () => {
  const windows = envCandidates({
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local' },
    root: 'C:\\repo',
  });
  // The current release installs as GEV IIN; the older names follow it, and
  // Windows' install directory drops the apostrophe.
  const installedWindows = (product) =>
    path.join(
      'C:\\Users\\someone\\AppData\\Local',
      'Programs',
      product,
      'resources',
      'gods-eye-view',
      '.env',
    );
  assert.deepEqual(windows.slice(0, 3), [
    installedWindows('GEV IIN'),
    installedWindows('Gods Eye View'),
    installedWindows("God's Eye View"),
  ]);
  assert.deepEqual(windows.slice(-2), [
    path.join('C:\\repo', '.env'),
    path.join('C:\\repo', '.env.deploy'),
  ]);
  // Normalized, so the check reads the same on a Windows host.
  const mac = envCandidates({ platform: 'darwin', env: {}, root: '/repo' });
  const installedMac = (product) =>
    path
      .join(
        '/Applications',
        `${product}.app`,
        'Contents',
        'Resources',
        'gods-eye-view',
        '.env',
      )
      .split(path.sep)
      .join('/');
  assert.deepEqual(
    mac.slice(0, 3).map((p) => p.split(path.sep).join('/')),
    [
      installedMac('GEV IIN'),
      installedMac("God's Eye View"),
      installedMac('Gods Eye View'),
    ],
  );
});

test('an .env is read as values, with comments, quotes and blanks handled', () => {
  const values = parseSeedEnv(
    [
      '# a comment',
      'export GEMINI_API_KEY="AIza-example"',
      'FIRMS_MAP_KEY=abc123',
      'EMPTY_KEY=',
      'BLANK_KEY="   "',
      "QUOTED='single'",
    ].join('\n'),
  );
  assert.deepEqual(values, {
    GEMINI_API_KEY: 'AIza-example',
    FIRMS_MAP_KEY: 'abc123',
    QUOTED: 'single',
  });
});

test('only names the app knows are sent, and the rest are named', () => {
  const known = new Set(['GEMINI_API_KEY', 'OPENSKY_CLIENT_ID']);
  const { updates, unknown } = selectSeedKeys(
    { GEMINI_API_KEY: 'x', OPENSKY_CLIENT_ID: 'y', URADMONITOR_USER_ID: 'z' },
    known,
  );
  assert.deepEqual(updates, { GEMINI_API_KEY: 'x', OPENSKY_CLIENT_ID: 'y' });
  assert.deepEqual(unknown, ['URADMONITOR_USER_ID']);
  assert.deepEqual(selectSeedKeys({}, known), { updates: {}, unknown: [] });
});

test('the save expression carries the values as JSON, whatever they contain', () => {
  const updates = { GEMINI_API_KEY: 'a"b\\c`d$e' };
  const expression = saveExpression(updates);
  assert.match(expression, /\/api\/setup\/keys/);
  assert.match(expression, /\/api\/setup\/status/);
  // The body is one JSON string literal, so no value can leave it and the
  // app receives exactly what the file held.
  assert.ok(expression.includes(JSON.stringify(JSON.stringify(updates))));
  assert.ok(!expression.includes('a"b\\c'), 'a raw value is not spliced in');
});

test('this app socket is picked out of the device-wide unix table', () => {
  const table =
    '0000000000000000: 00000002 00000000 00010000 0001 01 141162 @stetho_com.example_devtools_remote\n' +
    '0000000000000000: 00000002 00000000 00010000 0001 01 190468 @webview_devtools_remote_23753\n';
  assert.equal(devtoolsSocket(table, '23753'), 'webview_devtools_remote_23753');
  assert.equal(devtoolsSocket(table, '99999'), null);
  assert.equal(devtoolsSocket(table, ''), null);
  assert.equal(devtoolsSocket('', 23753), null);
});

test('the app page is the one the socket exposes', () => {
  assert.equal(ASSET_HOST, 'appassets.androidplatform.net');
  assert.equal(DEFAULT_DEBUG_PORT, 9333);
});

test('a save is reported from what the app answered, not assumed', () => {
  const ok = saveOutcome({
    before: {
      keys: [
        { id: 'gemini', set: false },
        { id: 'openai', set: true },
      ],
    },
    saved: {
      status: 200,
      body: {
        ok: true,
        saved: ['GEMINI_API_KEY', 'FIRMS_MAP_KEY'],
        status: {
          keys: [
            { id: 'gemini', set: true },
            { id: 'openai', set: true },
          ],
        },
      },
    },
  });
  assert.deepEqual(ok.saved, ['FIRMS_MAP_KEY', 'GEMINI_API_KEY']);
  assert.equal(providerDelta(ok.before, ok.after), '1/2 -> 2/2');
  assert.deepEqual(providerSummary(ok.after).on, ['gemini', 'openai']);

  const refused = saveOutcome({
    saved: {
      status: 400,
      body: { ok: false, error: 'GEMINI_API_KEY is empty' },
    },
  });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /is empty/);

  const silent = saveOutcome({ saved: { status: 502, body: null } });
  assert.equal(silent.ok, false);
  assert.match(silent.reason, /502/);
});

test('a plan keeps the app-known keys and refuses a value the app rejects', () => {
  const good = tempEnv(
    'GEMINI_API_KEY=AIza-example\nURADMONITOR_USER_ID=123\nUNKNOWN_PROVIDER_KEY=x\n',
  );
  const bad = tempEnv('GEMINI_API_KEY=has a space\n');
  try {
    const plan = planSeed({ file: good.file });
    // Every provider the panel offers is seedable, including the account-scoped
    // uRADMonitor pair, which joined the registry after this test was written.
    assert.deepEqual(Object.keys(plan.updates).sort(), [
      'GEMINI_API_KEY',
      'URADMONITOR_USER_ID',
    ]);
    assert.deepEqual(plan.unknown, ['UNKNOWN_PROVIDER_KEY']);
    assert.equal(plan.validation.ok, true);
    assert.ok(knownKeySetupEnvVars().has('GEMINI_API_KEY'));
    assert.ok(knownKeySetupEnvVars().has('URADMONITOR_USER_HASH'));

    const invalid = planSeed({ file: bad.file });
    assert.equal(invalid.validation.ok, false);
    assert.match(invalid.validation.error, /printable|space/);
  } finally {
    rmSync(good.dir, { recursive: true, force: true });
    rmSync(bad.dir, { recursive: true, force: true });
  }
});

test('--check reads the status route alone, so nothing it reads can change', () => {
  const expression = checkExpression();
  assert.match(expression, new RegExp(STATUS_ROUTE));
  assert.ok(!expression.includes(SAVE_ROUTE), 'the save route is never called');
  assert.doesNotMatch(
    expression,
    /POST|method:/,
    'a check sends nothing that writes',
  );
});

test('a check reports which providers are configured, from the status the app answers', () => {
  const outcome = checkOutcome({
    status: 200,
    body: {
      keys: [
        { id: 'gemini', set: true },
        { id: 'mapillary', set: false },
        { id: 'google-maps', set: true },
      ],
    },
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.lit, 2);
  assert.equal(outcome.total, 3);
  assert.deepEqual(outcome.on, ['gemini', 'google-maps']);
  assert.deepEqual(outcome.off, ['mapillary']);

  const refused = checkOutcome({ status: 502, body: null });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /502/);
  const empty = checkOutcome({ status: 200, body: { keys: [] } });
  assert.equal(empty.ok, false);
  assert.match(empty.reason, /200/);
});

test('a check leaves nothing behind but the forward it removed', async () => {
  const calls = [];
  const evaluated = [];
  const result = await checkPhoneKeys({
    adb: 'adb',
    serial: 'R58M',
    run: (...args) => {
      calls.push(args);
      return { status: 0, stdout: '', stderr: '' };
    },
    attach: async () => ({ socket: { close() {} }, forward: [] }),
    evaluate: async (socket, expression) => {
      evaluated.push(expression);
      return JSON.stringify({
        status: 200,
        body: {
          keys: [
            { id: 'gemini', set: true },
            { id: 'openai', set: false },
          ],
        },
      });
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.on, ['gemini']);
  assert.deepEqual(result.off, ['openai']);
  // One expression, a status read; one adb call, undoing the forward.
  assert.equal(evaluated.length, 1);
  assert.ok(!evaluated[0].includes(SAVE_ROUTE));
  assert.deepEqual(calls, [
    ['adb', ['-s', 'R58M', 'forward', '--remove', 'tcp:9333']],
  ]);
});

test('--dry-run reports the names and never touches a device', async () => {
  const calls = [];
  const result = await seedPhoneKeys({
    adb: 'adb',
    serial: 'R58M',
    updates: { GEMINI_API_KEY: 'x', FIRMS_MAP_KEY: 'y' },
    dryRun: true,
    run: (...args) => {
      calls.push(args);
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.names, ['FIRMS_MAP_KEY', 'GEMINI_API_KEY']);
  assert.match(result.reason, /would write 2 key/);
  assert.deepEqual(calls, []);

  const empty = await seedPhoneKeys({ updates: {}, dryRun: true });
  assert.equal(empty.ok, false);
  assert.match(empty.reason, /nothing to write/);
});
