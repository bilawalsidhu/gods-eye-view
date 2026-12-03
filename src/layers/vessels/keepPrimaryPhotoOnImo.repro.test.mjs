import assert from 'node:assert/strict';
import test from 'node:test';
import { createPhotos } from './photos.js';

const PHOTO = {
  found: true,
  src: 'https://openvesselphotos.org/v1/mmsi/235009802/photos/1.jpg?size=800',
  width: 640,
  height: 480,
  photographer: 'A. Photographer',
  licence: 'CC BY',
  link: 'https://openvesselphotos.org/vessels/mmsi/235009802',
};

test('a loaded MMSI photo stays shown when the selected vessel first gains its IMO', async () => {
  let calls = 0;
  let release;
  const source = {
    getEnrichment: async () => {
      calls++;
      if (calls === 1) return PHOTO;
      // The repeat primary request: still out, then failing.
      await new Promise((resolve) => (release = resolve));
      throw new Error('primary down');
    },
  };
  const photos = createPhotos({ vesselState: { _source: source } });
  const record = { mmsi: '235009802' };
  photos.requestVesselPhoto(record);
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(photos.vesselPhoto(record), 'MMSI-only photo shown');
  const withImo = { mmsi: '235009802', imo: '9241061' };
  photos.requestVesselPhoto(withImo);
  const right = photos.vesselPhoto(withImo);
  await new Promise((r) => setTimeout(r, 0));
  release?.();
  await new Promise((r) => setTimeout(r, 0));
  const after = photos.vesselPhoto(withImo);
  assert.equal(
    right?.src,
    PHOTO.src,
    'still shown right after the IMO arrives',
  );
  assert.equal(
    after?.src,
    PHOTO.src,
    'still shown after the repeat lookup fails',
  );
  assert.equal(calls, 1, 'no second primary fetch for the same vessel');
});
