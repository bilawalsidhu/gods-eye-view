#!/usr/bin/env node
/**
 * Requeue the iOS shell build when GitHub cancelled it before any runner
 * picked it up.
 *
 * A GitHub-hosted macOS job has two different cancellations. One is real: the
 * job got a runner, a step ran, and someone or something stopped it. The other
 * is the platform giving up: `macos-15` is an arm64 pool, and when it is
 * saturated the job sits in the queue with no `runner_name` and an empty
 * `steps` array until GitHub cancels it after about fifteen minutes. The
 * annotations say so — "The job was not acquired by Runner of type hosted even
 * after multiple attempts" — but the run is red either way, which is
 * misleading: nothing about the repository failed.
 *
 * This script reruns only the second kind. The test is deliberately narrow:
 * `conclusion === 'cancelled'`, no `runner_name`, and no step at all. A job
 * that started and then failed, or was cancelled mid-build, never matches, so a
 * real failure keeps its red run and its logs instead of being papered over by
 * a retry. The same run is requeued at most twice (`run_attempt` counts tries,
 * so the third is the last), which bounds the loop if the pool stays empty.
 *
 * Rerunning is safe here because nothing ran: no release was published, no
 * cache was written, no artifact was uploaded.
 *
 * Usage (GH_TOKEN with `actions: write` in the environment):
 *   node scripts/ios-requeue.mjs [--dry-run] [--repo <owner/name>]
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The job this script is about; every other job in the run is ignored. */
export const JOB_NAME = 'Compile the iOS shell';

/** Tries in total, counting the original run: 3 means at most 2 requeues. */
export const MAX_ATTEMPTS = 3;

/** How many recent runs of the workflow to look at. */
export const RUN_SCAN_LIMIT = 30;

/**
 * Only runs created this recently are retried. The macOS pool frees up in
 * minutes, so a run starved two hours ago is worth another attempt; anything
 * older is history, and re-running it would restate a stale commit long after
 * the work it contains moved on. The scheduled pass runs every fifteen
 * minutes, which leaves eight chances to requeue inside the window.
 */
export const RECENCY_HOURS = 2;

/** Requeues per pass, so one saturated evening cannot rerun a dozen builds. */
export const MAX_REQUEUES_PER_PASS = 5;

const HOUR_MS = 3_600_000;

const USAGE =
  'usage: node scripts/ios-requeue.mjs [--dry-run] [--repo <owner/name>]';

/**
 * Whether a job was cancelled by the platform before it ever ran.
 *
 * Every condition matters. `runner_name` empty and `steps` empty together are
 * what distinguish "never acquired a runner" from "ran and was cancelled";
 * `conclusion` is what keeps a failed job out, however few steps it managed.
 * A job whose `steps` list is missing is refused too: without it there is no
 * proof that nothing ran, and this script only retries what it can prove did
 * not start.
 *
 * @param {{conclusion?: string|null, runner_name?: string|null, steps?: unknown[]}} job
 * @returns {boolean}
 */
export function neverAcquiredRunner(job) {
  if (!job) return false;
  if (job.conclusion !== 'cancelled') return false;
  if (job.runner_name) return false;
  return Array.isArray(job.steps) && job.steps.length === 0;
}

/**
 * Whether this run should be retried: a starved job, on a finished run that
 * still has an attempt left.
 *
 * @param {{status?: string|null, conclusion?: string|null, run_attempt?: number}} run
 * @param {{conclusion?: string|null, runner_name?: string|null, steps?: unknown[]}|undefined} job
 * @param {number} [maxAttempts]
 * @returns {boolean}
 */
export function shouldRequeue(run, job, maxAttempts = MAX_ATTEMPTS) {
  if (!run || !job) return false;
  if (run.status !== 'completed') return false;
  if (run.conclusion !== 'failure' && run.conclusion !== 'cancelled') {
    return false;
  }
  if ((run.run_attempt ?? 1) >= maxAttempts) return false;
  return neverAcquiredRunner(job);
}

/**
 * Whether a run is recent enough to be worth retrying.
 *
 * @param {{created_at?: string}} run
 * @param {number} [now]
 * @param {number} [hours]
 * @returns {boolean}
 */
export function withinRecency(run, now = Date.now(), hours = RECENCY_HOURS) {
  const created = Date.parse(run.created_at ?? '');
  if (!Number.isFinite(created)) return false;
  return now - created <= hours * HOUR_MS;
}

/**
 * Split scanned runs into the ones to requeue and the ones skipped.
 *
 * @param {Array<{run: object, job?: object}>} scanned
 * @param {number} [maxAttempts]
 * @returns {{requeue: Array<{run: object, job: object}>, skipped: typeof scanned}}
 */
