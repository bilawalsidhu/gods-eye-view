#!/usr/bin/env node

// The three release shells share more than a web bundle: one bundle
// identifier per store, one artifact name per rolling release, one tag per
// update channel, and one set of source paths that must trigger a rebuild.
//
// Those values live in different languages — Gradle, XcodeGen, xtool, YAML,
// JavaScript — so a rename in one place can leave the others pointing at the
// previous artifact. The release page still looks fine; the phone refuses the
// update, or the updater looks for a file the release no longer carries.
//
// This check reads the declarations, not a build: it is fast enough for every
// CI run and catches drift before a publisher runs. `verify-published-assets`
// remains the post-publish proof over the bytes that were actually uploaded.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Every declaration the contract reads, relative to the repository root. */
export const PLATFORM_FILES = Object.freeze([
  'package.json',
  'desktop/package.json',
  'desktop/electron-builder.yml',
  'desktop/prepare-payload.mjs',
  'desktop/buildVersion.mjs',
  'desktop/build-installer.mjs',
  'android/app/build.gradle',
  'android/app/src/main/AndroidManifest.xml',
  'ios/project.yml',
  'ios/xtool.yml',
  'ios/Info.xtool.plist',
  'ios/GodsEyeView/Info.plist',
  'ios/GodsEyeView/LiveApi.swift',
  'ios/GodsEyeView/LocalServer.swift',
  'ios/Package.swift',
  'src/data/inAppApi.js',
  'src/standalone/layerSources.js',
  'scripts/install-latest-apk.mjs',
  'scripts/apk-badging.mjs',
  'scripts/prepare-ios-payload.mjs',
  'scripts/build-clock.mjs',
  'scripts/verify-published-assets.mjs',
  'src/updates/updateChannel.js',
  '.github/workflows/windows-installer.yml',
  '.github/workflows/android-apk.yml',
  '.github/workflows/ios-app.yml',
  '.github/workflows/published-assets.yml',
]);

/** The one bundle identifier the two mobile stores install and update. */
export const MOBILE_BUNDLE_ID = 'com.godseye.view';

/** The desktop app is deliberately a separate application id. */
export const DESKTOP_APP_ID = 'com.godseyeview.desktop';

/** Rolling release and asset names shared by publishers, updater and gate. */
export const RELEASE_CHANNELS = Object.freeze({
  android: Object.freeze({
    tag: 'apk-latest',
    asset: 'gods-eye-view.apk',
    workflow: '.github/workflows/android-apk.yml',
  }),
  ios: Object.freeze({
    tag: 'ios-latest',
    asset: 'gods-eye-view.ipa',
    workflow: '.github/workflows/ios-app.yml',
  }),
  windows: Object.freeze({
    tag: 'desktop-latest',
    asset: 'gods-eye-view-windows-setup.exe',
    workflow: '.github/workflows/windows-installer.yml',
  }),
});

/** Inputs every publisher must rebuild for: the bundle is the app. */
export const SHARED_RELEASE_PATHS = Object.freeze([
  'src/**',
  'public/**',
  'build/**',
  'server/**',
  'config/**',
  'index.html',
  'style.css',
  'vite.config.js',
  'package.json',
  'package-lock.json',
]);

const PLATFORM_RELEASE_PATHS = Object.freeze({
  windows: 'desktop/**',
  android: 'android/**',
  ios: 'ios/**',
});

function check(id, ok, detail) {
  return { id, ok: Boolean(ok), detail };
}

function textOf(files, file) {
  return String(files[file] ?? '');
}

function has(files, file, pattern) {
  return pattern.test(textOf(files, file));
}

function capture(files, file, pattern) {
  return pattern.exec(textOf(files, file))?.[1] ?? null;
}

function workflowBranches(text) {
  const block = /push:\s*\n\s*branches:\s*\[([^\]]+)\]/.exec(text)?.[1];
  return block
    ? block
        .split(',')
        .map((branch) => branch.trim())
        .filter(Boolean)
    : [];
}

