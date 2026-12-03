// An MMSI-only photo miss does not stop a lookup once the vessel gains an IMO.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhotos } from './photos.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));
const PHOTO = {
  mmsi: '310627000',
  photos: [
    {
      urls: {
        mmsi: 'https://openvesselphotos.org/v1/mmsi/310627000/photos/1.jpg',
      },
      credit: 'X',
      licenceName: 'CC BY 4.0',
      width: 1600,
      height: 1200,
    },
  ],
};

test('a vessel that gains an IMO after an MMSI-only miss is looked up again', async () => {
  const asked = [];
  const source = {
    async getEnrichment(query) {
      asked.push(query);
      return query.imo === '9241061' ? PHOTO : { found: false };
    },
  };
  const photos = createPhotos({ vesselState: { _source: source } });
  const record = { id: 'v', mmsi: '310627000' };
  photos.requestVesselPhoto(record);
  await settle();
  record.imo = '9241061';
  photos.requestVesselPhoto(record);
  await settle();
  assert.equal(asked.length, 2, 'the IMO lookup is asked');
  assert.ok(photos.vesselPhoto(record));
});
