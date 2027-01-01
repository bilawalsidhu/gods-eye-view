import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlightRecords } from './records.js';
import { aircraftModelSpec } from '../../data/fleetModels.js';

const FLEET = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../public/models/fleet',
);
const fleetSet = {
  catalog: JSON.parse(
    fs.readFileSync(path.join(FLEET, 'catalog.json'), 'utf8'),
  ),
  types: JSON.parse(fs.readFileSync(path.join(FLEET, 'types.json'), 'utf8')),
};

function records(fleetModels = () => null) {
  return new FlightRecords({
    geoidHeight: () => 40,
    cachedGroundFloor: () => null,
    floorAltitudeM: (altitude) => altitude,
    approxDistanceKm: () => 0,
    fleetModels,
  });
}
const view = () => ({
  viewerLatDeg: null,
  viewerLonDeg: null,
  trackedId: null,
  floorWarmPoints: [],
});
const observation = (fields = {}) => ({
  id: 'abc123',
  reference: 'abc123',
  longitude: -77,
  latitude: 39,
  callsign: 'TEST1',
  baroAltitudeM: 1000,
  ellipsoidAltitudeM: null,
  onGround: false,
  speedMps: 120,
  courseDeg: 90,
  positionTimeMs: 1700000000000,
  ...fields,
});

test('civil records keep aviation units separate from render height and survive missing fields', () => {
  const store = records();
  store.geoidReady = true;
  const first = store.receive(observation(), view());
  assert.equal(first.meta.altitude, 1000);
  assert.equal(first.meta.renderAltitudeM, 1040);
  assert.equal(first.fixEpochMs, 1700000000000);
  first.meta.typeCode = 'B738';
  first.meta.photo = { src: 'https://t.plnspttrs.net/1/2_280.jpg' };
  const second = store.receive(
    observation({
      callsign: '',
      baroAltitudeM: null,
      speedMps: null,
      courseDeg: null,
    }),
    view(),
  );
  assert.equal(second.prevMeta, first.meta);
  assert.equal(second.meta.callsign, 'TEST1');
  assert.equal(second.meta.altitude, 1000);
  assert.equal(second.meta.renderAltitudeM, 1040);
  assert.equal(second.meta.velocity, 120);
  assert.equal(second.meta.true_track, 90);
  assert.equal(second.meta.typeCode, 'B738');
  assert.equal(second.meta.photo, first.meta.photo, 'the photo survives polls');
  assert.equal(Object.hasOwn(second.meta, 'cullPosition'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(second.meta)), second.meta);
});

test('civil record owners isolate state and preserve partial, missing-poll and landed retention', () => {
  const store = records();
  const other = records();
  const { meta } = store.receive(observation(), view());
  assert.equal(other.data.size, 0);
  assert.equal(
    store.absence('abc123', { complete: false, likelyLanded: false }),
    'retain',
  );
  assert.equal(store.missingPolls.size, 0);
  meta.observedReceiptMs = Date.now() - 300001;
  assert.equal(
    store.absence('abc123', { complete: false, likelyLanded: false }),
    'stale',
  );
  assert.equal(
    store.absence('abc123', { complete: true, likelyLanded: false }),
    'stale',
  );
  assert.equal(
    store.absence('abc123', { complete: true, likelyLanded: false }),
    'remove',
  );
  // Admission decides removal; follow teardown can still read the record first.
  assert.equal(store.data.get('abc123'), meta);
  store.forget('abc123');
  assert.equal(store.data.size, 0);
  assert.equal(store.missingPolls.size, 0);
  assert.equal(store.geoidNCache.size, 0);
  store.receive(observation(), view());
  assert.equal(
    store.absence('abc123', { complete: true, likelyLanded: true }),
    'remove',
  );
});

test('a landing with a cold surface cell sits on the geoid, not at its approach height', () => {
  const store = records();
  store.geoidReady = true;
  store.receive(observation({ ellipsoidAltitudeM: 1040 }), view());
  // Every grounded poll, not just the first: a contact far from the viewer
  // never has its cell warmed.
  for (let poll = 0; poll < 3; poll += 1) {
    const next = store.receive(
      observation({
        onGround: true,
        baroAltitudeM: null,
        positionTimeMs: 1700000010000 + poll * 10000,
      }),
      view(),
    );
    assert.equal(next.groundFlipped, poll === 0);
    assert.equal(next.meta.renderAltitudeM, 40);
    assert.equal(next.meta.wasAirborne, true);
  }
});

test('a landing before the geoid loads sits at 0 m, not at its approach height', () => {
  const store = records();
  store.receive(observation({ baroAltitudeM: 1539 }), view());
  const next = store.receive(
    observation({ onGround: true, baroAltitudeM: null }),
    view(),
  );
  assert.equal(next.meta.renderAltitudeM, 0);
});

