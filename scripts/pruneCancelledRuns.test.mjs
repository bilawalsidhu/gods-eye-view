import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DELETION_AGE_DAYS,
  MAX_DELETIONS,
  REPORT_AGE_DAYS,
  ageInDays,
  planCleanup,
} from './prune-cancelled-runs.mjs';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const DAY_MS = 86_400_000;
const daysAgo = (days) => new Date(NOW - days * DAY_MS).toISOString();
const run = (id, conclusion, days) => ({
  id,
  conclusion,
  created_at: daysAgo(days),
  name: 'ci',
});

const ids = (runs) => runs.map((r) => r.id);

test('a cancelled run older than 30 days is deleted', () => {
  const { remove, report } = planCleanup([run(1, 'cancelled', 31)], NOW);
  assert.deepEqual(ids(remove), [1]);
  assert.deepEqual(ids(report), []);
});

test('a cancelled run younger than 30 days is left alone', () => {
  const { remove } = planCleanup([run(1, 'cancelled', 29)], NOW);
  assert.deepEqual(ids(remove), []);
});

test('30 days exactly is not "older than 30 days"', () => {
  const { remove } = planCleanup([run(1, 'cancelled', 30)], NOW);
  assert.deepEqual(ids(remove), []);
});

test('a cancelled run older than 90 days is still deleted, not only reported', () => {
  const { remove, report } = planCleanup([run(1, 'cancelled', 120)], NOW);
  assert.deepEqual(ids(remove), [1]);
  assert.deepEqual(ids(report), []);
});

test('a failed run is never deleted, however old', () => {
  const { remove, report } = planCleanup([run(1, 'failure', 400)], NOW);
  assert.deepEqual(ids(remove), []);
  assert.deepEqual(ids(report), [1]);
});

test('a failed run older than 30 but younger than 90 days is neither deleted nor reported', () => {
  const { remove, report } = planCleanup([run(1, 'failure', 45)], NOW);
  assert.deepEqual(ids(remove), []);
  assert.deepEqual(ids(report), []);
});

test('an old successful run is reported and kept', () => {
  const { remove, report } = planCleanup([run(1, 'success', 100)], NOW);
  assert.deepEqual(ids(remove), []);
  assert.deepEqual(ids(report), [1]);
});

test('only cancelled runs ever reach the delete list', () => {
  const runs = [
    run(1, 'cancelled', 60),
    run(2, 'failure', 60),
    run(3, 'success', 60),
    run(4, 'skipped', 60),
    run(5, 'timed_out', 60),
    run(6, 'cancelled', 5),
  ];
  const { remove } = planCleanup(runs, NOW);
  assert.deepEqual(ids(remove), [1]);
});

test('age is measured from created_at', () => {
  assert.equal(ageInDays(run(1, 'cancelled', 10), NOW), 10);
});

test('a run without a readable created_at is refused rather than guessed', () => {
  assert.throws(
    () => ageInDays({ id: 1, created_at: 'not a date' }, NOW),
    /no readable created_at/,
  );
});

test('the deletion cap is a positive bound', () => {
  assert.ok(Number.isInteger(MAX_DELETIONS) && MAX_DELETIONS > 0);
  assert.ok(REPORT_AGE_DAYS > DELETION_AGE_DAYS);
});
