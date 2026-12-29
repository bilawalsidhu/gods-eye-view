import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOverpassFeatureSource,
  geometryOutputBox,
  FEATURE_SOURCE_METHODS,
} from './overpassFeatures.js';
import { normalizeOverpassFeatures } from './overpassFeaturesRecords.js';
import { OSM_PRESETS } from '../data/osmPresets.js';
import { createAnnotationResolver } from '../annotations/resolver.js';
import { sanitizeOverpassBody } from '../../server/providers/overpass/query.js';

const geometry = [
  { lat: 30, lon: -97 },
  { lat: 30, lon: -96.999 },
  { lat: 30.001, lon: -96.999 },
  { lat: 30.001, lon: -97 },
  { lat: 30, lon: -97 },
];
const raw = {
  type: 'way',
  id: 42,
  tags: { name: 'Fixture Tower', building: 'yes', height: '100 ft' },
  geometry,
};
const candidate = {
  id: 42,
  category: 'feature',
  names: { primary: 'Fixture Tower' },
  building: true,
  heightM: 30.48,
  coordinates: geometry,
};
const featureSource = (overrides) =>
  Object.assign(
    Object.fromEntries(
      FEATURE_SOURCE_METHODS.map((method) => [method, async () => []]),
    ),
    overrides,
  );

test('Overpass adapter owns all feature query expressions and normalizes returned records', async () => {
  const calls = [];
  const source = createOverpassFeatureSource({
    boundarySource: {
      query: async (query, options) => {
        calls.push({ query, options });
        return [raw, { ...raw, type: 'relation' }];
      },
    },
  });
  for (const method of FEATURE_SOURCE_METHODS) {
    const records = await source[method](
      method === 'getAreaGeometry' ? 3600000042 : { lat: 30, lon: -97 },
    );
    assert.equal(records[0].names.primary, 'Fixture Tower');
    assert.equal(records[0].heightM, 30.48);
    assert.deepEqual(records[0].coordinates, geometry);
    assert.equal('tags' in records[0], false);
    assert.equal(records.length, method === 'getAreaGeometry' ? 1 : 2);
  }
  assert.equal(calls.length, 9);
  assert.ok(
    calls.every(
      ({ query, options }) =>
        query.includes('[out:json]') && options.signal instanceof AbortSignal,
    ),
  );
  assert.match(calls[1].query, /rel\(pivot.x\)/);
  assert.match(calls[4].query, /\["highway"\]/);
  assert.match(calls[7].query, /memorial\|monument/);
  assert.match(calls[8].query, /around:180,/);
  assert.throws(
    () => source.getFootprints({ lat: '30);out;', lon: -97 }),
    /coordinates/,
  );
  assert.throws(() => source.getAreaGeometry('1);out;'), /reference/);
  assert.equal(calls.length, 9);
});

test('provider preserves empty, transient and throttled responses and rejects late canceled data', async () => {
  const lifetime = new AbortController();
  let value = [];
  const source = createOverpassFeatureSource({
    signal: lifetime.signal,
    boundarySource: { query: async () => value },
  });
  assert.deepEqual(await source.getFootprints({ lat: 30, lon: -97 }), []);
  value = null;
  assert.equal(await source.getFootprints({ lat: 30, lon: -97 }), null);
  value = { rateLimited: true, retryAfterMs: 1500 };
  assert.deepEqual(await source.getFootprints({ lat: 30, lon: -97 }), value);
  let respond, signal;
  const pendingSource = createOverpassFeatureSource({
    signal: lifetime.signal,
    boundarySource: {
      query: async (_q, options) => {
        signal = options.signal;
        return new Promise((resolve) => {
          respond = resolve;
        });
      },
    },
  });
  const pending = pendingSource.getFootprints({ lat: 30, lon: -97 });
  lifetime.abort();
  respond([raw]);
  assert.equal(signal.aborted, true);
  assert.equal(await pending, null);
});