test('a parked contact whose surface cell goes cold holds its ground height', () => {
  let floor = 312;
  const store = new FlightRecords({
    geoidHeight: () => 40,
    cachedGroundFloor: () => floor,
    floorAltitudeM: (altitude) => altitude,
    approxDistanceKm: () => 0,
    fleetModels: () => null,
  });
  store.geoidReady = true;
  const grounded = () =>
    store.receive(observation({ onGround: true, baroAltitudeM: null }), view());
  assert.equal(grounded().meta.renderAltitudeM, 312);
  floor = null;
  assert.equal(grounded().meta.renderAltitudeM, 312);
});

test('complete snapshots age out vanished aircraft and retain position-less ones unless landed', () => {
  const store = records();
  for (const id of ['abc123', 'def456', 'ghi789'])
    store.receive(observation({ id, reference: id }), view());
  // abc123 and ghi789 are still listed without a position; def456 vanished.
  const absent = (id, likelyLanded = false) =>
    store.absence(id, {
      complete: true,
      retainIds: new Set(['abc123', 'ghi789']),
      likelyLanded,
    });
  assert.deepEqual(
    [absent('def456'), absent('def456'), absent('def456')],
    ['stale', 'stale', 'remove'],
  );
  assert.equal(absent('abc123'), 'retain');
  assert.equal(store.missingPolls.has('abc123'), false);
  // A landed contact that lost its position takes the landed fast-cull.
  assert.equal(absent('ghi789', true), 'remove');
  // Position-less retention stays bounded like partial admission.
  store.data.get('abc123').observedReceiptMs = Date.now() - 300001;
  assert.equal(absent('abc123'), 'stale');
});

test('civil emergency status follows the latest poll instead of sticking', () => {
  const store = records();
  const first = store.receive(observation({ squawk: '7700' }), view());
  assert.equal(first.meta.squawk, '7700');
  assert.equal(first.meta.emergency.kind, 'general');
  const next = store.receive(observation({ squawk: '2000' }), view());
  assert.equal(next.meta.squawk, '2000');
  assert.equal(next.meta.emergency, null);
});

test('an airborne contact with only a GPS altitude keeps its aviation altitude unknown and renders at that height', () => {
  const { meta } = records().receive(
    observation({ baroAltitudeM: null, ellipsoidAltitudeM: 3048 }),
    view(),
  );
  assert.equal(meta.altitude, null);
  assert.equal(meta.renderAltitudeM, 3048);
});

test('a type from the type database styles the record; adsbdb answers win', () => {
  const store = records();
  store.geoidReady = true;
  const typed = observation({
    typeCode: 'B744',
    typeName: 'BOEING 747-400',
    registration: 'N123AB',
  });
  const first = store.receive(typed, view());
  assert.equal(first.meta.typeCode, 'B744');
  assert.equal(first.meta.typeName, 'BOEING 747-400');
  assert.equal(first.meta.registration, 'N123AB');
  // Untyped aircraft default to 'airliner'; the 747 shape comes from the type.
  assert.equal(first.meta.klass, 'quadjet');
  // An adsbdb answer written onto the record outlives the next poll's fill.
  first.meta.typeCode = 'B39M';
  first.meta.typeLookedUp = true;
  first.meta.registration = 'N999ZZ';
  const second = store.receive(typed, view());
  assert.equal(second.meta.typeCode, 'B39M');
  assert.equal(second.meta.registration, 'N999ZZ');
  // With no type anywhere, the record says so.
  const untyped = records().receive(observation({ id: 'def456' }), view());
  assert.equal(untyped.meta.typeCode, null);
  assert.equal(untyped.meta.registration, null);
});

test('the database mark goes with the type it came with', () => {
  const store = records();
  const mark = (fields) =>
    store.receive(observation(fields), view()).meta.typeFromDatabase;
  assert.equal(mark({ typeCode: 'B738', typeFromDatabase: true }), true);
  assert.equal(mark({}), true, 'held like the type');
  store.reset();
  assert.equal(mark({}), true, 'kept across a time jump');
  assert.equal(mark({ typeCode: 'B738' }), false, "the feed's own");
});

test('a route belongs to its callsign: a new callsign drops it, a blank one keeps it', () => {
  const store = records();
  store.geoidReady = true;
  const first = store.receive(observation({ callsign: 'UAL9' }), view());
  first.meta.route = { origin: { code: 'AUS' }, destination: { code: 'DEN' } };
  first.meta.airline = 'United';
  first.meta.routeCallsign = 'UAL9';
  const same = store.receive(observation({ callsign: 'UAL9 ' }), view());
  assert.equal(same.meta.route, first.meta.route);
  const blank = store.receive(observation({ callsign: '' }), view());
  assert.equal(
    blank.meta.route,
    first.meta.route,
    'a dropped callsign is sticky',
  );
  assert.equal(blank.meta.airline, 'United');
  const next = store.receive(observation({ callsign: 'UAL10' }), view());
  assert.equal(next.meta.route, null, 'the old route never shows under UAL10');
  assert.equal(next.meta.airline, null);
  assert.equal(next.meta.routeCallsign, null);
});

