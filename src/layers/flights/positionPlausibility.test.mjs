import test from 'node:test';
import assert from 'node:assert/strict';
import { FlightRecords } from './records.js';
import {
  POSITION_HOLD_MAX_MS,
  POSITION_JUMP_MAX_SPEED_KT,
} from '../../data/positionPlausibility.js';
import { TRAIL_CONTINUITY_MAX_SPEED_KT } from '../../data/trailContinuity.js';

// Rows from OpenSky state vectors and tracks (position source ADS-B), where a
// surface position decoded in the wrong 90° longitude window put an aircraft
// 90°, 180° or 270° from its airport at the same latitude.

function records() {
  return new FlightRecords({
    geoidHeight: () => 0,
    cachedGroundFloor: () => null,
    floorAltitudeM: (altitude) => altitude,
    fleetModels: () => null,
  });
}
const view = () => ({
  viewerLatDeg: null,
  viewerLonDeg: null,
  trackedId: null,
  floorWarmPoints: [],
});
const T = 1795898845000;
const SEC = 1000;
const observation = (fields = {}) => ({
  id: 'abd9b6',
  reference: 'abd9b6',
  callsign: 'SWA2929',
  baroAltitudeM: 342.9,
  ellipsoidAltitudeM: null,
  onGround: false,
  speedMps: 73.6,
  courseDeg: 90,
  ...fields,
});
const fix = (lon, lat, ms, fields = {}) =>
  observation({ longitude: lon, latitude: lat, positionTimeMs: ms, ...fields });

/** One snapshot holding `rows`, read in order; returns each row's result. */
function poll(store, ms, rows) {
  store.beginSnapshot(ms, rows);
  return rows.map((row) => store.receive(row, view()));
}

test('a position is held past the speed a trail lifts the pen at', () => {
  assert.equal(POSITION_JUMP_MAX_SPEED_KT, TRAIL_CONTINUITY_MAX_SPEED_KT);
});

test('a fix 90° off is held at the last position until the next fix decides', () => {
  const store = records();
  const [a] = poll(store, T, [fix(-112.0201, 33.4311, T)]);
  assert.equal(a.meta.rawLon, -112.0201);
  assert.equal(a.meta.positionUnconfirmed, false);

  // 90° east, 10 s later: 8,300 km at 1,600,000 kt.
  const [b] = poll(store, T + 10 * SEC, [fix(-22.0201, 33.4311, T + 10 * SEC)]);
  assert.equal(b.meta.rawLon, -112.0201, 'held at A');
  assert.equal(b.meta.rawLat, 33.4311);
  assert.equal(b.meta.positionUnconfirmed, true);
  assert.equal(b.fixEpochMs, T, 'no new report: history and trail hold');
  assert.equal(b.meta.newestFixMs, T);

  // 53 s after A, on from A: B is dropped and A to C is accepted.
  const [c] = poll(store, T + 53 * SEC, [fix(-111.9714, 33.432, T + 53 * SEC)]);
  assert.equal(c.meta.rawLon, -111.9714);
  assert.equal(c.meta.rawLat, 33.432);
  assert.equal(c.meta.positionUnconfirmed, false);
  assert.equal(c.fixEpochMs, T + 53 * SEC);
  assert.equal(c.meta.positionCandidate, null);
  assert.deepEqual(JSON.parse(JSON.stringify(c.meta)), c.meta);
});

test('a jump the next fix agrees with is accepted', () => {
  const store = records();
  poll(store, T, [fix(-112.0201, 33.4311, T)]);
  const [b] = poll(store, T + 10 * SEC, [fix(-22.0201, 33.4311, T + 10 * SEC)]);
  assert.equal(b.meta.rawLon, -112.0201);
  // 10 s on from B at 143 kt.
  const [b2] = poll(store, T + 20 * SEC, [
    fix(-22.0121, 33.4312, T + 20 * SEC),
  ]);
  assert.equal(b2.meta.rawLon, -22.0121);
  assert.equal(b2.meta.positionUnconfirmed, false);
  assert.equal(b2.fixEpochMs, T + 20 * SEC);
  // The confirmed jump breaks the trail there; the next fix does not.
  assert.equal(b2.meta.positionJumped, true);
  const [b3] = poll(store, T + 30 * SEC, [
    fix(-22.0041, 33.4313, T + 30 * SEC),
  ]);
  assert.equal(b3.meta.positionJumped, false);
});

