import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import {
  clearSpotlight,
  setSpotlight,
} from '../../data/spotlight.js';
import {
  clearTr3bRegistry,
  setTr3b,
  tr3bAircraftClass,
} from '../../data/tr3bRegistry.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { createCategories } from './categories.js';
import { createThinning } from './thinning.js';
import {
  FLIGHT_THIN_TUNING_DEFAULTS,
  createFlightThinTuning,
  drawnHeightShrink,
} from './thinTuning.js';

const VIEW = Object.freeze({ width: 800, height: 600 });

/** Looking straight down over (lon, lat) from `height` metres. */
const nadir = (lon, lat, height) => {
  const position = fromDegrees(lon, lat, height);
  const r = Math.hypot(position.x, position.y, position.z);
  return {
    lon,
    lat,
    position,
    direction: { x: -position.x / r, y: -position.y / r, z: -position.z / r },
    height,
    fovy: Math.PI / 3,
  };
};

// An eye 3,000 km over central Europe.
const FAR_POSE = Object.freeze(nadir(10, 48, 3_000_000));

function projector(getPose) {
  return (position) => {
    const pose = getPose();
    const r = Math.hypot(position.x, position.y);
    const lat = (Math.atan2(position.z, r) * 180) / Math.PI;
    const lon = (Math.atan2(position.y, position.x) * 180) / Math.PI;
    const pxPerDeg = (111_320 * VIEW.height) / (pose.height * 1.1547);
    return {
      x: VIEW.width / 2 + (lon - pose.lon) * pxPerDeg,
      y: VIEW.height / 2 - (lat - pose.lat) * pxPerDeg,
    };
  };
}

function fixture(planes, { pose = FAR_POSE, focusTarget = null, militaryIds = new Set() } = {}) {
  const icons = createContactIcons();
  const data = new Map();
  const replanned = [];
  let recedeSyncs = 0;
  let farScaleSyncs = 0;
  let displayMs = 1_000;

  for (const plane of planes) {
    const {
      id,
      lat = 48,
      lon = 10,
      altitudeM = 10_000,
      onGround = false,
      klass = 'airliner',
      emergency,
      squawk,
      expiresAt = Infinity,
      focus = 1,
    } = plane;
    data.set(id, { onGround, klass, emergency, squawk });
    icons.put(
      {
        id,
        pos: fromDegrees(lon, lat, altitudeM),
        motion: { kind: 'hold', courseDeg: 0 },
        course: 0,
        size: [20, 20],
        scale: 1,
        focus,
        show: true,
      },
      { expiresAt },
    );
  }

  const flightState = {
    _icons: icons,
    _viewer: {},
    records: { data },
    _trackedIcao: null,
    _models: new Map(),
    _cockpitContactMode: false,
    _pendingTrackingRestore: null,
    _restoreCandidate: null,
    _categories: {},
    _focusEvidenceIds: new Set(),
    _thinningHashes: new Map(),
    _thinningDirty: false,
    _iconFocusActive: 0,
  };

  const parts = {
    icons: {
      _displayMs: () => displayMs,
      _aboveHorizon: (position, horizon) => horizon.isPointVisible(position),
      _planIcon: (id) => replanned.push(id),
      _syncRecede: () => {
        recedeSyncs += 1;
      },
      _syncFarScale: () => {
        farScaleSyncs += 1;
      },
    },
    categories: { classOf: (_id, meta) => meta?.klass },
  };

  const tuning = createFlightThinTuning();
  let currentPose = pose;
  let currentFocus = focusTarget;
  const thinning = createThinning({
    flightState,
    services: {
      focus: {
        getFocusTarget: () => currentFocus,
        nearFarScalarValueAtDistance: () => 1,
      },
      militaryRegistry: {
        isMilitaryIcao: (id) => militaryIds.has(id),
      },
    },
    parts,
    tuning,
    cameraPose: () => currentPose,
    project: projector(() => currentPose),
    viewSize: () => VIEW,
  });

  return {
    flightState,
    parts,
    icons,
    thinning,
    tuning,
    replanned,
    get recedeSyncs() {
      return recedeSyncs;
    },
    get farScaleSyncs() {
      return farScaleSyncs;
    },
    setPose(next) {
      currentPose = next;
    },
    setFocus(next) {
      currentFocus = next;
    },
    setDisplayMs(ms) {
      displayMs = ms;
    },
    shownIds: () =>
      icons
        .ids()
        .filter((id) => icons.shown(id))
        .sort(),
    thinned: () => icons.ids().filter((id) => icons.thinned(id)),
  };
}

