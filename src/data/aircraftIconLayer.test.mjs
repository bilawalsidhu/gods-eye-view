import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COAST_FLOOR_LOOKAHEAD_MS,
  createAircraftIcons,
  createContactIcons,
  floorCoastArc,
  placedPlanSpread,
} from './aircraftIconLayer.js';
import { COAST_FLOOR_LIFT_M, recoveryMs } from './motionModel.js';
import {
  fromDegrees,
  toCartographicRadians,
  toLonLatH,
} from '../geo/ellipsoid.js';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';
import { createDisplayDelay } from './displayDelay.js';
import {
  aircraftIcon,
  FLEET_ICON_PX,
  ROTOR_STILL_FRAME,
} from './aircraftIcons.js';
import {
  SPOTLIGHT_MATCH_RGBA,
  SPOTLIGHT_MATCH_SCALE_FACTOR,
  clearSpotlight,
  setSpotlight,
} from './spotlight.js';

/** A display delay that never changes (ms). */
const fixedDelay = (ms) => ({ currentMs: ms, step: () => ms });

/** A placement drawing each contact at `at(id, wallMs)` (ECEF, or null)
 *  with course 90° at `speedMps`. */
function placementAt(at, speedMps) {
  return {
    place(id, wallMs) {
      const p = at(id, wallMs);
      if (!p) return null;
      const { lon, lat, height } = toLonLatH(p);
      return { lon, lat, altitudeM: height, courseDeg: 90, speedMps };
    },
  };
}

const WORLD_MS = Date.UTC(2026, 10, 1, 12, 0);

test('following the world clock, contacts draw at the world’s time on the scene clock', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS + 86_400_000 });
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  let following = false;
  const state = {
    _viewer: viewer,
    now: () => (following ? WORLD_MS : Date.now()),
  };
  const icons = createAircraftIcons({
    state,
    services: { focus: { focusPassIsNeeded: () => false } },
    parts: {},
    layerId: 'flights',
    displayDelay: fixedDelay(30_000),
    followsClock: () => following,
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
  });
  icons._createIcons(viewer);
  const set = draw.find('flights-icons:');
  // Live: a poll interval behind real time, on the delayed live clock.
  assert.deepEqual(set.spec.motionClock, {
    kind: 'live',
    delayMs: 30_000,
    frames: 'owner',
  });
  assert.equal(icons._displayMs(), Date.now() - 30_000);
  following = true;
  assert.equal(icons._displayMs(), WORLD_MS, 'the world’s time, no delay');
  icons._syncMotionClock();
  assert.deepEqual(set.spec.motionClock, { kind: 'scene' });
  following = false;
  icons._syncMotionClock();
  assert.deepEqual(set.spec.motionClock, {
    kind: 'live',
    delayMs: 30_000,
    frames: 'owner',
  });
  icons._disposeIcons();
});

test("the icons move on the live clock at the render governor's last update frame", () => {
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  const asked = [];
  const updateFrameTime = (owner) => (asked.push(owner), WORLD_MS);
  const icons = createAircraftIcons({
    state: { _viewer: viewer, now: () => Date.now() },
    services: {
      focus: { focusPassIsNeeded: () => false },
      render: { updateFrameTime },
    },
    parts: {},
    layerId: 'flights',
    displayDelay: fixedDelay(30_000),
    followsClock: () => false,
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
  });
  icons._createIcons(viewer);
  const set = draw.find('flights-icons:');
  const { at, ...clock } = set.spec.motionClock;
  assert.deepEqual(clock, { kind: 'live', delayMs: 30_000, frames: 'owner' });
  assert.equal(at(), WORLD_MS);
  assert.deepEqual(asked, ['flights'], "the flights' own update frames");
  icons._disposeIcons();
});

test('as the display delay moves, the renderer’s live clock and the layer’s display time move with it; the world clock ignores it', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  let following = false;
  const state = { _viewer: viewer, now: () => Date.now() };
  const delay = createDisplayDelay({ floorMs: 30_000, pollMs: 30_000 });
  const icons = createAircraftIcons({
    state,
    services: { focus: { focusPassIsNeeded: () => false } },
    parts: {},
    layerId: 'flights',
    displayDelay: delay,
    followsClock: () => following,
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
  });
  icons._createIcons(viewer);
  const set = draw.find('flights-icons:');
  assert.deepEqual(set.spec.motionClock, {
    kind: 'live',
    delayMs: 30_000,
    frames: 'owner',
  });
  // Reports 90 s old every 30 s: the delay heads for about two minutes.
  for (let i = 0; i < 20; i++)
    delay.noteReport(WORLD_MS, WORLD_MS - 90_000, WORLD_MS - 120_000);
  delay.settle(WORLD_MS);
  t.mock.timers.setTime(WORLD_MS + 10_000);
  icons._syncMotionClock();
  // 10 s at 0.2 s/s: 2 s more, on both the renderer's clock and the layer's.
  assert.deepEqual(set.spec.motionClock, {
    kind: 'live',
    delayMs: 32_000,
    frames: 'owner',
  });
  assert.equal(icons._displayMs(), Date.now() - 32_000);
  // Following the world clock: no delay, and it is not moved on meanwhile.
  following = true;
  t.mock.timers.setTime(WORLD_MS + 20_000);
  icons._syncMotionClock();
  assert.deepEqual(set.spec.motionClock, { kind: 'scene' });
  assert.equal(icons._displayMs(), Date.now());
  assert.equal(delay.currentMs, 32_000);
  following = false;
  icons._syncMotionClock();
  assert.deepEqual(set.spec.motionClock, {
    kind: 'live',
    delayMs: 34_000,
    frames: 'owner',
  });
  icons._disposeIcons();
});

test('a coasting icon is kept above rising ground, as the CPU coast is', () => {
  const T0 = WORLD_MS;
  let now = T0;
  const cosLat = Math.cos((30 * Math.PI) / 180);
  const metresEast = (lonDeg) => lonDeg * 111_320 * cosLat;
  // A slope rising east from 100 m out, half a metre per metre.
  const ground = (_lat, lon) => Math.max(0, (metresEast(lon) - 100) * 0.5);
  const fix = { epochMs: T0, position: fromDegrees(0, 30, 100) };
  const state = {
    now: () => now,
    _icons: createContactIcons(),
    _positionHistory: new Map([['c', [fix]]]),
    records: { data: new Map([['c', {}]]) },
  };
  const icons = createAircraftIcons({
    state,
    services: {
      focus: { focusPassIsNeeded: () => false },
      groundFloor: { cachedGroundFloor: ground },
    },
    parts: {
      motion: {
        _displayTimeAt: (ms) => ms,
        _fixEpochMs: (f) => f.epochMs,
        // Coasting east past its only fix at 100 m/s, for five minutes.
        _motionRegime: () => ({
          kind: 'fix',
          fix,
          speed: 100,
          heading: 90,
          turnRateDps: 0,
          minDt: -60,
          maxDt: 300,
        }),
      },
    },
    layerId: 'flights',
    displayDelay: fixedDelay(30_000),
    followsClock: () => true,
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
  });
  state._icons.put(
    {
      id: 'c',
      pos: fix.position,
      motion: { kind: 'hold', courseDeg: 90 },
      course: 90,
      size: [20, 20],
    },
    { expiresAt: -Infinity },
  );
  icons._planIcon('c');
  // The fleet pass, every 80 ms for 12 s: the icon never sinks into the
  // slope, and over open ground it coasts level.
  let lowest = Infinity;
  for (now = T0; now <= T0 + 12_000; now += 80) {
    icons._replanExpired(now);
    const p = icons._iconPosition('c');
    const carto = toCartographicRadians(p);
    const floor = ground(0, (carto.lon * 180) / Math.PI) + COAST_FLOOR_LIFT_M;
    lowest = Math.min(lowest, carto.height - floor);
    if (now - T0 <= 2_000)
      assert.ok(Math.abs(carto.height - 100) < 0.1, 'level over open ground');
    assert.ok(Math.abs(icons._iconCourse('c') - 90) < 1e-6, 'nose east');
  }
  assert.ok(lowest > -0.05, `at most 5 cm under the floor (${lowest} m)`);
  // 1.2 km east, the slope is at 550 m: it rode up the slope.
  now = T0 + 12_000;
  icons._replanExpired(now);
  const end = toCartographicRadians(icons._iconPosition('c'));
  const east = metresEast((end.lon * 180) / Math.PI);
  assert.ok(Math.abs(east - 1_200) < 5, `1.2 km east (${east} m)`);
  assert.ok(end.height > 550, `on the slope (${end.height} m)`);
});

