import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  PLATFORM_FILES,
  checkPlatformContracts,
  evaluatePlatformContracts,
  formatPlatformReport,
} from './check-platform-contracts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function platformFiles() {
  return Object.fromEntries(
    PLATFORM_FILES.map((file) => [
      file,
      readFileSync(path.join(ROOT, file), 'utf8'),
    ]),
  );
}

function mutate(file, find, replace) {
  const files = platformFiles();
  const before = files[file];
  assert.ok(before.includes(find), `${file} no longer contains ${find}`);
  files[file] = before.replace(find, replace);
  return files;
}

function failed(result, id) {
  return result.checks.find((entry) => entry.id === id && !entry.ok);
}

test('the repository satisfies the cross-platform release contract', () => {
  const result = checkPlatformContracts();
  assert.equal(result.ok, true, formatPlatformReport(result));
  assert.equal(
    result.checks.every((entry) => entry.ok),
    true,
  );
});

test('a renamed update tag is caught', () => {
  const files = mutate(
    'src/updates/updateChannel.js',
    "tag: 'ios-latest'",
    "tag: 'ios-staging'",
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'channels.tags'));
});

test('a renamed release asset is caught', () => {
  const files = mutate(
    'scripts/verify-published-assets.mjs',
    "assetName: 'gods-eye-view.ipa'",
    "assetName: 'gods-eye-view-new.ipa'",
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'channels.assets'));
});

test('a gate that stops taking the APK name from the updater is caught', () => {
  const files = mutate(
    'scripts/verify-published-assets.mjs',
    'assetName: APK_ASSET_NAME,',
    "assetName: 'gods-eye-view.apk',",
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'channels.assets'));
});

test('a gate that stops reading the installer from the feed is caught', () => {
  const files = mutate(
    'scripts/verify-published-assets.mjs',
    'feed?.path || feed?.files?.[0]?.url',
    "'gods-eye-view-windows-setup.exe'",
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'channels.assets'));
});

test('an Android application id drift is caught', () => {
  const files = mutate(
    'android/app/build.gradle',
    "applicationId 'com.godseye.view'",
    "applicationId 'com.godseye.preview'",
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'bundle.android'));
});

test('an iOS bundle id drift is caught', () => {
  const files = mutate(
    'ios/xtool.yml',
    'bundleID: com.godseye.view',
    'bundleID: com.godseye.preview',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'bundle.ios'));
});

test('an iOS keyless port drift is caught', () => {
  const files = mutate(
    'ios/GodsEyeView/LocalServer.swift',
    'static let port: UInt16 = 47821',
    'static let port: UInt16 = 47822',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'ios.keyless-api'));
});

test('a page shim that stops recognising the iOS origin is caught', () => {
  const files = mutate(
    'src/data/inAppApi.js',
    "const IOS_SHELL_PORT = '47821'",
    "const IOS_SHELL_PORT = '47822'",
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'ios.keyless-api'));
});

test('a publisher that no longer runs from main is caught', () => {
  const files = mutate(
    '.github/workflows/android-apk.yml',
    'branches: [android-shell, main]',
    'branches: [android-shell]',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'publish.android.main'));
});

test('a publisher that ignores shared web changes is caught', () => {
  const files = mutate(
    '.github/workflows/windows-installer.yml',
    "      - 'src/**'\n",
    '',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'publish.windows.paths'));
});

test('an Android version clock drift is caught', () => {
  const files = mutate(
    'android/app/build.gradle',
    "java.time.Instant.parse('2026-01-01T00:00:00Z')",
    "java.time.Instant.parse('2026-01-02T00:00:00Z')",
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'android.version'));
});

test('a workflow that trusts AGP metadata again is caught', () => {
  const files = platformFiles();
  files['.github/workflows/android-apk.yml'] += '\n# output-metadata.json\n';
  assert.ok(failed(evaluatePlatformContracts(files), 'android.version'));
});

test('a publisher that stops comparing versionCodes is caught', () => {
  const files = mutate(
    '.github/workflows/android-apk.yml',
    'does not rise above the published',
    'differs from the published',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'android.version'));
});

