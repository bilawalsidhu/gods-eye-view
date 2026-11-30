import test from 'node:test';
import assert from 'node:assert/strict';
import { FlightRecords } from './records.js';
import { MilitaryFlightRecords } from '../military/records.js';
import {
  openSkySnapshot,
  readsbSnapshot,
} from '../../sources/live/aircraft.js';
import { feedJudgement } from '../../data/positionPlausibility.js';

// A feed that judges positions itself by the same rule says which fix it holds
// back (the record stands at its accepted position) and which jump it
// confirmed. The layer takes its word: a page that opens mid-hold, or misses
// the snapshot the hold began in, holds and releases on the feed's snapshots.

const SEC = 1000;
const T = 1795988955 * SEC;
const view = () => ({
  viewerLatDeg: null,
  viewerLonDeg: null,
  trackedId: null,
  floorWarmPoints: [],
});
const flights = () =>
  new FlightRecords({
    geoidHeight: () => 0,
    cachedGroundFloor: () => null,
    floorAltitudeM: (altitude) => altitude,
    fleetModels: () => null,
  });
const ACCEPTED = { lat: 52.488, lon: 4.555 };
const HELD = { lat: 50.95, lon: 5.825 };

/** A state vector of 4cad3d at `lat`, `lon`, its position reported at `fixMs`. */
const vector = (lat, lon, fixMs) => [
  '4cad3d',
  'KLM1234 ',
  'Netherlands',
  fixMs / 1000,
  fixMs / 1000,
  lon,
  lat,
  10972.8,
  false,
  222,
  225,
  0,
  null,
  null,
  null,
  false,
  0,
  0,
];

/** One state-vector snapshot at `ms` through the layer's records. */
function poll(store, ms, states, hints = {}) {
  const { records } = openSkySnapshot({ time: ms / 1000, states, ...hints });
  store.beginSnapshot(ms, records);
  return records.map((record) => store.receive(record, view()));
}

const heldHint = (atMs, sinceMs) => ({
  heldByIcao: { '4cad3d': { ...HELD, atMs, sinceMs } },
});

test('a fix the feed holds is held, as the layer holds one itself, with no missed-update mark', () => {
  const store = flights();
  poll(store, T, [vector(ACCEPTED.lat, ACCEPTED.lon, T)]);
  const [held] = poll(
    store,
    T + 62 * SEC,
    [vector(ACCEPTED.lat, ACCEPTED.lon, T)],
    heldHint(T + 62 * SEC, T + 62 * SEC),
  );
  assert.equal(held.meta.rawLat, ACCEPTED.lat);
  assert.equal(held.meta.positionUnconfirmed, true);
  assert.deepEqual(held.meta.positionCandidate, {
    ...HELD,
    ms: T + 62 * SEC,
    heldSinceMs: T + 62 * SEC,
  });
  assert.equal(held.fixEpochMs, T, 'history and trail hold');
  // The feed drops it: the next fix follows on from the accepted position.
  const [next] = poll(store, T + 90 * SEC, [vector(52.428, 4.4, T + 90 * SEC)]);
  assert.equal(next.meta.rawLat, 52.428);
  assert.equal(next.meta.positionCandidate, null);
  assert.equal(next.meta.positionJumped, false);
});

test('a layer opened while the feed holds a fix starts at the accepted position', () => {
  const store = flights();
  const [first] = poll(
    store,
    T + 62 * SEC,
    [vector(ACCEPTED.lat, ACCEPTED.lon, T)],
    heldHint(T + 62 * SEC, T + 62 * SEC),
  );
  assert.equal(first.meta.rawLat, ACCEPTED.lat);
  assert.equal(first.meta.positionUnconfirmed, true);
  assert.equal(first.meta.velocity, 222, 'its own speed: no record before');
  assert.equal(first.meta.true_track, 225);
  // The feed confirms the jump: taken at once, the trail breaks there.
  const [moved] = poll(
    store,
    T + 90 * SEC,
    [vector(50.962, 5.79, T + 90 * SEC)],
    {
      jumpedByIcao: ['4CAD3D'],
    },
  );
  assert.equal(moved.meta.rawLat, 50.962);
  assert.equal(moved.meta.positionCandidate, null);
  assert.equal(moved.meta.positionJumped, true);
});

test('a layer that missed the snapshot a hold began in releases it when the feed does', () => {
  // A relocation re-sent with one fix time: held from T + 30 s, believed at T + 150 s.
  const store = flights();
  poll(store, T, [vector(ACCEPTED.lat, ACCEPTED.lon, T)]);
  // Missed T + 30 s; the feed's hold began then.
  for (const s of [60, 90, 120]) {
    const [held] = poll(
      store,
      T + s * SEC,
      [vector(ACCEPTED.lat, ACCEPTED.lon, T)],
      heldHint(T + 30 * SEC, T + 30 * SEC),
    );
    assert.equal(held.meta.rawLat, ACCEPTED.lat, `${s} s`);
    assert.equal(held.meta.positionCandidate.heldSinceMs, T + 30 * SEC);
  }
  const [moved] = poll(
    store,
    T + 150 * SEC,
    [vector(HELD.lat, HELD.lon, T + 30 * SEC)],
    { jumpedByIcao: ['4cad3d'] },
  );
  assert.equal(
    moved.meta.rawLat,
    HELD.lat,
    'released with the feed, not held again',
  );
  assert.equal(moved.meta.positionJumped, true);
});