test('a coast over known ground that never rises is planned once', () => {
  const fix = { position: fromDegrees(0, 30, 100) };
  const arc = {
    kind: 'arc',
    fix: fix.position,
    t0: 0,
    minDtS: -60,
    maxDtS: 5,
    speedMps: 100,
    trackDeg: 90,
    turnRateDps: 0,
  };
  assert.deepEqual(
    floorCoastArc(arc, 0, () => 0),
    { expiresAt: Infinity },
  );
  assert.deepEqual(
    floorCoastArc(arc, 0, () => null),
    { expiresAt: COAST_FLOOR_LOOKAHEAD_MS },
    'unknown ground is read again',
  );
  assert.equal(
    floorCoastArc({ ...arc, fix: fromDegrees(0, 30, 10_000) }, 0, () => 0),
    null,
    'a cruise above any terrain never reads it',
  );
  // Stopped at the end of its coast, under ground that rose since.
  const held = floorCoastArc(arc, 6_000, () => 200);
  assert.equal(held.motion.kind, 'hold');
  assert.ok(
    Math.abs(toCartographicRadians(held.pos).height - 201.5) < 1e-6,
    'held on the ground where the coast stopped',
  );
});

test('only airborne helicopters in view turn their rotor, written when the frame steps', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const here = fromDegrees(0, 30, 300);
  const away = fromDegrees(90, 30, 300);
  const records = new Map([
    ['h1', { klass: 'helicopter', onGround: false }],
    ['h2', { klass: 'helicopter', onGround: true }],
    ['p1', { klass: 'airliner', onGround: false }],
    ['h3', { klass: 'helicopter', onGround: false }],
  ]);
  const state = {
    now: () => Date.now(),
    _icons: createContactIcons(),
    _positionHistory: new Map(),
    _cockpitNearContacts: new Set(),
    records: { data: records, missingPolls: new Map() },
  };
  const icons = createAircraftIcons({
    state,
    services: { focus: { focusPassIsNeeded: () => false } },
    parts: {
      rendering: {
        _iconKind: (_id, klass) => klass,
        _fleetBillboardColor: () => [1, 1, 1, 1],
        _fleetBillboardScale: () => 1,
      },
    },
    layerId: 'flights',
    displayDelay: fixedDelay(0),
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
  });
  for (const id of records.keys()) {
    state._icons.put(
      {
        id,
        pos: id === 'h3' ? away : here,
        motion: { kind: 'hold', courseDeg: 0 },
        size: [20, 20],
      },
      { expiresAt: Infinity },
    );
    icons._applyIconPresentation(id);
  }
  const image = (id) => state._icons.item(id).image;
  // The grounded helicopter holds the still frame.
  assert.equal(
    image('h2'),
    aircraftIcon('helicopter', FLEET_ICON_PX, ROTOR_STILL_FRAME),
  );
  const h3Before = image('h3');
  const writes = new Map();
  const update = state._icons.update;
  state._icons.update = (id, patch, options) => {
    writes.set(id, (writes.get(id) ?? 0) + 1);
    return update(id, patch, options);
  };
  // The fleet pass, every 80 ms for a second; h3 is out of view.
  const inView = (p) => Math.abs(p.x - here.x) < 1;
  const seen = new Set();
  for (let step = 0; step <= 12; step++) {
    if (step) t.mock.timers.tick(80);
    icons._turnRotors(Date.now(), Date.now(), inView);
    seen.add(image('h1'));
  }
  // Through every frame, written only on the steps its frame changed.
  assert.equal(seen.size, 3);
  for (const frame of [0, 1, 2])
    assert.ok(seen.has(aircraftIcon('helicopter', FLEET_ICON_PX, frame)));
  assert.ok(
    writes.get('h1') >= 8 && writes.get('h1') <= 11,
    `${writes.get('h1')} writes`,
  );
  assert.equal(writes.get('h2') ?? 0, 0, 'grounded: frozen');
  assert.equal(writes.get('p1') ?? 0, 0, 'not a helicopter');
  assert.equal(writes.get('h3') ?? 0, 0, 'out of view');
  assert.equal(image('h3'), h3Before);
  // Landing freezes it on the still frame.
  records.get('h1').onGround = true;
  icons._applyIconPresentation('h1');
  const landed = writes.get('h1');
  t.mock.timers.tick(400);
  icons._turnRotors(Date.now(), Date.now(), inView);
  assert.equal(writes.get('h1'), landed);
  assert.equal(
    image('h1'),
    aircraftIcon('helicopter', FLEET_ICON_PX, ROTOR_STILL_FRAME),
  );
});

/** An icon layer over helicopters `ids`, all at `here`, for the rotor tests. */
function rotorFixture(records, positions, tracking = {}) {
  const state = {
    now: () => Date.now(),
    _icons: createContactIcons(),
    _positionHistory: new Map(),
    _cockpitNearContacts: new Set(),
    records: { data: records, missingPolls: new Map() },
  };
  const icons = createAircraftIcons({
    state,
    services: { focus: { focusPassIsNeeded: () => false } },
    parts: {
      rendering: {
        _iconKind: (_id, klass) => klass,
        _fleetBillboardColor: () => [1, 1, 1, 1],
        _fleetBillboardScale: () => 1,
      },
      tracking,
    },
    layerId: 'flights',
    displayDelay: fixedDelay(0),
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
  });
  for (const id of records.keys()) {
    state._icons.put(
      {
        id,
        pos: positions[id],
        motion: { kind: 'hold', courseDeg: 0 },
        size: [20, 20],
      },
      { expiresAt: Infinity },
    );
    icons._applyIconPresentation(id);
  }
  return { state, icons };
}

test('a tracked helicopter that lands shows the still frame at once', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const records = new Map([['h1', { klass: 'helicopter', onGround: false }]]);
  let synced = 0;
  const { state, icons } = rotorFixture(
    records,
    { h1: fromDegrees(0, 30, 300) },
    { _syncTrackedBillboardImage: () => synced++ },
  );
  state._trackedIcao = 'h1';
  assert.equal(icons._rotorsTurning(), true);
  records.get('h1').onGround = true;
  icons._applyIconPresentation('h1');
  assert.equal(synced, 1, 'the tracked billboard is given its images again');
  assert.equal(icons._rotorsTurning(), false);
  assert.equal(
    icons._fleetLook('h1').image,
    aircraftIcon('helicopter', FLEET_ICON_PX, ROTOR_STILL_FRAME),
  );
  // Taxiing faster than 1 m/s, its rotor turns again, as the model's does.
  records.get('h1').velocity = 5;
  icons._applyIconPresentation('h1');
  assert.equal(icons._rotorsTurning(), true);
  records.get('h1').velocity = 0;
  icons._applyIconPresentation('h1');
  assert.equal(synced, 2);
  assert.equal(icons._rotorsTurning(), false);
  // An untracked one landing does not touch the tracked billboard.
  records.get('h1').onGround = false;
  icons._applyIconPresentation('h1');
  state._trackedIcao = null;
  records.get('h1').onGround = true;
  icons._applyIconPresentation('h1');
  assert.equal(synced, 2);
});