function workflowPaths(text) {
  const block = /paths:\s*\n((?:\s*-\s*'[^']+'\s*\n?)+)/.exec(text)?.[1];
  return block
    ? [...block.matchAll(/-\s*'([^']+)'/g)].map((match) => match[1])
    : [];
}

function updateChannelTags(text) {
  return [...text.matchAll(/\btag:\s*'([^']+)'/g)].map((match) => match[1]);
}

function updateChannelAssets(text) {
  return [...text.matchAll(/\bassetMatch:\s*'([^']+)'/g)].map(
    (match) => match[1],
  );
}

function releaseGateTags(text) {
  return [...text.matchAll(/\btag:\s*'([^']+)'/g)].map((match) => match[1]);
}

function releaseGateAssets(text) {
  return [...text.matchAll(/\bassetName:\s*'([^']+)'/g)].map(
    (match) => match[1],
  );
}

function expectedTags() {
  return Object.values(RELEASE_CHANNELS).map((channel) => channel.tag);
}

function expectedAssets() {
  return Object.values(RELEASE_CHANNELS).map((channel) => channel.asset);
}

function sameMembers(actual, expected) {
  return (
    actual.length === expected.length &&
    expected.every((value) => actual.includes(value))
  );
}

function iosPlistString(text, key) {
  return new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(
    text,
  )?.[1];
}

/**
 * Evaluate the contract over a map of file path -> text.
 *
 * Pure so a test can mutate one declaration and prove the check notices,
 * without building a Gradle project or an Xcode workspace.
 *
 * @param {Record<string, string>} files
 * @returns {{ok: boolean, checks: Array<{id: string, ok: boolean, detail: string}>}}
 */
