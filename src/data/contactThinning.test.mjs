import test from 'node:test';
import assert from 'node:assert/strict';
import { fromDegrees } from '../geo/ellipsoid.js';
import { createContactIcons } from './aircraftIconLayer.js';
import {
  ContactThinner,
  FLIGHT_GROUND_DROP_ALT_M,
  THINNING_TIERS,
  computeFlightThinningRank,
  computeVesselThinningRank,
  contactThinningHash,
  isFlightEligibleForTier,
  isVesselEligibleForTier,
  selectThinningTier,
} from './contactThinning.js';

test('selectThinningTier applies +-10% hysteresis across every boundary', () => {
  assert.equal(selectThinningTier(50_000), 0);
  assert.equal(selectThinningTier(140_000), 1);
  assert.equal(selectThinningTier(650_000), 2);
  assert.equal(selectThinningTier(2_200_000), 3);
  assert.equal(selectThinningTier(7_500_000), 4);

  // Ascending -> descending hysteresis holds tier until below exitM.
  assert.equal(selectThinningTier(7_000_000, 4), 4);
  assert.equal(selectThinningTier(6_749_999, 4), 3);
  assert.equal(selectThinningTier(2_000_000, 3), 3);
  assert.equal(selectThinningTier(1_949_999, 3), 2);
  assert.equal(selectThinningTier(600_000, 2), 2);
  assert.equal(selectThinningTier(579_999, 2), 1);
  assert.equal(selectThinningTier(125_000, 1), 1);
  assert.equal(selectThinningTier(119_999, 1), 0);

  // Non-finite or negative heights safely default to full detail.
  assert.equal(selectThinningTier(NaN, 4), 0);
  assert.equal(selectThinningTier(-50, 2), 0);
});

test('flight ranking prioritizes emergency, military, heavy, and commercial over GA and ground', () => {
  const emergency = computeFlightThinningRank({
    klass: 'light',
    emergency: { severity: 'emergency' },
  });
  const military = computeFlightThinningRank(
    { klass: 'fastjet', callsign: 'RCH123', altitude: 11_000 },
    { isMilitary: true },
  );
  const widebody = computeFlightThinningRank({
    klass: 'widebody',
    callsign: 'BAW117',
    altitude: 11_500,
    routeOrigin: 'LHR',
    routeDestination: 'JFK',
  });
  const airliner = computeFlightThinningRank({
    klass: 'airliner',
    callsign: 'DAL42',
    altitude: 10_500,
  });
  const unenrichedJet = computeFlightThinningRank({
    klass: 'unknown',
    callsign: 'UAL88',
    altitude: 10_800,
    velocity: 230,
  });
  const bizjet = computeFlightThinningRank({
    klass: 'bizjet',
    callsign: 'N123AB',
    altitude: 12_000,
  });
  const light = computeFlightThinningRank({
    klass: 'light',
    callsign: 'N99812',
    altitude: 1_500,
  });
  const grounded = computeFlightThinningRank({
    klass: 'airliner',
    onGround: true,
    callsign: 'AAL1',
  });

  assert.equal(emergency, 100);
  assert.ok(military > widebody);
  assert.ok(widebody > airliner);
  assert.ok(airliner > bizjet);
  assert.ok(unenrichedJet > bizjet);
  assert.ok(bizjet > light);
  assert.ok(light > grounded);
});

test('flight eligibility drops ground, GA, and helicopters progressively while respecting user category filters', () => {
  const grounded = { klass: 'airliner', onGround: true };
  const light = { klass: 'light', altitude: 1_800, velocity: 55 };
  const heli = { klass: 'helicopter', altitude: 600, velocity: 45 };
  const airliner = { klass: 'airliner', altitude: 10_500, velocity: 230 };
  const militaryHeli = { klass: 'helicopter', altitude: 600, military: true };

  assert.equal(isFlightEligibleForTier(grounded, 1, 200_000), true);
  assert.equal(
    isFlightEligibleForTier(grounded, 1, FLIGHT_GROUND_DROP_ALT_M),
    false,
  );
  assert.equal(isFlightEligibleForTier(light, 1, 300_000), true);
  assert.equal(isFlightEligibleForTier(light, 2, 1_000_000), false);
  assert.equal(isFlightEligibleForTier(heli, 2, 1_000_000), true);
  assert.equal(isFlightEligibleForTier(heli, 3, 3_000_000), false);
  assert.equal(
    isFlightEligibleForTier(militaryHeli, 4, 20_000_000, { isMilitary: true }),
    true,
  );
  assert.equal(isFlightEligibleForTier(airliner, 4, 20_000_000), true);

  // Explicit narrowed category filter (no primary categories visible) preserves light class.
  assert.equal(
    isFlightEligibleForTier(light, 4, 20_000_000, {
      primaryCategoriesShown: false,
    }),
    true,
  );
  // Hiding an unrelated category while primary categories remain on keeps light suppressed.
  assert.equal(
    isFlightEligibleForTier(light, 4, 20_000_000, {
      primaryCategoriesShown: true,
    }),
    false,
  );
});

