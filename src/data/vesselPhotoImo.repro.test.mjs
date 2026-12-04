// A vessel ingested from a feed snapshot with an IMO number keeps it up to
// the photo lookup, so a ship Wikidata knows only by IMO gets its Commons photo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVesselSource } from '../sources/live/standalone.js';
import { vesselSnapshot } from '../sources/live/vessels.js';
import { createIngestion } from '../layers/vessels/ingestion.js';
import { normalizeVessel } from '../layers/vessels/records.js';
import { createPhotos } from '../layers/vessels/photos.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('a selected feed vessel sends its IMO number to the Wikidata lookup', async () => {
  const queries = [];
  const fetchImpl = async (url) => {
    const request = new URL(url);
    if (request.hostname === 'www.wikidata.org') {
      const params = request.searchParams;
      if (params.get('action') === 'wbgetentities')
        return Response.json({
          entities: {
            Q1: {
              claims: {
                P18: [{ mainsnak: { datavalue: { value: 'Ship.jpg' } } }],
              },
            },
          },
        });
      const query = params.get('srsearch');
      queries.push(query);
      return Response.json({
        query: {
          search:
            query === 'haswbstatement:P458=9241061' ? [{ title: 'Q1' }] : [],
        },
      });
    }
    if (request.hostname === 'commons.wikimedia.org')
      return Response.json({
        query: {
          pages: [
            {
              title: 'File:Ship.jpg',
              imageinfo: [
                {
                  thumburl:
                    'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Ship.jpg/800px-Ship.jpg',
                  thumbwidth: 800,
                  thumbheight: 600,
                  descriptionurl:
                    'https://commons.wikimedia.org/wiki/File:Ship.jpg',
                  extmetadata: {
                    Artist: { value: 'A. Photographer' },
                    LicenseShortName: { value: 'CC BY-SA 4.0' },
                  },
                },
              ],
            },
          ],
        },
      });
    throw new Error('unexpected ' + url);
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
  assert.deepEqual(queries, ['haswbstatement:P458=9241061']);
  assert.ok(photos.vesselPhoto(record), 'the Commons photo reaches the card');
});
