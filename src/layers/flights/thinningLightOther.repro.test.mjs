import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { createThinning } from './thinning.js';

function fixture(planes, pose, categories = {}) {
  const icons = createContactIcons();
  const data = new Map();
  for (const p of planes) {
    const { id, lat = 0, lon = 0, altitudeM = 10_000, klass = 'airliner' } = p;
    data.set(id, { renderAltitudeM: altitudeM, onGround: false, klass });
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
    _categories: categories,
  };
  const thinning = createThinning({
    flightState,
    parts: {
      icons: {
        _displayMs: () => 0,
        _aboveHorizon: (position, horizon) => horizon.isPointVisible(position),
      },
      categories: { classOf: (id, meta) => meta?.klass },
    },
    cameraPose: () => pose,
    viewHeightPx: () => 1000,
  });
  return {
    thinning,
    shown: () =>
      icons
        .ids()
        .filter((id) => icons.shown(id))
        .sort(),
  };
}

// Looking straight down over (lon, lat) from `height`.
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

const categories = {
  airliners: false,
  regional: false,
  bizjets: false,
  ground: false,
  light: true,
  helicopters: true,
  other: true,
};
// Three small aircraft far apart, each alone in its square; no Other contact.
const planes = [
  { id: 'l1', klass: 'light', lon: -2, lat: 0, altitudeM: 2000 },
  { id: 'l2', klass: 'light', lon: 0, lat: 0, altitudeM: 2000 },
  { id: 'h1', klass: 'helicopter', lon: 2, lat: 0, altitudeM: 1000 },
];

test('control: Light and Helicopters with Other off draw from mid-range', () => {
  const f = fixture(planes, nadir(0, 0, 3_000_000), {
    ...categories,
    other: false,
  });
  f.thinning.refresh(0);
  assert.deepEqual(f.shown(), ['h1', 'l1', 'l2']);
});

test('Light and Helicopters with an empty Other left on still draw from mid-range', () => {
  const f = fixture(planes, nadir(0, 0, 3_000_000), categories);
  f.thinning.refresh(0);
  assert.deepEqual(f.shown(), ['h1', 'l1', 'l2']);
});
