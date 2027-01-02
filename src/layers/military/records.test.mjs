import test from 'node:test';
import assert from 'node:assert/strict';
import { MilitaryFlightRecords } from './records.js';
const observation = (fields = {}) => ({
  id: 'aaa001',
  reference: 'aaa001',
  longitude: -77,
  latitude: 39,
  baroAltitudeM: 1000,
  ellipsoidAltitudeM: null,
  onGround: false,
  callsign: 'MIL1',
  typeCode: 'C17',
  speedMps: 100,
  courseDeg: 90,
  verticalRateMps: 1,
  positionTimeMs: 1700000000000,
  ...fields,
});
const context = (fields = {}) => ({
  observedAtMs: 1700000001000,
  floorWarmPoints: [],
  modelOwnsVisual: false,
  ...fields,
});
const store = () =>
  new MilitaryFlightRecords({
    geoidHeight: () => 40,
    cachedGroundFloor: () => 200,
    floorAltitudeM: (height, floor) => Math.max(height, floor + 1.5),
  });

test('military records preserve feet for aviation, metres for rendering and source epochs', () => {
  const records = store();
  records.geoidReady = true;
  const first = records.receive(observation(), context());
  assert.equal(first.meta.altitudeFt, 1000 / 0.3048);
  assert.equal(first.meta.renderAltitudeM, 1040);
  assert.equal(first.fixEpochMs, 1700000000000);
  const next = records.receive(
    observation({ callsign: '', typeCode: '', positionTimeMs: null }),
    context(),
  );
  assert.equal(next.meta.callsign, 'MIL1');
  assert.equal(next.meta.type, 'C17');
  assert.equal(next.fixEpochMs, 1700000001000);
  assert.equal(Object.hasOwn(next.meta, 'cullPosition'), false);
});

// A camera 2 km up, right over the contacts below (39, -77).
const nearCamera = { viewerLatDeg: 39, viewerLonDeg: -77, viewerHeightKm: 2 };

test('military ground records leave model-owned placement alone and warm the same floor cell', () => {
  const records = store();
  const owned = context({ modelOwnsVisual: true, ...nearCamera });
  const first = records.receive(
    observation({ onGround: true, baroAltitudeM: null }),
    owned,
  );
  assert.equal(first.meta.renderAltitudeM, 0);
  assert.deepEqual(owned.floorWarmPoints, [{ lat: 39, lon: -77 }]);
  const unowned = context(nearCamera);
  const second = records.receive(
    observation({ onGround: true, baroAltitudeM: null }),
    unowned,
  );
  assert.equal(second.meta.renderAltitudeM, 201.5);
  assert.deepEqual(unowned.floorWarmPoints, owned.floorWarmPoints);
});

test('a military contact that lands with no altitude sits on the ground, not at its last airborne height', () => {
  for (const [modelOwnsVisual, expected] of [
    [false, 201.5],
    [true, 0],
  ]) {
    const records = store();
    records.receive(
      observation({ baroAltitudeM: 1539 }),
      context({ modelOwnsVisual }),
    );
    // Every grounded report, not just the first after the landing.
    for (let poll = 0; poll < 3; poll += 1) {
      const landed = records.receive(
        observation({ onGround: true, baroAltitudeM: null, speedMps: 4.6 }),
        context({ modelOwnsVisual }),
      );
      assert.equal(landed.meta.renderAltitudeM, expected);
      // The aviation readout keeps the last reported altitude, as before.
      assert.equal(landed.meta.altitudeFt, 1539 / 0.3048);
      assert.equal(landed.meta.groundAltitudeM, null);
    }
  }
});

test('a grounded military contact holds a ground altitude it reported earlier', () => {
  const records = store();
  records.receive(
    observation({ onGround: true, baroAltitudeM: 320 }),
    context({ modelOwnsVisual: true }),
  );
  for (let poll = 0; poll < 2; poll += 1) {
    const next = records.receive(
      observation({ onGround: true, baroAltitudeM: null }),
      context({ modelOwnsVisual: true }),
    );
    assert.equal(next.meta.renderAltitudeM, 320);
    assert.equal(next.meta.groundAltitudeM, 320);
  }
  // Airborne again: that ground altitude is forgotten, so the next landing
  // without an altitude starts from the ground, not from it.
  records.receive(observation({ baroAltitudeM: 900 }), context());
  const relanded = records.receive(
    observation({ onGround: true, baroAltitudeM: null }),
    context({ modelOwnsVisual: true }),
  );
  assert.equal(relanded.meta.renderAltitudeM, 0);
});

