// KEYLESS GEOCODER — the Photon adapter that keeps place search working
// without a Google key.
//
// The whole value of this module is that its output is INDISTINGUISHABLE to
// everything downstream: `geocodeNavigationMode` and the framing code must keep
// making the same decisions they make on a Google result. So these tests check
// the translation, not the network — three things that go wrong silently:
//
//   1. Photon's `extent` is [west, north, east, south]. Read as [w,s,e,n] it
//      yields an inverted-but-plausible box, and the camera frames nonsense.
//   2. Photon calls a national park `type: 'other'`. Dropped, a park geocodes
//      as a precise place and the camera lands on a random patch of grass —
//      the exact bug geocodeNavigationMode's area types exist to prevent.
//   3. A miss must be `null`, never a throw: both callers read null as
//      "not found" and a throw would surface as a broken search box.
//
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  geocodeKeyless,
  geocodeKeylessWithOutcome,
  normalizePhotonFeature,
  normalizeToponym,
  photonExtentToBounds,
  photonResultLabel,
  photonResultTypes,
  photonSearchUrl,
  selectPhotonFeature,
  selectQualifiedFeature,
} from './keylessGeocoder.js';
import { geocodeNavigationMode } from './locations.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOSCOW_RESPONSES = JSON.parse(
  fs.readFileSync(
    path.join(ROOT, 'src/data/fixtures/photon-moscow-search.json'),
    'utf8',
  ),
);

/** Photon's real answer for "Hanoi", trimmed to the fields we consume. */
const HANOI = {
  geometry: { type: 'Point', coordinates: [105.854041, 21.0283334] },
  properties: {
    osm_type: 'R',
    osm_id: 1903516,
    osm_key: 'place',
    osm_value: 'city',
    type: 'city',
    name: 'Hà Nội',
    country: 'Việt Nam',
    countrycode: 'VN',
    extent: [105.2889615, 21.3854176, 106.0200407, 20.5645154],
  },
};

test('a city normalizes into the shape the Google path produces', () => {
  const result = normalizePhotonFeature(HANOI);

  assert.equal(result.lat, 21.0283334);
  assert.equal(result.lng, 105.854041);
  assert.equal(result.label, 'Hà Nội, Việt Nam');
  assert.deepEqual(result.osm, { type: 'relation', id: 1903516 });
  assert.deepEqual(result.types, ['locality']);
  assert.equal(geocodeNavigationMode(result.types), 'city-overview');
});

test('the extent is read as [west, north, east, south], not as [w,s,e,n]', () => {
  const bounds = photonExtentToBounds(HANOI.properties.extent);

  // Hanoi spans roughly 20.56..21.39 N and 105.29..106.02 E. A [w,s,e,n] read
  // would put north at 21.385 and south at 106.02 — a box that still has four
  // finite numbers and would frame the camera at nothing.
  assert.equal(bounds.southwest.lat, 20.5645154);
  assert.equal(bounds.northeast.lat, 21.3854176);
  assert.equal(bounds.southwest.lng, 105.2889615);
  assert.equal(bounds.northeast.lng, 106.0200407);
  assert.ok(
    bounds.northeast.lat > bounds.southwest.lat,
    'north must exceed south',
  );
  assert.ok(
    bounds.northeast.lng > bounds.southwest.lng,
    'east must exceed west',
  );
});

test('a malformed or out-of-range extent yields no bounds rather than a bad box', () => {
  assert.equal(photonExtentToBounds(undefined), null);
  assert.equal(photonExtentToBounds([1, 2, 3]), null);
  assert.equal(
    photonExtentToBounds([0, 95, 10, -95]),
    null,
    'latitude past the pole',
  );
  assert.equal(
    photonExtentToBounds([-200, 10, 10, 0]),
    null,
    'longitude past the antimeridian',
  );
});

test('a waterway keeps its area type and is marked a waterway', () => {
  // Rivers have extents far larger than the water itself, so area callers
  // must be able to tell them from lakes.
  const river = photonResultTypes({
    type: 'other',
    osm_key: 'waterway',
    osm_value: 'river',
  });
  assert.ok(river.includes('natural_feature'));
  assert.ok(river.includes('waterway'));
  assert.equal(geocodeNavigationMode(river), 'area-overview');
  const lake = photonResultTypes({
    type: 'other',
    osm_key: 'water',
    osm_value: 'lake',
  });
  assert.equal(lake.includes('waterway'), false);
});

test('area features keep an area type so the camera frames them, not a rooftop', () => {
  // Every row is a real Photon answer, captured from the live service. The
  // lake rows are why: Photon tags water as `water=lake`, not `natural=water`,
  // and the guess cost a camera 26 m over Hoan Kiem Lake.
  const cases = [
    [
      { type: 'other', osm_key: 'water', osm_value: 'lake' },
      'natural_feature',
      'area-overview',
    ],
    [
      { type: 'other', osm_key: 'leisure', osm_value: 'park' },
      'park',
      'area-overview',
    ],
    [
      { type: 'other', osm_key: 'place', osm_value: 'region' },
      'natural_feature',
      'area-overview',
    ],
    [
      { type: 'other', osm_key: 'natural', osm_value: 'peak' },
      'natural_feature',
      'area-overview',
    ],
    [
      { type: 'other', osm_key: 'waterway', osm_value: 'river' },
      'natural_feature',
      'area-overview',
    ],
    [
      { type: 'house', osm_key: 'aeroway', osm_value: 'aerodrome' },
      'airport',
      'area-overview',
    ],
    [
      { type: 'house', osm_key: 'amenity', osm_value: 'university' },
      'university',
      'area-overview',
    ],
    [
      { type: 'street', osm_key: 'highway', osm_value: 'motorway' },
      'route',
      'street-corridor',
    ],
    [
      { type: 'country', osm_key: 'place', osm_value: 'country' },
      'country',
      'region-overview',
    ],
    [
      { type: 'state', osm_key: 'place', osm_value: 'state' },
      'administrative_area_level_1',
      'region-overview',
    ],
    [
      { type: 'district', osm_key: 'place', osm_value: 'suburb' },
      'sublocality',
      'neighborhood-close',
    ],
  ];

  for (const [properties, expectedType, expectedMode] of cases) {
    const types = photonResultTypes(properties);
    assert.ok(
      types.includes(expectedType),
      `${properties.osm_key}=${properties.osm_value} must carry ${expectedType}, got ${JSON.stringify(types)}`,
    );
    assert.equal(geocodeNavigationMode(types), expectedMode);
  }
});

