// src/ui/passList.test.mjs — a passes run's card: which pass it shows as
// time goes by or a row is picked, and the facts it lists for that pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardPassIndex, passEntries, passFacts } from './passList.js';

const MIN = 60_000;
const START = Date.UTC(2026, 11, 9, 6);
const iso = (ms) => new Date(ms).toISOString();

function passItem(riseMs, minutes, more = {}) {
  const setMs = riseMs + minutes * MIN;
  return {
    section: 'upcoming',
    label: 'ISS (ZARYA)',
    time: iso(riseMs),
    window: { from: iso(riseMs), to: iso(setMs) },
    pass: {
      peak: iso(riseMs + (minutes / 2) * MIN),
      set: iso(setMs),
      maxDeg: 38.4,
      riseDir: 'SW',
      setDir: 'E',
      visible: true,
      sunlit: true,
      observerDark: true,
      before: false,
      after: false,
      ...more,
    },
  };
}
const WINDOW = { from: iso(START), to: iso(START + 24 * 60 * MIN) };

test('only the run’s passes are entries, each with its evidence index', () => {
  const run = {
    evidence: [
      { label: 'a note-like item' },
      passItem(START + 60 * MIN, 6),
      passItem(START + 200 * MIN, 6),
    ],
  };
  assert.deepEqual(
    passEntries(run).map((entry) => entry.index),
    [1, 2],
  );
});

test('the card shows the picked pass, else the first not over, else none', () => {
  const run = {
    evidence: [
      passItem(START + 60 * MIN, 6),
      passItem(START + 200 * MIN, 6),
      passItem(START + 400 * MIN, 6),
    ],
  };
  const entries = passEntries(run);
  assert.equal(cardPassIndex(entries, START, null), 0);
  // The first pass has ended while the run is open: the second takes its place.
  assert.equal(cardPassIndex(entries, START + 120 * MIN, null), 1);
  // Under way counts as not over.
  assert.equal(cardPassIndex(entries, START + 203 * MIN, null), 1);
  assert.equal(cardPassIndex(entries, START, 2), 2, 'a picked row stays');
  assert.equal(
    cardPassIndex(entries, START + 500 * MIN, 2),
    2,
    'even once over',
  );
  assert.equal(cardPassIndex(entries, START, 7), 0, 'not a pass: ignored');
  assert.equal(cardPassIndex(entries, START + 500 * MIN, null), null);
});

test('facts read rise, peak, set, length and whether it is to be seen', () => {
  const facts = passFacts(passItem(START + 60 * MIN, 6), WINDOW);
  assert.deepEqual(
    facts.map((fact) => fact.label),
    ['Rises', 'Highest', 'Sets', 'Lasts', 'Visible'],
  );
  const value = Object.fromEntries(facts.map((fact) => [fact.key, fact.value]));
  assert.match(value.rises, /\d{1,2}:\d\d.* · SW$/);
  assert.match(value.highest, /^38° · \d{1,2}:\d\d/);
  assert.match(value.sets, /\d{1,2}:\d\d.* · E$/);
  assert.equal(value.lasts, '6 min');
  assert.equal(value.visible, 'Yes');
  const day = passFacts(
    passItem(START, 6, { visible: false, observerDark: false }),
    WINDOW,
  );
  assert.equal(day.at(-1).value, 'No, daylight');
  const shadow = passFacts(
    passItem(START, 6, { visible: false, sunlit: false }),
    WINDOW,
  );
  assert.equal(shadow.at(-1).value, "No, in Earth's shadow");
});

test('a pass cut by the window reads before, after and over', () => {
  const item = passItem(START, 72 * 60, { before: true, after: true });
  const value = Object.fromEntries(
    passFacts(item, { from: iso(START), to: iso(START + 72 * 60 * MIN) }).map(
      (fact) => [fact.key, fact.value],
    ),
  );
  assert.match(value.rises, /^before \S/);
  assert.match(value.sets, /^after \S/);
  assert.equal(value.lasts, 'over 72 h');
  const short = passFacts(passItem(START, 40, { after: true }), WINDOW);
  assert.equal(short[3].value, 'over 40 min');
});
