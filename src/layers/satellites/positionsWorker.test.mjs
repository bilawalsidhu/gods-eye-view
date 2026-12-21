// src/layers/satellites/positionsWorker.test.mjs — Nearby's satellite
// positions from the positions worker: the same records getAnalystRecords
// gives at the same time, no SGP4 on the main thread, and a new answer moves
// the records revision the panels read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { twoline2satrec } from 'satellite.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { layerRecordsNear, nearbyForLayer } from '../../data/entityContext.js';
import { createOrbits } from './orbits.js';
import { createRecords } from './records.js';
import { createPositionsClient } from './positionsClient.js';
import { createPositionsHandler } from './positionsWorker.js';
import { packSatrecs, unpackSatrecs } from './sgp4Geodetic.js';

const TLES = {
  // Near-Earth (SGP4).
  25544: [
    'ISS (ZARYA)',
    '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927',
    '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537',
  ],
  // Half-day orbit (SDP4, resonant).
  24876: [
    'GPS BIIR-2',
    '1 24876U 97035A   08264.20231936  .00000024  00000-0  10000-3 0  4392',
    '2 24876  55.4542 182.2364 0039437 115.0428 245.4086  2.00563208 81375',
  ],
  // Geostationary (SDP4, synchronous).
  28884: [
    'GEO SAT',
    '1 28884U 05041A   08264.50000000 -.00000123  00000-0  00000-0 0  9991',
    '2 28884   0.0157 270.1234 0002345 123.4567 236.5432  1.00271234 66789',
  ],
  // A Starlink extra, shown in dense mode.
  44713: [
    'STARLINK-1007',
    '1 44713U 19074A   08264.50000000  .00001000  00000-0  70000-4 0  9990',
    '2 44713  53.0540 100.0000 0001400  90.0000 270.0000 15.06390000 10000',
  ],
};
const AT = Date.UTC(2008, 8, 20, 12);
/** The drawn dots of entries placed without elements: lon, lat, height. */
const DRAWN = new Map([
  [99001, [10, 20, 500_000]],
  [99003, [-70, -35, 700_000]],
]);

/** An in-process worker: every message crosses as structured-clone data. */
function fakeWorker() {
  const worker = { posted: [], terminated: false, onmessage: null };
  const handler = createPositionsHandler({
    post: (message, transfer) => {
      const data = structuredClone(message, { transfer });
      queueMicrotask(() => worker.onmessage?.({ data }));
    },
  });
  worker.postMessage = (message, transfer) => {
    worker.posted.push(message.type);
    handler.handle(structuredClone(message, { transfer }));
  };
  worker.terminate = () => {
    worker.terminated = true;
  };
  return worker;
}

/** The records a Nearby answer's light points stand for. */
const recordsOf = (answer) =>
  answer.points.map((point) => answer.source.recordForPoint(point));

const settle = () => new Promise((resolve) => setImmediate(resolve));

function layer({ createWorker = fakeWorker, now = AT, extra } = {}) {
  const catalog = new Map();
  for (const [id, [name, l1, l2]] of Object.entries(TLES)) {
    const noradId = Number(id);
    catalog.set(noradId, {
      name,
      satrec: twoline2satrec(l1, l2),
      group: noradId === 44713 ? 'dense' : 'stations',
      satelliteClass: noradId === 44713 ? 'starlink' : 'stations',
    });
  }
  // A catalog entry with no elements is placed by its drawn dot.
  catalog.set(99001, { name: 'DRAWN ONLY', group: 'stations' });
  extra?.(catalog);
  const hidden = new Set();
  const panel = { invalidations: 0, invalidate: () => panel.invalidations++ };
  const state = {
    _enabled: true,
    _catalog: catalog,
    _catalogRevision: 1,
    _trackedNorad: 28884,
    _panel: panel,
    _nearbyRevision: 0,
    now: () => now,
  };
  const orbits = createOrbits({ state, services: {}, parts: {}, source: {} });
  let mainThreadPropagations = 0;
  const parts = {
    orbits: {
      propagatePosition(satrec, date) {
        mainThreadPropagations++;
        return orbits.propagatePosition(satrec, date);
      },
    },
    rendering: {
      _pointPosition: (noradId) =>
        DRAWN.has(noradId) ? fromDegrees(...DRAWN.get(noradId)) : null,
    },
    controls: { _classVisible: (noradId) => !hidden.has(noradId) },
  };
  const workers = [];
  parts.positions = createPositionsClient({
    state,
    createWorker: () => {
      const worker = createWorker();
      if (worker) workers.push(worker);
      return worker;
    },
  });
  const records = createRecords({ state, parts });
  return {
    state,
    parts,
    records,
    panel,
    hidden,
    workers,
    setNow: (ms) => (now = ms),
    propagations: () => mainThreadPropagations,
  };
}

