import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildCapabilitySummary,
  CREDENTIALS,
  classifyNodeVersion,
  formatSetupReport,
  hasRequiredDependencies,
  isConfiguredValue,
  npmProcessSpec,
  readDoctorDotenvSource,
  readDoctorDotenvValue,
  secretsInSettingsFile,
  secretsUnusedUnderPinokio,
  secretsFileOpenMode,
  resolveOpenSkyAuthMode,
  resolveOpenSkyCredentialsFile,
  resolveCredential,
} from '../../scripts/setup-doctor.mjs';
import { KEY_SETUP_KEYS, knownKeySetupEnvVars } from '../keySetupCore.mjs';
import { SECRET_ENV_NAMES } from '../secretEnv.mjs';

const credential = (name) => CREDENTIALS.find((spec) => spec.name === name);

test('doctor distinguishes supported, usable EOL, and unsupported Node versions', () => {
  assert.equal(classifyNodeVersion('24.14.0').level, 'ok');
  assert.equal(classifyNodeVersion('26.1.0').level, 'warn');
  assert.equal(classifyNodeVersion('25.6.1').level, 'warn');
  assert.match(classifyNodeVersion('25.6.1').summary, /usable but EOL/);
  assert.equal(classifyNodeVersion('22.0.0').level, 'error');
  // A FUTURE Node is a warning, never an install-bricking refusal: the
  // no-terminal user it would stop cannot act on "install Node 24".
  assert.equal(classifyNodeVersion('27.0.0').level, 'warn');
  assert.match(
    classifyNodeVersion('27.0.0').summary,
    /newer than this release has verified/,
  );
});