test('a contact with no altitude yet is marked as drawn at an invented height; a held one is not', () => {
  const store = records();
  const none = store.receive(
    observation({ baroAltitudeM: null, ellipsoidAltitudeM: null }),
    view(),
  );
  assert.equal(none.meta.renderAltitudeInvented, true);
  const known = store.receive(
    observation({ positionTimeMs: 1700000005000 }),
    view(),
  );
  assert.equal(known.meta.renderAltitudeInvented, false);
  const held = store.receive(
    observation({
      baroAltitudeM: null,
      ellipsoidAltitudeM: null,
      positionTimeMs: 1700000010000,
    }),
    view(),
  );
  assert.equal(held.meta.renderAltitudeInvented, false);
  const parked = records().receive(
    observation({ id: 'abc124', baroAltitudeM: null, onGround: true }),
    view(),
  );
  assert.equal(parked.meta.renderAltitudeInvented, false);
});

test('a contact that has never reported a height stays invented while the height is held', () => {
  const store = records();
  const missing = { baroAltitudeM: null, ellipsoidAltitudeM: null };
  store.receive(observation(missing), view());
  const held = store.receive(
    observation({ ...missing, positionTimeMs: 1700000005000 }),
    view(),
  );
  assert.equal(held.meta.renderAltitudeInvented, true);
});

test('the invented ground 0 m is dropped on takeoff; a reported height is kept', () => {
  // TEST1, the default callsign, is a ground transmitter while on the ground.
  const altitudes = (fixes) => {
    const store = records();
    return fixes.map(
      (fields, i) =>
        store.receive(
          observation({
            callsign: 'UAL9',
            positionTimeMs: 1700000000000 + i * 5000,
            ...fields,
          }),
          view(),
        ).meta.altitude,
    );
  };
  const noBaro = { baroAltitudeM: null, ellipsoidAltitudeM: null };
  assert.deepEqual(
    altitudes([
      noBaro,
      { ...noBaro, onGround: true },
      { baroAltitudeM: null, ellipsoidAltitudeM: 800 },
    ]),
    [null, 0, null],
  );
  for (const groundM of [0, 30]) {
    assert.deepEqual(
      altitudes([{ baroAltitudeM: groundM, onGround: true }, noBaro]),
      [groundM, groundM],
    );
  }
  assert.deepEqual(
    altitudes([{}, { ...noBaro, onGround: true }, noBaro]),
    [1000, 1000, 1000],
  );
});

test('the tracked contact is stale from its first missed update and kept until ten minutes after its newest fix', () => {
  const realNow = Date.now;
  const fixMs = Date.UTC(2026, 10, 9, 20, 0);
  let clock = fixMs + 5_000;
  Date.now = () => clock;
  try {
    for (const snapshot of [
      { complete: true },
      { complete: true, retainIds: new Set(['abc123']) },
      { complete: false },
    ]) {
      const store = records();
      store.receive(observation({ positionTimeMs: fixMs }), view());
      const absent = (tracked) =>
        store.absence('abc123', { ...snapshot, likelyLanded: false, tracked });
      clock = fixMs + 15_000;
      assert.equal(absent(true), 'stale');
      assert.equal(store.missingPolls.get('abc123'), 1);
      // Kept long after the untracked limits, measured from the fix time.
      clock = fixMs + 9 * 60_000;
      assert.equal(absent(true), 'stale');
      clock = fixMs + 10 * 60_000 - 1;
      assert.equal(absent(true), 'stale');
      clock = fixMs + 10 * 60_000;
      assert.equal(absent(true), 'remove');
      assert.equal(store.missingPolls.has('abc123'), false);
    }
    // Untracked contacts keep their own limits.
    const store = records();
    store.receive(observation({ positionTimeMs: fixMs }), view());
    clock = fixMs + 15_000;
    const untracked = (snapshot) =>
      store.absence('abc123', { ...snapshot, likelyLanded: false });
    assert.equal(untracked({ complete: false }), 'retain');
    assert.deepEqual(
      [1, 2, 3].map(() => untracked({ complete: true })),
      ['stale', 'stale', 'remove'],
    );
  } finally {
    Date.now = realNow;
  }
});

