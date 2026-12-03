import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wikidataShipImage,
  wikidataShipQueryUrl,
} from './wikidataVesselPhoto.js';

const row = (ship, by, image, shipImo) => ({
  ship: { value: `http://www.wikidata.org/entity/${ship}` },
  by: { value: by },
  ...(image && {
    image: {
      value: `http://commons.wikimedia.org/wiki/Special:FilePath/${image}`,
    },
  }),
  ...(shipImo && { shipImo: { value: shipImo } }),
});

test('the query does not require an image to list a matching ship', () => {
  const query = decodeURIComponent(
    new URL(wikidataShipQueryUrl('235000001')).searchParams.get('query'),
  );
  assert.match(
    query,
    /OPTIONAL\s*\{[^}]*wdt:P18/,
    'P18 is mandatory, so imageless ships never reach disambiguation',
  );
});

test('two ships share the MMSI and only the former holder has a photo: no photo', () => {
  const payload = {
    results: {
      bindings: [row('Q1', 'mmsi', null), row('Q2', 'mmsi', 'Former.jpg')],
    },
  };
  assert.equal(wikidataShipImage(payload, ''), null);
});

test('the IMO-matched hull has no photo; an MMSI match with no IMO must not stand in', () => {
  const payload = {
    results: {
      bindings: [
        row('Q1', 'imo', null, '9000001'),
        row('Q2', 'mmsi', 'Other.jpg'),
      ],
    },
  };
  assert.equal(wikidataShipImage(payload, '9000001'), null);
});

test('control: one unambiguous ship with a photo resolves', () => {
  const payload = { results: { bindings: [row('Q3', 'mmsi', 'Ship.jpg')] } };
  assert.equal(wikidataShipImage(payload, ''), 'Ship.jpg');
});
