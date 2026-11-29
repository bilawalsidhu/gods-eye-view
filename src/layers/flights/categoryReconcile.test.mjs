// Category toggles: what hiding and showing keep, count and draw.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCategories } from './categories.js';
import { createFlightSnapshotRenderer } from './snapshotRenderer.js';
import { createMotion } from './motion.js';
import { createFlightState } from './state.js';
import { createEnrichment } from './enrichment.js';
import { createClockFollow } from './clockFollow.js';
import { createIngestion } from './ingestion.js';
import { toCartographicRadians } from '../../geo/ellipsoid.js';
import { createGroundFloor } from '../../services/groundFloor.js';

function stub(overrides = {}) {
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

const settle = () => new Promise((done) => setTimeout(done, 20));

/** categories.test.mjs's harness, plus a real enrichment over a fixture source. */
function harness({ getEnrichment = async () => null, ground = {} } = {}) {
  const iconIds = new Set();
  const planned = [];
  const updates = [];
  let invalidations = 0;
  const groundFloor = stub({
    cachedGroundFloor: () => ground.floorM ?? null,
    floorAltitudeM: (altitude) => altitude,
    resolveGroundFloorCells: (points) =>
      ground.resolve ? ground.resolve(points) : Promise.resolve(),
    // The bounded wait gives up (an empty cache) before the floor lands.
    resolveGroundFloorCellsBounded: () => Promise.resolve(),
  });
  const services = stub({
    geoid: { geoidHeight: () => 0 },
    camera: stub(),
    focus: stub(),
    groundFloor,
    meshFloor: stub(),
    groundSnap: stub({ createGroundSnap: () => stub() }),
    placement: null,
  });
  const flightState = createFlightState({
    services,
    source: { label: 'Fixture aircraft', getEnrichment },
  });
  flightState._viewer = {};
  flightState._panel = { invalidate: () => (invalidations += 1) };
  flightState._icons = {
    show: true,
    has: (id) => iconIds.has(id),
    ids: () => [...iconIds],
    get count() {
      return iconIds.size;
    },
  };
  const parts = {
    rendering: stub({ _modelOwnsVisual: () => false }),
    icons: stub({
      _addIcon: (id) => iconIds.add(id),
      _planIcon: (id) => planned.push(id),
      _forgetContact: (id) => {
        iconIds.delete(id);
        flightState.records.forget(id);
      },
    }),
    tracking: stub({ _militaryLayerSuppresses: () => false }),
  };
  parts.motion = createMotion({ flightState, services, parts, layer: {} });
  const layer = {
    update: (viewer) => {
      updates.push(viewer);
      return Promise.resolve();
    },
  };
  parts.categories = createCategories({ flightState, parts, layer });
  parts.enrichment = createEnrichment({
    flightState,
    services: {
      militaryRegistry: { isMilitaryIcao: () => false },
      aircraftPresentation: { isTr3b: () => false },
      groundFloor,
    },
    parts,
  });
  const apply = createFlightSnapshotRenderer({
    flightState,
    records: flightState.records,
    militaryRegistry: stub({ isMilitaryIcao: () => false }),
    groundFloor,
    rendering: parts.rendering,
    tracking: parts.tracking,
    motion: parts.motion,
    icons: parts.icons,
    enrichment: stub(),
    queries: stub({ _likelyLanded: () => false }),
    categories: parts.categories,
  });
  let fixMs = Date.now() - 5_000;
  const contact = (id, fields) => ({
    id,
    reference: id,
    longitude: -115,
    latitude: 36,
    callsign: `C${id}`,
    baroAltitudeM: 9_000,
    onGround: false,
    speedMps: 220,
    courseDeg: 90,
    positionTimeMs: fixMs,
    ...fields,
  });
  return {
    flightState,
    parts,
    iconIds,
    planned,
    updates,
    categories: parts.categories,
    enrichment: parts.enrichment,
    invalidations: () => invalidations,
    apply(rows) {
      fixMs += 10_000;
      const accepted = apply(
        {
          observedAtMs: Date.now(),
          complete: true,
          records: rows.map(([id, fields]) => contact(id, fields)),
        },
        null,
      );
      // What ingestion does with the result.
      flightState.feed._count = accepted.count;
      return accepted;
    },
  };
}

test('hidden evidence: a hidden helicopter stays hidden across a category dropout', () => {
  const h = harness();
  h.apply([['e20001', { category: 8 }]]);
  assert.equal(h.flightState.records.data.get('e20001').klass, 'helicopter');
  h.categories.setCategories({ helicopters: false });
  assert.equal(h.iconIds.has('e20001'), false);
  h.apply([['e20001', {}]]);
  assert.equal(
    h.iconIds.has('e20001'),
    false,
    'the hidden helicopter reappears under Other when one poll omits its category',
  );
});

test('hidden evidence: a hidden TXLU station stays hidden across a callsign dropout', () => {
  const h = harness();
  const row = { onGround: true, speedMps: 0, baroAltitudeM: null };
  h.apply([['f20002', { ...row, callsign: 'TXLU03' }]]);
  assert.equal(h.flightState.records.data.get('f20002').klass, 'station');
  h.categories.setCategories({ ground: false });
  h.apply([['f20002', { ...row, callsign: '' }]]);
  assert.equal(
    h.iconIds.has('f20002'),
    false,
    'the hidden station reappears under Other when one poll omits its callsign',
  );
});

test('late lookup: an answer that lands while the contact is hidden is not lost', async () => {
  const pending = deferred();
  let calls = 0;
  const h = harness({
    getEnrichment: () => {
      calls += 1;
      return pending.promise;
    },
  });
  h.apply([['0b0001', { callsign: '' }]]);
  // No type and no category: the default airliner.
  assert.equal(h.flightState.records.data.get('0b0001').klass, 'airliner');
  h.enrichment._requestTypeEnrichment('0b0001', true);
  await settle();
  assert.equal(calls, 1, 'the lookup was dispatched');
  h.categories.setCategories({ airliners: false });
  assert.equal(h.iconIds.has('0b0001'), false);
  pending.resolve({ found: true, typeCode: 'C172' });
  await settle();
  h.categories.setCategories({ airliners: true });
  h.apply([['0b0001', { callsign: '' }]]);
  h.enrichment._requestTypeEnrichment('0b0001', true);
  await settle();
  const klass = h.flightState.records.data.get('0b0001')?.klass;
  h.flightState.lifetime.abort();
  assert.ok(
    klass === 'light' || calls === 2,
    `answer lost and no retry: klass=${klass}, calls=${calls}`,
  );
});

test('enrichment counts: a lookup that hides a contact updates the total and tallies', async () => {
  const h = harness({
    getEnrichment: async () => ({ found: true, typeCode: 'C172' }),
  });
  h.categories.setCategories({ light: false });
  h.apply([['0c0001', { callsign: '' }]]);
  assert.equal(h.iconIds.has('0c0001'), true);
  assert.equal(h.flightState.feed._count, 1);
  assert.equal(h.flightState._categoryCounts.get('airliners'), 1);
  h.enrichment._requestTypeEnrichment('0c0001', true);
  await settle();
  h.flightState.lifetime.abort();
  assert.equal(h.iconIds.has('0c0001'), false, 'the icon goes');
  assert.deepEqual(
    {
      count: h.flightState.feed._count,
      airliners: h.flightState._categoryCounts.get('airliners') ?? 0,
    },
    { count: 0, airliners: 0 },
    'the total and the Airliners tally still count the removed contact',
  );
});

test('seek clear: clearing the layer clears the chip counts', () => {
  const h = harness();
  h.apply([
    ['d30001', { typeCode: 'C172' }],
    ['d30002', { typeCode: 'C172' }],
    ['a30001', { typeCode: 'A320' }],
  ]);
  assert.equal(h.flightState._categoryCounts.get('light'), 2);
  const clockFollow = createClockFollow({
    flightState: h.flightState,
    services: { placement: null },
    parts: {
      ...h.parts,
      tracking: stub(),
    },
  });
  clockFollow.clear();
  assert.equal(h.iconIds.size, 0);
  assert.equal(h.flightState.feed._count, 0);
  const counted = h.categories
    .rowControls()
    .chips.filter((chip) => chip.count > 0)
    .map((chip) => `${chip.id}:${chip.count}`);
  assert.deepEqual(counted, [], 'chips keep the counts of the cleared map');
});

test('station handover: a C0 transmitter stays a station on a vector that cannot carry the flag', () => {
  const h = harness();
  const row = {
    callsign: '',
    onGround: true,
    speedMps: 0,
    baroAltitudeM: null,
  };
  h.apply([['3c0001', { ...row, typeCode: 'ZVEH', transmitter: true }]]);
  assert.equal(h.flightState.records.data.get('3c0001').klass, 'station');
  h.apply([['3c0001', { ...row }]]);
  const meta = h.flightState.records.data.get('3c0001');
  assert.deepEqual(
    { klass: meta.klass, transmitter: meta.transmitter },
    { klass: 'station', transmitter: true },
  );
});

test('feed station: a TWR row keeps its station class across a ZVEH lookup', async () => {
  const h = harness({
    getEnrichment: async () => ({ found: true, typeCode: 'ZVEH' }),
  });
  const row = {
    typeCode: 'TWR',
    callsign: 'RX1',
    onGround: true,
    speedMps: 0,
    baroAltitudeM: null,
  };
  h.apply([['3c0002', row]]);
  assert.equal(h.flightState.records.data.get('3c0002').klass, 'station');
  h.enrichment._requestTypeEnrichment('3c0002', true);
  await settle();
  h.flightState.lifetime.abort();
  const afterLookup = h.flightState.records.data.get('3c0002').klass;
  h.apply([['3c0002', row]]);
  const afterPoll = h.flightState.records.data.get('3c0002').klass;
  assert.deepEqual(
    { afterLookup, afterPoll },
    {
      afterLookup: 'station',
      afterPoll: 'station',
    },
  );
});

test('lookup station: a lookup-only TWR stands on the ground', async () => {
  const h = harness({
    getEnrichment: async () => ({ found: true, typeCode: 'TWR' }),
    ground: { floorM: 612 },
  });
  const row = {
    callsign: 'RX1',
    onGround: false,
    baroAltitudeM: 300,
    speedMps: 0,
  };
  h.apply([['3c0003', row]]);
  assert.equal(h.flightState.records.data.get('3c0003').renderAltitudeM, 300);
  h.enrichment._requestTypeEnrichment('3c0003', true);
  await settle();
  h.flightState.lifetime.abort();
  // Grounded as soon as the lookup answers, before any other report: the
  // record and the fix it is drawn from stand on the surface under it.
  const looked = h.flightState.records.data.get('3c0003');
  const newest = h.flightState._positionHistory.get('3c0003').at(-1);
  assert.deepEqual(
    {
      klass: looked.klass,
      onGround: looked.onGround,
      renderAltitudeM: looked.renderAltitudeM,
      grounded: h.flightState._grounded.has('3c0003'),
      drawnAtM: Math.round(toCartographicRadians(newest.position).height),
      replanned: h.planned.includes('3c0003'),
    },
    {
      klass: 'station',
      onGround: true,
      renderAltitudeM: 612,
      grounded: true,
      drawnAtM: 612,
      replanned: true,
    },
  );
  h.apply([['3c0003', row]]);
  const meta = h.flightState.records.data.get('3c0003');
  assert.deepEqual(
    { klass: meta.klass, onGround: meta.onGround },
    { klass: 'station', onGround: true },
    `the mast stays airborne at ${meta.altitude} m`,
  );
});

test('lookup station: with its ground not yet known it waits for the floor, never the geoid', async () => {
  const pending = deferred();
  const asked = [];
  const ground = {
    floorM: null,
    resolve: (points) => {
      asked.push(...points);
      return pending.promise;
    },
  };
  const h = harness({
    getEnrichment: async () => ({ found: true, typeCode: 'TWR' }),
    ground,
  });
  // An elevated field, its ground cell cold, the geoid known (40 m).
  h.flightState.records.geoidReady = true;
  h.flightState.records.services.geoidHeight = () => 40;
  const row = {
    callsign: 'RX1',
    onGround: false,
    baroAltitudeM: 300,
    speedMps: 0,
  };
  h.apply([['3c0004', row]]);
  h.enrichment._requestTypeEnrichment('3c0004', true);
  await settle();
  const drawnAtM = () =>
    Math.round(
      toCartographicRadians(
        h.flightState._positionHistory.get('3c0004').at(-1).position,
      ).height,
    );
  const waiting = h.flightState.records.data.get('3c0004');
  assert.equal(waiting.klass, 'station');
  assert.deepEqual(asked, [{ lat: 36, lon: -115 }], 'the floor is asked for');
  assert.notEqual(waiting.renderAltitudeM, 40, 'not at the geoid');
  assert.notEqual(waiting.renderAltitudeM, 0, 'not at 0 m');
  assert.notEqual(drawnAtM(), 40);
  assert.notEqual(drawnAtM(), 0);
  // The floor lands well after the bounded wait has given up, with no
  // further report: it stands on it.
  ground.floorM = 1_650;
  pending.resolve();
  await settle();
  h.flightState.lifetime.abort();
  const placed = h.flightState.records.data.get('3c0004');
  assert.deepEqual(
    {
      onGround: placed.onGround,
      renderAltitudeM: placed.renderAltitudeM,
      drawnAtM: drawnAtM(),
      grounded: h.flightState._grounded.has('3c0004'),
      replanned: h.planned.includes('3c0004'),
    },
    {
      onGround: true,
      renderAltitudeM: 1_650,
      drawnAtM: 1_650,
      grounded: true,
      replanned: true,
    },
  );
});

test('lookup station: one already on the ground is moved onto its floor', async () => {
  const ground = { floorM: null };
  const h = harness({
    getEnrichment: async () => ({ found: true, typeCode: 'GND' }),
    ground,
  });
  h.flightState.records.geoidReady = true;
  h.flightState.records.services.geoidHeight = () => 40;
  // On the ground with no height, its cell cold: the poll draws it at the geoid.
  h.apply([
    [
      '3c0005',
      { callsign: 'RX2', onGround: true, baroAltitudeM: null, speedMps: 0 },
    ],
  ]);
  assert.equal(h.flightState.records.data.get('3c0005').renderAltitudeM, 40);
  ground.floorM = 1_650;
  h.enrichment._requestTypeEnrichment('3c0005', true);
  await settle();
  h.flightState.lifetime.abort();
  const meta = h.flightState.records.data.get('3c0005');
  const newest = h.flightState._positionHistory.get('3c0005').at(-1);
  assert.deepEqual(
    {
      klass: meta.klass,
      renderAltitudeM: meta.renderAltitudeM,
      drawnAtM: Math.round(toCartographicRadians(newest.position).height),
      replanned: h.planned.includes('3c0005'),
    },
    {
      klass: 'station',
      renderAltitudeM: 1_650,
      drawnAtM: 1_650,
      replanned: true,
    },
  );
});

test('lookup station: the floor wait ends when the layer stops, even if the request never settles', async () => {
  // The real ground floor service over terrain whose request never settles
  // (a geoid load still pending after a failed terrain request).
  let terrainAsked = 0;
  const floor = createGroundFloor({
    terrain: {
      cachedRealEllipsoidalGround: () => null,
      resolveEllipsoidalGround: () => {
        terrainAsked += 1;
        return new Promise(() => {});
      },
    },
  });
  const ground = { floorM: null, resolve: floor.resolveGroundFloorCells };
  const h = harness({
    getEnrichment: async () => ({ found: true, typeCode: 'TWR' }),
    ground,
  });
  const row = {
    callsign: 'RX1',
    onGround: false,
    baroAltitudeM: 300,
    speedMps: 0,
  };
  // Two stations in one floor cell share one request.
  h.apply([
    ['3c0006', row],
    ['3c0007', { ...row, callsign: 'RX2' }],
  ]);
  h.enrichment._requestTypeEnrichment('3c0006', true);
  h.enrichment._requestTypeEnrichment('3c0007', true);
  // Lookups are dispatched a drip gap apart.
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(h.enrichment._stationFloorWaitCount(), 2);
  assert.equal(terrainAsked, 1, 'one request for the cell');
  h.flightState.lifetime.abort();
  await settle();
  assert.equal(
    h.enrichment._stationFloorWaitCount(),
    0,
    'released on teardown',
  );
  assert.equal(h.flightState.records.data.get('3c0006').renderAltitudeM, 300);
});

test('refresh ordering: an older poll never applies over a newer one', async () => {
  const flightState = createFlightState({
    services: stub({
      groundSnap: { createGroundSnap: () => stub() },
      geoid: {},
      groundFloor: {},
    }),
    source: {
      label: 'Fixture',
      getSnapshot: () => polls.shift().promise,
    },
  });
  const polls = [deferred(), deferred()];
  const pollA = polls[0];
  const pollB = polls[1];
  const applied = [];
  const ingestion = createIngestion({
    feed: flightState.feed,
    getQuery: () => ({}),
    applySnapshot: (snapshot) => {
      applied.push(snapshot.tag);
      return { count: snapshot.records.length, ids: new Set() };
    },
    setSourceLabel: () => {},
    applyPendingTrackingRestore: () => {},
  });
  // The managed poll for view A is out; showing a category polls for view B.
  const a = ingestion.methods.update({});
  const b = ingestion.methods.update({});
  pollB.resolve({ tag: 'B', observedAtMs: 2_000, records: [{}, {}] });
  await b;
  pollA.resolve({ tag: 'A', observedAtMs: 1_000, records: [{}] });
  await a;
  // Coalesced (only B), serialized (A then B) or superseding (only B) all
  // pass; A applied over an accepted B does not.
  assert.notEqual(applied.at(-1), 'A', `applied in order ${applied}`);
  assert.equal(flightState.feed._lastUpdate, 2_000, 'freshness went back');
});
