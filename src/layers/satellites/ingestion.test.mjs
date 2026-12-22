import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTleText, tleLineLaunchYear } from '../../sources/tle.js';
import { parseOrbitalElements } from '../../sources/orbitalElements.js';
import {
  SATCAT_KEEP_MS,
  SATCAT_WAIT_MS,
  createIngestion,
  groupOutageText,
} from './ingestion.js';
import { createOrbits } from './orbits.js';
import { createControls } from './controls.js';

// The ISS set (1 January 2024) with its catalog field swapped per satellite.
const ISS_LINE1 =
  '1 25544U 98067A   24001.50000000  .00016717  00000-0  30370-3 0  9993';
const ISS_LINE2 =
  '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50377579432323';

function tleSet(name, field) {
  return [
    name,
    ISS_LINE1.replace('25544', field),
    ISS_LINE2.replace('25544', field),
  ].join('\n');
}

// Orbit tracks hand their path to the renderer; positions pass through here.
const orbitParts = {
  rendering: { _rendererPositions: (positions) => positions },
};

function ingestionFor(
  catalogText,
  { source: sourceExtras = {}, services = {} } = {},
) {
  const state = {
    _trackingRefreshEpoch: 0,
    _activeUpdateControllers: new Set(),
    _points: new Map(),
    _orbitPaths: new Map(),
    _catalog: new Map(),
    _detectionObjects: new Map(),
    _denseLoadToken: 0,
    _catalogRevision: 0,
    _params: { catalog: 'core', showOrbits: false },
    _satcat: new Map(),
    _ucs: null,
    now: Date.now,
    coverageChanged() {},
  };
  const parts = {
    orbits: {
      parseTLE: parseOrbitalElements,
      propagatePosition: () => ({ longitude: 0, latitude: 0, altitude: 4e5 }),
    },
    labels: { _syncIssOverlay() {} },
    controls: {
      _pointStyleFor: () => ({}),
      _classVisible: () => true,
      _syncIssOrbit() {},
      _applyClassVisibility() {
        state.visibilityApplied = (state.visibilityApplied || 0) + 1;
      },
      _notifyRowControls() {
        state.rowNotified = (state.rowNotified || 0) + 1;
      },
    },
    rendering: {
      _clearPoints() {
        state._points.clear();
      },
      _clearOrbitPaths() {
        state._orbitPaths.clear();
      },
      _addPoint(noradId, position, style, show = true) {
        state._points.set(noradId, { position, show });
      },
      _setPointStyle() {},
      _showOrbitPath() {},
      _setOrbitPathShown() {},
    },
    tracking: {
      async _reconcileTrackedSubjectContext() {},
      _reconcileTrackedMarks() {},
      _applyPendingTrackingRestore() {},
    },
    catalog: {},
  };
  const source = {
    async readGroup(path) {
      const text =
        typeof catalogText === 'function' ? catalogText(path) : catalogText;
      return { ok: true, text };
    },
    ...sourceExtras,
  };
  const { methods } = createIngestion({ state, services, parts, source });
  return { state, parts, update: () => methods.update({}) };
}

test('every Alpha-5 satellite keeps its own catalog entry through dedupe', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const { state, update } = ingestionFor(
    [
      tleSet('FIRST', 'A0000'),
      tleSet('SECOND', 'B0001'),
      tleSet('THIRD', 'Z9999'),
    ].join('\n'),
  );
  await update();
  assert.deepEqual(
    [...state._catalog].map(([id, entry]) => [id, entry.name]),
    [
      [100000, 'FIRST'],
      [110001, 'SECOND'],
      [339999, 'THIRD'],
    ],
  );
  assert.deepEqual([...state._points.keys()], [100000, 110001, 339999]);
  assert.equal(state._count, 3);
});

test('a mission payload does not match a loaded satellite from another launch year', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  // SXM-11, international designator 2026-148A.
  const { state, update } = ingestionFor(
    [
      'SXM-11',
      '1 69728U 26148A   26208.65166678  .00000015  00000+0  00000+0 0  9990',
      '2 69728   0.0784 264.9826 0001797 240.4588 273.9506  1.00271527   440',
    ].join('\n'),
  );
  await update();
  const { getSatelliteOrbitTrack } = createOrbits({ state, parts: orbitParts });
  const track = (launchTime) =>
    getSatelliteOrbitTrack('Sirius SXM-11', { launchTime });
  assert.equal(track('2026-06-29T02:25:00Z')?.noradId, 69728);
  assert.equal(track('2030-06-29T02:25:00Z'), null);
});