test('a helicopter out of view is judged once per rotor frame, not every pass', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const records = new Map();
  const positions = {};
  for (let i = 0; i < 300; i++) {
    const id = `h${i}`;
    records.set(id, { klass: 'helicopter', onGround: false });
    positions[id] = fromDegrees(90, 30, 300);
  }
  const { state, icons } = rotorFixture(records, positions);
  let judged = 0;
  const inView = () => {
    judged++;
    return false;
  };
  const writes = [];
  const update = state._icons.update;
  state._icons.update = (id, ...rest) => {
    writes.push(id);
    return update(id, ...rest);
  };
  // Passes 10 ms apart for 2 s: 200 passes over 300 helicopters, all out of
  // view. Each is judged at most once per frame step (20 steps), and not on
  // a step back onto the frame it is drawn at.
  for (let pass = 0; pass < 200; pass++) {
    t.mock.timers.tick(10);
    icons._turnRotors(Date.now(), Date.now(), inView);
  }
  assert.ok(judged <= 300 * 21, `${judged} judgements`);
  assert.ok(judged >= 300 * 10, `${judged} judgements`);
  assert.equal(writes.length, 0, 'none in view: no image written');
});

test('back at live, a placed contact eases from where it is drawn over a recovery, nose along the way', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const drawnAt = fromDegrees(0, 30, 3_000);
  const SPEED = 200;
  // The placement has it 2 km east of where it is drawn, flying east.
  const placedAt = (wallMs) => {
    const east = 2_000 + (SPEED * (wallMs - WORLD_MS)) / 1000;
    return fromDegrees(east / (111_320 * Math.cos(Math.PI / 6)), 30, 3_000);
  };
  const plan = (handover, keep = {}) => {
    const state = {
      now: () => Date.now(),
      _icons: createContactIcons(),
      _positionHistory: new Map([['c', [{ epochMs: WORLD_MS }]]]),
      records: { data: new Map([['c', {}]]) },
    };
    const icons = createAircraftIcons({
      state,
      services: {
        focus: { focusPassIsNeeded: () => false },
        placement: placementAt((_id, wallMs) => placedAt(wallMs), SPEED),
      },
      parts: {
        motion: { _displayTimeAt: (ms) => ms, _fixEpochMs: (f) => f.epochMs },
      },
      layerId: 'flights',
      displayDelay: fixedDelay(0),
      courseMaxDps: 3,
      cockpitContactSizePx: 8,
    });
    state._icons.put(
      {
        id: 'c',
        pos: drawnAt,
        motion: { kind: 'hold', courseDeg: 0 },
        course: 0,
        size: [20, 20],
      },
      { expiresAt: -Infinity },
    );
    icons._planIcon('c', handover ? { handover: true } : undefined);
    keep.icons = icons;
    return state._icons;
  };
  const metres = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

  const eased = plan(true);
  const end = eased.expires('c');
  assert.equal(end, WORLD_MS + recoveryMs(2_000, SPEED));
  assert.ok(end - WORLD_MS > 1_000, 'longer than a placed plan');
  assert.ok(metres(eased.position('c', WORLD_MS, {}), drawnAt) < 1);
  assert.ok(metres(eased.position('c', end, {}), placedAt(end)) < 1);
  // The nose points along the way from where it is drawn to where it goes.
  assert.ok(Math.abs(eased.course('c', WORLD_MS) - 90) < 1);

  const plain = plan(false);
  assert.ok(
    metres(plain.position('c', WORLD_MS, {}), placedAt(WORLD_MS)) < 1,
    'without the handover it is drawn where it is placed',
  );

  // The next answer comes 15 s in, the ease still running: it eases on from
  // where it is drawn then, not cut to where it is placed.
  const keep = {};
  const easing = plan(true, keep);
  const firstEnd = easing.expires('c');
  assert.ok(firstEnd - WORLD_MS > 15_000, 'an ease longer than a poll');
  t.mock.timers.tick(15_000);
  const at = Date.now();
  const drawnThen = easing.position('c', at, {});
  keep.icons._planIcon('c');
  assert.ok(metres(easing.position('c', at, {}), drawnThen) < 1);
  const reEnd = easing.expires('c');
  assert.ok(reEnd > at + 1_000, 'eases on');
  assert.ok(metres(easing.position('c', reEnd, {}), placedAt(reEnd)) < 1);
  // Once it has caught up, the next answer draws it where it is placed.
  t.mock.timers.tick(reEnd - at + 1);
  keep.icons._planIcon('c');
  assert.ok(
    metres(easing.position('c', Date.now(), {}), placedAt(Date.now())) < 1,
  );
});

/** A layer whose placement has every contact flying east from `at(id)`. */
function placedFleet(ids, at, { displayDelay = fixedDelay(0) } = {}) {
  const state = {
    now: () => Date.now(),
    _icons: createContactIcons(),
    _positionHistory: new Map(ids.map((id) => [id, [{ epochMs: WORLD_MS }]])),
    records: { data: new Map(ids.map((id) => [id, {}])) },
  };
  const icons = createAircraftIcons({
    state,
    services: {
      focus: { focusPassIsNeeded: () => false },
      placement: placementAt(at, 200),
    },
    parts: {
      motion: { _displayTimeAt: (ms) => ms, _fixEpochMs: (f) => f.epochMs },
    },
    layerId: 'flights',
    displayDelay,
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
  });
  for (const id of ids)
    state._icons.put(
      {
        id,
        pos: at(id, WORLD_MS),
        motion: { kind: 'hold', courseDeg: 90 },
        course: 90,
        size: [20, 20],
      },
      { expiresAt: -Infinity },
    );
  return { icons, set: state._icons };
}

test('a placed fleet planned in one pass runs out spread over the passes after it, not together', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const ids = Array.from({ length: 400 }, (_, i) =>
    (0xa00000 + i * 37).toString(16),
  );
  const { icons, set } = placedFleet(ids, () => fromDegrees(0, 30, 3_000));
  icons._replanExpired(Date.now());
  const ends = ids.map((id) => set.expires(id) - WORLD_MS);
  for (const ms of ends) assert.ok(ms >= 500 && ms < 1_500, `${ms} ms`);
  // An 80 ms pass (the fleet's tick) has an eighth of the fleet at most.
  const perPass = new Map();
  for (const ms of ends) {
    const pass = Math.floor(ms / 80);
    perPass.set(pass, (perPass.get(pass) ?? 0) + 1);
  }
  assert.ok(
    Math.max(...perPass.values()) <= ids.length / 8,
    `${Math.max(...perPass.values())} in one pass`,
  );
  // Planned again when it runs out, each runs as long as before, from then.
  const first = new Map(ids.map((id) => [id, set.expires(id)]));
  t.mock.timers.tick(1_500);
  icons._replanExpired(Date.now());
  for (const id of ids) {
    const item = set.item(id);
    assert.equal(item.motion.t0, Date.now(), id);
    assert.equal(
      set.expires(id) - Date.now(),
      first.get(id) - WORLD_MS,
      `${id} runs as long`,
    );
  }
});

