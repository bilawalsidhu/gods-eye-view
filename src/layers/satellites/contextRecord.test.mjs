import assert from 'node:assert/strict';
import test from 'node:test';

import { findRecord } from '../../data/entityContext.js';
import { createRecords } from './records.js';

/** A records part over a made-up catalog, and how many it propagated. */
function records(extra = []) {
  const counts = { propagated: 0 };
  const hidden = new Set([3]);
  const state = {
    _enabled: true,
    _trackedNorad: null,
    _catalogRevision: 1,
    now: () => 1_700_000_000_000,
    _catalog: new Map([
      [25544, { name: 'ISS (ZARYA)', group: 'stations', satrec: { k: 1 } }],
      [2, { name: 'TWO', group: 'visual', satrec: { k: 2 } }],
      [3, { name: 'HIDDEN', group: 'dense', satrec: { k: 3 } }],
      [4, { name: 'NOWHERE', group: 'visual', satrec: null }],
      ...extra,
    ]),
  };
  const part = createRecords({
    state,
    parts: {
      controls: { _classVisible: (id) => !hidden.has(id) },
      orbits: {
        propagatePosition(satrec) {
          counts.propagated++;
          return {
            latitude: satrec.k,
            longitude: satrec.k * 2,
            altitude: 420_000,
            speedMps: 7_660,
          };
        },
      },
      rendering: { _pointPosition: () => null },
    },
  });
  return { state, part, counts };
}

test('a satellite’s card record is the one its layer lists, read alone', () => {
  const { part, counts } = records();
  const listed = part.getAnalystRecords(100);
  for (const noradId of ['25544', '2']) {
    counts.propagated = 0;
    const record = part.getContextRecord(noradId);
    assert.deepEqual(
      record,
      listed.find((r) => r.noradId === noradId),
    );
    assert.equal(counts.propagated, 1, 'no other satellite is placed');
  }
});

test('a satellite the list would answer otherwise is left to the list', () => {
  const { part, state } = records([
    [9, { name: ' 25544 ', group: 'visual', satrec: { k: 9 } }],
  ]);
  for (const key of [
    '3', // hidden by its class
    '4', // not placed
    '5', // not held
    'TWO', // a name
    '02', // not a NORAD id as written
    '',
    undefined,
    '25544', // what another satellite is named
  ])
    assert.equal(part.getContextRecord(key), undefined, String(key));
  assert.equal(part.getContextRecord('2').name, 'TWO');
  // A catalog read again is looked through again.
  state._catalog.delete(9);
  state._catalogRevision++;
  assert.equal(part.getContextRecord('25544').name, 'ISS (ZARYA)');
  state._trackedNorad = 3;
  assert.equal(part.getContextRecord('3').name, 'HIDDEN', 'the tracked one');
  state._enabled = false;
  assert.equal(part.getContextRecord('2'), undefined);
});

test('an open card finds its satellite without the layer’s list', () => {
  const { part } = records();
  const module = { ...part };
  const manager = {
    isEnabled: () => true,
    layers: new Map([['satellites', { module }]]),
  };
  const identity = { layerId: 'satellites', id: 'satellites:25544' };
  const { getContextRecord, ...listOnly } = module;
  manager.layers.set('satellites', { module: listOnly });
  const wanted = findRecord(manager, identity);
  manager.layers.set('satellites', {
    module: { getContextRecord, getAnalystRecords: () => assert.fail('list') },
  });
  assert.deepEqual(findRecord(manager, identity), wanted);
  assert.equal(wanted.noradId, '25544');
});
