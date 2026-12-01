import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { createCategories } from './categories.js';
import {
  clearTr3bRegistry,
  setTr3b,
  tr3bAircraftClass,
} from '../../data/tr3bRegistry.js';
import { createThinning } from './thinning.js';

/** Looking straight down over (lon, lat) from `height` metres. */
const nadir = (lon, lat, height) => {
  const position = fromDegrees(lon, lat, height);
  const r = Math.hypot(position.x, position.y, position.z);
  return {
    position,
    direction: { x: -position.x / r, y: -position.y / r, z: -position.z / r },
    height,
    fovy: Math.PI / 3,
  };
};

// An eye 10,000 km over central Europe: squares there are hundreds of km.
const FAR_POSE = Object.freeze(nadir(10, 48, 10_000_000));

/** A flights layer's state with contacts drawn where `planes` say. */
function fixture(planes, { pose = FAR_POSE } = {}) {
  const icons = createContactIcons();
  const data = new Map();
  for (const plane of planes) {
    const {
      id,
      lat = 48,
      lon = 10,
      drawLat = lat,
      drawLon = lon,
      altitudeM = 10_000,
      onGround = false,
      klass = 'airliner',
      emergency,
    } = plane;
    data.set(id, {
      rawLat: lat,
      rawLon: lon,
      renderAltitudeM: altitudeM,
      onGround,
      klass,
      emergency,
    });
    icons.put({
      id,
      pos: fromDegrees(drawLon, drawLat, altitudeM),
      motion: { kind: 'hold', courseDeg: 0 },
      course: 0,
      size: [20, 20],
      scale: 1,
      show: true,
    });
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
  };
  const parts = {
    icons: {
      _displayMs: () => 0,
      _aboveHorizon: (position, horizon) => horizon.isPointVisible(position),
    },
    categories: { classOf: (id, meta) => meta?.klass },
  };
  let currentPose = pose;
  const thinning = createThinning({
    flightState,
    parts,
    cameraPose: () => currentPose,
  });
  return {
    flightState,
    parts,
    icons,
    thinning,
    setPose(next) {
      currentPose = next;
    },
    shownIds: () =>
      icons
        .ids()
        .filter((id) => icons.shown(id))
        .sort(),
    thinned: () => icons.ids().filter((id) => icons.thinned(id)),
  };
}

const crowd = (n, fields = {}) =>
  Array.from({ length: n }, (_, i) => ({
    id: `c${i}`,
    altitudeM: 5000 + i * 100,
    ...fields,
  }));

test('zoomed out, a crowded square shows two planes', () => {
  const f = fixture(crowd(5));
  f.thinning.refresh(0);
  assert.equal(f.thinned().length, 3);
});

test('the tracked plane, an emergency and a modelled plane always show', () => {
  const f = fixture([
    ...crowd(3),
    { id: 'tracked' },
    { id: 'mayday', emergency: { severity: 'emergency' } },
    { id: 'modelled' },
  ]);
  f.flightState._trackedIcao = 'tracked';
  f.flightState._models.set('modelled', {});
  f.thinning.refresh(0);
  for (const id of ['tracked', 'mayday', 'modelled'])
    assert.equal(f.icons.thinned(id), false, id);
});

test('zoomed out, helicopters, light aircraft and ground vehicles hide even alone', () => {
  const f = fixture([
    { id: 'heli', lat: 10, klass: 'helicopter' },
    { id: 'cessna', lat: 20, klass: 'light' },
    { id: 'tug', lat: 30, klass: 'vehicle', onGround: true },
    { id: 'glider', lat: 40, klass: 'glider' },
    { id: 'jet', lat: 50 },
  ]);
  f.thinning.refresh(0);
  assert.deepEqual(f.thinned().sort(), ['cessna', 'glider', 'heli', 'tug']);
});

test('under the thinning height every aircraft draws', () => {
  const f = fixture(
    [...crowd(5), { id: 'heli', lat: 10, klass: 'helicopter' }],
    { pose: nadir(10, 48, 900_000) },
  );
  f.thinning.refresh(0);
  assert.equal(f.thinned().length, 0);
});

test('between the two heights the camera keeps the mode it came with', () => {
  const f = fixture(crowd(5));
  f.thinning.refresh(0);
  f.setPose(nadir(10, 48, 1_100_000));
  f.thinning.refresh(0);
  assert.equal(f.thinned().length, 3, 'still thinned coming down');
  f.setPose(nadir(10, 48, 950_000));
  f.thinning.refresh(1);
  assert.equal(f.thinned().length, 0, 'all below the lower height');
  f.setPose(nadir(10, 48, 1_100_000));
  f.thinning.refresh(2);
  assert.equal(f.thinned().length, 0, 'still all going up');
  f.setPose(nadir(10, 48, 1_250_000));
  f.thinning.refresh(3);
  assert.equal(f.thinned().length, 3, 'thinned again above the upper one');
});

test('zooming in only adds aircraft, zooming out only removes them', () => {
  const planes = [];
  for (let i = 0; i < 400; i++)
    planes.push({
      id: `p${i}`,
      lat: 44 + ((i * 37) % 100) / 12,
      lon: 4 + ((i * 53) % 100) / 8,
    });
  const f = fixture(planes, { pose: nadir(9, 48, 8_000_000) });
  let previous = null;
  for (const [i, height] of [
    8_000_000, 5_000_000, 3_000_000, 2_000_000, 1_300_000,
  ].entries()) {
    f.setPose(nadir(9, 48, height));
    f.thinning.refresh(i);
    const shown = new Set(f.shownIds());
    if (previous) {
      const lost = [...previous].filter((id) => !shown.has(id));
      assert.deepEqual(lost, [], `zooming in to ${height} m`);
    }
    previous = shown;
  }
});