test('a satellite with a blank designator keeps matching by name', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const { state, update } = ingestionFor(
    [
      'SXM-11',
      '1 69728U          26208.65166678  .00000015  00000+0  00000+0 0  9990',
      '2 69728   0.0784 264.9826 0001797 240.4588 273.9506  1.00271527   440',
    ].join('\n'),
  );
  await update();
  const { getSatelliteOrbitTrack } = createOrbits({ state, parts: orbitParts });
  assert.equal(tleLineLaunchYear('1 69728U          26208.65166678'), null);
  assert.equal(
    getSatelliteOrbitTrack('Sirius SXM-11', {
      launchTime: '2030-06-29T02:25:00Z',
    })?.noradId,
    69728,
  );
});

test('a hanging SATCAT read neither holds the catalog nor is lost when it lands', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answer;
  const satcatAnswer = new Promise((resolve) => {
    answer = resolve;
  });
  const { state, update } = ingestionFor(
    (path) => (path === 'stations' ? tleSet('OLD STAGE', '40115') : ''),
    { source: { readSatcat: () => satcatAnswer } },
  );
  state._enabled = true;
  const settle = async () => {
    for (let turn = 0; turn < 20; turn += 1)
      await new Promise((resolve) => setImmediate(resolve));
  };
  const rebuilt = update();
  await settle();
  t.mock.timers.tick(SATCAT_WAIT_MS);
  await rebuilt;
  // Built without SATCAT: neither name nor group says what it is (the
  // stations group alone makes no station).
  assert.equal(state._catalog.get(40115).satelliteClass, 'probes');
  const revision = state._catalogRevision;
  // SATCAT lands late: a rocket body.
  answer({
    ok: true,
    stale: true,
    text: 'OBJECT_NAME,OBJECT_ID,NORAD_CAT_ID,OBJECT_TYPE,OPS_STATUS_CODE,OWNER\nOLD STAGE,2014-048B,40115,R/B,,US',
  });
  await settle();
  assert.equal(state._catalog.get(40115).satelliteClass, 'debris');
  assert.equal(state._catalogRevision, revision + 1, 'the legend refreshes');
  assert.ok(state.visibilityApplied >= 1 && state.rowNotified >= 1);
  assert.equal(state._satcatState, 'stale', 'its staleness is kept');
});

test('a satellite in visual and resource is imaging, whichever group shows it', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  // A name no pattern knows, no UCS record and no SATCAT: only its groups.
  const { state, update } = ingestionFor((path) =>
    path === 'visual' || path === 'resource'
      ? tleSet('ZZ TESTSAT', '50001')
      : '',
  );
  await update();
  const sat = state._catalog.get(50001);
  assert.equal(sat.group, 'visual', 'shown under the first group');
  assert.deepEqual(sat.groups, ['visual', 'resource']);
  assert.equal(sat.satelliteClass, 'imaging');
});

test('a stale SATCAT copy never overrules a current read of the same object', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const header =
    'OBJECT_NAME,OBJECT_ID,NORAD_CAT_ID,OBJECT_TYPE,OPS_STATUS_CODE,OWNER\n';
  const { state, update } = ingestionFor(tleSet('ZZ TESTSAT', '50002'), {
    source: {
      // visual is current and says it died; resource, a cached copy, still
      // says it works.
      readSatcat: async (path) =>
        path === 'visual'
          ? { ok: true, text: `${header}ZZ TESTSAT,2015-001A,50002,PAY,-,US` }
          : path === 'resource'
            ? {
                ok: true,
                stale: true,
                text: `${header}ZZ TESTSAT,2015-001A,50002,PAY,+,US`,
              }
            : { ok: true, text: header },
    },
  });
  await update();
  assert.equal(state._catalog.get(50002).satelliteClass, 'debris');
});

