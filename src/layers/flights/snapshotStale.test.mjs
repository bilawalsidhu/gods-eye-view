import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createFlightSnapshotRenderer } from './snapshotRenderer.js';
import { createMotion } from './motion.js';
import { createFlightState } from './state.js';

// A poll that repeats a contact's last position with new speed or course
// must not move it past where the stale rules allow, and never adds a
// report to the tracked trail.

const ICAO = '00a002';
const SEC = 1000;

/** Any property is a no-op function unless given. */
function stub(overrides = {}) {
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });
}

function harness({
  ground = () => null,
  rendering = {},
  tracking = {},
  floor = {},
  realRecords = false,
  placement = null,
  // Whether `prevMeta` is the record as the poll before left it, not this one.
  previousMeta = false,
  // The stub records' methods, replaced.
  records: recordsOverrides = {},
}) {
  const appended = [];
  const history = [];
  const iconIds = new Set();
  const groundFloor = stub({
    cachedGroundFloor: ground,
    floorAltitudeM: (altitude) => altitude,
    GROUND_FLOOR_LIFT_M: 0.5,
    ...floor,
  });
  const services = stub({
    camera: stub(),
    focus: stub(),
    groundFloor,
    meshFloor: stub(),
    groundSnap: stub({ createGroundSnap: () => stub() }),
    placement: null,
  });
  const flightState = createFlightState({
    services,
    source: { label: 'Fixture aircraft' },
  });
  // The shared icon set the layer draws its contacts into.
  flightState._icons = {
    has: (id) => iconIds.has(id),
    ids: () => [...iconIds],
    get count() {
      return iconIds.size;
    },
  };
  flightState._trackedIcao = ICAO;
  flightState._positionHistory.set(ICAO, history);
  const parts = {
    rendering: stub({ _modelOwnsVisual: () => false, ...rendering }),
    icons: stub({
      _iconIds: () => [...iconIds],
      _addIcon: (id) => iconIds.add(id),
      _forgetContact: (id) => iconIds.delete(id),
    }),
  };
  parts.motion = createMotion({ flightState, services, parts, layer: {} });
  let meta = null;
  let lastMeta = null;
  let fixEpochMs = 0;
  const contexts = [];
  const records = stub({
    receive: (observation, context) => {
      contexts.push(context);
      flightState.records.data.set(ICAO, meta);
      const prevMeta = previousMeta ? lastMeta : meta;
      lastMeta = meta;
      return { prevMeta, meta, groundFlipped: false, fixEpochMs };
    },
    absence: () => 'retain',
    ...recordsOverrides,
  });
  // Or the layer's own records, reconciling real feed rows.
  const used = realRecords ? flightState.records : records;
  const apply = createFlightSnapshotRenderer({
    flightState,
    records: used,
    placement,
    militaryRegistry: stub({ isMilitaryIcao: () => false }),
    groundFloor,
    meshFloor: stub(),
    rendering: parts.rendering,
    tracking: stub({
      _militaryLayerSuppresses: () => false,
      _appendTrailFix: (position, epochMs, options) =>
        appended.push({ position, epochMs, options }),
      ...tracking,
    }),
    motion: parts.motion,
    icons: parts.icons,
    enrichment: stub(),
    queries: stub({ _likelyLanded: () => false }),
  });
  return {
    flightState,
    history,
    appended,
    contexts,
    motion: parts.motion,
    poll(nextMeta, epochMs) {
      meta = nextMeta;
      fixEpochMs = epochMs;
      apply({ records: [{ id: ICAO }], complete: true }, null);
    },
    /** One snapshot of feed rows at `observedAtMs`, through `used`. */
    snapshot(rows, observedAtMs) {
      apply({ records: rows, complete: true, observedAtMs }, null);
    },
  };
}

const lightAircraft = (velocity, track) => ({
  rawLat: 38.1436,
  rawLon: -122.5561,
  renderAltitudeM: 10,
  altitude: 40,
  velocity,
  true_track: track,
  onGround: false,
  wasAirborne: true,
  klass: 'light',
});