const pile = (n, fields = {}) =>
  Array.from({ length: n }, (_, i) => ({ id: `c${i}`, ...fields }));

test('aircraft piled on one spot keep the highest HAL-1237 rank', () => {
  const f = fixture(
    [
      { id: 'gnd', klass: 'airliner', onGround: true },
      { id: 'biz', klass: 'bizjet' },
      { id: 'jet', klass: 'airliner' },
      { id: 'wb', klass: 'widebody' },
      { id: 'mil', klass: 'fastjet' },
    ],
    { militaryIds: new Set(['mil']) },
  );
  f.thinning.refresh(0);
  assert.deepEqual(f.shownIds(), ['mil']);
});

test('aircraft spread apart all show and stats report live counts', () => {
  const f = fixture(
    [0, 1, 2, 3, 4].map((i) => ({ id: `s${i}`, lon: 6 + i * 2 })),
  );
  f.thinning.refresh(0);
  assert.equal(f.thinned().length, 0);
  assert.deepEqual(f.thinning.stats(), {
    drawn: 5,
    total: 5,
    thinned: 0,
    heightM: 3_000_000,
  });
});

test('tracked, pending-restore, focused, modelled, emergency, squawk 7700, and spotlighted flights are pinned', () => {
  setSpotlight({ layerKey: 'flights', matchIdsByLayer: { flights: ['spot'] } });
  try {
    const f = fixture([
      ...pile(3),
      { id: 'tracked' },
      { id: 'pending' },
      { id: 'focused' },
      { id: 'evidence' },
      { id: 'modelled' },
      { id: 'mayday', emergency: { severity: 'emergency' } },
      { id: 'sq7700', squawk: '7700' },
      { id: 'spot' },
    ]);
    f.flightState._trackedIcao = 'tracked';
    f.flightState._pendingTrackingRestore = { id: 'pending' };
    f.flightState._models.set('modelled', {});
    f.flightState._focusEvidenceIds.add('evidence');
    f.setFocus({ ownerLayer: 'flights', id: 'focused' });
    f.thinning.refresh(0);
    for (const id of [
      'tracked',
      'pending',
      'focused',
      'evidence',
      'modelled',
      'mayday',
      'sq7700',
      'spot',
    ]) {
      assert.equal(f.icons.thinned(id), false, id);
    }
    assert.equal(f.thinned().length, 3, 'non-pinned pile yields to pinned icons');
  } finally {
    clearSpotlight();
  }
});

test('high up, helicopters, light aircraft, ground vehicles, and gliders hide even alone', () => {
  const f = fixture([
    { id: 'heli', lon: 4, klass: 'helicopter' },
    { id: 'cessna', lon: 7, klass: 'light' },
    { id: 'tug', lon: 10, klass: 'vehicle', onGround: true },
    { id: 'glider', lon: 13, klass: 'glider' },
    { id: 'jet', lon: 16 },
  ]);
  f.thinning.refresh(0);
  assert.deepEqual(f.thinned().sort(), ['cessna', 'glider', 'heli', 'tug']);
});

test('small types come back below THIN_SMALL_TYPES_BACK_M and hide above THIN_SMALL_TYPES_FROM_M', () => {
  const f = fixture([{ id: 'heli', klass: 'helicopter' }]);
  const at = (height, i) => {
    f.setPose(nadir(10, 48, height));
    f.thinning.refresh(i);
    return f.shownIds().length;
  };
  assert.equal(at(3_000_000, 0), 0);
  assert.equal(at(1_100_000, 1), 0, 'still out coming down');
  assert.equal(at(950_000, 2), 1, 'back below 1,000 km');
  assert.equal(at(1_100_000, 3), 1, 'still in going up');
  assert.equal(at(1_250_000, 4), 0, 'out again above 1,200 km');
});

