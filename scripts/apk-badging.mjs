#!/usr/bin/env node

/**
 * The version an APK actually carries, read from the file itself.
 *
 * The release notes used to be built from `output-metadata.json`, an AGP
 * intermediate: a layout change, a different AGP, or a moved output directory
 * and the notes either fail or, worse, describe a build that was not the one
 * uploaded. `aapt`/`aapt2 dump badging` reads the `AndroidManifest.xml` inside
 * the APK, which is the same value the phone compares against the installed
 * package.
 *
 * Both numbers are required. A `package:` line without `versionName`, a
 * `versionCode` that is not an integer, or no matching line at all throws with
 * the text that was parsed, so a schema drift fails the job instead of printing
 * "undefined" in a release note.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The fields of aapt's `package:` line, or null when aapt printed none.
 *
 * Values are the strings aapt printed. The published-assets gate compares the
 * version code with the last component of the version name and reports both as
 * written, so a coerced number would stop matching; `parseBadging` is the
 * strict reader the workflow uses, and both read this one extraction.
 *
 * aapt2 omits the quotes in some builds and a line can print its fields in any
 * order, so each field is read on its own rather than by position.
 *
 * @param {string} output - `aapt badging` stdout.
 * @returns {{packageName: string|null, versionCode: string|null,
 *   versionName: string|null}|null}
 */
export function parseBadgingFields(output) {
  const line = String(output ?? '')
    .split(/\r?\n/)
    .find((entry) => entry.startsWith('package: '));
  if (!line) return null;
  const field = (name) => {
    const match = line.match(
      new RegExp(`\\b${name}=(?:'([^']*)'|([^'\\s]+))`),
    );
    return match ? (match[1] ?? match[2]) : null;
  };
  return {
    packageName: field('name'),
    versionCode: field('versionCode'),
    versionName: field('versionName'),
  };
}

/**
 * Read the identity aapt prints for one APK, refusing anything unreadable.
 *
 * @param {string} output - `aapt badging` stdout.
 * @returns {{packageName: string, versionCode: number, versionName: string}}
 */
export function parseBadging(output) {
  const fields = parseBadgingFields(output);
  if (
    !fields ||
    !fields.packageName ||
    !fields.versionCode ||
    !fields.versionName
  ) {
    throw new Error(
      'aapt badging printed no package: line with a versionCode and versionName; ' +
        'refusing to report a version that was not read. First lines:\n' +
        String(output ?? '').split('\n').slice(0, 5).join('\n'),
    );
  }
  const { packageName, versionCode, versionName } = fields;
  if (!Number.isSafeInteger(Number(versionCode))) {
    throw new Error(`versionCode '${versionCode}' is not an integer`);
  }
  if (versionName === 'null') {
    throw new Error('the APK carries no versionName');
  }
  return { packageName, versionCode: Number(versionCode), versionName };
}

/** Newest first, numerically: 35.0.1 beats 9.0.0 and 35.0.0-rc1. */
function compareVersions(left, right) {
  const parts = (value) => value.split(/[.-]/).map((part) => Number(part) || 0);
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference) return difference;
  }
  return String(left).localeCompare(String(right));
}

/**
 * The aapt binary to read an APK with, preferring the newest build-tools.
 *
 * @param {{env?: NodeJS.ProcessEnv, exists?: Function, readdir?: Function}} [options]
 * @returns {string} an executable path or the bare command name.
 */
export function resolveBadgingTool({
  env = process.env,
  exists = existsSync,
  readdir = readdirSync,
} = {}) {
  const tried = [];
  // The SDK ships `aapt2.exe` on Windows and `aapt2` elsewhere; a CI runner
  // needs the bare name, a developer machine the `.exe`.
  const names =
    process.platform === 'win32'
      ? ['aapt2.exe', 'aapt2', 'aapt.exe', 'aapt']
      : ['aapt2', 'aapt'];
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || '';
  const buildTools = sdk ? path.join(sdk, 'build-tools') : '';
  if (buildTools && exists(buildTools)) {
    for (const version of readdir(buildTools).sort(compareVersions).reverse()) {
      for (const name of names) {
        const candidate = path.join(buildTools, version, name);
        tried.push(candidate);
        if (exists(candidate)) return candidate;
      }
    }
  }
  for (const name of names) {
    try {
      execFileSync(name, ['version'], { stdio: 'ignore' });
      return name;
    } catch {
      tried.push(name);
    }
  }
  throw new Error(
    `no aapt or aapt2 to read the APK with; tried ${tried.join(', ') || 'nothing'}`,
  );
}

/**
 * Run badging on one APK and return the version it carries.
 *
 * @param {string} apk - path to the built APK.
 * @param {{tool?: string}} [options]
 */
export function readApkVersion(apk, options = {}) {
  if (!existsSync(apk)) {
    throw new Error(`${apk} does not exist; the build produced no APK to read`);
  }
  const tool = options.tool ?? resolveBadgingTool();
  let output;
  try {
    output = execFileSync(tool, ['dump', 'badging', apk], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(`${tool} could not read ${apk}: ${error.message}`);
  }
  return parseBadging(output);
}

// Print when run directly: the workflow reads the version from the APK and
// refuses to publish a code that does not rise.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((argument) => argument.startsWith('--')));
  const apk = args.find((argument) => !argument.startsWith('--'));
  if (
    !apk ||
    [...flags].some((flag) => !['--github-env', '--code-only'].includes(flag))
  ) {
    console.error(
      'usage: node scripts/apk-badging.mjs <apk> [--github-env|--code-only]',
    );
    process.exitCode = 2;
  } else {
    const version = readApkVersion(apk);
    if (flags.has('--code-only')) {
      console.log(version.versionCode);
    } else {
      console.log(
        `${version.packageName} versionName ${version.versionName} versionCode ${version.versionCode}`,
      );
    }
    if (flags.has('--github-env')) {
      if (!process.env.GITHUB_ENV) {
        throw new Error('--github-env needs GITHUB_ENV');
      }
      appendFileSync(
        process.env.GITHUB_ENV,
        `APK_VERSION_NAME=${version.versionName}\n` +
          `APK_VERSION_CODE=${version.versionCode}\n`,
      );
    }
  }
}