test('a failed SATCAT read is told on the layer row, not only the console', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const { state, update } = ingestionFor(tleSet('OLD STAGE', '40115'), {
    source: { readSatcat: async () => ({ ok: false, text: '' }) },
  });
  await update();
  assert.equal(state._satcatState, 'unavailable');
  assert.ok(state.rowNotified >= 1, 'the row repaints');
  const controls = createControls({
    state: {
      ...state,
      _params: { ...state._params, showPoints: true },
      _classTallyCache: {},
    },
    services: { layerState: { isExplicitLayerStateOrigin: () => false } },
    parts: {},
    source: {},
  });
  const row = controls.methods.getRowControls();
  assert.equal(row.info, 'Classes may lag: SATCAT unavailable');
  assert.match(row.infoTitle, /SATCAT/);
  const current = createControls({
    state: {
      ...state,
      _satcatState: 'current',
      _params: { ...state._params, showPoints: true },
      _classTallyCache: {},
    },
    services: { layerState: { isExplicitLayerStateOrigin: () => false } },
    parts: {},
    source: {},
  });
  assert.equal(current.methods.getRowControls().info, '');
});

test('a current SATCAT read is kept between updates; a failed one is asked again', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const header =
    'OBJECT_NAME,OBJECT_ID,NORAD_CAT_ID,OBJECT_TYPE,OPS_STATUS_CODE\n';
  let reads = 0;
  let ok = true;
  const { state, update } = ingestionFor(tleSet('ZZ TESTSAT', '50003'), {
    source: {
      readSatcat: async () => {
        reads++;
        return ok
          ? { ok: true, text: `${header}ZZ TESTSAT,2015-001A,50003,PAY,-` }
          : { ok: false, text: '' };
      },
    },
  });
  await update();
  const perUpdate = reads;
  assert.ok(perUpdate > 0);
  await update();
  assert.equal(reads, perUpdate, 'a fresh read is not asked again');
  assert.equal(
    state._catalog.get(50003).satelliteClass,
    'debris',
    'the held records still class the rebuilt catalog',
  );

  state._satcatReadAtMs -= SATCAT_KEEP_MS;
  ok = false;
  await update();
  assert.equal(reads, 2 * perUpdate, 'an old read is asked again');
  assert.equal(state._satcatState, 'unavailable');
  await update();
  assert.equal(reads, 3 * perUpdate, 'a failed read is asked again');
});

test('a failed imaging-sensor pack is warned about, as the UCS pack is', async (t) => {
  t.mock.method(console, 'log', () => {});
  const warn = t.mock.method(console, 'warn', () => {});
  const { state, update } = ingestionFor(tleSet('OLD STAGE', '40115'), {
    source: {
      readSensors: async () => {
        throw new Error('chunk failed');
      },
    },
  });
  await update();
  assert.ok(
    warn.mock.calls.some((call) =>
      /sensor pack unavailable/i.test(call.arguments[0]),
    ),
    'the failure is not swallowed',
  );
  assert.equal(state._catalog.get(40115).sensor, null, 'base zoom steps');
});

test('treats an already-active Satellite catalog mode as idempotent', () => {
  const { satelliteCatalogModeChanged } = createControls({
    state: {},
    services: { layerState: {} },
    parts: {},
  });
  assert.equal(satelliteCatalogModeChanged('dense', 'dense'), false);
  assert.equal(satelliteCatalogModeChanged('core', 'core'), false);
  assert.equal(satelliteCatalogModeChanged('core', 'dense'), true);
  assert.equal(satelliteCatalogModeChanged('dense', 'core'), true);
  assert.equal(satelliteCatalogModeChanged('core', undefined), false);
});

// The ISS's elements as CelesTrak OMM JSON, with name, catalog number and
// designator swapped per satellite.
function ommRecord(name, norad, objectId) {
  return {
    OBJECT_NAME: name,
    OBJECT_ID: objectId,
    EPOCH: '2024-01-01T12:00:00.000000',
    MEAN_MOTION: 15.50377579,
    ECCENTRICITY: 0.0006703,
    INCLINATION: 51.6416,
    RA_OF_ASC_NODE: 247.4627,
    ARG_OF_PERICENTER: 130.536,
    MEAN_ANOMALY: 325.0288,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: 'U',
    NORAD_CAT_ID: norad,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 43232,
    BSTAR: 0.0003037,
    MEAN_MOTION_DOT: 0.00016717,
    MEAN_MOTION_DDOT: 0,
  };
}

