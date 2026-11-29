import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NEARBY_DOMAINS,
  buildNearbyRing,
  clampNearbyRadiusIndex,
  hasWiderNearbyRadius,
  jumpNearbyRing,
  nearbyMemberKey,
  nearbyRadiusM,
  nextNearbyRadiusIndex,
  nextWiderNearbyRadiusM,
  previewNearbyStep,
  refreshNearbyRing,
  stepNearbyRing,
  widenNearbyRing,
} from './cockpitNearby.js';
import {
  METRES_PER_NM,
  RADAR_MAX_CONTACTS,
  RADAR_RANGES_NM,
} from './cockpitRadar.js';

const flight = (id, distanceM, extra = {}) => ({
  layerId: 'flights',
  id,
  label: id.toUpperCase(),
  distanceM,
  ...extra,
});

test('domain ladders match the aircraft, vessel and satellite specs', () => {
  assert.deepEqual(
    NEARBY_DOMAINS.aircraft.radiiM,
    [100_000, 250_000, 500_000, 1_000_000],
  );
  assert.equal(NEARBY_DOMAINS.aircraft.defaultRadiusIndex, 1);
  assert.equal(NEARBY_DOMAINS.aircraft.maxNeighbors, 24);

  assert.deepEqual(
    NEARBY_DOMAINS.vessel.radiiM,
    RADAR_RANGES_NM.map((nm) => nm * METRES_PER_NM),
  );
  assert.equal(NEARBY_DOMAINS.vessel.maxNeighbors, RADAR_MAX_CONTACTS);

  assert.deepEqual(NEARBY_DOMAINS.satellite.radiiM, [
    1_000_000,
    2_500_000,
    5_000_000,
    Infinity,
  ]);
  assert.equal(NEARBY_DOMAINS.satellite.defaultRadiusIndex, 1);
  assert.equal(NEARBY_DOMAINS.satellite.maxNeighbors, 24);

  assert.equal(nearbyRadiusM('aircraft', 1), 250_000);
  assert.equal(nextNearbyRadiusIndex('aircraft', 3), 0);
  assert.equal(clampNearbyRadiusIndex('satellite', 99), 3);
  assert.equal(hasWiderNearbyRadius('satellite', 2), true);
  assert.equal(nextWiderNearbyRadiusM('satellite', 2), Infinity);
  assert.equal(hasWiderNearbyRadius('satellite', 3), false);
  assert.equal(nextWiderNearbyRadiusM('satellite', 3), null);
});

test('buildNearbyRing anchors at slot 0, sorts nearest-first, filters by radius and caps neighbours', () => {
  const candidates = [];
  for (let i = 30; i >= 1; i -= 1) {
    candidates.push(flight(`f${i}`, i * 1_000));
  }
  candidates.push(flight('anchor', 500));
  candidates.push(flight('too-far', 300_000));
  candidates.push(flight('f1', 1_000)); // duplicate

  const ring = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('anchor', 0, { position: { x: 1, y: 2, z: 3 } }),
    candidates,
    radiusIndex: 1, // 250 km
  });

  assert.equal(ring.anchorKey, nearbyMemberKey('flights', 'anchor'));
  assert.equal(ring.cursor, 0);
  assert.equal(ring.members.length, 25); // anchor + 24 neighbours
  assert.equal(ring.members[0].id, 'anchor');
  assert.equal(ring.members[1].id, 'f1');
  assert.equal(ring.members[24].id, 'f24');
  assert.equal(
    ring.members.some((m) => m.id === 'too-far'),
    false,
  );
});

test('satellite GLOBAL rung accepts arbitrary finite distances', () => {
  const ring = buildNearbyRing({
    domain: 'satellite',
    anchor: { layerId: 'satellites', id: '25544', label: 'ISS' },
    candidates: [
      {
        layerId: 'satellites',
        id: '48274',
        label: 'CSS',
        distanceM: 12_000_000,
      },
    ],
    radiusIndex: 3, // Infinity
  });
  assert.equal(ring.radiusM, Infinity);
  assert.equal(ring.members.length, 2);
  assert.equal(ring.members[1].id, '48274');
});

