import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { bindRenderer } from '../render/rendererOf.js';
import { createStubRenderer } from '../render/stub/index.js';
import { createContactIcons } from './aircraftIconLayer.js';
import { createGroundFloor } from '../services/groundFloor.js';
import { liveFixesAfterTrail } from './timelineHistory.js';
import { createFlightState as flightsState } from '../layers/flights/state.js';
import { createIcons as flightsIcons } from '../layers/flights/icons.js';
import { createMotion as flightsMotion } from '../layers/flights/motion.js';
import { createTracking as flightsTracking } from '../layers/flights/tracking.js';
import { createFlightSnapshotRenderer } from '../layers/flights/snapshotRenderer.js';
import { createFlightState as militaryState } from '../layers/military/state.js';
import { createIcons as militaryIcons } from '../layers/military/icons.js';
import { createMotion as militaryMotion } from '../layers/military/motion.js';
import { createTracking as militaryTracking } from '../layers/military/tracking.js';
import { createMilitarySnapshotRenderer } from '../layers/military/snapshotRenderer.js';

// On a live feed, a record may carry its recent fixes (the shape a record at
// a time carries them in). The selected aircraft's trail then runs through
// each of them, the newest included, rather than only through one report a
// snapshot; the record's own report joins it only past them. An aircraft not
// selected keeps no trail of them, and a record without fixes adds its report
// as before.

const LAYERS = {
  flights: {
    createFlightState: flightsState,
    createIcons: flightsIcons,
    createMotion: flightsMotion,
    createTracking: flightsTracking,
    createSnapshotRenderer: createFlightSnapshotRenderer,
  },
  military: {
    createFlightState: militaryState,
    createIcons: militaryIcons,
    createMotion: militaryMotion,
    createTracking: militaryTracking,
    createSnapshotRenderer: createMilitarySnapshotRenderer,
  },
};

const ID = 'ae0101';
const T = Date.UTC(2026, 10, 8, 12, 0);
/** An inland field, well above the geoid. */
const FIELD = { lat: 35.04, lon: -106.61 };
const FIELD_M = 1_590;
/** The geoid height here. */
const GEOID_M = -22;
/** Any property is a no-op function unless given. */
function stub(overrides = {}) {
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });
}

/**
 * A layer's real records, motion, icons, tracking and snapshot renderer
 * following the clock, over the real floor service; the floor is cold until
 * `warm()`.
 */
