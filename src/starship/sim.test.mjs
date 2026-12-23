import test from 'node:test';
import assert from 'node:assert/strict';
import { cross, dot, magnitude, sub } from '../geo/vector.js';
import { geodeticSurfaceNormal } from '../geo/ellipsoid.js';
import {
  FLIGHT16_SIM,
  FLIGHT16_T0,
  PAD,
  boosterEstimate,
  boosterTimeline,
  ecef,
  inertialTurn,
  modelAxes,
  modelMinPixelSize,
  nextEvent,
  phaseOf,
  shipAttitude,
  simulationFor,
} from './sim.js';

const near = (a, b, eps) => Math.abs(a - b) <= eps;

test('the Flight 16 simulation is where stardash.live put the ship', () => {
  const sim = simulationFor(FLIGHT16_T0);
  // Its own simulation, read at T+4:26:07: 30.568°N 157.446°E.
  const p = sim(4 * 3600 + 26 * 60 + 7);
  assert.equal(p.phase, 'orbit');
  assert.ok(near(p.lat, 30.568, 0.1), `${p.lat}`);
  assert.ok(near(p.lon, 157.446, 0.1), `${p.lon}`);
  assert.ok(near(p.alt, (6651.7 - 6378.137) * 1000, 1));
});

test('the simulated flight leaves from and lands on Starbase, then ends', () => {
  const sim = simulationFor(FLIGHT16_T0);
  const start = sim(1);
  assert.ok(near(start.lat, PAD.lat, 0.05) && near(start.lon, PAD.lon, 0.05));
  const landed = sim(FLIGHT16_SIM.landS + 10);
  assert.equal(landed.phase, 'landed');
  assert.deepEqual([landed.lat, landed.lon], [PAD.lat, PAD.lon]);
  assert.equal(sim(-5), null);
  assert.equal(sim(FLIGHT16_SIM.landS + 3600), null);
  // Its entry pass crosses Texas: the orbit itself comes back to Starbase.
  const entry = sim(FLIGHT16_SIM.landS - 120);
  assert.equal(entry.phase, 'entry');
  assert.ok(Math.abs(entry.lat - PAD.lat) < 6, `${entry.lat}`);
});

test('only a flight with a simulation gets one', () => {
  assert.equal(simulationFor(FLIGHT16_T0 + 86400), null);
  assert.equal(simulationFor(NaN), null);
});

test('the booster follows the real events where the webcast has them', () => {
  assert.deepEqual(boosterTimeline(null), {
    staging: 140,
    apogee: 240,
    catchAt: 389,
    real: false,
  });
  const webcast = {
    events: [
      { key: 'staging', met: 142.07 },
      { key: 'boostbackEnd', met: 183.73 },
      { key: 'landing', met: 367.64 },
      { key: 'landingEnd', met: 390.6 },
    ],
  };
  const tl = boosterTimeline(webcast);
  assert.equal(tl.staging, 142.07);
  assert.equal(tl.catchAt, 390.6);
  assert.ok(near(tl.apogee, (183.73 + 367.64) / 2, 1e-9));
  assert.equal(tl.real, true);
  const stage = { lat: 25.9, lon: -95, alt: 65_000 };
  const caught = boosterEstimate(stage, PAD, 400, tl);
  assert.deepEqual([caught.lat, caught.lon, caught.alt], [PAD.lat, PAD.lon, 150]);
  // The broadcast's altitude replaces the estimate's while it flies.
  assert.equal(boosterEstimate(stage, PAD, 200, tl, 88_000).alt, 88_000);
});

test('the model axes are right-handed with the nose on -y and heat shield on -z', () => {
  const p = ecef(26, -90, 200_000);
  const up = geodeticSurfaceNormal(p);
  const east = { x: 0, y: 0, z: 1 };
  const nose = cross(east, up);
  const axes = modelAxes(p, nose, null);
  assert.ok(near(dot(cross(axes.x, axes.y), axes.z), 1, 1e-9));
  assert.ok(near(dot(axes.y, nose), -magnitude(nose), 1e-9));
  assert.ok(near(dot(axes.z, up), 1, 1e-6), 'heat shield to the Earth');
});

test('the ship is held fixed in space while it coasts', () => {
  const up = { x: 0, y: 0, z: 1 };
  const v = { x: 1, y: 0, z: 0 };
  const held = { nose: v, belly: { x: 0, y: 0, z: -1 } };
  assert.deepEqual(shipAttitude(1000, v, up, held), held);
  // A quarter orbit of the Earth later the same fixed direction has turned
  // the other way in the Earth-fixed frame.
  const turned = inertialTurn(v, 6 * 3600);
  assert.ok(magnitude(sub(turned, { x: 0, y: -1, z: 0 })) < 0.01);
  // Upright for the landing burn.
  const landing = shipAttitude(FLIGHT16_SIM.landS, v, up, held);
  assert.ok(near(dot(landing.nose, up), 1, 1e-9));
});

test('the model is never drawn bigger than an aircraft near the ground', () => {
  assert.equal(modelMinPixelSize(300_000, 200_000), 72);
  assert.equal(modelMinPixelSize(300_000, 1_000), 20);
  assert.ok(modelMinPixelSize(1_400_000, 200_000) < 72);
  assert.equal(modelMinPixelSize(2_000_000, 200_000), 18);
});

test('the next event skips what the webcast already saw', () => {
  assert.equal(nextEvent(100, null, FLIGHT16_T0).key, 'meco');
  const webcast = { events: [{ key: 'meco', met: 139.5 }] };
  assert.equal(nextEvent(100, webcast, FLIGHT16_T0).key, 'staging');
  assert.equal(nextEvent(90_000, null, FLIGHT16_T0), null);
  assert.equal(nextEvent(5000, null, 0), null);
});

test('the phase follows the engine log', () => {
  const webcast = {
    events: [
      { key: 'liftoff', met: 0 },
      { key: 'meco', met: 139.5 },
      { key: 'staging', met: 142.07 },
      { key: 'seco', met: 485.9 },
    ],
  };
  assert.equal(phaseOf(-10, webcast), 'Before launch');
  assert.equal(phaseOf(60, webcast), 'Ascent, full stack');
  assert.equal(phaseOf(141, webcast), 'Booster cutoff, staging');
  assert.equal(phaseOf(300, webcast), 'Ship ascent; booster returning');
  assert.equal(phaseOf(600, webcast), 'Ship coasting');
  assert.equal(phaseOf(60, null), 'Ascent, full stack');
});
