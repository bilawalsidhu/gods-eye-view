import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THIN_KEEP_RANK,
  THIN_KEEP_SHARE,
  createAircraftOverlapThinner,
  thinAircraft,
} from './aircraftThinning.js';
import {
  computeFlightThinningRank,
  contactThinningHash,
} from './contactThinning.js';

const contact = (id, x, y, extra = {}) => ({
  id,
  x,
  y,
  sizePx: 20,
  airborne: true,
  ...extra,
});

test('non-overlapping contacts are all kept; identical-pixel pile keeps one', () => {
  const spread = [contact('a', 0, 0), contact('b', 40, 0), contact('c', 80, 0)];
  assert.equal(thinAircraft(spread, { overlap: 0.8 }).size, 0);

  const piled = [
    contact('p1', 100, 100),
    contact('p2', 100, 100),
    contact('p3', 100, 100),
    contact('p4', 100, 100),
  ];
  const hidden = thinAircraft(piled, { overlap: 0.8 });
  assert.equal(hidden.size, 3);
});

test('HAL-1237 priority rank outranks lower classes at the same screen pixel', () => {
  const militaryRank = computeFlightThinningRank(
    { klass: 'fastjet', onGround: false },
    { isMilitary: true },
  );
  const widebodyRank = computeFlightThinningRank({
    klass: 'widebody',
    onGround: false,
  });
  const airlinerRank = computeFlightThinningRank({
    klass: 'airliner',
    onGround: false,
  });
  const lightRank = computeFlightThinningRank({
    klass: 'light',
    onGround: false,
  });
  const groundRank = computeFlightThinningRank({
    klass: 'airliner',
    onGround: true,
  });

  // Regardless of input order, highest rank wins at (50, 50).
  const hidden1 = thinAircraft(
    [
      contact('ground', 50, 50, { rank: groundRank }),
      contact('light', 50, 50, { rank: lightRank }),
      contact('airliner', 50, 50, { rank: airlinerRank }),
      contact('widebody', 50, 50, { rank: widebodyRank }),
      contact('mil', 50, 50, { rank: militaryRank }),
    ],
    { overlap: 0.8 },
  );
  assert.equal(hidden1.has('mil'), false);
  assert.deepEqual([...hidden1].sort(), [
    'airliner',
    'ground',
    'light',
    'widebody',
  ]);

  // Without military, widebody beats airliner/light/ground.
  const hidden2 = thinAircraft(
    [
      contact('ground', 50, 50, { rank: groundRank }),
      contact('airliner', 50, 50, { rank: airlinerRank }),
      contact('widebody', 50, 50, { rank: widebodyRank }),
    ],
    { overlap: 0.8 },
  );
  assert.equal(hidden2.has('widebody'), false);
  assert.deepEqual([...hidden2].sort(), ['airliner', 'ground']);
});

test('pinned contacts always show even when overlapping each other or marked smallType', () => {
  const hidden = thinAircraft(
    [
      contact('pin1', 20, 20, { pinned: true, rank: 10, smallType: true }),
      contact('pin2', 20, 20, { pinned: true, rank: 10, smallType: true }),
      contact('crowd', 20, 20, { rank: 90 }),
    ],
    { overlap: 0.8 },
  );
  assert.equal(hidden.has('pin1'), false);
  assert.equal(hidden.has('pin2'), false);
  assert.equal(hidden.has('crowd'), true, 'pinned contacts still claim space');
});

test('smallType contacts are hidden even when completely isolated unless pinned', () => {
  const hidden = thinAircraft(
    [
      contact('heli', 10, 10, { smallType: true }),
      contact('pinnedHeli', 200, 200, { smallType: true, pinned: true }),
      contact('jet', 400, 400, { smallType: false }),
    ],
    { overlap: 0.8 },
  );
  assert.deepEqual([...hidden], ['heli']);
});

test('overlap <= 0 disables overlap rejection while still dropping non-pinned smallType', () => {
  const hidden = thinAircraft(
    [
      contact('a', 10, 10),
      contact('b', 10, 10),
      contact('small', 10, 10, { smallType: true }),
    ],
    { overlap: 0 },
  );
  assert.deepEqual([...hidden], ['small']);
});

test('ranking is independent of input order and uses deterministic fnv1a hash tie-break', () => {
  const contacts = Array.from({ length: 40 }, (_, i) =>
    contact(
      `fl-${i.toString(16)}`,
      100 + (i % 5) * 6,
      100 + Math.floor(i / 5) * 6,
    ),
  );
  const forward = [...thinAircraft(contacts, { overlap: 0.8 })].sort();
  const reversed = [
    ...thinAircraft([...contacts].reverse(), { overlap: 0.8 }),
  ].sort();
  assert.deepEqual(forward, reversed);
});

