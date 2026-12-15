import assert from 'node:assert/strict';
import test from 'node:test';
import { createAirQualityLayer } from './index.js';
import { createWorldClock } from '../../time/worldClock.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';

const HOUR = 3600_000;
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};
const NATIONAL = {
  id: 'national',
  title: 'National',
  label: 'Air quality · National',
  network: 'NATIONAL',
  direct: true,
  parameters: ['PM2.5', 'PM10', 'O3', 'NO2', 'SO2', 'CO'],
};
/** Cape Town's PM2.5 hourly mean, observed at `observedMs`. */
const capeTown = (observedMs = Date.now() - 10 * 60_000, value = 12) => [
  {
    id: 'national:cape-town:PM2.5',
    provider: 'national',
    stationId: 'cape-town',
    name: 'Cape Town',
    zone: 'WC',
    lat: -33.92,
    lon: 18.42,
    parameter: 'PM2.5',
    scale: 'PM2.5',
    units: 'µg/m³',
    value,
    label: String(value),
    kind: 'observation',
    averagingMinutes: 60,
    observedMs,
    color: '#8cb4ce',
  },
];
function harness({
  fieldSource = null,
  clock = createWorldClock(),
  definitions = [NATIONAL],
  getSnapshot = async () => capeTown(),
  getCoverage,
  panel = null,
} = {}) {
  const viewer = { canvas: { clientWidth: 800, clientHeight: 600 } };
  const { draw } = bindFakeDraw(viewer, {
    camera: {
      on: () => () => {},
      viewRectangle: () => ({ west: 10, south: -40, east: 30, north: -25 }),
      pose: () => ({ height: 2_000_000 }),
    },
    query: {
      pickEllipsoid: (x, y) =>
        fromDegrees(18.42 + (x - 400) * 0.001, -33.92 + (300 - y) * 0.001),
      isOccluded: () => false,
    },
    globe: {
      isSettled: () => true,
      imagery: { add: (spec) => ({ spec, remove() {} }) },
    },
  });
  const layer = createAirQualityLayer({
    source: { definitions, getSnapshot, getCoverage },
    overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
    fieldSource,
    clock,
    registerCredit: () => true,
  });
  layer.init(viewer, { panel });
  layer.enable();
  return { layer, clock, points: () => draw.find('air-quality:points:') };
}

const followed = () => createWorldClock({ follow: ['air-quality'] });
/** The start of the hour `hours` before the current one. */
const hourAgo = (hours) => Math.floor(Date.now() / HOUR) * HOUR - hours * HOUR;

/**
 * A source answering any time asked: the hour's mean, or now's, and saying
 * which time it answered for, as the snapshot source does.
 */
function timedSource({ answersTime = true, rows } = {}) {
  const asked = [];
  let answered = null;
  return {
    asked,
    getSnapshot: async (request) => {
      asked.push(request);
      answered = answersTime ? (request.atMs ?? null) : null;
      return rows
        ? rows(request)
        : capeTown(
            request.atMs ?? Date.now() - 10 * 60_000,
            request.atMs ? 30 : 12,
          );
    },
    getCoverage: () => ({ stale: false, partial: false, atMs: answered }),
  };
}

test('stations follow the timeline to a past hour and back', async () => {
  const source = timedSource();
  const h = harness({ clock: followed(), ...source });
  await h.layer.update();
  await settle();
  assert.equal(h.points().show, true);
  assert.equal(source.asked.at(-1).atMs, undefined);

  // Seeking three and a half hours back asks for the start of that hour.
  const hour = hourAgo(3);
  h.clock.seek(hour + 30 * 60_000);
  await settle();
  assert.equal(source.asked.at(-1).atMs, hour);
  assert.equal(h.points().show, true);
  assert.equal(h.points().items.size, 1);
  assert.equal(h.layer.getRowControls().summary.status, '1 station');
  assert.equal(
    h.layer.getRowControls().summary.validTime,
    new Date(hour).toISOString(),
  );

  // Within the same hour nothing more is asked.
  const asks = source.asked.length;
  h.clock.seek(hour + 50 * 60_000);
  await settle();
  assert.equal(source.asked.length, asks);

  // Back at now the stations are now's again.
  h.clock.goLive();
  await settle();
  assert.equal(source.asked.at(-1).atMs, undefined);
  assert.equal(h.points().show, true);
  assert.notEqual(
    h.layer.getRowControls().summary.validTime,
    new Date(hour).toISOString(),
  );
});

