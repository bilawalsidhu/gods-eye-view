import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { describeEntity } from '../../data/entityContext.js';
import { clickCard } from '../../data/pickRegistry.js';
import { setLocale } from '../../i18n/index.js';
import { LOCALES } from '../../i18n/locale.js';
import { fakeInputUnderLabel } from '../../input/testDoubles.mjs';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { airspaceCardFields } from '../../ui/entityCardFacts.js';
import { TFR_STATUSES, buildUsTfrCard, usTfrRecord } from './cards.js';
import { createUsTfrLayer } from './index.js';
import { TFR_TYPES } from './records.js';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 27, 20);
const ring = [
  [-84.7, 39],
  [-84.6, 39],
  [-84.6, 39.1],
  [-84.7, 39],
];
const period = (startMs, endMs, overrides = {}) => ({
  startMs,
  endMs,
  partTime: false,
  hours: null,
  lowerAltitude: 'SFC',
  upperAltitude: '4,999 ft AGL',
  ...overrides,
});
const row = (id, periods, overrides = {}) => ({
  stableId: `${id}#1`,
  noticeId: id,
  typeCode: 'VIP',
  place: 'Cincinnati, OH',
  periods,
  polygons: [[ring]],
  ...overrides,
});
const active = row('6/5102', [
  period(Date.UTC(2026, 11, 27, 19, 45), Date.UTC(2026, 11, 27, 21)),
  period(Date.UTC(2026, 11, 28, 10, 30), Date.UTC(2026, 11, 28, 12, 30)),
]);
const upcoming = row('6/5087', [period(NOW + 5 * HOUR, NOW + 9 * HOUR)]);
const ended = row('6/0001', [period(NOW - 9 * HOUR, NOW - HOUR)]);
const unknown = row('6/0002', null, { typeCode: 'OTHER' });

const layers = [];
afterEach(() => {
  for (const layer of layers.splice(0)) layer.destroy();
});

function harness(getSnapshot) {
  const clock = { now: NOW };
  const panel = { asked: 0, invalidate: () => (panel.asked += 1) };
  const overlay = { entries: [], visible: null };
  const opened = [];
  let hit = null;
  const viewer = { scene: { pick: () => hit } };
  const { draw } = bindFakeDraw(viewer);
  const input = fakeInputUnderLabel(viewer);
  const layer = createUsTfrLayer({
    source: { getSnapshot },
    now: () => clock.now,
    openContextCard: (pick) => opened.push(pick),
    overlayHost: {
      setEntries: (_, entries) => (overlay.entries = entries),
      setVisible: (_, visible) => (overlay.visible = visible),
      clearSource: () => (overlay.entries = []),
      hitTest: () => null,
    },
    inputFor: () => input.input,
    picking: {
      resolvePickId: (picked) => picked?.id?.id ?? null,
      isOwnedByOtherLayer: () => false,
      clickCard,
    },
  });
  layers.push(layer);
  layer.init(viewer, { panel });
  layer.enable();
  const set = (suffix) =>
    [...draw.sets.values()].find(({ spec }) => spec.id.endsWith(suffix));
  return {
    clock,
    layer,
    overlay,
    opened,
    panel,
    fills: () => set(':fills').items,
    lines: () => set(':lines').items,
    click(id) {
      hit = id && { id: { set: set(':fills').spec.id, id } };
      input.click({ x: 10, y: 10 });
    },
  };
}
const answer = (rows, overrides = {}) => ({
  rows,
  notFullyShown: 17,
  stale: false,
  fetchedAt: NOW,
  ...overrides,
});