test('close in (< 10 km) and in Cockpit mode nothing is thinned', () => {
  const close = fixture(pile(5), { pose: nadir(10, 48, 9_000) });
  close.thinning.refresh(0);
  assert.equal(close.thinned().length, 0);

  const f = fixture(pile(5));
  f.thinning.refresh(0);
  assert.ok(f.thinned().length > 0);
  f.flightState._cockpitContactMode = true;
  f.thinning.refresh(1);
  assert.equal(f.thinned().length, 0);
});

test('unthinning replans expired contacts and re-enables focus recovery', () => {
  const f = fixture([
    { id: 'a', expiresAt: 500, focus: 0.4 },
    { id: 'b', expiresAt: 500, focus: 0.4 },
  ]);
  f.thinning.refresh(0);
  const thinnedId = f.thinned()[0];
  assert.ok(thinnedId);
  f.replanned.length = 0;
  f.flightState._iconFocusActive = 0;

  f.setPose(nadir(10, 48, 5_000));
  f.thinning.refresh(1);
  assert.deepEqual(f.replanned, [thinnedId]);
  assert.equal(f.flightState._iconFocusActive, 1);
});

test('Replay unseen contacts take no room and are never left masked as thinned', () => {
  const f = fixture([{ id: 'L' }, { id: 'H1' }, { id: 'H2' }]);
  f.icons.setUnseen('H1', true);
  f.icons.setUnseen('H2', true);
  f.icons.setThinned('H2', true);
  f.thinning.refresh(0);
  assert.deepEqual(f.shownIds(), ['L']);
  assert.equal(f.icons.thinned('H1'), false);
  assert.equal(f.icons.thinned('H2'), false, 'unseen contact stays due(t)-eligible');
});

test('a helicopter converted to a TR-3B is thinned as Other, not dropped as smallType', () => {
  clearTr3bRegistry();
  setTr3b('heli', true);
  try {
    const f = fixture([{ id: 'heli', klass: 'helicopter' }]);
    f.parts.categories = createCategories({
      flightState: f.flightState,
      services: { aircraftPresentation: { tr3bAircraftClass } },
      parts: f.parts,
      layer: {},
    });
    f.thinning.refresh(0);
    assert.deepEqual(f.shownIds(), ['heli']);
  } finally {
    clearTr3bRegistry();
  }
});

test('small categories and airline/type filters escape small-type suppression', () => {
  const onlyHelis = fixture([{ id: 'heli', klass: 'helicopter' }]);
  onlyHelis.flightState._categories = {
    airliners: false,
    regional: false,
    bizjets: false,
    light: false,
    helicopters: true,
    ground: false,
    other: false,
  };
  onlyHelis.thinning.refresh(0);
  assert.deepEqual(onlyHelis.shownIds(), ['heli']);

  const filtered = fixture([
    { id: 'cessna', lon: 6, klass: 'light' },
    { id: 'heli', lon: 14, klass: 'helicopter' },
  ]);
  filtered.flightState._flightFilter = { airlines: [], types: ['C172'] };
  filtered.thinning.refresh(0);
  assert.deepEqual(filtered.shownIds(), ['cessna', 'heli']);
  filtered.flightState._flightFilter = { airlines: [], types: [] };
  filtered.thinning.refresh(1);
  assert.deepEqual(filtered.shownIds(), []);
});

