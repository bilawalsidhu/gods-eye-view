import test from 'node:test';
import assert from 'node:assert/strict';
import {
  libraryEntryIdOf,
  libraryLayerId,
  libraryUpstreamUrl,
  parseLibraryIdList,
  validateLibraryCatalog,
  validateLibraryManifest,
} from './manifest.js';

const dataset = (overrides = {}) => ({
  id: 'example-points',
  kind: 'dataset',
  family: 'infrastructure',
  title: 'Example points',
  provider: 'Example',
  description: 'Points from an example provider.',
  maintainer: 'github:someone',
  coverage: { global: true },
  source: {
    format: 'geojson',
    url: 'https://data.example.org/points.geojson',
    fetch: 'browser-direct',
  },
  licence: {
    name: 'CC BY 4.0',
    url: 'https://creativecommons.org/licenses/by/4.0/',
  },
  attribution: { text: 'Example contributors' },
  status: 'community',
  ...overrides,
});

test('a minimal dataset validates and gets its caps filled', () => {
  const { ok, errors, entry } = validateLibraryManifest(dataset());
  assert.deepEqual(errors, []);
  assert.equal(ok, true);
  assert.equal(entry.source.cacheSeconds, 3600);
  assert.equal(entry.source.maxFeatures, 10_000);
  assert.equal(entry.source.maxBytes, 16 * 1024 * 1024);
  assert.equal(entry.source.key, null);
  assert.equal(entry.licence.operatorOptIn, false);
  assert.ok(Object.isFrozen(entry.source));
});

