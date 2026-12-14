import test from 'node:test';
import assert from 'node:assert/strict';
import { directionsRunView } from './directionsRunView.js';

const A = { lat: 37.7955, lon: -122.3937 };
const B = { lat: 37.8077, lon: -122.475 };
const route = {
  distanceM: 9400,
  durationS: 1260,
  geometry: [
    [A.lon, A.lat],
    [B.lon, B.lat],
  ],
  steps: [
    { index: 0, instruction: 'Head north', distanceM: 300, durationS: 40 },
    {
      index: 1,
      instruction: 'Turn left onto Bay Street',
      distanceM: 9100,
      durationS: 1220,
    },
    {
      index: 2,
      instruction: 'Arrive at your destination',
      distanceM: 0,
      durationS: 0,
    },
  ],
  mode: 'car',
};
const base = {
  enabled: true,
  mode: 'car',
  armed: null,
  a: null,
  b: null,
  status: 'idle',
  error: null,
  route: null,
  lastUpdate: null,
  selectedStep: null,
  flightStep: null,
};

test('the run view shows only while Directions is on', () => {
  assert.equal(directionsRunView(null), null);
  assert.equal(directionsRunView({ ...base, enabled: false }), null);
  assert.ok(directionsRunView(base));
});

test('it carries no travel modes, ends, hint, swap or clear: Setup has them', () => {
  const view = directionsRunView({ ...base, a: A, b: B, route });
  assert.deepEqual(Object.keys(view).sort(), [
    'error',
    'fly',
    'status',
    'steps',
    'summary',
  ]);
});

test('with a route: the summary, numbered turns and Fly', () => {
  const view = directionsRunView({ ...base, a: A, b: B, route });
  // Number and unit are joined by a no-break space.
  assert.equal(view.summary, '9.4 km · 21 min · Drive');
  assert.deepEqual(
    view.steps.items.map((item) => [item.ordinal, item.text]),
    [
      [1, 'Head north'],
      [2, 'Turn left onto Bay Street'],
      [3, 'Arrive at your destination'],
    ],
  );
  assert.deepEqual(view.steps.items[1].params, { step: 1 });
  assert.equal(view.fly.disabled, false);
  assert.equal(view.fly.label, 'FLY');
  assert.deepEqual(view.fly.params, { fly: true });
});

test('routing and a failed route say so', () => {
  const routing = directionsRunView({ ...base, a: A, b: B, status: 'routing' });
  assert.equal(routing.status, 'Routing…');
  assert.equal(routing.summary, null);
  const failed = directionsRunView({
    ...base,
    a: A,
    b: B,
    status: 'error',
    error: 'Routing unavailable (HTTP 502)',
  });
  assert.equal(failed.status, 'Routing unavailable (HTTP 502)');
  assert.equal(failed.error, true);
  assert.equal(failed.summary, null);
});
