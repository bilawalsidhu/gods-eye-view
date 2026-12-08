import test from 'node:test';
import assert from 'node:assert/strict';
import { twoline2satrec } from 'satellite.js';
import { createSatelliteSource } from './source.js';
import { createSatellitesLayer } from './index.js';

test('satellite sources confine catalog groups and reject a cancelled body', async () => {
  const controller = new AbortController();
  let requests = 0;
  const source = createSatelliteSource({
    fetchImpl: async (url) => {
      requests++;
      assert.equal(url, '/api/celestrak/stations');
      return {
        ok: true,
        status: 200,
        text: async () => {
          controller.abort();
          return 'late catalog';
        },
      };
    },
  });
  await assert.rejects(
    source.readGroup('../active'),
    /Unknown satellite group/,
  );
  assert.equal(requests, 0);
  await assert.rejects(
    source.readGroup('stations', { signal: controller.signal }),
    { name: 'AbortError' },
  );
});

test('satellite factories keep control state separate and construct without requests', () => {
  const source = {
    readGroup() {
      assert.fail('construction fetched a catalog');
    },
  };
  const services = Object.fromEntries(
    [
      'picking',
      'focus',
      'readout',
      'overlays',
      'context',
      'render',
      'layerState',
    ].map((key) => [key, {}]),
  );
  services.layerState.isExplicitLayerStateOrigin = () => false;
  const first = createSatellitesLayer({ source, services });
  const second = createSatellitesLayer({ source, services });
  first.setParams({ showPoints: false });
  assert.equal(first.getParams().showPoints, false);
  assert.equal(second.getParams().showPoints, true);
  assert.notEqual(first.getStats(), second.getStats());
});

test('satellite pass prediction methods report no-tle on cold catalog and coerce IDs', () => {
  const source = { readGroup() {} };
  const services = Object.fromEntries(
    [
      'picking',
      'focus',
      'readout',
      'overlays',
      'context',
      'render',
      'layerState',
    ].map((key) => [key, {}]),
  );
  services.layerState.isExplicitLayerStateOrigin = () => false;
  const layer = createSatellitesLayer({ source, services });

  // Cold catalog (no satellites loaded yet)
  assert.deepEqual(layer.getNextIssPass({ latDeg: 30, lonDeg: -97 }), {
    status: 'no-tle',
  });
  assert.deepEqual(
    layer.getNextSatellitePass(25544, { latDeg: 30, lonDeg: -97 }),
    { status: 'no-tle' },
  );

  // String NORAD ID coercion
  assert.deepEqual(
    layer.getNextSatellitePass('25544', { latDeg: 30, lonDeg: -97 }),
    { status: 'no-tle' },
  );

  // Invalid / non-finite ID handling
  assert.deepEqual(
    layer.getNextSatellitePass(NaN, { latDeg: 30, lonDeg: -97 }),
    { status: 'no-tle' },
  );
  assert.deepEqual(
    layer.getNextSatellitePass(null, { latDeg: 30, lonDeg: -97 }),
    { status: 'no-tle' },
  );

  // Populated catalog: verify numeric and string coercion succeed
  const L1 =
    '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927';
  const L2 =
    '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537';
  const satrec = twoline2satrec(L1, L2);
  layer.testing._setTrackedSatelliteRefreshStateForTest({
    noradId: 25544,
    name: 'ISS (ZARYA)',
    satrec,
  });

  const FROM_MS = 1221868800000;
  const numericResult = layer.getNextSatellitePass(25544, {
    latDeg: 30.2672,
    lonDeg: -97.7431,
    fromMs: FROM_MS,
  });
  assert.equal(numericResult.status, 'ok');
  assert.ok(numericResult.pass);

  const stringResult = layer.getNextSatellitePass('25544', {
    latDeg: 30.2672,
    lonDeg: -97.7431,
    fromMs: FROM_MS,
  });
  assert.equal(stringResult.status, 'ok');
  assert.deepEqual(stringResult, numericResult);

  const issResult = layer.getNextIssPass({
    latDeg: 30.2672,
    lonDeg: -97.7431,
    fromMs: FROM_MS,
  });
  assert.equal(issResult.status, 'ok');
  assert.deepEqual(issResult, numericResult);

  layer.testing._setTrackedSatelliteRefreshStateForTest({
    noradId: 25544,
    name: 'ISS (ZARYA)',
    satrec,
    neighbours: [
      { noradId: 10, name: 'STARLINK ONE', satrec },
      { noradId: 11, name: 'STARLINK TWO', satrec },
    ],
  });
  assert.equal(layer.resolveSatelliteForPass('25544').noradId, 25544);
  assert.equal(layer.resolveSatelliteForPass('iss (zarya)').noradId, 25544);
  assert.equal(layer.resolveSatelliteForPass('starlink').status, 'ambiguous');
  assert.equal(layer.resolveSatelliteForPass('starlink').totalMatches, 2);
  assert.equal(layer.resolveSatelliteForPass('STARLINK ONE').noradId, 10);
  assert.equal(layer.resolveSatelliteForPass('missing').status, 'not-found');
  layer.testing._clearDenseCatalogStateForTest();
  assert.equal(layer.resolveSatelliteForPass('25544').status, 'not-found');

  // Non-existent satellite ID in populated catalog
  assert.deepEqual(
    layer.getNextSatellitePass(99999, {
      latDeg: 30.2672,
      lonDeg: -97.7431,
      fromMs: FROM_MS,
    }),
    { status: 'no-tle' },
  );
});