test('without hints the layer judges fixes as before', () => {
  const store = flights();
  poll(store, T, [vector(ACCEPTED.lat, ACCEPTED.lon, T)]);
  const [held] = poll(store, T + 62 * SEC, [
    vector(HELD.lat, HELD.lon, T + 62 * SEC),
  ]);
  assert.equal(held.meta.rawLat, ACCEPTED.lat, 'its own hold');
  assert.equal(held.meta.positionCandidate.lat, HELD.lat);
  assert.equal(feedJudgement({ lat: 1, lon: 2, ms: 3 }), null);
  assert.equal(
    feedJudgement(
      { lat: 1, lon: 2, ms: 3 },
      { held: { lat: 91, lon: 2, atMs: 3 } },
    ),
    null,
  );
});

test('following the clock, a feed hint is not read', () => {
  const store = flights();
  const clock = { ...view(), followsClock: true };
  const { records } = openSkySnapshot({
    time: T / 1000,
    states: [vector(ACCEPTED.lat, ACCEPTED.lon, T)],
    ...heldHint(T, T),
  });
  store.beginSnapshot(T, []);
  const result = store.receive(records[0], clock);
  assert.equal(result.meta.positionCandidate, null);
  assert.equal(result.meta.positionUnconfirmed, false);
});

test('the hints reach the records by ICAO address, and malformed ones are ignored', () => {
  const states = [
    vector(ACCEPTED.lat, ACCEPTED.lon, T),
    ['abc123', ...vector(1, 2, T).slice(1)],
    ['def456', ...vector(1, 2, T).slice(1)],
  ];
  const { records } = openSkySnapshot({
    time: T / 1000,
    states,
    heldByIcao: {
      '4cad3d': { ...HELD, atMs: T, sinceMs: T - SEC },
      abc123: { lat: 'x', lon: 2, atMs: T },
    },
    jumpedByIcao: ['def456'],
  });
  assert.deepEqual(records[0].feedHeld, { ...HELD, atMs: T, sinceMs: T - SEC });
  assert.equal('feedHeld' in records[1], false);
  assert.equal('feedJumped' in records[1], false);
  assert.equal(records[2].feedJumped, true);
  const rows = readsbSnapshot(
    {
      ac: [
        {
          hex: 'aaa001',
          lat: 39,
          lon: -77,
          held: { lat: 40, lon: -76, atMs: T },
        },
        { hex: 'aaa002', lat: 39, lon: -77, jumped: true },
        { hex: 'aaa003', lat: 39, lon: -77 },
      ],
    },
    { observedAtMs: T },
  ).records;
  assert.deepEqual(rows[0].feedHeld, {
    lat: 40,
    lon: -76,
    atMs: T,
    sinceMs: T,
  });
  assert.equal(rows[1].feedJumped, true);
  assert.equal('feedHeld' in rows[2] || 'feedJumped' in rows[2], false);
});

test('military: a row the feed holds is held, and a confirmed jump is taken at once', () => {
  const store = new MilitaryFlightRecords({
    geoidHeight: () => 0,
    cachedGroundFloor: () => null,
    floorAltitudeM: (height) => height,
  });
  const row = (lat, lon, seenPos, fields = {}) => ({
    hex: 'aaa001',
    flight: 'RCH123',
    lat,
    lon,
    alt_baro: 30000,
    gs: 450,
    track: 90,
    seen_pos: seenPos,
    ...fields,
  });
  const poll = (ms, rows) => {
    const { records } = readsbSnapshot({ ac: rows }, { observedAtMs: ms });
    store.beginSnapshot(ms, records);
    return records.map((record) =>
      store.receive(record, {
        observedAtMs: ms,
        floorWarmPoints: [],
        modelOwnsVisual: false,
      }),
    );
  };
  // A layer opened mid-hold.
  const [held] = poll(T + 60 * SEC, [
    row(ACCEPTED.lat, ACCEPTED.lon, 60, {
      held: { ...HELD, atMs: T + 60 * SEC, sinceMs: T + 60 * SEC },
    }),
  ]);
  assert.equal(held.meta.rawLat, ACCEPTED.lat);
  assert.equal(held.meta.positionUnconfirmed, true);
  assert.equal(held.meta.positionCandidate.lat, HELD.lat);
  assert.equal(held.meta.speedMps, 450 * 0.514444);
  const [moved] = poll(T + 90 * SEC, [row(50.962, 5.79, 0, { jumped: true })]);
  assert.equal(moved.meta.rawLat, 50.962);
  assert.equal(moved.meta.positionCandidate, null);
  assert.equal(moved.meta.positionJumped, true);
});

