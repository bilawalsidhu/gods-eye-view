import assert from 'node:assert/strict';
import test from 'node:test';
import { rememberedRows } from './stores/entityCard.js';

const module = (records) => ({ getSeenRecords: () => records });

test('remembered rows leave out the selected item by its key, and keep a neighbour a few metres off', () => {
  // A FIRMS card names its fire by the detection key; the record's id is FIRE-n.
  const records = [
    {
      id: 'FIRE-00001',
      key: 'firms:1:1:1:N',
      name: 'FIRE-00001',
      lat: 1,
      lon: 1,
    },
    {
      id: 'FIRE-00002',
      key: 'firms:1.0001:1:2:N',
      name: 'FIRE-00002',
      lat: 1.00005,
      lon: 1,
    },
    {
      id: 'FIRE-00003',
      key: 'firms:2:2:3:N',
      name: 'FIRE-00003',
      lat: 2,
      lon: 2,
    },
  ];
  const rows = rememberedRows(
    module(records),
    'local-firms',
    { lat: 1, lon: 1 },
    [],
    5,
    'local-firms:firms:1:1:1:N',
  );
  assert.deepEqual(
    rows.map((row) => row.identity.id),
    ['firms:1.0001:1:2:N', 'firms:2:2:3:N'],
    'the subject is gone; the fire 6 m away stays',
  );
  assert.ok(rows[0].distanceKm < 0.01);
});

test('remembered rows skip by a bare or a layer-prefixed id, and fill only what is left', () => {
  const records = [
    { id: 'a', name: 'A', lat: 0, lon: 0 },
    { id: 'b', name: 'B', lat: 0, lon: 0.1 },
    { id: 'c', name: 'C', lat: 0, lon: 0.2 },
  ];
  const ids = (skip, listed = [], limit = 5) =>
    rememberedRows(
      module(records),
      'dams',
      { lat: 0, lon: 0 },
      listed,
      limit,
      skip,
    ).map((row) => row.identity.id);
  assert.deepEqual(ids('a'), ['b', 'c']);
  assert.deepEqual(ids('dams:b'), ['a', 'c']);
  assert.deepEqual(
    ids('', [{ key: 'dams:a' }], 2),
    ['b'],
    'one listed already, one left to fill',
  );
});

test('remembered rows drop records with no id, and label an unnamed site by what it is', () => {
  const rows = rememberedRows(
    module([
      { name: 'No id', lat: 0, lon: 0 },
      { id: 7, lat: 0, lon: 0.1 },
    ]),
    'datacenters',
    { lat: 0, lon: 0 },
    [],
    5,
  );
  assert.deepEqual(
    rows.map((row) => row.identity.id),
    [7],
  );
  assert.ok(rows[0].identity.label, 'a label to show');
  assert.equal(rows[0].identity.label, rows[0].title);
});
