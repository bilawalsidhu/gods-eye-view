import test from 'node:test';
import assert from 'node:assert/strict';
import * as placed from './placed.js';
import { createFlightState as createFlightsState } from './state.js';
import { createFlightState as createMilitaryState } from '../military/state.js';
import { createClockFollow as flightsClockFollow } from './clockFollow.js';
import { createClockFollow as militaryClockFollow } from '../military/clockFollow.js';

// The Flights and Military clock followers take the placement module they
// call (`placed`), ./placed.js's by default: a caller that keeps
// its own placement state hands them its own.

/** A placement module like ./placed.js whose functions note their calls. */
function recordingPlaced() {
  const calls = [];
  const module = {
    ...placed,
    forgetPlacedAircraft(placement, ids) {
      calls.push(['forget', [...ids]]);
    },
  };
  return { module, calls };
}

function services() {
  const names = [
    'picking',
    'sprites',
    'aircraftPresentation',
    'camera',
    'militaryRegistry',
    'labels',
    'focus',
    'readout',
    'context',
    'render',
    'recession',
  ];
  return {
    ...Object.fromEntries(names.map((name) => [name, {}])),
    groundSnap: { createGroundSnap: () => ({ clear() {} }) },
    meshFloor: { MAX_SAMPLE_DIST_KM: 15 },
    trails: { createTrail: () => ({}) },
    geoid: { ensureGeoidReady: async () => {}, geoidHeight: () => 0 },
    groundFloor: {
      cachedGroundFloor: () => null,
      floorAltitudeM: (altitude) => altitude,
    },
  };
}

const layers = [
  ['Flights', createFlightsState, flightsClockFollow],
  ['Military', createMilitaryState, militaryClockFollow],
];

for (const [name, createState, createClockFollow] of layers) {
  test(`${name}: the clock follower forgets contacts through the placement it is given`, () => {
    const svc = services();
    const flightState = createState({ services: svc, source: {} });
    flightState._positionHistory.set('abc123', []);
    flightState._positionHistory.set('def456', []);
    const parts = { tracking: { _clearTrail() {} } };
    const { module, calls } = recordingPlaced();
    const follow = createClockFollow({
      flightState,
      services: svc,
      parts,
      placed: module,
    });
    follow.resetMotion();
    assert.deepEqual(calls, [['forget', ['abc123', 'def456']]]);

    flightState._positionHistory.set('abc123', []);
    flightState._positionHistory.set('def456', []);
    calls.length = 0;
    follow.handOverMotion(new Set(['abc123']));
    assert.deepEqual(calls, [['forget', ['def456']]], 'a kept contact stays');
  });

  test(`${name}: with no placement given, the parts use ./placed.js`, () => {
    const svc = services();
    const flightState = createState({ services: svc, source: {} });
    flightState._positionHistory.set('abc123', []);
    const forgotten = [];
    svc.placement = { forget: (id) => forgotten.push(id) };
    createClockFollow({
      flightState,
      services: svc,
      parts: { tracking: { _clearTrail() {} } },
    }).resetMotion();
    assert.deepEqual(forgotten, ['abc123']);
  });
}
