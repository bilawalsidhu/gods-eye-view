import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countdownText,
  clockLine,
  dayLengthForDay,
  dayLengthMinutes,
  daylightDay,
  durationText,
  localClock,
  utcClock,
} from './contextTime.js';

const NOON_UTC = Date.UTC(2026, 5, 21, 12, 0);

test('local time comes from the zone a weather reading names, else its offset, else nothing', () => {
  assert.equal(utcClock(NOON_UTC), '12:00');
  assert.equal(localClock({ timeZone: 'America/Chicago' }, NOON_UTC), '07:00');
  assert.equal(
    localClock({ timeZone: 'Not/AZone', utcOffsetSeconds: 19800 }, NOON_UTC),
    '17:30',
  );
  assert.equal(localClock({ utcOffsetSeconds: -18000 }, NOON_UTC), '07:00');
  assert.equal(localClock(null, NOON_UTC), null);
  assert.equal(localClock({}, NOON_UTC), null);
});

test('summer has long days in the north and polar night in the south', () => {
  assert.equal(dayLengthMinutes(80, NOON_UTC), 1440, 'midnight sun');
  assert.equal(dayLengthMinutes(-80, NOON_UTC), 0, 'polar night');
  const equator = dayLengthMinutes(0, NOON_UTC);
  assert.ok(
    equator > 715 && equator < 735,
    `about 12 h at the equator, got ${equator}`,
  );
});

test('Tromsø keeps one daylight duration for its civil date', () => {
  const site = { lon: 18.96, zone: { timeZone: 'Europe/Oslo' } };
  const duration = (iso) => dayLengthMinutes(69.65, Date.parse(iso), site);
  const morning = duration('2026-11-26T23:00:00Z');
  assert.equal(duration('2026-11-27T11:00:00Z'), morning);
  assert.equal(duration('2026-11-27T22:59:00Z'), morning);
  assert.ok(morning > 0 && morning < 35);
  assert.equal(duration('2026-11-27T23:00:00Z'), 0);
});

test('daylightDay matches named zone, offset-only and solar longitude dates', () => {
  const at = Date.UTC(2026, 2, 20, 1, 0);
  const zoned = { lon: 0, zone: { timeZone: 'America/New_York' } };
  const offset = { lon: 0, zone: { utcOffsetSeconds: -5 * 3600 } };
  const solar = { lon: -45, zone: null };
  assert.equal(daylightDay(at, zoned), Date.UTC(2026, 2, 19) / 86_400_000);
  assert.equal(daylightDay(at, offset), Date.UTC(2026, 2, 19) / 86_400_000);
  assert.equal(daylightDay(at, solar), Date.UTC(2026, 2, 19) / 86_400_000);
  for (const opts of [zoned, offset, solar, { lon: 0, zone: null }]) {
    assert.equal(
      dayLengthForDay(70, daylightDay(at, opts)),
      dayLengthMinutes(70, at, opts),
    );
  }
});

test('the time line reads local and UTC, or UTC alone until the zone is known', () => {
  const at = Date.UTC(2026, 10, 19, 16, 14);
  assert.equal(
    clockLine({ utcOffsetSeconds: -6 * 3600 }, at),
    '10:14 local, 16:14 UTC',
  );
  assert.equal(clockLine(null, at), '16:14 UTC');
});

test('a duration rounds to the minute before it splits into hours', () => {
  assert.equal(durationText(45), '45 min');
  assert.equal(durationText(119.6), '2 h 0 min');
  assert.equal(durationText(60 + 59.7), '2 h 0 min', 'never "1 h 60 min"');
  assert.equal(durationText(125), '2 h 5 min');
  assert.equal(durationText(1_500), '25 h 0 min');
});

test('a pass counts down to its start, counts what is left while it lasts, then reads its age', () => {
  const from = Date.UTC(2026, 11, 7, 12);
  const to = from + 9 * 60_000 + 30_000;
  assert.equal(
    countdownText(from - (2 * 3600 + 14 * 60) * 1000, from, to),
    'in 2 h 14 min',
  );
  assert.equal(
    countdownText(from - (12 * 60 + 34) * 1000, from, to),
    'in 12:34',
  );
  assert.equal(countdownText(from - 5_000, from, to), 'in 0:05');
  assert.equal(countdownText(from + 10_000, from, to), 'Up now · 9:20 left');
  assert.equal(countdownText(to + 3 * 3_600_000, from, to), '3 h ago');
});

test('more than an hour left of a pass reads in hours and minutes', () => {
  const from = Date.UTC(2026, 11, 7, 12);
  const to = from + 5 * 3_600_000;
  assert.equal(
    countdownText(from + (1 * 3600 + 48 * 60) * 1000, from, to),
    'Up now · 3 h 12 min left',
  );
  assert.equal(
    countdownText(to - 59 * 60_000, from, to),
    'Up now · 59:00 left',
  );
});

test('a row says what is left without the "Up now" lead', () => {
  const from = Date.UTC(2026, 11, 7, 12);
  const to = from + 9 * 60_000 + 30_000;
  assert.equal(
    countdownText(from + 10_000, from, to, { lead: false }),
    '9:20 left',
  );
  assert.equal(
    countdownText(from - 5_000, from, to, { lead: false }),
    'in 0:05',
  );
  assert.equal(
    countdownText(to + 3 * 3_600_000, from, to, { lead: false }),
    '3 h ago',
  );
});