test('a tag rule wins over the coarse class — a town square is not a city', () => {
  // Photon reports Times Square and Quang truong Ba Dinh as place=square with
  // type: 'locality'. Falling through to the coarse class framed a plaza as if
  // it were a whole city.
  const square = { type: 'locality', osm_key: 'place', osm_value: 'square' };
  assert.deepEqual(photonResultTypes(square), []);
  assert.equal(
    geocodeNavigationMode(photonResultTypes(square)),
    'precise-place',
  );
});

test('a city or town node is a city, whatever its coarse class', () => {
  // Photon gives a city's centre node (place=city, no extent) the coarse class
  // 'district', which framed Manchester as a neighbourhood.
  for (const value of ['city', 'town']) {
    const types = photonResultTypes({
      type: 'district',
      osm_key: 'place',
      osm_value: value,
    });
    assert.deepEqual(types, ['locality'], `place=${value}`);
    assert.equal(geocodeNavigationMode(types), 'city-overview');
  }
});

test('an ordinary building stays a precise place', () => {
  const types = photonResultTypes({
    type: 'house',
    osm_key: 'building',
    osm_value: 'yes',
  });
  assert.equal(geocodeNavigationMode(types), 'precise-place');
});

test('the label names the place, then only containers it does not already name', () => {
  assert.equal(
    photonResultLabel({
      name: 'Hoàn Kiếm Lake',
      district: 'Hoàn Kiếm',
      city: 'Hà Nội',
      country: 'Việt Nam',
    }),
    'Hoàn Kiếm Lake, Hoàn Kiếm, Hà Nội, Việt Nam',
  );
  assert.equal(
    photonResultLabel({ name: 'Hà Nội', city: 'Hà Nội', country: 'Việt Nam' }),
    'Hà Nội, Việt Nam',
    'a city must not repeat its own name',
  );
});

test('the Google bias becomes a SOFT proximity bias, never a hard bbox', () => {
  const url = new URL(
    photonSearchUrl('Sixth Street', {
      bias: '30.2000,-97.8000|30.3000,-97.7000',
    }),
  );

  assert.equal(url.searchParams.get('q'), 'Sixth Street');
  // Five, not one: proximity reorders the list, so the name actually asked for
  // can sit below a nearer near-miss and must still be reachable.
  assert.equal(url.searchParams.get('limit'), '5');
  assert.equal(
    url.searchParams.get('lat'),
    '30.25',
    'centre of the biased rectangle',
  );
  assert.equal(url.searchParams.get('lon'), '-97.75');

  // Measured against the live service: Photon's bbox FILTERS, Google's bounds
  // PREFERS. Sending the rectangle as a bbox makes every off-screen search
  // return features: [] — "Ho Guom, Ha Noi" while looking at Austin finds
  // nothing at all. This assertion is the guard against that regression.
  assert.equal(
    url.searchParams.get('bbox'),
    null,
    'a bbox would filter out every off-screen place',
  );
});

test('an absent or unparsable bias drops the bias instead of sending a broken one', () => {
  for (const bias of [undefined, 'nonsense', 'a,b|c,d']) {
    const url = new URL(
      photonSearchUrl('Hanoi', bias === undefined ? {} : { bias }),
    );
    assert.equal(url.searchParams.get('lat'), null);
    assert.equal(url.searchParams.get('lon'), null);
    assert.equal(url.searchParams.get('bbox'), null);
  }
});

test('a network failure resolves to null — callers read null as not-found', async () => {
  const rejecting = () => Promise.reject(new Error('offline'));
  assert.equal(await geocodeKeyless('Hanoi', { fetchImpl: rejecting }), null);

  const notOk = () =>
    Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
  assert.equal(
    await geocodeKeyless('somewhere else', { fetchImpl: notOk }),
    null,
  );

  const empty = () =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ features: [] }),
    });
  assert.equal(
    await geocodeKeyless('third distinct query', { fetchImpl: empty }),
    null,
  );
});

test('an empty query never reaches the network', async () => {
  let calls = 0;
  const counting = () => {
    calls += 1;
    return Promise.reject(new Error('should not run'));
  };

  assert.equal(await geocodeKeyless('   ', { fetchImpl: counting }), null);
  assert.equal(await geocodeKeyless(null, { fetchImpl: counting }), null);
  assert.equal(calls, 0);
});

test('repeat queries are served from the memo, misses included', async () => {
  let calls = 0;
  const counting = () => {
    calls += 1;
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ features: [HANOI] }),
    });
  };

  const first = await geocodeKeyless('Ha Noi memo probe', {
    fetchImpl: counting,
  });
  const second = await geocodeKeyless('Ha Noi memo probe', {
    fetchImpl: counting,
  });
  assert.equal(calls, 1, 'the second lookup must not hit the network');
  assert.deepEqual(second, first);

  const missing = () => {
    calls += 1;
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ features: [] }),
    });
  };
  await geocodeKeyless('typo memo probe', { fetchImpl: missing });
  await geocodeKeyless('typo memo probe', { fetchImpl: missing });
  assert.equal(
    calls,
    2,
    'a miss must be memoized too, or a typo costs one request per keystroke',
  );
});