test('a placed contact far from the eye or out of view is planned for longer than a near one in view', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const where = {
    n: fromDegrees(0, 30, 3_000),
    f: fromDegrees(10, 30, 3_000),
    o: fromDegrees(0.01, 30, 3_000),
  };
  const ids = Object.keys(where);
  const { icons, set } = placedFleet(ids, (id) => where[id]);
  const eye = fromDegrees(0, 30, 60_000);
  const metres = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  // In view: all but 'o', told apart by where the placement puts it.
  const view = { eye, inView: (p) => metres(p, where.o) > 1 };
  const length = (id) =>
    (set.expires(id) - set.item(id).motion.t0) / placedPlanSpread(id);
  icons._replanExpired(Date.now(), view);
  assert.ok(Math.abs(length('n') - 1_000) < 1, `near ${length('n')}`);
  assert.ok(Math.abs(length('f') - 4_000) < 1, `far ${length('f')}`);
  assert.ok(Math.abs(length('o') - 4_000) < 1, `out of view ${length('o')}`);

  // The camera is the pass's only: a contact planned after it, as a new
  // report plans it, takes a near plan, even after a pass that threw.
  icons._planIcon('f');
  assert.ok(Math.abs(length('f') - 1_000) < 1, `after a pass ${length('f')}`);
  t.mock.timers.tick(5_000);
  assert.throws(() =>
    icons._replanExpired(Date.now(), {
      eye,
      inView: () => {
        throw new Error('camera gone');
      },
    }),
  );
  icons._planIcon('f');
  assert.ok(Math.abs(length('f') - 1_000) < 1, `after a throw ${length('f')}`);
});

test('a new report moving where a placed contact is placed eases it there from where it is drawn, not in a jump', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  // Flying east at 200 m/s; `shiftM` east of that once a new report lands.
  let shiftM = 0;
  const at = (_id, wallMs) => {
    const east = shiftM + (200 * (wallMs - WORLD_MS)) / 1000;
    return fromDegrees(east / (111_320 * Math.cos(Math.PI / 6)), 30, 3_000);
  };
  const { icons, set } = placedFleet(['c'], at);
  const metres = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  icons._planIcon('c');
  assert.ok(metres(set.position('c', WORLD_MS, {}), at('c', WORLD_MS)) < 1);
  // Its plan runs out with no new report: drawn on where it is placed.
  t.mock.timers.tick(set.expires('c') - Date.now());
  icons._replanExpired(Date.now());
  assert.ok(metres(set.position('c', Date.now(), {}), at('c', Date.now())) < 1);

  // A report a kilometre on: it eases there from where it is drawn.
  t.mock.timers.tick(set.expires('c') - Date.now());
  const drawn = set.position('c', Date.now(), {});
  shiftM = 1_000;
  icons._replanExpired(Date.now());
  assert.ok(metres(set.position('c', Date.now(), {}), drawn) < 1, 'no jump');
  const end = set.expires('c');
  const errorM = metres(drawn, at('c', Date.now()));
  assert.ok(Math.abs(errorM - 1_000) < 5, `${errorM} m off`);
  assert.equal(end, Date.now() + recoveryMs(errorM, 200));
  assert.ok(metres(set.position('c', end, {}), at('c', end)) < 1);

  // One farther than a recovery covers jumps: drawn where it is placed.
  t.mock.timers.tick(end - Date.now() + 1);
  icons._replanExpired(Date.now());
  shiftM = 50_000;
  t.mock.timers.tick(set.expires('c') - Date.now());
  icons._replanExpired(Date.now());
  assert.ok(metres(set.position('c', Date.now(), {}), at('c', Date.now())) < 1);
});

test('a placed contact replanned a little after its plan ran out, with nothing moved, is not eased', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const at = (_id, wallMs) =>
    fromDegrees(
      (200 * (wallMs - WORLD_MS)) / 1000 / (111_320 * Math.cos(Math.PI / 6)),
      30,
      3_000,
    );
  const { icons, set } = placedFleet(['c'], at);
  const metres = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  icons._planIcon('c');
  const planMs = 1_000 * placedPlanSpread('c');
  // Passes every 80 ms for 20 s: each plan is picked up up to 80 ms late.
  let plans = 0;
  for (let ms = 80; ms <= 20_000; ms += 80) {
    t.mock.timers.tick(80);
    if (set.expires('c') > Date.now()) continue;
    const drawn = set.position('c', Date.now(), {});
    icons._replanExpired(Date.now());
    plans++;
    assert.ok(
      metres(set.position('c', Date.now(), {}), drawn) < 0.01,
      `plan ${plans} goes on from where it is drawn`,
    );
    const item = set.item('c');
    assert.equal(item.motion.kind, 'lerp', `plan ${plans}`);
    assert.ok(
      Math.abs(set.expires('c') - Date.now() - planMs) < 1,
      `plan ${plans} runs ${set.expires('c') - Date.now()} ms`,
    );
  }
  assert.ok(plans > 10, `${plans} plans`);
});

test('a placed contact is not eased while the display delay moves, nothing else moving', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const at = (_id, wallMs) =>
    fromDegrees(
      (200 * (wallMs - WORLD_MS)) / 1000 / (111_320 * Math.cos(Math.PI / 6)),
      30,
      3_000,
    );
  // The delay rises a fifth of a millisecond a millisecond, as it does
  // catching up to the feed's lag.
  const delay = { currentMs: 2_000, step: () => delay.currentMs };
  const { icons, set } = placedFleet(['c'], at, { displayDelay: delay });
  const metres = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  icons._planIcon('c');
  let plans = 0;
  for (let ms = 80; ms <= 20_000; ms += 80) {
    t.mock.timers.tick(80);
    delay.currentMs += 16;
    const shown = icons._displayMs();
    if (set.expires('c') > shown) continue;
    const drawn = set.position('c', shown, {});
    icons._replanExpired(shown);
    plans++;
    assert.ok(
      metres(set.position('c', shown, {}), drawn) < 0.01,
      `plan ${plans} goes on from where it is drawn`,
    );
    // ...and ends where it is placed then.
    const end = set.expires('c');
    assert.ok(
      metres(set.position('c', end, {}), at('c', end + delay.currentMs)) < 0.01,
    );
    assert.equal(set.item('c').motion.kind, 'lerp', `plan ${plans}`);
    assert.ok(
      Math.abs(set.expires('c') - shown - 1_000 * placedPlanSpread('c')) < 1,
      `plan ${plans} runs ${set.expires('c') - shown} ms`,
    );
  }
  assert.ok(plans > 10, `${plans} plans`);
});

