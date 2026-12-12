import assert from 'node:assert/strict';
import test from 'node:test';

import { withRetry } from './retryFetch.js';

/** A fetch answering from `answers` in turn, recording each call. */
function scripted(answers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = answers[calls.length - 1];
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next() : next;
  };
  return { fetchImpl, calls };
}

function clock() {
  let at = 0;
  const slept = [];
  return {
    slept,
    now: () => at,
    sleep: async (ms) => {
      slept.push(ms);
      at += ms;
    },
  };
}

const status = (code, headers = {}) =>
  new Response(code === 204 ? null : 'x', { status: code, headers });

test('a throttled request waits as long as Retry-After asks and tries again', async () => {
  const { fetchImpl, calls } = scripted([
    status(429, { 'Retry-After': '2' }),
    status(200),
  ]);
  const time = clock();
  const response = await withRetry(fetchImpl, { ...time, random: () => 0.5 })(
    'https://example.test/a',
    { headers: { X: '1' } },
  );
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert.deepEqual(time.slept, [2000]);
  assert.deepEqual(calls[1].init, { headers: { X: '1' } });
});

test('503, 502, 504 and 500 back off exponentially without a Retry-After', async () => {
  for (const code of [500, 502, 503, 504]) {
    const { fetchImpl, calls } = scripted([
      status(code),
      status(code),
      status(206),
    ]);
    const time = clock();
    const response = await withRetry(fetchImpl, { ...time, random: () => 0.5 })(
      'u',
    );
    assert.equal(response.status, 206, String(code));
    assert.equal(calls.length, 3);
    assert.deepEqual(time.slept, [500, 1000]);
  }
});

test('other failures come back at once, without a retry', async () => {
  for (const code of [400, 403, 404, 416]) {
    const { fetchImpl, calls } = scripted([status(code), status(200)]);
    const time = clock();
    const response = await withRetry(fetchImpl, time)('u');
    assert.equal(response.status, code);
    assert.equal(calls.length, 1);
    assert.deepEqual(time.slept, []);
  }
});

test('after the last attempt the last throttled answer is returned for the caller to report', async () => {
  const { fetchImpl, calls } = scripted([
    status(503),
    status(503),
    status(503),
  ]);
  const time = clock();
  const response = await withRetry(fetchImpl, { ...time, random: () => 0.5 })(
    'u',
  );
  assert.equal(response.status, 503);
  assert.equal(calls.length, 3);
});

test('a Retry-After longer than the budget left is not waited out', async () => {
  const { fetchImpl, calls } = scripted([
    status(429, { 'Retry-After': '3600' }),
    status(200),
  ]);
  const time = clock();
  const response = await withRetry(fetchImpl, time)('u');
  assert.equal(response.status, 429);
  assert.equal(calls.length, 1);
  assert.deepEqual(time.slept, []);
});

test('a network failure is tried once more, an abort never', async () => {
  const net = scripted([new TypeError('Failed to fetch'), status(200)]);
  const time = clock();
  const ok = await withRetry(net.fetchImpl, { ...time, random: () => 0.5 })(
    'u',
  );
  assert.equal(ok.status, 200);
  assert.equal(net.calls.length, 2);

  const abort = new DOMException('stopped', 'AbortError');
  const aborted = scripted([abort, status(200)]);
  await assert.rejects(withRetry(aborted.fetchImpl, clock())('u'), abort);
  assert.equal(aborted.calls.length, 1);
});

test('an abort during the wait stops the retry', async () => {
  const controller = new AbortController();
  const { fetchImpl, calls } = scripted([status(503), status(200)]);
  const retrying = withRetry(fetchImpl, {
    sleep: async () => controller.abort(),
    now: () => 0,
  });
  await assert.rejects(
    retrying('u', { signal: controller.signal }),
    (error) => error.name === 'AbortError',
  );
  assert.equal(calls.length, 1);
});

test('the default wait ends early when the request is aborted', async (t) => {
  // The 5 s wait's timer never fires here: only the abort can end it.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const { fetchImpl, calls } = scripted([status(429, { 'Retry-After': '5' })]);
  const pending = withRetry(fetchImpl)('u', { signal: controller.signal });
  let error = null;
  pending.catch((reason) => {
    error = reason;
  });
  while (calls.length === 0) await Promise.resolve();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(error, null, 'still waiting before the abort');
  controller.abort();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(error?.name, 'AbortError');
  assert.equal(calls.length, 1);
});

test('a 429 whose Retry-After the browser cannot read backs off 2 s, then 4 s', async () => {
  // Cross-origin answers hide Retry-After unless the host exposes it, and
  // none of the imagery hosts does: a throttle is waited out longer.
  const { fetchImpl, calls } = scripted([
    status(429),
    status(429),
    status(200),
  ]);
  const time = clock();
  const response = await withRetry(fetchImpl, { ...time, random: () => 0.5 })(
    'u',
  );
  assert.equal(response.status, 200);
  assert.equal(calls.length, 3);
  assert.deepEqual(time.slept, [2000, 4000]);
});

test('a thrown error is tried only once more: a blocker or CORS refusal does not heal', async () => {
  const blocked = new TypeError('Failed to fetch');
  const { fetchImpl, calls } = scripted([blocked, blocked, status(200)]);
  await assert.rejects(
    withRetry(fetchImpl, { ...clock(), random: () => 0.5 })('u'),
    blocked,
  );
  assert.equal(calls.length, 2);
});

test('a wait that overruns the budget (a suspended tab) returns the busy answer, unread, instead of asking again', async () => {
  const { fetchImpl, calls } = scripted([status(503), status(200)]);
  let at = 0;
  const response = await withRetry(fetchImpl, {
    now: () => at,
    // The tab slept for a minute during the 0.5 s backoff.
    sleep: async () => {
      at += 60_000;
    },
    random: () => 0.5,
  })('u');
  assert.equal(calls.length, 1);
  assert.equal(response.status, 503);
  assert.equal(await response.text(), 'x');
});

test('a dropped connection after a busy answer still gets its one retry', async () => {
  const { fetchImpl, calls } = scripted([
    status(503),
    new TypeError('Failed to fetch'),
    status(206),
  ]);
  const response = await withRetry(fetchImpl, {
    ...clock(),
    random: () => 0.5,
  })('u');
  assert.equal(response.status, 206);
  assert.equal(calls.length, 3);
});

test('the next attempt does not wait for the old answer’s body to be thrown away', async () => {
  let at = 0;
  const calls = [];
  const slowBody = {
    status: 503,
    headers: new Headers(),
    // A cancel that takes a second; the budget and abort checks must stay
    // right before the next fetch.
    body: {
      cancel: () =>
        new Promise((resolve) => {
          setTimeout(() => {
            at += 1000;
            resolve();
          }, 0);
        }),
    },
  };
  const fetchImpl = async () => {
    calls.push(at);
    return calls.length === 1 ? slowBody : status(200);
  };
  const response = await withRetry(fetchImpl, {
    now: () => at,
    sleep: async (ms) => {
      at += ms;
    },
    random: () => 0.5,
    budgetMs: 1000,
  })('u');
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [0, 500], 'the retry starts at the end of the wait');
});