test('a fix the feed holds takes the feed accepted report kinematics, not an older record', () => {
  const store = flights();
  const moving = (lat, lon, fixMs, speed, track) => {
    const row = vector(lat, lon, fixMs);
    row[9] = speed;
    row[10] = track;
    return row;
  };
  poll(store, T, [moving(52.0, 4.0, T, 200, 90)]);
  // Missed the snapshot of the feed's newer accepted report; it now holds a fix.
  const [held] = poll(
    store,
    T + 120 * SEC,
    [moving(51.9, 4.1, T + 60 * SEC, 250, 180)],
    heldHint(T + 120 * SEC, T + 120 * SEC),
  );
  assert.equal(held.meta.rawLat, 51.9);
  assert.equal(held.meta.positionUnconfirmed, true);
  assert.equal(held.meta.velocity, 250);
  assert.equal(held.meta.true_track, 180);
});

test('a confirmed jump stays confirmed on every snapshot of that fix', () => {
  // A layer that missed the hold and the confirmation sees the moved fix first
  // on a later snapshot of it, which still says it was confirmed.
  const store = flights();
  poll(store, T, [vector(ACCEPTED.lat, ACCEPTED.lon, T)]);
  const jumped = { jumpedByIcao: ['4cad3d'] };
  const [moved] = poll(
    store,
    T + 150 * SEC,
    [vector(HELD.lat, HELD.lon, T + 90 * SEC)],
    jumped,
  );
  assert.equal(moved.meta.rawLat, HELD.lat, 'not held');
  assert.equal(moved.meta.positionJumped, true);
  const [again] = poll(
    store,
    T + 180 * SEC,
    [vector(HELD.lat, HELD.lon, T + 90 * SEC)],
    jumped,
  );
  assert.equal(again.meta.rawLat, HELD.lat);
  assert.equal(again.meta.positionCandidate, null);
  assert.equal(again.meta.positionJumped, false, 'the trail breaks once');
});

test('a held fix or hold start after the snapshot is no hint', () => {
  const day = 86_400 * SEC;
  const { records } = openSkySnapshot({
    time: T / 1000,
    states: [vector(ACCEPTED.lat, ACCEPTED.lon, T)],
    heldByIcao: { '4cad3d': { ...HELD, atMs: T, sinceMs: T + day } },
  });
  assert.equal('feedHeld' in records[0], false);
  const late = openSkySnapshot({
    time: T / 1000,
    states: [vector(ACCEPTED.lat, ACCEPTED.lon, T)],
    heldByIcao: { '4cad3d': { ...HELD, atMs: T + SEC } },
  });
  assert.equal('feedHeld' in late.records[0], false);
  const rows = readsbSnapshot(
    {
      ac: [
        {
          hex: 'aaa001',
          lat: 39,
          lon: -77,
          held: { lat: 40, lon: -76, atMs: T, sinceMs: T + day },
        },
      ],
    },
    { observedAtMs: T },
  ).records;
  assert.equal('feedHeld' in rows[0], false);
  assert.equal(
    feedJudgement(
      { lat: 1, lon: 2, ms: T },
      { held: { lat: 3, lon: 4, atMs: T, sinceMs: T + day }, nowMs: T },
    ),
    null,
  );
});

test('a confirmed jump re-sent with a jittered fix time breaks the trail once', () => {
  const store = flights();
  poll(store, T, [vector(ACCEPTED.lat, ACCEPTED.lon, T)]);
  const jumped = { jumpedByIcao: ['4cad3d'] };
  const [moved] = poll(
    store,
    T + 150 * SEC,
    [vector(HELD.lat, HELD.lon, T + 90 * SEC)],
    jumped,
  );
  assert.equal(moved.meta.positionJumped, true);
  for (const [s, jitter] of [
    [180, 100],
    [210, 300],
    [240, 100],
  ]) {
    const [again] = poll(
      store,
      T + s * SEC,
      [vector(HELD.lat, HELD.lon, T + 90 * SEC + jitter)],
      jumped,
    );
    assert.equal(again.meta.positionJumped, false, `${s} s`);
    assert.equal(again.meta.positionCandidate, null);
  }
});

test('military: a confirmed jump re-sent with a jittered fix time breaks the trail once', () => {
  const store = new MilitaryFlightRecords({
    geoidHeight: () => 0,
    cachedGroundFloor: () => null,
    floorAltitudeM: (height) => height,
  });
  const poll = (ms, seenPos) => {
    const rows = [
      {
        hex: 'aaa001',
        flight: 'RCH123',
        lat: 50.962,
        lon: 5.79,
        alt_baro: 30000,
        gs: 450,
        track: 90,
        seen_pos: seenPos,
        jumped: true,
      },
    ];
    const { records } = readsbSnapshot({ ac: rows }, { observedAtMs: ms });
    store.beginSnapshot(ms, records);
    return store.receive(records[0], {
      observedAtMs: ms,
      floorWarmPoints: [],
      modelOwnsVisual: false,
    });
  };
  assert.equal(poll(T, 0).meta.positionJumped, true);
  // The same fix 30 s later, its derived time 0.1 s off.
  assert.equal(poll(T + 30 * SEC, 29.9).meta.positionJumped, false);
  assert.equal(poll(T + 60 * SEC, 60.2).meta.positionJumped, false);
});
