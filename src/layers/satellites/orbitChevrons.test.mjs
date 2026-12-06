import assert from 'node:assert/strict';
import test from 'node:test';
import { gstime, twoline2satrec } from 'satellite.js';
import {
  CHEVRON_NEAR_SHARE,
  ORBIT_CHEVRON_COUNT,
  chevronAt,
  chevronNear,
  chevronTimesMs,
  orbitChevrons,
} from './orbitChevrons.js';
import { createOrbits } from './orbits.js';
import { createRendering } from './rendering.js';
import { TRACKED_ORBIT_COLOR } from './policy.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';

const ISS_TLE = [
  '1 25544U 98067A   26338.50000000  .00016717  00000-0  10270-3 0  9993',
  '2 25544  51.6400 208.9163 0006317  69.9862  25.2906 15.50000000400000',
];
// A sun-synchronous orbit (98.2°), so retrograde.
const SSO_TLE = [
  '1 39084U 13008A   26338.50000000  .00000300  00000-0  76000-4 0  9991',
  '2 39084  98.2000  30.0000 0001200  90.0000 270.0000 14.57100000600000',
];

const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const norm = (v) => Math.hypot(v.x, v.y, v.z);
/** How far `p` is from the segment `a`–`b`, metres. */
function segmentDistance(p, a, b) {
  const ab = sub(b, a);
  const k = Math.max(0, Math.min(1, dot(sub(p, a), ab) / dot(ab, ab)));
  return norm(
    sub(p, { x: a.x + ab.x * k, y: a.y + ab.y * k, z: a.z + ab.z * k }),
  );
}

test('chevrons fall at uniform steps of orbital time, anchored to the epoch', () => {
  const periodSec = 5400;
  const stepMs = (periodSec * 1000) / ORBIT_CHEVRON_COUNT;
  const at = Date.UTC(2026, 11, 5, 12, 0, 0);
  const times = chevronTimesMs(at, periodSec);
  assert.equal(times.length, ORBIT_CHEVRON_COUNT, 'exactly one orbit of them');
  for (let k = 1; k < times.length; k++)
    assert.equal(times[k] - times[k - 1], stepMs, 'uniform in time');
  for (const time of times) {
    assert.equal(time % stepMs, 0, 'whole steps since the epoch');
    assert.ok(time >= at - (periodSec * 1000) / 2);
    assert.ok(time < at + (periodSec * 1000) / 2);
  }
  // A rebake (or a scrub) a little later keeps every chevron's time: they
  // never crawl along the ring.
  const later = chevronTimesMs(at + 100_000, periodSec);
  const shared = later.filter((time) => times.includes(time));
  assert.ok(shared.length >= ORBIT_CHEVRON_COUNT - 1);
  // Scrubbing back to the same instant gives the same chevrons.
  assert.deepEqual(chevronTimesMs(at, periodSec), times);
  assert.deepEqual(chevronTimesMs(at, 0), []);
  assert.deepEqual(chevronTimesMs(Number.NaN, periodSec), []);
});

test('the chevron beside the satellite hides, also a period away', () => {
  const periodSec = 6000;
  const stepMs = (periodSec * 1000) / ORBIT_CHEVRON_COUNT;
  const now = 1e12;
  assert.equal(chevronNear(now, now, periodSec), true);
  assert.equal(
    chevronNear(now + CHEVRON_NEAR_SHARE * stepMs * 0.9, now, periodSec),
    true,
  );
  assert.equal(chevronNear(now + stepMs, now, periodSec), false);
  assert.equal(chevronNear(now + periodSec * 1000, now, periodSec), true);
});

test('a chevron points the way of travel, level with the ground, its wings even', () => {
  const r = 6.8e6;
  // Moving east (+y) at a point over the equator on the x axis.
  const tip = { x: r, y: 0, z: 0 };
  const before = { x: r, y: -1000, z: 0 };
  const [left, apex, right] = chevronAt(tip, before);
  assert.deepEqual(apex, tip);
  const ahead = { x: 0, y: 1, z: 0 };
  assert.ok(dot(sub(left, tip), ahead) < 0, 'the left wing trails');
  assert.ok(dot(sub(right, tip), ahead) < 0, 'the right wing trails');
  assert.ok(Math.abs(norm(sub(left, tip)) - norm(sub(right, tip))) < 1e-6);
  // Level: the wings stay in the plane square to the radius at the tip.
  assert.ok(Math.abs(left.x - r) < 1e-6 && Math.abs(right.x - r) < 1e-6);
  assert.ok(left.z * right.z < 0, 'one wing each side of the track');
  assert.equal(chevronAt(tip, tip), null, 'no direction, no chevron');
});

test('orbitChevrons leaves out times it cannot propagate', () => {
  const r = 7e6;
  const periodSec = 6000;
  const positionAt = (atMs) => {
    const angle = ((atMs / 1000) * 2 * Math.PI) / periodSec;
    return atMs % 1_000_000 === 0
      ? null
      : { x: r * Math.cos(angle), y: r * Math.sin(angle), z: 0 };
  };
  const chevrons = orbitChevrons({
    positionAt,
    referenceMs: 3_000_000,
    periodSec,
  });
  assert.ok(chevrons.length > 0 && chevrons.length <= ORBIT_CHEVRON_COUNT);
  for (const { atMs, points } of chevrons) {
    assert.notEqual(atMs % 1_000_000, 0);
    assert.equal(points.length, 3);
  }
});