test('tick cadence: 1,000 ms still, 250 ms moving, immediate on state or tuning change', () => {
  const f = fixture(pile(4));
  f.thinning.tick(0);
  const firstThinned = f.thinned()[0];
  // Change focus target (not tracked/dirty): still camera waits 1,000 ms.
  f.setFocus({ ownerLayer: 'flights', id: firstThinned });
  f.thinning.tick(500);
  assert.equal(f.icons.thinned(firstThinned), true, 'still waits 1,000 ms');
  f.thinning.tick(1_000);
  assert.equal(f.icons.thinned(firstThinned), false);

  // Moving camera refreshes after 250 ms.
  const secondThinned = f.thinned()[0];
  f.setFocus({ ownerLayer: 'flights', id: secondThinned });
  f.setPose(nadir(10.5, 48, 3_000_000));
  f.thinning.tick(1_300);
  assert.equal(f.icons.thinned(secondThinned), false);

  // Tuning change triggers immediate _syncRecede, _syncFarScale, and overlap refresh.
  assert.equal(f.recedeSyncs, 0);
  assert.equal(f.farScaleSyncs, 0);
  f.tuning.set({ overlap: 0, sizeStrength: 0.8, farScale: 0.9 });
  f.thinning.tick(1_301);
  assert.equal(f.recedeSyncs, 1);
  assert.equal(f.farScaleSyncs, 1);
  assert.equal(f.thinned().length, 0, 'overlap: 0 unthins all immediately');
});

test('smaller icons fit more aircraft zoomed out', () => {
  const pxPerDeg = (height) => (111_320 * 600) / (height * 1.1547);
  const spread = (height) => 8 / pxPerDeg(height);
  const near = fixture(
    [
      { id: 'a', lon: 10 },
      { id: 'b', lon: 10 + spread(1_000_000) },
    ],
    { pose: nadir(10, 48, 1_000_000) },
  );
  near.thinning.refresh(0);
  assert.equal(near.shownIds().length, 1);

  const far = fixture(
    [
      { id: 'a', lon: 10 },
      { id: 'b', lon: 10 + spread(8_000_000) },
    ],
    { pose: nadir(10, 48, 8_000_000) },
  );
  far.thinning.refresh(0);
  assert.equal(far.shownIds().length, 2);
});

test('runtime tuning hook supports get, set, reset, stats, clamping, and globalThis exposure', () => {
  const tuning = createFlightThinTuning();
  assert.deepEqual(tuning.get(), FLIGHT_THIN_TUNING_DEFAULTS);
  assert.deepEqual(tuning.get(), {
    sizeStrength: 0.5,
    overlap: 0.8,
    farScale: 0.75,
  });

  let changes = 0;
  const detach = tuning.attachProvider(
    () => ({ drawn: 120, total: 300, thinned: 180, heightM: 23_770_000 }),
    () => {
      changes += 1;
    },
  );
  assert.deepEqual(tuning.stats(), {
    drawn: 120,
    total: 300,
    thinned: 180,
    heightM: 23_770_000,
  });

  tuning.set({ sizeStrength: 2, overlap: -1, farScale: 5 });
  assert.deepEqual(tuning.get(), {
    sizeStrength: 1,
    overlap: 0,
    farScale: 2,
  });
  assert.equal(changes, 1);
  assert.deepEqual(tuning.heightShrink, drawnHeightShrink(1));

  tuning.reset();
  assert.deepEqual(tuning.get(), FLIGHT_THIN_TUNING_DEFAULTS);
  assert.equal(changes, 2);

  detach();
  assert.equal(tuning.stats().total, 0);

  // Public singleton hook is exposed on globalThis without any DOM dependency.
  assert.equal(typeof globalThis.__gevFlightThinTuning?.get, 'function');
  assert.equal(typeof globalThis.__gevFlightThinTuning?.set, 'function');
  assert.equal(typeof globalThis.__gevFlightThinTuning?.reset, 'function');
  assert.equal(typeof globalThis.__gevFlightThinTuning?.stats, 'function');
});