test('a placed contact on a turn, planned far with the display delay moving, is not eased and its path never breaks', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  // A standard-rate turn at 200 m/s: 3 degrees a second round a circle.
  const centre = { lon: 0, lat: 30 };
  const radiusM = 200 / ((3 * Math.PI) / 180);
  const at = (_id, wallMs) => {
    const a = (((wallMs - WORLD_MS) / 1000) * 3 * Math.PI) / 180;
    return fromDegrees(
      centre.lon +
        (radiusM * Math.cos(a)) /
          (111_320 * Math.cos((centre.lat * Math.PI) / 180)),
      centre.lat + (radiusM * Math.sin(a)) / 110_574,
      3_000,
    );
  };
  const delay = { currentMs: 2_000, step: () => delay.currentMs };
  const { icons, set } = placedFleet(['c'], at, { displayDelay: delay });
  const metres = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const far = { eye: fromDegrees(20, 30, 60_000), inView: () => true };
  icons._replanExpired(icons._displayMs(), far);
  let plans = 0;
  for (let ms = 80; ms <= 30_000; ms += 80) {
    t.mock.timers.tick(80);
    delay.currentMs += 16;
    const shown = icons._displayMs();
    if (set.expires('c') > shown) continue;
    const drawn = set.position('c', shown, {});
    icons._replanExpired(shown, far);
    plans++;
    assert.equal(set.item('c').motion.kind, 'lerp', `plan ${plans}`);
    assert.ok(
      Math.abs(set.expires('c') - shown - 4_000 * placedPlanSpread('c')) < 1,
      `plan ${plans} runs ${set.expires('c') - shown} ms`,
    );
    assert.ok(metres(set.position('c', shown, {}), drawn) < 0.01);
  }
  assert.ok(plans >= 4, `${plans} plans`);
});

test('a hidden placed contact, or one the placement has no end for, is drawn where it is placed', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  let shiftM = 0;
  // No answer from this wall time on.
  let answersUntil = Infinity;
  const at = (_id, wallMs) =>
    wallMs >= answersUntil
      ? null
      : fromDegrees(
          (shiftM + (200 * (wallMs - WORLD_MS)) / 1000) /
            (111_320 * Math.cos(Math.PI / 6)),
          30,
          3_000,
        );
  const metres = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

  // Hidden (as the tracked contact's row is): a report a kilometre on is not
  // slid onto over the next plan.
  const hidden = placedFleet(['h'], at);
  hidden.icons._planIcon('h');
  hidden.set.setShown('h', false);
  t.mock.timers.tick(hidden.set.expires('h') - Date.now() + 40);
  shiftM = 1_000;
  hidden.icons._replanExpired(Date.now());
  assert.ok(
    metres(hidden.set.position('h', Date.now(), {}), at('h', Date.now())) <
      0.01,
    'hidden: where it is placed',
  );

  // Shown, picked up late, with no answer for its next plan's end: it holds
  // where it is placed now, not where its last plan stopped.
  shiftM = 0;
  const { icons, set } = placedFleet(['e'], at);
  icons._planIcon('e');
  t.mock.timers.tick(set.expires('e') - Date.now() + 80);
  answersUntil = Date.now() + 1;
  icons._replanExpired(Date.now());
  assert.equal(set.item('e').motion.kind, 'hold');
  assert.ok(
    metres(set.position('e', Date.now(), {}), at('e', Date.now())) < 0.01,
    'held where it is placed',
  );
});

/**
 * An icon layer on a renderer that does (or does not) draw view sheets,
 * over contacts `records` (by id), all held at one place.
 */
function viewsFixture(
  records,
  { viewSheets = true, kinds = {}, resolveAsset, ownModels = {} } = {},
) {
  const viewer = {};
  const { draw, unbind } = bindFakeDraw(viewer, {
    capabilities: new Set(viewSheets ? ['viewSheets'] : []),
  });
  const state = {
    _viewer: viewer,
    now: () => Date.now(),
    _positionHistory: new Map(),
    _cockpitNearContacts: new Set(),
    records: { data: records, missingPolls: new Map() },
  };
  const icons = createAircraftIcons({
    state,
    services: { focus: { focusPassIsNeeded: () => false } },
    parts: {
      rendering: {
        _iconKind: (id, klass) => kinds[id] ?? klass,
        _ownModelSpec: (info) => ownModels[info?.model] ?? null,
        _ownViewSheets: () =>
          Object.values(ownModels)
            .filter((own) => own.views)
            .map(({ views }) => ({ id: views.id, sheet: views.sheet })),
        _fleetBillboardColor: () => [1, 1, 1, 1],
        _fleetBillboardScale: () => 1.25,
        _cockpitContactColor: () => [1, 0, 0, 1],
      },
    },
    layerId: 'flights',
    displayDelay: fixedDelay(0),
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
    resolveAsset,
  });
  icons._createIcons(viewer);
  const here = fromDegrees(0, 30, 300);
  for (const id of records.keys()) {
    state._icons.put(
      { id, pos: here, motion: { kind: 'hold', courseDeg: 0 }, size: [20, 20] },
      { expiresAt: Infinity },
    );
    icons._applyIconPresentation(id);
  }
  return { state, icons, registered: draw.viewSheets, here, unbind };
}

test('with view sheets, every aircraft class draws from the sheet along its course, with no near image', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const { aircraftViewRef, AIRCRAFT_VIEWS } =
    await import('./aircraftViews.js');
  const records = new Map([
    ['p1', { klass: 'airliner' }],
    ['p2', { klass: 'glider' }],
    ['h1', { klass: 'helicopter', onGround: true }],
  ]);
  const { state, icons, registered, unbind } = viewsFixture(records);
  t.after(unbind);
  assert.deepEqual(registered, [[AIRCRAFT_VIEWS.id, AIRCRAFT_VIEWS.sheet]]);
  const p1 = state._icons.item('p1');
  assert.equal(p1.image, aircraftViewRef('airliner'));
  assert.equal(p1.imageLod, undefined);
  assert.equal(p1.rotationMode, 'course');
  // Everything else is as the flat glyph draws it.
  assert.deepEqual(p1.size, [20, 20]);
  assert.equal(p1.scale, 1.25);
  assert.deepEqual(p1.color, [1, 1, 1, 1]);
  assert.equal(p1.scaleByDistance.nearValue, 3);
  assert.equal(state._icons.item('p2').image, aircraftViewRef('glider'));
  assert.equal(
    state._icons.item('h1').image,
    aircraftViewRef('helicopter', ROTOR_STILL_FRAME),
  );
  assert.equal(icons._fleetLook('p1').image, aircraftViewRef('airliner'));
  assert.deepEqual(p1.pickProxy.size, p1.size);
  icons._disposeIcons();
});

test('without view sheets the icons are the flat glyphs with their near image, as before', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const records = new Map([['p1', { klass: 'airliner' }]]);
  const { state, registered, unbind } = viewsFixture(records, {
    viewSheets: false,
  });
  t.after(unbind);
  assert.deepEqual(registered, [], 'no sheet is registered');
  const p1 = state._icons.item('p1');
  assert.equal(p1.image, aircraftIcon('airliner', FLEET_ICON_PX));
  assert.equal(p1.imageLod.near, aircraftIcon('airliner', 192));
  assert.equal(p1.rotationMode, 'course');
});

test('with view sheets, the TR-3B and ground stations stay flat and an airport vehicle draws its view', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const records = new Map([
    ['x1', { klass: 'airliner' }],
    ['v1', { klass: 'vehicle' }],
    ['s1', { klass: 'station' }],
  ]);
  const { state, unbind } = viewsFixture(records, {
    kinds: { x1: 'tr3b' },
  });
  t.after(unbind);
  assert.equal(
    state._icons.item('x1').image,
    aircraftIcon('tr3b', FLEET_ICON_PX),
  );
  assert.ok(state._icons.item('x1').imageLod);
  const { aircraftViewRef } = await import('./aircraftViews.js');
  const vehicle = state._icons.item('v1');
  assert.equal(vehicle.image, aircraftViewRef('vehicle'));
  assert.equal(vehicle.rotationMode, 'course');
  const mast = state._icons.item('s1');
  assert.equal(mast.image, aircraftIcon('station', FLEET_ICON_PX));
  assert.equal(mast.rotationMode, 'screen');
  assert.equal(mast.rotation, 0);
});

