// src/data/wikidataVesselPhoto.test.mjs — a ship found on Wikidata by MMSI or
// IMO gives its Commons photo, credited and licensed, from Commons' own hosts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  commonsImageInfoUrl,
  parseCommonsPhoto,
  wikidataShipImage,
  wikidataShipQueryUrl,
} from './wikidataVesselPhoto.js';
import { parseOpenVesselPhoto } from './openVesselPhoto.js';

const COMMONS = Object.freeze({
  query: {
    pages: {
      141139437: {
        title: 'File:Qm2 portboston (cropped).jpg',
        imageinfo: [
          {
            thumburl:
              'https://thumb.wikimedia.org/wikipedia/commons/thumb/d/d1/Qm2.jpg/960px-Qm2.jpg?utm_source=commons.wikimedia.org',
            thumbwidth: 800,
            thumbheight: 534,
            descriptionurl:
              'https://commons.wikimedia.org/wiki/File:Qm2_portboston_(cropped).jpg',
            extmetadata: {
              LicenseShortName: { value: 'CC BY-SA 4.0' },
              Artist: {
                value:
                  '<a href="//commons.wikimedia.org/wiki/User:X">Ocean &amp; History</a>',
              },
            },
          },
        ],
      },
    },
  },
});

test('the Wikidata query asks by MMSI and IMO, holding only their digits', () => {
  const url = new URL(wikidataShipQueryUrl('310627000', '9241061'));
  assert.equal(url.origin, 'https://query.wikidata.org');
  const query = url.searchParams.get('query');
  assert.match(query, /wdt:P587 "310627000"/);
  assert.match(query, /wdt:P458 "9241061"/);
  assert.match(query, /OPTIONAL \{ \?ship wdt:P18 \?file \. \}/);
  assert.match(query, /GROUP BY \?ship \?by/);
  assert.match(
    new URL(wikidataShipQueryUrl('310627000')).searchParams.get('query'),
    /P587/,
  );
  assert.equal(
    wikidataShipQueryUrl('31062700"} ?x', '9241061" .'),
    null,
    'nothing but digits',
  );
  assert.equal(wikidataShipQueryUrl('', ''), null);
});

test('the Wikidata answer names a Commons file, and only a Commons one', () => {
  const answer = (value) => ({
    results: {
      bindings: [
        {
          ship: { value: 'http://www.wikidata.org/entity/Q1' },
          by: { value: 'mmsi' },
          image: { type: 'uri', value },
        },
      ],
    },
  });
  assert.equal(
    wikidataShipImage(
      answer(
        'http://commons.wikimedia.org/wiki/Special:FilePath/Qm2%20portboston%20%28cropped%29.jpg',
      ),
    ),
    'Qm2 portboston (cropped).jpg',
  );
  assert.equal(
    wikidataShipImage(
      answer('https://evil.example/wiki/Special:FilePath/x.jpg'),
    ),
    null,
  );
  assert.equal(wikidataShipImage({ results: { bindings: [] } }), null);
  assert.equal(wikidataShipImage(null), null);
  assert.match(commonsImageInfoUrl('Qm2.jpg'), /iiurlheight=800/);
  assert.match(commonsImageInfoUrl('Qm2.jpg'), /titles=File%3AQm2\.jpg/);
  assert.match(commonsImageInfoUrl('Qm2.jpg'), /origin=\*/);
});

test('a Commons answer reads into a credited, licensed photo without tracking parameters', () => {
  const photo = parseCommonsPhoto(COMMONS);
  assert.deepEqual(photo, {
    found: true,
    src: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/d/d1/Qm2.jpg/960px-Qm2.jpg',
    width: 800,
    height: 534,
    photographer: 'Ocean & History',
    licence: 'CC BY-SA 4.0',
    link: 'https://commons.wikimedia.org/wiki/File:Qm2_portboston_(cropped).jpg',
  });
  assert.equal(
    parseOpenVesselPhoto(photo).found,
    true,
    'the layer keeps it when it checks it again',
  );
});

