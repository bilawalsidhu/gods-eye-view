import test from 'node:test';
import assert from 'node:assert/strict';
import { directionsCardView } from './directionsCard.js';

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

test('the card shows only while Directions is on', () => {
  assert.equal(directionsCardView(null), null);
  assert.equal(directionsCardView({ ...base, enabled: false }), null);
  assert.ok(directionsCardView(base));
});

test('before A is set: the start waits for a globe click, the hint says how', () => {
  const view = directionsCardView({ ...base, armed: 'a' });
  assert.deepEqual(
    view.modes.map(({ id, icon, label, pressed }) => [
      id,
      icon,
      label,
      pressed,
    ]),
    [
      ['car', 'directions_car', 'Drive', true],
      ['foot', 'directions_walk', 'Walk', false],
      ['bike', 'pedal_bike', 'Bike', false],
    ],
  );
  assert.deepEqual(view.modes[1].params, { mode: 'foot' });
  const [start, destination] = view.ends;
  assert.equal(start.letter, 'A');
  assert.equal(start.name, 'Start');
  assert.equal(start.placed, false);
  assert.equal(start.action.label, 'CLICK THE GLOBE');
  assert.equal(start.action.pressed, true);
  assert.deepEqual(start.action.params, { arm: null });
  assert.equal(destination.letter, 'B');
  assert.equal(destination.name, 'Destination');
  assert.equal(destination.action.label, 'SET B');
  assert.equal(destination.action.pressed, false);
  assert.deepEqual(destination.action.params, { arm: 'b' });
  assert.equal(view.hint, 'Click the globe to place the start · OSM routing');
  assert.equal(view.summary, null);
  assert.equal(view.steps, null);
  assert.equal(view.swap.disabled, true);
  assert.equal(view.fly.disabled, true);
  assert.equal(view.clear.disabled, true);
});

test('B armed after A: the hint asks for the destination', () => {
  const view = directionsCardView({ ...base, a: A, armed: 'b' });
  assert.equal(view.ends[0].action.label, 'MOVE');
  assert.equal(view.ends[0].placed, true);
  assert.equal(view.ends[0].name, '37.7955° N, 122.3937° W');
  assert.equal(view.ends[1].action.label, 'CLICK THE GLOBE');
  assert.equal(
    view.hint,
    'Click the globe to place the destination · OSM routing',
  );
  assert.equal(view.clear.disabled, false);
});

test('with a route: both ends can move, the summary, numbered turns, Fly and Clear', () => {
  const view = directionsCardView({ ...base, a: A, b: B, route });
  assert.deepEqual(
    view.ends.map((end) => [end.name, end.action.label, end.action.params]),
    [
      ['37.7955° N, 122.3937° W', 'MOVE', { arm: 'a' }],
      ['37.8077° N, 122.4750° W', 'MOVE', { arm: 'b' }],
    ],
  );
  // Number and unit are joined by a no-break space.
  assert.equal(view.summary, '9.4 km · 21 min · Drive');
  assert.equal(view.hint, null);
  assert.deepEqual(
    view.steps.items.map((item) => [item.ordinal, item.text]),
    [
      [1, 'Head north'],
      [2, 'Turn left onto Bay Street'],
      [3, 'Arrive at your destination'],
    ],
  );
  assert.deepEqual(view.steps.items[1].params, { step: 1 });
  assert.equal(view.swap.disabled, false);
  assert.equal(view.fly.disabled, false);
  assert.equal(view.fly.label, 'FLY');
  assert.deepEqual(view.fly.params, { fly: true });
  assert.equal(view.clear.disabled, false);
  assert.equal(view.clear.label, 'CLEAR');
  assert.deepEqual(view.clear.params, { clear: true });
});

test('routing and a failed route say so in place of the hint', () => {
  const routing = directionsCardView({
    ...base,
    a: A,
    b: B,
    status: 'routing',
  });
  assert.equal(routing.status, 'Routing…');
  assert.equal(routing.hint, null);
  assert.equal(routing.swap.disabled, true);
  const failed = directionsCardView({
    ...base,
    a: A,
    b: B,
    status: 'error',
    error: 'Routing unavailable (HTTP 502)',
  });
  assert.equal(failed.status, 'Routing unavailable (HTTP 502)');
  assert.equal(failed.error, true);
  assert.equal(failed.hint, null);
  assert.equal(failed.summary, null);
});

test('nothing armed and no route: the hint says what to do next', () => {
  assert.equal(
    directionsCardView({ ...base, a: A }).hint,
    'SET B, then click the globe',
  );
  assert.equal(directionsCardView(base).hint, 'SET A, then click the globe');
});