test('unknown fields are errors, so a typo cannot drop a cap or a licence', () => {
  const result = validateLibraryManifest(
    dataset({ license: {}, source: { ...dataset().source, maxFeature: 5 } }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes('license is not a known field'));
  assert.ok(result.errors.includes('source.maxFeature is not a known field'));
});

test('upstream URLs must be https without credentials or fragments', () => {
  assert.ok(libraryUpstreamUrl('https://a.example.org/x?y=1'));
  assert.equal(libraryUpstreamUrl('http://a.example.org/x'), null);
  assert.equal(libraryUpstreamUrl('https://u:p@a.example.org/x'), null);
  assert.equal(libraryUpstreamUrl('https://a.example.org/x#f'), null);
  assert.equal(libraryUpstreamUrl('https://127.0.0.1/x'), null);
  assert.equal(libraryUpstreamUrl('https://localhost/x'), null);
  assert.ok(libraryUpstreamUrl('https://t.example.org/{z}/{x}/{y}.png'));
});

test('a keyed source must be proxied, so a key never reaches the browser', () => {
  const keyed = dataset({
    source: {
      ...dataset().source,
      key: { id: 'firms', in: 'query', name: 'MAP_KEY' },
    },
  });
  assert.ok(
    validateLibraryManifest(keyed).errors.includes(
      'a keyed source must use fetch: proxied',
    ),
  );
  keyed.source.fetch = 'proxied';
  assert.equal(validateLibraryManifest(keyed).ok, true);
});

test('tiles need a {z}/{x}/{y} template and a sane zoom range', () => {
  const tiles = {
    ...dataset(),
    kind: 'tiles',
    source: {
      format: 'xyz',
      url: 'https://t.example.org/{z}/{x}.png',
      fetch: 'browser-direct',
      minZoom: 9,
      maxZoom: 4,
    },
  };
  const { errors } = validateLibraryManifest(tiles);
  assert.ok(errors.includes('source.url must contain {y} or {reverseY}'));
  assert.ok(errors.includes('source.minZoom must not exceed source.maxZoom'));
});

test('a pack names its host switch and is always operator opt-in', () => {
  const pack = {
    ...dataset(),
    kind: 'pack',
    family: 'cameras',
    source: { format: 'host', url: 'https://cams.example.org/' },
    pack: { host: 'cctv', env: 'CCTV_EXAMPLE_ENABLED' },
  };
  assert.ok(
    validateLibraryManifest(pack).errors.includes(
      'a pack is switched by its host: licence.operatorOptIn: true',
    ),
  );
  pack.licence = { ...pack.licence, operatorOptIn: true };
  assert.equal(validateLibraryManifest(pack).ok, true);
  pack.pack = { host: 'radio', env: 'X' };
  assert.equal(validateLibraryManifest(pack).ok, false);
});

test('provider entries are refused with a clear reason until the kind ships', () => {
  assert.ok(
    validateLibraryManifest(dataset({ kind: 'provider' })).errors.includes(
      'provider entries are not supported by this build yet',
    ),
  );
});

test('coverage needs global, countries or a valid bbox', () => {
  assert.ok(
    validateLibraryManifest(dataset({ coverage: {} })).errors.includes(
      'coverage needs global, countries or bbox',
    ),
  );
  assert.equal(
    validateLibraryManifest(dataset({ coverage: { countries: ['us'] } })).ok,
    false,
  );
  assert.equal(
    validateLibraryManifest(dataset({ coverage: { bbox: [10, 0, 5, 1] } })).ok,
    false,
  );
});

test('catalog validation rejects duplicate ids', () => {
  const result = validateLibraryCatalog([dataset(), dataset()]);
  assert.equal(result.ok, false);
  assert.equal(result.entries.length, 1);
  assert.match(result.errors[0], /duplicate id/);
});

test('library layer ids are namespaced and reversible', () => {
  assert.equal(libraryLayerId('example-points'), 'lib-example-points');
  assert.equal(libraryEntryIdOf('lib-example-points'), 'example-points');
  assert.equal(libraryEntryIdOf('cctv'), null);
  assert.equal(libraryEntryIdOf('lib-X'), null);
});

test('operator id lists keep only well-formed ids', () => {
  assert.deepEqual(
    [...parseLibraryIdList(' a-b-c , ,BAD,x, cctv-nyc-dot ')],
    ['a-b-c', 'cctv-nyc-dot'],
  );
});

test('GeoParquet partitions must stay on the source host and be view-bounded', () => {
  const parquet = dataset({
    source: {
      format: 'geoparquet',
      url: 'https://bucket.example.org/set/',
      fetch: 'browser-direct',
      partitions: {
        listUrl: 'https://bucket.example.org?list-type=2&prefix=set/',
        keyBase: 'https://elsewhere.example.org/',
      },
    },
  });
  const { errors } = validateLibraryManifest(parquet);
  assert.ok(errors.some((error) => /partitions needs/.test(error)));
  assert.ok(
    errors.includes('a partitioned source must be view-bounded (source.view)'),
  );
});

test('colorBy needs valid colours and readable legend groups', () => {
  const coloured = dataset({
    display: { colorBy: { field: 'rating', colors: { A: '#008054' } } },
  });
  assert.equal(validateLibraryManifest(coloured).ok, true);
  coloured.display.colorBy.colors.B = 'green';
  assert.ok(
    validateLibraryManifest(coloured).errors.some((error) =>
      /colorBy needs a field/.test(error),
    ),
  );
});

test('a static legend needs labelled colours and cannot double a colorBy legend', () => {
  const tiles = {
    ...dataset(),
    kind: 'tiles',
    source: {
      format: 'xyz',
      url: 'https://t.example.org/{z}/{x}/{y}.png',
      fetch: 'browser-direct',
    },
    display: { legend: [{ label: '< 1', color: '#fff2d1' }] },
  };
  assert.equal(validateLibraryManifest(tiles).ok, true);
  tiles.display.legend.push({ label: '', color: 'red' });
  assert.ok(
    validateLibraryManifest(tiles).errors.some((error) =>
      /display.legend/.test(error),
    ),
  );
});

test('aerial tiles may be bounded, kept on top and hide a no-data fill', () => {
  const tiles = {
    ...dataset(),
    kind: 'tiles',
    coverage: { countries: ['NL'], bbox: [3.2, 50.7, 7.3, 53.6] },
    source: {
      format: 'xyz',
      url: 'https://t.example.org/{z}/{x}/{y}.jpeg',
      fetch: 'browser-direct',
      bounded: true,
    },
    display: { aerial: true, noDataColor: '#ffffff' },
  };
  assert.deepEqual(validateLibraryManifest(tiles).errors, []);
  const broken = {
    ...tiles,
    coverage: { global: true },
    display: { aerial: 'yes', noDataColor: 'white' },
  };
  const { errors } = validateLibraryManifest(broken);
  assert.ok(errors.includes('source.bounded needs coverage.bbox'));
  assert.ok(errors.includes('display.aerial is a boolean for tiles'));
  assert.ok(errors.includes('display.noDataColor must be #rrggbb'));
  const points = dataset({ display: { aerial: true, noDataColor: '#ffffff' } });
  const pointErrors = validateLibraryManifest(points).errors;
  assert.ok(pointErrors.includes('display.aerial is a boolean for tiles'));
  assert.ok(pointErrors.includes('display.noDataColor applies to tiles only'));
});

test('source.match filters json, csv and GeoJSON records by property values', () => {
  const matched = (match, source = {}) =>
    validateLibraryManifest(
      dataset({ source: { ...dataset().source, ...source, match } }),
    );
  assert.deepEqual(
    matched({ operational: 1, mode: 'FM', open: true }).errors,
    [],
  );
  assert.deepEqual(
    matched(
      { status: 'open' },
      { format: 'json', url: 'https://a.example.org/x.json' },
    ).errors,
    [],
  );
  const message =
    'source.match needs 1–4 property → string, number or boolean values';
  assert.ok(matched({}).errors.includes(message));
  assert.ok(matched([]).errors.includes(message));
  assert.ok(matched({ a: 1, b: 2, c: 3, d: 4, e: 5 }).errors.includes(message));
  assert.ok(matched({ a: { nested: 1 } }).errors.includes(message));
  assert.ok(matched({ a: null }).errors.includes(message));
  assert.ok(matched({ a: Number.NaN }).errors.includes(message));
  assert.ok(matched({ 'bad field': 1 }).errors.includes(message));
  // ArcGIS filters upstream with query.where; GeoParquet is read by footer.
  assert.ok(
    matched(
      { a: 1 },
      {
        format: 'arcgis',
        url: 'https://a.example.org/arcgis/rest/services/x/FeatureServer/0',
      },
    ).errors.includes('source.match applies to geojson, geojsonl, csv, json'),
  );
});

test('source.clipToCoverage needs a coverage bbox and is for whole datasets', () => {
  const clipped = (coverage, source = {}) =>
    validateLibraryManifest(
      dataset({
        coverage,
        source: { ...dataset().source, clipToCoverage: true, ...source },
      }),
    );
  const bbox = { countries: ['US'], bbox: [-125, 32, -114, 42] };
  assert.deepEqual(clipped(bbox).errors, []);
  assert.deepEqual(
    clipped({ global: true }, { clipToCoverage: false }).errors,
    [],
  );
  assert.ok(
    clipped({ global: true }).errors.includes(
      'source.clipToCoverage needs coverage.bbox',
    ),
  );
  assert.ok(
    clipped(bbox, { clipToCoverage: 'yes' }).errors.includes(
      'source.clipToCoverage is a boolean for datasets',
    ),
  );
  const viewBounded = clipped(bbox, {
    format: 'arcgis',
    url: 'https://a.example.org/arcgis/rest/services/x/FeatureServer/0',
    view: { maxAltitudeM: 20000 },
  });
  assert.ok(
    viewBounded.errors.includes(
      'source.clipToCoverage and source.view: a view-bounded source loads only what is in view',
    ),
  );
  const arcgis = clipped(bbox, {
    format: 'arcgis',
    url: 'https://a.example.org/arcgis/rest/services/x/FeatureServer/0',
  });
  assert.ok(
    arcgis.errors.includes(
      'source.clipToCoverage applies to geojson, geojsonl, csv, json',
    ),
  );
  const geoparquet = clipped(bbox, {
    format: 'geoparquet',
    url: 'https://a.example.org/x.parquet',
  });
  assert.ok(
    geoparquet.errors.includes(
      'source.clipToCoverage applies to geojson, geojsonl, csv, json',
    ),
  );
  const tiles = validateLibraryManifest({
    ...dataset(),
    kind: 'tiles',
    family: 'imagery',
    coverage: bbox,
    source: {
      format: 'xyz',
      url: 'https://t.example.org/{z}/{x}/{y}.png',
      fetch: 'browser-direct',
      clipToCoverage: true,
    },
  });
  assert.ok(
    tiles.errors.includes('source.clipToCoverage is a boolean for datasets'),
  );
});

test('display.formats scales numeric fields the card shows', () => {
  const formatted = (formats, display = {}) =>
    validateLibraryManifest(
      dataset({
        display: {
          label: 'callsign',
          fields: ['frequency', 'offset'],
          formats,
          ...display,
        },
      }),
    );
  assert.deepEqual(
    formatted({
      frequency: { scale: 0.000001, decimals: 4, suffix: ' MHz' },
      offset: { scale: 0.000001, signed: true, suffix: ' MHz' },
    }).errors,
    [],
  );
  assert.deepEqual(formatted({ callsign: { suffix: '!' } }).errors, []);
  // A label named `name` is written back to `name`; formatting it would
  // scale the value again when the browser presents the proxied feature.
  assert.ok(
    formatted({ name: { scale: 0.001 } }, { label: 'name' }).errors.includes(
      'display.formats cannot format name: the label is written there, so it would be formatted twice',
    ),
  );
  const message =
    'display.formats maps up to five fields to { scale, decimals (0–6), suffix, signed }';
  assert.ok(formatted({}).errors.includes(message));
  assert.ok(formatted({ frequency: {} }).errors.includes(message));
  assert.ok(formatted({ frequency: { scale: 0 } }).errors.includes(message));
  assert.ok(formatted({ frequency: { decimals: 7 } }).errors.includes(message));
  assert.ok(
    formatted({ frequency: { decimals: 1.5 } }).errors.includes(message),
  );
  assert.ok(
    formatted({
      frequency: { suffix: ' far too long a suffix' },
    }).errors.includes(message),
  );
  assert.ok(
    formatted({ frequency: { signed: 'yes' } }).errors.includes(message),
  );
  assert.ok(formatted({ frequency: { unit: 'MHz' } }).errors.includes(message));
  assert.ok(
    formatted({ power: { suffix: ' W' } }).errors.includes(
      'display.formats.power is neither display.label nor in display.fields',
    ),
  );
  const tiles = validateLibraryManifest({
    ...dataset(),
    kind: 'tiles',
    family: 'imagery',
    source: {
      format: 'xyz',
      url: 'https://t.example.org/{z}/{x}/{y}.png',
      fetch: 'browser-direct',
    },
    display: { formats: { value: { suffix: ' m' } } },
  });
  assert.ok(tiles.errors.includes('display.formats applies to datasets'));
});
