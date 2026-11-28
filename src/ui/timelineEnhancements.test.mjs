import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia, setActivePinia } from 'pinia';
import { createWorldClock } from '../time/worldClock.js';
import { interpolatePathAt } from '../time/softFollow.js';
import { journeyMoments } from '../time/journeyMoments.js';
import {
  formatOffsetLabel,
  formatWall24,
  formatWallDate,
  parseWallInput,
  shortZoneLabel,
  useTimeZoneStore,
} from './stores/timeZone.js';
import { useEntityCardStore } from './stores/entityCard.js';
import { useWorldTimeStore } from './stores/worldTime.js';
import { extractTimeClause } from './omnibarTime.js';
import { createOmnibar } from './omnibarRows.js';

const NOW = Date.UTC(2026, 10, 27, 14, 30, 0); // 2026-11-27T14:30:00Z
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

test('timeZone helpers format 24h tabular times and round-trip wall inputs cleanly', () => {
  const tokyo = { timeZone: 'Asia/Tokyo', utcOffsetSeconds: 9 * 3600 };
  assert.equal(formatWall24(NOW, { timeZone: 'UTC' }), '14:30');
  assert.equal(formatWall24(NOW, tokyo), '23:30');
  assert.equal(formatWallDate(NOW, tokyo, NOW), 'NOV 27');
  assert.equal(shortZoneLabel({ timeZone: 'UTC' }, NOW), 'UTC');
  assert.equal(formatOffsetLabel(5.5 * 3600), 'UTC+5:30');
  assert.equal(formatOffsetLabel(-6 * 3600), 'UTC−6');

  const parsedTokyo = parseWallInput('2026-11-27T23:30', tokyo);
  assert.equal(parsedTokyo, NOW);

  const kyiv = { timeZone: 'Europe/Kyiv' };
  const parsedKyiv = parseWallInput('2026-11-27T16:30', kyiv);
  assert.equal(parsedKyiv, NOW);
});

test('useTimeZoneStore defaults to place-local when zoomed in and UTC in globe view', () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  const cards = useEntityCardStore(pinia);
  const tz = useTimeZoneStore(pinia);
  tz.setMode('place');

  // Globe view (> 2.5M m height) falls back cleanly to UTC.
  cards.setView({ center: { lat: 35.66, lon: 139.7 }, heightM: 10_000_000 });
  assert.equal(tz.activeZone.effectiveMode, 'utc');
  assert.equal(tz.labelAt(NOW), 'UTC');

  // Zoomed into Tokyo with matching viewWeather zone uses place-local JST/UTC+9.
  cards.setView({ center: { lat: 35.66, lon: 139.7 }, heightM: 50_000 });
  cards.publishViewWeather({
    zone: { point: '35.66,139.7', timeZone: 'Asia/Tokyo', utcOffsetSeconds: 9 * 3600 },
  });
  assert.equal(tz.activeZone.effectiveMode, 'place');
  assert.equal(tz.formatTime(NOW), '23:30');

  // 1-click cycle switches to UTC, then viewer, then back to place.
  tz.cycleMode();
  assert.equal(tz.mode, 'utc');
  assert.equal(tz.formatTime(NOW), '14:30');
  tz.cycleMode();
  assert.equal(tz.mode, 'viewer');
  tz.cycleMode();
  assert.equal(tz.mode, 'place');
});

test('softFollow interpolatePathAt wraps across ±180° antimeridian and holds on gaps', () => {
  const path = [
    [1000, 35.0, 179.5, 10000, 90],
    [1060, 35.0, -179.5, 10000, 90],
    // 4-hour AIS gap (14,400 s > default 3h = 10,800 s)
    [15460, 36.0, -175.0, 10000, 90],
  ];
  const mid = interpolatePathAt(path, 1030 * 1000);
  assert.ok(mid, 'interpolated across antimeridian');
  assert.ok(Math.abs(Math.abs(mid.lon) - 180) < 0.01, `expected ±180°, got ${mid.lon}`);

  const insideGap = interpolatePathAt(path, 8000 * 1000);
  assert.equal(insideGap, null, 'holds camera (returns null) inside transmission gap');

  const atEnd = interpolatePathAt(path, 15460 * 1000);
  assert.equal(atEnd.lon, -175.0);
});

test('journeyMoments detects takeoffs and landings at high-elevation airports like Denver', () => {
  const base = Math.floor(NOW / 1000) - 7200;
  // Denver (1655 m) -> cruise (10,500 m) -> Denver (1660 m)
  const path = [
    [base, 39.86, -104.67, 1655, 0],
    [base + 60, 39.86, -104.67, 1660, 0],
    [base + 120, 39.88, -104.65, 2200, 45],
    [base + 180, 39.92, -104.60, 4500, 45],
    [base + 1800, 40.50, -104.00, 10500, 45],
    [base + 3400, 39.90, -104.62, 2300, 225],
    [base + 3460, 39.86, -104.67, 1660, 225],
    [base + 3520, 39.86, -104.67, 1658, 225],
  ];
  const moments = journeyMoments(path, { kind: 'aircraft', nowMs: NOW });
  const kinds = moments.map((m) => m.kind);
  assert.deepEqual(kinds, ['departed', 'landed']);
});