test('satrecs packed for the worker come back field for field', () => {
  const satrecs = [
    twoline2satrec(TLES[25544][1], TLES[25544][2]),
    null,
    twoline2satrec(TLES[28884][1], TLES[28884][2]),
    { odd: 'shape', no: 1 },
  ];
  const back = unpackSatrecs(structuredClone(packSatrecs(satrecs)));
  assert.equal(back[1], null);
  for (const i of [0, 2, 3]) {
    assert.deepEqual(
      Object.keys(back[i]).sort(),
      Object.keys(satrecs[i]).sort(),
    );
    for (const key of Object.keys(satrecs[i]))
      assert.ok(Object.is(back[i][key], satrecs[i][key]), `${i}.${key}`);
  }
});

test("the worker's records equal getAnalystRecords at the time it answered for, exactly", async () => {
  for (const at of [AT, AT + 37 * 60_000 + 123, AT + 9 * 86_400_000]) {
    const { records, state, hidden } = layer({ now: at });
    // A hidden class stays out of both; the first time only.
    if (at === AT) hidden.add(24876);
    assert.deepEqual(records.getNearbyRecords(100_000), { pending: true });
    await settle();
    const answer = records.getNearbyRecords(100_000);
    assert.equal(answer.atMs, at);
    // The same time, read on the main thread.
    state.now = () => at;
    const expected = records.getAnalystRecords(100_000);
    assert.deepStrictEqual(recordsOf(answer), expected);
    assert.deepEqual(
      recordsOf(answer).map((record) => record.noradId),
      at === AT
        ? ['28884', '25544', '99001', '44713']
        : ['28884', '24876', '25544', '99001', '44713'],
      'tracked first, the drawn-only one in, dense last',
    );
    for (const record of recordsOf(answer)) {
      if (record.noradId === '99001') continue;
      assert.ok(Number.isFinite(record.lat) && Number.isFinite(record.lon));
      assert.ok(Number.isFinite(record.speedMps), 'propagated, not drawn');
    }
  }
});

test('Nearby propagates nothing on the main thread while the worker runs', async () => {
  const { records, propagations, workers } = layer();
  records.getNearbyRecords(100_000);
  await settle();
  const answer = records.getNearbyRecords(100_000);
  assert.equal(recordsOf(answer).length, 5);
  assert.equal(propagations(), 0, 'no propagatePosition on the main thread');
  assert.deepEqual(workers[0].posted, ['catalog', 'propagate']);
  // Other callers stay synchronous.
  records.getAnalystRecords(100_000);
  assert.equal(propagations(), 4);
});

test('an answer moves the records revision and tells the panel, once', async () => {
  const { records, state, panel } = layer();
  records.getNearbyRecords(100_000);
  records.getNearbyRecords(100_000);
  assert.equal(state._nearbyRevision, 0);
  await settle();
  assert.equal(state._nearbyRevision, 1);
  assert.equal(panel.invalidations, 1);
  // Reading the answer asks nothing more while the world time holds.
  records.getNearbyRecords(100_000);
  await settle();
  assert.equal(state._nearbyRevision, 1);
});

test('a moved time asks again only once the answer is a second old', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { records, state, setNow, workers } = layer();
  records.getNearbyRecords(100_000);
  await settle();
  setNow(AT + 60_000);
  const kept = records.getNearbyRecords(100_000);
  assert.equal(kept.atMs, AT, 'the last answer shows until the next');
  assert.equal(workers[0].posted.length, 2, 'too soon to ask again');
  t.mock.timers.tick(1000);
  records.getNearbyRecords(100_000);
  await settle();
  assert.equal(state._nearbyRevision, 2);
  assert.equal(records.getNearbyRecords(100_000).atMs, AT + 60_000);
  assert.deepEqual(workers[0].posted, ['catalog', 'propagate', 'propagate']);
});

