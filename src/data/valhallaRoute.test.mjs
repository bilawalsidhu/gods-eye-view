import assert from 'node:assert/strict';
import test from 'node:test';
import { ROUTE_STEPS_MAX } from './routeSteps.js';
import {
  decodePolyline6,
  projectValhallaTrip,
  valhallaRequest,
  valhallaSteps,
} from './valhallaRoute.js';
import { encodePolyline6 } from '../testSupport/polyline6.mjs';

const SHAPE = [
  [-119.814204, 39.527811],
  [-119.8139, 39.5275],
  [-119.8101, 39.5241],
  [-119.8, 39.51],
  [-119.79, 39.5],
  [-119.78, 39.49],
];
// A made-up trip in Valhalla's answer shape: lengths in km, times in s.
const TRIP = {
  status: 0,
  units: 'kilometers',
  summary: { length: 12.3456, time: 845.6 },
  legs: [
    {
      shape: encodePolyline6(SHAPE),
      summary: { length: 12.3456, time: 845.6 },
      maneuvers: [
        {
          type: 2,
          street_names: ['West Douglas Alley'],
          length: 0.063,
          time: 25.35,
          begin_shape_index: 0,
        },
        {
          type: 15,
          street_names: ['North Virginia Street', 'US 395 BUS'],
          length: 0.839,
          time: 75.16,
          begin_shape_index: 1,
        },
        {
          type: 26,
          roundabout_exit_count: 2,
          length: 0.018,
          time: 2.4,
          begin_shape_index: 2,
        },
        {
          type: 27,
          street_names: ['South Virginia Street'],
          length: 9.05,
          time: 695.1,
          begin_shape_index: 3,
        },
        {
          type: 18,
          street_names: ['I 80', 'Dwight D. Eisenhower Highway'],
          length: 1.737,
          time: 77.9,
          begin_shape_index: 4,
        },
        { type: 6, length: 0, time: 0, begin_shape_index: 5 },
      ],
    },
  ],
};

test('a request names Valhalla’s costing for each travel mode, and avoids only for Drive', () => {
  const points = [
    [-119.814204, 39.527811],
    [-119.97638, 38.9424],
  ];
  const car = valhallaRequest({ profile: 'car', points, withSteps: true });
  assert.deepEqual(car.locations, [
    { lat: 39.527811, lon: -119.814204 },
    { lat: 38.9424, lon: -119.97638 },
  ]);
  assert.equal(car.costing, 'auto');
  assert.equal(car.directions_options.units, 'kilometers');
  assert.equal(car.directions_type, 'maneuvers');
  assert.equal(car.costing_options, undefined);
  assert.equal(
    valhallaRequest({ profile: 'foot', points }).costing,
    'pedestrian',
  );
  assert.equal(valhallaRequest({ profile: 'bike', points }).costing, 'bicycle');
  assert.equal(
    valhallaRequest({ profile: 'car', points }).directions_type,
    'none',
  );
  assert.deepEqual(
    valhallaRequest({
      profile: 'car',
      points,
      avoid: ['motorways', 'tolls', 'ferries'],
    }).costing_options,
    { auto: { use_highways: 0, use_tolls: 0, use_ferry: 0 } },
  );
  assert.deepEqual(
    valhallaRequest({ profile: 'car', points, avoid: ['tolls'] })
      .costing_options,
    { auto: { use_tolls: 0 } },
  );
  assert.equal(
    valhallaRequest({ profile: 'foot', points, avoid: ['motorways'] })
      .costing_options,
    undefined,
  );
});

test('the shape decodes at a millionth of a degree, as [lon, lat]', () => {
  assert.deepEqual(decodePolyline6(encodePolyline6(SHAPE)), SHAPE);
  assert.deepEqual(decodePolyline6(''), []);
});

test('a trip is the route proxy’s answer: metres, seconds and the whole line', () => {
  assert.deepEqual(projectValhallaTrip(TRIP, 'car'), {
    ok: true,
    profile: 'car',
    distanceM: 12346,
    durationS: 846,
    geometry: SHAPE,
  });
  // A second leg joins at the first one's last point, drawn once.
  const twoLegs = {
    ...TRIP,
    legs: [
      TRIP.legs[0],
      { ...TRIP.legs[0], shape: encodePolyline6([SHAPE[5], [-119.77, 39.48]]) },
    ],
  };
  assert.deepEqual(projectValhallaTrip(twoLegs, 'car').geometry, [
    ...SHAPE,
    [-119.77, 39.48],
  ]);
  assert.equal(projectValhallaTrip({ legs: [] }, 'car'), null);
});