test('a repeated fix time marks the contact as not updated; removal is unchanged', () => {
  const store = records();
  const fixMs = Date.UTC(2026, 10, 9, 20, 0);
  store.beginSnapshot(fixMs + 2_000);
  store.receive(observation({ positionTimeMs: fixMs }), view());
  assert.equal(store.fixRepeated.has('abc123'), false);
  // The next poll re-sends the same position.
  store.beginSnapshot(fixMs + 12_000);
  store.receive(observation({ positionTimeMs: fixMs }), view());
  assert.equal(store.fixRepeated.has('abc123'), true);
  assert.equal(store.missingPolls.has('abc123'), false);
  // The same snapshot read again is not a missed update.
  store.beginSnapshot(fixMs + 12_000);
  store.receive(observation({ positionTimeMs: fixMs }), view());
  assert.equal(store.fixRepeated.has('abc123'), true);
  // A newer fix clears it.
  store.beginSnapshot(fixMs + 22_000);
  store.receive(observation({ positionTimeMs: fixMs + 10_000 }), view());
  assert.equal(store.fixRepeated.has('abc123'), false);
  store.beginSnapshot(fixMs + 32_000);
  store.receive(observation({ positionTimeMs: fixMs + 10_000 }), view());
  store.forget('abc123');
  assert.equal(store.fixRepeated.has('abc123'), false);
});

test('a ground vehicle or station with no altitude stands on the ground; an aircraft does not', () => {
  const store = records(() => fleetSet);
  const noAltitude = { baroAltitudeM: null, ellipsoidAltitudeM: null };
  const vehicle = store.receive(
    observation({
      id: 'v1',
      typeCode: 'ZVEH',
      speedMps: 8,
      callsign: 'FIRE 2',
      ...noAltitude,
    }),
    view(),
  ).meta;
  assert.equal(vehicle.onGround, true);
  assert.equal(vehicle.typeCode, 'ZVEH');
  assert.equal(vehicle.altitude, 0);
  const mast = store.receive(
    observation({ id: 'm1', typeCode: 'GRND', callsign: 'RX5', ...noAltitude }),
    view(),
  ).meta;
  assert.equal(mast.onGround, true);
  assert.equal(mast.typeCode, 'GRND');
  // An airliner with no altitude is drawn at the airborne default with its
  // aviation altitude unknown, and keeps its feed type from the first fix.
  const plane = store.receive(
    observation({ id: 'p1', typeCode: 'A320', ...noAltitude }),
    view(),
  ).meta;
  assert.equal(plane.onGround, false);
  assert.equal(plane.renderAltitudeM, 10000);
  assert.equal(plane.altitude, null);
  assert.equal(plane.typeCode, 'A320');
  // An "airport vehicle" reported airborne is no vehicle (a drone, a test
  // transponder): it is placed by its altitude and classed as an aircraft.
  const reported = store.receive(
    observation({ id: 'v2', typeCode: 'ZVEH', baroAltitudeM: 762 }),
    view(),
  ).meta;
  assert.equal(reported.onGround, false);
  assert.equal(reported.typeCode, null);
  assert.notEqual(reported.klass, 'vehicle');
  // Nor is one on the ground faster than a vehicle drives.
  const fast = store.receive(
    observation({
      id: 'v4',
      typeCode: 'ZVEH',
      onGround: true,
      speedMps: 77,
      ...noAltitude,
    }),
    view(),
  ).meta;
  assert.notEqual(fast.klass, 'vehicle');
  // A ground station stands on the ground whatever height it reports.
  const high = store.receive(
    observation({ id: 'm2', typeCode: 'GRND', baroAltitudeM: 11880 }),
    view(),
  ).meta;
  assert.equal(high.onGround, true);
  assert.equal(high.klass, 'station');
  assert.equal(high.altitude, 0);
  assert.ok(
    !(high.renderAltitudeM > 1000),
    `drawn at ${high.renderAltitudeM} m`,
  );
  // Before the model set loads, the feed's ground types already count: an
  // airport vehicle is never drawn as an aircraft first.
  const early = records();
  const unloaded = early.receive(
    observation({ id: 'v3', typeCode: 'ZVEH', speedMps: 8, ...noAltitude }),
    view(),
  ).meta;
  assert.equal(unloaded.onGround, true);
  assert.equal(unloaded.typeCode, 'ZVEH');
  const earlyPlane = early.receive(
    observation({ id: 'p2', typeCode: 'A320', ...noAltitude }),
    view(),
  ).meta;
  assert.equal(earlyPlane.onGround, false);
  assert.equal(earlyPlane.typeCode, 'A320');
});

test('airport vehicles and ground stations take their class from the first fix', () => {
  // Before the model set loads, and after.
  for (const store of [records(), records(() => fleetSet)]) {
    const klass = (fields) =>
      store.receive(observation({ callsign: '', ...fields }), view()).meta
        .klass;
    // An airport vehicle reports itself on the ground, at a vehicle's speed.
    const driving = { onGround: true, speedMps: 8 };
    assert.equal(klass({ id: 'v1', typeCode: 'ZVEH', ...driving }), 'vehicle');
    assert.equal(
      klass({ id: 'v2', typeCode: 'ZVEH', callsign: 'FIRE 2', ...driving }),
      'vehicle',
    );
    assert.equal(klass({ id: 'v3', category: 'C1' }), 'vehicle');
    assert.equal(klass({ id: 'v4', category: 'C2' }), 'vehicle');
    assert.equal(klass({ id: 'm1', typeCode: 'GRND' }), 'station');
    assert.equal(klass({ id: 'm2', category: 'C4' }), 'station');
    // An aircraft's feed type outranks its emitter category.
    assert.equal(
      klass({ id: 'p1', typeCode: 'A320', category: 'A7' }),
      'airliner',
    );
  }
});