test('a changed catalog is sent again and its new satellites follow', async () => {
  const { records, state, workers } = layer();
  records.getNearbyRecords(100_000);
  await settle();
  const sat = state._catalog.get(25544);
  state._catalog.set(25545, {
    ...sat,
    name: 'NEW',
    satrec: twoline2satrec(TLES[25544][1], TLES[25544][2]),
  });
  state._catalogRevision++;
  const before = records.getNearbyRecords(100_000);
  assert.ok(!recordsOf(before).some((record) => record.noradId === '25545'));
  await settle();
  const after = records.getNearbyRecords(100_000);
  assert.ok(recordsOf(after).some((record) => record.noradId === '25545'));
  assert.deepStrictEqual(recordsOf(after), records.getAnalystRecords(100_000));
  assert.deepEqual(workers[0].posted, [
    'catalog',
    'propagate',
    'catalog',
    'propagate',
  ]);
});

test('a class shown after the answer is asked for', async () => {
  const { records, hidden } = layer();
  hidden.add(24876);
  records.getNearbyRecords(100_000);
  await settle();
  hidden.delete(24876);
  assert.ok(
    !recordsOf(records.getNearbyRecords(100_000)).some(
      (r) => r.noradId === '24876',
    ),
  );
  await settle();
  assert.deepStrictEqual(
    recordsOf(records.getNearbyRecords(100_000)),
    records.getAnalystRecords(100_000),
  );
});

test('with no worker Nearby reads the records on the main thread', () => {
  const { records } = layer({ createWorker: () => null });
  assert.equal(records.getNearbyRecords(100_000), null);
  assert.equal(records.getNearbyRecords(100_000), null);
  // Node has no Worker: the default reader finds none either.
  const state = {
    _enabled: true,
    _catalog: new Map([[1, {}]]),
    _catalogRevision: 0,
  };
  const client = createPositionsClient({ state });
  client.request(AT, () => true);
  assert.equal(client.available(), false);
});

test('turning the layer off stops the worker', async () => {
  const { records, parts, workers } = layer();
  records.getNearbyRecords(100_000);
  await settle();
  parts.positions.close();
  assert.equal(workers[0].terminated, true);
  assert.equal(parts.positions.latest(), null);
  assert.deepEqual(records.getNearbyRecords(100_000), { pending: true });
  assert.equal(workers.length, 2, 'a later read starts another');
});

/** The layer with a panel that reads Nearby again whenever it is told. */
function readingLayer() {
  const built = layer();
  const { records, panel } = built;
  panel.invalidate = () => {
    panel.invalidations++;
    records.getNearbyRecords(100_000);
  };
  const catalogSends = () =>
    built.workers
      .flatMap((worker) => worker.posted)
      .filter((type) => type === 'catalog').length;
  /** Add one dense entry, as one chunk of the dense load does. */
  const grow = (i) => {
    const iss = built.state._catalog.get(25544);
    built.state._catalog.set(70_000 + i, {
      name: `STARLINK-GROW-${i}`,
      satrec: iss.satrec,
      group: 'dense',
      satelliteClass: 'starlink',
    });
  };
  return { ...built, catalogSends, grow };
}

test('a catalog growing under one revision is sent again at most once a second', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const { records, catalogSends, grow } = readingLayer();
  records.getNearbyRecords(100_000);
  await settle();
  // The dense load: one entry per 5 ms chunk, each read by the panel.
  for (let i = 0; i < 40; i++) {
    t.mock.timers.tick(5);
    grow(i);
    records.getNearbyRecords(100_000);
    await settle();
  }
  assert.equal(catalogSends(), 1, 'no resend within a second of the last');
  // Once the second is up the panel is told to read again, and that read
  // sends the grown catalog: its answer is exact.
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(catalogSends(), 2);
  const answer = records.getNearbyRecords(100_000);
  assert.equal(recordsOf(answer).length, 45);
  assert.deepStrictEqual(recordsOf(answer), records.getAnalystRecords(100_000));
});