test('relation normalization keeps the largest closed outer and rejects a missing boundary', () => {
  const relation = {
    type: 'relation',
    id: 1,
    tags: { name: 'Region' },
    members: [
      { role: 'outer', geometry: geometry.slice(0, 3) },
      { role: 'outer', geometry: geometry.slice(2) },
      {
        role: 'inner',
        geometry: geometry.map((p) => ({ lat: p.lat + 1, lon: p.lon + 1 })),
      },
    ],
  };
  assert.deepEqual(
    normalizeOverpassFeatures([relation])[0].coordinates,
    geometry,
  );
  relation.members = [{ role: 'outer', geometry: geometry.slice(0, 3) }];
  assert.deepEqual(normalizeOverpassFeatures([relation])[0].coordinates, []);
  assert.deepEqual(
    normalizeOverpassFeatures([{ ...raw, geometry: undefined, members: {} }], {
      focus: true,
    })[0].coordinates,
    [],
  );
});

test('annotation selection accepts another feature provider with no query transport', async () => {
  let calls = 0;
  const resolver = createAnnotationResolver({
    featureSource: featureSource({
      getFootprints: async () => {
        calls++;
        return [candidate];
      },
    }),
  });
  const args = {
    latitude: 30.0005,
    longitude: -96.9995,
    target: 'Fixture Tower',
    entityKind: 'building',
    footprint: true,
  };
  const first = await resolver.resolveAnnotationTarget(args);
  const second = await resolver.resolveAnnotationTarget(args);
  assert.equal(first.footprintKind, 'building');
  assert.equal(first.buildingHeight, 30.48);
  assert.deepEqual(
    first.ring,
    geometry.map((p) => [p.lon, p.lat]),
  );
  assert.deepEqual(second.ring, first.ring);
  assert.equal(
    calls,
    1,
    'ranking cache is independent of the provider implementation',
  );
});

test('annotation retries transient feature failures but caches definitive misses', async () => {
  let calls = 0;
  const resolver = createAnnotationResolver({
    featureSource: featureSource({
      getFootprints: async () => {
        calls++;
        return calls === 1 ? null : [];
      },
    }),
  });
  const anchor = await resolver.resolveAnnotationTarget({
    latitude: 30.0005,
    longitude: -96.9995,
    target: 'Missing Tower',
    entityKind: 'building',
    footprint: true,
    deferFootprint: true,
  });
  assert.equal(await anchor.resolveOutline(), undefined);
  assert.equal(await anchor.resolveOutline(), null);
  assert.equal(await anchor.resolveOutline(), null);
  assert.equal(calls, 2);
});

// A multipolygon relation as Overpass prints it with `out geom`: the outer
// boundary split across two ways, an inner ring, and a label node.
const relationRing = [
  { lat: 30, lon: -97 },
  { lat: 30, lon: -96.994 },
  { lat: 30.005, lon: -96.994 },
  { lat: 30.005, lon: -97 },
  { lat: 30, lon: -97 },
];
const relationFixture = (name, tags) => ({
  type: 'relation',
  id: 7,
  bounds: { minlat: 30, minlon: -97, maxlat: 30.005, maxlon: -96.994 },
  members: [
    { type: 'way', ref: 71, role: 'outer', geometry: relationRing.slice(0, 3) },
    { type: 'way', ref: 72, role: 'outer', geometry: relationRing.slice(2) },
    {
      type: 'way',
      ref: 73,
      role: 'inner',
      geometry: relationRing.map((p) => ({ lat: p.lat + 0.001, lon: p.lon })),
    },
    { type: 'node', ref: 74, role: 'label', lat: 30.0025, lon: -96.997 },
  ],
  tags: { name, ...tags },
});

// Overpass leaves members out at `tags` verbosity, so `geom` has nothing to
// attach to and a relation keeps only its bounds.
const overpassPrinting = (element) => ({
  query: async (text) =>
    /\bout\s+tags\b/.test(text)
      ? [
          {
            type: element.type,
            id: element.id,
            bounds: element.bounds,
            tags: element.tags,
          },
        ]
      : [element],
});