test('a contact with a model of its own draws its own icon, upright', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const icon = { svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
  const records = new Map([
    // Its type would turn a rotor: its own icon turns none.
    ['s1', { klass: 'helicopter', model: 'glider9', velocity: 80 }],
    ['p1', { klass: 'airliner', model: 'nothing' }],
  ]);
  const { state, icons, unbind } = viewsFixture(records, {
    ownModels: { glider9: { icon, length: 17 } },
  });
  t.after(unbind);
  const own = state._icons.item('s1');
  assert.equal(own.image, icon);
  assert.equal(own.imageLod, undefined);
  assert.equal(own.rotationMode, 'screen');
  assert.equal(own.rotation, 0);
  assert.equal(icons._fleetLook('s1').image, icon);
  assert.equal(icons._rotorsTurning(), false);
  // An unknown key draws its type's icon.
  assert.equal(state._icons.item('p1').rotationMode, 'course');
  assert.notEqual(state._icons.item('p1').image, icon);
  icons._disposeIcons();
});

test('a contact whose model brings views draws them along its course: frames step while it moves, the middle one while still', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const { contactModelSpecs } = await import('../layers/flights/modelSpec.js');
  const icon = { svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
  const sheet = {
    image: '/test/glider-views.webp',
    cellPx: 16,
    columns: 4,
    rows: 4,
    ringStepDeg: 60,
    rings: [1, 2, 1],
    fill: 0.8,
    colour: true,
  };
  const specs = contactModelSpecs({
    glider9: {
      gltf: new Uint8Array(4),
      lengthM: 17,
      icon,
      colour: true,
      views: {
        id: 'glider-views',
        sheet,
        subject: { first: 0, radiusM: 8, frames: { count: 3, fps: 5 } },
      },
    },
  });
  const own = specs.get('glider9');
  const records = new Map([
    ['m1', { klass: 'airliner', model: 'glider9', onGround: false }],
    [
      'm2',
      { klass: 'airliner', model: 'glider9', onGround: true, velocity: 0 },
    ],
  ]);
  const { state, icons, registered, unbind } = viewsFixture(records, {
    ownModels: { glider9: own },
  });
  t.after(unbind);
  // Its sheet is registered beside the aircraft sheet, in colour.
  const [, [id, registeredSheet]] = registered;
  assert.equal(id, 'glider-views');
  assert.equal(registeredSheet.image, sheet.image);
  assert.equal(registeredSheet.colour, true);
  // Drawn along its course from its own sheet, its icon the upright fallback.
  const still = state._icons.item('m2');
  assert.equal(still.image, own.views.refs[1], 'the middle of three frames');
  assert.equal(still.image.fallback, icon);
  assert.equal(still.image.upright, true);
  assert.equal(still.rotationMode, 'course');
  assert.equal(still.imageLod, undefined);
  // Moving, it steps through every frame; still, it keeps the middle one.
  const seen = new Set();
  for (let step = 0; step <= 12; step++) {
    if (step) t.mock.timers.tick(70);
    icons._turnRotors(Date.now(), Date.now());
    seen.add(state._icons.item('m1').image);
    assert.equal(state._icons.item('m2').image, own.views.refs[1]);
  }
  assert.deepEqual(seen, new Set(own.views.refs));
  assert.equal(icons._rotorDrawnFps(), 5, 'the pace asks for its frame rate');
  icons._disposeIcons();
});

test('a contact whose model brings views draws its own icon, upright, where the renderer has no view sheets', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const { contactModelSpecs } = await import('../layers/flights/modelSpec.js');
  const icon = { svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
  const own = contactModelSpecs({
    glider9: {
      gltf: new Uint8Array(4),
      lengthM: 17,
      icon,
      views: {
        id: 'glider-views',
        sheet: {
          image: '/test/glider-views.webp',
          cellPx: 16,
          columns: 4,
          rows: 1,
          ringStepDeg: 60,
          rings: [1, 2, 1],
        },
        subject: { first: 0 },
      },
    },
  }).get('glider9');
  const { state, icons, registered, unbind } = viewsFixture(
    new Map([['m1', { klass: 'airliner', model: 'glider9' }]]),
    { viewSheets: false, ownModels: { glider9: own } },
  );
  t.after(unbind);
  assert.deepEqual(registered, []);
  const item = state._icons.item('m1');
  assert.equal(item.image, icon);
  assert.equal(item.rotationMode, 'screen');
  assert.equal(item.rotation, 0);
  assert.equal(icons._rotorsTurning(), false);
  icons._disposeIcons();
});

test('with view sheets, an airborne helicopter turns its rotor through the sheet’s three blocks', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const { aircraftViewRef } = await import('./aircraftViews.js');
  const records = new Map([['h1', { klass: 'helicopter', onGround: false }]]);
  const { state, icons, unbind } = viewsFixture(records);
  t.after(unbind);
  const seen = new Set();
  for (let step = 0; step <= 12; step++) {
    if (step) t.mock.timers.tick(80);
    icons._turnRotors(Date.now(), Date.now());
    const item = state._icons.item('h1');
    assert.equal(item.imageLod, undefined);
    seen.add(item.image);
  }
  assert.deepEqual(
    new Set(seen),
    new Set([0, 1, 2].map((frame) => aircraftViewRef('helicopter', frame))),
  );
});

test('the layer registers the view sheet at its own asset URL', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const { AIRCRAFT_VIEWS } = await import('./aircraftViews.js');
  const { registered, unbind } = viewsFixture(
    new Map([['p1', { klass: 'airliner' }]]),
    { resolveAsset: (url) => `/gev/${url.replace(/^\//, '')}` },
  );
  t.after(unbind);
  assert.equal(registered.length, 1);
  assert.equal(registered[0][0], AIRCRAFT_VIEWS.id);
  assert.equal(registered[0][1].image, '/gev/sprites/aircraft-views.webp');
});

test('a view carries the contact’s flat glyph as its fallback', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const records = new Map([
    ['p1', { klass: 'turboprop' }],
    ['h1', { klass: 'helicopter', onGround: true }],
  ]);
  const { state, unbind } = viewsFixture(records);
  t.after(unbind);
  assert.equal(
    state._icons.item('p1').image.fallback,
    aircraftIcon('turboprop', FLEET_ICON_PX),
  );
  assert.equal(
    state._icons.item('h1').image.fallback,
    aircraftIcon('helicopter', FLEET_ICON_PX, ROTOR_STILL_FRAME),
  );
});

