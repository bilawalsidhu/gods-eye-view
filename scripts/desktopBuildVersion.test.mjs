import { test } from 'node:test';
import assert from 'node:assert/strict';

import { desktopVersion } from '../desktop/buildVersion.mjs';

const utc = (iso) => new Date(`${iso}Z`);

test('the scheme starts at 1.0.0 on 2026-01-01', () => {
  assert.equal(desktopVersion(utc('2026-01-01T00:00:00')), '1.0.0');
});

test('minutes advance inside a UTC day and do not carry', () => {
  assert.equal(desktopVersion(utc('2026-01-01T00:01:00')), '1.0.1');
  assert.equal(desktopVersion(utc('2026-01-01T11:30:00')), '1.0.690');
  assert.equal(desktopVersion(utc('2026-01-01T23:59:00')), '1.0.1439');
});

test('midnight starts the next day at minute zero', () => {
  assert.equal(desktopVersion(utc('2026-01-02T00:00:00')), '1.1.0');
  assert.equal(desktopVersion(utc('2026-01-01T23:59:59')), '1.0.1439');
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
  const values = stamps.map((iso) => desktopVersion(utc(iso)));
  for (let i = 1; i < values.length; i += 1) {
    const [majorA, minorA, patchA] = values[i - 1].split('.').map(Number);
    const [majorB, minorB, patchB] = values[i].split('.').map(Number);
    assert.ok(
      minorB > minorA || (minorB === minorA && patchB > patchA),
      `${values[i]} must outrank ${values[i - 1]}`,
    );
    assert.equal(majorA, 1);
    assert.equal(majorB, 1);
  }
});

test('a local build cannot outrank the build made after it', () => {
  // The reported failure: a local `1.0.200` stayed above the feed until run
  // 200. Under the clock both sides are the same function of time, so the
  // later build always wins, whoever built it.
  const local = utc('2026-12-02T11:30:00');
  const ciOneMinuteLater = utc('2026-12-02T11:31:00');
  const ciNextDay = utc('2026-12-03T00:00:00');

  const rank = (version) => {
    const [, days, minutes] = version.split('.').map(Number);
    return days * 1440 + minutes;
  };
  assert.ok(rank(desktopVersion(ciOneMinuteLater)) > rank(desktopVersion(local)));
  assert.ok(rank(desktopVersion(ciNextDay)) > rank(desktopVersion(local)));
});

test('two builds in the same UTC minute share a version', () => {
  assert.equal(
    desktopVersion(utc('2026-12-02T11:30:10')),
    desktopVersion(utc('2026-12-02T11:30:59')),
  );
});

test('every component fits the 16 bits Windows VERSIONINFO stores', () => {
  for (const iso of ['2026-01-01T00:00:00', '2026-12-31T23:59:00', '2030-07-04T12:00:00']) {
    const parts = desktopVersion(utc(iso)).split('.').map(Number);
    assert.equal(parts.length, 3);
    for (const part of parts) {
      assert.ok(Number.isInteger(part) && part >= 0 && part <= 65_535, `${iso}: ${part}`);
    }
  }
});

test('the result is a plain semantic version', () => {
  assert.match(desktopVersion(utc('2026-12-02T11:30:00')), /^1\.\d+\.\d+$/);
});

test('an instant before the epoch is refused instead of encoded', () => {
  assert.throws(() => desktopVersion(utc('2025-12-31T23:59:00')), RangeError);
});