test('a source that answers only now draws no stations in the past', async () => {
  const source = timedSource({ answersTime: false });
  const h = harness({ clock: followed(), ...source });
  await h.layer.update();
  await settle();
  h.clock.seek(hourAgo(5));
  await settle();
  assert.equal(source.asked.at(-1).atMs, hourAgo(5));
  assert.equal(h.points().show, false);
  assert.equal(h.layer.getRowControls().summary.status, '');
});

test('past readings are aged against the hour asked', async () => {
  const hour = hourAgo(10);
  const source = timedSource({
    rows: ({ atMs }) =>
      atMs === undefined
        ? capeTown()
        : [
            // Two hours before the hour asked: drawn at it, though ten
            // hours old now.
            ...capeTown(atMs - 2 * HOUR),
            // Seven hours before it, and after it: neither is drawn.
            ...capeTown(atMs - 7 * HOUR).map((r) => ({
              ...r,
              id: 'old',
              stationId: 'old',
              lon: 20,
            })),
            ...capeTown(atMs + HOUR).map((r) => ({
              ...r,
              id: 'late',
              stationId: 'late',
              lon: 22,
            })),
          ],
  });
  const h = harness({ clock: followed(), ...source });
  await h.layer.update();
  await settle();
  h.clock.seek(hour);
  await settle();
  assert.equal(h.points().show, true);
  assert.equal(h.points().items.size, 1);
  assert.equal(
    h.layer.getRowControls().summary.validTime,
    new Date(hour - 2 * HOUR).toISOString(),
  );
});

test('ahead of now no station is drawn and none is asked for', async () => {
  const source = timedSource();
  const h = harness({ clock: followed(), ...source });
  await h.layer.update();
  await settle();
  const asks = source.asked.length;
  h.clock.seek(Date.now() + 5 * HOUR);
  await settle();
  assert.equal(source.asked.length, asks);
  assert.equal(h.points().show, false);
});

test('a layer the clock does not follow stays at now', async () => {
  const source = timedSource();
  const h = harness({ ...source });
  await h.layer.update();
  await settle();
  h.clock.seek(hourAgo(4));
  await settle();
  assert.ok(source.asked.every((r) => r.atMs === undefined));
  assert.equal(h.points().show, true);
});

test('a past hour shown arms no age-out on the wall clock', async (t) => {
  const source = timedSource({
    rows: ({ atMs }) =>
      atMs === undefined ? capeTown() : capeTown(atMs - 2 * HOUR),
  });
  const h = harness({ clock: followed(), ...source });
  await h.layer.update();
  await settle();
  h.clock.seek(hourAgo(30));
  await settle();
  assert.equal(h.points().show, true);
  // Each age-out merges again: none is armed while the hour is shown.
  const armed = [];
  const real = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => {
    armed.push(ms);
    return real(fn, ms, ...rest);
  });
  h.layer.setParams({ stations: false });
  h.layer.setParams({ stations: true });
  await h.layer.update();
  await settle();
  await new Promise((r) => real(r, 1200));
  // A 0 ms timer is the ground pass that stands the dots. An age-out waits a
  // second past its deadline, and the hour's readings are long past theirs on
  // the wall clock, so one armed here would wait exactly 1000 ms.
  assert.ok(
    armed.filter((ms) => ms > 0).every((ms) => ms > 2000),
    `armed ${JSON.stringify(armed)}`,
  );
});

test('at a past hour Context reads the stations the map shows', async () => {
  const source = timedSource();
  const h = harness({ clock: followed(), ...source });
  await h.layer.update();
  await settle();
  const before = h.layer.getStats().recordsRevision;
  h.clock.seek(hourAgo(3) + 30 * 60_000);
  await settle();
  assert.equal(h.points().show, true);
  const population = h.layer.getContextPopulation();
  assert.equal(population.length, 1);
  assert.match(h.layer.getContextSummary({ population }).caption, /of 1$/);
  assert.notEqual(h.layer.getStats().recordsRevision, before);
});

test('at a past hour no source answered for, Context has no stations', async () => {
  const source = timedSource({ answersTime: false });
  const h = harness({ clock: followed(), ...source });
  await h.layer.update();
  await settle();
  h.clock.seek(hourAgo(5));
  await settle();
  assert.equal(h.points().show, false);
  assert.deepEqual(h.layer.getContextPopulation(), []);
});

