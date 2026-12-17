#!/usr/bin/env node
/**
 * npm run env:init — set up the two env files from .env.example, and move
 * every key out of .env into .env.local.
 *
 *   npm run env:init                 create .env.local (SECTION 1: SECRETS,
 *                                    owner-only) and .env (SECTION 2: SETTINGS)
 *                                    where missing, then move each key line
 *                                    found in .env into .env.local — into its
 *                                    placeholder, or appended if it has none
 *   npm run env:init -- --dry-run    show what would happen; write nothing
 *
 * The line with a value is the one kept; a blank placeholder never replaces a
 * value (rules: planSecretMigration() in src/secretEnv.mjs). Never prints a
 * value — only names. Keys are written to .env.local BEFORE they leave .env;
 * an existing file is rewritten in place (its owner, mode and any ACL stay)
 * with an owner-only recovery copy beside it until the write lands. A new
 * .env.local and that recovery copy are restricted to the user while still
 * empty, with the hardener Provider Settings uses (an owner-only ACL on
 * Windows, where a file mode does nothing); if that fails, nothing is written.
 * Running it again changes nothing.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { isMainModule, projectRoot } from './project-root.mjs';
import { hardenCredentialFile } from '../server/standalone/key-setup-hardening.mjs';
import {
  SECRETS_FILE,
  SETTINGS_FILE,
  envFilesFromTemplate,
  planSecretMigration,
} from '../src/secretEnv.mjs';

const TEMPLATE_FILE = '.env.example';
/** Suffix of the copy kept beside a file while it is rewritten. */
const RECOVERY_SUFFIX = '.env-init-tmp';

function list(names) {
  return names.length ? names.join(', ') : '(none)';
}

/** Create a file that must not exist yet (the settings file). */
function createFile(filepath, text, mode) {
  writeFileSync(filepath, text, { flag: 'wx', mode });
}

/**
 * Create a file that must not exist yet and will hold keys: created empty,
 * restricted to the user, and only then written. Removed again if it can't
 * be restricted, so no key is ever on disk unprotected.
 */
function createPrivateFile(filepath, text, harden) {
  const fd = openSync(filepath, 'wx', 0o600);
  let written = false;
  try {
    if (!harden(filepath)) {
      const error = new Error(`could not restrict ${path.basename(filepath)} to your account`);
      error.code = 'GEV_HARDEN_FAILED';
      throw error;
    }
    const buffer = Buffer.from(text, 'utf8');
    let offset = 0;
    while (offset < buffer.length) {
      offset += writeSync(fd, buffer, offset, buffer.length - offset);
    }
    fsyncSync(fd);
    written = true;
  } finally {
    closeSync(fd);
    if (!written) rmSync(filepath, { force: true });
  }
}

/**
 * Rewrite an existing file in place — same inode, so its owner, mode and any
 * ACL stay — with a copy of the new text beside it until the write has
 * landed. For the keys file (`harden` given) that copy is restricted to the
 * user before it holds anything.
 */
function rewriteFile(filepath, text, harden = null) {
  const recovery = `${filepath}${RECOVERY_SUFFIX}`;
  if (harden) createPrivateFile(recovery, text, harden);
  else writeFileSync(recovery, text, { flag: 'wx', mode: 0o600 });
  try {
    writeFileSync(filepath, text);
  } catch (cause) {
    // The copy beside it is now the only complete text: keep it.
    const error = new Error(`writing ${path.basename(filepath)} failed`, { cause });
    error.code = 'GEV_REWRITE_FAILED';
    error.file = path.basename(filepath);
    throw error;
  }
  unlinkSync(recovery);
}