test('a low contact whose position repeats while its speed changes is not moved and adds nothing to the trail', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const h = harness({ ground: () => -30 });
  h.poll(lightAircraft(36.4, 63), t0);
  const first = h.history[0].position;
  for (const [i, velocity] of [30, 22, 14, 9].entries()) {
    t.mock.timers.tick(10 * SEC);
    h.poll(lightAircraft(velocity, 63 + i * 20), t0);
  }
  assert.equal(h.history.length, 1, 'a synthetic fix moved a holding contact');
  assert.equal(h.history[0].position, first);
  assert.equal(h.appended.length, 1, 'only the real report joins the trail');
});

test('a cruising contact whose position repeats coasts no further than the stale cap, and the synthetic fix is not a report', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const h = harness({});
  const cruise = (velocity, track) => ({
    rawLat: 36,
    rawLon: -115,
    renderAltitudeM: 9_000,
    altitude: 9_000,
    velocity,
    true_track: track,
    onGround: false,
    wasAirborne: true,
    klass: 'jet',
  });
  h.poll(cruise(220, 90), t0);
  const report = h.history[0].position;
  t.mock.timers.tick(300 * SEC);
  h.poll(cruise(200, 100), t0);
  assert.equal(h.history.length, 2);
  const moved = Cesium.Cartesian3.distance(report, h.history[1].position);
  assert.ok(
    moved <= 220 * 300 + 1,
    `the synthetic fix coasted ${moved.toFixed(0)} m`,
  );
  assert.equal(h.appended.length, 1, 'the synthetic fix joined the trail');
});

test('a report drawn at an invented height says so on its history fix', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const h = harness({});
  h.poll({ ...lightAircraft(60, 90), renderAltitudeInvented: true }, t0);
  h.poll({ ...lightAircraft(60, 90), rawLon: -122.55 }, t0 + 10 * SEC);
  assert.equal(h.history[0].inventedHeight, true);
  assert.equal(h.history[1].inventedHeight, false);
});

test('with the ground unknown, a low barometric altitude alone does not hold a contact', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const h = harness({});
  h.poll(lightAircraft(36.4, 63), t0);
  t.mock.timers.tick(10 * SEC);
  h.poll(lightAircraft(30, 80), t0);
  // It coasts under the stale cap instead.
  assert.equal(h.history.length, 2);
  assert.equal(h.history[0].staleHolds, false);
  assert.equal(h.appended.length, 1);
});

test('a confirmed position jump lifts the pen in the tracked trail', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const h = harness({});
  h.poll(lightAircraft(36.4, 63), t0);
  h.poll({ ...lightAircraft(36.4, 63), positionJumped: true }, t0 + 30 * SEC);
  assert.deepEqual(
    h.appended.map((entry) => entry.options.breakBefore),
    [false, true],
  );
});

test('records are told whether the layer follows the clock', () => {
  const h = harness({});
  h.poll(lightAircraft(36.4, 63), Date.UTC(2026, 10, 9, 20, 0));
  assert.equal(h.contexts.at(-1).followsClock, false);
  h.flightState.timeline = { active: () => true };
  h.poll(lightAircraft(36.4, 63), Date.UTC(2026, 10, 9, 20, 0, 30));
  assert.equal(h.contexts.at(-1).followsClock, true);
});

const heldRow = (lon, ms, speedMps, courseDeg) => ({
  id: ICAO,
  reference: ICAO,
  callsign: 'TEST1',
  latitude: 45,
  longitude: lon,
  baroAltitudeM: 10_000,
  ellipsoidAltitudeM: null,
  onGround: false,
  speedMps,
  courseDeg,
  positionTimeMs: ms,
});

/** Where the contact is drawn at display time `ms`. */
const drawnAt = (h, ms) =>
  h.motion._deadReckon(
    ICAO,
    undefined,
    Cesium.JulianDate.fromDate(new Date(ms)),
  );

const lonOf = (position) =>
  Cesium.Math.toDegrees(Cesium.Cartographic.fromCartesian(position).longitude);

/**
 * Two runs of the same contact on a mocked clock: the second snapshot of
 * `held` carries an impossible jump, that of `missed` re-sends its last fix
 * as a feed that missed an update does. `before` snapshots run first in both.
 */
function heldAndMissed(t, t0, before) {
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const runs = {};
  for (const name of ['held', 'missed']) {
    t.mock.timers.setTime(t0);
    const h = harness({ realRecords: true });
    h.flightState.now = () => Date.now();
    for (const [rows, sec] of before) {
      t.mock.timers.setTime(t0 + sec * SEC);
      h.snapshot(rows, t0 + sec * SEC);
    }
    runs[name] = h;
  }
  return runs;
}