test('military records keep bounded partial retention and release metadata only after removal admission', () => {
  const first = store();
  const second = store();
  const { meta } = first.receive(observation(), context());
  assert.equal(second.data.size, 0);
  assert.equal(
    first.absence('aaa001', { complete: false, likelyLanded: true }),
    'retain',
  );
  meta.observedReceiptMs = Date.now() - 300001;
  assert.equal(
    first.absence('aaa001', { complete: false, likelyLanded: false }),
    'stale',
  );
  assert.equal(
    first.absence('aaa001', { complete: true, likelyLanded: false }),
    'stale',
  );
  assert.equal(
    first.absence('aaa001', { complete: true, likelyLanded: false }),
    'remove',
  );
  assert.equal(first.data.get('aaa001'), meta);
  first.forget('aaa001');
  assert.equal(first.data.size, 0);
  assert.equal(first.geoidNCache.size, 0);
  assert.equal(first.missingPolls.size, 0);
  first.receive(observation(), context());
  assert.equal(
    first.absence('aaa001', { complete: true, likelyLanded: true }),
    'remove',
  );
});

test('a military contact an incomplete snapshot lacks is kept as long as a fast play says', () => {
  const records = store();
  const { meta } = records.receive(observation(), context());
  const absent = (afterMs, keepMissingMs) =>
    records.absence('aaa001', {
      complete: false,
      nowMs: meta.observedReceiptMs + afterMs,
      ...(keepMissingMs && { keepMissingMs }),
    });
  assert.equal(absent(360_000), 'stale', 'five minutes when not told');
  records.missingPolls.clear();
  assert.equal(absent(360_000, 540_000), 'retain');
  assert.equal(absent(720_000, 540_000), 'stale');
});

test('complete military snapshots age out vanished aircraft and retain position-less ones unless landed', () => {
  const records = store();
  for (const id of ['aaa001', 'aaa002', 'aaa003'])
    records.receive(observation({ id, reference: id }), context());
  // aaa001 and aaa003 are still listed without a position; aaa002 vanished.
  const absent = (id, likelyLanded = false) =>
    records.absence(id, {
      complete: true,
      retainIds: new Set(['aaa001', 'aaa003']),
      likelyLanded,
    });
  assert.deepEqual(
    [absent('aaa002'), absent('aaa002'), absent('aaa002')],
    ['stale', 'stale', 'remove'],
  );
  assert.equal(absent('aaa001'), 'retain');
  assert.equal(records.missingPolls.has('aaa001'), false);
  // A landed contact that lost its position takes the landed fast-cull.
  assert.equal(absent('aaa003', true), 'remove');
  // Position-less retention stays bounded like partial admission.
  records.data.get('aaa001').observedReceiptMs = Date.now() - 300001;
  assert.equal(absent('aaa001'), 'stale');
});

test('military emergency status follows the latest poll instead of sticking', () => {
  const records = store();
  const first = records.receive(
    observation({ squawk: '1234', emergency: 'minfuel' }),
    context(),
  );
  assert.equal(first.meta.squawk, '1234');
  assert.equal(first.meta.emergency.kind, 'minfuel');
  assert.equal(first.meta.emergency.severity, 'priority');
  const next = records.receive(
    observation({ squawk: '1234', emergency: 'none' }),
    context(),
  );
  assert.equal(next.meta.emergency, null);
});

