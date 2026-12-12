// src/data/atcTrackedSeam.test.mjs
// The ATC layer reads the tracked-aircraft descriptor the flights layer
// publishes through `getTrackedInfo()`. Its own tests hand-build descriptors,
// which proves the logic but not that the layer still produces every field the
// logic reads, spelt the way it reads it. This test takes the descriptor from
// the real flights layer and resolves a tuning from it.
import { afterEach, after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import flightsLayer from './flights.js';
import { resolveAtcTuning } from './atcTuning.js';

const { _setTrackedFlightRefreshStateForTest, _resetEnrichmentForTest } =
  flightsLayer.testing;

// Tracking a plane queues enrichment lookups; no test reaches the network.
const nodeFetch = globalThis.fetch;
const networkRequests = [];
before(() => {
  globalThis.fetch = async (url) => {
    const href = String(url?.url ?? url);
    if (/^https?:\/\//i.test(href)) networkRequests.push(href);
    throw new TypeError(`Failed to parse URL from ${href}`);
  };
});
afterEach(() => {
  _resetEnrichmentForTest();
  assert.deepEqual(
    networkRequests.splice(0),
    [],
    'no test reaches the network',
  );
});
after(() => {
  globalThis.fetch = nodeFetch;
});

const ICAO = 'a1b2c3';

/** Austin-Bergstrom from adsbdb: the IATA code, with the airport's position. */
const AUSTIN = { code: 'AUS', name: 'Austin', lat: 30.1945, lon: -97.6699 };
const DALLAS = { code: 'DFW', name: 'Dallas', lat: 32.8998, lon: -97.0403 };

/** Seed one tracked civil contact through the production refresh seam. */
function seedTracked(meta) {
  const lat = meta.rawLat;
  const lon = meta.rawLon;
  _setTrackedFlightRefreshStateForTest({
    icao24: ICAO,
    entity: null,
    icon: {
      position: Cesium.Cartesian3.fromDegrees(lon, lat, meta.altitude ?? 0),
      color: Cesium.Color.WHITE,
      show: true,
    },
    iconLayer: { show: true, remove() {} },
    viewer: { camera: { positionCartographic: null }, scene: {} },
    tracked: true,
    meta: {
      callsign: 'SWA696',
      altitude: 1000,
      renderAltitudeM: 1030,
      velocity: 80,
      true_track: 200,
      verticalRate: -5,
      klass: 'airliner',
      onGround: false,
      wasAirborne: true,
      turnRateDps: 0,
      route: { origin: DALLAS, destination: AUSTIN },
      ...meta,
    },
  });
}

test('the tracked descriptor carries every field the ATC layer reads', () => {
  seedTracked({ rawLat: 30.3, rawLon: -97.55 });
  const info = flightsLayer.getTrackedInfo();
  for (const field of [
    'latitude',
    'longitude',
    'altitudeM',
    'velocityMps',
    'verticalRateMps',
  ]) {
    assert.ok(Number.isFinite(info[field]), `${field} must be a number`);
  }
  assert.equal(typeof info.onGround, 'boolean');
  // The route ends keep the coordinates adsbdb sent. The tuning matches the
  // route airport by them, because the code is the IATA one.
  for (const end of ['origin', 'destination']) {
    assert.equal(typeof info.route[end].code, 'string');
    assert.ok(Number.isFinite(info.route[end].lat), `route ${end} lat`);
    assert.ok(Number.isFinite(info.route[end].lon), `route ${end} lon`);
  }
});

test('a descent toward the filed destination tunes that airport from the real descriptor', async () => {
  seedTracked({ rawLat: 30.3, rawLon: -97.55 });
  const tuning = await resolveAtcTuning(flightsLayer.getTrackedInfo());
  assert.equal(
    tuning.airport?.ident,
    'KAUS',
    'matched by the route coordinates',
  );
  assert.equal(tuning.basis, 'destination');
  assert.equal(tuning.phase, 'approach');
  assert.deepEqual(tuning.missing, []);
  assert.equal(tuning.frequency?.type, 'ATIS');
});

test('an aircraft on the ground at the field reads as taxiing from the real descriptor', async () => {
  seedTracked({
    rawLat: 30.1975,
    rawLon: -97.662,
    altitude: 165,
    velocity: 8,
    verticalRate: 0,
    onGround: true,
    route: { origin: AUSTIN, destination: DALLAS },
  });
  const tuning = await resolveAtcTuning(flightsLayer.getTrackedInfo());
  assert.equal(tuning.airport?.ident, 'KAUS');
  assert.equal(tuning.basis, 'origin');
  assert.equal(tuning.phase, 'taxi');
  assert.equal(tuning.frequency?.type, 'GND');
});
