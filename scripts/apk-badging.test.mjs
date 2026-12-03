import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { parseBadging, resolveBadgingTool } from './apk-badging.mjs';

const BADGING = [
  "package: name='com.godseye.view' versionCode='484716' versionName='1.336.876' platformBuildVersionName='15' platformBuildVersionCode='35'",
  "sdkVersion:'24'",
  "targetSdkVersion:'35'",
  "application-label:'God's Eye View'",
].join('\n');

test('the version comes from the package line aapt prints', () => {
  assert.deepEqual(parseBadging(BADGING), {
    packageName: 'com.godseye.view',
    versionCode: 484716,
    versionName: '1.336.876',
  });
});

test('an unquoted package line is read the same way', () => {
  const unquoted =
    'package: name=com.godseye.view versionCode=484716 versionName=1.336.876';
  assert.deepEqual(parseBadging(unquoted), {
    packageName: 'com.godseye.view',
    versionCode: 484716,
    versionName: '1.336.876',
  });
});

test('a badging output without a package line fails loudly', () => {
  assert.throws(
    () => parseBadging('application-label: God’s Eye View\n'),
    /no package: line/,
  );
});

test('a package line without a versionName fails loudly', () => {
  assert.throws(
    () => parseBadging("package: name='com.godseye.view' versionCode='7'"),
    /no package: line/,
  );
  assert.throws(
    () =>
      parseBadging(
        "package: name='com.godseye.view' versionCode='7' versionName='null'",
      ),
    /carries no versionName/,
  );
});

test('a versionCode that is not an integer is refused', () => {
  assert.throws(
    () =>
      parseBadging(
        "package: name='com.godseye.view' versionCode='7a' versionName='1.0.0'",
      ),
    /not an integer/,
  );
});

test('the newest build-tools directory is used, aapt2 before aapt', () => {
  const sdk = path.join(path.sep, 'sdk');
  const buildTools = path.join(sdk, 'build-tools');
  // The Windows SDK ships `aapt2.exe`; the CI runner ships `aapt2`.
  const tool = process.platform === 'win32' ? 'aapt2.exe' : 'aapt2';
  const newest = path.join(buildTools, '35.0.0', tool);
  const found = resolveBadgingTool({
    env: { ANDROID_HOME: sdk },
    exists: (candidate) => candidate === buildTools || candidate === newest,
    readdir: (directory) =>
      directory === buildTools ? ['9.0.0', '35.0.0', '34.0.0'] : [],
  });
  assert.equal(found, newest);
});

test('without an SDK the tool is looked up on PATH, or the error names what it tried', () => {
  assert.throws(
    () =>
      resolveBadgingTool({
        env: {},
        exists: () => false,
        readdir: () => [],
      }),
    /no aapt or aapt2/,
  );
});