test("an aircraft's feed type classes it from the first fix, until a lookup answers", () => {
  for (const store of [records(), records(() => fleetSet)]) {
    // A helicopter whose feed names its type, with an airliner-like category.
    const first = store.receive(
      observation({
        id: 'h1',
        callsign: 'NHC47',
        typeCode: 'ec45',
        category: 'A3',
      }),
      view(),
    ).meta;
    assert.equal(first.typeCode, 'EC45');
    assert.equal(first.klass, 'helicopter');
    assert.equal(first.typeLookedUp, false);
    // A later row without the type keeps it.
    const quiet = store.receive(
      observation({ id: 'h1', callsign: 'NHC47', category: 'A3' }),
      view(),
    ).meta;
    assert.equal(quiet.klass, 'helicopter');
    assert.equal(quiet.typeCode, 'EC45');
    // A looked-up type outranks the feed's on every later poll and reset.
    quiet.typeCode = 'EC35';
    quiet.typeLookedUp = true;
    quiet.typeName = 'Airbus Helicopters H135';
    const after = store.receive(
      observation({ id: 'h1', callsign: 'NHC47', typeCode: 'B738' }),
      view(),
    ).meta;
    assert.equal(after.typeCode, 'EC35');
    assert.equal(after.typeName, 'Airbus Helicopters H135');
    assert.equal(after.klass, 'helicopter');
    store.reset();
    const again = store.receive(
      observation({ id: 'h1', callsign: 'NHC47', typeCode: 'B738' }),
      view(),
    ).meta;
    assert.equal(again.typeCode, 'EC35');
    // No type anywhere: the emitter category classes it.
    const bare = store.receive(
      observation({ id: 'h2', category: 'A7' }),
      view(),
    ).meta;
    assert.equal(bare.typeCode, null);
    assert.equal(bare.klass, 'helicopter');
  }
});

test('a surface emitter category stands on the ground, before and after the model set loads', () => {
  const noAltitude = { baroAltitudeM: null, ellipsoidAltitudeM: null };
  for (const store of [records(), records(() => fleetSet)]) {
    for (const [id, category] of [
      ['c1', 'C1'],
      ['c2', 'C2'],
      ['c3', 'C3'],
      ['c5', 'C5'],
      ['o16', 16],
      ['o20', 20],
    ]) {
      const meta = store.receive(
        observation({ id, category, callsign: '', ...noAltitude }),
        view(),
      ).meta;
      assert.equal(meta.onGround, true, `${id} stands on the ground`);
      assert.equal(meta.altitude, 0, id);
    }
    // An aircraft category with no altitude keeps the airborne default.
    const plane = store.receive(
      observation({ id: 'a3', category: 'A3', ...noAltitude }),
      view(),
    ).meta;
    assert.equal(plane.onGround, false);
    // A feed's aircraft type on a surface category does not make it an aircraft.
    const odd = store.receive(
      observation({
        id: 'c9',
        category: 'C1',
        typeCode: 'A320',
        ...noAltitude,
      }),
      view(),
    ).meta;
    assert.equal(odd.klass, 'vehicle');
    assert.equal(odd.onGround, true);
  }
});

test('a contact reported with no course faces the way its newer fixes went', () => {
  const store = records();
  const T = 1700000000000;
  const taxi = (latitude, seconds, fields = {}) =>
    store.receive(
      observation({
        latitude,
        longitude: -97.6588,
        courseDeg: null,
        onGround: true,
        speedMps: 8,
        positionTimeMs: T + seconds * 1000,
        ...fields,
      }),
      view(),
    );
  const course = () => store.data.get('abc123').true_track;
  taxi(30.1908, 0);
  assert.equal(course(), 0, 'nothing known yet');
  // Fixes a second apart, 8 m each: they add up until 30 m are covered.
  taxi(30.19073, 1);
  taxi(30.19066, 2);
  assert.equal(course(), 0, 'under 30 m: still nothing');
  taxi(30.19059, 3);
  taxi(30.19052, 4);
  assert.ok(Math.abs(course() - 180) < 0.1, 'southbound');
  // An older fix from another feed, behind it: never turns it around.
  taxi(30.1912, 2);
  assert.ok(Math.abs(course() - 180) < 0.1, 'an older fix gives no course');
  taxi(30.1901, 8);
  assert.ok(Math.abs(course() - 180) < 0.1);
  // Standing (reported under 2 m/s) with 40 m of position noise: kept.
  taxi(30.18974, 12, { speedMps: 0.5, longitude: -97.6584 });
  assert.ok(
    Math.abs(course() - 180) < 0.1,
    'a standing contact keeps its course',
  );
  // A reported course always wins.
  taxi(30.189, 16, { courseDeg: 175 });
  assert.equal(course(), 175);
  // A reset forgets where it was: it starts again from north.
  store.reset();
  taxi(30.188, 20);
  assert.equal(course(), 0);
});