test('separation uses overlap times the mean of the two icon sizes', () => {
  // Sizes 10 and 30 → mean 20 → at overlap 0.8, threshold is 16 px.
  const justTooClose = thinAircraft(
    [
      contact('big', 0, 0, { sizePx: 30, rank: 60 }),
      contact('small', 15.9, 0, { sizePx: 10, rank: 40 }),
    ],
    { overlap: 0.8 },
  );
  assert.deepEqual([...justTooClose], ['small']);

  const justClear = thinAircraft(
    [
      contact('big', 0, 0, { sizePx: 30, rank: 60 }),
      contact('small', 16.1, 0, { sizePx: 10, rank: 40 }),
    ],
    { overlap: 0.8 },
  );
  assert.equal(justClear.size, 0);
});

test('a contact kept in the last pass stays shown while it drifts just inside the gap', () => {
  // Two 20 px icons at overlap 0.8 need 16 px between centres; a contact the
  // thinner kept last pass stays until they are closer than 16 * THIN_KEEP_SHARE.
  const thinner = createAircraftOverlapThinner();
  const keptAt = (gap) => {
    thinner.begin(2);
    thinner.add(0, 'lead', 0, 0, 20, 60, 1, false, false);
    thinner.add(1, 'drifter', gap, 0, 20, 40, 2, false, false);
    thinner.solve(0.8);
    return thinner.keepMask[1] === 1;
  };
  const inside = 16 * ((1 + THIN_KEEP_SHARE) / 2);
  const tooClose = 16 * THIN_KEEP_SHARE - 0.1;

  assert.equal(keptAt(16.1), true, 'clear of the gap: shown');
  assert.equal(keptAt(inside), true, 'drifts inside the gap: still shown');
  assert.equal(keptAt(inside), true, 'and on every later pass');
  assert.equal(keptAt(tooClose), false, 'well inside: hidden');
  assert.equal(
    keptAt(inside),
    false,
    'hidden needs the whole gap to come back',
  );
  assert.equal(keptAt(16.1), true, 'clear again: shown');

  thinner.clear();
  assert.equal(keptAt(inside), false, 'clear() forgets what was shown');
});

test('a contact flickering across the gap every pass flips only when it crosses the margin', () => {
  const thinner = createAircraftOverlapThinner();
  let flips = 0;
  let last = null;
  for (let pass = 0; pass < 200; pass += 1) {
    // Drifts back and forth 1.5 px around the 16 px gap.
    const gap = 16 + 1.5 * Math.sin(pass * 0.7);
    thinner.begin(2);
    thinner.add(0, 'lead', 0, 0, 20, 60, 1, false, false);
    thinner.add(1, 'drifter', gap, 0, 20, 40, 2, false, false);
    thinner.solve(0.8);
    const shown = thinner.keepMask[1] === 1;
    if (last !== null && shown !== last) flips += 1;
    last = shown;
  }
  assert.equal(flips, 0);
});

test('two icons on one spot do not trade places as their ranks move with each fix', () => {
  // Ranks move by a climb rate or a cruise height between fixes; the one shown
  // keeps its place until the other outranks it by more than THIN_KEEP_RANK.
  const thinner = createAircraftOverlapThinner();
  const shownOf = (rankA, rankB) => {
    thinner.begin(2);
    thinner.add(0, 'a', 0, 0, 20, rankA, 1, false, false);
    thinner.add(1, 'b', 1, 0, 20, rankB, 2, false, false);
    thinner.solve(0.8);
    return thinner.keepMask[0] === 1 ? 'a' : 'b';
  };
  assert.equal(shownOf(50, 46), 'a');
  assert.equal(shownOf(46, 50), 'a', 'b now ranks 4 higher: a stays');
  assert.equal(
    shownOf(46, 46 + THIN_KEEP_RANK),
    'a',
    'level with the margin: a stays',
  );
  assert.equal(
    shownOf(46, 47 + THIN_KEEP_RANK),
    'b',
    'past the margin: b takes over',
  );
  assert.equal(shownOf(50, 46), 'b', 'and keeps it the same way');
});

test('a pass that thins nothing on overlap still counts as the last pass', () => {
  const thinner = createAircraftOverlapThinner();
  const pass = (gap, { small = false, overlap = 0.8 } = {}) => {
    thinner.begin(2);
    thinner.add(0, 'lead', 0, 0, 20, 60, 1, false, small);
    thinner.add(1, 'other', gap, 0, 20, 40, 2, false, small);
    thinner.solve(overlap);
    return thinner.keepMask[1] === 1;
  };
  // Shown, then both left out as small types: hidden in the last pass, so
  // back at 14 px it needs the whole 16 px gap and stays hidden.
  assert.equal(pass(17), true);
  assert.equal(pass(14, { small: true }), false);
  assert.equal(pass(14), false);
  // Shown with overlap off counts as shown: at 14 px it keeps its place.
  thinner.clear();
  assert.equal(pass(14, { overlap: 0 }), true);
  assert.equal(pass(14), true);
  // An empty pass between breaks the run.
  thinner.begin(0);
  thinner.solve(0.8);
  assert.equal(pass(14), false);
});