test('a SATCAT read says when the proxy served its last copy', async () => {
  const headers = (cache) => ({
    get: (name) => (name === 'x-satcat-cache' ? cache : null),
  });
  let cache = 'STALE-ERROR';
  const source = createSatelliteSource({
    fetchImpl: async (url) => {
      assert.equal(url, '/api/celestrak-satcat/visual');
      return {
        ok: true,
        status: 200,
        headers: headers(cache),
        text: async () => 'OBJECT_NAME,NORAD_CAT_ID,OBJECT_TYPE',
      };
    },
  });
  assert.equal((await source.readSatcat('visual')).stale, true);
  cache = 'HIT';
  assert.equal((await source.readSatcat('visual')).stale, false);
});

test('satellite sources admit validated extraGroups and refuse SATCAT on satcat:false groups', async () => {
  const urls = [];
  const source = createSatelliteSource({
    extraGroups: [
      { path: 'beidou', tag: 'beidou', label: 'BeiDou', satcat: false },
      {
        path: 'iridium-NEXT',
        tag: 'iridium-NEXT',
        label: 'Iridium NEXT',
        satcat: false,
      },
      { path: 'spire', tag: 'spire', label: 'Spire', satcat: true },
      { path: '../active', tag: 'bad', label: 'Bad', satcat: false },
      { path: 'stations', tag: 'stations', label: 'Dup', satcat: false },
    ],
    fetchImpl: async (url) => {
      urls.push(url);
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => '',
      };
    },
  });
  assert.deepEqual(
    source.extraGroups.map((group) => [group.path, group.satcat]),
    [
      ['beidou', false],
      ['iridium-NEXT', false],
      ['spire', true],
    ],
    'invalid paths and duplicates of Core CATALOG_GROUPS are filtered out',
  );
  assert.equal((await source.readGroup('beidou')).ok, true);
  assert.equal((await source.readGroup('iridium-NEXT')).ok, true);
  assert.equal((await source.readSatcat('spire')).ok, true);
  await assert.rejects(source.readSatcat('beidou'), /Unknown satellite group/);
  await assert.rejects(
    source.readSatcat('iridium-NEXT'),
    /Unknown satellite group/,
  );
  await assert.rejects(
    source.readGroup('../active'),
    /Unknown satellite group/,
  );
  assert.deepEqual(urls, [
    '/api/celestrak/beidou',
    '/api/celestrak/iridium-NEXT',
    '/api/celestrak-satcat/spire',
  ]);
});

test('the classified group reads its own route and has no SATCAT', async () => {
  const urls = [];
  const source = createSatelliteSource({
    fetchImpl: async (url) => {
      urls.push(url);
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name) => (name === 'x-tle-cache' ? 'STALE-ERROR' : null),
        },
        text: async () => 'USA 224',
      };
    },
  });
  const read = await source.readGroup('classified');
  assert.deepEqual(urls, ['/api/satellites/classified']);
  assert.equal(read.text, 'USA 224');
  assert.equal(read.stale, true, 'the last copy says so');
  await assert.rejects(
    source.readSatcat('classified'),
    /Unknown satellite group/,
  );
  assert.equal(urls.length, 1, 'no SATCAT request is made for it');
});

test('a tracked classified satellite names its own source, others CelesTrak', async () => {
  const { createTracking } = await import('./tracking.js');
  const noop = () => {};
  const state = {
    _catalog: new Map([
      [
        37348,
        {
          name: 'USA 224',
          group: 'classified',
          satelliteClass: 'imaging',
          source: 'Amateur Optical Tracking (SeeSat-L)',
        },
      ],
      [25544, { name: 'ISS (ZARYA)', group: 'stations' }],
    ]),
  };
  const tracking = createTracking({
    state,
    services: {
      focus: { clearFocusTarget: noop },
      context: {
        clearTrackedSubjectContext: noop,
        getContextStore: () => ({ entities: new Map() }),
        refreshTrackedSubjectContext: noop,
        selectTrackedSubjectContext: noop,
      },
      readout: { refreshTrackedReadout: noop },
    },
    parts: {},
    source: {},
  });
  const at = { latitude: 1, longitude: 2, altitude: 500_000 };
  assert.equal(
    tracking._contextSubjectMetadata(37348, at).source,
    'Amateur Optical Tracking (SeeSat-L)',
  );
  assert.equal(tracking._contextSubjectMetadata(25544, at).source, 'CelesTrak');
});