test('active and upcoming areas look different and the legend names both', async () => {
  const h = harness(async () => answer([active, upcoming, ended]));
  assert.equal(await h.layer.update(), true);
  assert.deepEqual(
    [...h.lines().values()].map(({ id, style }) => [id, style.kind]),
    [
      ['us-tfr:6/5102#1:0', 'solid'],
      ['us-tfr:6/5087#1:0', 'dash'],
    ],
  );
  const [now, next] = [...h.fills().values()].map(({ fill }) => fill);
  assert.ok(now[3] > next[3]);
  assert.notDeepEqual(now.slice(0, 3), next.slice(0, 3));
  const { legend, info, infoTitle } = h.layer.getRowControls();
  assert.deepEqual(
    legend.map(({ label, count, color }) => [label, count, color]),
    [
      ['Active now', 1, TFR_STATUSES.active.color],
      ['Upcoming', 1, TFR_STATUSES.upcoming.color],
    ],
  );
  assert.equal(
    info,
    '17 FAA notices not fully shown on the map · May be incomplete · not for flight planning',
  );
  assert.match(infoTitle, /^US only\. .*may not be a complete listing/);
  assert.equal(h.layer.getStats().count, 2);
});

test('the count of notices not fully shown has a singular and can be absent', async () => {
  let notFullyShown = 1;
  const h = harness(async () => answer([active], { notFullyShown }));
  const info = () => h.layer.getRowControls().info;
  assert.equal(info(), 'May be incomplete · not for flight planning');
  await h.layer.update();
  assert.match(info(), /^1 FAA notice not fully shown on the map · /);
  notFullyShown = 0;
  await h.layer.update();
  assert.equal(info(), 'May be incomplete · not for flight planning');
});

test('an area whose times could not be read is not shown as active', async () => {
  const h = harness(async () => answer([unknown]));
  await h.layer.update();
  assert.deepEqual(
    h.layer.getRowControls().legend.map(({ label, count }) => [label, count]),
    [
      ['Active now', 0],
      ['Upcoming', 0],
      ['Times unknown', 1],
    ],
  );
  const [record] = h.layer.getAnalystRecords();
  assert.equal(record.status, 'Times unknown');
  assert.equal('startsAt' in record, false);
});

test('a click selects the area, opens its card and labels it; empty ground lets go', async () => {
  const h = harness(async () => answer([active]));
  await h.layer.update();
  h.click('us-tfr:6/5102#1:0');
  assert.deepEqual(h.opened, [{ layerId: 'us-tfr', id: '6/5102#1' }]);
  assert.equal(h.overlay.entries.length, 1);
  assert.equal(h.overlay.entries[0].title, 'TFR 6/5102 · Cincinnati, OH');
  assert.deepEqual(h.overlay.entries[0].details, [
    'VIP protection',
    'Active now',
    'SFC to 4,999 ft AGL',
    { label: 'Starts', value: 'Dec 27, 2026, 19:45 UTC' },
    { label: 'Ends', value: 'Dec 27, 2026, 21:00 UTC' },
    '1 more period in the notice',
    'Not for flight planning',
  ]);
  h.click(null);
  assert.deepEqual(h.overlay.entries, []);
  assert.equal(h.layer.selectById('6/5102#1'), true);
  assert.equal(h.layer.isSelected('6/5102#1'), true);
  assert.equal(h.layer.selectById('gone'), false);
});

test('the Context card gives type, heights, UTC times, notice number and the FAA link', async () => {
  const h = harness(async () => answer([active]));
  await h.layer.update();
  const [record] = h.layer.getAnalystRecords();
  const card = describeEntity(null, {
    layerId: 'us-tfr',
    id: record.id,
    record,
  });
  assert.equal(card.title, 'Cincinnati, OH');
  assert.equal(
    airspaceCardFields(card).subtitle,
    'VIP protection · Active now',
  );
  const facts = Object.fromEntries(
    card.facts.map(({ field, value }) => [field, value]),
  );
  assert.deepEqual(facts, {
    lowerAltitude: 'SFC',
    upperAltitude: '4,999 ft AGL',
    type: 'VIP protection',
    status: 'Active now',
    startsAt: 'Dec 27, 2026, 19:45 UTC',
    endsAt: 'Dec 27, 2026, 21:00 UTC',
    noticeNumber: '6/5102',
    'details:0':
      'Dec 28, 2026, 10:30 – Dec 28, 2026, 12:30 UTC · SFC to 4,999 ft AGL',
  });
  assert.deepEqual(card.links, [
    {
      kind: 'source',
      label: 'FAA notice',
      href: 'https://tfr.faa.gov/tfr3/?page=detail_6_5102',
    },
  ]);
  assert.equal(card.usageNote, 'Informational only · not for flight planning');
});

