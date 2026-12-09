import assert from 'node:assert/strict';
import test from 'node:test';
import { toCartographicRadians } from '../geo/ellipsoid.js';
import { mergeAircraftTimelineFixes } from './timelineHistory.js';
import {
  createTimelineRecords,
  fixesToFloor,
  floorTimelineFixes,
  RECORDS_PASS_MS,
  settleTimelineRecord,
  timelineStateAt,
  unsettleTimelineRecord,
} from './timelineRecord.js';

const FIELD_M = 600;
const fix = (s, altitudeM, onGround, speedMps) => ({
  atMs: s * 1000,
  lat: 36,
  lon: -115 - s * 0.001,
  altitudeM,
  onGround,
  speedMps,
});
/** An approach: in the air to 100 s, on the runway from 110 s. */
const LANDING = [
  fix(0, 1_600, false, 80),
  fix(50, 1_100, false, 76),
  fix(100, 620, false, 70),
  fix(110, FIELD_M, true, 60),
  fix(160, FIELD_M, true, 10),
];
const write = (record, at) => {
  if (at.baroM !== undefined) record.altitude = at.baroM;
  if (at.speedMps !== undefined) record.velocity = at.speedMps;
};

/** The layer's state with the aircraft's record as a snapshot taken after the
 *  landing has it, its fixes merged, shown at `atS`. */
function landed(atS, fixes = LANDING) {
  const record = {
    onGround: true,
    altitude: FIELD_M,
    velocity: 10,
    renderAltitudeM: FIELD_M,
  };
  const state = {
    atMs: atS * 1000,
    now: () => state.atMs,
    records: { data: new Map([['a', record]]) },
    _positionHistory: new Map([
      [
        'a',
        mergeAircraftTimelineFixes(
          [],
          { baroAltitudeM: FIELD_M, fixes },
          record,
          record.velocity,
          160_000,
          { geoidHeight: () => 0 },
        ),
      ],
    ]),
    _models: new Map(),
    _groundSnap: { forget: (id) => state.log.push(`forget ${id}`) },
    _trackedIcao: null,
    _trackedEntity: null,
    log: [],
  };
  return { state, record };
}

test('an aircraft whose snapshot has landed is in the air, at its own height and speed, while it is drawn there', () => {
  const { state, record } = landed(25);
  settleTimelineRecord(state, 'a', write);
  assert.equal(record.onGround, false);
  assert.ok(Math.abs(record.altitude - 1_350) < 1e-6);
  assert.ok(Math.abs(record.velocity - 78) < 1e-6);
  assert.ok(Math.abs(record.renderAltitudeM - 1_350) < 1);
});

test('it is on the ground once it has reached its first fix there, and in the air until then', () => {
  for (const [atS, onGround] of [
    [100, false],
    [109, false],
    [110, true],
    [130, true],
    [500, true],
  ]) {
    const { state, record } = landed(atS);
    settleTimelineRecord(state, 'a', write);
    assert.equal(record.onGround, onGround, `${atS} s`);
  }
});

test('on the ground its height stays the one the layer stands it at', () => {
  const { state, record } = landed(130);
  record.renderAltitudeM = 612;
  settleTimelineRecord(state, 'a', write);
  assert.equal(record.renderAltitudeM, 612);
});

test('a take-off is in the air from its last fix on the ground', () => {
  const history = landed(0, [
    fix(0, FIELD_M, true, 60),
    fix(10, 650, false, 80),
  ]).state._positionHistory.get('a');
  assert.equal(timelineStateAt(history, 0).onGround, true);
  assert.equal(timelineStateAt(history, 1).onGround, false);
});

test('fixes that do not say leave the record as it is, and so does a live history', () => {
  const { state, record } = landed(
    25,
    LANDING.map(({ atMs, lat, lon }) => ({ atMs, lat, lon })),
  );
  settleTimelineRecord(state, 'a', write);
  assert.equal(record.onGround, true);
  assert.equal(record.altitude, FIELD_M);
  assert.equal(timelineStateAt([{ epochMs: 0 }], 0), null);
  assert.equal(timelineStateAt(undefined, 0), null);
});

