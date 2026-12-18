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

test('source.csv names a CSV delimiter and decimal mark', () => {
  const csv = (settings, format = 'csv') =>
    validateLibraryManifest(
      dataset({
        source: {
          format,
          url: 'https://data.example.org/points.csv',
          fetch: 'proxied',
          csv: settings,
        },
      }),
    );
  const ok = csv({ delimiter: ';', decimal: ',' });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.entry.source.csv, { delimiter: ';', decimal: ',' });
  assert.deepEqual(csv({ decimal: '.' }).errors, []);
  for (const bad of [
    { delimiter: ':' },
    { delimiter: '\t' },
    { delimiter: '|' },
    { decimal: ';' },
    { delimiter: ',', decimal: ',' },
    { delimiter: ';', separator: ';' },
    'semicolon',
  ])
    assert.deepEqual(
      csv(bad).errors,
      [
        'source.csv takes a delimiter (, ;) and a decimal mark (. ,) that differ',
      ],
      JSON.stringify(bad),
    );
  assert.deepEqual(csv({ delimiter: ';' }, 'geojson').errors, [
    'source.csv applies to csv only',
  ]);
});

test('field names may use any script, but not spaces or markup', () => {
  const named = (label) =>
    validateLibraryManifest(dataset({ display: { label } })).errors;
  assert.deepEqual(named('ubicación'), []);
  assert.deepEqual(named('название'), []);
  // Vowel signs are combining marks; so is a decomposed (NFD) accent.
  assert.deepEqual(named('स्थान'), []);
  assert.deepEqual(named('ที่ตั้ง'), []);
  assert.deepEqual(named('ubicación'.normalize('NFD')), []);
  for (const bad of ['tipo de cámara', '<b>', '1st', '', '\u0301a'])
    assert.ok(named(bad).length, bad);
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

const RAMP = [
  { value: 3, color: '#2bd94f', opacity: 0.15, label: 'Low' },
  { value: 50, color: '#f2e94e', opacity: 0.6 },
  { value: 90, color: '#e8453c', opacity: 0.8, label: 'High' },
];
const grid = (source = {}, display = {}) =>
  dataset({
    source: {
      format: 'grid',
      url: 'https://data.example.org/grid.json',
      fetch: 'browser-direct',
      records: 'coordinates',
      ...source,
    },
    display: { threshold: 3, ramp: RAMP, opacity: 0.9, ...display },
  });

test('a grid validates with a threshold and a ramp, capped by cells', () => {
  const { errors, entry } = validateLibraryManifest(
    grid({ cellDegrees: 1, maxCells: 100_000, cacheSeconds: 600 }),
  );
  assert.deepEqual(errors, []);
  assert.equal(entry.source.maxCells, 100_000);
  assert.equal(entry.source.maxFeatures, undefined);
  const plain = validateLibraryManifest(grid());
  assert.deepEqual(plain.errors, []);
  assert.equal(plain.entry.source.maxCells, 262_144);
  assert.equal(plain.entry.source.maxFeatures, undefined);
  assert.equal(
    validateLibraryManifest(grid({ fetch: 'proxied', records: undefined })).ok,
    true,
  );
});

test('a grid refuses the source fields of feature formats', () => {
  const { errors } = validateLibraryManifest(
    grid({
      columns: { lat: 'lat', lon: 'lon' },
      view: { maxAltitudeM: 500_000 },
      partitions: {
        listUrl: 'https://data.example.org?list-type=2',
        keyBase: 'https://data.example.org/',
      },
      query: { where: '1=1' },
      maxFeatures: 100,
      maxPages: 2,
    }),
  );
  for (const error of [
    'source.columns needs lat and lon column names (csv or json only)',
    'source.view needs format arcgis or geoparquet and fetch browser-direct',
    'source.partitions needs an S3 listUrl and keyBase on the source host (geoparquet only)',
    'a grid takes no source.query',
    'a grid takes no source.maxFeatures (use source.maxCells)',
    'source.maxPages applies to arcgis only',
  ])
    assert.ok(errors.includes(error), error);
});

test('a grid refuses the display fields of features and tiles', () => {
  const { errors } = validateLibraryManifest({
    ...grid(
      {},
      {
        color: '#ffffff',
        label: 'name',
        fields: ['name'],
        rank: 'size',
        colorBy: { field: 'kind', colors: { a: '#008054' } },
        legend: [{ label: 'Low', color: '#2bd94f' }],
        outline: 'bbox',
        aerial: true,
        noDataColor: '#ffffff',
      },
    ),
    coverage: { bbox: [-10, 50, 10, 70] },
  });
  for (const error of [
    'a grid takes no display.color',
    'a grid takes no display.label',
    'a grid takes no display.fields',
    'a grid takes no display.rank',
    'a grid takes no display.colorBy',
    'display.legend and a grid: the grid legend is built from display.ramp',
    'display.outline applies to tiles only',
    'display.aerial is a boolean for tiles',
    'display.noDataColor applies to tiles only',
  ])
    assert.ok(errors.includes(error), error);
});

test('a grid needs a sane cell size, cell cap, threshold and ramp', () => {
  const errorsOf = (entry) => validateLibraryManifest(entry).errors;
  for (const cellDegrees of [0.01, 0, 10.5, '1'])
    assert.ok(
      errorsOf(grid({ cellDegrees })).includes(
        'source.cellDegrees must be in (0.01, 10]',
      ),
      String(cellDegrees),
    );
  assert.deepEqual(errorsOf(grid({ cellDegrees: 10 })), []);
  assert.deepEqual(errorsOf(grid({ cellDegrees: 0.25 })), []);
  for (const maxCells of [0, 1_048_577, 2.5])
    assert.ok(
      errorsOf(grid({ maxCells })).includes(
        'source.maxCells must be a whole number from 1 to 1048576',
      ),
      String(maxCells),
    );
  assert.deepEqual(errorsOf(grid({ maxCells: 1_048_576 })), []);
  assert.deepEqual(errorsOf(grid({ maxCells: 1 })), []);
  const ramp =
    'a grid needs display.ramp: 2–16 { value, color: #rrggbb, opacity (0, 1], label } stops';
  const bare = errorsOf({ ...grid(), display: undefined });
  assert.ok(bare.includes('a grid needs display.threshold, a number'));
  assert.ok(bare.includes(ramp));
  assert.ok(
    errorsOf(grid({}, { threshold: '3' })).includes(
      'a grid needs display.threshold, a number',
    ),
  );
  const stop = (value, extra = {}) => ({ value, color: '#2bd94f', ...extra });
  for (const bad of [
    [stop(1)],
    Array.from({ length: 17 }, (_, i) => stop(i)),
    [stop(1), stop(2, { color: 'green' })],
    [stop(1), stop(2, { opacity: 1.5 })],
    // A stop at opacity 0 would draw a counted cell clear.
    [stop(0, { opacity: 0 }), stop(1)],
    [stop(1), stop(2, { label: 'x'.repeat(41) })],
    [stop(1), stop(2, { size: 3 })],
    [stop(1), stop(Infinity)],
    'ramp',
  ])
    assert.ok(errorsOf(grid({}, { ramp: bad })).includes(ramp));
  for (const unordered of [
    [stop(5), stop(1)],
    [stop(1), stop(1)],
  ])
    assert.ok(
      errorsOf(grid({}, { ramp: unordered })).includes(
        'display.ramp values must ascend',
      ),
    );
  assert.deepEqual(
    errorsOf(grid({}, { ramp: [stop(0, { opacity: 0.05 }), stop(1)] })),
    [],
  );
});

test('grid fields are refused on every other format and kind', () => {
  const json = dataset({
    source: {
      format: 'json',
      url: 'https://data.example.org/points.json',
      fetch: 'browser-direct',
      records: 'items',
      cellDegrees: 1,
      maxCells: 10,
    },
    display: { threshold: 3, ramp: RAMP },
  });
  const { errors } = validateLibraryManifest(json);
  assert.ok(errors.includes('source.cellDegrees applies to grid only'));
  assert.ok(errors.includes('source.maxCells applies to grid only'));
  assert.ok(errors.includes('display.threshold applies to grid only'));
  assert.ok(errors.includes('display.ramp applies to grid only'));
  assert.ok(!errors.some((error) => /records/.test(error)));
  const geojson = dataset({
    source: { ...dataset().source, records: 'items' },
  });
  assert.ok(
    validateLibraryManifest(geojson).errors.includes(
      'source.records applies to json and grid only',
    ),
  );
  const tiles = {
    ...dataset(),
    kind: 'tiles',
    source: {
      format: 'xyz',
      url: 'https://t.example.org/{z}/{x}/{y}.png',
      fetch: 'browser-direct',
      maxCells: 10,
    },
    display: { ramp: RAMP },
  };
  const tileErrors = validateLibraryManifest(tiles).errors;
  assert.ok(tileErrors.includes('source.maxCells applies to grid only'));
  assert.ok(tileErrors.includes('display.ramp applies to grid only'));
});