test('neighborhood and street-area lookups keep relation member geometry', async () => {
  const calls = [];
  const source = createOverpassFeatureSource({
    boundarySource: {
      query: async (text) => {
        calls.push(text);
        return overpassPrinting(
          relationFixture('Fixture Quarter', { place: 'quarter' }),
        ).query(text);
      },
    },
  });
  for (const method of ['getNeighborhoodAreas', 'getStreetAreas']) {
    const [record] = await source[method]({ lat: 30.002, lon: -96.997 });
    assert.deepEqual(record.coordinates, relationRing, method);
  }
  // Member geometry is printed only inside a box around the point.
  assert.ok(
    calls[0].endsWith(');out geom(29.9481,-97.05924,30.0559,-96.93476);'),
  );
  assert.ok(
    calls[1].endsWith(');out geom(29.97505,-97.02812,30.02895,-96.96588);'),
  );
  for (const text of calls) assert.doesNotMatch(text, /\bout\s+tags\b/);
});

test('the geometry output box is a bounded square around the point', () => {
  const box = geometryOutputBox(30, -97, 6000)
    .slice(1, -1)
    .split(',')
    .map(Number);
  const [south, west, north, east] = box;
  assert.ok(Math.abs((north - south) * 111320 - 12000) < 2);
  assert.ok(
    Math.abs((east - west) * 111320 * Math.cos((30 * Math.PI) / 180) - 12000) <
      2,
  );
  assert.equal(geometryOutputBox(89.99, 179.99, 6000).includes('90,180'), true);
});

test('annotations outline a neighborhood or street area mapped as a relation', async () => {
  const ring = relationRing.map((p) => [p.lon, p.lat]);
  const areas = (tags, name) => {
    const source = createOverpassFeatureSource({
      boundarySource: overpassPrinting(relationFixture(name, tags)),
    });
    return (point, options) =>
      source[tags.place ? 'getNeighborhoodAreas' : 'getStreetAreas'](
        point,
        options,
      );
  };
  const neighborhood = await createAnnotationResolver({
    featureSource: featureSource({
      getNeighborhoodAreas: areas(
        { place: 'neighbourhood' },
        'Fixture Heights',
      ),
    }),
  }).resolveAnnotationTarget({
    latitude: 30.002,
    longitude: -96.997,
    target: 'Fixture Heights',
    entityKind: 'district',
    footprint: true,
  });
  assert.equal(neighborhood.footprintKind, 'area');
  assert.deepEqual(neighborhood.ring, ring);

  const street = await createAnnotationResolver({
    featureSource: featureSource({
      getStreetAreas: areas(
        { landuse: 'retail', type: 'multipolygon' },
        'Fixture Street Market',
      ),
    }),
  }).resolveAnnotationTarget({
    latitude: 30.002,
    longitude: -96.997,
    target: 'Fixture Street',
    entityKind: 'street',
    footprint: true,
  });
  assert.equal(street.footprintKind, 'area');
  assert.deepEqual(street.ring, ring);
});

test('focus footprints keep relation members and centers', async () => {
  let query;
  const element = relationFixture('Fixture Building', { building: 'yes' });
  const source = createOverpassFeatureSource({
    boundarySource: {
      query: async (text) => {
        query = text;
        return overpassPrinting(element).query(text);
      },
    },
  });
  const [record] = await source.getFocusFootprints({
    lat: 30.002,
    lon: -96.997,
  });
  assert.deepEqual(
    record.coordinates,
    element.members.flatMap((member) => member.geometry || []),
  );
  assert.match(query, /out center geom\([-\d.,]+\);/);
  assert.doesNotMatch(query, /out tags/);
});