/** Real worldClock with deterministic monotonic time and explicit tick control. */
function steppedClock(wallMs) {
  let wall = wallMs;
  let mono = 0;
  let tickFn = null;
  const clock = createWorldClock({
    follow: ['air-quality'],
    now: () => wall,
    monotonicNow: () => mono,
    setInterval: (fn) => {
      tickFn = fn;
      return 1;
    },
    clearInterval: () => {
      tickFn = null;
    },
    requestFrame: null,
    cancelFrame: null,
  });
  return {
    clock,
    advance(realMs) {
      mono += realMs;
      tickFn?.();
    },
    setWall(nextWall) {
      wall = nextWall;
    },
  };
}

const pm25Station = (id, lat, lon, observedMs, value = 12) => ({
  id: `national:${id}:PM2.5`,
  provider: 'national',
  stationId: id,
  name: id,
  zone: 'WC',
  lat,
  lon,
  parameter: 'PM2.5',
  scale: 'PM2.5',
  units: 'µg/m³',
  value,
  label: String(value),
  kind: 'observation',
  averagingMinutes: 60,
  observedMs,
  color: '#8cb4ce',
});

test('same-hour seek and live boundary hide future observations without refetching', async (t) => {
  const hourStart = Date.UTC(2026, 10, 26, 12, 0, 0);
  const wallNow = hourStart + 45 * 60_000;
  const { clock } = steppedClock(wallNow);
  const rows = [
    pm25Station('early', -33.92, 18.42, hourStart + 5 * 60_000, 10),
    pm25Station('mid', -33.5, 19.0, hourStart + 25 * 60_000, 20),
    pm25Station('late', -33.1, 19.5, hourStart + 40 * 60_000, 35),
  ];
  const source = timedSource({ rows: () => rows });
  const h = harness({ clock, ...source });
  t.after(() => h.layer.destroy());
  h.layer.setParams({ view: 'PM2.5' });
  await settle();
  assert.equal(source.asked.length, 1);
  assert.equal(h.points().items.size, 3);

  // Select the newest station while live, then rewind within the same hour.
  h.layer.setParams({ station: 'national:late:PM2.5' });
  assert.equal(
    h.layer.getRowControls().summary.result?.key,
    'national:late:PM2.5',
  );

  clock.seek(hourStart + 15 * 60_000);
  await settle();
  assert.equal(
    source.asked.length,
    1,
    'same-hour seek reuses held live snapshot',
  );
  assert.deepEqual(
    h.layer.getContextPopulation().map((r) => r.stationId),
    ['early'],
  );
  assert.deepEqual(
    h.layer.getAnalystRecords().map((r) => r.id),
    ['national:early:PM2.5'],
  );
  assert.equal(h.points().items.has('air-quality:national:early:PM2.5'), true);
  assert.equal(h.points().items.has('air-quality:national:mid:PM2.5'), false);
  assert.equal(h.points().items.has('air-quality:national:late:PM2.5'), false);
  assert.equal(h.layer.getStats().observedAt, hourStart + 5 * 60_000);
  const at15 = h.layer.getRowControls();
  assert.equal(
    at15.summary.validTime,
    new Date(hourStart + 5 * 60_000).toISOString(),
  );
  assert.equal(
    at15.summary.result,
    null,
    'selected future reading does not leak into the card after rewind',
  );
  // getValueAt near the future station sees no measurement at 12:15.
  assert.equal(h.layer.getValueAt(-33.1, 19.5)?.value, null);

  // Seek forward within the same hour past mid (12:25) but before late (12:40).
  clock.seek(hourStart + 30 * 60_000);
  await settle();
  assert.equal(source.asked.length, 1);
  assert.deepEqual(
    h.layer
      .getContextPopulation()
      .map((r) => r.stationId)
      .sort(),
    ['early', 'mid'],
  );

  // Return across the live boundary: late reappears without refetching.
  clock.goLive();
  await settle();
  assert.equal(source.asked.length, 1);
  assert.equal(h.points().items.size, 3);
  assert.equal(
    h.layer.getRowControls().summary.result?.key,
    'national:late:PM2.5',
  );
});

