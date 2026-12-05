import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { makeFixtureRoot } from './fixtureRoot.mjs';
import { readDotenvValue } from '../../scripts/read-dotenv-value.mjs';

test('dotenv reader preserves values without executing shell metacharacters', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gev-dotenv-'));
  const marker = path.join(root, 'must-not-exist');
  try {
    await fs.writeFile(path.join(root, '.env'), [
      'PLAIN_KEY=plain-value',
      'QUOTED_KEY="quoted value"',
      `SHELL_PAYLOAD=$(touch ${marker})`,
      'BACKTICK_PAYLOAD=`printf owned`',
    ].join('\n'));
    assert.equal(readDotenvValue('PLAIN_KEY', root), 'plain-value');
    assert.equal(readDotenvValue('QUOTED_KEY', root), 'quoted value');
    assert.equal(readDotenvValue('SHELL_PAYLOAD', root), `$(touch ${marker})`);
    // dotenv treats backticks as quote delimiters, but never executes them.
    assert.equal(readDotenvValue('BACKTICK_PAYLOAD', root), 'printf owned');
    await assert.rejects(fs.access(marker));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('an inherited export never masks the value written in the file', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gev-dotenv-'));
  const had = Object.prototype.hasOwnProperty.call(process.env, 'GEV_INHERIT_PROBE');
  const previous = process.env.GEV_INHERIT_PROBE;
  try {
    await fs.writeFile(path.join(root, '.env'), 'GEV_INHERIT_PROBE=from-dotenv\n');

    // An empty export is how a shell says "unset" to the launcher's `:-`
    // fallbacks, and Vite's loadEnv otherwise lets process.env win — which is
    // exactly how a configured key went missing.
    process.env.GEV_INHERIT_PROBE = '';
    assert.equal(readDotenvValue('GEV_INHERIT_PROBE', root), 'from-dotenv');

    // A non-empty inherited value must not win either: this reader answers for
    // the files, and the caller decides precedence.
    process.env.GEV_INHERIT_PROBE = 'from-shell';
    assert.equal(readDotenvValue('GEV_INHERIT_PROBE', root), 'from-dotenv');

    // The caller's own environment survives the read unchanged.
    assert.equal(process.env.GEV_INHERIT_PROBE, 'from-shell');

    delete process.env.GEV_INHERIT_PROBE;
    assert.equal(readDotenvValue('GEV_INHERIT_PROBE', root), 'from-dotenv');
    assert.equal(Object.prototype.hasOwnProperty.call(process.env, 'GEV_INHERIT_PROBE'), false);
  } finally {
    if (had) process.env.GEV_INHERIT_PROBE = previous;
    else delete process.env.GEV_INHERIT_PROBE;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('the launcher reads keys from .env.local, which overrides .env', async () => {
  // Keys live in .env.local and settings in .env (npm run env:init), so the
  // value dev-fresh resolves must come from the whole ladder, not .env alone.
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gev-dotenv-'));
  try {
    await fs.writeFile(path.join(root, '.env'), 'PORT=4173\n');
    await fs.writeFile(path.join(root, '.env.local'), 'OPENSKY_CLIENT_ID=from-secrets\n');
    assert.equal(readDotenvValue('OPENSKY_CLIENT_ID', root), 'from-secrets');
    assert.equal(readDotenvValue('PORT', root), '4173');
    await fs.writeFile(path.join(root, '.env'), 'OPENSKY_CLIENT_ID=stale-settings-copy\n');
    assert.equal(readDotenvValue('OPENSKY_CLIENT_ID', root), 'from-secrets');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('dev-fresh gives explicit or dotenv Google configuration precedence over Keychain', async () => {
  const source = await fs.readFile(new URL('../../scripts/dev-fresh.sh', import.meta.url), 'utf8');
  const precedence = source.indexOf('if [[ -n "${GOOGLE_MAPS_API_KEY_ENV}" ]]');
  const keychainFallback = source.indexOf('elif [[ -n "${GOOGLE_MAPS_API_KEY_KEYCHAIN}" ]]');
  assert.ok(precedence >= 0 && keychainFallback > precedence);
});

test('dev-fresh passes names-only boot provenance before resolving file fallbacks', async () => {
  const source = await fs.readFile(new URL('../../scripts/dev-fresh.sh', import.meta.url), 'utf8');
  const capture = source.indexOf('KEY_SETUP_EXTERNAL_KEYS=()');
  const dotenvResolution = source.indexOf('GOOGLE_MAPS_API_KEY_ENV="${GOOGLE_MAPS_API_KEY:-}"');
  assert.ok(capture >= 0 && capture < dotenvResolution, 'parent-shell provenance must be captured first');
  for (const name of [
    'GOOGLE_MAPS_API_KEY', 'CESIUM_ION_TOKEN', 'OPENAI_API_KEY', 'AISSTREAM_API_KEY',
    'FIRMS_MAP_KEY', 'TOMTOM_API_KEY', 'OPENSKY_CLIENT_ID',
    'OPENSKY_CLIENT_SECRET', 'LL2_API_TOKEN', 'OPENAQ_API_KEY',
  ]) {
    assert.match(source, new RegExp(`KEY_SETUP_EXTERNAL_KEYS\\+=\\(${name}\\)`));
  }
  assert.match(source, /put_env GEV_LAUNCHER "dev-fresh"/);
  assert.match(source, /put_env GEV_KEY_SETUP_EXTERNAL_KEYS "\$\{KEY_SETUP_EXTERNAL_KEYS_CSV\}"/);
});

const bashTest = process.platform === 'win32' ? test.skip : test;

// Run a launcher end to end in a throwaway root, stubbing only the programs
// outside the repo: Keychain answers every lookup and logs it, and `npm`
// records the environment the dev server would have started with.
async function launchWithRetiredCredentialsStored(script, mode) {
  const root = await makeFixtureRoot('gev-launch-');
  try {
    await fs.mkdir(path.join(root, 'bin'));
    await fs.mkdir(path.join(root, 'scripts'));
    for (const name of [script, 'read-dotenv-value.mjs']) {
      await fs.copyFile(new URL(`../../scripts/${name}`, import.meta.url), path.join(root, 'scripts', name));
    }
    // dev-fresh refuses to start unless the CCTV layer is present and wired.
    for (const [from, to] of [
      ['../data/cctv.js', 'src/data/cctv.js'],
      ['../standalone/catalog.js', 'src/standalone/catalog.js'],
      ['../app/constructCatalog.js', 'src/app/constructCatalog.js'],
    ]) {
      await fs.mkdir(path.dirname(path.join(root, to)), { recursive: true });
      await fs.copyFile(new URL(from, import.meta.url), path.join(root, to));
    }
    await fs.mkdir(path.join(root, 'node_modules'));
    await fs.symlink(fileURLToPath(new URL('.', import.meta.resolve('vite/package.json'))), path.join(root, 'node_modules', 'vite'), 'dir');
    await fs.writeFile(path.join(root, '.env'), 'OPENSKY_USERNAME=retired-user-from-dotenv\n');
    await fs.writeFile(path.join(root, '.env.local'), [
      'OPENSKY_PASSWORD=retired-password-from-dotenv',
      'OPENSKY_CLIENT_ID=client-id-from-dotenv',
      '',
    ].join('\n'));
    for (const command of ['pkill', 'lsof']) {
      await fs.writeFile(path.join(root, 'bin', command), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    }
    await fs.writeFile(path.join(root, 'bin', 'security'), `#!/bin/sh
service=; account=
while [ $# -gt 0 ]; do
  case "$1" in -s) service="$2"; shift ;; -a) account="$2"; shift ;; esac
  shift
done
printf '%s/%s\\n' "$service" "$account" >> "$LAUNCH_TEST_KEYCHAIN_LOG"
printf 'keychain-%s-%s' "$service" "$account"
`, { mode: 0o755 });
    await fs.writeFile(path.join(root, 'bin', 'npm'), `#!/usr/bin/env node
require('node:fs').writeFileSync(process.env.LAUNCH_TEST_CAPTURE, JSON.stringify(process.env));
`, { mode: 0o755 });
    const capture = path.join(root, 'capture.json');
    const keychainLog = path.join(root, 'keychain.log');
    await fs.writeFile(keychainLog, '');
    await promisify(execFile)('bash', [path.join(root, 'scripts', script)], {
      cwd: os.tmpdir(),
      env: {
        PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
        LAUNCH_TEST_CAPTURE: capture,
        LAUNCH_TEST_KEYCHAIN_LOG: keychainLog,
        OPENSKY_AUTH_MODE: mode,
      },
      timeout: 30_000,
    });
    return {
      env: JSON.parse(await fs.readFile(capture, 'utf8')),
      lookups: (await fs.readFile(keychainLog, 'utf8')).split('\n').filter(Boolean),
    };
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

bashTest('neither launcher looks up or passes the retired OpenSky Basic credentials', async () => {
  // OpenSky retired username/password sign-in on 2026-03-18 and the server no
  // longer sends it; looking the values up (dotenv, Keychain) only moved an
  // unused secret into the dev server's environment. Here both stores hold
  // them, in the two modes that once read them.
  for (const script of ['dev-fresh.sh', 'dev-secure.sh']) {
    for (const mode of ['basic', 'auto']) {
      const label = `${script}, ${mode} mode`;
      const { env, lookups } = await launchWithRetiredCredentialsStored(script, mode);
      assert.equal(env.OPENSKY_AUTH_MODE, mode, label);
      assert.equal(env.OPENSKY_USERNAME, undefined, label);
      assert.equal(env.OPENSKY_PASSWORD, undefined, label);
      assert.deepEqual(Object.keys(env).filter((name) => env[name].includes('retired')), [], label);
      const openSky = lookups.filter((entry) => entry.startsWith('opensky'));
      assert.deepEqual(openSky.filter((entry) => /user|login|email|pass/.test(entry)), [], label);
      if (mode === 'basic') {
        assert.deepEqual(openSky, [], label);
      } else {
        // The OAuth client credentials still reach the dev server.
        assert.ok(env.OPENSKY_CLIENT_ID && env.OPENSKY_CLIENT_SECRET, label);
      }
    }
  }
});

bashTest('dev-fresh reports the real keyless startup map and fallback', async () => {
  const script = await fs.readFile(new URL('../../scripts/dev-fresh.sh', import.meta.url), 'utf8');
  const start = script.indexOf('if [[ -n "${GOOGLE_MAPS_API_KEY}" ]]; then\n  echo "Startup map:');
  const end = script.indexOf('\nfi', start);
  assert.ok(start >= 0 && end > start, 'startup-map status block not found in dev-fresh.sh');
  const block = script.slice(start, end + 3);
  assert.doesNotMatch(block, /Startup map: OpenStreetMap with keyless terrain/);

  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const keyless = await run('bash', ['-c', block], {
    env: {
      PATH: process.env.PATH,
      GOOGLE_MAPS_API_KEY: '',
      CESIUM_ION_TOKEN: '',
    },
  });
  assert.equal(
    keyless.stdout.trim(),
    'Startup map: Esri World Imagery with keyless terrain (OpenStreetMap fallback)',
  );
});


// Stock macOS ships bash 3.2, where expanding an EMPTY array under `set -u`
// is a fatal "unbound variable" — the `:-` guard on the provenance CSV is what
// keeps the keyless `dev-fresh.sh` launch alive there. Newer bash never fails
// this way, so the idiom itself is asserted textually and the block's behavior
// is exercised for both the keyless and the populated case.
bashTest('the external-keys provenance block survives set -u keyless and joins names when keys are exported', async () => {
  const script = await fs.readFile(new URL('../../scripts/dev-fresh.sh', import.meta.url), 'utf8');
  const start = script.indexOf('KEY_SETUP_EXTERNAL_KEYS=()');
  const csvAt = script.indexOf('KEY_SETUP_EXTERNAL_KEYS_CSV=');
  const end = script.indexOf('\n', csvAt);
  assert.ok(start > 0 && csvAt > start && end > csvAt, 'provenance block not found in dev-fresh.sh');
  const block = script.slice(start, end);
  assert.match(block, /\$\{KEY_SETUP_EXTERNAL_KEYS\[\*\]:-\}/);

  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const probe = `set -u\n${block}\nprintf '%s' "$KEY_SETUP_EXTERNAL_KEYS_CSV"`;
  const keyless = await run('bash', ['-c', probe], { env: { PATH: process.env.PATH } });
  assert.equal(keyless.stdout, '');
  const keyed = await run('bash', ['-c', probe], {
    env: { PATH: process.env.PATH, FIRMS_MAP_KEY: 'x', TOMTOM_API_KEY: 'y' },
  });
  assert.equal(keyed.stdout, 'FIRMS_MAP_KEY,TOMTOM_API_KEY');
});