test('Commons attribution survives the card handoff and is required for a credited licence', () => {
  const query = new URL(commonsImageInfoUrl('Fixture.jpg')).searchParams;
  assert.ok(
    query.get('iiextmetadatafilter').split('|').includes('Attribution'),
  );
  const info = COMMONS.query.pages[141139437].imageinfo[0];
  const read = (extmetadata) =>
    parseCommonsPhoto({
      query: { pages: { 1: { imageinfo: [{ ...info, extmetadata }] } } },
    });
  const meta = { LicenseShortName: { value: 'CC BY 4.0' } };
  const licensed = read({
    ...meta,
    Artist: { value: 'Contributor' },
    Attribution: { value: '<b>Collection credit</b>' },
  });
  assert.equal(
    parseOpenVesselPhoto(licensed).photographer,
    'Collection credit',
  );
  assert.equal(read(meta).found, false);
  assert.equal(
    parseOpenVesselPhoto({ ...licensed, photographer: '' }).found,
    false,
  );
  for (const licence of ['CC0', 'Public domain'])
    assert.equal(
      parseOpenVesselPhoto(read({ LicenseShortName: { value: licence } }))
        .found,
      true,
    );
});

test('a Commons answer off Commons hosts or without a licence is no photo', () => {
  const variant = (patch) => {
    const info = { ...COMMONS.query.pages[141139437].imageinfo[0], ...patch };
    return { query: { pages: { 1: { imageinfo: [info] } } } };
  };
  assert.deepEqual(
    parseCommonsPhoto(
      variant({ thumburl: 'https://evil.example/x.jpg', url: undefined }),
    ),
    { found: false },
  );
  assert.deepEqual(
    parseCommonsPhoto(
      variant({ descriptionurl: 'https://evil.example/File:x' }),
    ),
    { found: false },
  );
  assert.deepEqual(parseCommonsPhoto(variant({ extmetadata: {} })), {
    found: false,
  });
  assert.deepEqual(parseCommonsPhoto(variant({ thumbheight: 5000 })), {
    found: false,
  });
  assert.deepEqual(parseCommonsPhoto(variant({ thumbwidth: undefined })), {
    found: false,
  });
  assert.deepEqual(parseCommonsPhoto({}), { found: false });
  assert.equal(
    parseOpenVesselPhoto({
      found: true,
      src: 'https://evil.example/x.jpg',
      link: 'https://commons.wikimedia.org/wiki/File:x',
      licence: 'CC0',
    }).found,
    false,
    'a stored Commons photo is checked against Commons image hosts',
  );
});

test("an IMO match wins, and an MMSI match naming another ship's IMO or several ships is no photo", () => {
  const binding = (ship, by, file, imo) => ({
    ship: { value: ship },
    by: { value: by },
    image: {
      value: 'https://commons.wikimedia.org/wiki/Special:FilePath/' + file,
    },
    shipImo: { value: imo },
  });
  const shipImage = (bindings, imo) =>
    wikidataShipImage({ results: { bindings } }, imo);
  const old = binding('Q1', 'mmsi', 'A', '1234567');
  const current = binding('Q2', 'imo', 'B', '9241061');
  assert.equal(shipImage([old, current], '9241061'), 'B');
  assert.equal(shipImage([old], '9241061'), null);
  const third = binding('Q3', 'mmsi', 'C');
  assert.equal(shipImage([old, third]), null);
  assert.equal(shipImage([third]), 'C');
  const fullPage = Array.from({ length: 20 }, (_, i) =>
    binding('Q3', 'mmsi', 'Photo' + i),
  );
  assert.equal(
    shipImage(fullPage),
    null,
    'a full page can conceal another matching ship',
  );
  const query = new URL(
    wikidataShipQueryUrl('310627000', '9241061'),
  ).searchParams.get('query');
  assert.ok(query.includes('BIND("imo" AS ?by)'));
  assert.ok(query.includes('LIMIT 20'));
});
