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

function ingestionFor(catalogText, { source: sourceExtras = {} } = {}) {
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
  const { methods } = createIngestion({ state, services: {}, parts, source });
  return { state, update: () => methods.update({}) };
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
  assert.equal(second.satelliteClass, 'telecom');
  assert.equal(second.launchYear, 2019);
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
