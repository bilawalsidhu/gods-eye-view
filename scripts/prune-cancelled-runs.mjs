#!/usr/bin/env node
/**
 * Delete cancelled workflow runs older than 30 days, and report the runs that
 * are kept but older than 90 days.
 *
 * Only `conclusion === 'cancelled'` is ever deleted. A failed run is evidence
 * — the logs of the flake someone is chasing — so it is never removed, whatever
 * its age; past 90 days it is listed in the job summary instead, so the age of
 * a failure stays visible without a script deciding it is disposable.
 *
 * Releases are never touched. This script calls no endpoint under `/releases`
 * and deletes runs only: the `apk-latest`, `ios-latest` and `desktop-latest`
 * assets keep their history, and nothing a phone or a PC downloads changes.
 * Caches are per key rather than per run, and are left alone too.
 *
 * What a deleted run frees is its logs and its artifacts. Logs are not billed
 * and expire with the repository's retention (90 days by default); artifacts
 * are billed, and a cancelled run that never uploaded one frees nothing. That
 * is why `--dry-run` and the summary both report counts: the storage change is
 * usually much smaller than the number of runs suggests.
 *
 * Usage (GH_TOKEN with `actions: write` in the environment):
 *   node scripts/prune-cancelled-runs.mjs [--dry-run] [--repo <owner/name>]
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** A cancelled run older than this is deleted. */
export const DELETION_AGE_DAYS = 30;

/** A run that is kept and older than this is reported. */
export const REPORT_AGE_DAYS = 90;

/** Upper bound on deletions in one run, so a mistake cannot empty the page. */
export const MAX_DELETIONS = 500;

const DAY_MS = 86_400_000;
const USAGE =
  'usage: node scripts/prune-cancelled-runs.mjs [--dry-run] [--repo <owner/name>]';

/** Age of one run, in days, from its `created_at`. */
export function ageInDays(run, now = Date.now()) {
  const created = Date.parse(run.created_at);
  if (!Number.isFinite(created)) {
    throw new TypeError(`run ${run.id} has no readable created_at`);
  }
  return (now - created) / DAY_MS;
}

/**
 * Which runs to delete and which kept runs to report.
 *
 * @param {Array<{id: number, conclusion: string|null, created_at: string, name?: string}>} runs
 * @param {number} [now]
 * @returns {{remove: typeof runs, report: typeof runs}}
 */
export function planCleanup(runs, now = Date.now()) {
  const remove = [];
  const report = [];
  for (const run of runs) {
    const age = ageInDays(run, now);
    if (run.conclusion === 'cancelled') {
      // The 30-day rule is stricter than the 90-day report, so a cancelled run
      // older than 90 days is deleted rather than reported.
      if (age > DELETION_AGE_DAYS) remove.push(run);
      continue;
    }
    if (age > REPORT_AGE_DAYS) report.push(run);
  }
  return { remove, report };
}

function gh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** Every workflow run the token can see, newest first. */
export function fetchRuns(repo) {
  const raw = gh([
    'api',
    '--paginate',
    '--slurp',
    `repos/${repo}/actions/runs?per_page=100`,
  ]);
  return JSON.parse(raw).flatMap((page) => page.workflow_runs ?? []);
}

function parseArgs(argv) {
  const options = { dryRun: false, repo: process.env.GITHUB_REPOSITORY ?? '' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--dry-run') {
      options.dryRun = true;
    } else if (flag === '--repo') {
      options.repo = argv[i + 1] ?? '';
      i += 1;
    } else {
      throw new Error(`${USAGE}\nunknown argument: ${flag}`);
    }
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(options.repo)) {
    throw new Error(
      `${USAGE}\nthe repository is not owner/name: '${options.repo}'`,
    );
  }
  return options;
}

const isoDay = (run) => String(run.created_at).slice(0, 10);
const label = (run) =>
  `${run.name ?? 'run'} #${run.run_number ?? ''} (${run.id})`;

function summarise({ repo, dryRun, remove, report, failures, runs }) {
  const lines = [
    `### Cancelled runs: ${repo}${dryRun ? ' (dry run)' : ''}`,
    '',
    `Scanned ${runs.length} runs; ${remove.length} cancelled and older than ` +
      `${DELETION_AGE_DAYS} days; ${report.length} kept and older than ` +
      `${REPORT_AGE_DAYS} days.`,
    '',
  ];
  if (remove.length > 0) {
    lines.push(`**${dryRun ? 'Would delete' : 'Deleted'} ${remove.length}:**`);
    for (const run of remove.slice(0, MAX_DELETIONS)) {
      lines.push(
        `- ${isoDay(run)} — ${label(run)} (${run.head_branch ?? '?'})`,
      );
    }
    if (remove.length > MAX_DELETIONS) {
      lines.push(
        `- … ${remove.length - MAX_DELETIONS} more kept for the next run`,
      );
    }
    lines.push('');
  }
  if (report.length > 0) {
    lines.push(
      `**Kept and older than ${REPORT_AGE_DAYS} days — review these:**`,
    );
    for (const run of report) {
      lines.push(
        `- ${isoDay(run)} — ${label(run)}: ${run.conclusion ?? 'unknown'} (${run.head_branch ?? '?'})`,
      );
    }
    lines.push('');
  }
  if (failures.length > 0) {
    lines.push(`**${failures.length} deletions failed:**`);
    for (const failure of failures) lines.push(`- ${failure}`);
    lines.push('');
  }
  lines.push(
    'Failed runs are never deleted; releases, their assets and caches are never touched.',
  );
  return `${lines.join('\n')}\n`;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }

  const runs = fetchRuns(options.repo);
  const { remove, report } = planCleanup(runs);
  const failures = [];

  if (!options.dryRun) {
    for (const run of remove.slice(0, MAX_DELETIONS)) {
      try {
        gh([
          'api',
          '-X',
          'DELETE',
          `repos/${options.repo}/actions/runs/${run.id}`,
        ]);
      } catch (error) {
        failures.push(
          `${run.id}: ${String(error.stderr ?? error.message).trim() || 'unknown error'}`,
        );
      }
    }
  }

  const summary = summarise({
    repo: options.repo,
    dryRun: options.dryRun,
    remove,
    report,
    failures,
    runs,
  });
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  if (failures.length > 0) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
