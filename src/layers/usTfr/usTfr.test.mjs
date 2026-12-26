import assert from 'node:assert/strict';
import test from 'node:test';
import { describeEntity } from '../../data/entityContext.js';
import { clickCard } from '../../data/pickRegistry.js';
import { setLocale } from '../../i18n/index.js';
import { fakeInputUnderLabel } from '../../input/testDoubles.mjs';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { airspaceCardFields } from '../../ui/entityCardFacts.js';
import { TFR_STATUSES, buildUsTfrCard, usTfrRecord } from './cards.js';
import { createUsTfrLayer } from './index.js';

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

function harness(getSnapshot) {
  const clock = { now: NOW };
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
  layer.init(viewer);
  layer.enable();
  const set = (suffix) =>
    [...draw.sets.values()].find(({ spec }) => spec.id.endsWith(suffix));
  return {
    clock,
    layer,
    overlay,
    opened,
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
  withoutShape: 17,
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
    '17 FAA notices have no shape on the map · May be incomplete · not for flight planning',
  );
  assert.match(infoTitle, /^US only\. .*may not be a complete listing/);
  assert.equal(h.layer.getStats().count, 2);
});

test('the count of notices without a shape has a singular and can be absent', async () => {
  let withoutShape = 1;
  const h = harness(async () => answer([active], { withoutShape }));
  const info = () => h.layer.getRowControls().info;
  assert.equal(info(), 'May be incomplete · not for flight planning');
  await h.layer.update();
  assert.match(info(), /^1 FAA notice has no shape on the map · /);
  withoutShape = 0;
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
    'VIP protection · Active now',
    'SFC to 4,999 ft AGL',
    'Dec 27, 2026, 19:45 – Dec 27, 2026, 21:00 UTC',
    '1 more period in the notice',
    'Informational only · not for flight planning',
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

test('missing times, part-time hours and long schedules are said, not hidden', () => {
  const standing = row('9/2934', [
    period(null, null, { lowerAltitude: null, upperAltitude: null }),
  ]);
  const record = usTfrRecord(standing, NOW);
  assert.deepEqual(
    [record.startsAt, record.endsAt, record.upperAltitude],
    ['Not given', 'Not given', 'Not given'],
  );
  assert.deepEqual(buildUsTfrCard(standing, NOW).details, [
    'VIP protection · Active now',
    'Informational only · not for flight planning',
  ]);
  const long = row(
    '6/4990',
    Array.from({ length: 9 }, (_, day) =>
      period(NOW + day * 24 * HOUR, NOW + (day * 24 + 7) * HOUR, {
        partTime: day === 0,
      }),
    ),
  );
  const { activeHours, details } = usTfrRecord(long, NOW);
  assert.equal(activeHours, 'Part of this time only, see the notice');
  assert.equal(details.length, 6);
  assert.equal(details.at(-1).value, '3 more periods in the notice');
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
  assert.doesNotMatch(h.layer.getRowControls().info, /shape/);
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