test('vessel ranking and eligibility prioritize underway major shipping and never misclassify null speed as moored', () => {
  const warship = computeVesselThinningRank(
    { name: 'USS ARLEIGH BURKE', length: 155, speed: 18 },
    'military',
  );
  const vlcc = computeVesselThinningRank(
    { name: 'FRONT ALTAIR', length: 280, speed: 14, destination: 'ROTTERDAM' },
    'tanker',
  );
  const cargoUnderway = computeVesselThinningRank(
    { name: 'EVER GIVEN', length: 400, speed: 15, destination: 'SUEZ' },
    'cargo',
  );
  const cargoNullSpeed = computeVesselThinningRank(
    { name: 'MAERSK MC-KINNEY', length: 399, speed: null },
    'cargo',
  );
  const cargoMoored = computeVesselThinningRank(
    { name: 'BERTHED CARGO', length: 180, speed: 0 },
    'cargo',
  );
  const fishing = computeVesselThinningRank(
    { name: 'TRAWLER', length: 22, speed: 6 },
    'fishing',
  );
  const yacht = computeVesselThinningRank(
    { name: 'SUNSEEKER', length: 14, speed: 8 },
    'pleasure',
  );

  assert.ok(vlcc > cargoMoored);
  assert.ok(cargoUnderway > fishing);
  assert.ok(warship > fishing);
  assert.ok(cargoNullSpeed > cargoMoored);
  assert.ok(fishing > yacht);

  // Null speed must remain eligible at Globe scale for cargo/tanker.
  assert.equal(
    isVesselEligibleForTier({ speed: null, length: 220 }, 'cargo', 4),
    true,
  );
  assert.equal(
    isVesselEligibleForTier({ speed: 0.1, length: 220 }, 'cargo', 2),
    false,
  );
  assert.equal(
    isVesselEligibleForTier({ speed: 8, length: 24 }, 'fishing', 2),
    false,
  );
  assert.equal(
    isVesselEligibleForTier({ speed: 8, length: 24 }, 'fishing', 4, {
      primaryCategoriesShown: false,
    }),
    true,
  );
  assert.equal(
    isVesselEligibleForTier({ speed: 8, length: 24 }, 'fishing', 4, {
      primaryCategoriesShown: true,
    }),
    false,
  );
});

