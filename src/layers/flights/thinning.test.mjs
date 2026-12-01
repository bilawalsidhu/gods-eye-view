import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { metresPerPixelPerMetre } from '../../geo/viewCells.js';
import { distance } from '../../geo/vector.js';
import { createCategories } from './categories.js';
import {
  clearTr3bRegistry,
  setTr3b,
  tr3bAircraftClass,
} from '../../data/tr3bRegistry.js';
import { createThinning, groundCellM } from './thinning.js';

// An eye 10,000 km over central Europe: every square there is hundreds of km.
const FAR_POSE = Object.freeze({
  position: fromDegrees(10, 48, 10_000_000),
  direction: { x: -1, y: 0, z: 0 },
  fovy: Math.PI / 3,
});

/** A flights layer's state with contacts drawn where `planes` say. */
function fixture(planes, { pose = FAR_POSE, viewer } = {}) {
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
    _viewer: viewer ?? {},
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
    // Given a viewer, the view is sized by its canvas, as the layer sizes it.
    ...(viewer ? {} : { viewHeightPx: () => 1000 }),
  });
  return {
    flightState,
    parts,
    icons,
    thinning,
    setPose(next) {
      currentPose = next;
    },
    shownIds: () => icons.ids().filter((id) => icons.shown(id)).sort(),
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
  // The highest two stay.
  assert.ok(!f.icons.thinned('c4') && !f.icons.thinned('c3'));
});