test('a feature without usable coordinates is rejected', () => {
  assert.equal(normalizePhotonFeature(undefined), null);
  assert.equal(
    normalizePhotonFeature({ properties: { name: 'Nowhere' } }),
    null,
  );
  assert.equal(
    normalizePhotonFeature({ geometry: { coordinates: [200, 10] } }),
    null,
  );
  assert.equal(
    normalizePhotonFeature({ geometry: { coordinates: [10, 91] } }),
    null,
  );
});

// ── Bias may choose among matches; it may not change what counts as one ──────

/** Photon's real answers for "Huế": Austin-biased, then unbiased. */
const HUTTO = {
  geometry: { type: 'Point', coordinates: [-97.6842, 30.5427] },
  properties: {
    osm_key: 'place',
    osm_value: 'town',
    type: 'city',
    name: 'Hutto',
    country: 'United States',
  },
};
const HUE = {
  geometry: { type: 'Point', coordinates: [107.5908, 16.4674] },
  properties: {
    osm_key: 'place',
    osm_value: 'city',
    type: 'city',
    name: 'Huế',
    country: 'Việt Nam',
    extent: [107.3763, 16.7739, 108.0518, 16.1276],
  },
};

/** Answers biased requests with `nearby`, unbiased ones with `anywhere`. */
function photonPair(nearby, anywhere) {
  const urls = [];
  const impl = (url) => {
    urls.push(url);
    const biased = new URL(url).searchParams.has('lat');
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ features: biased ? nearby : anywhere }),
    });
  };
  impl.urls = urls;
  return impl;
}

test('a biased near-miss is refused, and the unbiased answer is taken instead', async () => {
  // Measured from Austin against the live service: "Huế" scored Hutto, Texas
  // above the city, and "Hạ Long" scored Long Branch. Distance alone must not
  // outrank the name — three of twelve Vietnamese names crossed a continent.
  const fetchImpl = photonPair([HUTTO], [HUE]);

  const result = await geocodeKeyless('Huế', {
    bias: '30.20,-97.80|30.30,-97.70',
    fetchImpl,
  });

  assert.equal(result.label.startsWith('Huế'), true, `got ${result.label}`);
  assert.equal(Math.round(result.lat), 16);
  assert.equal(
    fetchImpl.urls.length,
    2,
    'the refused bias costs exactly one extra request',
  );
});

test('a non-Latin exact match keeps the nearby namesake', async () => {
  const fetchImpl = photonPair(
    MOSCOW_RESPONSES.biased.features,
    MOSCOW_RESPONSES.unbiased.features,
  );

  const result = await geocodeKeyless('Москва', {
    bias: '38.90,71.80|39.00,71.90',
    fetchImpl,
  });

  assert.equal(result.label, 'Москва, Тоҷикистон');
  assert.equal(fetchImpl.urls.length, 1);
});

test('toponym folding preserves non-Latin scripts', () => {
  const cases = [
    ['Huế', 'hue'],
    ['Москва', 'москва'],
    ['Αθήνα', 'αθήνα'],
    ['القاهرة', 'القاهرة'],
    ['東京', '東京'],
    ['São 東京', 'sao 東京'],
    ['Straße', 'strasse'],
    ['Tromsø', 'tromso'],
    ['Łódź', 'lodz'],
    ['The Hague', 'the hague'],
  ];

  for (const [input, expected] of cases) {
    assert.equal(normalizeToponym(input), expected, input);
  }
});

test('a leading "the" is part of the name a nearby match must equal', async () => {
  // "The Hague" over upstate New York means the Dutch city, not Hague, NY.
  const hagueNy = {
    geometry: { type: 'Point', coordinates: [-73.5004, 43.6967] },
    properties: {
      osm_key: 'place',
      osm_value: 'town',
      type: 'city',
      name: 'Hague',
      country: 'United States',
    },
  };
  const theHague = {
    geometry: { type: 'Point', coordinates: [4.3113, 52.0799] },
    properties: {
      osm_key: 'place',
      osm_value: 'city',
      type: 'city',
      name: 'The Hague',
      country: 'Nederland',
    },
  };
  const fetchImpl = photonPair([hagueNy], [theHague]);

  const result = await geocodeKeyless('The Hague', {
    bias: '43.65,-73.55|43.75,-73.45',
    fetchImpl,
  });

  assert.equal(Math.round(result.lat), 52, `got ${result.label}`);
  assert.equal(fetchImpl.urls.length, 2);
});

test('a biased match that leads with the name is taken without a second request', async () => {
  // The other half of the rule, and the reason bias exists at all: "Sixth
  // Street" over Austin must stay Austin's.
  const sixth = {
    geometry: { type: 'Point', coordinates: [-97.7431, 30.2672] },
    properties: {
      osm_key: 'highway',
      osm_value: 'residential',
      type: 'street',
      name: 'Sixth Street',
      country: 'United States',
    },
  };
  const fetchImpl = photonPair([sixth], [HUE]);

  const result = await geocodeKeyless('Sixth Street', {
    bias: '30.20,-97.80|30.30,-97.70',
    fetchImpl,
  });

  assert.equal(result.label.startsWith('Sixth Street'), true);
  assert.equal(fetchImpl.urls.length, 1);
});