test('createAircraftOverlapThinner matches thinAircraft across repeated passes and clear()', () => {
  const thinner = createAircraftOverlapThinner();
  const contacts = Array.from({ length: 80 }, (_, i) => ({
    id: `ac-${i}`,
    x: (i * 13) % 120,
    y: (i * 29) % 120,
    sizePx: 12 + (i % 3) * 6,
    rank: (i % 5) * 15,
    hash: contactThinningHash(`ac-${i}`),
    pinned: i === 7,
    smallType: i % 11 === 0,
  }));

  const expected = thinAircraft(contacts, { overlap: 0.8 });
  const out = { kept: 0, thinned: 0 };

  for (let pass = 0; pass < 3; pass += 1) {
    thinner.begin(contacts.length);
    for (let i = 0; i < contacts.length; i += 1) {
      const c = contacts[i];
      thinner.add(
        i,
        c.id,
        c.x,
        c.y,
        c.sizePx,
        c.rank,
        c.hash,
        c.pinned,
        c.smallType,
      );
    }
    thinner.solve(0.8, out);
    const actualHidden = new Set();
    for (let i = 0; i < contacts.length; i += 1) {
      if (thinner.keepMask[i] === 0) actualHidden.add(contacts[i].id);
    }
    assert.deepEqual(actualHidden, expected);
    assert.equal(out.thinned, expected.size);
    assert.equal(out.kept, contacts.length - expected.size);
  }

  thinner.clear();
  assert.equal(thinner.candidateCount, 0);
});

test('growing past 256 candidates preserves earlier entries and keeps fleet-sized keepMask intact', () => {
  const thinner = createAircraftOverlapThinner();
  const fleetSize = 5_000;
  const candidateCount = 1_200;
  thinner.begin(fleetSize);

  // First 256 entries include a pinned flight and a high-rank flight at (400, 300),
  // plus well-spaced flights across the viewport; later entries cross 256, 512, 1024
  // and occupy fleet slot indices well past candidateCount (up to 4999).
  const contacts = [];
  for (let i = 0; i < candidateCount; i += 1) {
    const slotIndex =
      i === 0 ? 5 : i === 1 ? 10 : Math.min(fleetSize - 1, i * 4 + 3);
    const id = `grow-${i}`;
    const pinned = i === 0;
    const rank = i === 1 ? 95 : 40;
    const x = i < 3 || i === candidateCount - 1 ? 400 : (i % 40) * 50;
    const y = i < 3 || i === candidateCount - 1 ? 300 : Math.floor(i / 40) * 50;
    const hash = contactThinningHash(id);
    contacts.push({
      id,
      slotIndex,
      x,
      y,
      sizePx: 20,
      rank,
      hash,
      pinned,
      smallType: false,
    });
    thinner.add(slotIndex, id, x, y, 20, rank, hash, pinned, false);
  }

  const out = { kept: 0, thinned: 0 };
  thinner.solve(0.8, out);

  // Fleet-sized keepMask must never be shrunk by candidate-buffer growth.
  assert.ok(
    thinner.keepMask.length >= fleetSize,
    `keepMask length ${thinner.keepMask.length} < fleetSize ${fleetSize}`,
  );
  // Early pinned entry survived growth past 256 → 512 → 1024 → 2048.
  assert.equal(
    thinner.keepMask[contacts[0].slotIndex],
    1,
    'early pinned survives growth',
  );
  // Crowded non-pinned entries at (400, 300) — including high slot index — are thinned.
  assert.equal(
    thinner.keepMask[contacts[1].slotIndex],
    0,
    'crowded slot 10 thinned',
  );
  assert.equal(
    thinner.keepMask[contacts[candidateCount - 1].slotIndex],
    0,
    'high fleet slot at crowded pixel is thinned (not out-of-bounds)',
  );
  // Every well-spaced early flight (indices 3..255) survived buffer growth.
  for (let i = 3; i < 256; i += 1) {
    const c = contacts[i];
    if (Math.hypot(c.x - 400, c.y - 300) >= 20) {
      assert.equal(
        thinner.keepMask[c.slotIndex],
        1,
        `early spread candidate ${i} (slot ${c.slotIndex}) preserved across growth`,
      );
    }
  }
  assert.equal(out.kept + out.thinned, candidateCount);
});
