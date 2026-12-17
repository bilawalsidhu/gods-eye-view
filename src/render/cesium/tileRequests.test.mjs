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

/** A tile request whose server has `slots` slots (0: all taken), as Cesium knows it. */
function onServer(slots, t, { throttle = false } = {}) {
  const serverKey = Cesium.RequestScheduler.getServerKey(
    'https://tiles.example/0/0/0',
  );
  const before = Cesium.RequestScheduler.requestsByServer[serverKey];
  Cesium.RequestScheduler.requestsByServer[serverKey] = slots;
  t.after(() => {
    if (before === undefined)
      delete Cesium.RequestScheduler.requestsByServer[serverKey];
    else Cesium.RequestScheduler.requestsByServer[serverKey] = before;
  });
  const request = new Cesium.Request({
    throttle,
    throttleByServer: true,
    type: Cesium.RequestType.IMAGERY,
  });
  request.serverKey = serverKey;
  return request;
}

test('a tile its server has no slot for is declined before anything is made for it', (t) => {
  const request = onServer(0, t);
  let ran = 0;
  assert.equal(serverFull(request), true);
  const answer = scheduleFetch(request, 'https://tiles.example/1/2/3', () => {
    ran += 1;
    return Promise.resolve('tile');
  });
  assert.equal(answer, undefined);
  assert.equal(ran, 0);
  // Not handed to the scheduler: left as it was.
  assert.equal(request.url, undefined);
  assert.equal(request.requestFunction, undefined);
});

test('a tile with a free slot is fetched, its controller made as the fetch starts', async (t) => {
  const request = onServer(4, t);
  assert.equal(serverFull(request), false);
  const controllers = [];
  const answer = scheduleFetch(request, 'https://tiles.example/1/2/3', (c) => {
    controllers.push(c);
    return Promise.resolve('tile');
  });
  assert.equal(controllers.length, 1);
  assert.equal(await answer, 'tile');
  assert.equal(controllers[0].signal.aborted, false);
});

test('a request cancelled as it fetches aborts its fetch', async (t) => {
  const request = onServer(4, t);
  let signal;
  const answer = scheduleFetch(request, 'https://tiles.example/1/2/4', (c) => {
    signal = c.signal;
    return new Promise((resolve, reject) =>
      c.signal.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  });
  request.cancelFunction();
  assert.equal(signal.aborted, true);
  await assert.rejects(answer, /aborted/);
});

test('a queued request cancelled before it starts has nothing to abort', async (t) => {
  const request = onServer(4, t, { throttle: true });
  let ran = 0;
  const answer = scheduleFetch(request, 'https://tiles.example/1/2/5', () => {
    ran += 1;
    return Promise.resolve('tile');
  });
  assert.ok(answer, 'queued by the scheduler');
  request.cancel();
  // The scheduler's sweep cancels it: its cancelFunction runs, unstarted.
  Cesium.RequestScheduler.update();
  await assert.rejects(answer);
  assert.equal(ran, 0);
});

test('a request Cesium has not scheduled yet is left to Cesium', (t) => {
  const request = onServer(0, t);
  request.serverKey = undefined;
  assert.equal(serverFull(request), false);
});