test('an APK reader that stops refusing a malformed package line is caught', () => {
  const files = mutate(
    'scripts/apk-badging.mjs',
    'if (!Number.isSafeInteger(Number(versionCode))) {',
    'if (false) {',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'android.version'));
});

test('an iOS marketing version drift is caught', () => {
  const files = mutate(
    'ios/project.yml',
    "MARKETING_VERSION: '1.0'",
    "MARKETING_VERSION: '1.1'",
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'ios.version'));
});

test('an iOS build named by run number is caught', () => {
  const files = mutate(
    '.github/workflows/ios-app.yml',
    'GEV_VERSION_NAME=$(node scripts/build-clock.mjs --version)',
    'GEV_VERSION_NAME=1.0.${{ github.run_number }}',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'ios.version'));
});

test('an iOS clock that moves its epoch is caught', () => {
  const files = mutate(
    'scripts/build-clock.mjs',
    'export const BUILD_CLOCK_EPOCH = Date.UTC(2026, 0, 1);',
    'export const BUILD_CLOCK_EPOCH = Date.UTC(2025, 0, 1);',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'ios.version'));
});

test('a version scheme that drops the day field is caught', () => {
  const files = mutate(
    'desktop/buildVersion.mjs',
    'return `1.${days}.${minutes}`;',
    'return `1.0.${minutes}`;',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'desktop.version'));
});

test('a workflow that picks its own desktop version is caught', () => {
  const files = mutate(
    '.github/workflows/windows-installer.yml',
    "$versionFile = 'desktop/release/version.txt'",
    "$versionFile = 'desktop/release/version.txt'\n          $env:GEV_DESKTOP_VERSION = '1.0.${{ github.run_number }}'",
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'desktop.version'));
});

test('a release that stops reading the stamped version is caught', () => {
  const files = mutate(
    '.github/workflows/windows-installer.yml',
    '$version = (Get-Content $versionFile -Raw).Trim()',
    "$version = '1.0.0'",
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'desktop.version'));
});

test('a build clock that moves its epoch is caught', () => {
  const files = mutate(
    'desktop/buildVersion.mjs',
    'export const DESKTOP_VERSION_EPOCH = Date.UTC(2026, 0, 1);',
    'export const DESKTOP_VERSION_EPOCH = Date.UTC(2025, 0, 1);',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'desktop.version'));
});

test('an installer that stops stamping the clock version is caught', () => {
  const files = mutate(
    'desktop/build-installer.mjs',
    '`--config.extraMetadata.version=${version}`',
    '`--config.productName=Gods Eye View`',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'desktop.version'));
});

test('dropping an Android signature scheme is caught', () => {
  const files = platformFiles();
  files['android/app/build.gradle'] = files[
    'android/app/build.gradle'
  ].replaceAll('enableV3Signing true', 'enableV3Signing false');
  assert.ok(failed(evaluatePlatformContracts(files), 'android.signing'));
});

test('dropping the iOS signature verification is caught', () => {
  const files = mutate(
    '.github/workflows/ios-app.yml',
    'codesign --verify --deep --strict',
    'codesign --verify',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'ios.signing'));
});

test('a release that steals the latest slot is caught', () => {
  const files = mutate(
    '.github/workflows/windows-installer.yml',
    'make_latest=false',
    'make_latest=true',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'release.latest-owner'));
});

test('a gate that stops keeping its report is caught', () => {
  const files = mutate(
    '.github/workflows/published-assets.yml',
    '--json published-assets.json',
    '',
  );
  assert.ok(failed(evaluatePlatformContracts(files), 'release.gate'));
});

test('a payload that stops rejecting credential files is caught', () => {
  const files = mutate(
    'desktop/prepare-payload.mjs',
    'CREDENTIAL_PATHS',
    'ALLOWED_PATHS',
  );
  assert.ok(
    failed(evaluatePlatformContracts(files), 'security.credential-files'),
  );
});