test('dense Europe corridor collapses cleanly while sparse Pacific/Polar contacts survive 100%', () => {
  const thinner = new ContactThinner('flights', { minFleetToThin: 0 });
  const contacts = [];

  // 400 dense European flights packed across central Europe (lat 46..54, lon 2..16).
  for (let i = 0; i < 400; i += 1) {
    const lat = 46 + (i % 20) * 0.4;
    const lon = 2 + Math.floor(i / 20) * 0.7;
    const pos = fromDegrees(lon, lat, 10_500);
    const id = `eu-${i}`;
    contacts.push({
      id,
      pos,
      score: i % 10 === 0 ? 80 : 50,
      hash: contactThinningHash(id),
      region: 'eu',
      exempt: i === 333, // e.g., Spotlight or tracked flight
    });
  }

  // 6 sparse lone contacts across Pacific, South America, Sahara, Polar, South Indian Ocean.
  const sparseCoords = [
    [15, -155],
    [-22, -62],
    [22, 12],
    [78, -35],
    [-38, 72],
    [62, 128],
  ];
  for (let i = 0; i < sparseCoords.length; i += 1) {
    const [lat, lon] = sparseCoords[i];
    const id = `sparse-${i}`;
    contacts.push({
      id,
      pos: fromDegrees(lon, lat, 10_500),
      score: 40,
      hash: contactThinningHash(id),
      region: 'sparse',
      exempt: false,
    });
  }

  // Globe scale (20,000 km -> Tier 4, L=4, 1 per ~625 km cell)
  assert.equal(thinner.beginPass(contacts.length, 20_000_000), true);
  assert.equal(thinner.tier, 4);
  for (let i = 0; i < contacts.length; i += 1) {
    const c = contacts[i];
    if (c.exempt) thinner.keepExempt(i);
    else thinner.offer(i, c.pos.x, c.pos.y, c.pos.z, c.score, c.hash);
  }
  thinner.finishPass();

  let euKept = 0;
  let sparseKept = 0;
  const globeWinners = new Set();
  for (let i = 0; i < contacts.length; i += 1) {
    if (thinner.keepMask[i] === 1) {
      globeWinners.add(i);
      if (contacts[i].region === 'eu') euKept += 1;
      else sparseKept += 1;
    }
  }

  assert.equal(thinner.keepMask[333], 1, 'exempt contact always survives');
  assert.equal(
    sparseKept,
    sparseCoords.length,
    'every lone sparse-theater contact survives',
  );
  assert.ok(
    euKept >= 4 && euKept <= 20,
    `dense Europe compresses from 400 to a calm grid (got ${euKept})`,
  );

  // Monotonic zoom nesting: descending from Globe (Tier 4, L=4) -> Continental
  // (Tier 3, L=5) -> Country (Tier 2, L=6) preserves EVERY coarser winner.
  for (const altM of [3_000_000, 1_000_000, 200_000]) {
    assert.equal(thinner.beginPass(contacts.length, altM), true);
    for (let i = 0; i < contacts.length; i += 1) {
      const c = contacts[i];
      if (c.exempt) thinner.keepExempt(i);
      else thinner.offer(i, c.pos.x, c.pos.y, c.pos.z, c.score, c.hash);
    }
    thinner.finishPass();
    for (const idx of globeWinners) {
      assert.equal(
        thinner.keepMask[idx],
        1,
        `Globe winner #${idx} must survive descent to ${altM} m`,
      );
    }
  }

  // Tier 0 (< 120 km): full detail, thinning inactive.
  assert.equal(thinner.beginPass(contacts.length, 50_000), false);
  assert.equal(thinner.tier, 0);
  assert.equal(thinner.keptCount, contacts.length);
});

test('ContactThinner keeps steady-state allocations at zero bytes across repeated solves', () => {
  const thinner = new ContactThinner('flights', {
    minFleetToThin: 0,
    initialCapacity: 1024,
  });
  const count = 1500;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const zs = new Float64Array(count);
  const scores = new Int32Array(count);
  const hashes = new Uint32Array(count);
  for (let i = 0; i < count; i += 1) {
    const pos = fromDegrees(
      -125 + (i % 60) * 1.1,
      25 + Math.floor(i / 60) * 0.9,
      10_000,
    );
    xs[i] = pos.x;
    ys[i] = pos.y;
    zs[i] = pos.z;
    scores[i] = (i * 17) % 90;
    hashes[i] = contactThinningHash(`f-${i}`);
  }

  const runSolve = (altM) => {
    thinner.beginPass(count, altM);
    for (let i = 0; i < count; i += 1) {
      thinner.offer(i, xs[i], ys[i], zs[i], scores[i], hashes[i]);
    }
    return thinner.finishPass();
  };

  // Warm up tables across all tiers so backing typed arrays are sized.
  for (const t of THINNING_TIERS) {
    if (t.enterM > 0) runSolve(t.enterM + 10_000);
  }
  for (let i = 0; i < 20; i += 1) runSolve(20_000_000);

  const beforeMaskA = thinner.keepMask;
  const beforeMaskB = thinner._prevKeepMask;
  const beforeTableKeys = thinner._table._keys;
  for (let i = 0; i < 100; i += 1) {
    const kept = runSolve(20_000_000);
    assert.ok(kept > 0 && kept < count);
  }
  assert.ok(
    thinner.keepMask === beforeMaskA || thinner.keepMask === beforeMaskB,
    'keepMask ping-pong buffers are reused without reallocation',
  );
  assert.equal(
    thinner._table._keys,
    beforeTableKeys,
    'hash table typed arrays are reused without reallocation',
  );
});