test('between snapshots the landing is shown as it happens: every second for all, each pass for the selected one and models', () => {
  for (const held of ['tracked', 'model', 'neither']) {
    const { state, record } = landed(105);
    settleTimelineRecord(state, 'a', write);
    if (held === 'tracked') state._trackedIcao = 'a';
    if (held === 'model') state._models.set('a', {});
    const records = createTimelineRecords({
      state,
      parts: {
        icons: {
          _applyIconPresentation: (id) => state.log.push(`look ${id}`),
          _planIcon: (id) => state.log.push(`plan ${id}`),
        },
        tracking: { _startTrail: (id) => state.log.push(`trail ${id}`) },
      },
      followsClock: () => true,
      write,
      noteGrounded: (id, on) => state.log.push(`ground ${id} ${on}`),
    });
    records.pass(0);
    assert.deepEqual(state.log, []);
    state.atMs = 111_000;
    records.pass(80);
    assert.equal(record.onGround, held !== 'neither', held);
    records.pass(RECORDS_PASS_MS);
    assert.equal(record.onGround, true);
    assert.deepEqual(state.log, [
      'forget a',
      'ground a true',
      'look a',
      'plan a',
    ]);
    // The clock moved back: it is in the air again.
    state.log.length = 0;
    state.atMs = 50_000;
    records.pass(2 * RECORDS_PASS_MS);
    assert.equal(record.onGround, false);
    assert.ok(
      Math.abs(
        record.renderAltitudeM -
          toCartographicRadians(state._positionHistory.get('a')[1].position)
            .height,
      ) < 1e-6,
    );
    assert.equal(state.log.includes('trail a'), held === 'tracked');
  }
});

test('live, records are left alone', () => {
  const { state, record } = landed(25);
  createTimelineRecords({
    state,
    parts: {},
    followsClock: () => false,
    write,
  }).pass(0);
  assert.equal(record.onGround, true);
});

test('a ground station or an airport vehicle stays on the ground whatever its fixes say', () => {
  for (const klass of ['station', 'vehicle']) {
    const { state, record } = landed(25);
    record.klass = klass;
    settleTimelineRecord(state, 'a', write);
    assert.equal(record.onGround, true, klass);
    assert.equal(record.renderAltitudeM, FIELD_M);
  }
});

test('the next snapshot is read over what the last one said, not over the time shown', () => {
  const { state, record } = landed(25);
  const said = { ...record };
  settleTimelineRecord(state, 'a', write);
  state.atMs = 40_000;
  settleTimelineRecord(state, 'a', write);
  assert.equal(unsettleTimelineRecord(state, 'a'), false, 'shown in the air');
  assert.deepEqual(record, { ...said, wasAirborne: true });
  assert.equal(unsettleTimelineRecord(state, 'b'), null);
});

/** A field 630 m up whose pressure that day reads 600 m: the last fixes in the
 *  air report themselves below it. */
const RUNWAY_M = 630;
const STANDS_M = 3;
const groundAt = (height) => {
  const warmed = [];
  return {
    warmed,
    cachedGroundFloor: () => height.m,
    floorAltitudeM: (altM, groundM, liftM) =>
      altM === null ? groundM + liftM : Math.max(altM, groundM + liftM),
    warmGroundFloor: (points) => warmed.push(...points),
  };
};
const heights = (history) =>
  history.map((e) => Math.round(toCartographicRadians(e.position).height));

test('a fix in the air whose pressure altitude is below the ground stands on it, and those above it stay', () => {
  const history = landed(90).state._positionHistory.get('a');
  assert.deepEqual(heights(history), [1_600, 1_100, 620, 600, 600]);
  const ground = groundAt({ m: RUNWAY_M });
  assert.equal(floorTimelineFixes(history, 90_000, ground, STANDS_M), true);
  // 160 s is past what is raised ahead of the time shown.
  assert.deepEqual(heights(history), [1_600, 1_100, 633, 633, 600]);
  assert.equal(floorTimelineFixes(history, 90_000, ground, STANDS_M), false);
});

