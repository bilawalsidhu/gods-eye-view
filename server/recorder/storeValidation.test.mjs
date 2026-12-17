import assert from 'node:assert/strict';
import test from 'node:test';
import { openHistoryStore } from './store.js';

const now = Math.floor(Date.now() / 1000);
const good = {
  id: 'a',
  layer: 'air',
  lat: 1,
  lon: 2,
  alt: 0,
  heading: 0,
  speed: 0,
  ts: now,
};
const rows = (s) => Number(s.range().count);

test('a repeat is counted as a repeat, and the first write wins', () => {
  const s = openHistoryStore(':memory:');
  assert.deepEqual(s.insertMany([good]), {
    written: 1,
    repeats: 0,
    rejected: {},
  });
  const again = s.insertMany([{ ...good, lat: 9 }]);
  assert.deepEqual(again, { written: 0, repeats: 1, rejected: {} });
  assert.equal(rows(s), 1);
  s.close();
});

test('a bad row is refused and counted, and its neighbours are kept', () => {
  const s = openHistoryStore(':memory:');
  const result = s.insertMany([
    good,
    { ...good, id: 'b', ts: NaN },
    { ...good, id: 'c', layer: undefined },
    { ...good, id: 'd', lat: 91 },
    { ...good, id: 'e\ud800' },
    { ...good, id: 'f' },
  ]);
  assert.equal(result.written, 2);
  assert.deepEqual(result.rejected, { time: 1, layer: 1, position: 1, key: 1 });
  assert.equal(rows(s), 2);
  s.close();
});
