// A vessel ingested from a feed snapshot with an IMO number keeps it up to
// the photo lookup, so a ship Wikidata knows only by IMO gets its Commons photo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVesselSource } from '../sources/live/standalone.js';
import { vesselSnapshot } from '../sources/live/vessels.js';
import { createIngestion } from '../layers/vessels/ingestion.js';
import { normalizeVessel } from '../layers/vessels/records.js';
import { createPhotos } from '../layers/vessels/photos.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('a selected feed vessel sends its IMO number to the Wikidata lookup', async () => {
  const queries = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('openvesselphotos'))
      return new Response('', { status: 404 });
    if (u.startsWith('https://query.wikidata.org/')) {
      const query = decodeURIComponent(u);
      queries.push(query);
      const bindings = query.includes('wdt:P458 "9241061"')
        ? [
            {
              ship: { value: 'http://www.wikidata.org/entity/Q1' },
              by: { value: 'imo' },
              image: {
                value:
                  'https://commons.wikimedia.org/wiki/Special:FilePath/Ship.jpg',
              },
            },
          ]
        : [];
      return Response.json({ results: { bindings } });
    }
    if (u.startsWith('https://commons.wikimedia.org/w/api.php'))
      return Response.json({
        query: {
          pages: {
            1: {
              title: 'File:Ship.jpg',
              imageinfo: [
                {
                  thumburl:
                    'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Ship.jpg/800px-Ship.jpg',
                  thumbwidth: 800,
                  thumbheight: 600,
                  descriptionurl:
                    'https://commons.wikimedia.org/wiki/File:Ship.jpg',
                  url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Ship.jpg',
                  extmetadata: {
                    Artist: { value: 'A. Photographer' },
                    LicenseShortName: { value: 'CC BY-SA 4.0' },
                  },
                },
              ],
            },
          },
        },
      });
    throw new Error('unexpected ' + u);
  };
  const source = createVesselSource({ fetchImpl });
  const snapshot = vesselSnapshot({
    rows: [
      { mmsi: '310627000', imo: '9241061', name: 'SHIP', lat: 10, lon: 20 },
    ],
  });
  assert.equal(snapshot.records[0].imo, '9241061', 'source keeps the IMO');
  const { vesselDisplayRow } = createIngestion({ feed: {} });
  const record = normalizeVessel(vesselDisplayRow(snapshot.records[0]));
  const photos = createPhotos({ vesselState: { _source: source } });
  photos.requestVesselPhoto(record);
  await settle();
  assert.equal(queries.length, 1);
  assert.match(
    queries[0],
    /wdt:P458 "9241061"/,
    'IMO reaches the Wikidata query',
  );
  assert.ok(photos.vesselPhoto(record), 'the Commons photo reaches the card');
});
