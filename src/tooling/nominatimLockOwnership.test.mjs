import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  createGateStateStore,
  createNominatimGate,
  PUBLIC_NOMINATIM_SEARCH,
} from '../../server/providers/regional/nominatimGate.js';

const moduleUrl = new URL(
  '../../server/providers/regional/nominatimGate.js',
  import.meta.url,
).href;

function startModule(script) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = [];
  const waiters = [];
  let stdout = '';
  let stderr = '';

  const publish = (line) => {
    lines.push(line);
    for (const waiter of [...waiters]) {
      if (!line.startsWith(waiter.prefix)) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve(line);
    }
  };

  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    const parts = stdout.split('\n');
    stdout = parts.pop();
    for (const line of parts) publish(line);
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.once('close', () => {
    for (const waiter of waiters.splice(0))
      waiter.reject(
        new Error(`exited before ${waiter.prefix}; stderr: ${stderr.trim()}`),
      );
  });

  return {
    child,
    lines,
    // The line, or a rejection once the child has exited without it.
    waitFor(prefix) {
      const existing = lines.find((line) => line.startsWith(prefix));
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        waiters.push({ prefix, resolve, reject });
      });
    },
    exited: new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({ code, signal }));
    }),
  };
}

function holderScript(lockFile) {
  return `
    import { DatabaseSync } from 'node:sqlite';
    const database = new DatabaseSync(${JSON.stringify(lockFile)});
    database.exec('BEGIN IMMEDIATE');
    process.stdout.write('LOCKED\\n');
    process.stdin.once('data', () => {
      database.exec('ROLLBACK');
      database.close();
      process.stdout.write('RELEASED\\n');
    });
    process.stdin.resume();
  `;
}

function throwingHolderScript(lockFile) {
  return `
    import { DatabaseSync } from 'node:sqlite';
    const database = new DatabaseSync(${JSON.stringify(lockFile)});
    database.exec('BEGIN IMMEDIATE');
    process.stdout.write('LOCKED\\n');
    process.stdin.once('data', () => {
      throw new Error('holder failed while holding the lock');
    });
    process.stdin.resume();
  `;
}

function contenderScript(stateFile, lockWaitMs) {
  return `
    const { createGateStateStore } = await import(${JSON.stringify(moduleUrl)});
    const store = createGateStateStore({
      file: ${JSON.stringify(stateFile)},
      lockWaitMs: ${lockWaitMs},
      onError: () => {},
    });
    process.stdout.write('ATTEMPTING\\n', async () => {
      const result = await store.dispatch(
        '2026-10-01',
        { clock: () => 1000, dailyCap: 50, minSpacingMs: 1100 },
        () => Promise.resolve(),
      );
      delete result.value;
      process.stdout.write('RESULT:' + JSON.stringify(result) + '\\n');
    });
  `;
}