test('OMM element sets keep their own groups, launch year and COSPAR ID', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  // Names no pattern knows, no UCS record and no SATCAT: only the groups
  // each object came in decide its class.
  const imager = ommRecord('ZZ TESTSAT', 100001, '2026-233A');
  const navsat = ommRecord('QQ TESTSAT', 50002, '2019-011B');
  const { state, update } = ingestionFor((path) =>
    JSON.stringify(
      path === 'visual' || path === 'resource'
        ? [imager]
        : path === 'gps-ops'
          ? [navsat]
          : [],
    ),
  );
  await update();
  const first = state._catalog.get(100001);
  assert.deepEqual(first.groups, ['visual', 'resource']);
  assert.equal(first.satelliteClass, 'imaging');
  assert.equal(first.launchYear, 2026);
  assert.equal(first.cosparId, '2026-233A');
  const second = state._catalog.get(50002);
  assert.deepEqual(second.groups, ['gps-ops']);
  assert.equal(second.satelliteClass, 'nav');
  assert.equal(second.launchYear, 2019);
});

test('in-flight update does not pre-seed source-unavailable and abort preserves prior tracking outcome', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const controller = new AbortController();
  let releaseRead;
  const pendingRead = new Promise((resolve) => {
    releaseRead = resolve;
  });
  const { state, update } = ingestionFor('', {
    source: {
      readGroup: async (_path, { signal } = {}) => {
        if (signal?.aborted) {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          throw err;
        }
        return new Promise((resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true },
          );
          pendingRead.then(resolve);
        });
      },
    },
  });
  state._lastTrackingRefreshOutcome = { status: 'accepted', epoch: 7 };
  const running = createIngestion({
    state,
    services: {},
    parts: {
      orbits: {
        parseTLE: parseOrbitalElements,
        propagatePosition: () => ({ longitude: 0, latitude: 0, altitude: 4e5 }),
      },
      labels: { _syncIssOverlay() {} },
      controls: {
        _pointStyleFor: () => ({}),
        _classVisible: () => true,
        _syncIssOrbit() {},
        _applyClassVisibility() {},
        _notifyRowControls() {},
      },
      rendering: {
        _clearPoints() {},
        _clearOrbitPaths() {},
        _addPoint() {},
        _setPointStyle() {},
        _showOrbitPath() {},
        _setOrbitPathShown() {},
      },
      tracking: {
        async _reconcileTrackedSubjectContext() {},
        _reconcileTrackedMarks() {},
        _applyPendingTrackingRestore() {},
      },
      catalog: {},
    },
    source: {
      readGroup: async (_path, { signal } = {}) =>
        new Promise((resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true },
          );
          pendingRead.then(resolve);
        }),
    },
  }).methods.update({}, { signal: controller.signal });

  // While fetch is still in flight, outcome must NOT be pre-seeded as source-unavailable.
  assert.equal(state._lastTrackingRefreshOutcome.status, 'accepted');
  controller.abort();
  await assert.rejects(running, { name: 'AbortError' });
  assert.equal(
    state._lastTrackingRefreshOutcome.status,
    'accepted',
    'abort preserves prior accepted outcome',
  );
  releaseRead({ ok: true, text: '' });
  void update;
});

test('partial CelesTrak outage stays degraded without LOAD FAILED while total outage reports unavailable and recovers', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  let mode = 'partial';
  const { state, update } = ingestionFor('', {
    source: {
      readGroup: async (path) => {
        if (mode === 'all-fail') return { ok: false, status: 503, text: '' };
        if (mode === 'partial' && (path === 'weather' || path === 'sar')) {
          return { ok: false, status: 503, text: '' };
        }
        return { ok: true, text: tleSet('ISS (ZARYA)', '25544') };
      },
    },
  });
  state._params.showPoints = true;
  state._classTallyCache = {};
  const controls = createControls({
    state,
    services: { layerState: { isExplicitLayerStateOrigin: () => false } },
    parts: {
      catalog: {},
      ingestion: { update },
      tracking: { _normalizeTrackedNorad: (id) => Number(id) },
    },
    source: {},
  });

  await update();
  const partialStats = controls.methods.getStats();
  assert.equal(partialStats.status, 'degraded');
  assert.equal(partialStats.degraded, true);
  assert.equal(
    partialStats.error,
    null,
    'partial outage leaves stats.error null so lifecycle does not flash LOAD FAILED',
  );
  assert.match(
    controls.methods.getRowControls().info,
    /2 CelesTrak groups unavailable/,
  );
  // Missing satellite during partial outage still resolves as source-unavailable (not permanently absent).
  const restoreMissing = await controls.methods.resolveTrackingRestoreTarget(
    '99999',
    { allowRefresh: false },
  );
  assert.equal(restoreMissing.status, 'source-unavailable');

  // Total outage retains existing points and sets unavailable error.
  mode = 'all-fail';
  await update();
  assert.equal(
    state._points.size,
    1,
    'retained last-good points on total outage',
  );
  const outageStats = controls.methods.getStats();
  assert.equal(outageStats.status, 'unavailable');
  assert.ok(outageStats.error);

  // Subsequent full recovery clears both partial count and error.
  mode = 'ok';
  await update();
  const okStats = controls.methods.getStats();
  assert.equal(okStats.status, 'nominal');
  assert.equal(okStats.error, null);
  assert.equal(okStats.degraded, false);
  assert.equal(controls.methods.getRowControls().info, '');
});