/** The orbits part, real SGP4, for one TLE. */
function realOrbits() {
  return createOrbits({
    state: { now: Date.now },
    services: {},
    parts: {},
    source: {},
  });
}

test('real orbits: chevrons sit on the ring and point prograde or retrograde as the orbit flies', () => {
  const orbits = realOrbits();
  const at = new Date(Date.UTC(2026, 11, 5, 12, 0, 0));
  for (const [tle, retrograde] of [
    [ISS_TLE, false],
    [SSO_TLE, true],
  ]) {
    const satrec = twoline2satrec(...tle);
    const chevrons = orbits.computeOrbitChevrons(satrec, at);
    assert.equal(chevrons.length, ORBIT_CHEVRON_COUNT);
    const ring = orbits.computeOrbitPath(satrec, at, { centered: true });
    for (const { points } of chevrons) {
      const [left, tip, right] = points;
      // The tip is on the ring the chevrons are baked with.
      const nearest = Math.min(
        ...ring.slice(1).map((b, i) => segmentDistance(tip, ring[i], b)),
      );
      assert.ok(nearest < 20_000, `tip ${nearest} m from the ring`);
      // Its wings trail: the mid-wing is behind the tip along the ring's
      // inertial direction, whose angular momentum gives the sense.
      const mid = {
        x: (left.x + right.x) / 2,
        y: (left.y + right.y) / 2,
        z: (left.z + right.z) / 2,
      };
      const ahead = sub(tip, mid);
      // Angular momentum's z: positive prograde, negative retrograde
      // (frozen frame, so the Earth's turn is not in it).
      const hz = tip.x * ahead.y - tip.y * ahead.x;
      if (Math.abs(tip.z) < 0.9 * norm(tip))
        assert.equal(hz < 0, retrograde, 'the chevron points the way it flies');
    }
  }
});

test('the tracked ring draws its chevrons, turns, dims, hides and removes them with it', () => {
  const viewer = {};
  const { draw, unbind } = bindFakeDraw(viewer);
  const satrec = twoline2satrec(...ISS_TLE);
  const orbits = realOrbits();
  const startMs = Date.UTC(2026, 11, 5, 12, 0, 0);
  let nowMs = startMs;
  try {
    const state = {
      now: () => nowMs,
      _points: new Map(),
      _orbitPaths: new Map(),
      _catalog: new Map([[25544, { satrec }]]),
      _viewer: viewer,
      _trackedNorad: 25544,
      _enabled: true,
    };
    const rendering = createRendering({
      state,
      services: {
        focus: {
          focusNowMs: (ms) => ms,
          getFocusTarget: () => null,
          focusPassIsNeeded: () => false,
        },
      },
      parts: {
        orbits,
        tracking: { _getTrackedFramePosition: () => null },
        cockpit: { _syncCockpitSubjectVisuals() {} },
        stationPanel: { _syncStationPanel() {} },
      },
    });
    rendering._attach(viewer);
    rendering._showOrbitPath(25544, TRACKED_ORBIT_COLOR);
    const rings =
      draw.find('satellites:') &&
      [...draw.sets.values()].find(
        (record) => record.spec.id.endsWith(':rings') && !record.disposed,
      );
    const chevrons = () =>
      [...rings.items.values()].filter((item) =>
        item.id.startsWith('25544:chevron:'),
      );
    assert.equal(chevrons().length, ORBIT_CHEVRON_COUNT);
    for (const item of chevrons()) {
      assert.equal(item.mode, '3d', 'short straight marks, not a pattern');
      assert.equal(item.widthPx, 2);
      assert.equal(item.depthFail, undefined, 'hidden behind the Earth');
      assert.deepEqual(item.style, rings.items.get('25544').style);
      assert.equal(item.positions.length, 9);
    }
    const hidden = chevrons().filter((item) => item.show === false);
    assert.equal(hidden.length, 1, 'only the one beside the satellite hides');

    // Turned with the Earth, as the ring is.
    const before = [...chevrons()[0].positions];
    nowMs = startMs + 60_000;
    rendering._updateOrbitPathRotations(new Date(nowMs));
    const path = state._orbitPaths.get(25544);
    const angle = -(gstime(new Date(nowMs)) - path.gmstAtBake);
    const turned = chevrons()[0].positions;
    const expectedX = Math.cos(angle) * before[0] - Math.sin(angle) * before[1];
    assert.ok(Math.abs(turned[0] - expectedX) < 1e-3);

    // Dimmed and hidden with the ring.
    rendering._setOrbitPathAlpha(25544, 0.5);
    for (const item of chevrons())
      assert.deepEqual(item.style, rings.items.get('25544').style);
    rendering._setOrbitPathShown(25544, false);
    assert.ok(chevrons().every((item) => item.show === false));
    rendering._setOrbitPathShown(25544, true);
    assert.equal(chevrons().filter((item) => item.show === false).length, 1);

    // A scrub far ahead rebakes them, anchored: still one orbit's worth.
    nowMs = startMs + 3_600_000;
    rendering._updateOrbitPathRotations(new Date(nowMs));
    assert.equal(chevrons().length, ORBIT_CHEVRON_COUNT);

    rendering._hideOrbitPath(25544);
    assert.equal(rings.items.size, 0, 'the ring and its chevrons go');
    rendering._detach();
  } finally {
    unbind();
  }
});