test('Next visits every member once without ping-pong, and Prev retraces exact reverse', () => {
  let ring = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('swa868', 0),
    candidates: [
      flight('ual1', 10_000),
      flight('dal2', 20_000),
      flight('aal3', 30_000),
    ],
  });

  const forward = [];
  for (let i = 0; i < 4; i += 1) {
    const res = stepNearbyRing(ring, 1, { tryRide: () => true });
    assert.equal(res.ok, true);
    ring = res.ring;
    forward.push(`${ring.cursor + 1}/${ring.members.length}:${res.member.id}`);
  }
  assert.deepEqual(forward, ['2/4:ual1', '3/4:dal2', '4/4:aal3', '1/4:swa868']);

  const backward = [];
  for (let i = 0; i < 4; i += 1) {
    const res = stepNearbyRing(ring, -1, { tryRide: () => true });
    assert.equal(res.ok, true);
    ring = res.ring;
    backward.push(`${ring.cursor + 1}/${ring.members.length}:${res.member.id}`);
  }
  assert.deepEqual(backward, [
    '4/4:aal3',
    '3/4:dal2',
    '2/4:ual1',
    '1/4:swa868',
  ]);
});

test('two-member ring alternates cleanly 1/2 <-> 2/2', () => {
  let ring = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('a', 0),
    candidates: [flight('b', 10_000)],
  });
  let res = stepNearbyRing(ring, 1, { tryRide: () => true });
  ring = res.ring;
  assert.equal(ring.cursor, 1);
  assert.equal(res.member.id, 'b');
  res = stepNearbyRing(ring, 1, { tryRide: () => true });
  ring = res.ring;
  assert.equal(ring.cursor, 0);
  assert.equal(res.member.id, 'a');
});

test('refreshNearbyRing preserves slot order, enforces 2-miss & 1.1x hysteresis, protects ridden member, and repairs cursor', () => {
  let ring = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('a', 0, { position: { x: 1, y: 0, z: 0 } }),
    candidates: [
      flight('b', 50_000),
      flight('c', 100_000),
      flight('d', 150_000),
    ],
    radiusIndex: 1, // 250 km, evict > 275 km
  });
  // Ride 'd' at slot 3.
  ring = { ...ring, cursor: 3 };

  // Refresh 1: 'c' is now closer than 'b', 'b' misses once, 'd' (ridden) is missing, 'c' at 265 km (<= 1.1x), 'e' enters.
  ring = refreshNearbyRing(ring, {
    anchorPosition: { x: 2, y: 0, z: 0 },
    candidates: [
      flight('a', 0),
      flight('c', 265_000),
      flight('e', 120_000),
      flight('f', 260_000), // > R so should NOT enter as a new entrant
    ],
  });
  assert.deepEqual(
    ring.members.map((m) => m.id),
    ['a', 'b', 'c', 'd', 'e'],
  );
  assert.equal(ring.cursor, 3, 'ridden d stays at slot 3');
  assert.equal(ring.members[1].misses, 1);

  // Refresh 2: 'b' misses a 2nd time (dropped!), 'c' moves to 280 km (> 275 km, dropped!), 'd' still missing (ridden -> kept!).
  ring = refreshNearbyRing(ring, {
    candidates: [flight('a', 0), flight('c', 280_000), flight('e', 110_000)],
  });
  assert.deepEqual(
    ring.members.map((m) => m.id),
    ['a', 'd', 'e'],
  );
  assert.equal(
    ring.cursor,
    1,
    'cursor decremented twice as b and c dropped ahead of d',
  );
  assert.equal(ring.members[ring.cursor].id, 'd');
});