test('extraGroups with satcat:false never query SATCAT, 404 SATCAT suppresses retries per-group, and constellation/country/orbit metadata is populated', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const satcatCalls = [];
  const header =
    'OBJECT_NAME,OBJECT_ID,NORAD_CAT_ID,OBJECT_TYPE,OPS_STATUS_CODE,OWNER\n';
  const extraGroups = [
    { path: 'beidou', tag: 'beidou', label: 'BeiDou', satcat: false },
    { path: 'oneweb', tag: 'oneweb', label: 'OneWeb', satcat: false },
    { path: 'kuiper', tag: 'kuiper', label: 'Kuiper', satcat: false },
    { path: 'qianfan', tag: 'qianfan', label: 'Qianfan', satcat: false },
    {
      path: 'iridium-NEXT',
      tag: 'iridium-NEXT',
      label: 'Iridium NEXT',
      satcat: false,
    },
    { path: 'military', tag: 'military', label: 'Military', satcat: false },
    { path: 'spire', tag: 'spire', label: 'Spire', satcat: false },
    { path: 'noaa', tag: 'noaa', label: 'NOAA', satcat: false },
    { path: 'goes', tag: 'goes', label: 'GOES', satcat: false },
  ];
  const state = {
    _trackingRefreshEpoch: 0,
    _activeUpdateControllers: new Set(),
    _points: new Map(),
    _orbitPaths: new Map(),
    _catalog: new Map(),
    _detectionObjects: new Map(),
    _denseLoadToken: 0,
    _catalogRevision: 0,
    _params: { catalog: 'core', showOrbits: false },
    _satcat: new Map(),
    _satcatUnsupportedGroups: new Set(),
    _ucs: null,
    _coreIds: [],
    _coreCursor: 0,
    now: () => Date.UTC(2024, 0, 1, 12, 30, 0),
    coverageChanged() {},
  };
  const parts = {
    orbits: {
      parseTLE: parseOrbitalElements,
      propagatePosition: (_satrec, _date) => ({
        longitude: 0,
        latitude: 0,
        altitude: 21_500_000,
      }),
    },
    labels: { _syncIssOverlay() {} },
    controls: {
      _pointStyleFor: () => ({}),
      _classVisible: () => true,
      _syncIssOrbit() {},
      _applyClassVisibility() {},
      _notifyRowControls() {},
    },
    rendering: {
      _clearPoints() {
        state._points.clear();
      },
      _clearOrbitPaths() {},
      _addPoint(noradId, position) {
        state._points.set(noradId, { position, show: true });
      },
      _setPointStyle() {},
      _showOrbitPath() {},
      _setOrbitPathShown() {},
    },
    tracking: {
      async _reconcileTrackedSubjectContext() {},
      _reconcileTrackedMarks() {},
      _applyPendingTrackingRestore() {},
    },
    catalog: {},
  };
  const beidouOmm = {
    ...ommRecord('BEIDOU-3 M1', 43001, '2017-069A'),
    MEAN_MOTION: 1.8623,
    INCLINATION: 55.0,
  };
  const onewebOmm = ommRecord('ONEWEB-0123', 47258, '2020-100A');
  const source = {
    extraGroups,
    async readGroup(path) {
      if (path === 'visual' || path === 'beidou') {
        return { ok: true, text: JSON.stringify([beidouOmm]) };
      }
      if (path === 'oneweb') {
        return { ok: true, text: JSON.stringify([onewebOmm]) };
      }
      return { ok: true, text: '[]' };
    },
    async readSatcat(path) {
      satcatCalls.push(path);
      if (path === 'sar') return { ok: false, status: 404, text: '' };
      return {
        ok: true,
        status: 200,
        text: `${header}BEIDOU-3 M1,2017-069A,43001,PAY,+,PRC`,
      };
    },
  };
  const { methods } = createIngestion({
    state,
    services: {},
    parts,
    source,
    extraGroups,
  });

  await methods.update({});
  for (const g of extraGroups) {
    assert.equal(
      satcatCalls.includes(g.path),
      false,
      `satcat:false group ${g.path} must never request SATCAT`,
    );
  }
  assert.equal(
    state._satcatUnsupportedGroups.has('sar'),
    true,
    '404 SATCAT group is added to per-group unsupported set',
  );
  assert.equal(
    state._satcatState,
    'current',
    '404 on one unsupported SATCAT group does not poison overall _satcatState',
  );

  // Second update (after forcing SATCAT refresh window) must not retry 404 'sar'.
  satcatCalls.length = 0;
  state._satcatReadAtMs -= SATCAT_KEEP_MS + 1000;
  await methods.update({});
  assert.equal(
    satcatCalls.includes('sar'),
    false,
    '404 SATCAT group is not retried on subsequent updates',
  );

  const beidou = state._catalog.get(43001);
  assert.equal(beidou.group, 'visual', 'dedupe keeps first group');
  assert.deepEqual(beidou.groups, ['visual', 'beidou']);
  assert.equal(beidou.constellation, 'beidou');
  assert.equal(beidou.countryCode, 'CN');
  assert.equal(beidou.orbitClass, 'MEO');
  assert.equal(beidou.satelliteClass, 'nav');
  assert.ok(
    ArrayBuffer.isView(beidou.orbitSample),
    'orbitSample seeded on ingest',
  );

  const oneweb = state._catalog.get(47258);
  assert.equal(oneweb.constellation, 'oneweb');
  assert.equal(oneweb.countryCode, 'GB');
  assert.equal(oneweb.satelliteClass, 'telecom');
  assert.deepEqual(
    state._coreIds.slice().sort((a, b) => a - b),
    [43001, 47258],
  );
});