test('a name is matched at its head, so a street that merely contains it loses', () => {
  const road = { properties: { name: 'Nguyen Hue Road' } };
  const city = { properties: { name: 'Huế' } };

  assert.equal(selectPhotonFeature([road, city], 'hue'), city);
  // Relaxing to substring is a second choice only, never a first one.
  assert.equal(selectPhotonFeature([road], 'hue'), null);
  assert.equal(
    selectPhotonFeature([road], 'hue', { allowContains: true }),
    road,
  );
  assert.equal(selectPhotonFeature([city], ''), null);
  assert.equal(selectPhotonFeature(undefined, 'hue'), null);
});

test('a "place, region" query is matched on the place, not the region', async () => {
  const lake = {
    geometry: { type: 'Point', coordinates: [105.8524, 21.0287] },
    properties: {
      osm_key: 'natural',
      osm_value: 'water',
      water: 'lake',
      name: 'Hoàn Kiếm Lake',
      country: 'Việt Nam',
    },
  };
  const street = {
    geometry: { type: 'Point', coordinates: [105.85, 21.03] },
    properties: { name: 'Hoan Kiem District Road' },
  };
  const fetchImpl = photonPair([], [street, lake]);

  const result = await geocodeKeyless('Hoan Kiem Lake, Hanoi', { fetchImpl });

  assert.equal(
    result.label.startsWith('Hoàn Kiếm Lake'),
    true,
    `got ${result.label}`,
  );
});

/** Photon's real answers for "Paris, Texas" biased to Denver, then unbiased. */
const PARIS_TX = {
  geometry: { type: 'Point', coordinates: [-95.5555, 33.6609] },
  properties: {
    osm_key: 'place',
    osm_value: 'town',
    type: 'city',
    name: 'Paris',
    state: 'Texas',
    country: 'United States',
    countrycode: 'US',
  },
};
const PARIS_TEXAS_PUB = {
  geometry: { type: 'Point', coordinates: [19.0606, 47.4868] },
  properties: {
    osm_key: 'amenity',
    osm_value: 'pub',
    type: 'house',
    name: 'Paris, Texas',
    city: 'Budapest',
    country: 'Magyarország',
    countrycode: 'HU',
  },
};
const PARIS_TEXAS_SALON = {
  geometry: { type: 'Point', coordinates: [153.03, -27.47] },
  properties: {
    osm_key: 'shop',
    osm_value: 'hairdresser',
    type: 'house',
    name: 'Paris Texas',
    city: 'Brisbane',
    state: 'Queensland',
    country: 'Australia',
    countrycode: 'AU',
  },
};

test('"Paris, Texas" is the town in Texas, not a pub of that name in Budapest', async () => {
  // Measured from Denver against the live service: the biased answer listed the
  // town first, but the pub's name equals the whole query and won, flying the
  // camera to Budapest at rooftop range.
  const fetchImpl = photonPair(
    [PARIS_TX, PARIS_TEXAS_PUB, PARIS_TEXAS_SALON],
    [PARIS_TX],
  );

  const result = await geocodeKeyless('Paris, Texas', {
    bias: '39.70,-104.90|39.80,-104.80',
    fetchImpl,
  });

  assert.equal(Math.round(result.lat), 34, `got ${result.label}`);
  assert.equal(fetchImpl.urls.length, 1);
});

test('a region is checked against where a candidate is, not its name', () => {
  const pubFirst = [PARIS_TEXAS_PUB, PARIS_TEXAS_SALON, PARIS_TX];
  assert.equal(selectQualifiedFeature(pubFirst, 'Paris, Texas'), PARIS_TX);
  assert.equal(
    selectQualifiedFeature(pubFirst, 'Paris, United States'),
    PARIS_TX,
  );
  assert.equal(selectQualifiedFeature(pubFirst, 'Paris, US'), PARIS_TX);
  // No region, or a region nothing lies in, leaves the choice to the name rules.
  assert.equal(selectQualifiedFeature(pubFirst, 'Paris'), null);
  assert.equal(selectQualifiedFeature(pubFirst, 'Paris, Ontario'), null);
  assert.equal(selectQualifiedFeature(undefined, 'Paris, Texas'), null);
});

test('a region nearby fits nothing, so the unbiased answer decides', async () => {
  const fetchImpl = photonPair([PARIS_TEXAS_PUB], [PARIS_TX, PARIS_TEXAS_PUB]);

  const result = await geocodeKeyless('Paris, Texas', {
    bias: '47.40,19.00|47.50,19.10',
    fetchImpl,
  });

  assert.equal(Math.round(result.lat), 34, `got ${result.label}`);
  assert.equal(fetchImpl.urls.length, 2);
});

test('"USA" and "UK" name their countries, and a trailing comma keeps the nearby answer', async () => {
  const pubFirst = [PARIS_TEXAS_PUB, PARIS_TX];
  assert.equal(selectQualifiedFeature(pubFirst, 'Paris, Texas, USA'), PARIS_TX);
  // "Paris," names no region: the camera-biased pass still answers.
  const fetchImpl = photonPair([PARIS_TX], []);
  const result = await geocodeKeyless('Paris,', {
    bias: '33.60,-95.60|33.70,-95.50',
    fetchImpl,
  });
  assert.equal(Math.round(result.lat), 34, `got ${result.label}`);
  assert.equal(fetchImpl.urls.length, 1);
});

test('a region match takes the place itself, not a place whose name starts with it', () => {
  const station = {
    geometry: { type: 'Point', coordinates: [4.86, 45.76] },
    properties: {
      osm_key: 'railway',
      name: 'Paris Gare de Lyon',
      city: 'Paris',
      country: 'France',
      countrycode: 'FR',
    },
  };
  const paris = {
    geometry: { type: 'Point', coordinates: [2.35, 48.86] },
    properties: {
      osm_key: 'place',
      name: 'Paris',
      state: 'Île-de-France',
      country: 'France',
      countrycode: 'FR',
    },
  };
  assert.equal(
    selectQualifiedFeature([station, paris], 'Paris, France'),
    paris,
  );
  assert.equal(selectQualifiedFeature([station], 'Paris, France'), null);
});