test('a held position jump is drawn as a missed poll: it coasts on its accepted course, never toward the held fix, and adds no history', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  const { held, missed } = heldAndMissed(t, t0, [
    [[heldRow(-30, t0, 250, 90)], 0],
  ]);
  t.mock.timers.setTime(t0 + 30 * SEC);
  // 90° of longitude off in 30 s, turned round and slowed: held back.
  held.snapshot([heldRow(60, t0 + 30 * SEC, 120, 270)], t0 + 30 * SEC);
  missed.snapshot([heldRow(-30, t0, 250, 90)], t0 + 30 * SEC);
  const info = held.flightState.records.data.get(ICAO);
  assert.ok(info.positionCandidate, 'the jump is held');
  assert.equal(info.velocity, 250);
  assert.equal(info.true_track, 90);
  assert.equal(held.history.length, 1, 'a held report adds no history');
  assert.equal(held.appended.length, 1, 'nor a trail point');
  let lastLon = -Infinity;
  for (const sec of [0, 10, 30, 60, 120, 240]) {
    const at = t0 + sec * SEC;
    const drawn = drawnAt(held, at);
    const off = Cesium.Cartesian3.distance(drawn, drawnAt(missed, at));
    assert.ok(off < 1, `${sec} s: ${off.toFixed(0)} m off a missed poll`);
    const lon = lonOf(drawn);
    assert.ok(lon >= lastLon, `${sec} s: never back`);
    assert.ok(lon < -25, `${sec} s: never toward the held fix`);
    if (sec === 240) assert.ok(lon > -29.9, 'it moved on');
    lastLon = lon;
    const regime = held.motion._motionRegime(
      held.history,
      info,
      Cesium.JulianDate.fromDate(new Date(at)),
    );
    if (regime.kind === 'fix') assert.equal(regime.heading, 90);
  }
});

test('a held contact with a synthetic fix already in its history coasts on from it as a missed poll would', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  const { held, missed } = heldAndMissed(t, t0, [
    [[heldRow(-30, t0, 250, 90)], 0],
    // The same fix re-sent with a new course and speed: a synthetic fix.
    [[heldRow(-30, t0, 230, 100)], 30],
  ]);
  assert.equal(held.history.length, 2);
  t.mock.timers.setTime(t0 + 60 * SEC);
  held.snapshot([heldRow(60, t0 + 60 * SEC, 120, 270)], t0 + 60 * SEC);
  missed.snapshot([heldRow(-30, t0, 230, 100)], t0 + 60 * SEC);
  assert.ok(held.flightState.records.data.get(ICAO).positionCandidate);
  assert.equal(held.history.length, 2, 'the held report adds nothing');
  for (const sec of [10, 45, 90, 240]) {
    const at = t0 + sec * SEC;
    const off = Cesium.Cartesian3.distance(
      drawnAt(held, at),
      drawnAt(missed, at),
    );
    assert.ok(off < 1, `${sec} s: ${off.toFixed(0)} m off a missed poll`);
  }
});

test('released by a fix on from its accepted one, a held contact goes on from where it was drawn, without a jump', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  const { held } = heldAndMissed(t, t0, [[[heldRow(-30, t0, 250, 90)], 0]]);
  t.mock.timers.setTime(t0 + 30 * SEC);
  held.snapshot([heldRow(60, t0 + 30 * SEC, 120, 270)], t0 + 30 * SEC);
  // Where it is drawn at a display time, just before the release.
  const atMs = t0 + 50 * SEC;
  const before = drawnAt(held, atMs);
  // The real fix 60 s after the first, where 250 m/s east has it.
  const lon = -30 + (250 * 60) / (111_195 * Math.cos((45 * Math.PI) / 180));
  t.mock.timers.setTime(t0 + 60 * SEC);
  held.snapshot([heldRow(lon, t0 + 60 * SEC, 250, 90)], t0 + 60 * SEC);
  const info = held.flightState.records.data.get(ICAO);
  assert.equal(info.positionCandidate, null, 'released');
  assert.equal(held.history.length, 2);
  const after = drawnAt(held, atMs);
  const step = Cesium.Cartesian3.distance(before, after);
  assert.ok(step < 100, `released with a ${step.toFixed(0)} m step`);
});