test('a low contact near the view carries the ground under it; others carry none', () => {
  const store = new FlightRecords({
    geoidHeight: () => 40,
    cachedGroundFloor: () => 1656,
    floorAltitudeM: (altitude, ground) =>
      Math.max(altitude, ground ?? -Infinity),
    fleetModels: () => null,
  });
  const denver = { latitude: 39.85, longitude: -104.67 };
  const near = { ...view(), viewerLatDeg: 39.8, viewerLonDeg: -104.7 };
  // Landing at Denver: 1,900 m above the ellipsoid over 1,656 m ground.
  const landing = store.receive(
    observation({ id: 'l1', ...denver, ellipsoidAltitudeM: 1900 }),
    near,
  ).meta;
  assert.equal(landing.groundM, 1656);
  // At cruise the ground is not read.
  const cruise = store.receive(
    observation({
      id: 'c1',
      ...denver,
      ellipsoidAltitudeM: 11000,
      baroAltitudeM: 11000,
    }),
    near,
  ).meta;
  assert.equal(cruise.groundM, null);
  // Nor from a whole-globe view over it: 23,000 km up, no floor shows.
  const globe = { ...near, viewerHeightKm: 23_000, floorWarmPoints: [] };
  const fromGlobe = store.receive(
    observation({ id: 'g1', ...denver, ellipsoidAltitudeM: 1900 }),
    globe,
  ).meta;
  assert.equal(fromGlobe.groundM, null);
  assert.deepEqual(globe.floorWarmPoints, []);
  // A parked one there is warmed from any height: its cell is read once.
  store.receive(
    observation({ id: 'p1', ...denver, onGround: true, baroAltitudeM: null }),
    globe,
  );
  assert.deepEqual(globe.floorWarmPoints, [{ lat: 39.85, lon: -104.67 }]);
  // Nor without a view to be near.
  const away = store.receive(
    observation({ id: 'a1', ...denver, ellipsoidAltitudeM: 1900 }),
    view(),
  ).meta;
  assert.equal(away.groundM, null);
});

test('TWR, GND and ground transmitters are fixed ground stations', () => {
  const store = records(() => fleetSet);
  const flying = { onGround: false, baroAltitudeM: 300, speedMps: 0 };
  // A feed's TWR or GND type, as its GRND: on the ground, whatever its height.
  for (const typeCode of ['TWR', 'GND']) {
    const meta = store.receive(
      observation({ id: typeCode, typeCode, callsign: 'RX1', ...flying }),
      view(),
    ).meta;
    assert.equal(meta.klass, 'station', typeCode);
    assert.equal(meta.onGround, true, typeCode);
    assert.equal(meta.altitude, 0, typeCode);
  }
  // A TXLU callsign, with no type or a feed's ZVEH.
  for (const typeCode of [null, 'ZVEH']) {
    const meta = store.receive(
      observation({
        id: `tx${typeCode}`,
        typeCode,
        callsign: 'TXLU04',
        ...flying,
      }),
      view(),
    ).meta;
    assert.equal(meta.klass, 'station', String(typeCode));
    assert.equal(meta.transmitter, true);
    assert.equal(meta.onGround, true);
  }
  // A TXP transmitter, as feeds send one: typed ZVEH or with no type, no
  // height, standing still and not on the ground.
  for (const typeCode of ['ZVEH', null]) {
    const meta = store.receive(
      observation({
        id: `txp${typeCode}`,
        typeCode,
        callsign: 'TXP1HAWK',
        baroAltitudeM: null,
        speedMps: 0,
        onGround: false,
      }),
      view(),
    ).meta;
    assert.equal(meta.klass, 'station', String(typeCode));
    assert.equal(meta.transmitter, true, String(typeCode));
    assert.equal(meta.onGround, true, String(typeCode));
  }
  // A feed's ground transmitter (readsb C0 adsb_icao_nt on the ground).
  const c0 = store.receive(
    observation({ id: 'c0', callsign: '', transmitter: true, onGround: true }),
    view(),
  ).meta;
  assert.equal(c0.klass, 'station');
  // ADSTEST on the ground is a test transmitter; a flying TEST1 is not.
  const test = store.receive(
    observation({ id: 'ad', callsign: 'ADSTEST', onGround: true }),
    view(),
  ).meta;
  assert.equal(test.klass, 'testtransmitter');
  const flight = store.receive(
    observation({ id: 'fl', callsign: 'TEST1', typeCode: 'A320' }),
    view(),
  ).meta;
  assert.equal(flight.klass, 'airliner');
  assert.equal(flight.transmitter, false);
});