test('small harbor fleets still drop moored/tug craft at orbital scale while keeping underway vessels', () => {
  const thinner = new ContactThinner('vessels'); // default minFleetToThin = 60
  const pos = fromDegrees(24.94, 60.15, 0);
  // 20 vessels (below minFleetToThin): moored harbor pilot vs underway cargo.
  const active = thinner.beginPass(20, 20_000_000, false);
  assert.equal(active, true);
  assert.equal(thinner.spatialActive, false);
  for (let i = 0; i < 20; i += 1) {
    const mooredPilot = i < 10;
    const record = mooredPilot
      ? { speed: 0, length: 18 }
      : { speed: 12, length: 220 };
    const kind = mooredPilot ? 'tug' : 'cargo';
    if (!isVesselEligibleForTier(record, kind, thinner.tier)) continue;
    thinner.offer(
      i,
      pos.x,
      pos.y,
      pos.z,
      computeVesselThinningRank(record, kind),
      contactThinningHash(`v-${i}`),
    );
  }
  const kept = thinner.finishPass();
  assert.equal(
    kept,
    10,
    'all 10 underway cargo ships survive, 0 moored pilots leak to space',
  );
  for (let i = 0; i < 10; i += 1) assert.equal(thinner.keepMask[i], 0);
  for (let i = 10; i < 20; i += 1) assert.equal(thinner.keepMask[i], 1);
});

test('createContactIcons.due skips thinned icons so thinned fleets do not churn replans', () => {
  const icons = createContactIcons(null);
  icons.put(
    { id: 'visible', pos: { x: 1, y: 2, z: 3 }, show: true },
    { expiresAt: 100 },
  );
  icons.put(
    { id: 'thinned', pos: { x: 1, y: 2, z: 3 }, show: true },
    { expiresAt: 100 },
  );
  icons.setThinned('thinned', true);
  assert.deepEqual([...icons.due(200)], ['visible']);
  icons.setThinned('thinned', false);
  assert.deepEqual([...icons.due(200)].sort(), ['thinned', 'visible']);

  // Replay-unseen contacts stay unthinned so `due(t)` still fires their
  // first-fix replan even while hidden by `unseen`.
  icons.setUnseen('thinned', true);
  assert.equal(icons.shown('thinned'), false);
  assert.equal(icons.thinned('thinned'), false);
  assert.deepEqual([...icons.due(200)].sort(), ['thinned', 'visible']);

  // clear() and dispose() release the reusable dueIterable buffer cleanly.
  const viewBefore = icons.due(200);
  assert.equal(viewBefore.length, 2);
  icons.clear();
  assert.equal(viewBefore.length, 0);
  assert.deepEqual([...icons.due(200)], []);

  icons.put(
    { id: 'after-clear', pos: { x: 1, y: 2, z: 3 }, show: true },
    { expiresAt: 100 },
  );
  const viewAfter = icons.due(200);
  assert.equal(viewAfter.length, 1);
  icons.dispose();
  assert.equal(viewAfter.length, 0);
  assert.deepEqual([...icons.due(200)], []);
});

test('createContactIcons setThinned hides and restores icons orthogonally to setShown and setUnseen', () => {
  const sent = new Map();
  const drawSet = {
    id: 'flights-test',
    show: true,
    upsert(items) {
      for (const item of items) sent.set(item.id, item);
    },
    remove(ids) {
      for (const id of ids) sent.delete(id);
    },
    clear() {
      sent.clear();
    },
    dispose() {
      sent.clear();
    },
  };
  const icons = createContactIcons(drawSet);
  icons.put(
    {
      id: 'a1',
      pos: { x: 1, y: 2, z: 3 },
      motion: { kind: 'hold', courseDeg: 0 },
      show: true,
    },
    { expiresAt: Infinity },
  );
  icons.flush();
  assert.equal(icons.shown('a1'), true);
  assert.equal(sent.get('a1').show, true);

  assert.equal(icons.setThinned('a1', true), true);
  assert.equal(icons.setThinned('a1', true), false);
  icons.flush();
  assert.equal(icons.thinned('a1'), true);
  assert.equal(icons.shown('a1'), false);
  assert.equal(sent.get('a1').show, false);

  // Model handoff hiding show=false survives unthinning cleanly.
  icons.setShown('a1', false);
  icons.setThinned('a1', false);
  icons.flush();
  assert.equal(icons.thinned('a1'), false);
  assert.equal(icons.shown('a1'), false);
  assert.equal(sent.get('a1').show, false);

  // Restoring show=true restores visibility.
  icons.setShown('a1', true);
  icons.flush();
  assert.equal(icons.shown('a1'), true);
  assert.equal(sent.get('a1').show, true);
});