test('doctor rejects an empty node_modules and requires every direct package', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gev-doctor-deps-'));
  try {
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        dependencies: { vite: '1.0.0' },
        devDependencies: { '@scope/tool': '1.0.0' },
      }),
    );
    mkdirSync(path.join(root, 'node_modules'));
    assert.equal(hasRequiredDependencies(root), false);

    for (const packagePath of ['vite', '@scope/tool']) {
      const directory = path.join(
        root,
        'node_modules',
        ...packagePath.split('/'),
      );
      mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(directory, 'package.json'), '{}');
    }
    assert.equal(hasRequiredDependencies(root), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('placeholder values are never counted as configured credentials', () => {
  assert.equal(isConfiguredValue(''), false);
  assert.equal(isConfiguredValue('your_google_maps_api_key_here'), false);
  assert.equal(isConfiguredValue('replace_me'), false);
  assert.equal(isConfiguredValue('configured-value'), true);
});

test('doctor selects a Windows-safe npm process without changing Unix behavior', () => {
  // Windows passes no argument array with shell: true (Node DEP0190).
  assert.deepEqual(npmProcessSpec(['ci'], 'win32'), {
    command: 'npm.cmd ci',
    args: [],
    shell: true,
  });
  assert.deepEqual(npmProcessSpec(['--version'], 'darwin'), {
    command: 'npm',
    args: ['--version'],
    shell: false,
  });
  assert.deepEqual(npmProcessSpec(['ci'], 'linux'), {
    command: 'npm',
    args: ['ci'],
    shell: false,
  });
});

test('doctor recognizes every OpenSky OAuth keychain alias used by dev-fresh', () => {
  assert.deepEqual(credential('OPENSKY_CLIENT_ID').keychain, [
    ['opensky-network', 'client_id'],
    ['opensky-network', 'client-id'],
    ['opensky-network', 'client'],
    ['opensky-network', 'api-key'],
    ['opensky', 'client_id'],
    ['opensky', 'client-id'],
    ['opensky', 'client'],
    ['opensky', 'api-key'],
  ]);
  assert.deepEqual(credential('OPENSKY_CLIENT_SECRET').keychain, [
    ['opensky-network', 'client_secret'],
    ['opensky-network', 'client-secret'],
    ['opensky-network', 'secret'],
    ['opensky', 'client_secret'],
    ['opensky', 'client-secret'],
    ['opensky', 'secret'],
  ]);
});

test('Pinokio-scoped diagnosis ignores Keychain items its start path does not import', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gev-pinokio-doctor-'));
  try {
    const spec = credential('OPENAI_API_KEY');
    const keychainLookup = () => true;
    assert.deepEqual(
      resolveCredential(spec, {
        environment: {},
        rootDir: root,
        keychainLookup,
      }),
      { configured: true, source: 'macOS Keychain' },
    );
    assert.deepEqual(
      resolveCredential(spec, {
        includeKeychain: false,
        environment: {},
        rootDir: root,
        keychainLookup,
      }),
      { configured: false, source: null },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Pinokio-scoped diagnosis does not count dotenv values shadowed by blank app fields', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gev-pinokio-doctor-env-'));
  try {
    const spec = credential('GOOGLE_MAPS_API_KEY');
    writeFileSync(
      path.join(root, '.env.local'),
      'GOOGLE_MAPS_API_KEY=dotenv-only\n',
    );
    assert.deepEqual(
      resolveCredential(spec, {
        environment: { GOOGLE_MAPS_API_KEY: '' },
        rootDir: root,
        keychainLookup: () => false,
      }),
      { configured: true, source: '.env.local' },
    );
    assert.deepEqual(
      resolveCredential(spec, {
        authoritativeEnvironment: true,
        environment: { GOOGLE_MAPS_API_KEY: '' },
        rootDir: root,
        keychainLookup: () => false,
      }),
      { configured: false, source: null },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor reads the dotenv ladder without requiring Vite to be installed', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gev-doctor-'));
  try {
    writeFileSync(path.join(root, '.env'), 'GEV_TEST_KEY=base\n');
    writeFileSync(path.join(root, '.env.local'), 'GEV_TEST_KEY=local\n');
    writeFileSync(
      path.join(root, '.env.development.local'),
      'GEV_TEST_KEY=mode-local\n',
    );
    assert.equal(readDoctorDotenvValue('GEV_TEST_KEY', root), 'mode-local');
    assert.equal(readDoctorDotenvValue('not valid', root), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor resolves OpenSky auth mode with launcher-compatible precedence', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gev-doctor-opensky-mode-'));
  try {
    writeFileSync(path.join(root, '.env'), 'OPENSKY_AUTH_MODE=anon\n');
    assert.equal(
      resolveOpenSkyAuthMode({ environment: {}, rootDir: root }),
      'anon',
    );
    assert.equal(
      resolveOpenSkyAuthMode({
        environment: { OPENSKY_AUTH_MODE: 'oauth' },
        rootDir: root,
      }),
      'oauth',
    );
    assert.equal(
      resolveOpenSkyAuthMode({
        environment: { OPENSKY_AUTH_MODE: '' },
        rootDir: root,
      }),
      'anon',
    );
    assert.equal(
      resolveOpenSkyAuthMode({
        environment: { OPENSKY_AUTH_MODE: 'invalid' },
        rootDir: root,
      }),
      'oauth',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor reports keyless anonymous OpenSky access for explicit anon mode', () => {
  const credentials = {
    OPENSKY_CLIENT_ID: { configured: true },
    OPENSKY_CLIENT_SECRET: { configured: true },
  };
  assert.equal(
    buildCapabilitySummary(credentials, { openSkyAuthMode: 'anon' }).flights,
    'OpenSky keyless anonymous access (rate-limited)',
  );
});

test('doctor retains OAuth capability wording for a complete client pair', () => {
  const credentials = {
    OPENSKY_CLIENT_ID: { configured: true },
    OPENSKY_CLIENT_SECRET: { configured: true },
  };
  assert.equal(
    buildCapabilitySummary(credentials, { openSkyAuthMode: 'oauth' }).flights,
    'OpenSky OAuth credentials present (runtime mode and validity not verified)',
  );
});

test('doctor reports retired Basic mode as anonymous, whatever OAuth credentials exist', () => {
  const oauthCredentials = {
    OPENSKY_CLIENT_ID: { configured: true },
    OPENSKY_CLIENT_SECRET: { configured: true },
  };
  for (const credentials of [{}, oauthCredentials]) {
    assert.equal(
      buildCapabilitySummary(credentials, { openSkyAuthMode: 'basic' }).flights,
      'OpenSky Basic mode selected: OpenSky retired username/password sign-in, so flights load anonymously (rate-limited)',
    );
  }
});

test('doctor reports auto mode without assuming its eventual credential choice', () => {
  const oauthCredentials = {
    OPENSKY_CLIENT_ID: { configured: true },
    OPENSKY_CLIENT_SECRET: { configured: true },
  };
  for (const credentials of [{}, oauthCredentials]) {
    assert.equal(
      buildCapabilitySummary(credentials, { openSkyAuthMode: 'auto' }).flights,
      'OpenSky auto mode selected (runtime credential choice and validity not verified)',
    );
  }
});

test('doctor describes the credential ladder without exposing values', () => {
  const credentials = {
    GOOGLE_MAPS_API_KEY: { configured: false },
    GOOGLE_MAPS_SERVER_API_KEY: { configured: false },
    CESIUM_ION_TOKEN: { configured: true, source: 'environment' },
    OPENAI_API_KEY: { configured: true, source: 'dotenv files' },
    AISSTREAM_API_KEY: { configured: false },
    FIRMS_MAP_KEY: { configured: false },
    TOMTOM_API_KEY: { configured: false },
    OPENSKY_CLIENT_ID: { configured: false },
    OPENSKY_CLIENT_SECRET: { configured: false },
    LL2_API_TOKEN: { configured: true, source: 'environment' },
    MAPILLARY_CLIENT_TOKEN: { configured: false },
  };
  const capabilities = buildCapabilitySummary(credentials);
  assert.match(
    capabilities.map,
    /Google Photorealistic 3D Tiles through Cesium ion/,
  );
  assert.match(capabilities.map, /Bing and world-terrain stacks/);
  assert.equal(capabilities.voice, 'available');
  assert.equal(
    buildCapabilitySummary({
      ...credentials,
      OPENAI_API_KEY: { configured: false },
    }).voice,
    'off until an OpenAI key is added, or a Codex ChatGPT sign-in is selected in Provider Settings (experimental)',
  );
  assert.match(capabilities.missions, /token allowance/);
  assert.equal(
    capabilities.flights,
    'OpenSky keyless anonymous access (rate-limited)',
  );

  const report = formatSetupReport({
    ready: true,
    node: { version: '25.6.1', level: 'warn', summary: 'usable but EOL' },
    npm: { available: true, version: '11.0.0' },
    dependenciesInstalled: true,
    credentials,
    capabilities,
  });
  assert.doesNotMatch(report, /configured-value/);
  assert.match(report, /Cesium ion \(environment\)/);
  assert.match(report, /Launch Library 2 \(environment\)/);

  const pinokioReport = formatSetupReport(
    {
      ready: true,
      node: { version: '24.14.0', level: 'ok', summary: 'supported' },
      npm: { available: true, version: '11.0.0' },
      dependenciesInstalled: true,
      credentials,
      capabilities,
    },
    { readyMessage: 'Ready. Return to Pinokio and choose Start.' },
  );
  assert.match(pinokioReport, /Return to Pinokio and choose Start/);
  assert.doesNotMatch(pinokioReport, /npm run dev/);
});

test('doctor sends Keychain-backed reports to dev-fresh and describes OpenSky as presence only', () => {
  const credentials = Object.fromEntries(
    [
      'GOOGLE_MAPS_API_KEY',
      'GOOGLE_MAPS_SERVER_API_KEY',
      'CESIUM_ION_TOKEN',
      'OPENAI_API_KEY',
      'AISSTREAM_API_KEY',
      'FIRMS_MAP_KEY',
      'TOMTOM_API_KEY',
      'OPENSKY_CLIENT_ID',
      'OPENSKY_CLIENT_SECRET',
      'LL2_API_TOKEN',
      'MAPILLARY_CLIENT_TOKEN',
    ].map((name) => [name, { configured: false }]),
  );
  credentials.GOOGLE_MAPS_API_KEY = {
    configured: true,
    source: 'macOS Keychain',
  };
  credentials.OPENSKY_CLIENT_ID = { configured: true, source: 'environment' };
  credentials.OPENSKY_CLIENT_SECRET = {
    configured: true,
    source: 'environment',
  };
  const capabilities = buildCapabilitySummary(credentials);
  const output = formatSetupReport({
    ready: true,
    node: { level: 'ok', version: '24.14.0', summary: 'supported' },
    npm: { available: true, version: '11.0.0' },
    dependenciesInstalled: true,
    capabilities,
    credentials,
  });
  assert.match(output, /Run \.\/scripts\/dev-fresh\.sh/);
  assert.doesNotMatch(output, /Run npm run dev/);
  assert.match(capabilities.flights, /credentials present/);
  assert.match(capabilities.flights, /runtime mode and validity not verified/);
  assert.doesNotMatch(capabilities.flights, /polling/);
});

test('doctor never calls a dependency-missing setup ready', () => {
  const credentials = Object.fromEntries(
    [
      'GOOGLE_MAPS_API_KEY',
      'GOOGLE_MAPS_SERVER_API_KEY',
      'CESIUM_ION_TOKEN',
      'OPENAI_API_KEY',
      'AISSTREAM_API_KEY',
      'FIRMS_MAP_KEY',
      'TOMTOM_API_KEY',
      'OPENSKY_CLIENT_ID',
      'OPENSKY_CLIENT_SECRET',
      'LL2_API_TOKEN',
      'MAPILLARY_CLIENT_TOKEN',
    ].map((name) => [name, { configured: false }]),
  );
  const output = formatSetupReport({
    ready: false,
    node: { level: 'ok', version: '24.14.0', summary: 'supported' },
    npm: { available: true, version: '11.0.0' },
    dependenciesInstalled: false,
    capabilities: buildCapabilitySummary(credentials),
    credentials,
  });
  assert.match(output, /dependencies missing; run npm install/);
  assert.match(output, /Setup needs attention/);
  assert.doesNotMatch(output, /Ready\. Run/);
});

test('doctor counts OPENSKY_CREDENTIALS_FILE as OAuth credentials, from the environment or .env', () => {
  assert.equal(
    buildCapabilitySummary({}, { openSkyCredentialsFile: true }).flights,
    'OpenSky OAuth credentials file set (OPENSKY_CREDENTIALS_FILE; file contents and validity not verified)',
  );
  assert.equal(
    buildCapabilitySummary({}, { openSkyCredentialsFile: false }).flights,
    'OpenSky keyless anonymous access (rate-limited)',
  );
  const root = mkdtempSync(path.join(tmpdir(), 'gev-doctor-opensky-file-'));
  try {
    assert.equal(
      resolveOpenSkyCredentialsFile({ environment: {}, rootDir: root }),
      false,
    );
    writeFileSync(
      path.join(root, '.env'),
      'OPENSKY_CREDENTIALS_FILE=~/Downloads/credentials.json\n',
    );
    assert.equal(
      resolveOpenSkyCredentialsFile({ environment: {}, rootDir: root }),
      true,
    );
    assert.equal(
      resolveOpenSkyCredentialsFile({
        authoritativeEnvironment: true,
        environment: { OPENSKY_CREDENTIALS_FILE: '' },
        rootDir: root,
      }),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor names the dotenv file a credential came from; the later file wins', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gev-doctor-source-'));
  const secrets = path.join(root, '.env.local');
  try {
    writeFileSync(path.join(root, '.env'), 'OPENAI_API_KEY=from-settings\nPORT=1\n');
    assert.deepEqual(readDoctorDotenvSource('OPENAI_API_KEY', root), { value: 'from-settings', file: '.env' });
    writeFileSync(secrets, 'OPENAI_API_KEY=from-secrets\n');
    assert.deepEqual(readDoctorDotenvSource('OPENAI_API_KEY', root), { value: 'from-secrets', file: '.env.local' });
    assert.deepEqual(readDoctorDotenvSource('NOT_SET', root), { value: '', file: null });
    assert.deepEqual(
      resolveCredential(credential('OPENAI_API_KEY'), { environment: {}, rootDir: root, keychainLookup: () => false }),
      { configured: true, source: '.env.local' },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor still diagnoses when the secrets file is unreadable to it', (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('needs a non-root POSIX account');
  const root = mkdtempSync(path.join(tmpdir(), 'gev-doctor-denied-'));
  const secrets = path.join(root, '.env.local');
  try {
    writeFileSync(path.join(root, '.env'), 'PORT=1\n');
    writeFileSync(secrets, 'OPENAI_API_KEY=hidden\n');
    chmodSync(secrets, 0o000);
    assert.deepEqual(readDoctorDotenvSource('OPENAI_API_KEY', root), { value: '', file: null });
    assert.equal(readDoctorDotenvValue('PORT', root), '1');
  } finally {
    chmodSync(secrets, 0o600);
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor lists secrets still in .env by name and warns without values', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gev-doctor-settings-'));
  try {
    assert.deepEqual(secretsInSettingsFile(root), []);
    writeFileSync(
      path.join(root, '.env'),
      'PORT=1\nOPENAI_API_KEY=sk-in-settings\n# TOMTOM_API_KEY=tt-old\n# FIRMS_MAP_KEY=\n',
    );
    const names = secretsInSettingsFile(root);
    assert.deepEqual(names, ['OPENAI_API_KEY', 'TOMTOM_API_KEY']);
    const base = {
      ready: true,
      node: { level: 'ok', version: '24.14.0', summary: 'supported' },
      npm: { available: true, version: '11.0.0' },
      dependenciesInstalled: true,
      credentials: Object.fromEntries(CREDENTIALS.map((spec) => [spec.name, { configured: false }])),
      capabilities: buildCapabilitySummary({}),
    };
    const warned = formatSetupReport({ ...base, secretsInSettings: names });
    assert.match(warned, /\[WARN\] \.env still holds secrets: OPENAI_API_KEY, TOMTOM_API_KEY/);
    assert.match(warned, /Move them: npm run env:init$/m);
    assert.doesNotMatch(warned, /sk-in-settings|tt-old/);
    assert.doesNotMatch(formatSetupReport({ ...base, secretsInSettings: [] }), /still holds secrets/);
    assert.doesNotMatch(formatSetupReport(base), /still holds secrets/);
    // A key cleared by a blank last line still holds its earlier value.
    writeFileSync(path.join(root, '.env'), 'PORT=1\nOPENAI_API_KEY=sk-old\nOPENAI_API_KEY=\n');
    assert.deepEqual(secretsInSettingsFile(root), ['OPENAI_API_KEY']);
    writeFileSync(path.join(root, '.env'), 'PORT=1\nOPENAI_API_KEY=\n# OPENAI_API_KEY=\n');
    assert.deepEqual(secretsInSettingsFile(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The doctor names the file each key came from; it has to know every key
// Provider Settings offers to do that.
test('the doctor reports every key Provider Settings offers, naming .env.local as its source', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gev-doctor-panel-keys-'));
  try {
    const offered = [...knownKeySetupEnvVars()];
    writeFileSync(path.join(root, '.env.local'), offered.map((name) => `${name}=fixture-value\n`).join(''));
    const specs = new Map(CREDENTIALS.map((spec) => [spec.name, spec]));
    assert.deepEqual(offered.filter((name) => !specs.has(name)), [], 'Provider Settings keys the doctor does not report');
    const credentials = Object.fromEntries(CREDENTIALS.map((spec) => [
      spec.name,
      resolveCredential(spec, { includeKeychain: false, environment: {}, rootDir: root }),
    ]));
    for (const name of offered) assert.deepEqual(credentials[name], { configured: true, source: '.env.local' }, name);
    const report = formatSetupReport({
      ready: true,
      node: { version: '24.14.0', level: 'ok', summary: 'supported' },
      npm: { available: true, version: '11.0.0' },
      dependenciesInstalled: true,
      credentials,
      capabilities: {},
    });
    for (const name of offered) {
      assert.ok(report.includes(`[OK] ${specs.get(name).label} (.env.local)`), name);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Under Pinokio, keys come only from pinokio/ENVIRONMENT, so the install report
// names every secret still kept in the checkout's dotenv files (names only):
// the ones Provider Settings has a row for go there, the rest into
// pinokio/ENVIRONMENT by hand. env:init would move them to a file Pinokio
// doesn't read either.
test('under Pinokio the report names keys the checkout dotenv files hold, and not env:init', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gev-doctor-pinokio-'));
  try {
    writeFileSync(path.join(root, '.env'), 'GITHUB_TOKEN=fixture-in-env\nPORT=4173\n');
    writeFileSync(path.join(root, '.env.local'), [
      ...SECRET_ENV_NAMES.filter((name) => name !== 'GITHUB_TOKEN').map((name) => `${name}=fixture-value`),
      'OPENAI_API_KEY=',
      '',
    ].join('\n'));
    const unused = secretsUnusedUnderPinokio(root);
    assert.deepEqual(unused, [...SECRET_ENV_NAMES].filter((name) => name !== 'OPENAI_API_KEY'));
    const base = {
      ready: true,
      node: { version: '24.14.0', level: 'ok', summary: 'supported' },
      npm: { available: true, version: '11.0.0' },
      dependenciesInstalled: true,
      credentials: Object.fromEntries(CREDENTIALS.map((spec) => [spec.name, { configured: false }])),
      capabilities: {},
      secretsInSettings: ['GITHUB_TOKEN'],
    };
    const pinokio = formatSetupReport({ ...base, pinokioUnusedSecrets: unused });
    const panel = new Set(KEY_SETUP_KEYS.filter((entry) => !entry.hidden).flatMap((entry) => entry.envVars));
    const line = (prefix) => pinokio.split('\n').map((text) => text.trimStart()).find((text) => text.startsWith(prefix));
    assert.equal(line('[WARN] Pinokio reads keys only from pinokio/ENVIRONMENT'), `[WARN] Pinokio reads keys only from pinokio/ENVIRONMENT, not from this checkout's .env files, which hold: ${unused.join(', ')}`);
    assert.equal(line('Add in Provider Settings:'), `Add in Provider Settings: ${unused.filter((name) => panel.has(name)).join(', ')}`);
    assert.equal(line('Add to pinokio/ENVIRONMENT by hand'), `Add to pinokio/ENVIRONMENT by hand (SECTION 1 has a line for each): ${unused.filter((name) => !panel.has(name)).join(', ')}`);
    for (const name of ['GITHUB_TOKEN', 'TFL_APP_KEY', 'ONTARIO_511_API_KEY', 'OTTAWA_CAMERA_CERTIFICATE', 'GOOGLE_MAPS_SERVER_API_KEY']) {
      assert.doesNotMatch(line('Add in Provider Settings:'), new RegExp(`\\b${name}\\b`), name);
    }
    assert.doesNotMatch(pinokio, /env:init/);
    assert.doesNotMatch(pinokio, /fixture-/);
    assert.doesNotMatch(formatSetupReport({ ...base, pinokioUnusedSecrets: [] }), /WARN/);
    assert.match(formatSetupReport(base), /Move them: npm run env:init/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A keys file made by hand (or before env:init) keeps the mode it was given, so
// the doctor warns when other accounts can read it. POSIX only: on Windows the
// protection is an ACL, which a mode can't show.
test('the doctor warns when other accounts can read .env.local (macOS and Linux)', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gev-doctor-mode-'));
  try {
    const file = path.join(root, '.env.local');
    assert.equal(secretsFileOpenMode(root, 'linux'), null);
    writeFileSync(file, 'OPENAI_API_KEY=fixture-value\n');
    chmodSync(file, 0o644);
    if (process.platform !== 'win32') {
      assert.equal(secretsFileOpenMode(root, process.platform), 0o644);
      chmodSync(file, 0o640);
      assert.equal(secretsFileOpenMode(root, process.platform), 0o640);
      chmodSync(file, 0o600);
      assert.equal(secretsFileOpenMode(root, process.platform), null);
    }
    assert.equal(secretsFileOpenMode(root, 'win32'), null);
    const base = {
      ready: true,
      node: { version: '24.14.0', level: 'ok', summary: 'supported' },
      npm: { available: true, version: '11.0.0' },
      dependenciesInstalled: true,
      credentials: Object.fromEntries(CREDENTIALS.map((spec) => [spec.name, { configured: false }])),
      capabilities: {},
      secretsInSettings: [],
    };
    const report = formatSetupReport({ ...base, secretsFileOpenMode: 0o644 });
    assert.match(report, /\.env\.local can be read by other accounts on this computer \(mode 644\)/);
    assert.match(report, /chmod 600 \.env\.local/);
    assert.doesNotMatch(formatSetupReport({ ...base, secretsFileOpenMode: null }), /chmod/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
