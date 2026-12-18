import assert from 'node:assert/strict';
import test from 'node:test';
import { countProblems, pointProblem, splitPoints } from './validate.js';

const NOW = 1_800_000_000;
const good = {
  id: 'abc123',
  layer: 'air',
  lat: 51.5,
  lon: -0.1,
  alt: 10000,
  heading: 90,
  speed: 220,
  ts: NOW - 5,
};

test('a normal point is kept, with or without optional readings', () => {
  assert.equal(pointProblem(good, NOW), null);
  assert.equal(
    pointProblem({ ...good, alt: null, heading: null, speed: undefined }, NOW),
    null,
  );
  assert.equal(pointProblem({ ...good, lat: 90, lon: -180 }, NOW), null);
});

test('a bad time is refused', () => {
  for (const ts of [NaN, Infinity, -5, '1000', null, undefined, NOW + 86401])
    assert.equal(pointProblem({ ...good, ts }, NOW), 'time', String(ts));
  assert.equal(pointProblem({ ...good, ts: NOW + 3600 }, NOW), null);
});

test('a missing or odd layer is refused', () => {
  for (const layer of [undefined, null, '', 7, 'x'.repeat(65)])
    assert.equal(pointProblem({ ...good, layer }, NOW), 'layer', String(layer));
});

test('a key must be text, whole, and at most 256 bytes', () => {
  for (const id of [
    undefined,
    '',
    12,
    'a\ud800b',
    'a'.repeat(257),
    'é'.repeat(129),
  ])
    assert.equal(
      pointProblem({ ...good, id }, NOW),
      'key',
      String(id).slice(0, 12),
    );
  assert.equal(pointProblem({ ...good, id: 'é'.repeat(128) }, NOW), null);
});

test('a position outside the globe is refused', () => {
  for (const patch of [
    { lat: 91 },
    { lat: -90.1 },
    { lon: 180.5 },
    { lat: NaN },
    { lon: '1' },
  ])
    assert.equal(pointProblem({ ...good, ...patch }, NOW), 'position');
});

test('a reading that is present must be a real number', () => {
  for (const patch of [{ alt: NaN }, { heading: '90' }, { speed: Infinity }])
    assert.equal(pointProblem({ ...good, ...patch }, NOW), 'reading');
});

test('a bad row does not cost the good rows beside it', () => {
  const batch = [good, { ...good, lat: 91 }, { ...good, id: 'b' }, null];
  const { valid, rejected } = splitPoints(batch, NOW);
  assert.deepEqual(
    valid.map((p) => p.id),
    ['abc123', 'b'],
  );
  assert.deepEqual(
    rejected.map((r) => r.problem),
    ['position', 'point'],
  );
  assert.deepEqual(countProblems(rejected), { position: 1, point: 1 });
});
