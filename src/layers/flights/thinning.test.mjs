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

/** A flat projection around the eye: as many pixels per degree as a 600 px
 *  view of that height has, the centre in the middle of the view. */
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

/** A flights layer's state with contacts drawn where `planes` say. */
function fixture(planes, { pose = FAR_POSE } = {}) {
  const icons = createContactIcons();
  const data = new Map();
  for (const plane of planes) {
    const {
      id,
      lat = 48,
      lon = 10,
      altitudeM = 10_000,
      onGround = false,
      klass = 'airliner',
      emergency,
    } = plane;
    data.set(id, { onGround, klass, emergency });
    icons.put({
      id,
      pos: fromDegrees(lon, lat, altitudeM),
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
      // The presentation pass writes the fleet scale, shrink included.
      _applyIconPresentation: (id) =>
        icons.update(id, { scale: flightState._zoomIconScale ?? 1 }),
    },
    categories: { classOf: (id, meta) => meta?.klass },
  };
  let currentPose = pose;
  const thinning = createThinning({
    flightState,
    parts,
    cameraPose: () => currentPose,
    project: projector(() => currentPose),
    viewSize: () => VIEW,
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

/** `n` airliners at one spot. */
const pile = (n, fields = {}) =>
  Array.from({ length: n }, (_, i) => ({ id: `c${i}`, ...fields }));

test('aircraft piled on one spot show one', () => {
  const f = fixture(pile(5));
  f.thinning.refresh(0);
  assert.equal(f.shownIds().length, 1);
});

test('aircraft spread apart all show', () => {
  const f = fixture(
    [0, 1, 2, 3, 4].map((i) => ({ id: `s${i}`, lon: 6 + i * 2 })),
  );
  f.thinning.refresh(0);
  assert.equal(f.thinned().length, 0);
});

test('the tracked plane, an emergency and a modelled plane always show', () => {
  const f = fixture([
    ...pile(3),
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

test('high up, helicopters, light aircraft and ground vehicles hide even alone', () => {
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

test('small types come back below the lower height and go above the upper one', () => {
  const f = fixture([{ id: 'heli', klass: 'helicopter' }]);
  const at = (height, i) => {
    f.setPose(nadir(10, 48, height));
    f.thinning.refresh(i);
    return f.shownIds().length;
  };
  assert.equal(at(3_000_000, 0), 0);
  assert.equal(at(1_100_000, 1), 0, 'still out coming down');
  assert.equal(at(950_000, 2), 1, 'back below the lower height');
  assert.equal(at(1_100_000, 3), 1, 'still in going up');
  assert.equal(at(1_250_000, 4), 0, 'out again above the upper one');
});

test('close in nothing is thinned', () => {
  const f = fixture(pile(5), { pose: nadir(10, 48, 9_000) });
  f.thinning.refresh(0);
  assert.equal(f.thinned().length, 0);
});

test('in the cockpit nothing is thinned, and what was comes back', () => {
  const f = fixture(pile(5));
  f.thinning.refresh(0);
  assert.ok(f.thinned().length > 0);
  f.flightState._cockpitContactMode = true;
  f.thinning.refresh(1);
  assert.equal(f.thinned().length, 0);
});

test('contacts beyond the horizon are left as they are', () => {
  // The far side of the Earth from the eye.
  const f = fixture(pile(5, { lat: -48, lon: -170 }));
  f.icons.setThinned('c0', true);
  f.thinning.refresh(0);
  assert.deepEqual(f.thinned(), ['c0']);
});

test('contacts off screen are left as they are', () => {
  const f = fixture(pile(5, { lon: 40 }));
  f.icons.setThinned('c0', true);
  f.thinning.refresh(0);
  assert.deepEqual(f.thinned(), ['c0']);
});

test('a contact with no drawn position stays shown', () => {
  const f = fixture(pile(4));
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
  const f = fixture(pile(5));
  f.thinning.tick(0);
  const thinnedId = f.thinned()[0];
  f.flightState._trackedIcao = thinnedId;
  f.thinning.tick(500);
  assert.equal(f.icons.thinned(thinnedId), true, 'not yet');
  f.thinning.tick(1000);
  assert.equal(f.icons.thinned(thinnedId), false);
});

test('the tick runs sooner while the camera moves', () => {
  const f = fixture(pile(5));
  f.thinning.tick(0);
  const thinnedId = f.thinned()[0];
  f.flightState._trackedIcao = thinnedId;
  f.setPose(nadir(10.5, 48, 3_000_000));
  f.thinning.tick(300);
  assert.equal(f.icons.thinned(thinnedId), false);
});

test('contacts not yet seen take no room', () => {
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
    { id: 'cessna', lon: 6, klass: 'light' },
    { id: 'heli', lon: 14, klass: 'helicopter' },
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

test('Light and Helicopters with an empty Other shown still draw high up', () => {
  const f = fixture([
    { id: 'l1', klass: 'light', lon: 5 },
    { id: 'l2', klass: 'light', lon: 10 },
    { id: 'h1', klass: 'helicopter', lon: 15 },
  ]);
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
  const f = fixture(pile(3, { klass: 'glider' }));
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
  assert.equal(f.shownIds().length, 1);
});

test('icons keep their size up to 1,000 km and shrink above it', () => {
  const f = fixture([{ id: 'a' }]);
  const scaleAt = (height, i) => {
    f.setPose(nadir(10, 48, height));
    f.thinning.refresh(i);
    return f.icons.item('a').scale;
  };
  assert.equal(scaleAt(500_000, 0), 1);
  assert.equal(scaleAt(1_000_000, 1), 1);
  const at3000 = scaleAt(3_000_000, 2);
  assert.ok(Math.abs(at3000 - (1 / 3) ** 0.8) < 0.05, `${at3000}`);
  assert.ok(scaleAt(12_000_000, 3) >= 0.25 - 1e-9);
  assert.equal(scaleAt(40_000_000, 4), 0.25);
  assert.equal(scaleAt(800_000, 5), 1);
});

test('smaller icons fit more aircraft zoomed out', () => {
  // Two airliners 8 px apart on screen: too close for full-size icons, room
  // enough once they have shrunk.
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