test('military records hold the last track and speed when a poll omits them', () => {
  const records = store();
  records.receive(observation({ courseDeg: 270, speedMps: 200 }), context());
  const missing = records.receive(
    observation({ courseDeg: null, speedMps: null }),
    context(),
  );
  assert.equal(missing.meta.track, 270);
  assert.equal(missing.meta.speedMps, 200);
  const north = records.receive(
    observation({ courseDeg: 0, speedMps: 0 }),
    context(),
  );
  assert.equal(north.meta.track, 0);
  assert.equal(north.meta.speedMps, 0);
  const unseen = store().receive(
    observation({ courseDeg: undefined, speedMps: undefined }),
    context(),
  );
  assert.equal(unseen.meta.track, 0);
  assert.equal(unseen.meta.speedMps, 0);
  const landing = store();
  landing.receive(observation({ courseDeg: 90, speedMps: 70 }), context());
  const parked = landing.receive(
    observation({
      onGround: true,
      baroAltitudeM: null,
      courseDeg: null,
      speedMps: null,
    }),
    context(),
  );
  assert.equal(parked.meta.speedMps, 0);
  assert.equal(parked.meta.track, 90);
});

test('an airborne military contact reported with no altitude is marked as drawn at an invented height', () => {
  const records = store();
  const none = records.receive(
    observation({ baroAltitudeM: null, ellipsoidAltitudeM: null }),
    context(),
  );
  assert.equal(none.meta.renderAltitudeInvented, true);
  const known = records.receive(
    observation({ positionTimeMs: 1700000005000 }),
    context(),
  );
  assert.equal(known.meta.renderAltitudeInvented, false);
  const parked = store().receive(
    observation({ baroAltitudeM: null, onGround: true }),
    context(),
  );
  assert.equal(parked.meta.renderAltitudeInvented, false);
});

test('the tracked military contact is stale from its first missed update and kept until ten minutes after its newest fix', () => {
  const realNow = Date.now;
  const fixMs = Date.UTC(2026, 10, 9, 20, 0);
  let clock = fixMs + 5_000;
  Date.now = () => clock;
  try {
    for (const snapshot of [
      { complete: true },
      { complete: true, retainIds: new Set(['aaa001']) },
      { complete: false },
    ]) {
      const records = store();
      records.receive(
        observation({ positionTimeMs: fixMs }),
        context({ observedAtMs: fixMs + 1_000 }),
      );
      const absent = (tracked) =>
        records.absence('aaa001', {
          ...snapshot,
          likelyLanded: false,
          tracked,
        });
      clock = fixMs + 15_000;
      assert.equal(absent(true), 'stale');
      assert.equal(records.missingPolls.get('aaa001'), 1);
      clock = fixMs + 9 * 60_000;
      assert.equal(absent(true), 'stale');
      clock = fixMs + 10 * 60_000 - 1;
      assert.equal(absent(true), 'stale');
      clock = fixMs + 10 * 60_000;
      assert.equal(absent(true), 'remove');
      assert.equal(records.missingPolls.has('aaa001'), false);
    }
    const records = store();
    records.receive(
      observation({ positionTimeMs: fixMs }),
      context({ observedAtMs: fixMs + 1_000 }),
    );
    clock = fixMs + 15_000;
    const untracked = (snapshot) =>
      records.absence('aaa001', { ...snapshot, likelyLanded: false });
    assert.equal(untracked({ complete: false }), 'retain');
    assert.deepEqual(
      [1, 2, 3].map(() => untracked({ complete: true })),
      ['stale', 'stale', 'remove'],
    );
  } finally {
    Date.now = realNow;
  }
});

test('a repeated military fix time marks the contact as not updated; removal is unchanged', () => {
  const records = store();
  const fixMs = Date.UTC(2026, 10, 9, 20, 0);
  const poll = (snapshotMs, positionTimeMs) => {
    records.beginSnapshot(snapshotMs);
    records.receive(
      observation({ positionTimeMs }),
      context({ observedAtMs: snapshotMs }),
    );
  };
  poll(fixMs + 2_000, fixMs);
  assert.equal(records.fixRepeated.has('aaa001'), false);
  // adsb.lol re-sends the last position for up to a minute.
  poll(fixMs + 12_000, fixMs);
  assert.equal(records.fixRepeated.has('aaa001'), true);
  assert.equal(records.missingPolls.has('aaa001'), false);
  poll(fixMs + 12_000, fixMs);
  assert.equal(records.fixRepeated.has('aaa001'), true);
  poll(fixMs + 22_000, fixMs + 10_000);
  assert.equal(records.fixRepeated.has('aaa001'), false);
  poll(fixMs + 32_000, fixMs + 10_000);
  records.forget('aaa001');
  assert.equal(records.fixRepeated.has('aaa001'), false);
});