test('with iconTrueSize, icons carry class-proportional curves, exact trueSizeM, smaller vehicles and military tintToModel', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const viewer = {};
  const { unbind } = bindFakeDraw(viewer, {
    capabilities: new Set(['viewSheets', 'iconTrueSize']),
  });
  t.after(unbind);
  const records = new Map([
    ['b744', { klass: 'quadjet' }],
    ['a320', { klass: 'airliner' }],
    ['veh1', { klass: 'vehicle', onGround: true }],
    ['mil1', { klass: 'widebody' }],
    ['emg1', { klass: 'airliner', emergency: '7700' }],
    ['stn1', { klass: 'station' }],
  ]);
  const state = {
    _viewer: viewer,
    now: () => Date.now(),
    _positionHistory: new Map(),
    _cockpitNearContacts: new Set(),
    _irBoost: false,
    records: { data: records, missingPolls: new Map() },
  };
  const icons = createAircraftIcons({
    state,
    services: { focus: { focusPassIsNeeded: () => false } },
    parts: {
      rendering: {
        _iconKind: (_id, klass) => klass,
        _fleetBillboardColor: (id) =>
          id === 'mil1'
            ? [1, 0.72, 0, 1]
            : id === 'veh1'
              ? [1, 0.58, 0, 1]
              : id === 'emg1'
                ? [1, 0.2, 0.2, 1]
                : [1, 1, 1, 1],
        _modelColor: (id) => (id === 'emg1' ? [1, 0.2, 0.2, 1] : [1, 1, 1, 1]),
        _fleetBillboardScale: (id) => (records.get(id)?.onGround ? 0.8 : 1),
        _cockpitContactColor: () => [1, 0, 0, 1],
      },
    },
    layerId: 'flights',
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
    displayDelay: fixedDelay(0),
  });
  icons._createIcons(viewer);
  const here = fromDegrees(0, 30, 300);
  for (const id of records.keys()) {
    state._icons.put(
      { id, pos: here, motion: { kind: 'hold', courseDeg: 0 }, size: [20, 20] },
      { expiresAt: Infinity },
    );
    icons._applyIconPresentation(id);
  }
  const b744 = state._icons.item('b744');
  const a320 = state._icons.item('a320');
  const veh = state._icons.item('veh1');
  const mil = state._icons.item('mil1');
  const emg = state._icons.item('emg1');
  const stn = state._icons.item('stn1');
  assert.ok(b744.scaleByDistance.nearValue > a320.scaleByDistance.nearValue);
  assert.ok(
    veh.scaleByDistance.nearValue * veh.scale <
      a320.scaleByDistance.nearValue * a320.scale * 0.5,
    'airport vehicles draw much smaller than airliners',
  );
  assert.ok(b744.trueSizeM > a320.trueSizeM);
  assert.ok(veh.trueSizeM > 0 && veh.trueSizeM < 15);
  assert.equal(stn.trueSizeM, 0);
  assert.equal(a320.tintToModel, false, 'civil white already matches PBR');
  assert.equal(mil.tintToModel, true, 'military amber blends to PBR white');
  assert.equal(veh.tintToModel, true, 'vehicle orange blends to PBR white');
  assert.equal(emg.tintToModel, false, 'emergency stays red');
  icons._disposeIcons();
});

test('a contact whose position is in doubt is drawn with the stale fade', () => {
  const records = new Map([
    ['ok', { klass: 'airliner', onGround: true }],
    ['doubt', { klass: 'airliner', onGround: true, positionUnconfirmed: true }],
  ]);
  const state = {
    now: () => Date.now(),
    _icons: createContactIcons(),
    _positionHistory: new Map(),
    _cockpitNearContacts: new Set(),
    records: { data: records, missingPolls: new Map() },
  };
  const icons = createAircraftIcons({
    state,
    services: { focus: { focusPassIsNeeded: () => false } },
    parts: {
      rendering: {
        _iconKind: (_id, klass) => klass,
        _fleetBillboardColor: () => [1, 1, 1, 1],
        _fleetBillboardScale: () => 1,
      },
    },
    layerId: 'flights',
    staleAlpha: 0.45,
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
  });
  for (const id of records.keys()) {
    state._icons.put(
      {
        id,
        pos: fromDegrees(0, 30, 300),
        motion: { kind: 'hold', courseDeg: 0 },
        size: [20, 20],
      },
      { expiresAt: Infinity },
    );
    icons._applyIconPresentation(id);
  }
  assert.equal(state._icons.item('ok').alpha, 1);
  assert.equal(state._icons.item('doubt').alpha, 0.45);
  records.get('doubt').positionUnconfirmed = false;
  icons._applyIconPresentation('doubt');
  assert.equal(state._icons.item('doubt').alpha, 1);
});

test('dynamic farScale and heightShrink getters live-update draw set spec and icon curves', () => {
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  let farScale = 0.75;
  let heightShrink = {
    shrinkFromM: 1_000_000,
    shrinkPower: 0.4,
    shrinkFloor: 0.5,
  };
  const records = new Map([
    ['a1', { klass: 'airliner', onGround: false }],
    ['b1', { klass: 'widebody', onGround: false }],
  ]);
  const state = {
    _viewer: viewer,
    now: () => WORLD_MS,
    _positionHistory: new Map(),
    _cockpitNearContacts: new Set(),
    records: { data: records, missingPolls: new Map() },
  };
  const icons = createAircraftIcons({
    state,
    services: {
      focus: { focusPassIsNeeded: () => false },
      horizonRecession: {
        recedeSpecFor: () => ({ scaleFloor: 0.45, alphaFloor: 0.35 }),
      },
    },
    parts: {
      rendering: {
        _iconKind: (_id, klass) => klass,
        _fleetBillboardColor: () => [1, 1, 1, 1],
        _fleetBillboardScale: () => 1,
      },
    },
    layerId: 'flights',
    displayDelay: fixedDelay(0),
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
    farScale: () => farScale,
    heightShrink: () => heightShrink,
  });
  icons._createIcons(viewer);
  const set = draw.find('flights-icons:');
  assert.equal(set.spec.recede.shrinkPower, 0.4);
  assert.equal(set.spec.recede.shrinkFloor, 0.5);

  const here = fromDegrees(0, 30, 10_000);
  for (const id of records.keys()) {
    state._icons.put(
      { id, pos: here, motion: { kind: 'hold', courseDeg: 0 }, size: [20, 20] },
      { expiresAt: Infinity },
    );
    icons._applyIconPresentation(id);
  }
  assert.equal(state._icons.item('a1').scaleByDistance.farValue, 0.75);
  assert.equal(state._icons.item('b1').scaleByDistance.farValue, 0.75);

  farScale = 1.1;
  heightShrink = {
    shrinkFromM: 1_000_000,
    shrinkPower: 0.8,
    shrinkFloor: 0.25,
  };
  icons._syncRecede();
  icons._syncFarScale();
  assert.equal(set.spec.recede.shrinkPower, 0.8);
  assert.equal(set.spec.recede.shrinkFloor, 0.25);
  assert.equal(state._icons.item('a1').scaleByDistance.farValue, 1.1);
  assert.equal(state._icons.item('b1').scaleByDistance.farValue, 1.1);
  icons._disposeIcons();
});