test('a test callsign is not held as a transmitter once the callsign changes', () => {
  const store = records(() => fleetSet);
  const hide = (id) => {
    const facts = store.airframeOf(id);
    store.forget(id);
    store.keepAirframe(id, facts);
  };
  const parked = {
    id: 'b73801',
    typeCode: 'B738',
    onGround: true,
    speedMps: 0,
    baroAltitudeM: null,
  };
  const tested = store.receive(
    observation({ ...parked, callsign: 'TEST1' }),
    view(),
  ).meta;
  assert.equal(tested.klass, 'testtransmitter');
  const renamed = store.receive(
    observation({ ...parked, callsign: 'DAL123' }),
    view(),
  ).meta;
  assert.equal(renamed.klass, 'airliner');
  assert.equal(renamed.transmitter, false);
  // The same while its category is hidden.
  const hidden = { ...parked, id: 'b73802' };
  store.receive(observation({ ...hidden, callsign: 'TEST1' }), view());
  hide('b73802');
  assert.equal(
    store.receive(observation({ ...hidden, callsign: 'DAL124' }), view()).meta
      .klass,
    'airliner',
  );
  // The feed's own flag still holds, drawn or hidden, while still.
  const c0 = {
    id: 'c00001',
    callsign: '',
    onGround: true,
    speedMps: 0,
    baroAltitudeM: null,
  };
  store.receive(observation({ ...c0, transmitter: true }), view());
  const held = store.receive(observation(c0), view()).meta;
  assert.equal(held.klass, 'station');
  assert.equal(held.transmitter, true);
  hide('c00001');
  assert.equal(store.receive(observation(c0), view()).meta.klass, 'station');
  const moving = store.receive(
    observation({ ...c0, speedMps: 8 }),
    view(),
  ).meta;
  assert.equal(moving.transmitter, false);
});

test('a ground transmitter outranks a looked-up ZVEH type', () => {
  const store = records(() => fleetSet);
  const first = store.receive(
    observation({ callsign: 'TXLU11', onGround: true }),
    view(),
  ).meta;
  // The lookup answers ZVEH, as enrichment writes it.
  first.typeCode = 'ZVEH';
  first.typeLookedUp = true;
  const next = store.receive(
    observation({
      callsign: 'TXLU11',
      onGround: true,
      positionTimeMs: 1700000005000,
    }),
    view(),
  ).meta;
  assert.equal(next.typeCode, 'ZVEH');
  assert.equal(next.typeLookedUp, true);
  assert.equal(next.klass, 'station');
  // An airport vehicle with no transmitter callsign stays a vehicle.
  const car = store.receive(
    observation({
      id: 'car1',
      typeCode: 'ZVEH',
      callsign: 'FIRE2',
      onGround: true,
      speedMps: 5,
    }),
    view(),
  ).meta;
  assert.equal(car.klass, 'vehicle');
});

test('a kept airframe classes the same when its contact comes back', () => {
  const store = records();
  const meta = store.receive(observation({ typeCode: null }), view()).meta;
  assert.equal(meta.klass, 'airliner');
  meta.typeCode = 'C172';
  meta.typeLookedUp = true;
  const facts = store.airframeOf('abc123');
  store.forget('abc123');
  store.keepAirframe('abc123', facts);
  assert.equal(store.data.has('abc123'), false);
  const back = store.receive(observation({ typeCode: null }), view()).meta;
  assert.equal(back.typeCode, 'C172');
  assert.equal(back.klass, 'light');
  // Nothing to keep for a contact the records do not hold.
  assert.equal(store.airframeOf('ffffff'), null);
  store.keepAirframe('ffffff', null);
  assert.equal(store.airframes.has('ffffff'), false);
});

test('a hidden contact keeps its callsign and category through a dropout, but not across a reset', () => {
  const store = records();
  const hide = (id) => {
    const facts = store.airframeOf(id);
    store.forget(id);
    store.keepAirframe(id, facts);
  };
  const row = { id: 'e20001', callsign: 'HELI1', category: 8 };
  store.receive(observation(row), view());
  hide('e20001');
  // A report while hidden that omits both keeps the class.
  const dropout = store.receive(
    observation({ id: 'e20001', callsign: '', category: null }),
    view(),
  ).meta;
  assert.equal(dropout.callsign, 'HELI1');
  assert.equal(dropout.category, 8);
  assert.equal(dropout.klass, 'helicopter');
  hide('e20001');
  // A time jump carries what the airframe is, not its callsign or category.
  store.reset();
  const after = store.receive(
    observation({ id: 'e20001', callsign: '', category: null }),
    view(),
  ).meta;
  assert.equal(after.callsign, '');
  assert.equal(after.category, null);
  // Nothing to go on: the default airliner.
  assert.equal(after.klass, 'airliner');
});