test('a held fix re-sent with the same position time keeps holding, until it has been held two minutes', () => {
  // N216ST, first fixed 270° from Scottsdale (alone, so not flagged), then
  // reporting its real place, parked, the feed re-sending that same fix.
  const store = records();
  poll(store, T, [fix(158.096, 33.6286, T)]);
  const real = fix(-111.904, 33.6286, T + 30 * SEC);
  const [held] = poll(store, T + 30 * SEC, [real]);
  assert.equal(held.meta.rawLon, 158.096);
  assert.equal(held.meta.positionUnconfirmed, true);
  // The same snapshot read again decides nothing.
  const [reread] = poll(store, T + 30 * SEC, [real]);
  assert.equal(reread.meta.rawLon, 158.096);
  assert.equal(reread.meta.positionUnconfirmed, true);
  // Newer snapshots re-send it with the same position time: no new fix.
  for (const s of [60, 90, 120]) {
    const [resent] = poll(store, T + s * SEC, [real]);
    assert.equal(resent.meta.rawLon, 158.096, `${s} s`);
    assert.equal(resent.meta.positionUnconfirmed, true, `${s} s`);
  }
  // Held two minutes: a relocation the feed keeps re-sending is believed.
  assert.equal(POSITION_HOLD_MAX_MS, 120 * SEC);
  const [confirmed] = poll(store, T + 150 * SEC, [real]);
  assert.equal(confirmed.meta.rawLon, -111.904);
  assert.equal(confirmed.meta.positionUnconfirmed, false);
  assert.equal(confirmed.meta.positionCandidate, null);
  assert.equal(confirmed.meta.positionJumped, true);
  assert.equal(confirmed.fixEpochMs, T + 30 * SEC);
});

test('a bad fix re-sent with the same position time does not confirm it, so the real fix after it is taken at once', () => {
  // A parked aircraft at a small field (no traffic for the quadrant check)
  // gets one surface fix 90° off, which the feed re-sends.
  const store = records();
  const parked = { onGround: true, baroAltitudeM: null, speedMps: 0 };
  poll(store, T, [fix(-111.904, 33.6286, T, parked)]);
  const bad = fix(-21.904, 33.6286, T + 30 * SEC, parked);
  assert.equal(poll(store, T + 30 * SEC, [bad])[0].meta.rawLon, -111.904);
  const [resent] = poll(store, T + 60 * SEC, [bad]);
  assert.equal(resent.meta.rawLon, -111.904, 'a re-send is no new fix');
  assert.equal(resent.meta.positionUnconfirmed, true);
  assert.equal(resent.fixEpochMs, T, 'history and trail hold');
  // The real fix comes back: taken at once, never held.
  const [back] = poll(store, T + 90 * SEC, [
    fix(-111.9041, 33.6286, T + 90 * SEC, parked),
  ]);
  assert.equal(back.meta.rawLon, -111.9041);
  assert.equal(back.meta.positionUnconfirmed, false);
  assert.equal(back.meta.positionCandidate, null);
  assert.equal(back.meta.positionJumped, false);
});

test("a held fix keeps the accepted speed, track and climb, not the held report's", () => {
  const store = records();
  const cruise = { baroAltitudeM: 10668, speedMps: 250, courseDeg: 90 };
  poll(store, T, [fix(-30, 45, T, { ...cruise, verticalRateMps: 0 })]);
  // 90° off, turned round and climbing.
  const [held] = poll(store, T + 30 * SEC, [
    fix(60, 45, T + 30 * SEC, {
      ...cruise,
      speedMps: 120,
      courseDeg: 270,
      verticalRateMps: 15,
    }),
  ]);
  assert.equal(held.meta.rawLon, -30);
  assert.ok(held.meta.positionCandidate);
  assert.equal(held.meta.velocity, 250);
  assert.equal(held.meta.true_track, 90);
  assert.equal(held.meta.verticalRate, 0);
  // Its next real fix brings its own.
  const [next] = poll(store, T + 60 * SEC, [
    fix(-29.86, 45, T + 60 * SEC, { ...cruise, courseDeg: 95 }),
  ]);
  assert.equal(next.meta.true_track, 95);
});