test('within-hour playback re-evaluates only on exact observation and expiry crossings with zero per-tick work', async (t) => {
  const hourStart = Date.UTC(2026, 10, 26, 12, 0, 0);
  const wallNow = hourStart + 45 * 60_000;
  const { clock, advance } = steppedClock(wallNow);
  const rows = [
    pm25Station('early', -33.92, 18.42, hourStart + 5 * 60_000, 10),
    pm25Station('appearing', -33.5, 19.0, hourStart + 20 * 60_000, 25),
    // Observed 06:25: still valid at 12:25:00, expires strictly after 12:25:00.
    pm25Station(
      'expiring',
      -33.1,
      19.5,
      hourStart - 6 * HOUR + 25 * 60_000,
      18,
    ),
  ];
  const source = timedSource({ rows: () => rows });
  let invalidations = 0;
  const h = harness({
    clock,
    ...source,
    panel: { invalidate: () => invalidations++ },
  });
  t.after(() => h.layer.destroy());
  h.layer.setParams({ view: 'PM2.5' });
  await settle();
  assert.equal(source.asked.length, 1);

  // Rewind to 12:10: early and expiring are valid; appearing (12:20) is hidden.
  clock.seek(hourStart + 10 * 60_000);
  assert.deepEqual(
    h.layer
      .getContextPopulation()
      .map((r) => r.stationId)
      .sort(),
    ['early', 'expiring'],
  );

  // Start continuous play at 60x (1 real second = 1 simulated minute).
  clock.play({ rate: 60 });
  const revAfterStart = h.layer.getStats().recordsRevision;
  const invAfterStart = invalidations;

  // Ticks 12:11 .. 12:19: no observation/expiry boundary crossed -> zero apply/notify/fetch.
  for (let m = 1; m <= 9; m++) advance(1000);
  assert.equal(h.layer.getStats().recordsRevision, revAfterStart);
  assert.equal(invalidations, invAfterStart);
  assert.equal(source.asked.length, 1);

  // Tick 12:20:00 exact landing -> appearing enters once.
  advance(1000);
  assert.equal(h.layer.getStats().recordsRevision, revAfterStart + 1);
  assert.equal(invalidations, invAfterStart + 1);
  assert.deepEqual(
    h.layer
      .getContextPopulation()
      .map((r) => r.stationId)
      .sort(),
    ['appearing', 'early', 'expiring'],
  );
  assert.equal(source.asked.length, 1);

  // Ticks 12:21 .. 12:25:00: exact 6h expiry boundary is inclusive -> still valid, zero work.
  const revAt20 = h.layer.getStats().recordsRevision;
  const invAt20 = invalidations;
  for (let m = 1; m <= 5; m++) advance(1000);
  assert.equal(h.layer.getStats().recordsRevision, revAt20);
  assert.equal(invalidations, invAt20);
  assert.equal(
    h.layer.getContextPopulation().some((r) => r.stationId === 'expiring'),
    true,
  );

  // Cross 12:25:00 -> 12:25:06: expiring leaves once.
  advance(100);
  assert.equal(h.layer.getStats().recordsRevision, revAt20 + 1);
  assert.equal(invalidations, invAt20 + 1);
  assert.deepEqual(
    h.layer
      .getContextPopulation()
      .map((r) => r.stationId)
      .sort(),
    ['appearing', 'early'],
  );
  assert.equal(source.asked.length, 1);

  // Remaining ticks up to 12:44:06: zero apply/notify/fetch.
  const revAt25 = h.layer.getStats().recordsRevision;
  const invAt25 = invalidations;
  for (let m = 0; m < 19; m++) advance(1000);
  assert.equal(h.layer.getStats().recordsRevision, revAt25);
  assert.equal(invalidations, invAt25);
  assert.equal(source.asked.length, 1);

  // Crossing wallNow (12:45) into future hides stations without fetching.
  advance(2000);
  assert.equal(h.points().show, false);
  assert.equal(h.layer.getStats().count, 0);
  assert.deepEqual(h.layer.getContextPopulation(), []);
  assert.equal(source.asked.length, 1);
});

