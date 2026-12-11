import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createJamCalloutTracker,
  jamCellSizeForAltitude,
  roundFlowPct5,
} from './jamCallouts.js';

function makeRoad({ key, lon, lat, len = 200, level = 0.25, waypoints = null }) {
  const wps = waypoints || [
    { x: lon * 1000, y: lat * 1000, z: 10 },
    { x: lon * 1000 + len, y: lat * 1000, z: 10 },
  ];
  return {
    key,
    coords: [
      [lon, lat],
      [lon + 0.001, lat],
    ],
    waypoints: wps,
    segmentDist: [len],
    flow: { level, closure: false },
  };
}

test('jamCellSizeForAltitude steps cleanly and roundFlowPct5 snaps to 5% increments', () => {
  assert.equal(jamCellSizeForAltitude(400), 150);
  assert.equal(jamCellSizeForAltitude(1000), 300);
  assert.equal(jamCellSizeForAltitude(2200), 600);
  assert.equal(jamCellSizeForAltitude(4500), 1200);
  assert.equal(roundFlowPct5(0.43), 45);
  assert.equal(roundFlowPct5(0.41), 40);
  assert.equal(roundFlowPct5(0.0), 0);
});

test('corridor JAM callouts enforce enter/exit hysteresis, dwell, hold, anchor stickiness, and text stability', () => {
  const tracker = createJamCalloutTracker();
  const t0 = 1_000_000;

  // Below min length (120 m) or above enter threshold (0.50) does not enter.
  assert.equal(
    tracker.update([makeRoad({ key: 'short', lon: -97.74, lat: 30.27, len: 80, level: 0.2 })], 1000, t0).length,
    0,
  );
  assert.equal(
    tracker.update([makeRoad({ key: 'mild', lon: -97.74, lat: 30.27, len: 250, level: 0.55 })], 1000, t0).length,
    0,
  );

  // Enter when level <= 0.50 and length >= 120 m.
  const rA = makeRoad({ key: 'roadA', lon: -97.74, lat: 30.27, len: 200, level: 0.25 });
  const first = tracker.update([rA], 1000, t0);
  assert.equal(first.length, 1);
  assert.equal(first[0].id, 'JAM');
  assert.equal(first[0].metric, '25%');
  assert.equal(first[0].salience, 2);
  assert.equal(first[0].bracketShape, 'half');
  assert.equal(first[0].bracketHalfWidth, 8);
  const stableId = first[0].sourceId;

  // Hysteresis: level moves to 0.56 (< 0.60 exit) -> stays active, text stays at 25% before 10 s.
  const rAMild = makeRoad({ key: 'roadA', lon: -97.74, lat: 30.27, len: 200, level: 0.56 });
  const held = tracker.update([rAMild], 1000, t0 + 3000);
  assert.equal(held.length, 1);
  assert.equal(held[0].sourceId, stableId);
  assert.equal(held[0].metric, '25%', 'text does not jitter before 10 s');

  // Anchor stickiness: a 1.2x longer road in same cell does NOT hijack anchor; >= 1.5x DOES.
  const rB = makeRoad({ key: 'roadB', lon: -97.7401, lat: 30.27, len: 240, level: 0.25 });
  const sticky = tracker.update([rAMild, rB], 1000, t0 + 5000);
  assert.deepEqual(sticky[0].position, rAMild.waypoints[1], '1.2x road keeps original anchor');

  const rC = makeRoad({ key: 'roadC', lon: -97.7402, lat: 30.27, len: 320, level: 0.4 });
  const switched = tracker.update([rAMild, rC], 1000, t0 + 11000);
  assert.deepEqual(switched[0].position, rC.waypoints[1], '>= 1.5x road takes anchor');
  assert.notEqual(switched[0].metric, '25%', 'text updates after >= 10 s and >= 5% move');

  // Progressive-paint hold: disappearing road is held for 6 s after last seen.
  assert.equal(tracker.update([], 1000, t0 + 14000).length, 1, 'held during 6 s grace');
  assert.equal(tracker.update([], 1000, t0 + 18000).length, 0, 'dropped once dwell & hold elapsed');
});

test('corridor JAM callouts deduplicate nearby clusters and respect tier cap', () => {
  const tracker = createJamCalloutTracker();
  const roads = [];
  for (let i = 0; i < 10; i++) {
    roads.push(
      makeRoad({
        key: `corridor-${i}`,
        lon: -97.74 + i * 0.01,
        lat: 30.27,
        len: 200 + i * 20,
        level: 0.2,
      }),
    );
  }
  assert.equal(tracker.update(roads, 1000, 1000, 6).length, 6);
  assert.equal(tracker.update(roads, 1000, 1000, 4).length, 4);
});