test('a fix after a feed-estimated position is taken at once', () => {
  const store = records();
  const cruise = { baroAltitudeM: 10668, speedMps: 250 };
  poll(store, T, [fix(-30, 45, T, { ...cruise, estimated: true })]);
  // 120 km on, 30 s later: faster than an aircraft flies from the estimate.
  const [real] = poll(store, T + 30 * SEC, [
    fix(-28.8, 45.6, T + 30 * SEC, cruise),
  ]);
  assert.equal(real.meta.rawLon, -28.8);
  assert.equal(real.meta.positionUnconfirmed, false);
  assert.equal(real.meta.positionCandidate, null);
});

test('following the clock, a fix is taken as reported', () => {
  const store = records();
  const clock = { ...view(), followsClock: true };
  store.beginSnapshot(T, []);
  store.receive(fix(-112.0201, 33.4311, T), clock);
  store.beginSnapshot(T + 10 * SEC, []);
  const b = store.receive(fix(-22.0201, 33.4311, T + 10 * SEC), clock);
  assert.equal(b.meta.rawLon, -22.0201);
  assert.equal(b.meta.positionCandidate, null);
  assert.equal(b.meta.positionUnconfirmed, false);
  assert.equal(b.fixEpochMs, T + 10 * SEC);
});

test('a jump that neither the old position nor the candidate explains becomes the new candidate', () => {
  const store = records();
  poll(store, T, [fix(-112.0201, 33.4311, T)]);
  poll(store, T + 10 * SEC, [fix(-22.0201, 33.4311, T + 10 * SEC)]);
  const [x] = poll(store, T + 20 * SEC, [fix(67.98, 33.4311, T + 20 * SEC)]);
  assert.equal(x.meta.rawLon, -112.0201);
  assert.equal(x.meta.positionUnconfirmed, true);
  const [y] = poll(store, T + 30 * SEC, [fix(67.99, 33.4311, T + 30 * SEC)]);
  assert.equal(y.meta.rawLon, 67.99, 'two agreeing fixes win');
});

test('a contact re-acquired 600 km on after a 40-minute oceanic gap moves there at once', () => {
  const store = records();
  const cruise = { baroAltitudeM: 10668, speedMps: 250, onGround: false };
  poll(store, T, [fix(-30, 50, T, cruise)]);
  // 600 km east along 50° N.
  const lon = -30 + 600 / (111.195 * Math.cos((50 * Math.PI) / 180));
  const [back] = poll(store, T + 40 * 60 * SEC, [
    fix(lon, 50, T + 40 * 60 * SEC, cruise),
  ]);
  assert.equal(back.meta.rawLon, lon);
  assert.equal(back.meta.positionUnconfirmed, false);
});

test('a real 99-minute coverage gap (CSH847 over the South China Sea) passes', () => {
  const store = records();
  const cruise = { id: '7815ec', baroAltitudeM: 9144, speedMps: 230 };
  poll(store, 1795891137 * SEC, [
    fix(112.1208, 21.9819, 1795891137 * SEC, cruise),
  ]);
  const [back] = poll(store, 1795897087 * SEC, [
    fix(102.139, 14.8706, 1795897087 * SEC, cruise),
  ]);
  assert.equal(back.meta.rawLon, 102.139);
  assert.equal(back.meta.positionUnconfirmed, false);
});

test('a short hop within 25 km is never held, however short the interval', () => {
  const store = records();
  poll(store, T, [fix(-112.0201, 33.4311, T)]);
  // 20 km in the same second: dt floors at 5 s, still never held under 25 km.
  const [b] = poll(store, T + 1 * SEC, [fix(-111.806, 33.4311, T + 1 * SEC)]);
  assert.equal(b.meta.rawLon, -111.806);
  assert.equal(b.meta.positionUnconfirmed, false);
});

// Phoenix Goodyear, 28 Nov (OpenSky): VAR488 on the ground 270° (+90°) of
// longitude from the strip where these low contacts sat.
const goodyear = [
  ['a84680', -112.3679, 33.4265, null, true, 2.91],
  ['aab209', -112.3652, 33.4313, null, true, 3.86],
  ['a61b51', -112.3728, 33.4261, 289.56, false, 44.67],
  ['a915de', -112.3873, 33.4104, 441.96, false, 52.38],
  ['a68902', -112.351, 33.4487, 502.92, false, 40.97],
].map(([id, lon, lat, baro, onGround, speed]) =>
  fix(lon, lat, T, {
    id,
    reference: id,
    callsign: '',
    baroAltitudeM: baro,
    onGround,
    speedMps: speed,
  }),
);
const var488 = (fields = {}) =>
  fix(157.6371, 33.4325, T, {
    id: 'a60665',
    reference: 'a60665',
    callsign: 'VAR488',
    baroAltitudeM: null,
    onGround: true,
    speedMps: 2.06,
    ...fields,
  });
