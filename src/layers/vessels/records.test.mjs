import test from 'node:test';
import assert from 'node:assert/strict';
import { VesselRecords, normalizeVessel } from './records.js';
const row = (mmsi, fields = {}) => ({
  mmsi,
  lat: 51.93,
  lon: 4.05,
  name: mmsi,
  speed: 8,
  ...fields,
});
function setup() {
  let now = 1000;
  const store = new VesselRecords({ now: () => now });
  const events = [];
  const effects = {
    add: (record) => events.push(['add', record]),
    updated: (record) => events.push(['update', record]),
    remove: (record, evicted) =>
      events.push(['remove', record, evicted, store.byId.has(record.id)]),
    removed: (id) => events.push(['removed', id, store.byId.has(id)]),
    staleSelected: (record) => events.push(['stale', record]),
  };
  return {
    store,
    events,
    advance: (ms) => {
      now += ms;
    },
    reconcile: (rows, options = {}) => store.reconcile(rows, options, effects),
  };
}

test('vessel reconciliation preserves record identity and first duplicate while emitting plain metadata', () => {
  const probe = setup();
  probe.reconcile([
    row('111', { type: 'Cargo' }),
    row('222'),
    row('222', { name: 'duplicate' }),
    row('bad', { lat: NaN }),
  ]);
  assert.equal(probe.store.byId.size, 2);
  assert.equal(probe.store.byId.get('222').name, '222');
  const record = probe.store.byId.get('111');
  probe.reconcile([row('111', { lat: 51.94, type: 'Tanker' })]);
  assert.equal(probe.store.byId.get('111'), record);
  assert.equal(record.lat, 51.94);
  assert.equal(probe.events.find((event) => event[0] === 'update')[1], record);
  assert.equal(record.type, 'Tanker');
  assert.equal(probe.store.byId.has('222'), false);
  for (const field of [
    'position',
    'surfacePosition',
    'normal',
    'billboard',
    'iconId',
  ])
    assert.equal(Object.hasOwn(record, field), false);
  assert.deepEqual(structuredClone(record), record);
});

test('selected vessel remains pinned for three complete misses and teardown precedes removal', () => {
  const probe = setup();
  probe.reconcile([row('111'), row('222')]);
  const selectedRecord = probe.store.byId.get('111');
  for (let i = 1; i <= 3; i++) {
    probe.reconcile([row('222')], { selectedRecord });
    assert.equal(probe.store.byId.get('111'), selectedRecord);
    assert.equal(selectedRecord.missedRefreshes, i);
  }
  probe.reconcile([row('222')], { selectedRecord });
  assert.equal(probe.store.byId.has('111'), false);
  const removal = probe.events.find(
    (event) => event[0] === 'remove' && event[1] === selectedRecord,
  );
  assert.deepEqual(removal.slice(2), [true, true]);
  assert.deepEqual(
    probe.events.find((event) => event[0] === 'removed' && event[1] === '111'),
    ['removed', '111', false],
  );
});

test('partial retention respects age and row cap while preserving the selected contact', () => {
  const probe = setup();
  probe.reconcile([row('111'), row('222')], { cap: 2 });
  const selectedRecord = probe.store.byId.get('111');
  probe.reconcile([row('333')], { complete: false, selectedRecord, cap: 2 });
  assert.deepEqual([...probe.store.byId.keys()], ['111', '333']);
  assert.equal(selectedRecord.missedRefreshes, 1);
  probe.advance(5 * 60 * 1000);
  probe.reconcile([row('333')], { complete: false, selectedRecord, cap: 2 });
  assert.equal(probe.store.byId.has('111'), false);
  assert.equal(
    probe.events.find(
      (event) => event[0] === 'remove' && event[1] === selectedRecord,
    )[2],
    true,
  );
});

test('unkeyed records rebuild on each refresh and numeric coercion keeps unknown values null', () => {
  const probe = setup();
  probe.reconcile([row('', { speed: '', course: '12.5', heading: 'bad' })]);
  const original = probe.store.unkeyed[0];
  assert.equal(original.speed, null);
  assert.equal(original.course, 12.5);
  assert.equal(original.heading, null);
  probe.reconcile([row('')]);
  assert.notEqual(probe.store.unkeyed[0], original);
  assert.equal(
    probe.events.some(
      (event) => event[0] === 'remove' && event[1] === original,
    ),
    true,
  );
  assert.equal(probe.store.byId.size, 0);
  assert.equal(probe.store.all.length, 1);
  assert.equal(normalizeVessel(row('bad', { lon: Infinity })), null);
});

test("each fix keeps when it was first received and its refresh's newest fix", () => {
  const probe = setup();
  probe.reconcile([
    row('111', { last_position_epoch: 1_800_000_000 }),
    row('222', { last_position_epoch: 1_800_000_030 }),
    row('333'),
  ]);
  for (const mmsi of ['111', '222', '333']) {
    const record = probe.store.byId.get(mmsi);
    assert.equal(record.fixFeedEpoch, 1_800_000_030, mmsi);
    assert.equal(record.fixReceivedAtMs, 1000, mmsi);
  }
  // A new fix is stamped afresh.
  probe.advance(60_000);
  probe.reconcile([row('111', { last_position_epoch: 1_800_000_050 })]);
  const record = probe.store.byId.get('111');
  assert.equal(record.fixFeedEpoch, 1_800_000_050);
  assert.equal(record.fixReceivedAtMs, 61_000);
  // The same fix re-served by later polls keeps its first receipt, while
  // the row itself counts as seen for retention.
  probe.advance(30_000);
  probe.reconcile([
    row('111', { last_position_epoch: 1_800_000_050 }),
    row('222', { last_position_epoch: 1_800_000_090 }),
  ]);
  assert.equal(record.fixReceivedAtMs, 61_000);
  assert.equal(record.fixFeedEpoch, 1_800_000_050);
  assert.equal(record.receivedAtMs, 91_000);
});