test('missing times and long schedules are said, not hidden', () => {
  const standing = row('9/2934', [
    period(null, null, { lowerAltitude: null, upperAltitude: null }),
  ]);
  const record = usTfrRecord(standing, NOW);
  assert.deepEqual(
    [record.startsAt, record.endsAt, record.upperAltitude],
    ['Not given', 'Not given', 'Not given'],
  );
  assert.deepEqual(buildUsTfrCard(standing, NOW).details, [
    'VIP protection',
    'Active now',
    'Not for flight planning',
  ]);
  const long = row(
    '6/4990',
    Array.from({ length: 9 }, (_, day) =>
      period(NOW + day * 24 * HOUR, NOW + (day * 24 + 7) * HOUR),
    ),
  );
  const { details } = usTfrRecord(long, NOW);
  assert.equal(details.length, 6);
  assert.equal(details.at(-1).value, '3 more periods in the notice');
});

const DAY = 24 * HOUR;
/** 6/2481: two areas on one outline, one of them on set days and hours. */
const TUESDAY = Date.UTC(2026, 11, 29);
const shared = row(
  '6/2481',
  [
    period(Date.UTC(2026, 10, 1, 10), Date.UTC(2027, 2, 14, 13), {
      lowerAltitude: '2,600 ft AGL',
      upperAltitude: 'FL430',
    }),
    period(Date.UTC(2026, 10, 1, 11), Date.UTC(2027, 2, 14, 13), {
      partTime: true,
      hours: { days: [2, 4, 6], fromMs: 11 * HOUR, toMs: 13 * HOUR },
      lowerAltitude: '1,000 ft AGL',
      upperAltitude: '2,600 ft AGL',
    }),
  ],
  { typeCode: 'SPECIAL', place: 'Clear, AK' },
);

test('every period in force gives its heights; only the others are "more"', () => {
  assert.deepEqual(buildUsTfrCard(shared, TUESDAY + 12 * HOUR).details, [
    'Special',
    'Active now',
    '2,600 ft AGL to FL430',
    { label: 'Starts', value: 'Nov 1, 2026, 10:00 UTC' },
    { label: 'Ends', value: 'Mar 14, 2027, 13:00 UTC' },
    '1,000 ft AGL to 2,600 ft AGL',
    { label: 'Starts', value: 'Nov 1, 2026, 11:00 UTC' },
    { label: 'Ends', value: 'Mar 14, 2027, 13:00 UTC' },
    'Tue, Thu, Sat',
    '11:00 – 13:00 UTC',
    'Not for flight planning',
  ]);
  const record = usTfrRecord(shared, TUESDAY + 12 * HOUR);
  assert.equal(
    record.heightsInForce,
    '2,600 ft AGL to FL430 · 1,000 ft AGL to 2,600 ft AGL',
  );
  assert.equal('lowerAltitude' in record, false);
  assert.deepEqual(record.details, [
    {
      label: 'Also in force',
      value:
        'Nov 1, 2026, 11:00 – Mar 14, 2027, 13:00 UTC · Tue, Thu, Sat · 11:00 – 13:00 UTC · 1,000 ft AGL to 2,600 ft AGL',
    },
  ]);
  const card = describeEntity(null, {
    layerId: 'us-tfr',
    id: record.id,
    record,
  });
  assert.equal(card.headline[0], 'heightsInForce');
  // Outside its hours the second period is one of the others.
  const before = buildUsTfrCard(shared, TUESDAY + 10 * HOUR).details;
  assert.ok(before.includes('1 more period in the notice'));
  assert.equal(before.includes('1,000 ft AGL to 2,600 ft AGL'), false);
  const { lowerAltitude, details } = usTfrRecord(shared, TUESDAY + 10 * HOUR);
  assert.deepEqual([lowerAltitude, details[0].label], ['2,600 ft AGL', 'Also']);
});