const unconfirmed = (results) =>
  Object.fromEntries(
    results.map((r) => [r.icao24, r.meta.positionUnconfirmed]),
  );

test('a lone ground contact 90° from three or more low contacts at its latitude is unconfirmed', () => {
  const store = records();
  const flags = unconfirmed(poll(store, T, [...goodyear, var488()]));
  assert.equal(flags.a60665, true);
  for (const row of goodyear) assert.equal(flags[row.id], false, row.id);
  // The flag lives with the snapshot: alone, the next one clears it.
  const [later] = poll(store, T + 30 * SEC, [
    var488({ positionTimeMs: T + 30 * SEC }),
  ]);
  assert.equal(later.meta.positionUnconfirmed, false);
});

test('a counterpart at 180° or −90° counts too', () => {
  for (const shift of [180, -90]) {
    const store = records();
    const lon = ((-112.3637 - shift + 540) % 360) - 180;
    const flags = unconfirmed(
      poll(store, T, [...goodyear, var488({ longitude: lon })]),
    );
    assert.equal(flags.a60665, true, `shift ${shift}`);
  }
});

test('a lone remote strip with no busy counterpart is not flagged', () => {
  const store = records();
  // A bush strip in Alaska; the Goodyear traffic is nowhere near ±90°/180° of it.
  const strip = fix(-150.1, 61.6, T, {
    id: 'a00001',
    reference: 'a00001',
    onGround: true,
    baroAltitudeM: null,
    speedMps: 0,
  });
  const flags = unconfirmed(poll(store, T, [...goodyear, strip]));
  assert.equal(flags.a00001, false);
});

test('two low contacts fewer than three: a counterpart needs at least three', () => {
  const store = records();
  // Other traffic far off, so the snapshot is not too small to check.
  const elsewhere = [10, 10.001, 10.002].map((lon, n) =>
    fix(lon, 50, T, { id: `e${n}`, reference: `e${n}`, onGround: true }),
  );
  const flags = unconfirmed(
    poll(store, T, [...elsewhere, ...goodyear.slice(0, 2), var488()]),
  );
  assert.equal(flags.a60665, false);
  // A third makes it.
  const three = unconfirmed(
    poll(records(), T, [...elsewhere, ...goodyear.slice(0, 3), var488()]),
  );
  assert.equal(three.a60665, true);
});

test('cruising contacts are never considered, at either end', () => {
  const cruise = { onGround: false, baroAltitudeM: 10668, speedMps: 230 };
  // A lone FL350 contact at VAR488's spot.
  let store = records();
  let flags = unconfirmed(poll(store, T, [...goodyear, var488(cruise)]));
  assert.equal(flags.a60665, false);
  // A lone ground contact whose counterpart holds only cruising traffic.
  store = records();
  const high = goodyear.map((row) => ({ ...row, ...cruise }));
  flags = unconfirmed(poll(store, T, [...high, var488()]));
  assert.equal(flags.a60665, false);
  // Low but fast (a departure at 250 kt) is not low.
  store = records();
  flags = unconfirmed(
    poll(store, T, [
      ...goodyear,
      var488({ onGround: false, baroAltitudeM: 900, speedMps: 130 }),
    ]),
  );
  assert.equal(flags.a60665, false);
});

/** `count` low contacts at VAR488's stand, ids s0, s1, … */
const stand = (count) =>
  Array.from({ length: count }, (_, n) =>
    var488({
      id: `s${n}`,
      reference: `s${n}`,
      longitude: 157.6371 + n * 0.0004,
    }),
  );
const flagged = (rows) =>
  Object.entries(unconfirmed(poll(records(), T, rows)))
    .filter(([, doubt]) => doubt)
    .map(([id]) => id)
    .sort();