test('the classified group is read without SATCAT and its satellites name their source', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const satcatPaths = [];
  const { state, update } = ingestionFor(
    (path) =>
      path === 'classified'
        ? [tleSet('USA 224', '37348'), tleSet('Jumpseat 3 Rk', '06792')].join(
            '\n',
          )
        : path === 'visual'
          ? // An object both carry: CelesTrak's elements and source win.
            [tleSet('ZZ VISUAL', '50010'), tleSet('USA 224', '37348')].join(
              '\n',
            )
          : '',
    {
      source: {
        readSatcat: async (path) => {
          satcatPaths.push(path);
          return { ok: true, text: 'OBJECT_NAME,NORAD_CAT_ID\n' };
        },
      },
    },
  );
  await update();
  assert.ok(satcatPaths.length > 0);
  assert.ok(!satcatPaths.includes('classified'), 'no SATCAT read for it');
  assert.equal(state._satcatState, 'current', 'and no outage for it either');
  assert.equal(state._catalog.get(37348).group, 'visual');
  assert.equal(state._catalog.get(37348).source, undefined);
  const stage = state._catalog.get(6792);
  assert.equal(stage.group, 'classified');
  assert.equal(stage.source, 'Amateur Optical Tracking (SeeSat-L)');
  assert.equal(stage.satelliteClass, 'debris', 'its rocket body is debris');
});

test('a classified satellite is classified, whatever its name', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const { state, update } = ingestionFor((path) =>
    path === 'classified'
      ? [tleSet('Mentor 4', '33490'), tleSet('USA 653 StarSh', '50011')].join(
          '\n',
        )
      : path === 'stations'
        ? tleSet('ZZ STATIONS', '50012')
        : '',
  );
  await update();
  for (const id of [33490, 50011]) {
    assert.equal(state._catalog.get(id).satelliteClass, 'classified');
    assert.equal(
      state._catalog.get(id).source,
      'Amateur Optical Tracking (SeeSat-L)',
    );
  }
});