export function planRequeues(scanned, maxAttempts = MAX_ATTEMPTS) {
  const requeue = [];
  const skipped = [];
  for (const entry of scanned) {
    if (
      shouldRequeue(entry.run, entry.job, maxAttempts) &&
      withinRecency(entry.run)
    ) {
      requeue.push(entry);
    } else {
      skipped.push(entry);
    }
  }
  return { requeue: requeue.slice(0, MAX_REQUEUES_PER_PASS), skipped };
}

function gh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function ghJson(args) {
  return JSON.parse(gh(args));
}

/** The most recent runs of the iOS app workflow, newest first. */
export function fetchIosRuns(repo) {
  const page = ghJson([
    'api',
    `repos/${repo}/actions/workflows/ios-app.yml/runs?per_page=${RUN_SCAN_LIMIT}`,
  ]);
  return page.workflow_runs ?? [];
}

/** The `Compile the iOS shell` job of one run, or undefined. */
export function fetchJob(repo, runId) {
  const page = ghJson([
    'api',
    `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`,
  ]);
  return (page.jobs ?? []).find((job) => job.name === JOB_NAME);
}

/** HTTP status carried by a failed `gh api` call, or null when it has none. */
export function httpStatus(error) {
  const text = `${error?.stderr ?? ''}${error?.message ?? ''}`;
  const match = /HTTP (\d{3})/.exec(text);
  return match ? Number(match[1]) : null;
}

/**
 * Requeue one run, falling back to a full rerun when the partial endpoint
 * refuses it.
 *
 * `rerun-failed-jobs` restarts the failed jobs and their dependents, which is
 * what this workflow wants: the build job is the only one that can be starved,
 * and the packaging job is skipped without a signing identity. It answers 4xx
 * for some runs — a run whose whole conclusion is `cancelled` rather than
 * `failure`, for instance — and a full rerun is then the only way to try the
 * same commit again. A 5xx is passed on to the caller instead: that is the API
 * being unavailable, not a run it refuses, and retrying it as a full rerun
 * would only hide the outage.
 *
 * @returns {'failed-jobs'|'full'} the endpoint that accepted the run
 */
export function requeueRun(runId, { repo, gh: ghImpl = gh } = {}) {
  try {
    ghImpl([
      'api',
      '-X',
      'POST',
      `repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`,
    ]);
    return 'failed-jobs';
  } catch (error) {
    const status = httpStatus(error);
    if (status === null || status < 400 || status >= 500) throw error;
    ghImpl(['api', '-X', 'POST', `repos/${repo}/actions/runs/${runId}/rerun`]);
    return 'full';
  }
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

const label = (run) =>
  `${run.name ?? 'run'} #${run.run_number ?? ''} (${run.id})`;

function summarise({
  repo,
  dryRun,
  requeue,
  skipped,
  runs,
  failures,
  fallbacks,
}) {
  const lines = [
    `### iOS requeue: ${repo}${dryRun ? ' (dry run)' : ''}`,
    '',
    `Scanned ${runs.length} runs of \`ios-app.yml\`; ` +
      `${requeue.length} starved and eligible; ${skipped.length} left alone.`,
    '',
  ];
  if (requeue.length > 0) {
    lines.push(`**${dryRun ? 'Would requeue' : 'Requeued'}:**`);
    for (const { run } of requeue) {
      const attempt = run.run_attempt ?? 1;
      lines.push(
        `- ${label(run)} on ${run.head_branch ?? '?'} — attempt ${attempt}/${MAX_ATTEMPTS}`,
      );
    }
    lines.push('');
  }
  if (fallbacks.length > 0) {
    lines.push(
      `**${fallbacks.length} requeued with a full rerun** — the partial endpoint refused them:`,
    );
    for (const id of fallbacks) lines.push(`- run ${id}`);
    lines.push('');
  }
  if (failures.length > 0) {
    lines.push(`**${failures.length} requeues failed:**`);
    for (const failure of failures) lines.push(`- ${failure}`);
    lines.push('');
  }
  lines.push(
    'Only jobs cancelled before acquiring a runner are requeued; a job that ran and failed is never retried here.',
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

  const runs = fetchIosRuns(options.repo);
  const scanned = [];
  for (const run of runs) {
    if (run.status !== 'completed') continue;
    if (run.conclusion !== 'failure' && run.conclusion !== 'cancelled') {
      continue;
    }
    if ((run.run_attempt ?? 1) >= MAX_ATTEMPTS) continue;
    scanned.push({ run, job: fetchJob(options.repo, run.id) });
  }

  const { requeue, skipped } = planRequeues(scanned);
  const failures = [];
  const fallbacks = [];

  if (!options.dryRun) {
    for (const { run } of requeue) {
      try {
        if (requeueRun(run.id, { repo: options.repo }) === 'full') {
          fallbacks.push(run.id);
        }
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
    requeue,
    skipped,
    runs,
    failures,
    fallbacks,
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