export function runEnvInit({
  root,
  argv = [],
  log = console.log,
  harden = hardenCredentialFile,
} = {}) {
  const dryRun = argv.includes('--dry-run') || argv.includes('-n');
  const unknown = argv.filter((arg) => !['--dry-run', '-n'].includes(arg));
  if (unknown.length) {
    log(`env:init: unknown option ${unknown.join(' ')}`);
    log('usage: npm run env:init [-- --dry-run]');
    return 64;
  }
  const at = (name) => path.join(root, name);
  if (!existsSync(at(TEMPLATE_FILE))) {
    log(`env:init: ${TEMPLATE_FILE} not found in ${root}`);
    return 1;
  }
  // A copy left by an interrupted rewrite may be the only complete text of
  // its file; never decide for the user which one is right.
  for (const name of [SECRETS_FILE, SETTINGS_FILE]) {
    if (existsSync(at(`${name}${RECOVERY_SUFFIX}`))) {
      log(
        `env:init: ${name}${RECOVERY_SUFFIX} is left from an interrupted run and may hold the only ` +
          `complete copy of ${name}. Compare the two, keep the right one as ${name}, delete ` +
          `${name}${RECOVERY_SUFFIX}, then run env:init again.`,
      );
      return 1;
    }
  }
  const files = envFilesFromTemplate(readFileSync(at(TEMPLATE_FILE), 'utf8'));
  const localExists = existsSync(at(SECRETS_FILE));
  const envExists = existsSync(at(SETTINGS_FILE));
  const plan = planSecretMigration(
    envExists ? readFileSync(at(SETTINGS_FILE), 'utf8') : '',
    localExists ? readFileSync(at(SECRETS_FILE), 'utf8') : files.secrets,
  );
  const create = dryRun ? 'would create' : 'created ';
  log(
    localExists
      ? `kept     ${SECRETS_FILE} (already exists; never replaced)`
      : `${create} ${SECRETS_FILE} (owner-only)`,
  );
  log(
    envExists
      ? `kept     ${SETTINGS_FILE} (already exists; never replaced)`
      : `${create} ${SETTINGS_FILE}`,
  );
  if (plan.changed) {
    const move = dryRun ? 'would move' : 'moved';
    log(`\nKeys found in ${SETTINGS_FILE}:`);
    log(`${move} into ${SECRETS_FILE}: ${list(plan.moved)}`);
    log(`already in ${SECRETS_FILE}: ${list(plan.alreadyThere)}`);
    log(`blank placeholders: ${list(plan.dropped)}`);
    if (plan.duplicates.length) {
      log(
        `repeated in ${SETTINGS_FILE}: ${list(plan.duplicates)} — the last value is live, ` +
          'earlier ones are kept as comments.',
      );
    }
    if (plan.conflicts.length) {
      log(
        `CHECK ${list(plan.conflicts)}: a different value in each file. The ${SECRETS_FILE} ` +
          `one stays live; the ${SETTINGS_FILE} one is kept beneath it as a comment.`,
      );
    }
  }
  if (dryRun) {
    log('dry run: nothing written.');
    return 0;
  }
  try {
    // 1. Keys land in .env.local first, in a file restricted to the user.
    try {
      if (!localExists) createPrivateFile(at(SECRETS_FILE), plan.local, harden);
      else if (plan.localChanged) rewriteFile(at(SECRETS_FILE), plan.local, harden);
    } catch (error) {
      if (error?.code !== 'GEV_HARDEN_FAILED') throw error;
      // No key moves. A missing settings file holds none, so it is still made.
      if (!envExists) createFile(at(SETTINGS_FILE), files.settings, 0o644);
      log(
        `env:init: could not restrict ${SECRETS_FILE} to your account, so no key was written` +
          (envExists ? '.' : ` (${SETTINGS_FILE} was created).`) +
          ' A folder that cannot hold owner-only files (a Windows drive under WSL, a FAT or' +
          ' network drive) causes this; move the checkout to one that can.',
      );
      return 1;
    }
    // 2. Only then do they leave .env.
    if (!envExists) createFile(at(SETTINGS_FILE), files.settings, 0o644);
    else if (plan.changed) {
      rewriteFile(at(SETTINGS_FILE), plan.env);
      log(`${SETTINGS_FILE} now holds settings only.`);
    }
  } catch (error) {
    if (error?.code !== 'GEV_REWRITE_FAILED') throw error;
    log(
      `env:init: ${error.message} (${error.cause?.code || 'error'}); the complete new text is in ` +
        `${error.file}${RECOVERY_SUFFIX}. Check it, rename it to ${error.file}, then run env:init again.`,
    );
    return 1;
  }
  log(
    `\nPut keys in ${SECRETS_FILE} (SECTION 1) and settings in ${SETTINGS_FILE} (SECTION 2).`,
  );
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = runEnvInit({
    root: projectRoot(import.meta.url),
    argv: process.argv.slice(2),
  });
}