test('stepNearbyRing drops unrideable members and skips filtered members without dropping them', () => {
  const ring = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('a', 0),
    candidates: [
      {
        layerId: 'flights',
        id: 'b',
        label: 'B',
        distanceM: 10_000,
        aircraftClass: 'commercial',
      },
      {
        layerId: 'military',
        id: 'm1',
        label: 'M1',
        distanceM: 20_000,
        aircraftClass: 'fighter',
      },
      {
        layerId: 'military',
        id: 'm2',
        label: 'M2',
        distanceM: 30_000,
        aircraftClass: 'fighter',
      },
    ],
  });

  // Preview next with military filter sees m1.
  const nextPreview = previewNearbyStep(
    ring,
    1,
    (m) => m.layerId === 'military',
  );
  assert.equal(nextPreview?.member.id, 'm1');

  // Ride m1 fails (dropped), m2 succeeds; 'b' was filtered so stays in ring.
  const tried = [];
  const res = stepNearbyRing(ring, 1, {
    filter: (m) => m.layerId === 'military',
    tryRide: (m) => {
      tried.push(m.id);
      return m.id === 'm2';
    },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(tried, ['m1', 'm2']);
  assert.equal(res.member.id, 'm2');
  assert.deepEqual(
    res.ring.members.map((m) => m.id),
    ['a', 'b', 'm2'],
  );
  assert.equal(res.ring.cursor, 2);
});

test('widenNearbyRing walks up the ladder to first rung with a neighbour and adopts that radius', () => {
  const empty = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('a', 0),
    candidates: [],
    radiusIndex: 0, // 100 km
  });
  assert.equal(empty.members.length, 1);

  const queried = [];
  const res = widenNearbyRing({
    ring: empty,
    anchor: flight('a', 0),
    candidatesAtRadius: (radiusM) => {
      queried.push(radiusM);
      if (radiusM >= 500_000)
        return [flight('far1', 420_000), flight('far2', 490_000)];
      return [];
    },
    tryRide: () => true,
  });

  assert.equal(res.ok, true);
  assert.equal(res.widened, true);
  assert.equal(res.radiusIndex, 2); // 500 km
  assert.deepEqual(queried, [250_000, 500_000]);
  assert.equal(res.member.id, 'far1');
  assert.equal(res.ring.cursor, 1);
  assert.equal(res.ring.members.length, 3);
});

test('widenNearbyRing adopts top rung when nothing is found at any wider rung', () => {
  const empty = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('a', 0),
    candidates: [],
    radiusIndex: 1, // 250 km
  });
  const res = widenNearbyRing({
    ring: empty,
    anchor: flight('a', 0),
    candidatesAtRadius: () => [],
    tryRide: () => true,
  });
  assert.equal(res.ok, false);
  assert.equal(res.widened, true);
  assert.equal(res.radiusIndex, 3); // 1,000 km top rung
  assert.equal(hasWiderNearbyRadius('aircraft', res.radiusIndex), false);
});

test('jumpNearbyRing moves cursor for a ring member and rebuilds for a non-member', () => {
  const ring = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('a', 0),
    candidates: [flight('b', 10_000), flight('c', 20_000)],
  });

  let queried = 0;
  const inRing = jumpNearbyRing(ring, flight('c', 20_000), () => {
    queried += 1;
    return [];
  });
  assert.equal(inRing.rebuilt, false);
  assert.equal(queried, 0);
  assert.equal(inRing.ring.cursor, 2);
  assert.equal(inRing.ring.anchorKey, ring.anchorKey);

  const outOfRing = jumpNearbyRing(inRing.ring, flight('z', 0), () => {
    queried += 1;
    return [flight('z1', 5_000)];
  });
  assert.equal(outOfRing.rebuilt, true);
  assert.equal(queried, 1);
  assert.equal(outOfRing.ring.anchorKey, nearbyMemberKey('flights', 'z'));
  assert.equal(outOfRing.ring.cursor, 0);
  assert.deepEqual(
    outOfRing.ring.members.map((m) => m.id),
    ['z', 'z1'],
  );
});