test('the revision moving when the load ends sends the catalog at once', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const { records, state, catalogSends, grow } = readingLayer();
  records.getNearbyRecords(100_000);
  await settle();
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(5);
    grow(i);
    records.getNearbyRecords(100_000);
    await settle();
  }
  assert.equal(catalogSends(), 1);
  state._catalogRevision++;
  records.getNearbyRecords(100_000);
  await settle();
  assert.equal(catalogSends(), 2);
  assert.deepStrictEqual(
    recordsOf(records.getNearbyRecords(100_000)),
    records.getAnalystRecords(100_000),
  );
  // The held read's timer finds nothing more to send.
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(catalogSends(), 2);
});

test('a worker that fails after starting tells the panel once and is not started again', async () => {
  for (const failure of ['error', 'messageerror', 'refused']) {
    let started = 0;
    let worker = null;
    const { records, state, panel } = layer({
      createWorker: () => {
        started++;
        if (failure === 'refused') {
          // It answers that it holds no catalog under the key it was sent.
          worker = fakeWorker();
          const post = worker.postMessage;
          worker.postMessage = (message, transfer) => {
            if (message.type === 'catalog') worker.posted.push('catalog');
            else post({ ...message, key: -1 }, transfer);
          };
          return worker;
        }
        return (worker = { postMessage() {}, terminate() {} });
      },
    });
    assert.deepEqual(records.getNearbyRecords(100_000), { pending: true });
    if (failure === 'error') worker.onerror(new Event('error'));
    if (failure === 'messageerror')
      worker.onmessageerror(new Event('messageerror'));
    await settle();
    assert.equal(state._nearbyRevision, 1, failure);
    assert.equal(panel.invalidations, 1, failure);
    // The next read takes the main thread's records, and starts nothing.
    assert.equal(records.getNearbyRecords(100_000), null, failure);
    assert.equal(records.getNearbyRecords(100_000), null, failure);
    await settle();
    assert.equal(started, 1, failure);
    assert.equal(panel.invalidations, 1, failure);
  }
});

/**
 * Satellites spread round the globe, cloned from the ISS's elements with
 * other planes and phases: several classes, a hidden one, a dense set, one
 * SGP4 cannot place (drawn instead), and one with no position at all.
 */
function manySatellites(catalog) {
  const iss = catalog.get(25544).satrec;
  const classes = ['weather', 'gps-ops', 'resource', 'starlink', 'military'];
  for (let i = 0; i < 240; i++) {
    const satelliteClass = classes[i % classes.length];
    catalog.set(80_000 + i, {
      name: `${satelliteClass.toUpperCase()}-${i}`,
      satrec: {
        ...iss,
        nodeo: (i * 0.7) % (2 * Math.PI),
        mo: (i * 2.3) % (2 * Math.PI),
      },
      group: satelliteClass === 'starlink' ? 'dense' : satelliteClass,
      satelliteClass,
      ...(i % 17 === 0 ? { source: 'classified' } : {}),
      ...(i % 11 === 0 ? { groups: [satelliteClass, 'active'] } : {}),
    });
  }
  // Elements SGP4 refuses: its drawn dot places it, on both paths.
  catalog.set(99003, {
    name: 'DECAYED',
    satrec: { ...iss, ecco: 1.5 },
    group: 'weather',
    satelliteClass: 'weather',
  });
  // Neither elements nor a drawn dot.
  catalog.set(99004, { name: 'NOWHERE', group: 'weather' });
}

