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
import { KEY_SETUP_KEYS, knownKeySetupEnvVars } from '../keySetupCore.mjs';
import { CREDENTIALS } from '../../scripts/setup-doctor.mjs';
import { SECRET_ENV_NAMES } from '../secretEnv.mjs';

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

// A throwaway root a launcher can start from: the script, the dotenv reader,
// the CCTV files dev-fresh refuses to start without, Vite, and stubs for
// `pkill` and `lsof`. The caller adds `security` and `npm`.
async function makeLauncherRoot(script) {
  const root = await makeFixtureRoot('gev-launch-');
  try {
    await fs.mkdir(path.join(root, 'bin'));
    await fs.mkdir(path.join(root, 'scripts'));
    for (const name of [script, 'read-dotenv-value.mjs', 'project-root.mjs']) {
      await fs.copyFile(new URL(`../../scripts/${name}`, import.meta.url), path.join(root, 'scripts', name));
    }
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
    for (const command of ['pkill', 'lsof']) {
      await fs.writeFile(path.join(root, 'bin', command), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    }
    return root;
  } catch (error) {
    await fs.rm(root, { recursive: true, force: true });
    throw error;
  }
}

// Run a launcher end to end in a throwaway root, stubbing only the programs
// outside the repo: Keychain answers every lookup and logs it, and `npm`
// records the environment the dev server would have started with.
async function launchWithRetiredCredentialsStored(script, mode) {
  const root = await makeLauncherRoot(script);
  try {
    await fs.writeFile(path.join(root, '.env'), 'OPENSKY_USERNAME=retired-user-from-dotenv\n');
    await fs.writeFile(path.join(root, '.env.local'), [
      'OPENSKY_PASSWORD=retired-password-from-dotenv',
      'OPENSKY_CLIENT_ID=client-id-from-dotenv',
      '',
    ].join('\n'));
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

// Provider Settings shows a key exported in the shell as managed outside the
// panel only if dev-fresh.sh recorded it, so the launcher's list has to cover
// every key the panel offers, including ones added later.
bashTest('dev-fresh records every Provider Settings key exported by the shell', async () => {
  const script = await fs.readFile(new URL('../../scripts/dev-fresh.sh', import.meta.url), 'utf8');
  const start = script.indexOf('KEY_SETUP_EXTERNAL_KEYS=()');
  const csvAt = script.indexOf('KEY_SETUP_EXTERNAL_KEYS_CSV=');
  const block = script.slice(start, script.indexOf('\n', csvAt));
  const offered = [...knownKeySetupEnvVars()];
  const exported = Object.fromEntries(offered.map((name) => [name, 'exported-in-the-shell']));
  const { stdout } = await promisify(execFile)(
    'bash',
    ['-c', `set -u\n${block}\nprintf '%s' "$KEY_SETUP_EXTERNAL_KEYS_CSV"`],
    { env: { PATH: process.env.PATH, ...exported } },
  );
  const recorded = new Set(stdout.split(',').filter(Boolean));
  assert.deepEqual(
    offered.filter((name) => !recorded.has(name)),
    [],
    'Provider Settings keys that dev-fresh.sh does not record when the shell exports them',
  );
  assert.deepEqual([...recorded].sort(), [...offered].sort());
});

// Start dev-fresh.sh with `exported` in its parent shell and `dotenvLocal` in
// .env.local, then answer as the dev server would. `npm` is a stub that loads
// the real standalone config (key-setup.js records the launcher and the boot
// environment on import, before any dotenv file is applied), applies the
// dotenv files with the real applyEnvFiles, and asks the real Provider
// Settings endpoint for its status. Returns the status rows and which of
// `names` are non-empty in the server's environment after the dotenv files.
async function providerStatusUnderDevFresh({ exported, dotenvLocal, names }) {
  const root = await makeLauncherRoot('dev-fresh.sh');
  try {
    await fs.writeFile(path.join(root, '.env.local'), dotenvLocal);
    await fs.writeFile(path.join(root, 'bin', 'security'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await fs.writeFile(path.join(root, 'bin', 'npm'), `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const { Readable } = require('node:stream');
const { pathToFileURL } = require('node:url');
(async () => {
  const config = await import(pathToFileURL(process.env.LAUNCH_TEST_CONFIG).href);
  const { keySetupEndpoint } = await import(pathToFileURL(process.env.LAUNCH_TEST_KEY_SETUP).href);
  const { loadEnv } = await import('vite');
  config.applyEnvFiles(() => loadEnv('development', process.cwd(), ''));
  const filled = process.env.LAUNCH_TEST_NAMES.split(',').filter((name) => (process.env[name] ?? '') !== '');
  const routes = new Map();
  keySetupEndpoint({ sourceRoot: process.cwd() }).configureServer({
    middlewares: { use: (route, handler) => routes.set(route, handler) },
    restart: async () => {},
  });
  const req = Object.assign(Readable.from([]), {
    method: 'GET',
    url: '/',
    headers: { host: 'localhost:4173', origin: 'http://localhost:4173', 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' },
  });
  const res = {
    statusCode: 200,
    setHeader() {},
    end(body = '') {
      writeFileSync(process.env.LAUNCH_TEST_CAPTURE, JSON.stringify({ status: this.statusCode, body: String(body), filled }));
      process.exit(0);
    },
  };
  await routes.get('/api/setup/status')(req, res);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`, { mode: 0o755 });
    const capture = path.join(root, 'capture.json');
    await promisify(execFile)('bash', [path.join(root, 'scripts', 'dev-fresh.sh')], {
      cwd: os.tmpdir(),
      env: {
        PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
        LAUNCH_TEST_CAPTURE: capture,
        LAUNCH_TEST_CONFIG: fileURLToPath(new URL('../../server/standalone/vite.config.js', import.meta.url)),
        LAUNCH_TEST_KEY_SETUP: fileURLToPath(new URL('../../server/standalone/key-setup.js', import.meta.url)),
        LAUNCH_TEST_NAMES: names.join(','),
        ...exported,
      },
      timeout: 60_000,
    });
    const { status, body, filled } = JSON.parse(await fs.readFile(capture, 'utf8'));
    assert.equal(status, 200, body);
    return { keys: JSON.parse(body).keys, filled };
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

// The case from review: under dev-fresh, a key exported in the shell with the
// same value in .env.local must show as external (read-only), and a key that
// is only in .env.local as the panel's own. Every row the panel shows (hidden
// entries have no row and cannot be saved from it).
bashTest('Provider Settings, started by dev-fresh, tells shell-exported keys from .env.local ones', async () => {
  const offered = [...knownKeySetupEnvVars()];
  // Every secret is in .env.local; the panel's rows cover the registry's keys.
  const secrets = [...SECRET_ENV_NAMES];
  const values = Object.fromEntries(secrets.map((name) => [name, `fixture-${name.toLowerCase()}`]));
  const dotenvLocal = secrets.map((name) => `${name}=${values[name]}\n`).join('');
  const shown = KEY_SETUP_KEYS.filter((entry) => !entry.hidden).flatMap((entry) => entry.envVars).sort();
  const covered = (keys) => keys.flatMap((key) => key.envVars).sort();
  const entriesNot = (keys, managed) =>
    keys.filter((key) => key.managed !== managed).map((key) => `${key.id} (${key.envVars.join(', ')}): ${key.managed}`);

  const missing = (filled) => secrets.filter((name) => !filled.includes(name));

  const exported = await providerStatusUnderDevFresh({ exported: values, dotenvLocal, names: offered });
  assert.deepEqual(covered(exported.keys), shown);
  assert.deepEqual(entriesNot(exported.keys, 'external'), [], 'exported in the shell, same value in .env.local');

  const fileOnly = await providerStatusUnderDevFresh({ exported: {}, dotenvLocal, names: offered });
  assert.deepEqual(covered(fileOnly.keys), shown);
  assert.deepEqual(entriesNot(fileOnly.keys, 'file'), [], 'only in .env.local');

  // An empty export in the shell must not hide the .env.local value, for any
  // secret, including ones with no row (so check the server's environment).
  const blank = Object.fromEntries(secrets.map((name) => [name, '']));
  const emptyExport = await providerStatusUnderDevFresh({ exported: blank, dotenvLocal, names: secrets });
  assert.deepEqual(missing(emptyExport.filled), [], 'exported empty in the shell, value in .env.local');
  assert.deepEqual(covered(emptyExport.keys), shown);
  assert.deepEqual(entriesNot(emptyExport.keys, 'file'), [], 'exported empty in the shell, value in .env.local');
});

// The setup doctor reports a key as configured from the macOS Keychain and then
// sends you to dev-fresh.sh, so every Keychain entry it accepts must be one the
// launcher reads. Launch k answers only the k-th entry of every key, so the
// launcher has to try each name in turn to find it.
bashTest('dev-fresh reads every Keychain entry the setup doctor accepts', async () => {
  const withKeychain = CREDENTIALS.filter((spec) => spec.keychain.length > 0);
  const rounds = Math.max(...withKeychain.map((spec) => spec.keychain.length));
  const missed = [];
  for (let k = 0; k < rounds; k += 1) {
    const answered = withKeychain.filter((spec) => spec.keychain[k]);
    const root = await makeLauncherRoot('dev-fresh.sh');
    try {
      await fs.writeFile(path.join(root, 'bin', 'security'), `#!/bin/sh
service=; account=
while [ $# -gt 0 ]; do
  case "$1" in -s) service="$2"; shift ;; -a) account="$2"; shift ;; esac
  shift
done
case ",$LAUNCH_TEST_KEYCHAIN_ANSWERS," in
  *",$service/$account,"*) printf 'keychain-%s-%s' "$service" "$account" ;;
  *) exit 44 ;;
esac
`, { mode: 0o755 });
      await fs.writeFile(path.join(root, 'bin', 'npm'), `#!/usr/bin/env node
require('node:fs').writeFileSync(process.env.LAUNCH_TEST_CAPTURE, JSON.stringify(process.env));
`, { mode: 0o755 });
      const capture = path.join(root, 'capture.json');
      await promisify(execFile)('bash', [path.join(root, 'scripts', 'dev-fresh.sh')], {
        cwd: os.tmpdir(),
        env: {
          PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
          LAUNCH_TEST_CAPTURE: capture,
          LAUNCH_TEST_KEYCHAIN_ANSWERS: answered.map((spec) => spec.keychain[k].join('/')).join(','),
          OPENSKY_AUTH_MODE: 'oauth',
        },
        timeout: 30_000,
      });
      const env = JSON.parse(await fs.readFile(capture, 'utf8'));
      for (const spec of answered) {
        const [service, account] = spec.keychain[k];
        if (env[spec.name] !== `keychain-${service}-${account}`) missed.push(`${spec.name} from ${service}/${account}`);
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
  assert.deepEqual(missed, [], 'Keychain entries the doctor accepts but dev-fresh.sh does not read');
});

// dev-secure.sh reads the Google key and the OpenSky settings and credentials
// itself before Vite starts, so it must look in .env.local and .env as
// dev-fresh does: with no Keychain (Linux) and nothing exported it refused to
// start, and the values it passed on (empty ones too) hid the dotenv ones.
bashTest('dev-secure takes its keys and OpenSky settings from .env.local and .env', async () => {
  const root = await makeLauncherRoot('dev-secure.sh');
  try {
    await fs.writeFile(path.join(root, '.env'), 'OPENSKY_AUTH_MODE=auto\n');
    await fs.writeFile(path.join(root, '.env.local'), [
      'GOOGLE_MAPS_API_KEY=google-from-dotenv',
      'OPENSKY_CLIENT_ID=client-id-from-dotenv',
      'OPENSKY_CLIENT_SECRET=client-secret-from-dotenv',
      '',
    ].join('\n'));
    await fs.writeFile(path.join(root, 'bin', 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 });
    await fs.writeFile(path.join(root, 'bin', 'npm'), `#!/usr/bin/env node
require('node:fs').writeFileSync(process.env.LAUNCH_TEST_CAPTURE, JSON.stringify(process.env));
`, { mode: 0o755 });
    const capture = path.join(root, 'capture.json');
    await promisify(execFile)('bash', [path.join(root, 'scripts', 'dev-secure.sh')], {
      cwd: os.tmpdir(),
      env: {
        PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
        LAUNCH_TEST_CAPTURE: capture,
        // Exported empty in the shell: must not hide the .env.local value.
        OPENSKY_CLIENT_SECRET: '',
      },
      timeout: 30_000,
    });
    const env = JSON.parse(await fs.readFile(capture, 'utf8'));
    assert.equal(env.GOOGLE_MAPS_API_KEY, 'google-from-dotenv');
    assert.equal(env.OPENSKY_AUTH_MODE, 'auto');
    assert.equal(env.OPENSKY_CLIENT_ID, 'client-id-from-dotenv');
    assert.equal(env.OPENSKY_CLIENT_SECRET, 'client-secret-from-dotenv');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