test('a military contact reported with no course faces the way its newer fixes went', () => {
  const records = store();
  const T = 1700000000000;
  const taxi = (latitude, seconds) =>
    records.receive(
      observation({
        latitude,
        onGround: true,
        baroAltitudeM: null,
        courseDeg: null,
        speedMps: 8,
        positionTimeMs: T + seconds * 1000,
      }),
      context({ observedAtMs: T + seconds * 1000 + 500 }),
    );
  assert.equal(taxi(39, 0).meta.track, 0);
  assert.ok(Math.abs(taxi(38.9995, 5).meta.track - 180) < 0.1);
  assert.ok(
    Math.abs(taxi(39.002, 3).meta.track - 180) < 0.1,
    'an older fix gives no course',
  );
});

// A wrongly resolved ADS-B surface window: the fix lands 90° of longitude away.
const T = 1795898845000;
const SEC = 1000;
const at = (lon, lat, ms, fields = {}) =>
  observation({
    longitude: lon,
    latitude: lat,
    positionTimeMs: ms,
    baroAltitudeM: 340,
    speedMps: 70,
    ...fields,
  });
const poll = (records, ms, rows) => {
  records.beginSnapshot(ms, rows);
  return rows.map((row) => records.receive(row, context({ observedAtMs: ms })));
};

test('military: a fix 90° off is held at the last position until the next fix decides', () => {
  const records = store();
  poll(records, T, [at(-112.0201, 33.4311, T)]);
  const [b] = poll(records, T + 10 * SEC, [
    at(-22.0201, 33.4311, T + 10 * SEC),
  ]);
  assert.equal(b.meta.rawLon, -112.0201, 'held at A');
  assert.equal(b.meta.positionUnconfirmed, true);
  assert.equal(b.fixEpochMs, T, 'no new report: history and trail hold');
  const [c] = poll(records, T + 53 * SEC, [
    at(-111.9714, 33.432, T + 53 * SEC),
  ]);
  assert.equal(c.meta.rawLon, -111.9714);
  assert.equal(c.meta.positionUnconfirmed, false);
  assert.equal(c.meta.positionCandidate, null);
  assert.equal(c.fixEpochMs, T + 53 * SEC);
});

test('military: a jump the next fix agrees with is accepted', () => {
  const records = store();
  poll(records, T, [at(-112.0201, 33.4311, T)]);
  poll(records, T + 10 * SEC, [at(-22.0201, 33.4311, T + 10 * SEC)]);
  const [b2] = poll(records, T + 20 * SEC, [
    at(-22.0121, 33.4312, T + 20 * SEC),
  ]);
  assert.equal(b2.meta.rawLon, -22.0121);
  assert.equal(b2.meta.positionUnconfirmed, false);
});

test('military: a fast low jet and a long gap are never held', () => {
  const records = store();
  // 550 kt at 150 m, 30 s between fixes: 8.5 km.
  const jet = { baroAltitudeM: 150, speedMps: 283 };
  poll(records, T, [at(-116, 36, T, jet)]);
  const [next] = poll(records, T + 30 * SEC, [
    at(-116 + 8.5 / 90, 36, T + 30 * SEC, jet),
  ]);
  assert.equal(next.meta.positionUnconfirmed, false);
  // Back 40 minutes later, 600 km on.
  const [back] = poll(records, T + 40 * 60 * SEC, [
    at(-116 + 600 / 90, 36, T + 40 * 60 * SEC, jet),
  ]);
  assert.equal(back.meta.rawLon, -116 + 600 / 90);
  assert.equal(back.meta.positionUnconfirmed, false);
});