test('in the cockpit nothing is thinned, and what was comes back', () => {
  const f = fixture(crowd(5));
  f.thinning.refresh(0);
  assert.ok(f.thinned().length > 0);
  f.flightState._cockpitContactMode = true;
  f.thinning.refresh(1);
  assert.equal(f.thinned().length, 0);
});

test('contacts beyond the horizon are left as they are', () => {
  // The far side of the Earth from the eye.
  const f = fixture(crowd(5, { lat: -48, lon: -170 }));
  f.icons.setThinned('c0', true);
  f.thinning.refresh(0);
  assert.deepEqual(f.thinned(), ['c0']);
});

test('a contact with no drawn position stays shown', () => {
  const f = fixture(crowd(4));
  f.thinning.refresh(0);
  const thinnedId = f.thinned()[0];
  f.icons.update(thinnedId, { pos: null });
  f.thinning.refresh(1);
  assert.equal(f.icons.thinned(thinnedId), false);
});

test('a helicopter converted to a TR-3B is thinned as Other, not left out', () => {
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

test('the tick waits a second while the camera is still', () => {
  const f = fixture(crowd(5));
  f.thinning.tick(0);
  const thinnedId = f.thinned()[0];
  f.flightState._trackedIcao = thinnedId;
  f.thinning.tick(500);
  assert.equal(f.icons.thinned(thinnedId), true, 'not yet');
  f.thinning.tick(1000);
  assert.equal(f.icons.thinned(thinnedId), false);
});

test('the tick runs sooner while the camera moves', () => {
  const f = fixture(crowd(5));
  f.thinning.tick(0);
  const thinnedId = f.thinned()[0];
  f.flightState._trackedIcao = thinnedId;
  f.setPose(nadir(10.5, 48, 10_000_000));
  f.thinning.tick(300);
  assert.equal(f.icons.thinned(thinnedId), false);
});

test('a square is keyed where its contacts are drawn', () => {
  // All three reports fall in one square; H1 and H2 draw some 220 km east.
  const f = fixture(
    [
      { id: 'L', lat: 0.01, lon: 0.01 },
      { id: 'H1', lat: 0.01, lon: 0.011, drawLon: 2.011 },
      { id: 'H2', lat: 0.011, lon: 0.01, drawLon: 2.01 },
    ],
    { pose: nadir(1, 0, 3_000_000) },
  );
  f.thinning.refresh(0);
  assert.deepEqual(f.shownIds(), ['H1', 'H2', 'L']);
});

test('contacts not yet seen take no slot', () => {
  const f = fixture([{ id: 'L' }, { id: 'H1' }, { id: 'H2' }]);
  f.icons.setUnseen('H1', true);
  f.icons.setUnseen('H2', true);
  f.icons.setThinned('H2', true);
  f.thinning.refresh(0);
  assert.deepEqual(f.shownIds(), ['L']);
  assert.equal(f.icons.thinned('H2'), true);
});

test('with only small categories shown, they are not left out', () => {
  const f = fixture([{ id: 'heli', klass: 'helicopter' }]);
  f.flightState._categories = {
    airliners: false,
    regional: false,
    bizjets: false,
    light: false,
    helicopters: true,
    ground: false,
    other: false,
  };
  f.thinning.refresh(0);
  assert.deepEqual(f.shownIds(), ['heli']);
});

test('with an airline or type filter set, small types are not left out', () => {
  const f = fixture([
    { id: 'cessna', lat: 10, klass: 'light' },
    { id: 'heli', lat: 20, klass: 'helicopter' },
  ]);
  f.flightState._flightFilter = { airlines: [], types: ['C172'] };
  f.thinning.refresh(0);
  assert.deepEqual(f.shownIds(), ['cessna', 'heli']);
  f.flightState._flightFilter = { airlines: ['ABC'], types: [] };
  f.thinning.refresh(1);
  assert.deepEqual(f.shownIds(), ['cessna', 'heli']);
  // With the filter cleared they yield to the larger categories again.
  f.flightState._flightFilter = { airlines: [], types: [] };
  f.thinning.refresh(2);
  assert.deepEqual(f.shownIds(), []);
});

test('Light and Helicopters with an empty Other shown still draw zoomed out', () => {
  const planes = [
    { id: 'l1', klass: 'light', lon: -5, lat: 0 },
    { id: 'l2', klass: 'light', lon: 0, lat: 0 },
    { id: 'h1', klass: 'helicopter', lon: 5, lat: 0 },
  ];
  const f = fixture(planes, { pose: nadir(0, 0, 3_000_000) });
  f.flightState._categories = {
    airliners: false,
    regional: false,
    bizjets: false,
    ground: false,
    light: true,
    helicopters: true,
    other: true,
  };
  f.thinning.refresh(0);
  assert.deepEqual(f.shownIds(), ['h1', 'l1', 'l2']);
});

test('with only Other shown, its gliders are thinned like other planes', () => {
  const planes = ['g1', 'g2', 'g3'].map((id) => ({
    id,
    klass: 'glider',
    lat: 0,
    lon: 0,
  }));
  const f = fixture(planes, { pose: nadir(0, 0, 3_000_000) });
  f.flightState._categories = {
    airliners: false,
    regional: false,
    bizjets: false,
    light: false,
    helicopters: false,
    ground: false,
    other: true,
  };
  f.thinning.refresh(0);
  assert.equal(f.shownIds().length, 2);
});