test('outage text names the source that failed, and the classified group alone is no catalog', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  let failing = new Set(['classified']);
  const { state, update } = ingestionFor('', {
    source: {
      async readGroup(path) {
        if (failing.has(path)) return { ok: false, status: 502, text: '' };
        return {
          ok: true,
          text: tleSet(`ZZ ${path}`, path === 'classified' ? '37348' : '50020'),
        };
      },
    },
  });
  await update();
  assert.equal(
    state._lastError,
    'Amateur Optical Tracking (SeeSat-L) feed unavailable',
  );
  assert.ok(state._catalog.has(50020));
  assert.equal(state._lastTrackingRefreshOutcome.status, 'partial');

  failing = new Set(['classified', 'geo']);
  await update();
  assert.equal(state._lastError, '1 CelesTrak group unavailable');

  failing = new Set([
    'stations',
    'visual',
    'gps-ops',
    'glo-ops',
    'galileo',
    'geo',
    'resource',
    'weather',
    'planet',
    'sar',
    'science',
    'last-30-days',
  ]);
  await update();
  assert.equal(state._lastError, 'CelesTrak unreachable');
  assert.ok(state._catalog.has(50020), 'the last catalog stays');
  assert.ok(!state._catalog.has(37348));
});

test('outage text counts CelesTrak groups and never calls the observers CelesTrak', () => {
  const amateur = {
    path: 'classified',
    source: 'Amateur Optical Tracking (SeeSat-L)',
  };
  assert.equal(groupOutageText([]), null);
  assert.equal(
    groupOutageText([amateur]),
    'Amateur Optical Tracking (SeeSat-L) feed unavailable',
  );
  assert.equal(
    groupOutageText([{ path: 'geo' }, { path: 'sar' }, amateur]),
    '2 CelesTrak groups unavailable',
  );
});

test('where a CelesTrak set wins, the classified group neither joins its groups nor classes it', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const { state, update } = ingestionFor((path) =>
    path === 'geo' || path === 'classified' ? tleSet('ZZ COMSAT', '50030') : '',
  );
  await update();
  const sat = state._catalog.get(50030);
  assert.equal(sat.group, 'geo');
  assert.deepEqual(sat.groups, ['geo']);
  assert.equal(sat.satelliteClass, 'telecom', 'not imaging');
  assert.equal(sat.source, undefined);
});

test('a poll marks each element-set parse and the take, in order, when a stage service is given', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const marks = [];
  let reads = 0;
  const { state, update } = ingestionFor(() => tleSet('FIRST', 'A0000'), {
    services: {
      stage(name, edge) {
        marks.push(`${name} ${edge}`);
        // The take ends once the poll's outcome is written.
        if (name === 'satellites.poll.take')
          marks.push(
            `  outcome ${state._lastTrackingRefreshOutcome?.status ?? 'none'}`,
          );
      },
    },
    source: {
      async readGroup() {
        reads++;
        return { ok: true, text: tleSet('FIRST', 'A0000') };
      },
    },
  });
  await update();
  assert.ok(reads > 1, 'several groups read');
  assert.deepEqual(marks, [
    ...Array.from({ length: reads }, () => [
      'satellites.poll.read start',
      'satellites.poll.read end',
    ]).flat(),
    'satellites.poll.take start',
    '  outcome none',
    'satellites.poll.take end',
    '  outcome accepted',
  ]);
  assert.equal(state._catalog.size, 1);
});

test('a failed group read is not marked, and a poll with nothing to take marks no take', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const marks = [];
  let answered = 0;
  let refused = 0;
  const { state, update } = ingestionFor('', {
    services: { stage: (name, edge) => marks.push(`${name} ${edge}`) },
    source: {
      async readGroup(path) {
        if (path.includes('stations')) {
          refused++;
          return { ok: false, text: '' };
        }
        answered++;
        return { ok: true, text: 'not an element set' };
      },
    },
  });
  await update();
  assert.equal(state._lastTrackingRefreshOutcome.status, 'source-unavailable');
  assert.ok(refused > 0 && answered > 0);
  assert.deepEqual(
    marks,
    Array.from({ length: answered }, () => [
      'satellites.poll.read start',
      'satellites.poll.read end',
    ]).flat(),
  );
});

test('without a stage service a poll takes the same catalog', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const text = [tleSet('FIRST', 'A0000'), tleSet('SECOND', 'B0001')].join('\n');
  const plain = ingestionFor(text);
  const marked = ingestionFor(text, { services: { stage() {} } });
  await plain.update();
  await marked.update();
  assert.deepEqual(
    [...marked.state._catalog.keys()],
    [...plain.state._catalog.keys()],
  );
  assert.equal(marked.state._count, plain.state._count);
  assert.equal(
    marked.state._lastTrackingRefreshOutcome.status,
    plain.state._lastTrackingRefreshOutcome.status,
  );
});