test('military: a lone ground contact a quadrant from three low contacts is unconfirmed; fast low ones are not considered', () => {
  const base = [
    ['b1', -112.3679, 33.4265],
    ['b2', -112.3652, 33.4313],
    ['b3', -112.3728, 33.4261],
  ].map(([id, lon, lat]) =>
    at(lon, lat, T, { id, reference: id, onGround: true, baroAltitudeM: null }),
  );
  const lone = (fields) =>
    at(157.6371, 33.4325, T, {
      id: 'aaa009',
      reference: 'aaa009',
      onGround: true,
      baroAltitudeM: null,
      speedMps: 2,
      ...fields,
    });
  const flag = (rows) =>
    poll(store(), T, rows).find((r) => r.meta.rawLon === 157.6371).meta
      .positionUnconfirmed;
  assert.equal(flag([...base, lone()]), true);
  assert.equal(
    flag([
      ...base,
      lone({ onGround: false, baroAltitudeM: 150, speedMps: 283 }),
    ]),
    false,
    'a fast low jet is not low and slow',
  );
  assert.equal(flag([...base.slice(0, 2), lone()]), false);
});

test('military: a confirmed jump breaks the trail there, and the next fix does not', () => {
  const records = store();
  poll(records, T, [at(-112.0201, 33.4311, T)]);
  poll(records, T + 10 * SEC, [at(-22.0201, 33.4311, T + 10 * SEC)]);
  const [b2] = poll(records, T + 20 * SEC, [
    at(-22.0121, 33.4312, T + 20 * SEC),
  ]);
  assert.equal(b2.meta.positionJumped, true);
  const [b3] = poll(records, T + 30 * SEC, [
    at(-22.0041, 33.4313, T + 30 * SEC),
  ]);
  assert.equal(b3.meta.positionJumped, false);
});

test('military: a held fix re-sent with the same position time keeps holding, until it has been held two minutes', () => {
  const records = store();
  poll(records, T, [at(158.096, 33.6286, T)]);
  const real = at(-111.904, 33.6286, T + 30 * SEC);
  assert.equal(poll(records, T + 30 * SEC, [real])[0].meta.rawLon, 158.096);
  assert.equal(
    poll(records, T + 30 * SEC, [real])[0].meta.rawLon,
    158.096,
    'the same snapshot read again decides nothing',
  );
  for (const s of [60, 90, 120])
    assert.equal(
      poll(records, T + s * SEC, [real])[0].meta.rawLon,
      158.096,
      `re-sent at ${s} s: no new fix`,
    );
  const [confirmed] = poll(records, T + 150 * SEC, [real]);
  assert.equal(confirmed.meta.rawLon, -111.904);
  assert.equal(confirmed.meta.positionUnconfirmed, false);
});

test('military: a bad fix re-sent with the same position time does not confirm it, so the real fix after it is taken at once', () => {
  const records = store();
  const parked = { onGround: true, baroAltitudeM: null, speedMps: 0 };
  poll(records, T, [at(-111.904, 33.6286, T, parked)]);
  const bad = at(-21.904, 33.6286, T + 30 * SEC, parked);
  poll(records, T + 30 * SEC, [bad]);
  const [resent] = poll(records, T + 60 * SEC, [bad]);
  assert.equal(resent.meta.rawLon, -111.904);
  assert.equal(resent.meta.positionUnconfirmed, true);
  const [back] = poll(records, T + 90 * SEC, [
    at(-111.9041, 33.6286, T + 90 * SEC, parked),
  ]);
  assert.equal(back.meta.rawLon, -111.9041);
  assert.equal(back.meta.positionUnconfirmed, false);
  assert.equal(back.meta.positionCandidate, null);
});

test("military: a held fix keeps the accepted speed, track and climb, not the held report's", () => {
  const records = store();
  const cruise = { baroAltitudeM: 10668, speedMps: 250, courseDeg: 90 };
  poll(records, T, [at(-30, 45, T, { ...cruise, verticalRateMps: 0 })]);
  const [held] = poll(records, T + 30 * SEC, [
    at(60, 45, T + 30 * SEC, {
      ...cruise,
      speedMps: 120,
      courseDeg: 270,
      verticalRateMps: 15,
    }),
  ]);
  assert.equal(held.meta.rawLon, -30);
  assert.ok(held.meta.positionCandidate);
  assert.equal(held.meta.speedMps, 250);
  assert.equal(held.meta.track, 90);
  assert.equal(held.meta.verticalRateMps, 0);
});