test('previewNearbyStep supports multi-step lookahead (+2, +3, -2) with and without filters', () => {
  const ring = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('a', 0),
    candidates: [
      flight('b', 10_000),
      { layerId: 'military', id: 'm1', label: 'M1', distanceM: 20_000 },
      flight('c', 30_000),
      { layerId: 'military', id: 'm2', label: 'M2', distanceM: 40_000 },
    ],
  });

  assert.equal(previewNearbyStep(ring, 1)?.member.id, 'b');
  assert.equal(previewNearbyStep(ring, 2)?.member.id, 'm1');
  assert.equal(previewNearbyStep(ring, 3)?.member.id, 'c');
  assert.equal(previewNearbyStep(ring, 4)?.member.id, 'm2');
  // Never wraps back to the ridden cursor or duplicates.
  assert.equal(previewNearbyStep(ring, 5), null);
  assert.equal(previewNearbyStep(ring, -1)?.member.id, 'm2');
  assert.equal(previewNearbyStep(ring, -2)?.member.id, 'c');

  const milOnly = (m) => m.layerId === 'military';
  assert.equal(previewNearbyStep(ring, 1, milOnly)?.member.id, 'm1');
  assert.equal(previewNearbyStep(ring, 2, milOnly)?.member.id, 'm2');
  assert.equal(previewNearbyStep(ring, 3, milOnly), null);
});

test('buildNearbyRing and refreshNearbyRing reject non-finite and negative distanceM instead of coercing to 0 m', () => {
  const ring = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('anchor', 0),
    candidates: [
      flight('nan-flight', Number.NaN),
      flight('neg-flight', -10),
      flight('inf-flight', Number.POSITIVE_INFINITY),
      flight('valid-5m', 5),
    ],
    radiusIndex: 1,
  });

  assert.deepEqual(
    ring.members.map((m) => m.id),
    ['anchor', 'valid-5m'],
  );
  assert.equal(ring.members[1].distanceM, 5);

  const refreshed = refreshNearbyRing(ring, {
    candidates: [
      flight('anchor', 0),
      flight('valid-5m', 10),
      flight('nan-entrant', Number.NaN),
      flight('neg-entrant', -1),
    ],
  });
  assert.deepEqual(
    refreshed.members.map((m) => m.id),
    ['anchor', 'valid-5m'],
  );
});

test('refreshNearbyRing preserves a ridden member valid distanceM when incoming updates carry NaN, Infinity, or negative distance', () => {
  const ring = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('anchor', 0),
    candidates: [flight('ridden', 500)],
    radiusIndex: 1,
  });
  const riding = { ...ring, cursor: 1 };

  for (const invalidDistance of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
    const refreshed = refreshNearbyRing(riding, {
      riddenKey: 'flights:ridden',
      candidates: [
        flight('anchor', 0),
        { ...flight('ridden', invalidDistance), label: 'UPDATED' },
      ],
    });
    const riddenMember = refreshed.members.find((m) => m.id === 'ridden');
    assert.ok(riddenMember);
    assert.equal(
      riddenMember.distanceM,
      500,
      `invalid distance ${String(invalidDistance)} must not overwrite ridden member distanceM`,
    );
    assert.equal(riddenMember.label, 'UPDATED');
  }
});

test('buildNearbyRing applies layerFilter before the 24-neighbour cap so closer other-layer contacts cannot crowd out matches', () => {
  const candidates = [];
  for (let i = 1; i <= 25; i += 1) {
    candidates.push(flight(`f${i}`, i * 1_000));
  }
  candidates.push({
    layerId: 'military',
    id: 'm1',
    label: 'RCH99',
    distanceM: 50_000,
  });

  const unfiltered = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('anchor', 0),
    candidates,
    radiusIndex: 1,
  });
  assert.equal(unfiltered.members.length, 25);
  assert.equal(
    unfiltered.members.some((m) => m.id === 'm1'),
    false,
    '25 closer flights fill the unfiltered 24-neighbour cap',
  );

  const milFiltered = buildNearbyRing({
    domain: 'aircraft',
    anchor: flight('anchor', 0),
    candidates,
    radiusIndex: 1,
    layerFilter: 'military',
  });
  assert.equal(milFiltered.layerFilter, 'military');
  assert.deepEqual(
    milFiltered.members.map((m) => m.id),
    ['anchor', 'm1'],
  );
});