test('days and hours are given, or the notice is named when they cannot be read', async () => {
  const hours = {
    days: [0, 1, 2, 3, 4, 5, 6],
    fromMs: 22 * HOUR,
    toMs: 28 * HOUR,
  };
  const daily = row('6/5048', [
    period(NOW - DAY, NOW + DAY, { partTime: true, hours }),
  ]);
  const record = usTfrRecord(daily, NOW);
  assert.deepEqual(
    [record.status, record.activeHours],
    ['Upcoming', 'Every day · 22:00 – 04:00 UTC'],
  );
  const unread = row('6/5049', [
    period(NOW - DAY, NOW + DAY, { partTime: true }),
  ]);
  const h = harness(async () => answer([unread, active]));
  await h.layer.update();
  const [first] = h.layer.getAnalystRecords();
  assert.equal(first.status, 'Active at set hours, see the notice');
  assert.equal(
    buildUsTfrCard(unread, NOW).details.filter((line) => /set hours/.test(line))
      .length,
    1,
  );
  assert.deepEqual(
    h.layer.getRowControls().legend.map(({ label, count }) => [label, count]),
    [
      ['Active now', 1],
      ['Upcoming', 0],
      ['Active at set hours, see the notice', 1],
    ],
  );
  assert.equal(h.lines().get('us-tfr:6/5049#1:0').style.kind, 'solid');
  // Before its window it is upcoming, and still says so.
  assert.equal(
    usTfrRecord(unread, NOW - 2 * DAY).activeHours,
    'Active at set hours, see the notice',
  );
});

test('no line of the map label is cut off, in any language', (t) => {
  t.after(() => setLocale('en'));
  // The label is 220 px inside; its font is 6 px a character, 10 px for CJK.
  const width = (text) =>
    [...text.replace(/[\u2068\u2069]/g, '')].reduce(
      (sum, char) => sum + (char > '\u2e80' ? 10 : 6),
      0,
    );
  const unread = row('6/5049', [
    period(NOW - DAY, NOW + DAY, { partTime: true }),
  ]);
  for (const id of LOCALES) {
    setLocale(id);
    for (const details of [
      buildUsTfrCard(active, NOW).details,
      buildUsTfrCard(shared, TUESDAY + 12 * HOUR).details,
      buildUsTfrCard(unread, NOW).details,
      Object.keys(TFR_TYPES).map(
        (typeCode) => buildUsTfrCard({ ...unread, typeCode }, NOW).details[0],
      ),
    ])
      for (const line of details) {
        const text = line.label ? `${line.label} ${line.value}` : line;
        assert.ok(width(text) <= 220, `${id}: ${text}`);
      }
  }
});

test('an area that is over is left out before the next refresh, and the rest stay', async () => {
  const h = harness(async () => answer([active, upcoming]));
  await h.layer.update();
  h.layer.selectById('6/5087#1');
  h.clock.now = NOW + 9 * HOUR;
  assert.deepEqual(
    h.layer.getAnalystRecords().map(({ id }) => id),
    ['6/5102#1'],
  );
  h.layer.clearSelection();
  assert.equal(h.layer.selectById('6/5087#1'), false);
  h.click('us-tfr:6/5087#1:0');
  assert.deepEqual([h.opened, h.overlay.entries], [[], []]);
});

test('switching the layer on redraws what it holds, and drops it after a day', async () => {
  const h = harness(async () => answer([active, upcoming, unknown]));
  await h.layer.update();
  h.layer.disable();
  h.clock.now = NOW + 6 * HOUR;
  h.layer.enable();
  assert.equal(h.lines().get('us-tfr:6/5087#1:0').style.kind, 'solid');
  assert.equal(h.layer.getAnalystRecords().length, 3);
  h.layer.disable();
  h.clock.now = NOW + DAY + 1;
  h.layer.enable();
  assert.equal(h.fills().size, 0);
  assert.deepEqual(h.layer.getAnalystRecords(), []);
});