test('"UK" names the United Kingdom', () => {
  const london = {
    geometry: { type: 'Point', coordinates: [-0.13, 51.51] },
    properties: {
      osm_key: 'place',
      name: 'London',
      country: 'United Kingdom',
      countrycode: 'GB',
    },
  };
  const ontario = {
    geometry: { type: 'Point', coordinates: [-81.25, 42.98] },
    properties: {
      osm_key: 'place',
      name: 'London',
      state: 'Ontario',
      country: 'Canada',
      countrycode: 'CA',
    },
  };
  assert.equal(selectQualifiedFeature([ontario, london], 'London, UK'), london);
});

test('a nearby place whose own name has a comma still wins when nothing matches as place and region', async () => {
  const store = (lon, lat, city) => ({
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
      osm_key: 'shop',
      osm_value: 'houseware',
      name: 'Bed, Bath & Beyond',
      city,
      countrycode: 'US',
    },
  });
  const nearby = store(-104.94, 39.66, 'Denver');
  const fetchImpl = photonPair([nearby], [store(-73.99, 40.74, 'New York')]);

  const result = await geocodeKeyless('Bed, Bath & Beyond', {
    bias: '39.60,-105.00|39.70,-104.90',
    fetchImpl,
  });

  assert.match(result.label, /Denver/);
  // Main answered this from the nearby pass alone. The second request is the
  // accepted cost of checking the region unbiased first.
  assert.equal(fetchImpl.urls.length, 2, 'the region checks ran first');
});

test('the nearby whole-name fallback takes an exact name, not one that only starts with the query', async () => {
  const place = (name, lon, lat, props) => ({
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: { osm_key: 'place', name, ...props },
  });
  const nearby = [
    place('Springfield IL Auto', -89.6, 39.8, {
      osm_key: 'shop',
      city: 'Springfield',
      state: 'Illinois',
      countrycode: 'US',
    }),
  ];
  const anywhere = [
    place('Springfield', -89.65, 39.78, {
      state: 'Illinois',
      countrycode: 'US',
    }),
  ];
  const fetchImpl = photonPair(nearby, anywhere);

  const result = await geocodeKeyless('Springfield, IL', {
    bias: '39.70,-89.70|39.90,-89.50',
    fetchImpl,
  });

  assert.doesNotMatch(result.label, /Auto/);
  assert.match(result.label, /^Springfield/);
});

test('a region query without a camera bias still takes the place in the region', async () => {
  // Unbiased, Photon can list the pub first; main took it because its name
  // starts with "Paris".
  const fetchImpl = photonPair([], [PARIS_TEXAS_PUB, PARIS_TX]);

  const result = await geocodeKeyless('Paris, Texas', { fetchImpl });

  assert.equal(Math.round(result.lat), 34, `got ${result.label}`);
  assert.equal(fetchImpl.urls.length, 1);
});

test('a region is matched by whole words, and every word has to fit', () => {
  const londonUk = {
    geometry: { type: 'Point', coordinates: [-0.13, 51.51] },
    properties: {
      osm_key: 'place',
      name: 'London',
      state: 'England',
      country: 'United Kingdom',
      countrycode: 'GB',
    },
  };
  // "on" is inside "london" and "england", but it is not a word of either.
  assert.equal(selectQualifiedFeature([londonUk], 'London, ON'), null);
  // "Texas" fits, "Ontario" does not, so the town does not qualify.
  assert.equal(
    selectQualifiedFeature([PARIS_TX], 'Paris, Texas, Ontario'),
    null,
  );
  assert.equal(selectQualifiedFeature([PARIS_TX], 'Paris, Tex'), null);
});

test('a region can be the city or the county a candidate lies in', () => {
  const street = {
    geometry: { type: 'Point', coordinates: [-105.27, 40.02] },
    properties: {
      osm_key: 'highway',
      name: 'Main Street',
      city: 'Boulder',
      countrycode: 'US',
    },
  };
  const town = {
    geometry: { type: 'Point', coordinates: [-95.5555, 33.6609] },
    properties: {
      osm_key: 'place',
      name: 'Paris',
      county: 'Lamar',
      countrycode: 'US',
    },
  };
  assert.equal(
    selectQualifiedFeature([street], 'Main Street, Boulder'),
    street,
  );
  assert.equal(selectQualifiedFeature([town], 'Paris, Lamar'), town);
});

test('when a POI and the place both fit the region, the place wins', async () => {
  // A cafe named "Paris" in Lyon is in France too. Nearby it can rank above the
  // city, and it would frame at rooftop range.
  const cafe = {
    geometry: { type: 'Point', coordinates: [4.84, 45.76] },
    properties: {
      osm_key: 'amenity',
      osm_value: 'cafe',
      name: 'Paris',
      city: 'Lyon',
      country: 'France',
      countrycode: 'FR',
    },
  };
  const paris = {
    geometry: { type: 'Point', coordinates: [2.35, 48.86] },
    properties: {
      osm_key: 'place',
      osm_value: 'city',
      type: 'city',
      name: 'Paris',
      state: 'Île-de-France',
      country: 'France',
      countrycode: 'FR',
    },
  };
  const fetchImpl = photonPair([cafe, paris], [paris]);

  const result = await geocodeKeyless('Paris, France', {
    bias: '45.70,4.80|45.80,4.90',
    fetchImpl,
  });

  assert.equal(Math.round(result.lat), 49, `got ${result.label}`);
  assert.equal(fetchImpl.urls.length, 1);
  // A POI alone still qualifies: "Main Street, Denver" names a street.
  assert.equal(selectQualifiedFeature([cafe], 'Paris, France'), cafe);
});

