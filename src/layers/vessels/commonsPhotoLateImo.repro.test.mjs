import assert from 'node:assert/strict';
import test from 'node:test';
import { createPhotos } from './photos.js';
import { wikidataShipImage } from '../../data/wikidataVesselPhoto.js';

// Wikidata lists one ship under this MMSI: the former holder, IMO 9000001.
const FORMER_HOLDER = {
  results: {
    bindings: [
      {
        ship: { value: 'http://www.wikidata.org/entity/Q1' },
        by: { value: 'mmsi' },
        image: {
          value:
            'http://commons.wikimedia.org/wiki/Special:FilePath/Old%20hull.jpg',
        },
        shipImo: { value: '9000001' },
      },
    ],
  },
};
const COMMONS_PHOTO = {
  found: true,
  src: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Old_hull.jpg/800px-Old_hull.jpg',
  width: 800,
  height: 600,
  photographer: 'Someone',
  licence: 'CC BY-SA 4.0',
  link: 'https://commons.wikimedia.org/wiki/File:Old_hull.jpg',
};

test('a Commons photo matched by MMSI alone is rechecked when a conflicting IMO arrives', async () => {
  // The resolver itself rejects the former holder once the vessel's own IMO is known.
  assert.equal(wikidataShipImage(FORMER_HOLDER, ''), 'Old hull.jpg');
  assert.equal(wikidataShipImage(FORMER_HOLDER, '9241061'), null);

  const asked = [];
  const source = {
    getEnrichment: async ({ id, imo }) => {
      asked.push(imo);
      // Open Vessel Photos misses; the Wikidata fallback answers by identity.
      return wikidataShipImage(FORMER_HOLDER, imo)
        ? COMMONS_PHOTO
        : { found: false };
    },
  };
  const photos = createPhotos({ vesselState: { _source: source } });
  const mmsiOnly = { mmsi: '235009802' };
  photos.requestVesselPhoto(mmsiOnly);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(photos.vesselPhoto(mmsiOnly)?.src, COMMONS_PHOTO.src);

  const withImo = { mmsi: '235009802', imo: '9241061' };
  photos.requestVesselPhoto(withImo);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(asked, ['', '9241061'], 'the new IMO is checked');
  assert.equal(
    photos.vesselPhoto(withImo),
    null,
    'the former hull is not shown under the new IMO',
  );
  assert.equal(photos.vesselPhoto(mmsiOnly), null);
});

test('a vessel with an IMO does not borrow a Commons match by MMSI alone while its own lookup waits', async () => {
  let answerMmsi;
  const asked = [];
  const source = {
    getEnrichment: ({ imo }) => {
      asked.push(imo);
      return imo ? new Promise(() => {}) : new Promise((r) => (answerMmsi = r));
    },
  };
  const photos = createPhotos({ vesselState: { _source: source } });
  const partial = { id: '235009802', mmsi: '235009802', name: 'New hull' };
  photos.requestVesselPhoto(partial);
  await new Promise((r) => setTimeout(r, 0));
  const withImo = { ...partial, imo: '9241061' };
  // The newer snapshot arrives before the MMSI-only lookup returns.
  photos.requestVesselPhoto(withImo);
  answerMmsi(COMMONS_PHOTO);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(
    photos.vesselPhoto({ mmsi: '235009802' })?.src,
    COMMONS_PHOTO.src,
  );
  assert.equal(photos.vesselPhoto(withImo), null);
  assert.deepEqual(
    asked,
    ['', withImo.imo],
    'the new IMO is checked without waiting for another snapshot',
  );
  assert.equal(photos.vesselPhoto(partial), null);
  photos.requestVesselPhoto(partial);
  await new Promise((r) => setImmediate(r));
  assert.equal(
    photos.vesselPhoto(partial),
    null,
    'a partial snapshot keeps the known hull identity while the IMO lookup is pending',
  );
  photos.cancelVesselPhoto();
});