test('the tracked plane, an emergency and a modelled plane always show', () => {
  const f = fixture([
    ...crowd(3, { altitudeM: 11_000 }),
    { id: 'tracked', altitudeM: 1000 },
    { id: 'mayday', altitudeM: 1000, emergency: { severity: 'emergency' } },
    { id: 'modelled', altitudeM: 1000 },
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

test('close in, nothing is thinned', () => {
  const f = fixture(crowd(5), {
    pose: { ...FAR_POSE, position: fromDegrees(10, 48, 15_000) },
  });
  f.thinning.refresh(0);
  assert.equal(f.thinned().length, 0);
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
  assert.equal(f.icons.thinned('c0'), true);
  f.icons.update('c0', { pos: null });
  f.thinning.refresh(1);
  assert.equal(f.icons.thinned('c0'), false);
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
  assert.equal(f.thinned().length, 3);
  f.flightState._trackedIcao = 'c0';
  f.thinning.tick(500);
  assert.equal(f.icons.thinned('c0'), true, 'not yet');
  f.thinning.tick(1000);
  assert.equal(f.icons.thinned('c0'), false);
});

test('the tick runs sooner while the camera moves', () => {
  const f = fixture(crowd(5));
  f.thinning.tick(0);
  f.flightState._trackedIcao = 'c0';
  f.setPose({ ...FAR_POSE, position: fromDegrees(10.5, 48, 10_000_000) });
  f.thinning.tick(300);
  assert.equal(f.icons.thinned('c0'), false);
});

test('a square seen at a slant is larger, so the limb is not crowded', () => {
  const eye = fromDegrees(10, 48, 2_000_000);
  const below = fromDegrees(10, 48, 10_000);
  const overhead = groundCellM(eye, below, 1);
  // Far over toward the horizon, scaled to the distance of `below`.
  const slant = fromDegrees(10, 70, 10_000);
  const scale = distance(eye, below) / distance(eye, slant);
  const slanted = groundCellM(eye, slant, scale);
  // Straight below, only the ellipsoid's flattening tilts it, by under 0.2°.
  assert.ok(Math.abs(overhead - distance(eye, below)) < 1e-4 * overhead);
  assert.ok(slanted > overhead * 1.5, `${slanted} vs ${overhead}`);
});

test('a square is keyed where its contacts are drawn', () => {
  // Eye 80 km over the equator: squares of 4 km at 10 km altitude.
  const pose = {
    position: fromDegrees(0, 0, 80_000),
    direction: { x: -1, y: 0, z: 0 },
    fovy: Math.PI / 3,
  };
  // All three reports fall in one square. H1 and H2 draw 7.5 km east.
  const f = fixture(
    [
      { id: 'L', lat: 0.001, lon: 0.001, altitudeM: 9000 },
      {
        id: 'H1',
        lat: 0.001,
        lon: 0.0011,
        drawLon: 0.0011 + 0.0674,
        altitudeM: 11_000,
      },
      {
        id: 'H2',
        lat: 0.0011,
        lon: 0.001,
        drawLon: 0.001 + 0.0674,
        altitudeM: 10_500,
      },
    ],
    { pose },
  );
  f.thinning.refresh(0);
  assert.deepEqual(f.shownIds(), ['H1', 'H2', 'L']);
});

test('contacts not yet seen take no slot', () => {
  const f = fixture([
    { id: 'L', altitudeM: 5000 },
    { id: 'H1', altitudeM: 11000 },
    { id: 'H2', altitudeM: 10500 },
  ]);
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

test('an aircraft above the eye gets the square of one below it', () => {
  const perMetre = 40 * metresPerPixelPerMetre(Math.PI / 3, 1000);
  const aircraft = fromDegrees(0, 0, 10_100);
  // The same 10 km range, from 100 m (below it) and from 20,100 m (above it).
  const fromBelow = groundCellM(fromDegrees(0, 0, 100), aircraft, perMetre);
  const fromAbove = groundCellM(fromDegrees(0, 0, 20_100), aircraft, perMetre);
  assert.ok(
    Math.abs(fromBelow - fromAbove) < 1,
    `${fromBelow} vs ${fromAbove}`,
  );
});

test('a viewer with no renderer bound is sized by its own canvas', () => {
  const viewer = { canvas: { clientHeight: 900 } };
  const { icons, thinning } = fixture(
    [{ id: 'heli', lat: 0, lon: 0, altitudeM: 300, klass: 'helicopter' }],
    {
      pose: {
        position: fromDegrees(0, 0, 800),
        direction: { x: -1, y: 0, z: 0 },
        fovy: Math.PI / 3,
      },
      viewer,
    },
  );
  thinning.refresh(0);
  // 500 m below a 900 px view, 40 px is about 26 m: nothing is thinned.
  assert.equal(icons.thinned('heli'), false);

  viewer.canvas.clientHeight = 0;
  icons.setThinned('heli', true);
  thinning.refresh(1);
  assert.equal(icons.thinned('heli'), true);
  viewer.canvas.clientHeight = 900;
  thinning.tick(2);
  assert.equal(icons.thinned('heli'), false);
});

const above = (height) => ({
  ...FAR_POSE,
  position: fromDegrees(11, 48, height),
  height,
});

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

test('a small zoom keeps the squares, a large one regroups them', () => {
  const planes = [47.3, 47.35, 47.9, 48].map((lat, i) => ({
    id: String(i),
    lat,
    lon: 11,
  }));
  const f = fixture(planes, { pose: above(1_395_000) });
  f.thinning.refresh(0);
  assert.equal(f.thinned().length, 0);
  f.setPose(above(1_464_750));
  f.thinning.refresh(1);
  assert.equal(f.thinned().length, 0);
  f.setPose(above(2_100_000));
  f.thinning.refresh(2);
  assert.equal(f.thinned().length, 2);

  const fresh = fixture(planes, { pose: above(1_464_750) });
  fresh.thinning.refresh(0);
  assert.equal(fresh.thinned().length, 2);
});

test('new contacts share the occupied square after a small zoom', () => {
  const f = fixture(crowd(5, { lon: 11, altitudeM: 10_000 }), {
    pose: above(1_395_000),
  });
  const arrivals = ['c3', 'c4'].map((id) => f.icons.item(id));
  for (const { id } of arrivals) f.icons.remove(id);
  f.thinning.refresh(0);
  const incumbents = f.shownIds();
  assert.equal(incumbents.length, 2);

  f.setPose(above(1_464_750));
  for (const item of arrivals) f.icons.put(item);
  f.thinning.refresh(1);
  assert.deepEqual(f.shownIds(), incumbents);
});

test('a small pan keeps the squares', () => {
  const planes = [];
  for (const lon of [0.58, 0.596])
    for (const lat of [0.01, 0.065])
      planes.push({ id: `${lon}/${lat}`, lon, lat });
  const f = fixture(planes, { pose: nadir(-2.562, 0, 1_300_000) });
  f.thinning.refresh(0);
  const before = f.shownIds().length;
  f.setPose(nadir(-2.592, 0, 1_300_000));
  f.thinning.refresh(1);
  assert.equal(f.shownIds().length, before);
});

test('a helicopter off to the side stays shown as the eye comes down', () => {
  const planes = [
    { id: 'heli', lat: 0, lon: 0.95, altitudeM: 1000, klass: 'helicopter' },
  ];
  const f = fixture(planes);
  const seq = [];
  for (const [i, height] of [300_000, 255_000, 240_000].entries()) {
    f.setPose(nadir(0, 0, height));
    f.thinning.refresh(i);
    seq.push(f.shownIds().length);
  }
  assert.deepEqual(seq, [1, 1, 1]);
});

test('coming down past the thinning threshold shows what a fresh view shows', () => {
  const planes = ['a', 'b', 'c'].map((id) => ({ id, lat: 0, lon: 0 }));
  const f = fixture(planes, { pose: nadir(0, 0, 35_000) });
  f.thinning.refresh(0);
  f.setPose(nadir(0, 0, 31_000));
  f.thinning.refresh(1);
  const fresh = fixture(planes, { pose: nadir(0, 0, 31_000) });
  fresh.thinning.refresh(0);
  assert.equal(f.shownIds().length, fresh.shownIds().length);
});

test('Light and Helicopters with an empty Other shown still draw from mid-range', () => {
  const planes = [
    { id: 'l1', klass: 'light', lon: -2, lat: 0, altitudeM: 2000 },
    { id: 'l2', klass: 'light', lon: 0, lat: 0, altitudeM: 2000 },
    { id: 'h1', klass: 'helicopter', lon: 2, lat: 0, altitudeM: 1000 },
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
    altitudeM: 2000,
    lat: 0,
    lon: 0,
  }));
  const f = fixture(planes, { pose: nadir(0, 0, 1_000_000) });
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