test('if the unbiased request fails, the nearby whole-name match is still the answer', async () => {
  const store = {
    geometry: { type: 'Point', coordinates: [-104.94, 39.66] },
    properties: {
      osm_key: 'shop',
      name: 'Bed, Bath & Beyond',
      city: 'Denver',
      countrycode: 'US',
    },
  };
  const urls = [];
  const fetchImpl = (url) => {
    urls.push(url);
    if (!new URL(url).searchParams.has('lat'))
      return Promise.resolve({ ok: false, status: 503 });
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ features: [store] }),
    });
  };

  const outcome = await geocodeKeylessWithOutcome('Bed, Bath & Beyond', {
    bias: '39.60,-105.00|39.70,-104.90',
    fetchImpl,
    cache: new Map(),
  });

  assert.match(outcome.place.label, /Denver/);
  assert.equal(outcome.answered, true);
  assert.equal(urls.length, 2);
});

test('accents and punctuation do not change what a name compares as', () => {
  assert.equal(normalizeToponym('Huế'), 'hue');
  assert.equal(normalizeToponym('Hạ Long Bay'), 'ha long bay');
  assert.equal(
    normalizeToponym("  St. John's-Ravenscourt  "),
    'st john s ravenscourt',
  );
  assert.equal(normalizeToponym(undefined), '');
});

// ── The seam inventory ───────────────────────────────────────────────────────
//
// A fallback is only worth having where the app actually geocodes, and the app
// geocodes in more than one place: the LOCATION search box, the Radio layer's
// "near <place>" lookup, and the annotation resolver. Fixing one and leaving
// the others is the failure this pins — the first version of this work fixed
// the search box alone, so a keyless install still threw on "play radio near
// Hanoi" while the search box beside it worked.
//
// It reads the source rather than the behaviour on purpose. The defect is not
// that a particular function is wrong; it is that a NEW call site can be added
// without one, and no behavioural test of the existing three would notice.

test('forward geocoding is composed once and consumers do not call a source directly', () => {
  for (const file of [
    'locations.js',
    'annotations/annotationResolver.js',
    'voice/gevActions.js',
  ]) {
    const source = readGeocodingConsumer(file);
    assert.match(source, /placeSearch\.geocode\(/);
    assert.doesNotMatch(source, /geocodeKeyless|geocode\/json\?address/);
  }
  const standalone = fs.readFileSync(
    path.join(ROOT, 'src/standalone/placeSearch.js'),
    'utf8',
  );
  assert.match(
    standalone,
    /createDefaultPlaceSearch as createStandalonePlaceSearch/,
  );
  const setup = fs.readFileSync(
    path.join(ROOT, 'src/search/defaults.js'),
    'utf8',
  );
  assert.match(setup, /createGoogleGeocoder/);
  assert.match(setup, /createPhotonGeocoder/);
});

test('a missing key is never a thrown error on the client', () => {
  // It was one, in the Radio layer: a keyless install surfaced "play radio near
  // Hanoi" as a failed voice turn rather than as a station it could not place.
  for (const file of [
    'locations.js',
    'annotations/annotationResolver.js',
    'voice/gevActions.js',
  ]) {
    const body = readGeocodingConsumer(file);
    assert.doesNotMatch(
      body,
      /throw new Error\([^)]*No Google Maps API key/,
      `${file} throws on a missing key`,
    );
  }
});

// ── The shape the three call sites share ─────────────────────────────────────

test('the normalized result carries the canonical name its callers need', () => {
  // Two consumers want different halves of one answer: the search box shows
  // `label`, while the annotation resolver matches OSM features on `name`
  // alone — a canonical name beats a parsed label there, because "Hà Nội,
  // Việt Nam" would let the country token win the footprint scoring.
  const result = normalizePhotonFeature(HANOI);

  assert.equal(result.name, 'Hà Nội');
  assert.equal(result.label.startsWith('Hà Nội'), true);
  assert.equal(
    result.label.includes(result.name),
    true,
    'the label is built from the name, not beside it',
  );
});

test('a feature with no name yields an empty string, never undefined', () => {
  const bare = {
    geometry: { type: 'Point', coordinates: [105.85, 21.03] },
    properties: { osm_key: 'place', osm_value: 'city' },
  };
  const result = normalizePhotonFeature(bare);

  assert.equal(result.name, '');
  assert.equal(typeof result.label, 'string');
});

test("Photon's own country name stays inside the label — it is not a field", () => {
  // Photon answers in the feature's LANGUAGE: this fixture is the live service's
  // real reply for "Hanoi", and it says "Việt Nam", not "Vietnam". Tokyo answers
  // "日本", Moscow "Россия". Re-exporting that as a `country` field invites a
  // consumer to match on it, and the one consumer that would — the Radio
  // layer's `normalizeRadioCountryInput` — fails CLOSED on a name it cannot
  // map, turning "radio near Ha Long" into an empty station list. The composed
  // label is the only honest use for a localized country name.
  assert.equal(HANOI.properties.country, 'Việt Nam');
  const result = normalizePhotonFeature(HANOI);

  assert.equal(
    'country' in result,
    false,
    'a localized country name must not become a matchable field',
  );
  assert.match(result.label, /Việt Nam$/);
});

// ── An answer and a silence are not the same miss ────────────────────────────
//
// Both arrive as `null`, and remembering the wrong one is the defect this app
// has already had to repair once: the Overpass disk cache persisted refusals
// with normal data TTLs, so an install that hit a bad minute kept serving the
// refusal for a month. A geocoder that memoises a network blip does the same
// thing for a session — every later keystroke replays it without asking.

test('an unanswered request is never memoized, so the next attempt really retries', async () => {
  let attempts = 0;
  const offline = () => {
    attempts += 1;
    return Promise.reject(new Error('offline'));
  };
  const online = () => {
    attempts += 1;
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ features: [HANOI] }),
    });
  };

  assert.equal(
    await geocodeKeyless('blip probe', { fetchImpl: offline }),
    null,
  );
  assert.equal(attempts, 1);

  const recovered = await geocodeKeyless('blip probe', { fetchImpl: online });
  assert.equal(
    attempts,
    2,
    'the retry must reach the network, not a memoized blip',
  );
  assert.equal(recovered.name, 'Hà Nội');
});