test('direction reversal and backward crossings re-evaluate held readings without jumps or refetches', async (t) => {
  const hourStart = Date.UTC(2026, 10, 26, 12, 0, 0);
  const wallNow = hourStart + 45 * 60_000;
  let live = true;
  let cursor = wallNow;
  let rate = 60;
  const listeners = new Set();
  const emit = () => {
    for (const fn of [...listeners]) fn();
  };
  const clock = {
    follows: (id) => id === 'air-quality',
    isLive: () => live,
    isPlaying: () => !live,
    getRate: () => rate,
    wallNow: () => wallNow,
    now: () => (live ? wallNow : cursor),
    timeFor: () => () => (live ? wallNow : cursor),
    getState: () => ({ live, timeMs: live ? wallNow : cursor, jumps: 0 }),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const rows = [
    pm25Station('early', -33.92, 18.42, hourStart + 5 * 60_000, 10),
    pm25Station('late', -33.5, 19.0, hourStart + 30 * 60_000, 28),
    pm25Station(
      'expiring',
      -33.1,
      19.5,
      hourStart - 6 * HOUR + 25 * 60_000,
      18,
    ),
  ];
  const source = timedSource({ rows: () => rows });
  const h = harness({ clock, ...source });
  t.after(() => h.layer.destroy());
  h.layer.setParams({ view: 'PM2.5' });
  await settle();
  assert.equal(source.asked.length, 1);

  // Enter recorded playback at 12:35 (early + late shown; expiring already >6h old).
  live = false;
  cursor = hourStart + 35 * 60_000;
  emit();
  assert.deepEqual(
    h.layer
      .getContextPopulation()
      .map((r) => r.stationId)
      .sort(),
    ['early', 'late'],
  );

  // Forward ticks 12:36, 12:37: no crossing -> zero apply work.
  const revForward = h.layer.getStats().recordsRevision;
  cursor = hourStart + 36 * 60_000;
  emit();
  cursor = hourStart + 37 * 60_000;
  emit();
  assert.equal(h.layer.getStats().recordsRevision, revForward);

  // Reverse direction to 12:36 (without changing jumps): re-evaluates once on reversal.
  rate = -60;
  cursor = hourStart + 36 * 60_000;
  emit();
  const revAfterReverse = h.layer.getStats().recordsRevision;
  assert.equal(revAfterReverse, revForward + 1);

  // Steady backward ticks down to exact 12:30:00 (still valid) -> zero apply work.
  for (const min of [35, 34, 33, 32, 31, 30]) {
    cursor = hourStart + min * 60_000;
    emit();
  }
  assert.equal(h.layer.getStats().recordsRevision, revAfterReverse);
  assert.equal(
    h.layer.getContextPopulation().some((r) => r.stationId === 'late'),
    true,
  );

  // Backward crossing below 12:30 -> late disappears.
  cursor = hourStart + 30 * 60_000 - 1;
  emit();
  assert.equal(h.layer.getStats().recordsRevision, revAfterReverse + 1);
  assert.deepEqual(
    h.layer.getContextPopulation().map((r) => r.stationId),
    ['early'],
  );

  // Backward crossing onto 12:25:00 (expiring's 6h window) -> expiring returns.
  cursor = hourStart + 25 * 60_000;
  emit();
  assert.deepEqual(
    h.layer
      .getContextPopulation()
      .map((r) => r.stationId)
      .sort(),
    ['early', 'expiring'],
  );
  assert.equal(source.asked.length, 1);
});

test('recorded pause within the current hour arms no wall-clock age-out timer', async (t) => {
  const hourStart = Date.UTC(2026, 10, 26, 12, 0, 0);
  const wallNow = hourStart + 45 * 60_000;
  const { clock } = steppedClock(wallNow);
  const rows = [
    pm25Station('near-edge', -33.92, 18.42, wallNow - 6 * HOUR + 5_000, 14),
  ];
  const source = timedSource({ rows: () => rows });
  const h = harness({ clock, ...source });
  t.after(() => h.layer.destroy());
  h.layer.setParams({ view: 'PM2.5' });
  await settle();

  const armed = [];
  const realSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => {
    armed.push(ms);
    return realSetTimeout(fn, ms, ...rest);
  });

  // Pause recorded at 12:15: no wall-clock age-out timer should be armed.
  clock.seek(hourStart + 15 * 60_000);
  assert.equal(h.points().items.size, 1);
  assert.deepEqual(
    armed.filter((ms) => ms > 0),
    [],
  );

  // Return to live: wall-clock age-out (~6 s) is re-armed.
  clock.goLive();
  assert.ok(
    armed.some((ms) => ms >= 5_000 && ms <= 7_000),
    `expected live age-out timer, got ${JSON.stringify(armed)}`,
  );
});