test('a group at a stand is flagged only when fewer than its counterpart, and at most three', () => {
  // Two or three here, five at the counterpart: flagged.
  assert.deepEqual(flagged([...goodyear, ...stand(2)]), ['s0', 's1']);
  assert.deepEqual(flagged([...goodyear, ...stand(3)]), ['s0', 's1', 's2']);
  // Three here, three there: not fewer.
  assert.deepEqual(flagged([...goodyear.slice(0, 3), ...stand(3)]), []);
  // Four here: busy in its own right.
  assert.deepEqual(flagged([...goodyear, ...stand(4)]), []);
});

// Scottsdale, 28 Nov (OpenSky): N216ST and EJA579 both fixed 270° (+90°) of
// longitude from the field, where three low contacts sat.
const scottsdale = [
  ['a594fa', -111.9111, 33.6246, 441.96, true, 0],
  ['a6aaf5', -111.9117, 33.6209, null, true, 6.17],
  ['0d055f', -111.9157, 33.621, null, true, 0],
].map(([id, lon, lat, baro, onGround, speed]) =>
  fix(lon, lat, T, {
    id,
    reference: id,
    callsign: '',
    baroAltitudeM: baro,
    onGround,
    speedMps: speed,
  }),
);
const pair = (shift, ms) => [
  fix(158.096 + shift, 33.6286, ms, {
    id: 'a1d16e',
    reference: 'a1d16e',
    callsign: 'N216ST',
    baroAltitudeM: null,
    onGround: true,
    speedMps: 46.3,
  }),
  fix(158.0914 + shift, 33.6256, ms, {
    id: 'a77147',
    reference: 'a77147',
    callsign: 'EJA579',
    baroAltitudeM: 449.58,
    onGround: true,
    speedMps: 7.2,
  }),
];

test('a pair fixed into the same wrong quadrant are both flagged, and their next real fixes are taken at once', () => {
  const store = records();
  const first = unconfirmed(poll(store, T, [...scottsdale, ...pair(0, T)]));
  assert.equal(first.a1d16e, true);
  assert.equal(first.a77147, true);
  for (const row of scottsdale) assert.equal(first[row.id], false, row.id);
  const next = poll(store, T + 30 * SEC, [
    ...scottsdale,
    ...pair(-270, T + 30 * SEC),
  ]).slice(-2);
  for (const r of next) {
    assert.ok(r.meta.rawLon < -111.9, r.icao24);
    assert.equal(r.meta.positionUnconfirmed, false, r.icao24);
    assert.equal(r.meta.positionCandidate, null, r.icao24);
  }
});

test('a flagged first fix does not hold the next fix that moves away from it', () => {
  const store = records();
  const [first] = poll(store, T, [...goodyear, var488()]).slice(-1);
  assert.equal(first.meta.positionUnconfirmed, true);
  const [moved] = poll(store, T + 30 * SEC, [
    ...goodyear,
    var488({ longitude: -112.3637, positionTimeMs: T + 30 * SEC }),
  ]).slice(-1);
  assert.equal(moved.meta.rawLon, -112.3637);
  assert.equal(moved.meta.positionUnconfirmed, false);
});

// OpenSky's track of SWA2929 leaving Phoenix runway 08: its first point is
// 90° east of the runway; the next, 53 s later, continues the real one.
// [time s, lat, lon, baro m, track, on ground]
const SWA2929 = [
  [1795898845, 33.4311, -22.0201, 304, 90, false],
  [1795898845, 33.4311, -22.0201, 304, 90, false],
  [1795898898, 33.432, -111.9714, 609, 86, false],
  [1795898921, 33.4333, -111.9473, 609, 86, false],
  [1795898951, 33.4351, -111.9099, 914, 86, false],
  [1795898965, 33.4362, -111.8912, 1219, 86, false],
  [1795898973, 33.437, -111.88, 1219, 82, false],
  [1795898980, 33.4386, -111.8706, 1219, 76, false],
  [1795898988, 33.4413, -111.8594, 1219, 70, false],
  [1795898994, 33.4444, -111.8505, 1524, 65, false],
  [1795899009, 33.4532, -111.8294, 1524, 63, false],
  [1795899024, 33.4613, -111.8098, 1828, 63, false],
  [1795899047, 33.4742, -111.779, 2133, 63, false],
];
const inPhoenix = (meta) =>
  meta.rawLon > -112.1 &&
  meta.rawLon < -111.2 &&
  meta.rawLat > 33.3 &&
  meta.rawLat < 33.8;