test('aircraft spotlight highlight tints & lifts ONLY in spotlight mode, yields to tracked & emergency, and restores on clear', () => {
  const viewer = {};
  bindFakeDraw(viewer);
  const BASE_COLOR = Object.freeze([1, 1, 1, 1]);
  const EMERGENCY_COLOR = Object.freeze([1, 0.27, 0.27, 1]);
  const records = new Map([
    ['dal1', { klass: 'airliner', callsign: 'DAL100', onGround: false }],
    ['ual1', { klass: 'airliner', callsign: 'UAL200', onGround: false }],
    [
      'dal_emg',
      {
        klass: 'airliner',
        callsign: 'DAL770',
        emergency: {
          kind: 'general',
          severity: 'emergency',
          squawk: '7700',
          source: 'squawk',
        },
        onGround: false,
      },
    ],
  ]);
  const state = {
    _viewer: viewer,
    _trackedIcao: null,
    _pendingTrackingRestoreIcao: null,
    _cockpitSubjectId: null,
    now: () => WORLD_MS,
    _positionHistory: new Map(),
    _cockpitNearContacts: new Set(),
    records: { data: records, missingPolls: new Map() },
  };
  const icons = createAircraftIcons({
    state,
    services: { focus: { focusPassIsNeeded: () => false } },
    parts: {
      rendering: {
        _iconKind: (_id, klass) => klass,
        _fleetBillboardColor: (id) =>
          id === 'dal_emg' ? EMERGENCY_COLOR : BASE_COLOR,
        _fleetBillboardScale: () => 1,
      },
    },
    layerId: 'flights',
    displayDelay: fixedDelay(0),
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
  });
  try {
    icons._createIcons(viewer);
    const here = fromDegrees(-73.78, 40.64, 10_000);
    for (const id of records.keys()) {
      state._icons.put(
        {
          id,
          pos: here,
          motion: { kind: 'hold', courseDeg: 0 },
          size: [20, 20],
        },
        { expiresAt: Infinity },
      );
      icons._applyIconPresentation(id);
    }

    // 1. Spotlight mode highlights matched non-tracked non-emergency aircraft.
    setSpotlight({
      mode: 'spotlight',
      layers: ['flights'],
      spec: { operator: 'Delta' },
      label: 'Delta flights',
    });
    icons._syncSpotlightHidden(1000);
    assert.deepEqual(state._icons.item('dal1').color, SPOTLIGHT_MATCH_RGBA);
    assert.equal(state._icons.item('dal1').scale, SPOTLIGHT_MATCH_SCALE_FACTOR);
    assert.deepEqual(state._icons.item('ual1').color, BASE_COLOR);
    assert.equal(state._icons.item('ual1').scale, 1);
    // Emergency keeps red priority over spotlight mint.
    assert.deepEqual(state._icons.item('dal_emg').color, EMERGENCY_COLOR);
    assert.equal(state._icons.item('dal_emg').scale, 1);

    // 2. Tracked aircraft yields immediately to normal/tracked styling.
    state._trackedIcao = 'dal1';
    icons._applyIconPresentation('dal1');
    assert.deepEqual(state._icons.item('dal1').color, BASE_COLOR);
    assert.equal(state._icons.item('dal1').scale, 1);
    // Untracking restores spotlight mint while spotlight is active.
    state._trackedIcao = null;
    icons._applyIconPresentation('dal1');
    assert.deepEqual(state._icons.item('dal1').color, SPOTLIGHT_MATCH_RGBA);
    assert.equal(state._icons.item('dal1').scale, SPOTLIGHT_MATCH_SCALE_FACTOR);

    // 3. Isolate mode does NOT apply spotlight mint tint or scale lift.
    setSpotlight({
      mode: 'isolate',
      layers: ['flights'],
      spec: { operator: 'Delta' },
      label: 'Delta flights',
    });
    icons._syncSpotlightHidden(2000);
    assert.deepEqual(state._icons.item('dal1').color, BASE_COLOR);
    assert.equal(state._icons.item('dal1').scale, 1);

    // 4. Re-entering spotlight then clearing cleanly restores base color & scale.
    setSpotlight({
      mode: 'spotlight',
      layers: ['flights'],
      spec: { operator: 'Delta' },
      label: 'Delta flights',
    });
    icons._syncSpotlightHidden(3000);
    assert.deepEqual(state._icons.item('dal1').color, SPOTLIGHT_MATCH_RGBA);
    clearSpotlight();
    icons._syncSpotlightHidden(4000);
    assert.deepEqual(state._icons.item('dal1').color, BASE_COLOR);
    assert.equal(state._icons.item('dal1').scale, 1);
  } finally {
    clearSpotlight();
    icons._disposeIcons();
  }
});

test('orbital helicopters drawn at or below VIEW_GLYPH_FADE_MIN_PX step frames without forcing 10 Hz pacing; close or tracked helicopters do', async (t) => {
  const { nearFarScalarValueAtDistance } = await import('./focusDeemphasis.js');
  t.mock.timers.enable({ apis: ['Date'], now: WORLD_MS });
  const target = fromDegrees(0, 0, 1_500);
  const orbitalEye = fromDegrees(0, 0, 23_000_000);
  const closeEye = fromDegrees(0, 0, 200_000);
  let pose = {
    position: orbitalEye,
    direction: { x: -1, y: 0, z: 0 },
    up: { x: 0, y: 0, z: 1 },
    right: { x: 0, y: 1, z: 0 },
    height: 23_000_000,
    fovy: Math.PI / 3,
  };
  const viewer = { canvas: { clientHeight: 900 } };
  const { unbind } = bindFakeDraw(viewer, {
    capabilities: new Set(['viewSheets', 'iconTrueSize']),
    camera: { pose: () => pose },
  });
  t.after(unbind);
  const records = new Map([['h1', { klass: 'helicopter', onGround: false }]]);
  const state = {
    _viewer: viewer,
    _trackedIcao: null,
    now: () => Date.now(),
    _icons: createContactIcons(),
    _positionHistory: new Map(),
    _cockpitNearContacts: new Set(),
    records: { data: records, missingPolls: new Map() },
  };
  const icons = createAircraftIcons({
    state,
    services: {
      focus: {
        focusPassIsNeeded: () => false,
        nearFarScalarValueAtDistance,
      },
    },
    parts: {
      rendering: {
        _iconKind: (_id, klass) => klass,
        _fleetBillboardColor: () => [1, 1, 1, 1],
        _fleetBillboardScale: () => 0.7,
      },
      tracking: { _syncTrackedBillboardImage: () => {} },
    },
    layerId: 'military',
    displayDelay: fixedDelay(0),
    followsClock: () => false,
    courseMaxDps: 3,
    cockpitContactSizePx: 8,
  });
  icons._createIcons(viewer);
  state._icons.put(
    { id: 'h1', pos: target, show: true },
    { expiresAt: Infinity },
  );
  icons._applyIconPresentation('h1');

  // 1. At 23,000 km (drawnPx ≈ 7 px <= 10 px): frame still updates on drawn frames,
  // but rotorDrawnAtMs / rotorDrawnFps stay silent so idle pace drops to 3 Hz.
  const beforeImg = state._icons.item('h1').image;
  t.mock.timers.tick(120);
  icons._turnRotors(Date.now(), Date.now());
  assert.notEqual(
    state._icons.item('h1').image,
    beforeImg,
    'orbital helicopter still steps frames on frames already being drawn',
  );
  assert.equal(
    icons._rotorDrawnAtMs(),
    -Infinity,
    'orbital flat-glyph helicopter must not force 10 Hz pacing',
  );
  assert.equal(icons._rotorDrawnFps(), 0);

  // 2. Tracked helicopter ALWAYS paces at 10 Hz even from orbital altitude.
  state._trackedIcao = 'h1';
  t.mock.timers.tick(120);
  icons._turnRotors(Date.now(), Date.now());
  assert.equal(icons._rotorDrawnAtMs(), Date.now());
  assert.equal(icons._rotorDrawnFps(), 10);

  // 3. Untracked helicopter zoomed in (drawnPx > 10 px) resumes 10 Hz pacing.
  state._trackedIcao = null;
  const trackedAt = icons._rotorDrawnAtMs();
  pose = { ...pose, position: closeEye, height: 200_000 };
  t.mock.timers.tick(120);
  icons._turnRotors(Date.now(), Date.now());
  assert.ok(
    icons._rotorDrawnAtMs() > trackedAt,
    'close-range untracked helicopter (> 10 CSS px) forces 10 Hz rotor pacing',
  );
  assert.equal(icons._rotorDrawnFps(), 10);
  icons._disposeIcons();
});