test('an HTTP refusal counts as silence, not as "no such place"', async () => {
  let attempts = 0;
  const refusing = () => {
    attempts += 1;
    return Promise.resolve({
      ok: false,
      status: 429,
      json: () => Promise.resolve({}),
    });
  };

  await geocodeKeyless('throttle probe', { fetchImpl: refusing });
  await geocodeKeyless('throttle probe', { fetchImpl: refusing });
  assert.equal(attempts, 2, 'a 429 must not be remembered as a verdict');
});

test('the outcome reports which of the two a null result was', async () => {
  const answeredMiss = () =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ features: [] }),
    });
  const failure = () => Promise.reject(new Error('offline'));
  const hit = () =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ features: [HANOI] }),
    });

  assert.deepEqual(
    await geocodeKeylessWithOutcome('outcome probe a', {
      fetchImpl: answeredMiss,
    }),
    { place: null, answered: true },
  );
  assert.deepEqual(
    await geocodeKeylessWithOutcome('outcome probe b', { fetchImpl: failure }),
    { place: null, answered: false },
  );

  const found = await geocodeKeylessWithOutcome('outcome probe c', {
    fetchImpl: hit,
  });
  assert.equal(found.answered, true);
  assert.equal(found.place.name, 'Hà Nội');

  // A memo hit is by definition an answer — only answers are stored.
  assert.deepEqual(
    await geocodeKeylessWithOutcome('outcome probe a', { fetchImpl: failure }),
    { place: null, answered: true },
  );
});

test('a biased pass that never answered leaves the whole lookup unanswered', async () => {
  // The unbiased retry can report an honest empty while the biased request that
  // preceded it timed out. The lookup as a whole still rests on a request that
  // never came back, so its null is not a verdict.
  const urls = [];
  const halfDown = (url) => {
    urls.push(url);
    return new URL(url).searchParams.has('lat')
      ? Promise.reject(new Error('timeout'))
      : Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ features: [] }),
        });
  };

  const outcome = await geocodeKeylessWithOutcome('half-down probe', {
    bias: '30.20,-97.80|30.30,-97.70',
    fetchImpl: halfDown,
  });
  assert.deepEqual(outcome, { place: null, answered: false });
  assert.equal(urls.length, 2);
});

function readGeocodingConsumer(file) {
  const files =
    file === 'annotations/annotationResolver.js'
      ? [file, 'annotations/resolver.js']
      : [file];
  return files
    .map((name) => fs.readFileSync(path.join(ROOT, 'src', name), 'utf8'))
    .join('\n');
}

test('wrapped view bias stays near the antimeridian and malformed coordinates are omitted', () => {
  for (const [bias, expected] of [
    ['-20,170|-10,-171', 179.5],
    ['50,175|60,-165', -175],
    ['0,180|10,-180', 180],
    ['0,-180|10,180', 0],
  ]) {
    const params = new URL(photonSearchUrl('island', { bias })).searchParams;
    assert.equal(Number(params.get('lon')), expected);
  }
  for (const bias of [
    '-91,0|0,1',
    '0,181|1,0',
    '10,0|0,1',
    ',|,',
    '0,1,2|3,4',
    '0,1|Infinity,2',
  ]) {
    assert.equal(
      new URL(photonSearchUrl('island', { bias })).searchParams.has('lon'),
      false,
    );
  }
});

// Photon's real answers for "Soho London", trimmed: Soho in London first, a
// hairdresser of that very name in Melbourne second.
const at = (lon, lat, properties) => ({
  geometry: { type: 'Point', coordinates: [lon, lat] },
  properties,
});
const SOHO = at(-0.13505, 51.51407, {
  osm_key: 'place',
  osm_value: 'suburb',
  type: 'district',
  name: 'Soho',
  city: 'London',
  country: 'United Kingdom',
  countrycode: 'GB',
});
const SOHO_LONDON_SHOP = at(144.92061, -37.76678, {
  osm_key: 'shop',
  osm_value: 'hairdresser',
  type: 'house',
  name: 'Soho London',
  district: 'Moonee Ponds',
  city: 'Melbourne',
  country: 'Australia',
  countrycode: 'AU',
});

test('"<district> <city>" is the district in that city, not a business of that name elsewhere', async () => {
  for (const query of ['Soho London', 'soho london uk']) {
    const place = await geocodeKeyless(query, {
      fetchImpl: photonPair([], [SOHO_LONDON_SHOP, SOHO]),
      cache: new Map(),
    });
    assert.equal(place.name, 'Soho', query);
    assert.equal(Math.round(place.lat), 52, query);
  }
  // With the view over Melbourne the nearby pass knows the shop alone.
  const nearby = photonPair([SOHO_LONDON_SHOP], [SOHO, SOHO_LONDON_SHOP]);
  const place = await geocodeKeyless('Soho London', {
    bias: '-37.90,144.80|-37.70,145.00',
    fetchImpl: nearby,
    cache: new Map(),
  });
  assert.equal(place.name, 'Soho');
  assert.equal(nearby.urls.length, 2);
});