test('an area changes at its own start and end, with its open label', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(async () => answer([active, upcoming]));
  const pass = (ms) => {
    h.clock.now += ms;
    t.mock.timers.tick(ms);
  };
  await h.layer.update();
  h.layer.selectById('6/5087#1');
  const kind = () => h.lines().get('us-tfr:6/5087#1:0')?.style.kind;
  pass(5 * HOUR - 1);
  assert.equal(kind(), 'dash');
  const asked = h.panel.asked;
  pass(1);
  assert.equal(kind(), 'solid');
  assert.ok(h.overlay.entries[0].details.includes('Active now'));
  assert.ok(h.panel.asked > asked, 'the legend is read again');
  pass(4 * HOUR);
  assert.equal(kind(), undefined);
  assert.deepEqual(h.overlay.entries, []);
  // Off: nothing is left to fire.
  h.layer.disable();
  const lines = h.lines();
  pass(DAY);
  assert.ok(lines.has('us-tfr:6/5102#1:0'));
});

test('a change months away does not overflow the timer; old data goes on time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const set = t.mock.method(globalThis, 'setTimeout');
  const later = row('6/9000', [period(NOW + 40 * DAY, NOW + 41 * DAY)]);
  const h = harness(async () => answer([later]));
  await h.layer.update();
  assert.equal(set.mock.calls.at(-1).arguments[1], DAY + 1);
  assert.equal(h.lines().get('us-tfr:6/9000#1:0').style.kind, 'dash');
  h.clock.now += DAY + 1;
  t.mock.timers.tick(DAY + 1);
  assert.equal(h.lines().size, 0);
});

test('card text follows the language', (t) => {
  t.after(() => setLocale('en'));
  setLocale('de');
  const record = usTfrRecord(active, NOW);
  assert.equal(record.status, 'Jetzt aktiv');
  assert.equal(record.startsAt, '27. Dez. 2026, 19:45 UTC');
});

test('a failed refresh keeps the areas moving through their times, for a day', async (t) => {
  t.mock.method(console, 'warn', () => {});
  let fail = false;
  const h = harness(async () => {
    if (fail) throw new Error('FAA TFR HTTP 502');
    return answer([active, upcoming, unknown]);
  });
  await h.layer.update();
  fail = true;
  h.clock.now = NOW + 6 * HOUR;
  assert.equal(await h.layer.update(), false);
  assert.equal(h.layer.getStats().error, 'FAA TFR HTTP 502');
  assert.equal(h.lines().get('us-tfr:6/5102#1:0').style.kind, 'dash');
  assert.equal(h.lines().get('us-tfr:6/5087#1:0').style.kind, 'solid');
  h.clock.now = NOW + 24 * HOUR;
  await h.layer.update();
  assert.equal(h.fills().size, 1, 'both dated notices are over');
  h.clock.now += 1;
  await h.layer.update();
  assert.equal(h.fills().size, 0, 'day-old data is taken down');
  assert.doesNotMatch(h.layer.getRowControls().info, /FAA/);
});

test('only a snapshot marked stale reads as stale, dated by its own fetch', async () => {
  let stale = true;
  const h = harness(async () =>
    answer([active], { stale, fetchedAt: NOW - 2 * HOUR }),
  );
  await h.layer.update();
  assert.deepEqual(
    [h.layer.getStats().stale, h.layer.getStats().lastUpdate],
    [true, NOW - 2 * HOUR],
  );
  stale = false;
  await h.layer.update();
  assert.equal(h.layer.getStats().stale, false);
});

test('a late refresh cannot publish after disable or destroy', async () => {
  for (const action of ['disable', 'destroy']) {
    let resolve;
    let signal;
    const h = harness((options) => {
      signal = options.signal;
      return new Promise((done) => (resolve = done));
    });
    const pending = h.layer.update();
    h.layer[action]();
    assert.equal(signal.aborted, true);
    assert.equal(h.overlay.visible, false);
    resolve(answer([active]));
    assert.equal(await pending, false);
    assert.equal(h.layer.getStats().count, 0);
  }
  assert.throws(() => createUsTfrLayer(), TypeError);
});