// Phoenix Sky Harbor traffic on the ground at the same time.
const phx = [
  ['a1', -112.0101, 33.4342],
  ['a2', -112.0042, 33.4297],
  ['a3', -111.9985, 33.4361],
  ['a4', -112.0213, 33.4318],
].map(([id, lon, lat]) => ({
  id,
  lon,
  lat,
}));

test('replaying the SWA2929 track ends at Phoenix-area positions only', () => {
  for (const withTraffic of [false, true]) {
    const store = records();
    const drawn = [];
    for (const [s, lat, lon, baro, track, onGround] of SWA2929) {
      const ms = s * SEC;
      const traffic = withTraffic
        ? phx.map((p) =>
            fix(p.lon, p.lat, ms, {
              id: p.id,
              reference: p.id,
              callsign: '',
              onGround: true,
              baroAltitudeM: null,
              speedMps: 3,
            }),
          )
        : [];
      const row = fix(lon, lat, ms, {
        baroAltitudeM: baro,
        courseDeg: track,
        onGround,
      });
      const results = poll(store, ms + 5 * SEC, [...traffic, row]);
      drawn.push(results.at(-1).meta);
    }
    const label = withTraffic ? 'with Phoenix traffic' : 'alone';
    // From the third Phoenix fix on, every accepted position is in Phoenix.
    for (const meta of drawn.slice(3))
      assert.ok(inPhoenix(meta), `${label}: ${meta.rawLon}, ${meta.rawLat}`);
    assert.ok(inPhoenix(drawn.at(-1)));
    assert.equal(drawn.at(-1).positionUnconfirmed, false);
    // Drawn outside Phoenix only while its position is in doubt, and with
    // Phoenix traffic in the snapshot the bad first fix is in doubt at once.
    for (const meta of drawn.slice(2))
      if (!inPhoenix(meta)) assert.equal(meta.positionUnconfirmed, true);
    if (withTraffic) {
      assert.equal(drawn[0].positionUnconfirmed, true, label);
      assert.ok(inPhoenix(drawn[2]), 'a flagged fix does not hold the next');
    }
  }
});

test('following the clock, no quadrant flag applies either', () => {
  const rows = [...goodyear, var488()];
  // Live, the same snapshot flags VAR488.
  assert.equal(unconfirmed(poll(records(), T, rows)).a60665, true);
  const store = records();
  store.beginSnapshot(T, rows);
  const flags = Object.fromEntries(
    rows.map((row) => {
      const r = store.receive(row, { ...view(), followsClock: true });
      return [r.icao24, r.meta.positionUnconfirmed];
    }),
  );
  assert.equal(flags.a60665, false);
  for (const row of goodyear) assert.equal(flags[row.id], false, row.id);
});

test('a simulated contact’s fix 80 km on in 15 s is taken as reported; a real one’s is held', () => {
  // 0.86° of longitude at 33.4°N: about 80 km, over 10,000 kt in 15 s.
  const run = (simulated) => {
    const store = records();
    poll(store, T, [fix(-112.0201, 33.4311, T, { simulated })]);
    const [b] = poll(store, T + 15 * SEC, [
      fix(-111.1601, 33.4311, T + 15 * SEC, { simulated }),
    ]);
    return b;
  };
  const sim = run(true);
  assert.equal(sim.meta.rawLon, -111.1601);
  assert.equal(sim.meta.positionCandidate, null);
  assert.equal(sim.meta.positionUnconfirmed, false);
  assert.equal(sim.meta.positionJumped, false);
  assert.equal(sim.fixEpochMs, T + 15 * SEC);

  const real = run(false);
  assert.equal(real.meta.rawLon, -112.0201, 'held at the last position');
  assert.equal(real.meta.positionUnconfirmed, true);
  assert.equal(real.fixEpochMs, T);
});

test('a simulated contact is never in quadrant doubt', () => {
  const rows = [...goodyear, var488()];
  const simulatedRows = rows.map((row) =>
    row.id === 'a60665' ? { ...row, simulated: true } : row,
  );
  assert.equal(unconfirmed(poll(records(), T, rows)).a60665, true);
  assert.equal(unconfirmed(poll(records(), T, simulatedRows)).a60665, false);
});
