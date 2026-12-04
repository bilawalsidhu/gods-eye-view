import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_ATTEMPTS,
  MAX_REQUEUES_PER_PASS,
  httpStatus,
  RECENCY_HOURS,
  neverAcquiredRunner,
  planRequeues,
  requeueRun,
  shouldRequeue,
  withinRecency,
} from './ios-requeue.mjs';

/** A job cancelled by the platform before any runner took it. */
const starvedJob = {
  conclusion: 'cancelled',
  runner_name: '',
  steps: [],
};

/** The run that carries a starved job. */
const starvedRun = {
  id: 1,
  status: 'completed',
  conclusion: 'failure',
  run_attempt: 1,
  created_at: new Date().toISOString(),
};

test('a job cancelled with no runner and no step is a platform cancellation', () => {
  assert.equal(neverAcquiredRunner(starvedJob), true);
  assert.equal(shouldRequeue(starvedRun, starvedJob), true);
});

test('a job that failed after running is never requeued', () => {
  const failed = {
    conclusion: 'failure',
    runner_name: 'GitHub Actions 1000003100',
    steps: [{ name: 'Build the web bundle', conclusion: 'failure' }],
  };
  assert.equal(neverAcquiredRunner(failed), false);
  assert.equal(
    shouldRequeue(
      { ...starvedRun, conclusion: 'failure', run_attempt: 1 },
      failed,
    ),
    false,
  );
});

test('a job cancelled after it started is never requeued', () => {
  const cancelledMidBuild = {
    conclusion: 'cancelled',
    runner_name: 'GitHub Actions 1000003247',
    steps: [{ name: 'Build the web bundle', conclusion: 'cancelled' }],
  };
  assert.equal(neverAcquiredRunner(cancelledMidBuild), false);
  assert.equal(
    shouldRequeue(
      { ...starvedRun, conclusion: 'cancelled', run_attempt: 1 },
      cancelledMidBuild,
    ),
    false,
  );
});

test('a cancelled job whose steps list is non-empty is not starved', () => {
  assert.equal(
    neverAcquiredRunner({
      conclusion: 'cancelled',
      runner_name: '',
      steps: [{}],
    }),
    false,
  );
});

test('a job whose steps list is missing is not treated as starved', () => {
  const noSteps = { conclusion: 'cancelled', runner_name: '' };
  assert.equal(neverAcquiredRunner(noSteps), false);
  assert.equal(shouldRequeue(starvedRun, noSteps), false);
});

test('a successful job is left alone', () => {
  assert.equal(
    shouldRequeue(
      { ...starvedRun, conclusion: 'success' },
      { ...starvedJob, conclusion: 'success', runner_name: 'GitHub Actions 1' },
    ),
    false,
  );
});

test('no attempt is spent once the cap is reached', () => {
  assert.equal(
    shouldRequeue({ ...starvedRun, run_attempt: MAX_ATTEMPTS }, starvedJob),
    false,
  );
  assert.equal(
    shouldRequeue({ ...starvedRun, run_attempt: MAX_ATTEMPTS - 1 }, starvedJob),
    true,
  );
});

test('an unfinished run is not touched', () => {
  assert.equal(
    shouldRequeue({ ...starvedRun, status: 'in_progress' }, starvedJob),
    false,
  );
});

test('a run without the iOS build job is skipped', () => {
  assert.equal(shouldRequeue(starvedRun, undefined), false);
});

test('a run older than the recency window is left alone', () => {
  const tooOld = {
    ...starvedRun,
    created_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  };
  const recent = {
    ...starvedRun,
    created_at: new Date(Date.now() - 1 * 3_600_000).toISOString(),
  };
  assert.equal(RECENCY_HOURS, 2);
  assert.equal(withinRecency(tooOld), false);
  assert.equal(withinRecency(recent), true);
  assert.equal(withinRecency(starvedRun), true);
  assert.deepEqual(
    planRequeues([{ run: tooOld, job: starvedJob }]).requeue,
    [],
  );
  assert.equal(
    planRequeues([{ run: recent, job: starvedJob }]).requeue.length,
    1,
  );
});

test('one pass requeues at most MAX_REQUEUES_PER_PASS runs', () => {
  const scanned = Array.from({ length: MAX_REQUEUES_PER_PASS + 2 }, (_, i) => ({
    run: { ...starvedRun, id: i + 1 },
    job: starvedJob,
  }));
  assert.equal(planRequeues(scanned).requeue.length, MAX_REQUEUES_PER_PASS);
});

/** A `gh` stand-in that records the endpoint of each call and can refuse some. */
function recordingGh(errors = []) {
  const calls = [];
  return {
    calls,
    gh: (args) => {
      calls.push(args.at(-1));
      const error = errors.shift();
      if (error) throw error;
    },
  };
}

const httpError = (status) =>
  Object.assign(new Error('failed to run git: exit status 1'), {
    stderr: `gh: This workflow run cannot be rerun (HTTP ${status})`,
  });

test('the partial endpoint is used when it accepts the run', () => {
  const { calls, gh } = recordingGh();
  assert.equal(requeueRun(42, { repo: 'o/r', gh }), 'failed-jobs');
  assert.deepEqual(calls, ['repos/o/r/actions/runs/42/rerun-failed-jobs']);
});

test('a 4xx from the partial endpoint falls back to a full rerun', () => {
  const { calls, gh } = recordingGh([httpError(422)]);
  assert.equal(requeueRun(42, { repo: 'o/r', gh }), 'full');
  assert.deepEqual(calls, [
    'repos/o/r/actions/runs/42/rerun-failed-jobs',
    'repos/o/r/actions/runs/42/rerun',
  ]);
});

test('a 5xx is not hidden behind a full rerun', () => {
  const { calls, gh } = recordingGh([httpError(500)]);
  assert.throws(
    () => requeueRun(42, { repo: 'o/r', gh }),
    (error) => /HTTP 500/.test(error.stderr),
  );
  assert.deepEqual(calls, ['repos/o/r/actions/runs/42/rerun-failed-jobs']);
});

test('an error without an HTTP status is passed on untouched', () => {
  const noStatus = Object.assign(new Error('gh: not found'), { stderr: '' });
  assert.equal(httpStatus(noStatus), null);
  const { calls, gh } = recordingGh([noStatus]);
  assert.throws(() => requeueRun(42, { repo: 'o/r', gh }), /not found/);
  assert.equal(calls.length, 1);
});

test('planRequeues separates starved jobs from real failures', () => {
  const { requeue, skipped } = planRequeues([
    { run: starvedRun, job: starvedJob },
    {
      run: { ...starvedRun, id: 2 },
      job: {
        conclusion: 'failure',
        runner_name: 'GitHub Actions 1000003100',
        steps: [{ name: 'Build the web bundle', conclusion: 'failure' }],
      },
    },
    {
      run: { ...starvedRun, id: 3, run_attempt: MAX_ATTEMPTS },
      job: starvedJob,
    },
  ]);
  assert.deepEqual(
    requeue.map((entry) => entry.run.id),
    [1],
  );
  assert.deepEqual(
    skipped.map((entry) => entry.run.id),
    [2, 3],
  );
});
