import assert from 'node:assert/strict';
import test from 'node:test';
import { createPhotos } from './photos.js';
import { normalizeVesselObservation } from '../../sources/live/vessels.js';

const photo = (name) => ({
  found: true,
  src: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/${name}.jpg/800px-${name}.jpg`,
  width: 800,
  height: 600,
  photographer: 'Someone',
  licence: 'CC BY-SA 4.0',
  link: `https://commons.wikimedia.org/wiki/File:${name}.jpg`,
});
const OWN = photo('Own_hull');
const FORMER = photo('Former_hull');

test('confirming a Commons photo by IMO retires the weaker MMSI match', async () => {
  const photos = createPhotos({
    vesselState: { _source: { getEnrichment: async () => FORMER } },
  });
  const former = { mmsi: '235009802', name: 'Former Hull' };
  for (const imo of ['', '9241061']) {
    photos.requestVesselPhoto({ ...former, imo });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(photos.vesselPhoto(former)?.src, FORMER.src);
  }
  const current = { ...former, name: 'New Hull' };
  photos.requestVesselPhoto(current);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(photos.vesselPhoto(current), null);
});

test('a snapshot that omits a known IMO keeps the IMO-verified photo', async () => {
  const asked = [];
  const source = {
    // Wikidata: the IMO finds this hull; the reused MMSI alone finds the former holder.
    getEnrichment: async ({ imo }) => {
      asked.push(imo);
      return imo ? OWN : FORMER;
    },
  };
  const photos = createPhotos({ vesselState: { _source: source } });
  const withImo = {
    id: '235009802',
    mmsi: '235009802',
    name: 'Own Hull',
    imo: '9241061',
  };
  photos.requestVesselPhoto(withImo);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(photos.vesselPhoto(withImo)?.src, OWN.src);
  const withoutImo = { ...withImo, imo: '' };
  assert.equal(
    photos.vesselPhoto(withoutImo)?.src,
    OWN.src,
    'verified photo kept right after the partial snapshot',
  );
  photos.requestVesselPhoto(withoutImo);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(asked, ['9241061'], 'no weaker MMSI-only lookup');
  assert.equal(
    photos.vesselPhoto(withoutImo)?.src,
    OWN.src,
    'former hull never shown',
  );
});

test('a hull reusing an MMSI without an IMO does not inherit the former hull photo', async () => {
  const asked = [];
  const source = {
    getEnrichment: async ({ imo }) => {
      asked.push(imo);
      return imo ? FORMER : { found: false };
    },
  };
  const photos = createPhotos({ vesselState: { _source: source } });
  const row = { mmsi: '235009802', lat: 10, lon: 20 };
  const former = normalizeVesselObservation({
    ...row,
    name: 'Former Hull',
    imo: '9241061',
  });
  const current = normalizeVesselObservation({ ...row, name: 'New Hull' });
  assert.equal(
    former.id,
    current.id,
    'the feed uses the MMSI as its default id',
  );
  photos.requestVesselPhoto(former);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(photos.vesselPhoto(former)?.src, FORMER.src);

  assert.equal(photos.vesselPhoto(current), null);
  photos.requestVesselPhoto(current);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(asked, ['9241061', '']);
  assert.equal(photos.vesselPhoto(current), null);
});
