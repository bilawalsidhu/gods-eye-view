import test from 'node:test';
import assert from 'node:assert/strict';

import { createCogClient } from './cogClient.js';

/** A fake worker that records what it is sent; `answer` plays the worker. */
function fakeWorkers() {
  const workers = [];
  const createWorker = () => {
    const worker = {
      posted: [],
      terminated: false,
      onmessage: null,
      onerror: null,
      postMessage(message) {
        this.posted.push(message);
      },
      terminate() {
        this.terminated = true;
      },
      answer(data) {
        this.onmessage?.({ data });
      },
    };
    workers.push(worker);
    return worker;
  };
  return { workers, createWorker };
}

const TILE_REQUEST = {
  tile: { x: 1, y: 2, z: 3 },
  scenes: [{ id: 'a' }],
};

test('no worker is created until the first request', async () => {
  const { workers, createWorker } = fakeWorkers();
  const client = createCogClient({ createWorker });
  assert.equal(workers.length, 0);
  const pending = client.tile(TILE_REQUEST);
  assert.equal(workers.length, 1);
  const second = client.tile(TILE_REQUEST);
  assert.equal(workers.length, 1, 'one worker serves every request');
  const [a, b] = workers[0].posted;
  assert.deepEqual(b.scenes, TILE_REQUEST.scenes);
  assert.equal('sceneSet' in b, false);
  assert.notEqual(a.id, b.id);
  workers[0].answer({ id: a.id, ok: true, bytes: null, drawn: false });
  workers[0].answer({ id: b.id, ok: true, bytes: null, drawn: false });
  await Promise.all([pending, second]);
});

test("a tile request resolves with the worker's bytes", async () => {
  const { workers, createWorker } = fakeWorkers();
  const client = createCogClient({ createWorker });
  const pending = client.tile(TILE_REQUEST);
  const [sent] = workers[0].posted;
  assert.equal(sent.type, 'tile');
  assert.deepEqual(sent.tile, TILE_REQUEST.tile);
  assert.deepEqual(sent.scenes, TILE_REQUEST.scenes);
  const bytes = new ArrayBuffer(4);
  workers[0].answer({ id: sent.id, ok: true, bytes, drawn: true });
  const result = await pending;
  assert.equal(result.bytes, bytes);
  assert.equal(result.drawn, true);
});

test('thumbnail and export post their own types', async () => {
  const { workers, createWorker } = fakeWorkers();
  const client = createCogClient({ createWorker });
  const thumb = client.thumbnail({ box: {}, scenes: [], size: 128 });
  const file = client.exportImage({ box: {}, scenes: [] });
  const [t, e] = workers[0].posted;
  assert.equal(t.type, 'thumbnail');
  assert.equal(e.type, 'export');
  workers[0].answer({
    id: e.id,
    ok: true,
    bytes: new ArrayBuffer(1),
    drawn: true,
  });
  assert.equal((await file).drawn, true);
  workers[0].answer({ id: t.id, ok: false, error: 'not implemented' });
  await assert.rejects(thumb, /not implemented/);
});

test('a failed request rejects with the worker error', async () => {
  const { workers, createWorker } = fakeWorkers();
  const client = createCogClient({ createWorker });
  const pending = client.tile(TILE_REQUEST);
  const [sent] = workers[0].posted;
  workers[0].answer({ id: sent.id, ok: false, error: 'HTTP 404' });
  await assert.rejects(pending, (error) => {
    assert.equal(error.name, 'Error');
    assert.match(error.message, /HTTP 404/);
    return true;
  });
});

test('an aborted request posts cancel and rejects with AbortError', async () => {
  const { workers, createWorker } = fakeWorkers();
  const client = createCogClient({ createWorker });
  const controller = new AbortController();
  const pending = client.tile(TILE_REQUEST, controller.signal);
  const [sent] = workers[0].posted;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(workers[0].posted[1], { id: sent.id, type: 'cancel' });
  // The worker's late answers for that id are ignored.
  workers[0].answer({ id: sent.id, ok: false, cancelled: true });
  workers[0].answer({ id: sent.id, ok: true, bytes: null, drawn: false });
});

test('an already aborted signal rejects without posting', async () => {
  const { workers, createWorker } = fakeWorkers();
  const client = createCogClient({ createWorker });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(client.tile(TILE_REQUEST, controller.signal), {
    name: 'AbortError',
  });
  assert.equal(workers.length, 0);
});

test('a cancelled answer rejects with AbortError', async () => {
  const { workers, createWorker } = fakeWorkers();
  const client = createCogClient({ createWorker });
  const pending = client.tile(TILE_REQUEST);
  const [sent] = workers[0].posted;
  workers[0].answer({ id: sent.id, ok: false, cancelled: true });
  await assert.rejects(pending, { name: 'AbortError' });
});

test('destroy terminates the worker and rejects what is pending', async () => {
  const { workers, createWorker } = fakeWorkers();
  const client = createCogClient({ createWorker });
  const a = client.tile(TILE_REQUEST);
  const b = client.exportImage({ box: {}, scenes: [] });
  client.destroy();
  assert.equal(workers[0].terminated, true);
  await assert.rejects(a);
  await assert.rejects(b);
  await assert.rejects(client.tile(TILE_REQUEST));
  assert.equal(workers.length, 1, 'no worker after destroy');
});

test('a worker that fails rejects what is pending and is replaced', async () => {
  const { workers, createWorker } = fakeWorkers();
  const client = createCogClient({ createWorker });
  const pending = client.tile(TILE_REQUEST);
  workers[0].onerror?.({ message: 'module failed to load' });
  await assert.rejects(pending, /module failed to load/);
  assert.equal(workers[0].terminated, true);
  const next = client.tile(TILE_REQUEST);
  assert.equal(workers.length, 2);
  const [sent] = workers[1].posted;
  workers[1].answer({ id: sent.id, ok: true, bytes: null, drawn: false });
  assert.equal((await next).drawn, false);
});

test('a worker that cannot be created rejects instead of throwing', async () => {
  let attempts = 0;
  const client = createCogClient({
    createWorker: () => {
      attempts++;
      throw new Error('Worker blocked');
    },
  });
  let pending;
  assert.doesNotThrow(() => {
    pending = client.tile(TILE_REQUEST);
  });
  await assert.rejects(pending, /Worker blocked/);
  await assert.rejects(client.tile(TILE_REQUEST), /Worker blocked/);
  assert.equal(attempts, 2, 'the next request tries again');
});

test('close rejects pending calls as aborted and the next call starts a new worker', async () => {
  const { workers, createWorker } = fakeWorkers();
  const client = createCogClient({ createWorker });
  const first = client.tile(TILE_REQUEST);
  client.close();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(workers[0].terminated, true);
  const next = client.tile(TILE_REQUEST);
  assert.equal(workers.length, 2);
  workers[1].answer({ id: workers[1].posted[0].id, ok: true });
  assert.deepEqual(await next, { bytes: null, drawn: false });
  client.destroy();
});

test("a cloud request posts its type and resolves the worker's result", async () => {
  const { workers, createWorker } = fakeWorkers();
  const client = createCogClient({ createWorker });
  const pending = client.cloud({ box: { west: 1 }, scenes: [{ id: 'a' }] });
  const [sent] = workers[0].posted;
  assert.equal(sent.type, 'cloud');
  assert.deepEqual(sent.box, { west: 1 });
  const result = { cloudPct: 12, snowPct: 0, validPx: 9 };
  workers[0].answer({ id: sent.id, ok: true, result });
  assert.deepEqual((await pending).result, result);
});