function harness(kind) {
  const mod = LAYERS[kind];
  const terrain = { floorM: null };
  const groundFloor = createGroundFloor({
    terrain: {
      cachedRealEllipsoidalGround: () => terrain.floorM,
      async resolveEllipsoidalGround() {},
    },
  });
  const svc = {
    picking: stub(),
    sprites: stub(),
    labels: stub(),
    meshFloor: stub({ MAX_SAMPLE_DIST_KM: 15 }),
    context: stub(),
    render: stub(),
    recession: stub(),
    readout: stub(),
    camera: stub(),
    aircraftPresentation: stub({
      isTr3b: () => false,
      tr3bTypeLabel: (id, label) => label,
      tr3bConvertedIds: new Set(),
    }),
    focus: stub({
      focusPassIsNeeded: () => false,
      nearFarScalarValueAtDistance: () => 1,
    }),
    militaryRegistry: stub({
      isMilitaryIcao: () => false,
      isMilitaryLayerActive: () => false,
    }),
    groundSnap: { createGroundSnap: () => stub() },
    trails: {
      createTrail: () => stub({ setSegments() {}, setHead() {} }),
    },
    geoid: {
      ensureGeoidReady: async () => {},
      geoidHeight: () => GEOID_M,
    },
    groundFloor,
  };
  const flightState = mod.createFlightState({
    services: svc,
    source: { label: 'Fixture aircraft' },
  });
  const clock = { nowMs: T };
  flightState.now = () => clock.nowMs;
  flightState.timeline = { active: () => false };
  const viewer = {};
  bindRenderer(viewer, createStubRenderer());
  flightState._viewer = viewer;
  flightState._icons = createContactIcons();
  const parts = {
    rendering: stub({
      _modelOwnsVisual: () => false,
      _modelSpec: () => ({}),
      _iconKind: () => 'jet',
      _fleetBillboardScale: () => 1,
      _fleetBillboardColor: () => [1, 1, 1, 1],
      _modelRegimeActive: () => false,
      _groundSampleExclusions: () => ({ sets: [] }),
    }),
    queries: stub({
      _contactLabel: (id, info) => info?.callsign || id,
      _likelyLanded: () => false,
    }),
  };
  parts.icons = mod.createIcons({ flightState, services: svc, parts });
  parts.motion = mod.createMotion({
    flightState,
    services: svc,
    parts,
    layer: {},
  });
  parts.tracking = mod.createTracking({
    flightState,
    services: svc,
    parts,
    layer: {},
  });
  const tracking = new Proxy(parts.tracking, {
    get: (target, key) =>
      key === '_militaryLayerSuppresses'
        ? () => false
        : key in target
          ? target[key]
          : () => undefined,
  });
  const apply = mod.createSnapshotRenderer({
    flightState,
    records: flightState.records,
    militaryRegistry: svc.militaryRegistry,
    groundFloor,
    rendering: parts.rendering,
    tracking,
    motion: parts.motion,
    icons: parts.icons,
    enrichment: stub(),
    queries: parts.queries,
  });
  return {
    flightState,
    clock,
    /** A poll at T + `afterMs` that no longer has the aircraft. */
    emptyPoll(afterMs) {
      apply({
        observedAtMs: T + afterMs,
        atMs: T + afterMs,
        complete: true,
        records: [],
      });
    },
    tracking: parts.tracking,
    parts,
    floorM: () => FIELD_M + groundFloor.GROUND_FLOOR_LIFT_M,
    warm: () => {
      terrain.floorM = FIELD_M;
    },
    /** One live snapshot at `atMs` of the aircraft, its record at
     *  `lon` and carrying `fixes` (none when undefined), with `extra`. */
    snapshot(atMs, lon, fixes, id = ID, extra = {}) {
      clock.nowMs = atMs;
      apply({
        observedAtMs: atMs,
        complete: true,
        records: [
          {
            id,
            reference: id,
            callsign: 'TEST1',
            latitude: FIELD.lat,
            longitude: lon,
            ellipsoidAltitudeM: null,
            baroAltitudeM: 3_000,
            onGround: false,
            speedMps: 60,
            courseDeg: 90,
            positionTimeMs: atMs,
            contactTimeMs: atMs,
            category: 3,
            ...(fixes ? { fixes } : {}),
            ...extra,
          },
        ],
      });
    },
  };
}

/** Fixes 5 s apart, east along the field, `from` to `to` (epoch ms). */
function fixesBetween(from, to) {
  const fixes = [];
  for (let atMs = from; atMs <= to; atMs += 5_000)
    fixes.push({
      atMs,
      lat: FIELD.lat,
      lon: lonAt(atMs),
      altitudeM: 3_000,
      onGround: false,
      courseDeg: 90,
    });
  return fixes;
}

/** Where the aircraft is east of the field at `atMs`. */
const lonAt = (atMs) => FIELD.lon + (atMs - T) * 1e-6;

const trailTimes = (h) => h.flightState._trailFixes.map((fix) => fix.timeMs);

