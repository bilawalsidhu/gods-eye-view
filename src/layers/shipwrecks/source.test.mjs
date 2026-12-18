import test from 'node:test';
import assert from 'node:assert/strict';
import { createShipwrecksSource } from './source.js';

const respond = (payload) =>
  createShipwrecksSource({ fetchImpl: async () => Response.json(payload) });

test('the snapshot keeps valid source ages and drops malformed ones', async () => {
  const record = { id: 'a', source: 'emodnet', lat: 50, lon: -1 };
  const good = await respond({
    records: [record],
    version: 'v',
    ages: { emodnet: 0, wikidata: 3600 },
    maxAgeMs: 604800000,
  }).getSnapshot();
  assert.deepEqual(good.ages, {
    emodnet: 0,
    wikidata: 3600,
    kartverket: null,
    riksantikvaren: null,
  });
  assert.equal(good.maxAgeMs, 604800000);
  assert.equal(good.version, 'v');
  const bad = await respond({
    records: [record],
    ages: { emodnet: -5, wikidata: 'x' },
    maxAgeMs: Number.NaN,
  }).getSnapshot();
  assert.deepEqual(bad.ages, {
    emodnet: null,
    wikidata: null,
    kartverket: null,
    riksantikvaren: null,
  });
  assert.equal(bad.maxAgeMs, null);
  assert.equal(bad.version, null);
});

test('a source an older proxy does not name counts as unavailable', async () => {
  const record = { id: 'a', source: 'emodnet', lat: 50, lon: -1 };
  const old = await respond({ records: [record] }).getSnapshot();
  assert.deepEqual(old.sources, {
    emodnet: true,
    wikidata: true,
    kartverket: false,
    riksantikvaren: false,
  });
  const current = await respond({
    records: [record],
    sources: {
      emodnet: true,
      wikidata: false,
      kartverket: true,
      riksantikvaren: true,
    },
  }).getSnapshot();
  assert.deepEqual(current.sources, {
    emodnet: true,
    wikidata: false,
    kartverket: true,
    riksantikvaren: true,
  });
});
