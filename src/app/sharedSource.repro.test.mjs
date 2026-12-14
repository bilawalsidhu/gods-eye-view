import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplicationRecentImagery } from './layers/recentImagery.js';
import { createRecentImagerySource } from '../layers/recentImagery/source.js';

function countTerminations(t) {
  const realWorker = globalThis.Worker;
  let terminated = 0;
  globalThis.Worker = class {
    postMessage({ id }) {
      setTimeout(() =>
        this.onmessage?.({ data: { id, ok: true, bytes: null, drawn: false } }),
      );
    }
    terminate() {
      terminated++;
    }
  };
  t.after(() => {
    globalThis.Worker = realWorker;
  });
  return () => terminated;
}

test('a source shared by two imagery layers survives the first teardown', async (t) => {
  const terminations = countTerminations(t);
  const source = createRecentImagerySource();
  const first = createApplicationRecentImagery({ source });
  const second = createApplicationRecentImagery({ source });
  const request = { tile: { x: 0, y: 0, z: 1 }, scenes: [] };
  await source.cog.tile(request);
  first.destroy();
  assert.equal(
    terminations(),
    0,
    'the first teardown terminated the shared worker',
  );
  assert.deepEqual(await source.cog.tile(request), {
    bytes: null,
    drawn: false,
  });
  second.destroy();
});

test('a source whose layers were all destroyed serves the next one', async (t) => {
  const terminations = countTerminations(t);
  const source = createRecentImagerySource();
  const first = createApplicationRecentImagery({ source });
  const request = { tile: { x: 0, y: 0, z: 1 }, scenes: [] };
  await source.cog.tile(request);
  first.destroy();
  assert.equal(terminations(), 1);
  const second = createApplicationRecentImagery({ source });
  assert.deepEqual(await source.cog.tile(request), {
    bytes: null,
    drawn: false,
  });
  second.destroy();
});