test('flight subordination reproduces exact defaults at s = 0, interpolates cleanly across 250-800 km, and never dims pinned contacts', async () => {
  const {
    flightSubordinationStrength,
    setStaticLayerEnabled,
    resetStaticLayerPresence,
  } = await import('../../data/staticLayerPresence.js');
  const { createAircraftIcons } =
    await import('../../data/aircraftIconLayer.js');
  const { bindRenderer } = await import('../../render/rendererOf.js');
  const { fakeDrawPort } = await import('../../testSupport/fakeDrawPort.mjs');

  resetStaticLayerPresence();
  assert.equal(flightSubordinationStrength(3_600_000, false), 0);
  assert.equal(flightSubordinationStrength(250_000, true), 0);
  assert.equal(flightSubordinationStrength(800_000, true), 1);
  assert.equal(flightSubordinationStrength(3_600_000, true), 1);
  const mid = flightSubordinationStrength(450_000, true);
  assert.ok(mid > 0 && mid < 1, `smooth midpoint ${mid}`);
  assert.equal(Math.round(mid * 8) / 8, mid, 'quantised to 8 steps');

  const tuning = createFlightThinTuning();
  tuning.setSubordination(0);
  assert.deepEqual(tuning.get(), FLIGHT_THIN_TUNING_DEFAULTS);
  assert.equal(tuning.fleetAlpha, 1);

  tuning.setSubordination(1);
  assert.equal(tuning.sizeStrength, 0.8);
  assert.equal(tuning.overlap, 2.4);
  assert.equal(tuning.farScale, 0.5);
  assert.equal(tuning.fleetAlpha, 0.5);
  assert.ok(Math.abs(tuning.heightShrink.shrinkPower - 0.64) < 1e-9);
  assert.ok(Math.abs(tuning.heightShrink.shrinkFloor - 0.25 ** 0.8) < 1e-9);

  // Verify aircraftIconLayer dims ordinary fleet icons to 0.50 at s = 1 while
  // keeping tracked, emergency, military, and 3D-model contacts at full alpha.
  const fake = fakeDrawPort();
  const viewer = {};
  bindRenderer(viewer, {
    capabilities: new Set(['iconTrueSize']),
    draw: fake,
  });
  const state = {
    _viewer: viewer,
    _trackedIcao: 'trk1',
    _models: new Set(['mdl1']),
    _focusEvidenceIds: new Set(),
    _positionHistory: new Map(),
    records: {
      data: new Map([
        ['civ1', { klass: 'airliner' }],
        ['stale1', { klass: 'airliner' }],
        ['trk1', { klass: 'airliner' }],
        ['emg1', { klass: 'airliner', squawk: '7700' }],
        ['mil1', { klass: 'airliner' }],
        ['mdl1', { klass: 'airliner' }],
      ]),
      missingPolls: new Map([['stale1', 1]]),
    },
  };
  let alphaNow = 0.5;
  const icons = createAircraftIcons({
    state,
    layerId: 'flights',
    displayDelay: { currentMs: 0 },
    staleAlpha: 0.45,
    courseMaxDps: 90,
    cockpitContactSizePx: 6,
    fleetAlpha: () => alphaNow,
    services: {
      focus: { focusPassIsNeeded: () => false, getFocusTarget: () => null },
      militaryRegistry: { isMilitaryIcao: (id) => id === 'mil1' },
      sprites: { spriteDrawOrder: () => 0 },
    },
    parts: {
      rendering: {
        _iconKind: () => 'airliner',
        _fleetBillboardScale: () => 1,
        _fleetBillboardColor: () => [1, 1, 1, 1],
      },
      motion: { _displayTimeAt: (t) => t },
    },
  });
  icons._createIcons(viewer);
  for (const id of ['civ1', 'stale1', 'trk1', 'emg1', 'mil1', 'mdl1']) {
    icons._addIcon(id);
  }
  state._icons.flush();
  const set = [...fake.sets.values()].find((s) => s.kind === 'icons');
  const alphaOf = (id) => set.items.get(id).alpha;
  assert.equal(alphaOf('civ1'), 0.5);
  assert.equal(alphaOf('stale1'), Math.max(0.2, 0.45 * 0.5));
  assert.equal(alphaOf('trk1'), 1);
  assert.equal(alphaOf('emg1'), 1);
  assert.equal(alphaOf('mil1'), 1);
  assert.equal(alphaOf('mdl1'), 1);

  alphaNow = 1;
  assert.equal(icons._syncFleetAlpha(), true);
  state._icons.flush();
  assert.equal(alphaOf('civ1'), 1);
  assert.equal(alphaOf('stale1'), 0.45);

  setStaticLayerEnabled('cctv', true);
  assert.equal(flightSubordinationStrength(3_600_000), 1);
  resetStaticLayerPresence();
});