test("Nearby's light points give exactly the records path's panel output", async () => {
  const { records, hidden } = layer({ extra: manySatellites });
  hidden.add(80_004);
  hidden.add(80_009);
  let analystReads = 0;
  const module = {
    getAnalystRecords(maxCount) {
      analystReads++;
      return records.getAnalystRecords(maxCount);
    },
    getNearbyRecords: records.getNearbyRecords,
  };
  const row = { id: 'satellites', name: 'Satellites', enabled: true, module };
  const dm = {
    layers: new Map([['satellites', row]]),
    isEnabled: () => true,
    getAll: () => [row],
  };
  records.getNearbyRecords(100_000);
  await settle();
  const answer = records.getNearbyRecords(100_000);
  // The one with no position is in neither.
  assert.deepStrictEqual(recordsOf(answer), records.getAnalystRecords(100_000));
  assert.ok(!recordsOf(answer).some((record) => record.noradId === '99004'));
  assert.ok(recordsOf(answer).some((record) => record.noradId === '99003'));
  const under = recordsOf(answer)[7];
  const places = [
    { lat: 0, lon: 0 },
    { lat: 20, lon: 10 },
    { lat: -35, lon: -70 },
    { lat: under.lat, lon: under.lon },
    { lat: 51.5, lon: -0.1 },
    { lat: -60, lon: 179.9 },
    { lat: 89.9, lon: 0 },
    { lat: -33.9, lon: 151.2 },
  ];
  const radii = [0, 100, 600, 1500, 4000, 9000, 20_100];
  const plain = [
    {},
    { limit: 10 },
    { limit: 0, breakdown: true },
    { breakdown: true },
    { query: 'starlink' },
    { query: 'satellites' },
    { query: 'gps', breakdown: true },
    { query: 'classified', limit: 5 },
    { overheadRange: true },
    { overheadRange: true, breakdown: true, query: 'weather' },
    { closestFallback: true },
    { closestFallback: true, limit: 1 },
    { beyond: 4 },
    { beyond: 2, query: 'starlink', breakdown: true },
  ];
  const seen = { counted: 0, closest: 0, beyond: 0, breakdown: 0, empty: 0 };
  for (const here of places) {
    const ground = (at) =>
      at
        ? Math.abs(at.lat - here.lat) * 111 + Math.abs(at.lon - here.lon) * 40
        : Infinity;
    for (const radiusKm of radii) {
      const read = (options, deferred) =>
        nearbyForLayer(dm, row, here, { radiusKm, ...options, deferred });
      const first = read({ limit: 3 }, false).items[0]?.key;
      const options = [
        ...plain,
        { groundDistance: ground },
        { groundDistance: ground, overheadRange: true, breakdown: true },
        ...(first
          ? [
              { excludeKey: first },
              { excludeKey: first, breakdown: true, beyond: 3 },
              { excludeKey: first, query: 'a', closestFallback: true },
            ]
          : []),
      ];
      for (const option of options) {
        const expected = read(option, false);
        const reads = analystReads;
        const lazy = read(option, true);
        assert.equal(analystReads, reads, 'the light points were read');
        const label = JSON.stringify({ here, radiusKm, option });
        assert.deepStrictEqual(lazy, expected, label);
        if (expected.count && !expected.scope) seen.counted++;
        if (expected.scope === 'closest') seen.closest++;
        if (expected.beyond?.length) seen.beyond++;
        if (expected.breakdown) seen.breakdown++;
        if (!expected.count) seen.empty++;
      }
      assert.deepStrictEqual(
        layerRecordsNear(dm, 'satellites', here, radiusKm, { deferred: true }),
        layerRecordsNear(dm, 'satellites', here, radiusKm),
      );
    }
  }
  // Every kind of output was compared.
  for (const [kind, n] of Object.entries(seen)) assert.ok(n > 20, kind);
});

test("an answer updates Nearby's points in place, making none after the first", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { records, setNow, state } = layer({ extra: manySatellites });
  records.getNearbyRecords(100_000);
  await settle();
  const first = records.getNearbyRecords(100_000);
  const points = [...first.points];
  const before = recordsOf(first);
  setNow(AT + 600_000);
  t.mock.timers.tick(1000);
  records.getNearbyRecords(100_000);
  await settle();
  const next = records.getNearbyRecords(100_000);
  assert.equal(next.atMs, AT + 600_000);
  assert.equal(next.points, first.points, 'the same list');
  assert.equal(next.points.length, points.length);
  next.points.forEach((point, i) => assert.equal(point, points[i]));
  assert.notDeepStrictEqual(recordsOf(next), before, 'moved');
  state.now = () => AT + 600_000;
  assert.deepStrictEqual(recordsOf(next), records.getAnalystRecords(100_000));
});