export function evaluatePlatformContracts(files) {
  const checks = [];
  const missing = PLATFORM_FILES.filter(
    (file) => typeof files[file] !== 'string',
  );
  checks.push(
    check(
      'files.present',
      missing.length === 0,
      missing.length
        ? `missing declarations: ${missing.join(', ')}`
        : `${PLATFORM_FILES.length} platform declarations are present`,
    ),
  );
  if (missing.length) return { ok: false, checks };

  const updateChannel = textOf(files, 'src/updates/updateChannel.js');
  const gate = textOf(files, 'scripts/verify-published-assets.mjs');

  const tags = updateChannelTags(updateChannel);
  const gateTags = releaseGateTags(gate);
  checks.push(
    check(
      'channels.tags',
      sameMembers(tags, expectedTags()) &&
        sameMembers(gateTags, expectedTags()),
      `updater ${tags.join(', ') || 'none'}; gate ${gateTags.join(', ') || 'none'}; expected ${expectedTags().join(', ')}`,
    ),
  );

  const assets = updateChannelAssets(updateChannel).filter(
    (asset) => asset !== 'setup',
  );
  // The gate takes its file names from the code that uses them: the APK name
  // is the updater's `APK_ASSET_NAME`, and the installer is whatever
  // `latest.yml` names, so neither can drift from the file the user actually
  // downloads. Only the IPA is still spelled out in the gate, and that is the
  // one name compared here.
  const gateAssets = releaseGateAssets(gate);
  const gateImportsApkName = /\bassetName:\s*APK_ASSET_NAME\b/.test(gate);
  // `feed?.path` is the feed's own name for the installer: the gate has to
  // consult it rather than fall back to a name of its own.
  const gateReadsInstallerFromFeed = /\bfeed\?\.path\b/.test(gate);
  checks.push(
    check(
      'channels.assets',
      sameMembers(
        Object.values(RELEASE_CHANNELS)
          .filter((channel) => channel.tag !== RELEASE_CHANNELS.windows.tag)
          .map((channel) => channel.asset),
        assets,
      ) &&
        sameMembers([RELEASE_CHANNELS.ios.asset], gateAssets) &&
        gateImportsApkName &&
        gateReadsInstallerFromFeed,
      `updater ${assets.join(', ') || 'none'}; gate declares ${gateAssets.join(', ') || 'none'}; APK name imported ${gateImportsApkName ? 'yes' : 'no'}; installer read from the feed ${gateReadsInstallerFromFeed ? 'yes' : 'no'}`,
    ),
  );

  const desktopBuilder = textOf(files, 'desktop/electron-builder.yml');
  const publisherAssetChecks = [
    ['.github/workflows/windows-installer.yml', RELEASE_CHANNELS.windows.asset],
    ['.github/workflows/android-apk.yml', RELEASE_CHANNELS.android.asset],
    ['.github/workflows/ios-app.yml', RELEASE_CHANNELS.ios.asset],
  ];
  checks.push(
    check(
      'channels.publishers',
      desktopBuilder.includes(
        `artifactName: ${RELEASE_CHANNELS.windows.asset}`,
      ) &&
        publisherAssetChecks.every(([workflow, asset]) =>
          textOf(files, workflow).includes(asset),
        ),
      'the Windows builder and all three workflows name the assets the gate verifies',
    ),
  );

  checks.push(
    check(
      'bundle.android',
      has(
        files,
        'android/app/build.gradle',
        new RegExp(`namespace\\s+'${MOBILE_BUNDLE_ID}'`),
      ) &&
        has(
          files,
          'android/app/build.gradle',
          new RegExp(`applicationId\\s+'${MOBILE_BUNDLE_ID}'`),
        ) &&
        textOf(files, 'scripts/install-latest-apk.mjs').includes(
          `APK_APPLICATION_ID = '${MOBILE_BUNDLE_ID}'`,
        ),
      `Gradle, the APK installer and the store identity all use ${MOBILE_BUNDLE_ID}`,
    ),
  );

  const iosProject = textOf(files, 'ios/project.yml');
  const iosXtool = textOf(files, 'ios/xtool.yml');
  const iosPlist = textOf(files, 'ios/Info.xtool.plist');
  const iosWorkflow = textOf(files, '.github/workflows/ios-app.yml');
  const iosIds = [
    iosProject.includes(`PRODUCT_BUNDLE_IDENTIFIER: ${MOBILE_BUNDLE_ID}`),
    iosXtool.includes(`bundleID: ${MOBILE_BUNDLE_ID}`),
    iosWorkflow.includes(`GEV_BUNDLE_ID: ${MOBILE_BUNDLE_ID}`),
  ];
  checks.push(
    check(
      'bundle.ios',
      iosIds.every(Boolean),
      `Project, xtool and CI all use ${MOBILE_BUNDLE_ID}`,
    ),
  );

  checks.push(
    check(
      'bundle.desktop',
      desktopBuilder.includes(`appId: ${DESKTOP_APP_ID}`),
      `the desktop shell keeps its own application id ${DESKTOP_APP_ID}`,
    ),
  );

  for (const [platform, channel] of Object.entries(RELEASE_CHANNELS)) {
    const workflow = textOf(files, channel.workflow);
    const branches = workflowBranches(workflow);
    checks.push(
      check(
        `publish.${platform}.main`,
        branches.includes('main') && workflow.includes('workflow_dispatch:'),
        `${channel.workflow} publishes from main and can be run by hand (${branches.join(', ')})`,
      ),
    );

    const declaredPaths = workflowPaths(workflow);
    const requiredPaths = [
      ...SHARED_RELEASE_PATHS,
      PLATFORM_RELEASE_PATHS[platform],
      ...(platform === 'ios' ? ['scripts/prepare-ios-payload.mjs'] : []),
    ];
    const missingPaths = requiredPaths.filter(
      (required) => !declaredPaths.includes(required),
    );
    checks.push(
      check(
        `publish.${platform}.paths`,
        missingPaths.length === 0,
        missingPaths.length
          ? `${channel.workflow} would not rebuild after: ${missingPaths.join(', ')}`
          : `${channel.workflow} watches every shared bundle input and its own shell`,
      ),
    );
  }

  const androidGradle = textOf(files, 'android/app/build.gradle');
  const androidWorkflow = textOf(files, '.github/workflows/android-apk.yml');
  checks.push(
    check(
      'android.version',
      androidGradle.includes(
        "java.time.Instant.parse('2026-01-01T00:00:00Z')",
      ) &&
        androidGradle.includes('def clockVersion = { long nowMs ->') &&
        /name: "1\.\$\{elapsed\.intdiv\(86_400_000L\)\}/.test(androidGradle) &&
        androidGradle.includes('code.toInteger()') &&
        !androidGradle.includes('GEV_VERSION_CODE') &&
        !androidGradle.includes('GEV_VERSION_NAME') &&
        !androidWorkflow.includes('run_number') &&
        !androidWorkflow.includes('output-metadata.json') &&
        androidWorkflow.includes('node scripts/apk-badging.mjs') &&
        androidWorkflow.includes('--github-env') &&
        androidWorkflow.includes('--code-only') &&
        androidWorkflow.includes('does not rise above the published') &&
        textOf(files, 'scripts/apk-badging.mjs').includes(
          'export function parseBadging',
        ) &&
        textOf(files, 'scripts/apk-badging.mjs').includes(
          'if (!Number.isSafeInteger(Number(versionCode)))',
        ) &&
        textOf(files, 'scripts/apk-badging.mjs').includes(
          'no package: line with a versionCode and versionName',
        ),
      'Android stamps both numbers from the build clock, the notes read them from the built APK with aapt badging, and the publisher refuses a versionCode that does not rise above the published one',
    ),
  );

  // The iOS build is stamped from the clock too: `MARKETING_VERSION` is
  // `1.<days since 2026-01-01 UTC>.<minutes into that day>` and
  // `CURRENT_PROJECT_VERSION` the same instant in whole minutes. A version
  // taken from the run counter starts at 1 for every repository, so a locally
  // built IPA can sit above the published one until the counter catches up.
  const buildClock = textOf(files, 'scripts/build-clock.mjs');
  checks.push(
    check(
      'ios.version',
      iosProject.includes("MARKETING_VERSION: '1.0'") &&
        iosProject.includes("CURRENT_PROJECT_VERSION: '1'") &&
        iosPlistString(iosPlist, 'CFBundleShortVersionString') === '1.0' &&
        buildClock.includes(
          'export const BUILD_CLOCK_EPOCH = Date.UTC(2026, 0, 1);',
        ) &&
        buildClock.includes('return `1.${days}.${minutes}`;') &&
        buildClock.includes('return days * MINUTES_PER_DAY + minutes;') &&
        iosWorkflow.includes(
          'GEV_VERSION_NAME=$(node scripts/build-clock.mjs --version)',
        ) &&
        iosWorkflow.includes(
          'GEV_BUILD_NUMBER=$(node scripts/build-clock.mjs --build-number)',
        ) &&
        !iosWorkflow.includes('github.run_number') &&
        iosWorkflow.includes('MARKETING_VERSION="$GEV_VERSION_NAME"') &&
        iosWorkflow.includes('CURRENT_PROJECT_VERSION="$GEV_BUILD_NUMBER"'),
      'the Xcode spec and plist keep their local 1.0 defaults; CI stamps both numbers from the build clock, never the run number',
    ),
  );

  // The iPhone app draws the same public layers as the APK without a hosted
  // server. Both halves have to stay in step: the Swift routes, the key
  // fallback, the loopback port the page matches, and the tile relay that uses
  // it.
  const iosLiveApi = textOf(files, 'ios/GodsEyeView/LiveApi.swift');
  const iosServer = textOf(files, 'ios/GodsEyeView/LocalServer.swift');
  const inAppApi = textOf(files, 'src/data/inAppApi.js');
  const layerSources = textOf(files, 'src/standalone/layerSources.js');
  const iosPort = capture(
    files,
    'ios/GodsEyeView/LocalServer.swift',
    /static let port: UInt16 = (\d+)/,
  );
  checks.push(
    check(
      'ios.keyless-api',
      iosPort !== null &&
        [
          '/api/health',
          '/api/celestrak/',
          '/api/flights',
          '/api/military',
          '/api/launches',
          '/api/upstream',
        ].every((route) => iosLiveApi.includes(`"${route}`)) &&
        iosLiveApi.includes('"no_key"') &&
        iosServer.includes('liveApi.handle') &&
        inAppApi.includes('export function inIOSShell') &&
        inAppApi.includes(`const IOS_SHELL_PORT = '${iosPort}'`) &&
        layerSources.includes(`const IOS_SHELL_PORT = '${iosPort}'`),
      `the iOS shell answers the keyless routes in-app on port ${iosPort}, names routes that need a key, and the page recognises that origin`,
    ),
  );

  // Every desktop build is stamped from the clock, never chosen: the version is
  // `1.<days since 2026-01-01 UTC>.<minutes into that day>`, written by the
  // build to `desktop/release/version.txt`, and the release reads that file.
  // `desktop/package.json` keeps a placeholder `1.0.0` that the build overrides
  // through `extraMetadata`, so the package's own version is not what ships and
  // the contract does not pin it. The contract reads the three declarations
  // that keep the clock authoritative, so a workflow that goes back to picking
  // a run number fails here.
  const desktopClock = textOf(files, 'desktop/buildVersion.mjs');
  const desktopInstaller = textOf(files, 'desktop/build-installer.mjs');
  const desktopWorkflow = textOf(
    files,
    '.github/workflows/windows-installer.yml',
  );
  checks.push(
    check(
      'desktop.version',
      desktopClock.includes(
        'export const DESKTOP_VERSION_EPOCH = Date.UTC(2026, 0, 1);',
      ) &&
        desktopClock.includes('const VERSIONINFO_MAX = 65_535;') &&
        desktopClock.includes('return `1.${days}.${minutes}`;') &&
        desktopInstaller.includes(
          "import { desktopVersion } from './buildVersion.mjs';",
        ) &&
        desktopInstaller.includes(
          '`--config.extraMetadata.version=${version}`',
        ) &&
        desktopInstaller.includes(
          "path.join(DESKTOP_DIR, 'release', 'version.txt')",
        ) &&
        desktopWorkflow.includes(
          "$versionFile = 'desktop/release/version.txt'",
        ) &&
        desktopWorkflow.includes('if (-not (Test-Path $versionFile))') &&
        desktopWorkflow.includes(
          '$version = (Get-Content $versionFile -Raw).Trim()',
        ) &&
        !desktopWorkflow.includes('GEV_DESKTOP_VERSION') &&
        !desktopWorkflow.includes('github.run_number') &&
        textOf(files, 'desktop/electron-builder.yml').includes(
          'artifactName: gods-eye-view-windows-setup.exe',
        ),
      'the build stamps 1.<days>.<minutes> from the clock, overrides the package version with it, writes version.txt and the release reads that file instead of a declared 1.0.0 or a chosen run number',
    ),
  );

  checks.push(
    check(
      'android.signing',
      has(files, 'android/app/build.gradle', /enableV2Signing true/) &&
        has(files, 'android/app/build.gradle', /enableV3Signing true/) &&
        textOf(files, '.github/workflows/android-apk.yml').includes(
          'verify --print-certs',
        ) &&
        textOf(files, '.github/workflows/android-apk.yml').includes(
          'ANDROID_KEYSTORE_BASE64',
        ),
      'the APK is signed with the stable CI key and checked with apksigner before upload',
    ),
  );

  checks.push(
    check(
      'ios.signing',
      iosWorkflow.includes('CODE_SIGNING_ALLOWED=NO') &&
        iosWorkflow.includes('codesign --verify --deep --strict') &&
        iosWorkflow.includes('security delete-keychain') &&
        iosWorkflow.includes('make_latest=false'),
      'the iOS build compiles unsigned, verifies the exported signature and leaves signing material on the runner',
    ),
  );

  checks.push(
    check(
      'desktop.smoke',
      textOf(files, '.github/workflows/windows-installer.yml').includes(
        '--verify',
      ) &&
        textOf(files, '.github/workflows/windows-installer.yml').includes(
          'latest.yml',
        ) &&
        textOf(files, '.github/workflows/windows-installer.yml').includes(
          'make_latest=false',
        ),
      'the Windows installer is started with --verify, carries latest.yml and leaves the latest slot to Android',
    ),
  );

  checks.push(
    check(
      'release.latest-owner',
      has(
        files,
        '.github/workflows/android-apk.yml',
        /gh release create apk-latest[\s\S]*?--latest/,
      ) &&
        has(
          files,
          '.github/workflows/android-apk.yml',
          /gh release edit apk-latest[\s\S]*?--latest/,
        ) &&
        has(files, '.github/workflows/ios-app.yml', /make_latest=false/) &&
        has(
          files,
          '.github/workflows/windows-installer.yml',
          /make_latest=false/,
        ),
      'apk-latest owns the repository latest slot; Windows and iOS keep their stable tags out of it',
    ),
  );

  const gateWorkflow = textOf(files, '.github/workflows/published-assets.yml');
  checks.push(
    check(
      'release.gate',
      gateWorkflow.includes('workflows:') &&
        gateWorkflow.includes("'Windows installer'") &&
        gateWorkflow.includes("'Android APK'") &&
        gateWorkflow.includes("'iOS app'") &&
        gateWorkflow.includes('cron:') &&
        gateWorkflow.includes('node scripts/verify-published-assets.mjs') &&
        gateWorkflow.includes('--repo') &&
        gateWorkflow.includes('--json published-assets.json') &&
        gateWorkflow.includes('if: always()'),
      'the published-assets gate runs after all three publishers and daily, and keeps its report',
    ),
  );

  checks.push(
    check(
      'security.credential-files',
      textOf(files, 'desktop/prepare-payload.mjs').includes(
        'const CREDENTIAL_PATHS',
      ) &&
        textOf(files, 'desktop/prepare-payload.mjs').includes(
          'credential files would be packaged',
        ) &&
        textOf(files, 'scripts/prepare-ios-payload.mjs').includes(
          'const CREDENTIAL_PATTERNS',
        ) &&
        textOf(files, 'scripts/prepare-ios-payload.mjs').includes(
          'credential-shaped files would ship inside the app',
        ),
      'the desktop and iOS payloads refuse credential-shaped files before packaging',
    ),
  );

  return { ok: checks.every((entry) => entry.ok), checks };
}

/** Read every declaration from a checkout, then evaluate the contract. */
export function checkPlatformContracts({ root = ROOT } = {}) {
  const files = {};
  for (const file of PLATFORM_FILES) {
    const absolute = path.join(root, file);
    files[file] = existsSync(absolute)
      ? readFileSync(absolute, 'utf8')
      : undefined;
  }
  return evaluatePlatformContracts(files);
}

export function formatPlatformReport(result) {
  const lines = [];
  for (const entry of result.checks) {
    lines.push(`${entry.ok ? 'ok  ' : 'FAIL'} ${entry.id}: ${entry.detail}`);
  }
  lines.push(
    '',
    result.ok
      ? `platform release contract: ${result.checks.length} checks passed`
      : `platform release contract: ${result.checks.filter((entry) => !entry.ok).length} failed`,
  );
  return lines.join('\n');
}

const invoked = process.argv[1]
  ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;
if (invoked) {
  const result = checkPlatformContracts();
  console.log(formatPlatformReport(result));
  process.exitCode = result.ok ? 0 : 1;
}