test('military: following the clock, a fix is taken as reported', () => {
  const records = store();
  const clock = (ms) => context({ observedAtMs: ms, followsClock: true });
  records.beginSnapshot(T, []);
  records.receive(at(-112.0201, 33.4311, T), clock(T));
  records.beginSnapshot(T + 10 * SEC, []);
  const b = records.receive(
    at(-22.0201, 33.4311, T + 10 * SEC),
    clock(T + 10 * SEC),
  );
  assert.equal(b.meta.rawLon, -22.0201);
  assert.equal(b.meta.positionCandidate, null);
  assert.equal(b.meta.positionUnconfirmed, false);
});

test('military: a fix after a feed-estimated position is taken at once', () => {
  const records = store();
  const cruise = { baroAltitudeM: 10668, speedMps: 250 };
  poll(records, T, [at(-30, 45, T, { ...cruise, estimated: true })]);
  const [real] = poll(records, T + 30 * SEC, [
    at(-28.8, 45.6, T + 30 * SEC, cruise),
  ]);
  assert.equal(real.meta.rawLon, -28.8);
  assert.equal(real.meta.positionUnconfirmed, false);
});

test('military: a pair fixed into the same wrong quadrant are both flagged', () => {
  const base = [
    ['b1', -111.9111, 33.6246],
    ['b2', -111.9117, 33.6209],
    ['b3', -111.9157, 33.621],
  ].map(([id, lon, lat]) =>
    at(lon, lat, T, { id, reference: id, onGround: true, baroAltitudeM: null }),
  );
  const pair = [
    ['p1', 158.096, 33.6286],
    ['p2', 158.0914, 33.6256],
  ].map(([id, lon, lat]) =>
    at(lon, lat, T, {
      id,
      reference: id,
      onGround: true,
      baroAltitudeM: null,
      speedMps: 5,
    }),
  );
  const results = poll(store(), T, [...base, ...pair]);
  assert.deepEqual(
    results.map((r) => r.meta.positionUnconfirmed),
    [false, false, false, true, true],
  );
});

test('military: following the clock, no quadrant flag applies either', () => {
  const base = [
    ['b1', -112.3679, 33.4265],
    ['b2', -112.3652, 33.4313],
    ['b3', -112.3728, 33.4261],
  ].map(([id, lon, lat]) =>
    at(lon, lat, T, { id, reference: id, onGround: true, baroAltitudeM: null }),
  );
  const lone = at(157.6371, 33.4325, T, {
    id: 'aaa009',
    reference: 'aaa009',
    onGround: true,
    baroAltitudeM: null,
    speedMps: 2,
  });
  const rows = [...base, lone];
  // Live, the same snapshot flags the lone contact.
  assert.equal(poll(store(), T, rows).at(-1).meta.positionUnconfirmed, true);
  const records = store();
  records.beginSnapshot(T, rows);
  const results = rows.map((row) =>
    records.receive(row, context({ observedAtMs: T, followsClock: true })),
  );
  assert.deepEqual(
    results.map((r) => r.meta.positionUnconfirmed),
    [false, false, false, false],
  );
});

test('military records class a ground transmitter on the ground as a station', () => {
  const records = store();
  const onGround = { onGround: true, baroAltitudeM: null, speedMps: 0 };
  const klass = (fields) =>
    records.receive(observation({ id: fields.id, ...fields }), context()).meta
      .klass;
  assert.equal(
    klass({ id: 'aaa101', ...onGround, callsign: 'TXLU03', typeCode: 'C17' }),
    'station',
  );
  assert.equal(
    klass({ id: 'aaa102', ...onGround, callsign: 'ADSTEST', typeCode: '' }),
    'testtransmitter',
  );
  assert.equal(
    klass({ id: 'aaa103', ...onGround, callsign: '', transmitter: true }),
    'station',
  );
  // Reported airborne, it classes as any other aircraft.
  assert.equal(
    klass({ id: 'aaa104', callsign: 'TXLU03' }),
    klass({ id: 'aaa105' }),
  );
  assert.notEqual(klass({ id: 'aaa106', callsign: 'TXLU03' }), 'station');
});