/** Whether every start mark has its end, in order, with none left open. */
function balanced(marks) {
  const open = new Set();
  for (const mark of marks) {
    const [name, edge] = mark.split(' ');
    if (edge === 'start') {
      if (open.has(name)) return false;
      open.add(name);
    } else if (!open.delete(name)) return false;
  }
  return open.size === 0;
}

/** A poll's result, as a later reader of the layer sees it. */
const pollResult = (state) => ({
  catalog: [...state._catalog.keys()],
  count: state._count,
  outcome: state._lastTrackingRefreshOutcome?.status,
});

test('a group whose parse throws still ends its read mark, and the poll goes on as without marks', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const text = tleSet('FIRST', 'A0000');
  const throwOnce = (h) => {
    const parse = h.parts.orbits.parseTLE;
    let calls = 0;
    h.parts.orbits.parseTLE = (body) => {
      if (calls++ === 0) throw new Error('bad element set');
      return parse(body);
    };
    return h;
  };
  const marks = [];
  const plain = throwOnce(ingestionFor(text));
  const marked = throwOnce(
    ingestionFor(text, {
      services: { stage: (name, edge) => marks.push(`${name} ${edge}`) },
    }),
  );
  await plain.update();
  await marked.update();
  assert.equal(marks[0], 'satellites.poll.read start');
  assert.equal(marks[1], 'satellites.poll.read end', 'ended as it threw');
  assert.ok(balanced(marks), marks.join('\n'));
  assert.ok(marks.includes('satellites.poll.take end'));
  assert.deepEqual(pollResult(marked.state), pollResult(plain.state));
});

test('a take that throws still ends its mark, and the poll fails as without marks', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const text = tleSet('FIRST', 'A0000');
  const throwInTake = (h) => {
    h.parts.tracking._reconcileTrackedMarks = () => {
      throw new Error('tracking failed');
    };
    return h;
  };
  const marks = [];
  const plain = throwInTake(ingestionFor(text));
  const marked = throwInTake(
    ingestionFor(text, {
      services: { stage: (name, edge) => marks.push(`${name} ${edge}`) },
    }),
  );
  await plain.update();
  await marked.update();
  assert.deepEqual(marks.slice(-2), [
    'satellites.poll.take start',
    'satellites.poll.take end',
  ]);
  assert.ok(balanced(marks), marks.join('\n'));
  assert.equal(
    marked.state._lastTrackingRefreshOutcome.status,
    'source-unavailable',
  );
  assert.deepEqual(pollResult(marked.state), pollResult(plain.state));
});

/** A poll's result, with what it does after the take, as a reader sees it. */
async function pollWith(services) {
  const h = ingestionFor(tleSet('FIRST', 'A0000'), { services });
  let coverage = 0;
  let reconciled = 0;
  h.state.coverageChanged = () => coverage++;
  h.parts.stationModels = [{ _reconcileCompanions: () => reconciled++ }];
  h.parts.catalog._loadDenseCatalog = async () => ({ status: 'loaded' });
  h.state._params.catalog = 'dense';
  await h.update();
  return {
    ...pollResult(h.state),
    failed: h.state._lastTrackingRefreshOutcome?.failedGroups,
    dense: await h.state._denseLoadPromise,
    coverage,
    reconciled,
  };
}

for (const name of ['satellites.poll.read', 'satellites.poll.take'])
  for (const edge of ['start', 'end'])
    test(`a stage service that throws on ${name} ${edge} changes nothing in the poll`, async (t) => {
      t.mock.method(console, 'log', () => {});
      t.mock.method(console, 'warn', () => {});
      const marks = [];
      const throwing = await pollWith({
        stage(markName, markEdge) {
          marks.push(`${markName} ${markEdge}`);
          if (markName === name && markEdge === edge)
            throw new Error('stage failed');
        },
      });
      assert.deepEqual(throwing, await pollWith({}));
      assert.equal(throwing.outcome, 'accepted');
      assert.equal(throwing.coverage, 1);
      // A start that threw is still ended.
      assert.ok(balanced(marks), marks.join('\n'));
      assert.ok(marks.includes(`${name} ${edge}`));
    });

test('a stage service whose getter throws changes nothing in the poll', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  let reads = 0;
  const services = {
    get stage() {
      reads++;
      throw new Error('stage getter failed');
    },
  };
  const throwing = await pollWith(services);
  assert.ok(reads > 0, 'the getter was read');
  assert.deepEqual(throwing, await pollWith({}));
  assert.equal(throwing.outcome, 'accepted');
});