for (const kind of Object.keys(LAYERS)) {
  test(`${kind}: the selected aircraft's trail runs through each fix its live record carries, the newest included`, () => {
    const h = harness(kind);
    h.snapshot(T, lonAt(T));
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    assert.deepEqual(trailTimes(h), [T]);
    // The next poll's report is 30 s on, its record carrying the fixes since
    // the last, 5 s apart, the newest 5 s past the report.
    h.snapshot(T + 30_000, lonAt(T + 30_000), fixesBetween(T, T + 35_000));
    assert.deepEqual(
      trailTimes(h),
      [0, 5, 10, 15, 20, 25, 30, 35].map((s) => T + s * 1_000),
    );
    // Each at its own place.
    h.flightState._trailFixes.forEach((fix) => {
      const at = Cesium.Cartographic.fromCartesian(fix.position);
      assert.ok(
        Math.abs(Cesium.Math.toDegrees(at.longitude) - lonAt(fix.timeMs)) <
          1e-9,
      );
    });
    // A poll whose fixes repeat the held ones adds only those past them; its
    // report, past them all, joins too.
    h.snapshot(
      T + 60_000,
      lonAt(T + 60_000),
      fixesBetween(T + 20_000, T + 50_000),
    );
    assert.deepEqual(
      trailTimes(h).slice(-5),
      [35, 40, 45, 50, 60].map((s) => T + s * 1_000),
    );
  });

  test(`${kind}: a live record without fixes adds its report as before, and an aircraft not selected keeps no trail of its fixes`, () => {
    const h = harness(kind);
    h.snapshot(T, lonAt(T));
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    h.snapshot(T + 30_000, lonAt(T + 30_000));
    assert.deepEqual(trailTimes(h), [T, T + 30_000]);
    h.snapshot(T + 60_000, 0, fixesBetween(T + 30_000, T + 60_000), 'ae0202');
    assert.deepEqual(trailTimes(h), [T, T + 30_000]);
  });
  test(`${kind}: a report no newer than the fixes the record carries stays off the trail, though the trail holds them all`, () => {
    const h = harness(kind);
    h.snapshot(T, lonAt(T));
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    h.snapshot(T + 30_000, lonAt(T + 30_000), fixesBetween(T, T + 35_000));
    // The next poll repeats the fixes held; its report, at T + 32 s, is
    // older than the newest of them.
    h.snapshot(T + 32_000, lonAt(T + 32_000), fixesBetween(T, T + 35_000));
    assert.deepEqual(
      trailTimes(h),
      [0, 5, 10, 15, 20, 25, 30, 35].map((s) => T + s * 1_000),
    );
  });

  test(`${kind}: a carried fix in the air is drawn at its altitude over the geoid, as a track read draws it, whatever the record's own height`, () => {
    const h = harness(kind);
    h.flightState.records.geoidReady = true;
    // The record's height is its own geometric altitude, 150 m over what its
    // barometric one and the geoid give.
    const extra = { ellipsoidAltitudeM: 3_000 + GEOID_M + 150 };
    h.snapshot(T, lonAt(T), undefined, ID, extra);
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    h.snapshot(
      T + 30_000,
      lonAt(T + 30_000),
      fixesBetween(T + 5_000, T + 35_000),
      ID,
      extra,
    );
    const carried = h.flightState._trailFixes.filter(
      (fix) => fix.timeMs > T && fix.timeMs <= T + 35_000,
    );
    assert.equal(carried.length, 7);
    for (const fix of carried) {
      const height = Cesium.Cartographic.fromCartesian(fix.position).height;
      assert.ok(
        Math.abs(height - (3_000 + GEOID_M)) < 1e-3,
        `${height} at ${(fix.timeMs - T) / 1000} s`,
      );
    }
  });
  test(`${kind}: a carried fix with no altitude the ${kind === 'military' ? 'trace' : 'track'} keeps breaks the line, as a track read does; one it keeps is drawn at it over the geoid`, () => {
    const h = harness(kind);
    h.flightState.records.geoidReady = true;
    h.snapshot(T, lonAt(T));
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    // In the air throughout: a fix with no altitude, then one at 0 m (a
    // flights track keeps only an altitude above zero, a military trace any).
    const fixes = fixesBetween(T + 5_000, T + 25_000);
    fixes[1].altitudeM = null;
    fixes[3].altitudeM = 0;
    h.snapshot(T + 25_000, lonAt(T + 25_000), fixes);
    const at = (s) =>
      h.flightState._trailFixes.find((fix) => fix.timeMs === T + s * 1_000);
    const none = at(10);
    assert.ok(none, 'kept, so the line breaks there');
    assert.equal(none.nullAltitude, true);
    assert.equal(none.position, null);
    const zero = at(20);
    if (kind === 'military') {
      assert.equal(zero.nullAltitude, false);
      const height = Cesium.Cartographic.fromCartesian(zero.position).height;
      assert.ok(Math.abs(height - GEOID_M) < 1e-3, `${height}`);
    } else {
      assert.equal(zero.nullAltitude, true);
      assert.equal(zero.position, null);
    }
    // Those with an altitude are drawn at it.
    const kept = at(5);
    assert.equal(kept.nullAltitude, false);
    assert.ok(
      Math.abs(
        Cesium.Cartographic.fromCartesian(kept.position).height -
          (3_000 + GEOID_M),
      ) < 1e-3,
    );
  });
  test(`${kind}: a take-off roll with no altitude rests on the floor next to the ground fixes, as the track's points do`, () => {
    const h = harness(kind);
    h.warm();
    h.flightState.records.geoidReady = true;
    h.snapshot(T, lonAt(T));
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    // On the runway, then rolling with no altitude, then climbing.
    const fixes = fixesBetween(T + 5_000, T + 40_000).map((fix, k) => ({
      ...fix,
      onGround: k < 3,
      altitudeM: k < 6 ? null : FIELD_M + 100 * (k - 5),
    }));
    h.snapshot(T + 40_000, lonAt(T + 40_000), fixes, ID, {
      baroAltitudeM: FIELD_M + 300,
    });
    const at = (s) =>
      h.flightState._trailFixes.find((fix) => fix.timeMs === T + s * 1_000);
    for (const s of [20, 25, 30]) {
      const fix = at(s);
      assert.equal(fix.nullAltitude, false, `the roll at ${s} s joins`);
      const height = Cesium.Cartographic.fromCartesian(fix.position).height;
      assert.ok(Math.abs(height - h.floorM()) < 1e-3, `${height} at ${s} s`);
    }
  });
  test(`${kind}: no-altitude fixes just after a low point the trail holds rest on the floor next to it, as the track's do`, () => {
    const h = harness(kind);
    h.warm();
    h.flightState.records.geoidReady = true;
    // Just off the runway: in the air, 50 m over the field.
    const low = { baroAltitudeM: FIELD_M + 50 };
    h.snapshot(T, lonAt(T), undefined, ID, low);
    h.flightState._trackedIcao = ID;
    h.tracking._startTrail(ID);
    assert.notEqual(h.flightState._trailFixes[0].position, null);
    // 10 s on, nearby fixes with no altitude.
    const fixes = fixesBetween(T + 10_000, T + 15_000).map((fix) => ({
      ...fix,
      altitudeM: null,
    }));
    h.snapshot(T + 15_000, lonAt(T + 15_000), fixes, ID, low);
    for (const s of [10, 15]) {
      const fix = h.flightState._trailFixes.find(
        (entry) => entry.timeMs === T + s * 1_000,
      );
      assert.equal(fix.nullAltitude, false, `joins at ${s} s`);
      const height = Cesium.Cartographic.fromCartesian(fix.position).height;
      assert.ok(Math.abs(height - h.floorM()) < 1e-3, `${height} at ${s} s`);
    }
  });
}

test('liveFixesAfterTrail: none without fixes; with them, those past the trail and how far they all reach', () => {
  const meta = { renderAltitudeM: 3_000, onGround: false };
  const observation = {
    baroAltitudeM: 3_000,
    fixes: fixesBetween(T, T + 20_000),
  };
  assert.deepEqual(
    liveFixesAfterTrail([], { baroAltitudeM: 3_000 }, meta, 60),
    { entries: [], throughMs: -Infinity },
  );
  const after = liveFixesAfterTrail(
    [{ timeMs: T + 10_000 }],
    observation,
    meta,
    60,
  );
  assert.deepEqual(
    after.entries.map((entry) => entry.epochMs),
    [T + 15_000, T + 20_000],
  );
  assert.equal(after.throughMs, T + 20_000);
  // All held: none to add, still reaching to the newest.
  const held = liveFixesAfterTrail(
    [{ timeMs: T + 20_000 }],
    observation,
    meta,
    60,
  );
  assert.deepEqual(held, { entries: [], throughMs: T + 20_000 });
});