test('omnibarTime parses standalone dates, ranges, relative offsets, and guards place names', () => {
  const utc = { timeZone: 'UTC', utcOffsetSeconds: 0 };

  const live = extractTimeClause('back to live', { nowMs: NOW, zone: utc });
  assert.equal(live?.time.action, 'live');
  assert.equal(live?.rest, '');

  const date = extractTimeClause('Nov 14', { nowMs: NOW, zone: utc });
  assert.equal(date?.time.action, 'seek');
  assert.equal(date?.rest, '');
  assert.equal(new Date(date.time.atMs).toISOString().slice(0, 10), '2026-11-14');

  const yest = extractTimeClause('Shibuya CCTV yesterday 5pm', {
    nowMs: NOW,
    zone: { timeZone: 'Asia/Tokyo', utcOffsetSeconds: 9 * 3600 },
  });
  assert.equal(yest?.rest, 'Shibuya CCTV');
  assert.equal(yest?.time.action, 'seek');
  // 2026-11-26 17:00 JST = 2026-11-26 08:00 UTC
  assert.equal(new Date(yest.time.atMs).toISOString(), '2026-11-26T08:00:00.000Z');

  const range = extractTimeClause('Ukraine fires Aug 1 to Sep 27', {
    nowMs: NOW,
    zone: utc,
  });
  assert.equal(range?.rest, 'Ukraine fires');
  assert.equal(range?.time.action, 'range');
  assert.equal(range?.time.play, true);
  assert.equal(new Date(range.time.fromMs).toISOString().slice(0, 10), '2026-08-01');
  assert.equal(new Date(range.time.toMs).toISOString().slice(0, 10), '2026-09-27');

  const rel = extractTimeClause('replay tankers in Hormuz last 48h', {
    nowMs: NOW,
    zone: utc,
  });
  assert.equal(rel?.time.action, 'range');
  assert.equal(rel?.time.play, true);
  assert.equal(rel?.time.toMs - rel?.time.fromMs, 48 * HOUR);

  const entity = extractTimeClause('UAL428 yesterday', { nowMs: NOW, zone: utc });
  assert.equal(entity?.rest, 'UAL428');
  assert.equal(entity?.time.action, 'seek');

  // Place-name safety guards: MUST return null!
  for (const place of [
    'July 4th Park',
    'May River',
    'Spring, Texas',
    'Juneau',
    'May 1st Street',
    'What happened yesterday?',
    'live',
  ]) {
    assert.equal(
      extractTimeClause(place, { nowMs: NOW, zone: utc }),
      null,
      `must not misparse "${place}" as a time query`,
    );
  }
});

test('createOmnibar produces executable temporal plans and peels temporal lookup targets', () => {
  const omnibar = createOmnibar({
    layers: [
      { id: 'local-firms', name: 'Active Fires', enabled: false },
      { id: 'cctv', name: 'CCTV', enabled: false },
      { id: 'flights', name: 'Live Flights', enabled: false },
    ],
    getTimeContext: () => ({ nowMs: NOW, zone: { timeZone: 'UTC', utcOffsetSeconds: 0 } }),
  });

  const compound = omnibar.rows('Ukraine fires Aug 1 to Sep 27');
  assert.equal(compound.defaultIndex, 0);
  assert.equal(compound.rows[0].kind, 'plan');
  const kinds = compound.rows[0].steps.map((s) => s.kind);
  assert.ok(kinds.includes('place'));
  assert.ok(kinds.includes('layer'));
  assert.ok(kinds.includes('time'));

  const target = omnibar.lookupTarget('UAL428 yesterday');
  assert.equal(target?.text, 'UAL428');
  assert.ok(Number.isFinite(target?.atMs));
});

test('worldClock.sources preserves optional metadata and worldTime store exposes overlay/windowRequest/rate', () => {
  const clock = createWorldClock({
    now: () => NOW,
    monotonicNow: () => 0,
    requestFrame: null,
    cancelFrame: null,
  });
  const unreg = clock.register({
    id: 'custom-layer',
    label: 'CUSTOM',
    kind: 'frames',
    sourceLabel: 'Custom sensor',
    cadenceMs: 600_000,
    coverage: () => ({ start: NOW - DAY, end: NOW }),
  });
  const [src] = clock.sources();
  assert.equal(src.label, 'CUSTOM');
  assert.equal(src.kind, 'frames');
  assert.equal(src.sourceLabel, 'Custom sensor');
  assert.equal(src.cadenceMs, 600_000);
  unreg();

  const pinia = createPinia();
  setActivePinia(pinia);
  const store = useWorldTimeStore(pinia);
  assert.ok(Number.isFinite(store.time.rate));
  store.setOverlay({ id: 'test', title: 'RAMSTEIN', pins: [] });
  assert.equal(store.overlay.id, 'test');
  store.clearOverlay();
  assert.equal(store.overlay, null);
  store.requestWindow(NOW - 2 * DAY, NOW, { play: true });
  assert.equal(store.windowRequest.play, true);
  assert.equal(store.windowRequest.fromMs, NOW - 2 * DAY);
  store.$dispose();
});
