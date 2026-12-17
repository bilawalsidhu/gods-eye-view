import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  scheduleFetch,
  serverFull,
  withTileRequestHook,
} from './tileRequests.js';

class Provider {
  constructor() {
    this._tilingScheme = { name: 'geographic' };
    this.calls = [];
  }
  get tilingScheme() {
    return this._tilingScheme;
  }
  get credit() {
    return 'stock';
  }
  requestImage(x, y, level, request) {
    this.calls.push([x, y, level, request]);
    return Promise.resolve({ x, y, level });
  }
}

test('the hook decides each tile request and issues it on the provider', async () => {
  const provider = new Provider();
  const seen = [];
  const hooked = withTileRequestHook(provider, {
    requestImage: (tile, issue) => {
      seen.push(tile);
      return tile.level > 3 ? undefined : issue();
    },
  });
  const request = {};
  assert.deepEqual(await hooked.requestImage(1, 2, 3, request), {
    x: 1,
    y: 2,
    level: 3,
  });
  assert.equal(hooked.requestImage(1, 2, 4), undefined, 'deferred');
  assert.deepEqual(seen, [
    { x: 1, y: 2, level: 3, request },
    { x: 1, y: 2, level: 4, request: undefined },
  ]);
  assert.deepEqual(provider.calls, [[1, 2, 3, request]]);
});

test('the provider itself is left untouched and still read through', () => {
  const provider = new Provider();
  const own = Object.getOwnPropertyNames(provider);
  let credit = 'first';
  const hooked = withTileRequestHook(provider, {
    requestImage: (_tile, issue) => issue(),
    credit: () => credit,
  });
  assert.deepEqual(Object.getOwnPropertyNames(provider), own);
  assert.equal(provider.requestImage, Provider.prototype.requestImage);
  assert.equal(provider.credit, 'stock');
  assert.equal(hooked.tilingScheme, provider.tilingScheme);
  assert.equal(hooked.credit, 'first');
  credit = 'refreshed';
  assert.equal(hooked.credit, 'refreshed', 'read every time');
});

test('without hooks the provider answers as it is', () => {
  const provider = new Provider();
  const hooked = withTileRequestHook(provider);
  hooked.requestImage(0, 0, 0);
  assert.equal(provider.calls.length, 1);
  assert.equal(hooked.credit, 'stock');
});

const URL = 'https://tiles.example/1/2/3';

/**
 * A new tile request (as Cesium makes for every attempt, with no server key
 * yet) whose server has `slots` slots, 0 when all are taken. The scheduler
 * is reset after the test.
 */
function onServer(slots, t, { throttle = false } = {}) {
  const serverKey = Cesium.RequestScheduler.getServerKey(URL);
  Cesium.RequestScheduler.requestsByServer[serverKey] = slots;
  t.after(() => {
    delete Cesium.RequestScheduler.requestsByServer[serverKey];
    Cesium.RequestScheduler.clearForSpecs();
  });
  return new Cesium.Request({
    throttle,
    throttleByServer: true,
    type: Cesium.RequestType.IMAGERY,
  });
}

/** Counts the AbortControllers made during the test. */
function countControllers(t) {
  const Original = globalThis.AbortController;
  const made = { count: 0 };
  globalThis.AbortController = class extends Original {
    constructor() {
      super();
      made.count += 1;
    }
  };
  t.after(() => {
    globalThis.AbortController = Original;
  });
  return made;
}

test('a new tile request its server has no slot for is declined before anything is made for it', (t) => {
  const request = onServer(0, t);
  const made = countControllers(t);
  let ran = 0;
  assert.equal(serverFull(request, URL), true);
  const answer = scheduleFetch(request, URL, () => {
    ran += 1;
    return Promise.resolve('tile');
  });
  assert.equal(answer, undefined);
  assert.equal(ran, 0);
  assert.equal(made.count, 0);
  // Not handed to the scheduler.
  assert.equal(request.requestFunction, undefined);
});

test('a data: or blob: tile is never declined here: Cesium asks no server for it', (t) => {
  const request = onServer(0, t);
  // The key Cesium would give such a URL, its slots taken too.
  const none = Cesium.RequestScheduler.getServerKey(
    'data:image/png;base64,AAAA',
  );
  Cesium.RequestScheduler.requestsByServer[none] = 0;
  t.after(() => delete Cesium.RequestScheduler.requestsByServer[none]);
  assert.equal(serverFull(request, 'data:image/png;base64,AAAA'), false);
  assert.equal(serverFull(request, 'blob:https://tiles.example/1-2'), false);
});

test('a tile with a free slot is fetched, its controller made as the fetch starts', async (t) => {
  const request = onServer(4, t);
  const made = countControllers(t);
  assert.equal(serverFull(request, URL), false);
  const answer = scheduleFetch(request, URL, () => Promise.resolve('tile'));
  assert.equal(made.count, 1);
  assert.equal(await answer, 'tile');
});

test('a queued request makes no controller until it starts, and none if cancelled first', async (t) => {
  const request = onServer(4, t, { throttle: true });
  const made = countControllers(t);
  let ran = 0;
  const answer = scheduleFetch(request, URL, () => {
    ran += 1;
    return Promise.resolve('tile');
  });
  assert.ok(answer, 'queued by the scheduler');
  assert.equal(made.count, 0);
  request.cancel();
  // The scheduler's sweep cancels it: its cancelFunction runs, unstarted.
  Cesium.RequestScheduler.update();
  await assert.rejects(answer);
  assert.equal(request.state, Cesium.RequestState.CANCELLED);
  assert.equal(ran, 0);
  assert.equal(made.count, 0);
});

test('a request Cesium cancels as it fetches aborts its fetch', async (t) => {
  const request = onServer(4, t, { throttle: true });
  let signal;
  const answer = scheduleFetch(request, URL, (c) => {
    signal = c.signal;
    return new Promise(() => {});
  });
  // Started by the scheduler's sweep, then cancelled on the next.
  Cesium.RequestScheduler.update();
  assert.equal(request.state, Cesium.RequestState.ACTIVE);
  request.cancel();
  Cesium.RequestScheduler.update();
  await assert.rejects(answer);
  assert.equal(request.state, Cesium.RequestState.CANCELLED);
  assert.equal(signal.aborted, true);
});

test("a server Cesium's scheduler forgot (reset) is not taken as full", (t) => {
  const first = onServer(4, t);
  assert.equal(serverFull(first, URL), false);
  Cesium.RequestScheduler.clearForSpecs();
  // A new request, its server not registered again by anyone.
  const after = new Cesium.Request({
    throttle: false,
    throttleByServer: true,
    type: Cesium.RequestType.IMAGERY,
  });
  assert.equal(serverFull(after, URL), false);
});
