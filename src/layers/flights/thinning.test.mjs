import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { distance } from '../../geo/vector.js';
import { createThinning, groundCellM } from './thinning.js';

// An eye 10,000 km over central Europe: every square there is hundreds of km.
const FAR_POSE = Object.freeze({
  position: fromDegrees(10, 48, 10_000_000),
  direction: { x: -1, y: 0, z: 0 },
  fovy: Math.PI / 3,
});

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
  };
  const parts = {
    icons: { _displayMs: () => 0 },
    categories: {
      categoryOf: (id, meta) =>
        ({ helicopter: 'helicopters', light: 'light', vehicle: 'ground' })[
          meta?.klass
        ] ?? 'airliners',
    },
  };
  let currentPose = pose;
  const thinning = createThinning({
    flightState,
    parts,
    cameraPose: () => currentPose,
    viewHeightPx: () => 1000,
  });
  return {
    flightState,
    icons,
    thinning,
    setPose(next) {
      currentPose = next;
    },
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

test('switched off, nothing is thinned', () => {
  const f = fixture(crowd(5));
  f.thinning.refresh(0);
  f.thinning.setEnabled(false);
  assert.equal(f.thinned().length, 0);
  f.thinning.setEnabled(true);
  f.thinning.refresh(1);
  assert.equal(f.thinned().length, 3);
});

test('contacts beyond the horizon are left as they are', () => {
  // The far side of the Earth from the eye.
  const f = fixture(crowd(5, { lat: -48, lon: -170 }));
  f.icons.setThinned('c0', true);
  f.thinning.refresh(0);
  assert.deepEqual(f.thinned(), ['c0']);
});

test('a contact with no known position stays shown', () => {
  const f = fixture(crowd(4));
  f.flightState.records.data.get('c0').rawLat = null;
  f.thinning.refresh(0);
  assert.equal(f.icons.thinned('c0'), false);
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
  // The same distance from the eye, but far over toward the horizon.
  const overhead = groundCellM(eye, below, 1);
  const slant = fromDegrees(10, 70, 10_000);
  const scale = distance(eye, below) / distance(eye, slant);
  const slanted = groundCellM(eye, slant, scale);
  // Straight below, only the ellipsoid's flattening tilts it, by under 0.2°.
  assert.ok(Math.abs(overhead - distance(eye, below)) < 1e-4 * overhead);
  assert.ok(slanted > overhead * 1.5, `${slanted} vs ${overhead}`);
});
