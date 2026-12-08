// src/layers/vessels/photos.test.mjs — a selected vessel's photo is asked for
// once per vessel by its IMO and MMSI; its status reads pending, found or
// missing; a miss holds for the ids it was asked with and a failure is
// retried only after a pause.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhotos } from './photos.js';
import { vesselSnapshot } from '../../sources/live/vessels.js';
import { createIngestion } from './ingestion.js';
import { normalizeVessel } from './records.js';

const PHOTO = Object.freeze({
  found: true,
  src: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Ship.jpg/800px-Ship.jpg',
  width: 800,
  height: 600,
  photographer: 'A. Sea',
  licence: 'CC BY-SA 4.0',
  link: 'https://commons.wikimedia.org/wiki/File:Ship.jpg',
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

function fixture(answer) {
  const asked = [];
  const source = {
    getSnapshot() {},
    async getEnrichment(query, options) {
      asked.push(query);
      return answer(query, options);
    },
  };
  const photos = createPhotos({ vesselState: { _source: source } });
  return { photos, asked };
}

test('a selected vessel is asked once by its ids and shows its checked photo', async () => {
  const { photos, asked } = fixture(() => PHOTO);
  const record = { id: 'v1', mmsi: '366999709', imo: '9811000' };
  assert.equal(photos.vesselPhotoStatus(record), null, 'not asked yet');
  photos.requestVesselPhoto(record);
  assert.equal(photos.vesselPhotoStatus(record), 'pending');
  photos.requestVesselPhoto(record);
  await settle();
  photos.requestVesselPhoto(record);
  assert.deepEqual(asked, [
    {
      kind: 'photo',
      id: '366999709',
      mmsi: '366999709',
      imo: '9811000',
      vesselId: 'v1',
    },
  ]);
  assert.equal(photos.vesselPhotoStatus(record), 'found');
  const { found: _found, ...shown } = PHOTO;
  assert.deepEqual(photos.vesselPhoto(record), shown);
});

test('photos are kept per vessel, not per MMSI', async () => {
  const { photos, asked } = fixture(({ vesselId }) =>
    vesselId === 'v1' ? PHOTO : { found: false },
  );
  const first = { id: 'v1', mmsi: '366999709', imo: '' };
  const second = { id: 'v2', mmsi: '366999709', imo: '9811000' };
  photos.requestVesselPhoto(first);
  photos.requestVesselPhoto(second);
  await settle();
  assert.equal(asked.length, 2);
  assert.equal(photos.vesselPhoto(first).src, PHOTO.src);
  assert.equal(photos.vesselPhoto(second), null);
  assert.equal(photos.vesselPhotoStatus(second), 'missing');
});

test('a vessel known by its IMO alone is asked with an empty MMSI', async () => {
  const { photos, asked } = fixture(() => PHOTO);
  photos.requestVesselPhoto({ id: 'v1', mmsi: '', imo: '9811000' });
  await settle();
  assert.deepEqual(asked, [
    { kind: 'photo', id: '', mmsi: '', imo: '9811000', vesselId: 'v1' },
  ]);
});

test('a vessel without a valid IMO or MMSI is never asked and reads missing', async () => {
  const { photos, asked } = fixture(() => PHOTO);
  const records = [
    { id: 'v1', mmsi: '' },
    { id: 'v2', mmsi: '12345', imo: '12' },
  ];
  for (const record of records) photos.requestVesselPhoto(record);
  await settle();
  assert.equal(asked.length, 0);
  for (const record of records)
    assert.equal(photos.vesselPhotoStatus(record), 'missing');
});

test('a source without lookups has no photo status at all', () => {
  const bare = createPhotos({ vesselState: { _source: { getSnapshot() {} } } });
  const record = { id: 'v3', mmsi: '366999709' };
  bare.requestVesselPhoto(record);
  assert.equal(bare.vesselPhoto(record), null);
  assert.equal(bare.vesselPhotoStatus(record), null);
});

test('an answer off Commons is no photo', async () => {
  const { photos } = fixture(() => ({
    ...PHOTO,
    src: 'https://example.com/a.jpg',
  }));
  const record = { id: 'v1', mmsi: '366999709' };
  photos.requestVesselPhoto(record);
  await settle();
  assert.equal(photos.vesselPhoto(record), null);
  assert.equal(photos.vesselPhotoStatus(record), 'missing');
});

test('a miss is final; a failure reads missing and is asked again only after the pause', async () => {
  let fail = true;
  const { photos, asked } = fixture(({ vesselId }) => {
    if (vesselId === 'none') return { found: false };
    if (fail) throw new Error('down');
    return PHOTO;
  });
  const missing = { id: 'none', mmsi: '111111111' };
  const flaky = { id: 'flaky', mmsi: '366999709' };
  photos.requestVesselPhoto(missing);
  photos.requestVesselPhoto(flaky, 0);
  await settle();
  assert.equal(photos.vesselPhotoStatus(missing), 'missing');
  assert.equal(photos.vesselPhotoStatus(flaky), 'missing');
  photos.requestVesselPhoto(missing);
  photos.requestVesselPhoto(flaky, Date.now() + 1000);
  assert.equal(asked.length, 2);
  fail = false;
  photos.requestVesselPhoto(flaky, Date.now() + 10 * 60 * 1000);
  assert.equal(photos.vesselPhotoStatus(flaky), 'pending');
  await settle();
  assert.equal(asked.length, 3);
  assert.equal(photos.vesselPhoto(missing), null);
  assert.equal(photos.vesselPhotoStatus(flaky), 'found');
  assert.equal(photos.vesselPhoto(flaky).photographer, 'A. Sea');
});

test('a miss holds for the ids it was asked with: a vessel whose IMO arrives is asked again', async () => {
  const { photos, asked } = fixture(({ imo }) =>
    imo ? { ...PHOTO, confirmedImo: imo } : { found: false },
  );
  const record = { id: 'v1', mmsi: '366999709', imo: '' };
  photos.requestVesselPhoto(record);
  await settle();
  photos.requestVesselPhoto(record);
  assert.equal(asked.length, 1, 'the same ids: the miss is final');
  assert.equal(photos.vesselPhotoStatus(record), 'missing');
  record.imo = '9811000';
  photos.requestVesselPhoto(record);
  assert.equal(photos.vesselPhotoStatus(record), 'pending');
  await settle();
  assert.equal(asked.length, 2);
  assert.equal(asked[1].imo, '9811000');
  assert.equal(photos.vesselPhotoStatus(record), 'found');
  // A photo whose answer confirmed the IMO is kept whatever MMSI follows.
  record.mmsi = '227000101';
  photos.requestVesselPhoto(record);
  await settle();
  assert.equal(asked.length, 2);
});

test('a loaded Commons photo stays visible when the feed supplies its confirmed IMO', async () => {
  const { photos, asked } = fixture(() => ({
    ...PHOTO,
    confirmedImo: '9811000',
  }));
  const record = { id: '366999709', mmsi: '366999709', name: 'Own hull' };
  photos.requestVesselPhoto(record);
  await settle();
  const withImo = { ...record, imo: 'IMO 9811000' };
  assert.equal(photos.vesselPhoto(withImo)?.src, PHOTO.src);
  photos.requestVesselPhoto(withImo);
  await settle();
  assert.equal(photos.vesselPhotoStatus(withImo), 'found');
  assert.equal(asked.length, 1);
});

test('a partial snapshot keeps a verified photo only for the same hull', async () => {
  const { photos, asked } = fixture(({ imo }) =>
    imo ? PHOTO : { found: false },
  );
  const former = {
    id: '366999709',
    mmsi: '366999709',
    imo: '9811000',
    name: 'Former hull',
  };
  photos.requestVesselPhoto(former);
  await settle();
  const partial = { ...former, imo: '' };
  photos.requestVesselPhoto(partial);
  assert.equal(photos.vesselPhoto(partial)?.src, PHOTO.src);
  const current = { ...partial, name: 'New hull' };
  assert.equal(photos.vesselPhoto(current), null);
  photos.requestVesselPhoto(current);
  await settle();
  assert.deepEqual(
    asked.map(({ imo }) => imo),
    ['9811000', ''],
  );
  assert.equal(photos.vesselPhotoStatus(current), 'missing');
});

test('an IMO supersedes an unfinished MMSI lookup even if it returns after abort', async () => {
  let completeOld;
  let oldSignal;
  const { photos, asked } = fixture(({ imo }, { signal }) => {
    if (imo) return { found: false };
    oldSignal = signal;
    return new Promise((resolve) => {
      completeOld = resolve;
    });
  });
  const record = { id: '366999709', mmsi: '366999709', name: 'Current hull' };
  photos.requestVesselPhoto(record);
  await settle();
  const withImo = { ...record, imo: '9811000' };
  photos.requestVesselPhoto(withImo);
  assert.equal(oldSignal.aborted, true);
  completeOld(PHOTO);
  await settle();
  assert.deepEqual(
    asked.map(({ imo }) => imo),
    ['', '9811000'],
  );
  assert.equal(photos.vesselPhoto(record), null);
  assert.equal(photos.vesselPhotoStatus(withImo), 'missing');
});

test('clearing a lookup aborts it and allows the vessel to be selected again', async () => {
  let signal;
  const { photos, asked } = fixture((_, options) => {
    signal = options.signal;
    return new Promise(() => {});
  });
  const record = { id: 'v1', mmsi: '366999709' };
  photos.requestVesselPhoto(record);
  await settle();
  photos.cancelVesselPhoto();
  assert.equal(signal.aborted, true);
  assert.equal(photos.vesselPhotoStatus(record), null);
  photos.requestVesselPhoto(record);
  await settle();
  assert.equal(asked.length, 2);
  assert.equal(signal.aborted, false);
  photos.cancelVesselPhoto();
});

// A vessel ingested from a feed snapshot with an IMO number keeps it up to
// the selected record, so the photo lookup can ask Wikidata by IMO.
test('a feed vessel keeps its IMO number up to the selected record', () => {
  const snapshot = vesselSnapshot({
    rows: [
      { mmsi: '310627000', imo: '9241061', name: 'SHIP', lat: 10, lon: 20 },
    ],
  });
  assert.equal(snapshot.records[0].imo, '9241061', 'source keeps the IMO');
  const { vesselDisplayRow } = createIngestion({ feed: {} });
  const record = normalizeVessel(vesselDisplayRow(snapshot.records[0]));
  assert.equal(record.imo, '9241061', 'the record keeps the IMO');
});

test('a new source does not reuse the answers of the last one', async () => {
  const vesselState = { _source: null };
  const first = {
    getEnrichment: () =>
      new Promise((resolve) => {
        first.finish = resolve;
      }),
  };
  const second = { getEnrichment: async () => ({ found: false }) };
  const photos = createPhotos({ vesselState });
  const record = { id: 'v1', mmsi: '366999709' };
  vesselState._source = first;
  photos.requestVesselPhoto(record);
  await settle();
  vesselState._source = second;
  assert.equal(photos.vesselPhotoStatus(record), null, 'not asked of it');
  first.finish(PHOTO);
  await settle();
  assert.equal(photos.vesselPhoto(record), null);
  photos.requestVesselPhoto(record);
  await settle();
  assert.equal(photos.vesselPhotoStatus(record), 'missing');
});