test('the placement callback is told the accepted fix again while a jump is held, never the held one', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const observed = [];
  const h = harness({
    realRecords: true,
    placement: {
      observe: (id, fix) => observed.push(fix),
      place: () => null,
      forget() {},
    },
  });
  h.flightState.now = () => Date.now();
  h.snapshot([heldRow(-30, t0, 250, 90)], t0);
  t.mock.timers.setTime(t0 + 30 * SEC);
  h.snapshot([heldRow(60, t0 + 30 * SEC, 120, 270)], t0 + 30 * SEC);
  assert.equal(observed.length, 2);
  const [first, again] = observed;
  assert.deepEqual(
    [again.timeMs, again.lat, again.lon, again.speedMps, again.courseDeg],
    [first.timeMs, first.lat, first.lon, first.speedMps, first.courseDeg],
  );
});

test("a poll puts the tracked history in its floor batch, samples it with the history's reports, then re-floors it", () => {
  const steps = [];
  const trailPoint = { lat: 38.2, lon: -122.6 };
  const coldPoint = { lat: 38.3, lon: -122.6 };
  const onMissed = () => {};
  const onRefused = () => {};
  const h = harness({
    floor: { warmGroundFloor: (points) => steps.push(['warm', points]) },
    rendering: {
      _sampleMeshFloor: (points, viewerLat, viewerLon, reports) =>
        steps.push(['sample', points, reports]),
    },
    tracking: {
      _floorBatch: (points) => ({
        warm: [...points, coldPoint],
        mesh: [trailPoint, ...points],
        onMissed,
        onRefused,
      }),
      _refloorTrail: (...given) => steps.push(['refloor', given]),
    },
  });
  h.poll(lightAircraft(36.4, 63), Date.UTC(2026, 10, 9, 20, 0));
  assert.deepEqual(
    steps.map(([step]) => step),
    ['warm', 'sample', 'refloor'],
  );
  assert.ok(steps[0][1].includes(coldPoint));
  assert.equal(steps[1][1][0], trailPoint);
  assert.equal(steps[1][2].onMissed, onMissed);
  assert.equal(steps[1][2].onRefused, onRefused);
  assert.deepEqual(steps[2][1], []);
});

test('a simulated contact a snapshot leaves out goes at once, its follow released, though it is tracked', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const cleared = [];
  const absences = [];
  const h = harness({
    tracking: {
      _clearTracking: (...args) => {
        cleared.push(args);
        h.flightState._trackedIcao = null;
      },
    },
    records: { absence: (id) => (absences.push(id), 'retain') },
  });
  h.poll({ ...lightAircraft(40, 90), simulated: true }, t0);
  assert.equal(h.flightState._trackedIcao, ICAO, 'followed');
  assert.equal(h.flightState._simulatedIds.has(ICAO), true);
  // The next snapshot leaves it out: no grace, no retention, no stale hold.
  t.mock.timers.tick(10 * SEC);
  h.snapshot([], t0 + 10 * SEC);
  assert.equal(h.flightState._icons.has(ICAO), false);
  assert.equal(h.flightState._icons.count, 0, 'out of the drawn count');
  assert.deepEqual(absences, [], 'never judged by the grace rules');
  assert.deepEqual(cleared, [[false, { evicted: true }]]);
});

test('a real contact a snapshot leaves out keeps its grace', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const absences = [];
  const h = harness({
    records: { absence: (id) => (absences.push(id), 'retain') },
  });
  h.poll(lightAircraft(40, 90), t0);
  t.mock.timers.tick(10 * SEC);
  h.snapshot([], t0 + 10 * SEC);
  assert.deepEqual(absences, [ICAO]);
  assert.equal(h.flightState._icons.has(ICAO), true);
});

test('a contact whose own model key changes, its type the same, has its model synced again', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const synced = [];
  const h = harness({
    rendering: { _syncModelToClass: (id) => synced.push(id) },
    previousMeta: true,
  });
  h.poll({ ...lightAircraft(40, 90), model: 'glider9' }, t0);
  t.mock.timers.tick(10 * SEC);
  h.poll({ ...lightAircraft(40, 90), model: 'glider9' }, t0 + 10 * SEC);
  assert.deepEqual(synced, [], 'the same model: nothing to sync');
  t.mock.timers.tick(10 * SEC);
  h.poll({ ...lightAircraft(40, 90), model: 'kite2' }, t0 + 20 * SEC);
  assert.deepEqual(synced, [ICAO]);
});