test('a snapshot that stands for several polls counts for them, but two are needed in flight', () => {
  const judged = (likelyLanded, polls, times) => {
    const kept = records();
    kept.receive(observation(), view());
    return Array.from({ length: times }, () =>
      kept.absence('abc123', { complete: true, likelyLanded, polls }),
    );
  };
  assert.deepEqual(judged(false, 1, 3), ['stale', 'stale', 'remove']);
  assert.deepEqual(judged(false, 2, 2), ['stale', 'remove']);
  assert.deepEqual(judged(false, 4, 2), ['stale', 'remove']);
  assert.deepEqual(judged(true, 4, 1), ['remove']);
});

test('an airliner its feed types as a glider stops being one at cruise, and stays so on the approach', () => {
  const store = records();
  const report = (fields) =>
    store.receive(
      observation({
        callsign: 'SAA366',
        typeCode: 'GLID',
        category: 'B1',
        ...fields,
      }),
      view(),
    ).meta;
  const climbing = report({ speedMps: 100, baroAltitudeM: 2000 });
  assert.equal(climbing.klass, 'glider');
  const cruising = report({ speedMps: 246.9, baroAltitudeM: 9982 });
  assert.equal(cruising.klass, 'airliner');
  assert.equal(cruising.typeCode, null, 'no surface shows the wrong type');
  assert.equal(cruising.category, null);
  // The model agrees with the class: the default airliner, not a glider.
  const { model } = aircraftModelSpec(fleetSet, cruising);
  assert.equal(model, fleetSet.types.default_aircraft[0]);
  // Slower and lower, and with a report that omits the type.
  for (const fields of [
    { speedMps: 170, baroAltitudeM: 5900 },
    { speedMps: 75, baroAltitudeM: 600, typeCode: null },
    { speedMps: 70, baroAltitudeM: 300 },
  ])
    assert.equal(report(fields).klass, 'airliner');
  // The feed now names another small aircraft: no better than the first.
  const slow = { speedMps: 70, baroAltitudeM: 300 };
  const second = report({ ...slow, typeCode: 'EC35', category: 'A7' });
  assert.equal(second.klass, 'airliner');
  assert.equal(second.typeCode, null);
  assert.equal(second.category, null);
  // Kept with the airframe across a time jump.
  store.reset();
  assert.equal(report(slow).klass, 'airliner');
  // A type that can be right decides again.
  const typed = report({ typeCode: 'A333', category: 'A5' });
  assert.equal(typed.klass, 'widebody');
  assert.equal(typed.typeCode, 'A333');
});

test('a looked-up type the flight proves wrong gives way to the feed type', () => {
  const store = records();
  const fields = { typeCode: 'B738', speedMps: 100 };
  const { meta } = store.receive(observation(fields), view());
  // A lookup that answered while the aircraft was still slow.
  meta.typeCode = 'DISC';
  meta.typeLookedUp = true;
  meta.typeName = 'Discus';
  const fast = { ...fields, speedMps: 240, baroAltitudeM: 11000 };
  const dropped = store.receive(observation(fast), view()).meta;
  assert.equal(dropped.typeCode, null);
  assert.equal(dropped.typeName, null);
  const next = store.receive(observation(fast), view()).meta;
  assert.equal(next.typeCode, 'B738');
  assert.equal(next.klass, 'airliner');
});

test('a hidden airliner found not to be a glider takes no other small type from a lookup', () => {
  const store = records();
  const id = observation().id;
  const report = (fields) => store.receive(observation(fields), view()).meta;
  report({ typeCode: 'GLID', speedMps: 240, baroAltitudeM: 11000 });
  store.reset();
  store.keepLookedUpType(id, { typeCode: 'EC35', typeName: 'EC135' });
  const slow = { typeCode: 'B738', speedMps: 70, baroAltitudeM: 300 };
  const shown = report(slow);
  assert.equal(shown.typeCode, 'B738', 'the feed type is used at once');
  assert.equal(shown.typeName, null);
  store.reset();
  store.keepLookedUpType(id, { typeCode: 'A333', typeName: 'Airbus A330' });
  assert.equal(report(slow).klass, 'widebody');
});

test('a slow glider in high wave stays a glider', () => {
  const { meta } = records().receive(
    observation({ typeCode: 'GLID', speedMps: 45, baroAltitudeM: 9000 }),
    view(),
  );
  assert.equal(meta.klass, 'glider');
  assert.equal(meta.typeCode, 'GLID');
  assert.equal(meta.wrongType, null);
});