test('vessels are keyed by their source id; a shared MMSI is only an attribute', () => {
  const probe = setup();
  probe.reconcile([
    row('123456789', { id: 'hull-a', name: 'A' }),
    row('123456789', { id: 'hull-b', name: 'B' }),
    row('', { id: 'hull-c', name: 'C' }),
  ]);
  assert.deepEqual(
    [...probe.store.byId.keys()],
    ['hull-a', 'hull-b', 'hull-c'],
  );
  assert.equal(probe.store.unkeyed.length, 0);
  const [a, b, c] = probe.store.all;
  assert.deepEqual([a.mmsi, b.mmsi, c.mmsi], ['123456789', '123456789', '']);
  assert.equal(a.reference, 'hull-a');
  // The number moves to another hull: the vessel keeps its id.
  probe.reconcile([
    row('', { id: 'hull-a', name: 'A' }),
    row('123456789', { id: 'hull-b', name: 'B' }),
    row('123456789', { id: 'hull-c', name: 'C' }),
  ]);
  assert.equal(probe.store.byId.get('hull-a'), a);
  assert.equal(a.mmsi, '');
  assert.equal(probe.store.byId.get('hull-c').mmsi, '123456789');
});

test('an AIS row with no id is keyed by its MMSI; one with neither is unkeyed', () => {
  assert.deepEqual(
    [
      normalizeVessel(row('366999712')).id,
      normalizeVessel(row('366999712')).mmsi,
    ],
    ['366999712', '366999712'],
  );
  const probe = setup();
  probe.reconcile([row(''), row('', { id: '' })]);
  assert.equal(probe.store.byId.size, 0);
  assert.equal(probe.store.unkeyed.length, 2);
});

const fixes = (...pairs) =>
  pairs.map(([atMs, lat]) => ({ atMs, lat, lon: 4.05, altitudeM: null }));

test('following the clock, a vessel whose next record carries no fixes is placed by the record', () => {
  const probe = setup();
  probe.reconcile([row('111', { fixes: fixes([0, 1], [60_000, 2]) })], {
    replace: true,
  });
  probe.reconcile([row('111', { lat: 3 })], { follow: true });
  assert.equal(probe.store.byId.get('111').fixes, null);
});

test('reset forgets every vessel, keyed or not, and new ones fold in afresh', () => {
  const { store, reconcile } = setup();
  reconcile([row('111'), row('', { name: 'unkeyed' })]);
  assert.equal(store.byId.size, 1);
  assert.equal(store.unkeyed.length, 1);
  assert.equal(store.all.length, 2);
  const kept = store.all;
  store.reset();
  assert.equal(store.byId.size, 0);
  assert.equal(store.unkeyed.length, 0);
  assert.equal(store.all.length, 0);
  // A list handed out before stays as it was.
  assert.equal(kept.length, 2);
  reconcile([row('222')]);
  assert.deepEqual([...store.byId.keys()], ['222']);
  assert.equal(store.all.length, 1);
});

test('a live refresh tells whether a row changes what is drawn, and the record takes every field either way', () => {
  let now = 1000;
  const store = new VesselRecords({ now: () => now });
  const updates = [];
  const effects = {
    add() {},
    updated: (record, change) => updates.push([record.id, change]),
    remove() {},
    removed() {},
    staleSelected() {},
  };
  store.reconcile(
    [row('111', { type: 'Cargo', heading: 90, last_position_epoch: 100 })],
    {},
    effects,
  );
  const record = store.byId.get('111');

  // Identical live replay: visualChanged is false, retention receivedAtMs still advances.
  now = 2000;
  store.reconcile(
    [row('111', { type: 'Cargo', heading: 90, last_position_epoch: 100 })],
    {},
    effects,
  );
  assert.deepEqual(updates, [['111', { visualChanged: false }]]);
  assert.equal(record.receivedAtMs, 2000);

  // A new speed alone draws nothing new, and the record still takes it.
  updates.length = 0;
  now = 2500;
  store.reconcile(
    [
      row('111', {
        type: 'Cargo',
        heading: 90,
        speed: 12,
        last_position_epoch: 100,
      }),
    ],
    {},
    effects,
  );
  assert.deepEqual(updates, [['111', { visualChanged: false }]]);
  assert.equal(record.speed, 12);
  assert.equal(record.receivedAtMs, 2500);

  // Changing a visual field (heading) flips visualChanged to true.
  updates.length = 0;
  now = 3000;
  store.reconcile(
    [row('111', { type: 'Cargo', heading: 95, last_position_epoch: 100 })],
    {},
    effects,
  );
  assert.deepEqual(updates, [['111', { visualChanged: true }]]);

  // Handover / replace / follow always mark visualChanged true.
  for (const options of [
    { handover: true },
    { replace: true },
    { follow: true },
  ]) {
    updates.length = 0;
    now += 1000;
    store.reconcile(
      [row('111', { type: 'Cargo', heading: 95, last_position_epoch: 100 })],
      options,
      effects,
    );
    assert.deepEqual(updates, [['111', { visualChanged: true }]]);
  }
});