test('a crashed lock owner cannot delete or bypass a successor lock', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-nominatim-lock-'));
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock.sqlite`;
  const children = [];
  t.after(() => {
    for (const process of children) {
      if (process.exitCode == null && process.signalCode == null)
        process.kill();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const crashedOwner = startModule(holderScript(lockFile));
  children.push(crashedOwner.child);
  await crashedOwner.waitFor('LOCKED');
  const originalLock = fs.statSync(lockFile);

  const blockedByCrashedOwner = startModule(contenderScript(stateFile, 0));
  children.push(blockedByCrashedOwner.child);
  const blockedResult = JSON.parse(
    (await blockedByCrashedOwner.waitFor('RESULT:')).slice('RESULT:'.length),
  );
  assert.equal(blockedResult.status, 'unavailable');
  assert.equal((await blockedByCrashedOwner.exited).code, 0);
  assert.equal(fs.existsSync(stateFile), false);

  crashedOwner.child.kill();
  await crashedOwner.exited;

  const successorOwner = startModule(holderScript(lockFile));
  children.push(successorOwner.child);
  await successorOwner.waitFor('LOCKED');
  assert.equal(fs.statSync(lockFile).ino, originalLock.ino);

  const refused = startModule(contenderScript(stateFile, 0));
  children.push(refused.child);
  const refusedResult = JSON.parse(
    (await refused.waitFor('RESULT:')).slice('RESULT:'.length),
  );
  assert.equal(refusedResult.status, 'unavailable');
  assert.equal((await refused.exited).code, 0);
  assert.equal(
    createGateStateStore({ file: stateFile }).count('2026-10-01'),
    0,
    'a timed-out contender fails closed without spending a public slot',
  );
  assert.equal(fs.statSync(lockFile).ino, originalLock.ino);

  successorOwner.child.stdin.end('release\n');
  await successorOwner.waitFor('RELEASED');
  assert.equal((await successorOwner.exited).code, 0);
  const released = createGateStateStore({ file: stateFile });
  const afterRelease = await released.dispatch(
    '2026-10-01',
    { clock: () => 2200, dailyCap: 50, minSpacingMs: 1100 },
    () => Promise.resolve(),
  );
  assert.equal(afterRelease.status, 'started');
  assert.equal(released.count('2026-10-01'), 1);
  assert.equal(fs.statSync(lockFile).ino, originalLock.ino);
});

test('a dispatch waits out a lock another process holds and still starts', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-nominatim-wait-'));
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock.sqlite`;
  const children = [];
  t.after(() => {
    for (const process of children) {
      if (process.exitCode == null && process.signalCode == null)
        process.kill();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Held well past a short busy timeout, the way a descheduled peer holds it.
  const holdMs = 1500;
  const owner = startModule(holderScript(lockFile));
  children.push(owner.child);
  await owner.waitFor('LOCKED');
  assert.equal(fs.existsSync(stateFile), false, 'nothing is written yet');
  const release = setTimeout(() => owner.child.stdin.end('release\n'), holdMs);
  t.after(() => clearTimeout(release));

  let sent = 0;
  // A timer that keeps firing during the wait proves the process is not blocked.
  let ticks = 0;
  const ticker = setInterval(() => {
    ticks += 1;
  }, 50);
  t.after(() => clearInterval(ticker));
  const startedAt = Date.now();
  const result = await createGateStateStore({ file: stateFile }).dispatch(
    '2026-10-01',
    { clock: () => 1000, dailyCap: 50, minSpacingMs: 1100 },
    () => {
      sent += 1;
      return Promise.resolve();
    },
  );
  const waited = Date.now() - startedAt;
  clearInterval(ticker);
  clearTimeout(release);
  await owner.waitFor('RELEASED');
  assert.equal((await owner.exited).code, 0);

  assert.equal(
    result.status,
    'started',
    'a busy lock is waited out, not refused as unavailable state',
  );
  assert.equal(sent, 1, 'the transport starts exactly once');
  assert.ok(
    waited >= holdMs - 200,
    `the dispatch waited for the lock (${waited}ms)`,
  );
  assert.ok(
    ticks >= 10,
    `the process kept running while the lock was busy (${ticks} ticks)`,
  );
  assert.equal(
    createGateStateStore({ file: stateFile }).count('2026-10-01'),
    1,
    'the waited dispatch spent exactly one public slot',
  );
});

test('an abort during a lock wait never starts the request', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-nominatim-abort-'));
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock.sqlite`;
  const children = [];
  t.after(() => {
    for (const process of children) {
      if (process.exitCode == null && process.signalCode == null)
        process.kill();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const holdMs = 1200;
  const owner = startModule(holderScript(lockFile));
  children.push(owner.child);
  await owner.waitFor('LOCKED');
  const release = setTimeout(() => owner.child.stdin.end('release\n'), holdMs);
  t.after(() => clearTimeout(release));

  // Abort while the child still owns the lock, so the abort lands during the
  // wait itself: dispatch must leave the wait, not sit it out to the deadline.
  const controller = new AbortController();
  const aborted = new Promise((resolve) =>
    setTimeout(() => {
      controller.abort();
      resolve();
    }, 200),
  );
  let sent = 0;
  const startedAt = Date.now();
  const result = await createGateStateStore({ file: stateFile }).dispatch(
    '2026-10-01',
    {
      clock: () => 1000,
      dailyCap: 50,
      minSpacingMs: 1100,
      latestStartAt: 10_000,
      signal: controller.signal,
    },
    () => {
      sent += 1;
      return Promise.resolve();
    },
  );
  const waited = Date.now() - startedAt;
  await aborted;
  clearTimeout(release);
  owner.child.stdin.end('release\n');
  await owner.waitFor('RELEASED');
  assert.equal((await owner.exited).code, 0);

  assert.equal(result.status, 'abandoned', 'the abort wins over the lock wait');
  assert.equal(sent, 0, 'an aborted dispatch never starts the transport');
  assert.ok(waited >= 150, `the abort landed during the wait (${waited}ms)`);
  assert.ok(
    waited < holdMs - 200,
    `the abort ended the wait before the owner released (${waited}ms)`,
  );
  assert.equal(
    createGateStateStore({ file: stateFile }).count('2026-10-01'),
    0,
    'an aborted dispatch spends no public slot',
  );
  assert.equal(
    fs.existsSync(stateFile),
    false,
    'an aborted dispatch writes no state',
  );
});

test('the gate hands its abort signal to the lock wait', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-nominatim-gate-'));
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock.sqlite`;
  const children = [];
  t.after(() => {
    for (const process of children) {
      if (process.exitCode == null && process.signalCode == null)
        process.kill();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const holdMs = 1200;
  const owner = startModule(holderScript(lockFile));
  children.push(owner.child);
  await owner.waitFor('LOCKED');
  const release = setTimeout(() => owner.child.stdin.end('release\n'), holdMs);
  t.after(() => clearTimeout(release));

  const gate = createNominatimGate({
    settings: {
      endpoint: PUBLIC_NOMINATIM_SEARCH,
      isPublic: true,
      dailyCap: 50,
    },
    usage: createGateStateStore({ file: stateFile, onError: () => {} }),
    minSpacingMs: 1100,
    fetchImpl: async () => assert.fail('an abandoned request never fetches'),
  });
  // Abort through the gate while the child owns the lock. The gate must pass
  // the signal into the store, or the wait runs to its 5 s limit.
  const controller = new AbortController();
  const aborted = new Promise((resolve) =>
    setTimeout(() => {
      controller.abort();
      resolve();
    }, 200),
  );
  const startedAt = Date.now();
  await assert.rejects(
    gate.requestJson((endpoint) => `${endpoint}?q=x`, {
      signal: controller.signal,
    }),
    { code: 'NOMINATIM_ABANDONED' },
  );
  const waited = Date.now() - startedAt;
  await aborted;
  clearTimeout(release);
  owner.child.stdin.end('release\n');
  await owner.waitFor('RELEASED');
  assert.equal((await owner.exited).code, 0);

  assert.ok(waited >= 150, `the abort landed during the wait (${waited}ms)`);
  assert.ok(
    waited < holdMs - 200,
    `the gate left the lock wait on the abort (${waited}ms)`,
  );
  assert.equal(
    createGateStateStore({ file: stateFile }).count(
      new Date().toISOString().slice(0, 10),
    ),
    0,
    'the abandoned request spends no public slot',
  );
});

test('a deadline that passes during a lock wait abandons the request', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-nominatim-late-'));
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock.sqlite`;
  const children = [];
  t.after(() => {
    for (const process of children) {
      if (process.exitCode == null && process.signalCode == null)
        process.kill();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const holdMs = 900;
  const owner = startModule(holderScript(lockFile));
  children.push(owner.child);
  await owner.waitFor('LOCKED');
  const release = setTimeout(() => owner.child.stdin.end('release\n'), holdMs);
  t.after(() => clearTimeout(release));

  // The deadline runs on the same clock the wait polls, so it must pass while
  // the child still holds the lock: it is 250 ms out, the hold is 900 ms.
  const startedAt = Date.now();
  let sent = 0;
  const result = await createGateStateStore({ file: stateFile }).dispatch(
    '2026-10-01',
    {
      clock: () => Date.now(),
      dailyCap: 50,
      minSpacingMs: 1100,
      latestStartAt: startedAt + 250,
    },
    () => {
      sent += 1;
      return Promise.resolve();
    },
  );
  const waited = Date.now() - startedAt;
  clearTimeout(release);
  owner.child.stdin.end('release\n');
  await owner.waitFor('RELEASED');
  assert.equal((await owner.exited).code, 0);

  assert.equal(
    result.status,
    'abandoned',
    'a deadline that passes during the lock wait abandons the request',
  );
  assert.ok(waited >= 200, `the wait ran past the deadline (${waited}ms)`);
  assert.ok(
    waited < holdMs - 200,
    `the deadline ended the wait before the owner released (${waited}ms)`,
  );
  assert.equal(sent, 0, 'a request past its deadline never starts');
  assert.equal(
    createGateStateStore({ file: stateFile }).count('2026-10-01'),
    0,
    'an abandoned dispatch spends no public slot',
  );
});

test('a public pause stays authoritative while another process owns the lock', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-nominatim-pause-'));
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock.sqlite`;
  const children = [];
  t.after(() => {
    for (const process of children) {
      if (process.exitCode == null && process.signalCode == null)
        process.kill();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  fs.writeFileSync(
    stateFile,
    JSON.stringify({
      day: '2026-10-01',
      count: 1,
      pausedUntil: 0,
      nextStartAt: 0,
    }),
  );
  const owner = startModule(holderScript(lockFile));
  children.push(owner.child);
  await owner.waitFor('LOCKED');

  const errors = [];
  const blockedWriter = createGateStateStore({
    file: stateFile,
    lockWaitMs: 0,
    onError: (error) => errors.push(error),
  });
  await blockedWriter.pauseUntil(9000);
  assert.equal(errors.length, 1, 'the blocked JSON consolidation is reported');
  assert.equal(
    JSON.parse(fs.readFileSync(stateFile, 'utf8')).pausedUntil,
    0,
    'the lock owner prevents an unsafe JSON overwrite',
  );

  owner.child.stdin.end('release\n');
  await owner.waitFor('RELEASED');
  assert.equal((await owner.exited).code, 0);

  const successor = createGateStateStore({ file: stateFile });
  let sent = 0;
  const send = () => {
    sent += 1;
    return Promise.resolve();
  };
  assert.deepEqual(
    await successor.dispatch(
      '2026-10-01',
      { clock: () => 1000, dailyCap: 50, minSpacingMs: 1100 },
      send,
    ),
    { status: 'paused', retryAfterMs: 8000 },
    'a fresh process observes the pending refusal pause',
  );
  assert.equal(sent, 0, 'a paused dispatch never starts the transport');
  const resumed = await successor.dispatch(
    '2026-10-01',
    { clock: () => 9001, dailyCap: 50, minSpacingMs: 1100 },
    send,
  );
  assert.equal(resumed.status, 'started');
  assert.equal(sent, 1);
  assert.equal(successor.count('2026-10-01'), 2);
  assert.equal(
    fs.readdirSync(dir).some((name) => name.startsWith('state.json.pause.')),
    false,
    'the next successful transaction consolidates and removes the marker',
  );
});

test('a holder that throws while it owns the lock releases the next waiter', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-nominatim-throw-'));
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock.sqlite`;
  const children = [];
  t.after(() => {
    for (const process of children) {
      if (process.exitCode == null && process.signalCode == null)
        process.kill();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // The holder begins a write transaction, then throws inside it without an
  // explicit rollback or close, so only releasing the connection can free it.
  const owner = startModule(throwingHolderScript(lockFile));
  children.push(owner.child);
  await owner.waitFor('LOCKED');

  let sent = 0;
  const startedAt = Date.now();
  const waiting = createGateStateStore({ file: stateFile }).dispatch(
    '2026-10-01',
    { clock: () => 1000, dailyCap: 50, minSpacingMs: 1100 },
    () => {
      sent += 1;
      return Promise.resolve();
    },
  );

  // Let the dispatch settle into its lock wait before the owner throws.
  const throwAt = setTimeout(() => owner.child.stdin.end('fail\n'), 250);
  t.after(() => clearTimeout(throwAt));
  const exited = await owner.exited;
  const result = await waiting;
  const waited = Date.now() - startedAt;

  assert.notEqual(exited.code, 0, 'the holder ended on its thrown error');
  assert.equal(
    result.status,
    'started',
    'the next waiter takes the freed lock',
  );
  assert.equal(sent, 1, 'the next waiter starts exactly once');
  assert.ok(
    waited >= 200,
    `the waiter waited while the holder threw (${waited}ms)`,
  );
  assert.equal(
    createGateStateStore({ file: stateFile }).count('2026-10-01'),
    1,
    'the waiter spent exactly one public slot',
  );
});

test('lock waiters acquire in the order they arrived', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-nominatim-order-'));
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock.sqlite`;
  const children = [];
  t.after(() => {
    for (const process of children) {
      if (process.exitCode == null && process.signalCode == null)
        process.kill();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const holdMs = 400;
  const owner = startModule(holderScript(lockFile));
  children.push(owner.child);
  await owner.waitFor('LOCKED');
  const release = setTimeout(() => owner.child.stdin.end('release\n'), holdMs);
  t.after(() => clearTimeout(release));

  const store = createGateStateStore({ file: stateFile, onError: () => {} });
  const started = [];
  const request = (name, clock) => {
    let sent = 0;
    const result = store.dispatch(
      '2026-10-01',
      { clock, dailyCap: 50, minSpacingMs: 1100 },
      () => {
        sent += 1;
        started.push(name);
        return Promise.resolve();
      },
    );
    return { result, sent: () => sent };
  };

  // Each clock is past the previous one's spacing, so a waiter can only start
  // when it acquires the lock in arrival order. An earlier arrival that gets
  // the lock late would see a later clock and answer `wait` instead.
  const first = request('first', () => 1000);
  const second = request('second', () => 3000);
  const third = request('third', () => 5000);
  const results = await Promise.all([
    first.result,
    second.result,
    third.result,
  ]);
  await owner.waitFor('RELEASED');
  clearTimeout(release);
  assert.equal((await owner.exited).code, 0);

  assert.deepEqual(
    results.map((item) => item.status),
    ['started', 'started', 'started'],
    'each waiter acquires the lock and starts',
  );
  assert.deepEqual(started, ['first', 'second', 'third']);
  assert.deepEqual(
    [first.sent(), second.sent(), third.sent()],
    [1, 1, 1],
    'each waiter started exactly once',
  );
  assert.equal(
    store.count('2026-10-01'),
    3,
    'each waiter spent exactly one public slot',
  );
});

test('an aborted lock waiter does not hold up the next waiter', async (t) => {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'gev-nominatim-abort-next-'),
  );
  const stateFile = path.join(dir, 'state.json');
  const lockFile = `${stateFile}.lock.sqlite`;
  const children = [];
  t.after(() => {
    for (const process of children) {
      if (process.exitCode == null && process.signalCode == null)
        process.kill();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const holdMs = 1000;
  const owner = startModule(holderScript(lockFile));
  children.push(owner.child);
  await owner.waitFor('LOCKED');
  const release = setTimeout(() => owner.child.stdin.end('release\n'), holdMs);
  t.after(() => clearTimeout(release));

  const store = createGateStateStore({ file: stateFile, onError: () => {} });
  const controller = new AbortController();
  let abortedSent = 0;
  let nextSent = 0;
  const startedAt = Date.now();
  const aborted = store.dispatch(
    '2026-10-01',
    {
      clock: () => 1000,
      dailyCap: 50,
      minSpacingMs: 1100,
      signal: controller.signal,
    },
    () => {
      abortedSent += 1;
      return Promise.resolve();
    },
  );
  const next = store.dispatch(
    '2026-10-01',
    { clock: () => 3300, dailyCap: 50, minSpacingMs: 1100 },
    () => {
      nextSent += 1;
      return Promise.resolve();
    },
  );

  // Abort the first waiter while both wait and the owner still holds the lock.
  const abortAt = setTimeout(() => controller.abort(), 200);
  t.after(() => clearTimeout(abortAt));
  const abortedResult = await aborted;
  const abortedAfter = Date.now() - startedAt;
  assert.equal(abortedResult.status, 'abandoned', 'the abort ends the wait');
  assert.equal(abortedSent, 0, 'the aborted waiter never starts');
  assert.ok(
    abortedAfter >= 150,
    `the abort landed during the wait (${abortedAfter}ms)`,
  );
  assert.ok(
    abortedAfter < holdMs - 200,
    `the aborted waiter left before the owner released (${abortedAfter}ms)`,
  );

  const nextResult = await next;
  const nextAfter = Date.now() - startedAt;
  await owner.waitFor('RELEASED');
  clearTimeout(release);
  assert.equal((await owner.exited).code, 0);

  assert.equal(
    nextResult.status,
    'started',
    'the next waiter still gets the lock and starts',
  );
  assert.equal(nextSent, 1, 'the next waiter starts exactly once');
  assert.ok(
    nextAfter >= holdMs - 200,
    `the next waiter waited for the owner to release (${nextAfter}ms)`,
  );
  assert.equal(
    store.count('2026-10-01'),
    1,
    'only the non-aborted waiter spent a public slot',
  );
});