test('departing expired hidden flight refreshes live dead-reckoned position and uses batch projectMany', () => {
  const icons = createContactIcons();
  const data = new Map();
  const replanned = [];
  const pose = nadir(10, 48, 3_000_000);
  const scalarProject = projector(() => pose);
  let batchCalls = 0;

  // Two aircraft start overlapping at (10, 48): `leader` is a widebody (wins),
  // `departing` is a smaller airliner whose icon segment has already expired.
  data.set('leader', { onGround: false, klass: 'widebody' });
  data.set('departing', { onGround: false, klass: 'airliner' });
  icons.put(
    {
      id: 'leader',
      pos: fromDegrees(10, 48, 10_000),
      motion: { kind: 'hold', courseDeg: 0 },
      course: 0,
      size: [20, 20],
      scale: 1,
      focus: 1,
      show: true,
    },
    { expiresAt: Infinity },
  );
  icons.put(
    {
      id: 'departing',
      pos: fromDegrees(10, 48, 10_000),
      motion: { kind: 'hold', courseDeg: 0 },
      course: 0,
      size: [20, 20],
      scale: 1,
      focus: 1,
      show: true,
    },
    { expiresAt: 500 },
  );

  let departingLon = 10;
  const flightState = {
    _icons: icons,
    _viewer: {},
    records: { data },
    _categories: {
      airliners: true,
      regional: true,
      business: true,
      light: true,
      helicopters: true,
      other: true,
    },
    _trackedIcao: null,
    _pendingTrackIcao: null,
    _restoreTrackCandidateIcao: null,
    _models: new Set(),
    _focusEvidenceIds: new Set(),
    _flightFilter: null,
    _cockpitContactMode: false,
    _thinningDirty: false,
    _thinningHashes: new Map(),
  };

  const parts = {
    categories: createCategories({ flightState, services: {} }),
    icons: {
      _displayMs: () => 1_000,
      _aboveHorizon: () => true,
      _planIcon: (id) => replanned.push(id),
      _syncRecede: () => {},
      _syncFarScale: () => {},
    },
    motion: {
      _displayTimeAt: (ms) => ms,
      _deadReckon: (id, out) => {
        if (id !== 'departing') return null;
        const p = fromDegrees(departingLon, 48, 10_000);
        out.x = p.x;
        out.y = p.y;
        out.z = p.z;
        return out;
      },
    },
  };

  const thinning = createThinning({
    flightState,
    services: {},
    parts,
    tuning: createFlightThinTuning(),
    cameraPose: () => pose,
    projectMany: (source, out) => {
      batchCalls += 1;
      for (let i = 0; i < source.length / 3; i += 1) {
        const s = scalarProject({
          x: source[i * 3],
          y: source[i * 3 + 1],
          z: source[i * 3 + 2],
        });
        out[i * 2] = s.x;
        out[i * 2 + 1] = s.y;
      }
    },
    viewSize: () => VIEW,
  });

  // Pass 1: overlapping at (10, 48) -> leader wins, departing is thinned without replanning.
  thinning.refresh(0);
  assert.equal(batchCalls, 1, 'batch projectMany is called once per pass');
  assert.equal(icons.thinned('leader'), false);
  assert.equal(icons.thinned('departing'), true);
  assert.deepEqual(replanned, [], 'thinned flight incurs zero GPU replans');

  // Pass 2: live dead-reckoning moves departing far clear (14°E) even though its
  // icon segment is still expired at 10°E -> thinning detects it is clear and reveals it.
  departingLon = 14;
  thinning.refresh(2_000);
  assert.equal(batchCalls, 2);
  assert.equal(
    icons.thinned('departing'),
    false,
    'departing expired flight reappears once clear of the stationary winner',
  );
  assert.deepEqual(
    replanned,
    ['departing'],
    'reappearing expired flight triggers _planIcon once on reveal',
  );
});
