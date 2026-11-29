import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createMilitarySnapshotRenderer } from './snapshotRenderer.js';
import { createMotion } from './motion.js';
import { createFlightState } from './state.js';

// A poll that repeats a contact's last position with new speed or course
// must not move it past where the stale rules allow, and never adds a
// report to the tracked trail.

const ICAO = '00a005';
const SEC = 1000;

/** Any property is a no-op function unless given. */
function stub(overrides = {}) {
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });
}

function harness({ ground = () => null, realRecords = false }) {
  const appended = [];
  const history = [];
  const iconIds = new Set();
  const groundFloor = stub({
    cachedGroundFloor: ground,
    floorAltitudeM: (altitude) => altitude,
    GROUND_FLOOR_LIFT_M: 0.5,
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
    rendering: stub({
      _modelOwnsVisual: () => false,
      _groundSampleExclusions: () => ({ sets: [] }),
    }),
    icons: stub({
      _iconIds: () => [...iconIds],
      _addIcon: (id) => iconIds.add(id),
      _forgetContact: (id) => iconIds.delete(id),
    }),
  };
  parts.motion = createMotion({ flightState, services, parts, layer: {} });
  let meta = null;
  let fixEpochMs = 0;
  const contexts = [];
  const records = stub({
    receive: (aircraft, context) => {
      contexts.push(context);
      flightState.records.data.set(ICAO, meta);
      return { prevMeta: meta, meta, groundFlipped: false, fixEpochMs };
    },
    absence: () => 'retain',
  });
  // Or the layer's own records, reconciling real feed rows.
  const used = realRecords ? flightState.records : records;
  const apply = createMilitarySnapshotRenderer({
    flightState,
    records: used,
    militaryRegistry: stub(),
    groundFloor,
    meshFloor: stub(),
    rendering: parts.rendering,
    tracking: stub({
      _militaryLayerSuppresses: () => false,
      _appendTrailFix: (position, epochMs, options) =>
        appended.push({ position, epochMs, options }),
    }),
    motion: parts.motion,
    icons: parts.icons,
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
  altitudeFt: 130,
  speedMps: velocity,
  track,
  onGround: false,
  wasAirborne: true,
  klass: 'light',
});

test('military: a low contact whose position repeats while its speed changes is not moved and adds nothing to the trail', (t) => {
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

test('military: a cruising contact whose position repeats coasts no further than the stale cap, and the synthetic fix is not a report', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const h = harness({});
  const cruise = (velocity, track) => ({
    rawLat: 36,
    rawLon: -115,
    renderAltitudeM: 9_000,
    altitudeFt: 29_500,
    speedMps: velocity,
    track,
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

test('military: a report drawn at an invented height says so on its history fix', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const h = harness({});
  h.poll({ ...lightAircraft(60, 90), renderAltitudeInvented: true }, t0);
  h.poll({ ...lightAircraft(60, 90), rawLon: -122.55 }, t0 + 10 * SEC);
  assert.equal(h.history[0].inventedHeight, true);
  assert.equal(h.history[1].inventedHeight, false);
});

test('military: with the ground unknown, a low barometric altitude alone does not hold a contact', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const h = harness({});
  h.poll(lightAircraft(36.4, 63), t0);
  t.mock.timers.tick(10 * SEC);
  h.poll(lightAircraft(30, 80), t0);
  assert.equal(h.history.length, 2);
  assert.equal(h.history[0].staleHolds, false);
  assert.equal(h.appended.length, 1);
});

test('military: a confirmed position jump lifts the pen in the tracked trail', (t) => {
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

test('military: records are told whether the layer follows the clock', () => {
  const h = harness({});
  h.poll(lightAircraft(36.4, 63), Date.UTC(2026, 10, 9, 20, 0));
  assert.equal(h.contexts.at(-1).followsClock, false);
  h.flightState.timeline = { active: () => true };
  h.poll(lightAircraft(36.4, 63), Date.UTC(2026, 10, 9, 20, 0, 30));
  assert.equal(h.contexts.at(-1).followsClock, true);
});

test('military: a held position jump keeps the accepted course, adds no history and does not coast past the accepted fix', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const h = harness({ realRecords: true });
  h.flightState.now = () => Date.now();
  const row = (lon, ms, speedMps, courseDeg) => ({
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
  h.snapshot([row(-30, t0, 250, 90)], t0);
  assert.equal(h.history.length, 1);
  const accepted = h.history[0].position;
  t.mock.timers.tick(30 * SEC);
  // 90° of longitude off in 30 s, turned round and slowed: held back.
  h.snapshot([row(60, t0 + 30 * SEC, 120, 270)], t0 + 30 * SEC);
  const info = h.flightState.records.data.get(ICAO);
  assert.ok(info.positionCandidate, 'the jump is held');
  assert.equal(info.speedMps, 250);
  assert.equal(info.track, 90);
  assert.equal(h.history.length, 1, 'a held report adds no history');
  assert.equal(h.appended.length, 1, 'nor a trail point');
  // Drawn up to the later of its report and where it was drawn when the
  // hold began, and held there, however far the display time runs.
  const stopMs = Math.max(t0, info.positionHoldDisplayMs);
  const stop = unheldAt(h, stopMs);
  for (const sec of [10, 60, 240]) {
    const at = Cesium.JulianDate.fromDate(new Date(stopMs + sec * SEC));
    const motion = h.motion._motionRegime(h.history, info, at);
    assert.equal(motion.kind, 'fix');
    assert.equal(motion.holdAtMs, stopMs, `${sec} s`);
    const off = Cesium.Cartesian3.distance(
      h.motion._deadReckon(ICAO, undefined, at),
      stop,
    );
    assert.ok(off < 1, `${sec} s past it, drawn ${off.toFixed(0)} m on`);
  }
  assert.ok(
    Cesium.Cartesian3.distance(stop, accepted) <=
      250 * ((stopMs - t0) / SEC) + 1,
    'never further than it had coasted',
  );
  // The next fix on from the accepted one moves it on as before.
  t.mock.timers.tick(30 * SEC);
  h.snapshot([row(-29.8, t0 + 60 * SEC, 250, 90)], t0 + 60 * SEC);
  assert.equal(h.flightState.records.data.get(ICAO).positionCandidate, null);
  assert.equal(h.history.length, 2);
  const coasting = h.motion._motionRegime(
    h.history,
    h.flightState.records.data.get(ICAO),
    Cesium.JulianDate.fromDate(new Date(t0 + 90 * SEC)),
  );
  assert.ok(coasting.maxDt > 0);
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

/** Where it would be drawn at `ms` were nothing held. */
function unheldAt(h, ms) {
  const info = h.flightState.records.data.get(ICAO);
  const candidate = info.positionCandidate;
  info.positionCandidate = null;
  try {
    return drawnAt(h, ms);
  } finally {
    info.positionCandidate = candidate;
  }
}

test('military: a jump held while it is drawn past its report on a synthetic fix stops where it is drawn: never back, never on', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const h = harness({ realRecords: true });
  h.flightState.now = () => Date.now();
  h.snapshot([heldRow(-30, t0, 250, 90)], t0);
  const accepted = h.history[0].position;
  // The same fix re-sent with a new course and speed: a synthetic fix.
  t.mock.timers.tick(30 * SEC);
  h.snapshot([heldRow(-30, t0, 230, 120)], t0 + 30 * SEC);
  assert.equal(h.history.length, 2, 'a synthetic fix after the report');
  // An impossible jump: held back.
  t.mock.timers.tick(30 * SEC);
  h.snapshot([heldRow(60, t0 + 60 * SEC, 250, 90)], t0 + 60 * SEC);
  const info = h.flightState.records.data.get(ICAO);
  assert.ok(info.positionCandidate, 'the jump is held');
  const startMs = info.positionHoldDisplayMs;
  assert.ok(startMs > t0, 'drawn past its report when the hold began');
  // Where it was drawn when the hold began, km past the accepted report.
  const stop = unheldAt(h, startMs);
  assert.ok(Cesium.Cartesian3.distance(stop, accepted) > 1000);
  for (const sec of [0, 10, 60, 240]) {
    const off = Cesium.Cartesian3.distance(
      drawnAt(h, startMs + sec * SEC),
      stop,
    );
    assert.ok(
      off < 1,
      `${sec} s into the hold, ${off.toFixed(0)} m from where it stopped`,
    );
  }
  // Released by a fix on from the accepted one: it moves on again.
  t.mock.timers.tick(30 * SEC);
  h.snapshot([heldRow(-29.7, t0 + 90 * SEC, 250, 90)], t0 + 90 * SEC);
  assert.equal(h.flightState.records.data.get(ICAO).positionCandidate, null);
  assert.equal(
    h.flightState.records.data.get(ICAO).positionHoldDisplayMs,
    null,
  );
  assert.ok(
    Cesium.Cartesian3.distance(
      drawnAt(h, startMs + 10 * SEC),
      drawnAt(h, startMs + 20 * SEC),
    ) > 100,
  );
});

test('military: a jump held before the contact has reached its report flies on to the report and stops there', (t) => {
  const t0 = Date.UTC(2026, 10, 9, 20, 0);
  t.mock.timers.enable({ apis: ['Date'], now: t0 });
  const h = harness({ realRecords: true });
  h.flightState.now = () => Date.now();
  h.snapshot([heldRow(-30, t0, 250, 90)], t0);
  t.mock.timers.tick(60 * SEC);
  // 60 s on at 250 m/s: 15 km east.
  h.snapshot([heldRow(-29.81, t0 + 60 * SEC, 250, 90)], t0 + 60 * SEC);
  const report = h.history.at(-1).position;
  // A second later, an impossible jump: drawn behind real time, it has not
  // reached that report yet.
  t.mock.timers.tick(1 * SEC);
  h.snapshot([heldRow(60, t0 + 61 * SEC, 250, 90)], t0 + 61 * SEC);
  const info = h.flightState.records.data.get(ICAO);
  assert.ok(info.positionCandidate, 'the jump is held');
  const startMs = info.positionHoldDisplayMs;
  assert.ok(startMs < t0 + 60 * SEC, 'not at its report when the hold began');
  // It flies on toward the report...
  const early = drawnAt(h, startMs);
  const later = drawnAt(h, (startMs + t0 + 60 * SEC) / 2);
  assert.ok(
    Cesium.Cartesian3.distance(early, report) >
      Cesium.Cartesian3.distance(later, report) + 100,
  );
  // ...and stops there.
  for (const sec of [0, 10, 60, 240]) {
    const off = Cesium.Cartesian3.distance(
      drawnAt(h, t0 + 60 * SEC + sec * SEC),
      report,
    );
    assert.ok(off < 1, `${sec} s past the report, ${off.toFixed(0)} m from it`);
  }
});
