// src/ui/passList.test.mjs — a passes run's card: which pass it shows as
// time goes by or a row is picked, and the facts it lists for that pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  barTicks,
  cardPassIndex,
  groupPasses,
  nowLabelLeft,
  passDays,
  passEntries,
  passFacts,
  windowSpan,
} from './passList.js';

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

/** The page's own time zone at `ms`, as English writes it ("UTC", "GMT+1"). */
const zoneAt = (ms) =>
  new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
    .formatToParts(ms)
    .find((part) => part.type === 'timeZoneName').value;

test('the first fact of a card names the time zone of its times', () => {
  const rise = START + 60 * MIN;
  const zones = (item) => passFacts(item, WINDOW).map((fact) => fact.zone);
  const [first, ...rest] = zones(passItem(rise, 6));
  assert.equal(first, zoneAt(rise));
  assert.ok(rest.every((zone) => zone === undefined));
  assert.equal(zones(passItem(START, 40, { before: true }))[0], zoneAt(START));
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

test('Visible says when it can be seen, on one line: all, from, until, between, low', () => {
  const visibleOf = (more) =>
    passFacts(passItem(START, 6, more), WINDOW).find((f) => f.key === 'visible')
      .value;
  const at = (minutes) => iso(START + minutes * MIN);
  const span = (from, to, more = {}) => ({
    visibleFrom: at(from),
    visibleTo: at(to),
    visibleFromDir: 'SW',
    visibleToDir: 'NE',
    visibleMaxDeg: 40,
    everDark: true,
    ...more,
  });
  assert.equal(visibleOf(span(0, 6)), 'Yes', 'the whole pass');
  assert.equal(visibleOf(span(0, 6, { visibleMaxDeg: 20 })), 'Yes, low');
  // In shadow until 20 s before it sets: from then, where it is.
  assert.match(
    visibleOf(span(5 + 1 / 3, 6, { visibleFromDir: 'NE', visibleMaxDeg: 14 })),
    /^From \d{1,2}:\d\d(?: [AP]M)? · NE, low$/,
  );
  assert.match(visibleOf(span(3, 6)), /^From \d{1,2}:\d\d(?: [AP]M)? · SW$/);
  // Into the shadow before it sets: until then, where it goes.
  assert.match(visibleOf(span(0, 2)), /^Until \d{1,2}:\d\d(?: [AP]M)? · NE$/);
  // Dark only from mid-pass and in shadow before it sets: between two times.
  assert.match(
    visibleOf(span(1, 3, { visibleMaxDeg: 25 })),
    /^\d{1,2}:\d\d(?: [AP]M)?–\d{1,2}:\d\d(?: [AP]M)?, low$/,
  );
  // A run kept from before the stretch was known still reads Yes.
  assert.equal(visibleOf({}), 'Yes');
  // Not visible: the reason covers the whole pass, not just its peak.
  assert.equal(
    visibleOf({ visible: false, observerDark: false, everDark: true }),
    "No, in Earth's shadow",
  );
  assert.equal(
    visibleOf({ visible: false, observerDark: true, everDark: false }),
    'No, daylight',
  );
});

test('the Visible line keeps to one line', () => {
  const css = readFileSync(
    new URL('./styles/entity-card.css', import.meta.url),
    'utf8',
  );
  const rule = css.match(
    /\.run-passes__facts \.mission-card__row\[data-fact=['"]visible['"]\] dd \{([^}]*)\}/,
  );
  assert.ok(rule, 'a rule for the Visible value');
  assert.match(rule[1], /white-space: nowrap;/);
  // A long translated label wraps in its own column instead of taking the
  // value's room.
  const row = css.match(
    /\.run-passes__facts \.mission-card__row\[data-fact=['"]visible['"]\] \{([^}]*)\}/,
  );
  assert.match(
    row[1],
    /grid-template-columns: fit-content\(3rem\) minmax\(0, 1fr\);/,
  );
});

test('the Visible label is one short word where a long translation would wrap', () => {
  const label = (lang) =>
    JSON.parse(
      readFileSync(
        new URL(`../i18n/locales/${lang}.json`, import.meta.url),
        'utf8',
      ),
    ).Visible;
  assert.deepEqual(['es', 'fr', 'ru', 'uk'].map(label), [
    'Visible',
    'Visible',
    'Видно',
    'Видно',
  ]);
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

test("days follow the page's time zone", () => {
  const run = {
    evidence: [
      passItem(Date.UTC(2026, 11, 9, 23, 30), 6),
      passItem(Date.UTC(2026, 11, 10, 0, 30), 6),
    ],
  };
  const entries = passEntries(run);
  assert.deepEqual(
    passDays(entries, { timeZone: 'Asia/Tokyo' }).map(
      (day) => day.entries.length,
    ),
    [2],
  );
  const utc = passDays(entries, { timeZone: 'UTC' });
  assert.deepEqual(
    utc.map((day) => day.entries.length),
    [1, 1],
  );
  // The heading names the zone of the clock times under it.
  assert.equal(utc[0].label, 'Wed, Dec 9, UTC');
  assert.equal(utc[1].label, 'Thu, Dec 10, UTC');
  assert.equal(
    passDays(entries, { timeZone: 'Asia/Tokyo' })[0].label,
    'Thu, Dec 10, GMT+9',
  );
});

test('days can follow the time each row shows, so a pass rising before midnight sits with the day it is shown on', () => {
  const midnight = Date.UTC(2026, 11, 10);
  const row = (index, riseMin, shownMin) => ({
    index,
    item: {
      ...passItem(midnight + riseMin * MIN, 10),
      time: iso(midnight + shownMin * MIN),
    },
  });
  const entries = [row(0, 1, 2), row(1, -3, 3), row(2, 5, 6)];
  const days = passDays(entries, {
    timeZone: 'UTC',
    when: (item) => item.time,
  });
  assert.deepEqual(
    days.map((day) => day.entries.map((entry) => entry.index)),
    [[0, 1, 2]],
  );
  assert.match(days[0].label, /Dec 10/);
});

test('ticks sit where the passes are in the window', () => {
  const span = { fromMs: START, toMs: START + 24 * 60 * MIN };
  const entries = passEntries({
    evidence: [
      passItem(START + 6 * 60 * MIN, 12),
      passItem(START - 3 * MIN, 9),
    ],
  });
  const [later, early] = barTicks(entries, span);
  assert.equal(later.index, 0);
  assert.equal(later.start, 25);
  assert.ok(Math.abs(later.width - (12 / (24 * 60)) * 100) < 1e-9);
  assert.equal(
    early.start,
    0,
    'a pass from before the window starts at its edge',
  );
  assert.ok(Math.abs(early.width - (6 / (24 * 60)) * 100) < 1e-9);
});

test("a capped list's window ends at its last pass", () => {
  const evidence = [
    passItem(START + 60 * MIN, 6),
    passItem(START + 300 * MIN, 8),
  ];
  const data = { window: WINDOW, capped: false };
  assert.deepEqual(windowSpan({ evidence, data }, passEntries({ evidence })), {
    fromMs: START,
    toMs: START + 24 * 60 * MIN,
  });
  const capped = { evidence, data: { ...data, capped: true } };
  assert.deepEqual(windowSpan(capped, passEntries(capped)), {
    fromMs: START,
    toMs: START + 308 * MIN,
  });
});

test("a radar's card says how far out it looks, even on a standing plan whose ring is its swath", () => {
  const radar = (field) =>
    Object.fromEntries(
      passFacts(
        passItem(START + 60 * MIN, 6, {
          imaging: {
            coverage: 'swath',
            closest: iso(START + 63 * MIN),
            km: 0,
            offNadir: 30,
            sun: 20,
            daylight: true,
            sensor: 'C-SAR',
            field,
          },
        }),
        WINDOW,
      ).map((fact) => [fact.key, fact.value]),
    );
  assert.equal(
    radar({ kind: 'swath', inner_km: 343, outer_km: 617, side: 'right' }).track,
    '0 km away · looks 343–617 km out',
  );
  // A swath centred on the track still reads as one.
  assert.equal(
    radar({ kind: 'swath', inner_km: 0, outer_km: 145, side: null }).track,
    '0 km away · swath reaches 145 km',
  );
});

test('in Coming up, a group with a pass still to come leads one whose passes are all over', () => {
  const at = (hhmm) => `2026-12-12T${hhmm}:00Z`;
  const entry = (index, operator, from, to) => ({
    index,
    item: {
      section: 'upcoming',
      groups: { operator },
      window: { from: at(from), to: at(to) },
      time: at(from),
    },
  });
  const list = [
    entry(0, 'A', '11:40', '11:50'), // over: the run is looked at again at 12:00
    entry(1, 'B', '12:10', '12:20'),
    entry(2, null, '12:30', '12:40'),
  ];
  const groups = groupPasses(list, 'operator', Date.parse(at('12:00')));
  assert.deepEqual(
    groups.map((g) => [g.name, g.over]),
    [
      ['B', false],
      ['A', true],
      [null, false],
    ],
    'the group with the next pass comes first (and so opens); Others last',
  );
});

test('the moving "now" label keeps clear of the end labels by its measured width', () => {
  // A 295 px bar, "10:30 PM" 46 px at each end, "maintenant 19:32" 90 px.
  const size = { width: 295, start: 46, end: 46, label: 90 };
  assert.equal(
    nowLabelLeft(50, size),
    147.5,
    'in the middle it sits on the now line',
  );
  assert.equal(
    nowLabelLeft(10, size),
    46 + 6 + 45,
    'near the start it stops past the start label',
  );
  assert.equal(
    nowLabelLeft(95, size),
    295 - 46 - 6 - 45,
    'near the end it stops before the end label',
  );
  assert.equal(
    nowLabelLeft(10, { width: 120, start: 46, end: 46, label: 90 }),
    60,
    'with no room, centred',
  );
  assert.equal(
    nowLabelLeft(10, { width: 0, start: 0, end: 0, label: 0 }),
    null,
    'unmeasured: the percent clamp',
  );
  assert.equal(nowLabelLeft(10, null), null);
});

test('the scale labels never wrap', () => {
  const css = readFileSync(
    new URL('./styles/entity-card.css', import.meta.url),
    'utf8',
  );
  const rule = css.match(/\.run-passes__scale span \{[^}]*\}/)?.[0] ?? '';
  assert.match(rule, /white-space:\s*nowrap/);
});