// Photon's real answers, trimmed: a landmark first, the district of the same
// name beside it in the same city.
test('a landmark in the city typed is not displaced by the district of its name', async () => {
  const suburb = (lon, lat, name, city, country) =>
    at(lon, lat, {
      osm_key: 'place',
      osm_value: 'suburb',
      type: 'district',
      name,
      city,
      country,
    });
  const cases = [
    [
      'Anfield Liverpool',
      suburb(-2.95454, 53.43247, 'Anfield', 'Liverpool', 'United Kingdom'),
      at(-2.96097, 53.4309, {
        osm_key: 'leisure',
        osm_value: 'stadium',
        type: 'house',
        name: 'Anfield',
        district: 'Anfield',
        city: 'Liverpool',
        country: 'United Kingdom',
      }),
    ],
    [
      'Changi Singapore',
      suburb(103.99783, 1.35016, 'Changi', 'Singapore', 'Singapore'),
      at(103.98941, 1.35109, {
        osm_key: 'aeroway',
        osm_value: 'aerodrome',
        type: 'house',
        name: 'Singapore Changi Airport (SIN)',
        district: 'Changi',
        city: 'Singapore',
        country: 'Singapore',
      }),
    ],
    [
      'Waterloo London',
      suburb(-0.11264, 51.50149, 'Waterloo', 'London', 'United Kingdom'),
      at(-0.11398, 51.503, {
        osm_key: 'railway',
        osm_value: 'station',
        type: 'house',
        name: 'Waterloo',
        district: 'Waterloo',
        city: 'London',
        country: 'United Kingdom',
      }),
    ],
  ];
  for (const [query, district, landmark] of cases)
    // With the view over the city, and with no view at all.
    for (const bias of ['51.40,-0.30|51.60,0.10', null]) {
      const both = [landmark, district];
      const place = await geocodeKeyless(query, {
        bias,
        fetchImpl: photonPair(both, both),
        cache: new Map(),
      });
      assert.equal(
        place.lat,
        landmark.geometry.coordinates[1],
        `${query} ${bias}`,
      );
    }
  // The same landmark in another city is not what was typed.
  const [, waterloo, station] = cases[2];
  const elsewhere = {
    ...station,
    properties: {
      ...station.properties,
      name: 'Waterloo London Road',
      city: 'Sydney',
      country: 'Australia',
    },
  };
  assert.equal(
    (
      await geocodeKeyless('Waterloo London', {
        fetchImpl: photonPair([], [elsewhere, waterloo]),
        cache: new Map(),
      })
    ).name,
    'Waterloo',
  );
});

test('a business keeps its name when no district elsewhere answers to it, and a landmark costs no second request', async () => {
  const coffee = at(-97.74, 30.27, {
    osm_key: 'amenity',
    osm_value: 'cafe',
    type: 'house',
    name: 'Blue Bottle Coffee',
    city: 'Austin',
    country: 'United States',
  });
  const blue = at(-109, 33.6, {
    osm_key: 'place',
    osm_value: 'hamlet',
    type: 'city',
    name: 'Blue',
    state: 'Arizona',
    country: 'United States',
  });
  const bias = '30.20,-97.80|30.30,-97.70';
  const cafe = photonPair([coffee], [blue]);
  assert.equal(
    (
      await geocodeKeyless('Blue Bottle Coffee', {
        bias,
        fetchImpl: cafe,
        cache: new Map(),
      })
    ).name,
    'Blue Bottle Coffee',
  );
  const needle = at(-122.35, 47.62, {
    osm_key: 'man_made',
    osm_value: 'tower',
    type: 'other',
    name: 'Space Needle',
    city: 'Seattle',
  });
  const tower = photonPair([needle], []);
  assert.equal(
    (
      await geocodeKeyless('Space Needle', {
        bias,
        fetchImpl: tower,
        cache: new Map(),
      })
    ).name,
    'Space Needle',
  );
  assert.equal(tower.urls.length, 1);
  // "Lincoln Park" is no Lincoln in Park County.
  const lincoln = at(-105, 39, {
    osm_key: 'place',
    type: 'city',
    name: 'Lincoln',
    county: 'Park County',
    state: 'Colorado',
  });
  const park = at(-87.63, 41.92, {
    osm_key: 'leisure',
    osm_value: 'park',
    type: 'other',
    name: 'Lincoln Park',
    city: 'Chicago',
  });
  assert.equal(
    (
      await geocodeKeyless('Lincoln Park', {
        fetchImpl: photonPair([], [lincoln, park]),
        cache: new Map(),
      })
    ).name,
    'Lincoln Park',
  );
});

test('a local name is the place nearby answers put first, not a namesake among them', async () => {
  const named = (osm_id, osm_key, name, lng, lat) => ({
    geometry: { type: 'Point', coordinates: [lng, lat] },
    properties: { osm_type: 'R', osm_id, osm_key, name },
  });
  const lockGate = named(1, 'waterway', 'Sverige', 11.86, 59.89);
  const lookup = async (localName) => {
    const asked = [];
    const place = await geocodeKeyless('Sverige', {
      bias: '51.30,-0.50|51.70,0.30',
      cache: new Map(),
      fetchImpl: async (url) => {
        const { searchParams } = new URL(url);
        const local = searchParams.get('lang') === 'default';
        asked.push([searchParams.get('lat'), local]);
        const country = named(
          52822,
          'place',
          local ? localName : 'Sweden',
          14.52,
          59.67,
        );
        return Response.json({ features: [country, lockGate] });
      },
    });
    assert.deepEqual(
      asked,
      [
        ['51.5', false],
        ['51.5', true],
      ],
      'local names of the same nearby answers',
    );
    return place;
  };
  assert.equal((await lookup('Sverige')).name, 'Sweden');
  assert.equal(
    (await lookup('Elsewhere')).name,
    'Sverige',
    'a first answer not called that stays passed over',
  );
});