test('a listed object of no known kind is asked for by id, inside a box, and only it comes back', async () => {
  const queries = [];
  const source = createOverpassFeatureSource({
    boundarySource: {
      query: async (query) => {
        queries.push(query);
        return [{ ...raw, id: 41 }, raw, { ...raw, type: 'relation' }];
      },
    },
  });
  const at = { lat: 30, lon: -97 };
  const found = await source.getObjectOutline({ id: 'way/42', ...at });
  assert.deepEqual(
    found.map(({ provenance }) => provenance),
    [{ type: 'way', id: 42 }],
  );
  await source.getObjectOutline({ id: 'relation/42', ...at });
  assert.match(queries[0], /;way\(42\)\(29\.\d+,-97\.\d+,30\.\d+,-96\.\d+\);/);
  assert.match(queries[1], /;relation\(42\)\(/);
  for (const query of queries)
    assert.equal(
      sanitizeOverpassBody(`data=${encodeURIComponent(query)}`).ok,
      true,
      'the bounded proxy takes it',
    );
  for (const id of ['node/42', 'way/42);out;', 'way/0', '42', null])
    await assert.rejects(source.getObjectOutline({ id, ...at }), TypeError);
  await assert.rejects(
    source.getObjectOutline({ id: 'way/42', tags: [['a"];out;', 'b']], ...at }),
    TypeError,
  );
});

test('a place marked by its OpenStreetMap id gets its own outline or stays a point', async () => {
  const asked = [];
  let answer;
  const { resolveAnnotationTarget } = createAnnotationResolver({
    featureSource: featureSource({
      getFootprints: async () => assert.fail('never a neighbour'),
      getObjectOutline: async (ref) => {
        asked.push(ref);
        return answer;
      },
    }),
    outlineRungs: { resolve: () => assert.fail('never the name ladder') },
  });
  const outline = async (osmId, reply) => {
    answer = reply;
    const mark = await resolveAnnotationTarget({
      viewer: {},
      latitude: 30.0005,
      longitude: -96.9995,
      osmId,
      osmTags: [['amenity', 'hospital']],
      footprint: true,
      deferFootprint: true,
    });
    assert.equal(mark.lat, 30.0005);
    return mark.resolveOutline ? mark.resolveOutline() : 'none asked';
  };
  const drawn = await outline('way/42', normalizeOverpassFeatures([raw]));
  assert.deepEqual(asked, [
    {
      id: 'way/42',
      tags: [['amenity', 'hospital']],
      lat: 30.0005,
      lon: -96.9995,
    },
  ]);
  assert.equal(drawn.footprintKind, 'building');
  assert.equal(drawn.buildingHeight, 30.48);
  assert.deepEqual(drawn.ring[1], [-96.999, 30]);
  const line = { ...raw, geometry: geometry.slice(0, 3) };
  assert.equal(
    await outline('way/42', normalizeOverpassFeatures([line])),
    null,
    'an open line has no outline',
  );
  assert.equal(await outline('way/42', []), null);
  assert.equal(await outline('way/42', null), undefined, 'worth a retry');
  assert.equal(await outline('node/42', []), 'none asked');
});

test('a feature source without outlines by id leaves the mark a point', async () => {
  const { resolveAnnotationTarget } = createAnnotationResolver({
    featureSource: featureSource(),
  });
  const mark = await resolveAnnotationTarget({
    viewer: {},
    latitude: 30,
    longitude: -97,
    osmId: 'way/42',
    footprint: true,
    deferFootprint: true,
  });
  assert.equal(await mark.resolveOutline(), null);
});

/** `getObjectOutline` over scripted answers: the records and every query sent. */
async function outlineOf(ref, ...answers) {
  const queries = [];
  const source = createOverpassFeatureSource({
    boundarySource: {
      query: async (query) => {
        queries.push(query);
        const answer = answers[queries.length - 1];
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  });
  const found = await source.getObjectOutline({ lat: 30, lon: -97, ...ref });
  for (const query of queries)
    assert.equal(
      sanitizeOverpassBody(`data=${encodeURIComponent(query)}`).ok,
      true,
      `the bounded proxy takes ${query}`,
    );
  return {
    ids: Array.isArray(found)
      ? found.map(({ provenance: { type, id } }) => `${type}/${id}`)
      : found,
    queries,
  };
}
const HOSPITAL = { id: 'way/42', tags: [['amenity', 'hospital']] };
const BY_ID = /;way\(42\)\(/;

test('a listed object is found among its own kind around it, in one request', async () => {
  const { ids, queries } = await outlineOf(HOSPITAL, [
    { ...raw, id: 41 },
    raw,
    { ...raw, type: 'relation' },
  ]);
  assert.deepEqual(ids, ['way/42'], 'never the hospital next door');
  assert.deepEqual(queries, [
    '[out:json][timeout:20];way(around:300,30,-97)["amenity"="hospital"];out geom;',
  ]);
  const relation = await outlineOf(
    { id: 'relation/42', tags: OSM_PRESETS.cemetery.tags },
    [raw, { ...raw, type: 'relation' }],
  );
  assert.deepEqual(relation.ids, ['relation/42']);
  assert.deepEqual(
    relation.queries,
    [
      '[out:json][timeout:20];(relation(around:300,30,-97)["landuse"="cemetery"];relation(around:300,30,-97)["amenity"="grave_yard"];);out geom;',
    ],
    'one union for a kind of several tags',
  );
});

test('an object missing from its kind around it, or a refused question, is asked for by id', async () => {
  const neighbour = { ...raw, id: 41 };
  const missed = await outlineOf(HOSPITAL, [neighbour], [raw]);
  assert.deepEqual(missed.ids, ['way/42']);
  assert.equal(missed.queries.length, 2);
  assert.match(missed.queries[1], BY_ID);
  const refused = await outlineOf(
    HOSPITAL,
    Object.assign(new Error('refused'), { status: 400 }),
    [raw],
  );
  assert.deepEqual(refused.ids, ['way/42']);
  assert.match(refused.queries[1], BY_ID);
  assert.deepEqual((await outlineOf(HOSPITAL, [neighbour], [])).ids, []);
});

test('a busy or failing source is not asked a second question', async () => {
  const busy = { rateLimited: true, retryAfterMs: 5000 };
  const off = {
    unavailable: true,
    code: 'OVERPASS_NOT_CONFIGURED',
    retryable: false,
  };
  for (const [answer, expected] of [
    [busy, busy],
    [null, null],
    [Object.assign(new Error('down'), { status: 502 }), null],
    [off, off],
  ]) {
    const { ids, queries } = await outlineOf(HOSPITAL, answer, [raw]);
    assert.deepEqual(ids, expected);
    assert.equal(queries.length, 1);
  }
});

test('of a boundary in several parts, the one that holds the place asked for is taken', async () => {
  const box = (west, south, size) => ({
    role: 'outer',
    geometry: [
      { lat: south, lon: west },
      { lat: south, lon: west + size },
      { lat: south + size, lon: west + size },
      { lat: south + size, lon: west },
      { lat: south, lon: west },
    ],
  });
  // A district in the city, and its larger share of the sea round an island.
  const source = createOverpassFeatureSource({
    boundarySource: {
      query: async () => [
        {
          type: 'relation',
          id: 28971,
          tags: { name: 'Hamburg-Mitte' },
          members: [box(8.1, 53.8, 0.4), box(9.8, 53.4, 0.2)],
        },
      ],
    },
  });
  const west = async (options) =>
    (await source.getAreaGeometry(3600028971, options))[0].coordinates[0].lon;
  assert.equal(await west({ near: { lat: 53.5, lon: 9.9 } }), 9.8);
  // Without a place, or with one in neither part, the largest.
  assert.equal(await west(), 8.1);
  assert.equal(await west({ near: { lat: 50, lon: 9 } }), 8.1);
});