test('ground not known yet is asked for once, and stands the fixes when it comes', () => {
  const history = landed(105).state._positionHistory.get('a');
  const height = { m: null };
  const ground = groundAt(height);
  assert.equal(floorTimelineFixes(history, 105_000, ground, STANDS_M), false);
  assert.equal(floorTimelineFixes(history, 105_000, ground, STANDS_M), false);
  assert.deepEqual(
    ground.warmed.map((e) => e.epochMs),
    [100_000, 110_000, 160_000],
  );
  height.m = RUNWAY_M;
  assert.equal(floorTimelineFixes(history, 105_000, ground, STANDS_M), true);
  assert.deepEqual(heights(history).slice(2), [633, 633, 633]);
  // Read lower, only the fixes it has not reached move: it never drops.
  height.m = RUNWAY_M - 5;
  assert.equal(floorTimelineFixes(history, 105_000, ground, STANDS_M), true);
  assert.deepEqual(heights(history).slice(2), [633, 633, 628]);
  // Read higher, all of them do: it is never left underground.
  height.m = RUNWAY_M + 5;
  assert.equal(floorTimelineFixes(history, 105_000, ground, STANDS_M), true);
  assert.deepEqual(heights(history).slice(2), [638, 638, 638]);
});

test('ground first read too low still raises the two fixes it is drawn between when read better', () => {
  const fixes = [fix(0, 620, false, 60), fix(10, 620, false, 60)];
  const history = landed(5, fixes).state._positionHistory.get('a');
  const height = { m: FIELD_M };
  const ground = groundAt(height);
  assert.equal(floorTimelineFixes(history, 5_000, ground, STANDS_M), false);
  height.m = RUNWAY_M;
  assert.equal(floorTimelineFixes(history, 5_000, ground, STANDS_M), true);
  assert.deepEqual(heights(history).slice(0, 2), [633, 633]);
});

test('both fixes it is drawn between are raised, however far apart', () => {
  const fixes = [fix(0, 600, false, 60), fix(120, 600, false, 60)];
  const history = landed(30, fixes).state._positionHistory.get('a');
  assert.equal(fixesToFloor(history, 30_000).length, 2);
  floorTimelineFixes(history, 30_000, groundAt({ m: RUNWAY_M }), STANDS_M);
  assert.deepEqual(heights(history).slice(0, 2), [633, 633]);
});

test('the ground is read for the fixes from the time shown to a minute on', () => {
  const history = landed(60).state._positionHistory.get('a');
  assert.deepEqual(
    fixesToFloor(history, 60_000).map((e) => e.epochMs),
    [50_000, 100_000, 110_000],
  );
});

test('the next snapshot over a raised landing leaves it and its trail on the ground', () => {
  const { state, record } = landed(105);
  state._trackedIcao = 'a';
  const merge = (fixes) =>
    mergeAircraftTimelineFixes(
      state._positionHistory.get('a'),
      { baroAltitudeM: FIELD_M, fixes },
      record,
      record.velocity,
      160_000,
      { geoidHeight: () => 0 },
    );
  state._trailFixes = state._positionHistory.get('a').map((entry) => ({
    timeMs: entry.epochMs,
    onGround: entry.onGround,
    position: { ...entry.position },
  }));
  const records = createTimelineRecords({
    state,
    parts: {
      rendering: { _standsAtM: () => STANDS_M },
      icons: { _planIcon() {} },
      tracking: { _refreshTrailDisplay: () => state.log.push('trail') },
    },
    followsClock: () => true,
    write,
    ground: groundAt({ m: RUNWAY_M }),
  });
  assert.equal(records.floors('a'), true);
  assert.equal(records.floors('b'), false);
  records.floor('a');
  assert.deepEqual(state.log, ['trail']);
  // In the air it is raised with the fix it is of; on the ground it has its own.
  assert.equal(heights(state._trailFixes)[2], 633);
  assert.equal(heights(state._trailFixes)[3], 600);
  // The seam, the newest fix held, is made again from the new run.
  const more = [...LANDING, fix(165, FIELD_M, true, 5)];
  state._positionHistory.set('a', merge(more));
  assert.equal(heights(state._positionHistory.get('a'))[4], 600);
  records.floor('a');
  assert.deepEqual(
    heights(state._positionHistory.get('a')).slice(2),
    [633, 633, 633, 633],
  );
});
