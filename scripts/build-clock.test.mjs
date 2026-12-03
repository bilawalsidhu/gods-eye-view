import { test } from 'node:test';
import assert from 'node:assert/strict';

import { clockBuildNumber, clockStamp, clockVersion } from './build-clock.mjs';

const utc = (iso) => new Date(`${iso}Z`);

test('the scheme starts at 1.0.0 and build number 0 on 2026-01-01', () => {
  assert.deepEqual(clockStamp(utc('2026-01-01T00:00:00')), {
    days: 0,
    minutes: 0,
  });
  assert.equal(clockVersion(utc('2026-01-01T00:00:00')), '1.0.0');
  assert.equal(clockBuildNumber(utc('2026-01-01T00:00:00')), 0);
});

test('minutes advance inside a UTC day and do not carry', () => {
  assert.equal(clockVersion(utc('2026-01-01T00:01:00')), '1.0.1');
  assert.equal(clockVersion(utc('2026-01-01T11:30:00')), '1.0.690');
  assert.equal(clockVersion(utc('2026-01-01T23:59:00')), '1.0.1439');
  assert.equal(clockBuildNumber(utc('2026-01-01T23:59:00')), 1439);
});

test('midnight starts the next day at minute zero', () => {
  assert.equal(clockVersion(utc('2026-01-02T00:00:00')), '1.1.0');
  assert.equal(clockVersion(utc('2026-01-01T23:59:59')), '1.0.1439');
  assert.equal(clockBuildNumber(utc('2026-01-02T00:00:00')), 1440);
});

test('the value grows with time across days, months and years', () => {
  const stamps = [
    '2026-01-01T00:00:00',
    '2026-01-01T23:59:00',
    '2026-01-02T00:00:00',
    '2026-02-01T00:00:00',
    '2026-12-31T23:59:00',
    '2027-01-01T00:00:00',
    '2031-06-15T08:45:00',
  ];
  const values = stamps.map((iso) => clockVersion(utc(iso)));
  const numbers = stamps.map((iso) => clockBuildNumber(utc(iso)));
  for (let i = 1; i < values.length; i += 1) {
    const [majorA, minorA, patchA] = values[i - 1].split('.').map(Number);
    const [majorB, minorB, patchB] = values[i].split('.').map(Number);
    assert.ok(
      minorB > minorA || (minorB === minorA && patchB > patchA),
      `${values[i]} must outrank ${values[i - 1]}`,
    );
    assert.equal(majorA, 1);
    assert.equal(majorB, 1);
    assert.ok(
      numbers[i] > numbers[i - 1],
      `${numbers[i]} must outrank ${numbers[i - 1]}`,
    );
  }
});

test('a local build cannot outrank the build made after it', () => {
  // The reported failure: a local `1.0.200` stayed above the feed until run
  // 200. Under the clock both sides are the same function of time.
  const local = utc('2026-12-02T11:30:00');
  const ciOneMinuteLater = utc('2026-12-02T11:31:00');
  const ciNextDay = utc('2026-12-03T00:00:00');

  assert.ok(clockBuildNumber(ciOneMinuteLater) > clockBuildNumber(local));
  assert.ok(clockBuildNumber(ciNextDay) > clockBuildNumber(local));

  const rank = (version) => {
    const [, days, minutes] = version.split('.').map(Number);
    return days * 1440 + minutes;
  };
  assert.equal(
    rank(clockVersion(ciOneMinuteLater)),
    clockBuildNumber(ciOneMinuteLater),
  );
});

test('two builds in the same UTC minute share a version', () => {
  assert.equal(
    clockVersion(utc('2026-12-02T11:30:10')),
    clockVersion(utc('2026-12-02T11:30:59')),
  );
  assert.equal(
    clockBuildNumber(utc('2026-12-02T11:30:10')),
    clockBuildNumber(utc('2026-12-02T11:30:59')),
  );
});

test('the build number is one rising integer Apple and Android accept', () => {
  for (const iso of [
    '2026-01-01T00:00:00',
    '2026-12-31T23:59:00',
    '2030-07-04T12:00:00',
  ]) {
    const number = clockBuildNumber(utc(iso));
    assert.ok(Number.isInteger(number) && number >= 0, `${iso}: ${number}`);
  }
});

test('the marketing version is a plain semantic version', () => {
  assert.match(clockVersion(utc('2026-12-02T11:30:00')), /^1\.\d+\.\d+$/);
});

test('an instant before the epoch is refused instead of encoded', () => {
  assert.throws(() => clockVersion(utc('2025-12-31T23:59:00')), RangeError);
  assert.throws(() => clockBuildNumber(utc('2025-12-31T23:59:00')), RangeError);
});
