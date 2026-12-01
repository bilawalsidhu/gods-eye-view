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
  let current = pose;
  const thinning = createThinning({
    flightState,
    parts: {
      icons: {
        _displayMs: () => 0,
        _aboveHorizon: (position, horizon) => horizon.isPointVisible(position),
      },
      categories: { classOf: (id, meta) => meta?.klass },
    },
    cameraPose: () => current,
    viewHeightPx: () => 1000,
  });
  return {
    thinning,
    setPose: (p) => (current = p),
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

test('other contains only gliders', () => {
  const categories = {
    airliners: false,
    regional: false,
    bizjets: false,
    light: false,
    helicopters: false,
    ground: false,
    other: true,
  };
  const planes = ['g1', 'g2', 'g3'].map((id) => ({
    id,
    klass: 'glider',
    altitudeM: 2000,
  }));
  const f = fixture(planes, nadir(0, 0, 1_000_000), categories);
  f.thinning.refresh(0);
  assert.equal(f.shown().length, 2);
});