test('military records keep a TXLU station through a report without its callsign', () => {
  const records = store();
  const fix = {
    id: 'aaa201',
    onGround: true,
    baroAltitudeM: null,
    speedMps: 0,
    typeCode: 'C17',
  };
  assert.equal(
    records.receive(observation({ ...fix, callsign: 'TXLU03' }), context()).meta
      .klass,
    'station',
  );
  const next = records.receive(
    observation({ ...fix, callsign: '' }),
    context(),
  ).meta;
  assert.deepEqual(
    { klass: next.klass, callsign: next.callsign },
    { klass: 'station', callsign: 'TXLU03' },
  );
});

test("military records ask for a flying contact's floor only near the camera, its height counted", () => {
  const warmed = (fields, aircraft = {}) => {
    const view = context(fields);
    store().receive(observation({ baroAltitudeM: 300, ...aircraft }), view);
    store().receive(
      observation({ onGround: true, baroAltitudeM: null, ...aircraft }),
      view,
    );
    return view.floorWarmPoints.length;
  };
  // Low airborne and grounded contacts under a low camera: both floors.
  assert.equal(warmed(nearCamera), 2);
  // The same contacts from a whole-globe view, 23,000 km up: only the parked
  // one's, read once and kept warm for when the camera comes down.
  assert.equal(warmed({ ...nearCamera, viewerHeightKm: 23_000 }), 1);
  // A low camera 500 km away: none.
  assert.equal(warmed({ ...nearCamera, viewerLonDeg: -71 }), 0);
  // No camera: none.
  assert.equal(warmed({}), 0);
  // The selected contact's floors as any other's: from a whole-globe view,
  // only the parked one's.
  assert.equal(
    warmed({ ...nearCamera, viewerHeightKm: 23_000, trackedId: 'aaa001' }),
    1,
  );
});

test('a snapshot that stands for several polls counts for them, but two are needed in flight', () => {
  const judged = (likelyLanded, polls, times) => {
    const kept = store();
    kept.receive(observation(), context());
    return Array.from({ length: times }, () =>
      kept.absence('aaa001', { complete: true, likelyLanded, polls }),
    );
  };
  assert.deepEqual(judged(false, 1, 3), ['stale', 'stale', 'remove']);
  assert.deepEqual(judged(false, 2, 2), ['stale', 'remove']);
  assert.deepEqual(judged(false, 4, 2), ['stale', 'remove']);
  assert.deepEqual(judged(true, 4, 1), ['remove']);
});

test('a small aircraft type the flight proves wrong is dropped for good', () => {
  const records = store();
  const report = (fields) =>
    records.receive(observation({ typeCode: 'GLID', ...fields }), context())
      .meta;
  assert.equal(report({ speedMps: 40 }).klass, 'glider');
  const heavy = report({ speedMps: 240, baroAltitudeM: 10000, category: 'A5' });
  assert.equal(heavy.klass, 'widebody');
  assert.equal(heavy.type, '');
  // Slower, and with a report that omits the category.
  const landing = report({ speedMps: 80, baroAltitudeM: 500 });
  assert.equal(landing.klass, 'widebody');
  assert.equal(landing.category, 'A5');
  // Another small aircraft's type is no better.
  const second = { typeCode: 'C172', speedMps: 75, baroAltitudeM: 400 };
  assert.equal(report(second).klass, 'widebody');
  assert.equal(report(second).type, '');
  // A small aircraft's category is no better than its type: the callsign is
  // left, an airline's or not.
  const small = { speedMps: 80, baroAltitudeM: 500, category: 'B1' };
  assert.equal(report(small).klass, 'airliner');
  assert.equal(report(small).category, null);
  assert.equal(report({ ...small, callsign: 'HAWK1' }).klass, 'unknown');
  // A V-22 at its best speed with a tailwind keeps its type.
  const osprey = store().receive(
    observation({ typeCode: 'V22', speedMps: 195, baroAltitudeM: 7300 }),
    context(),
  ).meta;
  assert.equal(osprey.klass, 'helicopter');
  assert.equal(osprey.type, 'V22');
});
