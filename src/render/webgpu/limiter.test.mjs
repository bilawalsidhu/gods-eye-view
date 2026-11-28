// Self-check of the request limiter: node --test src/render/webgpu/limiter.test.mjs
import assert from 'node:assert/strict';
import { createLimiter } from './limiter.js';

const run = createLimiter(2);
let active = 0;
let peak = 0;
const task = (ms) => async () => {
  active++;
  peak = Math.max(peak, active);
  await new Promise((r) => setTimeout(r, ms));
  active--;
  return ms;
};

const stale = new AbortController();
const jobs = [
  run(task(20)),
  run(task(20)),
  run(task(5), stale.signal), // waits, then is aborted before it starts
  run(task(5)),
  run(task(5)),
];
stale.abort();
const results = await Promise.allSettled(jobs);
assert.equal(peak, 2, 'never more than 2 at once');
assert.equal(results[2].status, 'rejected', 'aborted waiter is dropped');
assert.deepEqual(
  results.filter((r) => r.status === 'fulfilled').map((r) => r.value),
  [20, 20, 5, 5],
  'the others still run after the dropped one',
);
console.log('ok: limiter peak 2, aborted waiter dropped, queue drains');