test('maneuvers become the steps Directions already reads, in OSRM’s words', () => {
  const { steps, truncated } = valhallaSteps(TRIP);
  assert.equal(truncated, false);
  assert.deepEqual(
    steps.map(({ type, modifier, exit, name, ref }) => [
      type,
      modifier,
      exit,
      name,
      ref,
    ]),
    [
      ['depart', null, null, 'West Douglas Alley', null],
      ['turn', 'left', null, 'North Virginia Street', 'US 395 BUS'],
      // The roundabout takes in its exit: one decision, onto the road after it.
      ['roundabout', null, 2, 'South Virginia Street', null],
      ['on ramp', 'right', null, 'Dwight D. Eisenhower Highway', 'I 80'],
      ['arrive', 'left', null, '', null],
    ],
  );
  assert.deepEqual(
    steps.map((step) => step.index),
    [0, 1, 2, 3, 4],
  );
  assert.equal(steps[1].distanceM, 839);
  assert.equal(steps[1].durationS, 75);
  assert.equal(
    steps[2].distanceM,
    9068,
    'the roundabout and the road after it',
  );
  assert.deepEqual([steps[1].lon, steps[1].lat], SHAPE[1]);
  assert.equal(
    steps[1].instruction,
    'Turn left onto North Virginia Street (US 395 BUS)',
  );
  assert.equal(
    steps[2].instruction,
    'At the roundabout, take the 2nd exit onto South Virginia Street',
  );
  assert.equal(steps[4].instruction, 'Arrive at your destination, on the left');
});

test('a named roundabout is left onto the road after it, not onto its own name', () => {
  const { steps } = valhallaSteps({
    legs: [
      {
        shape: encodePolyline6(SHAPE),
        maneuvers: [
          {
            type: 26,
            street_names: ['Place Charles de Gaulle'],
            roundabout_exit_count: 3,
            length: 0.2,
            time: 30,
            begin_shape_index: 0,
          },
          {
            type: 27,
            street_names: ['Avenue des Champs-Élysées'],
            length: 1,
            time: 90,
            begin_shape_index: 1,
          },
        ],
      },
    ],
  });
  assert.equal(steps.length, 1);
  assert.equal(steps[0].name, 'Avenue des Champs-Élysées');
  assert.equal(
    steps[0].instruction,
    'At the roundabout, take the 3rd exit onto Avenue des Champs-Élysées',
  );
});

test('every maneuver kind has a step type, and a long route is cut off and says so', () => {
  const kinds = {
    1: ['depart', null],
    4: ['arrive', null],
    5: ['arrive', 'right'],
    7: ['new name', null],
    8: ['continue', 'straight'],
    9: ['turn', 'slight right'],
    10: ['turn', 'right'],
    11: ['turn', 'sharp right'],
    12: ['turn', 'uturn'],
    13: ['turn', 'uturn'],
    14: ['turn', 'sharp left'],
    16: ['turn', 'slight left'],
    17: ['on ramp', 'straight'],
    19: ['on ramp', 'left'],
    20: ['off ramp', 'right'],
    21: ['off ramp', 'left'],
    22: ['fork', 'straight'],
    23: ['fork', 'slight right'],
    24: ['fork', 'slight left'],
    25: ['merge', null],
    28: ['continue', null],
    37: ['merge', 'slight right'],
    38: ['merge', 'slight left'],
  };
  for (const [type, expected] of Object.entries(kinds)) {
    const [step] = valhallaSteps({
      legs: [
        {
          shape: encodePolyline6(SHAPE),
          maneuvers: [
            { type: Number(type), length: 0.1, time: 1, begin_shape_index: 0 },
          ],
        },
      ],
    }).steps;
    assert.deepEqual([step.type, step.modifier], expected, `type ${type}`);
  }
  const many = Array.from({ length: ROUTE_STEPS_MAX + 5 }, () => ({
    type: 10,
    length: 0.1,
    time: 5,
    begin_shape_index: 1,
  }));
  const cut = valhallaSteps({
    legs: [{ shape: encodePolyline6(SHAPE), maneuvers: many }],
  });
  assert.equal(cut.steps.length, ROUTE_STEPS_MAX);
  assert.equal(cut.truncated, true);
});
