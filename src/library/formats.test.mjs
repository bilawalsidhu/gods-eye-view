import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  arcgisPageUrl,
  boundLibraryFeatures,
  checkLibraryGrid,
  loadLibraryDataset,
  parseCsvRows,
  parseLibraryBody,
  presentLibraryProperties,
  probeLibraryGrid,
  validLibraryGeometry,
  wrapGridLongitude,
} from './formats.js';
import { LIBRARY_ENTRIES } from './catalog.js';
import { validateLibraryManifest } from './manifest.js';

const point = (lon, lat, properties = {}) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lon, lat] },
  properties,
});

function entry(source, display = {}) {
  const {
    ok,
    errors,
    entry: value,
  } = validateLibraryManifest({
    id: 'fixture-entry',
    kind: 'dataset',
    family: 'events',
    title: 'Fixture',
    provider: 'Fixture',
    description: 'Fixture dataset.',
    maintainer: 'test',
    coverage: { global: true },
    source: { fetch: 'proxied', url: 'https://data.example.org/x', ...source },
    display,
    licence: { name: 'Public domain', url: 'https://example.org/licence' },
    attribution: { text: 'Fixture' },
    status: 'community',
  });
  assert.deepEqual(errors, []);
  assert.ok(ok);
  return value;
}

test('only real, in-range geometries survive', () => {
  assert.ok(validLibraryGeometry({ type: 'Point', coordinates: [1, 2] }));
  assert.equal(
    validLibraryGeometry({ type: 'Point', coordinates: [181, 2] }),
    false,
  );
  assert.equal(
    validLibraryGeometry({ type: 'Point', coordinates: [NaN, 2] }),
    false,
  );
  assert.equal(
    validLibraryGeometry({ type: 'GeometryCollection', geometries: [] }),
    false,
  );
  assert.ok(
    validLibraryGeometry({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      ],
    }),
  );
  assert.equal(
    validLibraryGeometry({ type: 'Polygon', coordinates: [[]] }),
    false,
  );
});

test('features are capped and counted, never silently passed whole', () => {
  const candidates = [point(0, 0), point(500, 0), point(1, 1), point(2, 2)];
  const result = boundLibraryFeatures(candidates, { maxFeatures: 2 });
  assert.equal(result.features.length, 2);
  assert.equal(result.dropped, 1);
  assert.equal(result.truncated, true);
});

test('the manifest label and fields become the card copy; values stay as sent', () => {
  const properties = presentLibraryProperties(
    {
      Plant_Name: '  Grand   Coulee ',
      PrimSource: 'hydroelectric',
      Total_MW: 6809,
      nested: { a: 1 },
    },
    { label: 'Plant_Name', fields: ['PrimSource', 'Total_MW', 'nested'] },
  );
  assert.equal(properties.name, 'Grand Coulee');
  assert.deepEqual(properties.__gevDetails, [
    'PrimSource: hydroelectric',
    'Total_MW: 6809',
  ]);
  assert.equal(properties.Plant_Name, '  Grand   Coulee ');
});

test('CSV parsing follows RFC 4180 and finds lat/lon columns', () => {
  assert.deepEqual(parseCsvRows('a,b\r\n"x, y","he said ""hi"""\n\n'), [
    ['a', 'b'],
    ['x, y', 'he said "hi"'],
  ]);
  const { candidates } = parseLibraryBody(
    'csv',
    '﻿name,Latitude,Longitude\n"Pier, 39",37.8087,-122.4098\n',
  );
  assert.deepEqual(candidates[0].geometry.coordinates, [-122.4098, 37.8087]);
  assert.deepEqual(candidates[0].properties, { name: 'Pier, 39' });
  assert.throws(
    () => parseLibraryBody('csv', 'name,value\na,1'),
    /latitude\/longitude/,
  );
  assert.throws(() => parseCsvRows('"open'), /unterminated/);
});

test('explicit CSV columns win over the guessed ones', () => {
  const { candidates } = parseLibraryBody(
    'csv',
    'y,x,lat_wgs,lon_wgs\n1,2,10,20\n',
    {
      columns: { lat: 'lat_wgs', lon: 'lon_wgs' },
    },
  );
  assert.deepEqual(candidates[0].geometry.coordinates, [20, 10]);
});

test('CSV with semicolon fields and decimal commas (source.csv)', () => {
  assert.deepEqual(parseCsvRows('a;b\n"x; y";2\n', { delimiter: ';' }), [
    ['a', 'b'],
    ['x; y', '2'],
  ]);
  const { candidates } = parseLibraryBody(
    'csv',
    '﻿tipo;ubicación;latitud;longitud\r\nCinemómetro;AU. 25 DE MAYO - KM 8.4;-34,622780;-58,379774\r\n',
    {
      columns: { lat: 'latitud', lon: 'longitud' },
      csv: { delimiter: ';', decimal: ',' },
    },
  );
  assert.deepEqual(candidates[0].geometry.coordinates, [-58.379774, -34.62278]);
  assert.deepEqual(candidates[0].properties, {
    tipo: 'Cinemómetro',
    ubicación: 'AU. 25 DE MAYO - KM 8.4',
  });
});

test('a coordinate that is not a whole number is never truncated', () => {
  // Without `decimal: ","`, "-34,62" used to read as -34: kilometres off.
  const { candidates } = parseLibraryBody(
    'csv',
    'latitud;longitud\n-34,62;-58,37\n',
    {
      columns: { lat: 'latitud', lon: 'longitud' },
      csv: { delimiter: ';' },
    },
  );
  assert.ok(
    candidates[0].geometry.coordinates.every((value) => Number.isNaN(value)),
  );
  // An empty cell is missing, not 0 (the Gulf of Guinea).
  const empty = parseLibraryBody('csv', 'name,lat,lon\na,,\n').candidates;
  assert.ok(
    empty[0].geometry.coordinates.every((value) => Number.isNaN(value)),
  );
  assert.equal(
    boundLibraryFeatures([...candidates, ...empty, point(1, 2)], {
      maxFeatures: 10,
    }).features.length,
    1,
  );
});

test('GeoJSON Lines and malformed bodies', () => {
  const { candidates } = parseLibraryBody(
    'geojsonl',
    `${JSON.stringify(point(1, 2))}\n\n${JSON.stringify(point(3, 4))}\n`,
  );
  assert.equal(candidates.length, 2);
  assert.throws(() => parseLibraryBody('geojson', '<html>'), /not JSON/);
  assert.throws(
    () => parseLibraryBody('geojson', '{"a":1}'),
    /FeatureCollection/,
  );
  assert.throws(
    () => parseLibraryBody('arcgis', '{"error":{"code":499}}'),
    /ArcGIS service returned an error/,
  );
});

test('ArcGIS pages are WGS84 GeoJSON with the manifest query', () => {
  const url = new URL(
    arcgisPageUrl(
      'https://s.example.org/FeatureServer/0/',
      { where: 'MW >= 100', f: 'json' },
      2000,
    ),
  );
  assert.equal(url.pathname, '/FeatureServer/0/query');
  assert.equal(url.searchParams.get('where'), 'MW >= 100');
  assert.equal(url.searchParams.get('f'), 'geojson');
  assert.equal(url.searchParams.get('outSR'), '4326');
  assert.equal(url.searchParams.get('resultOffset'), '2000');
});

test('ArcGIS paging follows exceededTransferLimit up to maxPages', async () => {
  const value = entry({
    format: 'arcgis',
    url: 'https://s.example.org/FeatureServer/0',
    maxPages: 2,
  });
  const offsets = [];
  const collection = await loadLibraryDataset(value, async (url) => {
    offsets.push(new URL(url).searchParams.get('resultOffset'));
    return JSON.stringify({
      type: 'FeatureCollection',
      properties: { exceededTransferLimit: true },
      features: [point(offsets.length, 0)],
    });
  });
  assert.deepEqual(offsets, ['0', '1']);
  assert.equal(collection.features.length, 2);
  assert.equal(collection.truncated, true);
});

test('ArcGIS stopping at maxFeatures with more upstream reads as truncated', async () => {
  const value = entry({
    format: 'arcgis',
    url: 'https://s.example.org/FeatureServer/0',
    maxFeatures: 3,
    maxPages: 5,
  });
  let pages = 0;
  const collection = await loadLibraryDataset(value, async () => {
    pages += 1;
    return JSON.stringify({
      type: 'FeatureCollection',
      properties: { exceededTransferLimit: true },
      features: [point(1, 0), point(2, 0), point(3, 0)],
    });
  });
  assert.equal(pages, 1);
  assert.equal(collection.features.length, 3);
  assert.equal(collection.truncated, true);
});

test('a plain dataset request carries the manifest query once', async () => {
  const value = entry({
    format: 'geojson',
    url: 'https://data.example.org/x?keep=1',
    query: { status: 'open' },
  });
  let requested;
  const collection = await loadLibraryDataset(value, async (url) => {
    requested = new URL(url);
    return JSON.stringify({
      type: 'FeatureCollection',
      features: [point(1, 1, { title: 'Storm' })],
    });
  });
  assert.equal(requested.searchParams.get('keep'), '1');
  assert.equal(requested.searchParams.get('status'), 'open');
  assert.equal(collection.features[0].properties.name, 'Storm');
  assert.equal(collection.truncated, false);
});

test('a manifest rank keeps the most important features and scores them for the map', () => {
  const candidates = [
    point(0, 0, { Plant_Name: 'small', Total_MW: '120' }),
    point(1, 1, { Plant_Name: 'none' }),
    point(2, 2, { Plant_Name: 'huge', Total_MW: 6809 }),
    point(3, 3, { Plant_Name: 'mid', Total_MW: 900 }),
  ];
  const { features, truncated } = boundLibraryFeatures(candidates, {
    maxFeatures: 3,
    display: { label: 'Plant_Name', rank: { field: 'Total_MW' } },
  });
  assert.equal(truncated, true);
  assert.deepEqual(
    features.map(({ properties }) => [properties.name, properties.__gevRank]),
    [
      ['huge', 600],
      ['mid', 300],
      ['small', 0],
    ],
  );
  const dated = boundLibraryFeatures(
    [
      point(0, 0, { date: '2026-10-01T00:00:00Z' }),
      point(0, 0, { date: '2026-10-20T00:00:00Z' }),
    ],
    { maxFeatures: 5, display: { rank: { field: 'date', order: 'desc' } } },
  );
  assert.deepEqual(
    dated.features.map(({ properties }) => properties.date),
    ['2026-10-20T00:00:00Z', '2026-10-01T00:00:00Z'],
  );
});

test('a JSON record list becomes points from named or guessed lat/lon fields', () => {
  const body = JSON.stringify({
    count: 3,
    stations: [
      { id: '1611400', name: 'Nawiliwili', lat: 21.9544, lng: -159.3561 },
      { id: 'x', name: 'Bad', lat: 'n/a', lng: 1 },
      'not a record',
    ],
  });
  const { candidates } = parseLibraryBody('json', body, {
    records: 'stations',
    columns: { lat: 'lat', lon: 'lng' },
  });
  assert.deepEqual(candidates[0].geometry.coordinates, [-159.3561, 21.9544]);
  assert.deepEqual(candidates[0].properties, {
    id: '1611400',
    name: 'Nawiliwili',
  });
  const bounded = boundLibraryFeatures(candidates, { maxFeatures: 10 });
  assert.equal(bounded.features.length, 1);
  assert.equal(bounded.dropped, 2);
  // Without columns, lat/latitude and lon/lng/longitude are found by name.
  const guessed = parseLibraryBody(
    'json',
    JSON.stringify([{ Latitude: '10', Longitude: '20', name: 'A' }]),
  );
  assert.deepEqual(guessed.candidates[0].geometry.coordinates, [20, 10]);
  assert.throws(
    () => parseLibraryBody('json', '{"items":[]}', { records: 'stations' }),
    /no record list/,
  );
});

test('a colorBy field, nested or not, becomes the flat colour key', () => {
  const properties = presentLibraryProperties(
    { categories: [{ title: 'Wildfires' }], title: 'Fire' },
    {
      colorBy: {
        field: 'categories.0.title',
        colors: { Wildfires: '#c98500' },
      },
    },
  );
  assert.equal(properties.__gevColorKey, 'Wildfires');
});

const RAMP = [
  { value: 3, color: '#2bd94f', opacity: 0.15, label: 'Low' },
  { value: 90, color: '#e8453c', opacity: 0.8, label: 'High' },
];
const gridEntry = (source = {}, display = {}) =>
  entry(
    { format: 'grid', ...source },
    { threshold: 3, ramp: RAMP, ...display },
  );
const readGrid = (records, source = {}, display = {}) => {
  const value = gridEntry(source, display);
  return parseLibraryBody(
    'grid',
    JSON.stringify(records),
    value.source,
    value.display,
  );
};
const OVATION = readFileSync(
  new URL('../data/fixtures/swpc-ovation-excerpt.json', import.meta.url),
  'utf8',
);

test('a grid reads [lon, lat, value] records into rows from the north', () => {
  const grid = readGrid([
    [0, 10, 1],
    [1, 10, 2],
    [0, 11, 3],
    [1, 11, 4],
  ]);
  assert.deepEqual(
    { ...grid, values: [...grid.values] },
    {
      type: 'grid',
      west: -0.5,
      south: 9.5,
      east: 1.5,
      north: 11.5,
      width: 2,
      height: 2,
      cellDegrees: [1, 1],
      values: [3, 4, 1, 2],
      cells: 4,
      above: 2,
      skipped: 0,
    },
  );
});

test('grid longitudes 0–359 wrap into [−180, 180)', () => {
  assert.equal(wrapGridLongitude(359), -1);
  assert.equal(wrapGridLongitude(180), -180);
  assert.equal(wrapGridLongitude(-180), -180);
  assert.equal(wrapGridLongitude(179.5), 179.5);
  assert.equal(wrapGridLongitude(360), 0);
  assert.equal(wrapGridLongitude(-181), 179);
  // Either side of the prime meridian, published on 0–359: one block.
  const grid = readGrid(
    [
      [358, 0, 5],
      [359, 0, 6],
      [0, 0, 7],
      [1, 0, 8],
    ],
    { cellDegrees: 1 },
  );
  assert.equal(grid.west, -2.5);
  assert.equal(grid.east, 1.5);
  assert.deepEqual(grid.values, [5, 6, 7, 8]);
});

test('records that are not lattice cells are skipped and counted', () => {
  const grid = readGrid(
    [
      [0, 0, 4],
      [1, 0, 5],
      [0, 91, 1],
      [0, -90.5, 1],
      [0, 0],
      [0, 0, null],
      ['1', 0, 3],
      { lon: 0, lat: 0, value: 3 },
      null,
      // Half a cell off a 1° lattice.
      [0.5, 0, 9],
    ],
    { cellDegrees: 1 },
  );
  assert.equal(grid.cells, 2);
  assert.equal(grid.skipped, 8);
  assert.deepEqual(grid.values, [4, 5]);
});

test('records off the lattice most records share are skipped, not followed', () => {
  // Every record but the westmost sits on whole degrees.
  const grid = readGrid(
    [
      [-0.5, 0, 9],
      [0, 0, 1],
      [1, 0, 2],
      [2, 0, 3],
      [3, 0, 4],
    ],
    { cellDegrees: 1 },
  );
  assert.equal(grid.west, -0.5);
  assert.equal(grid.east, 3.5);
  assert.deepEqual(grid.values, [1, 2, 3, 4]);
  assert.equal(grid.skipped, 1);
  // Inferred, the cell size is the gap most records keep, not a stray's.
  const field = [];
  for (let lon = 0; lon < 10; lon++)
    for (let lat = 0; lat < 5; lat++) field.push([lon, lat, 5]);
  const inferred = readGrid([...field, [0.5, 2, 5]]);
  assert.deepEqual(inferred.cellDegrees, [1, 1]);
  assert.equal(inferred.cells, 50);
  assert.equal(inferred.skipped, 1);
  // An inferred lattice fewer than half the records sit on is not theirs.
  const scattered = [];
  for (const lon of [0, 1, 2, 3.45, 5.7, 9.6, 14.35])
    scattered.push([lon, 0, 5], [lon, 1, 5]);
  assert.throws(
    () => readGrid(scattered),
    /only 6 of 14 grid records sit on one lattice \(set source\.cellDegrees\)/,
  );
  assert.equal(readGrid(scattered, { cellDegrees: 1 }).skipped, 8);
});

test('a record nearest a lattice node beyond the globe is skipped, as a proxied copy is checked', () => {
  // Rows centred on x.2°: a record at 90° is nearest the node at 90.2°.
  const polar = readGrid(
    [
      [0, 88.2, 5],
      [1, 88.2, 5],
      [0, 89.2, 5],
      [1, 89.2, 5],
      [0, 90, 5],
    ],
    { cellDegrees: 1 },
  );
  assert.equal(polar.cells, 4);
  assert.equal(polar.skipped, 1);
  assert.ok(Math.abs(polar.north - 89.7) < 1e-9);
  // Columns centred on x.8°: 180° wraps to −180°, nearest −180.2°.
  const seam = readGrid(
    [
      [-179.2, 0, 5],
      [-178.2, 0, 5],
      [-179.2, 1, 5],
      [-178.2, 1, 5],
      [180, 0, 5],
    ],
    { cellDegrees: 1 },
  );
  assert.equal(seam.cells, 4);
  assert.equal(seam.skipped, 1);
  assert.ok(Math.abs(seam.west + 179.7) < 1e-9);
  // What a server sends from either, the page takes.
  const value = gridEntry({ cellDegrees: 1 });
  for (const grid of [polar, seam])
    assert.equal(
      checkLibraryGrid(JSON.parse(JSON.stringify(grid)), value).cells,
      4,
    );
});

test('a grid cell size is inferred per axis, or taken from the manifest', () => {
  const grid = readGrid([
    [0, 0, 3],
    [4, 0, 3],
    [2, 0.5, 3],
  ]);
  assert.deepEqual(grid.cellDegrees, [2, 0.5]);
  assert.equal(grid.width, 3);
  assert.equal(grid.height, 2);
  assert.deepEqual(grid.values, [NaN, 3, NaN, 3, NaN, 3]);
  // One column says nothing of the step across it.
  assert.throws(
    () =>
      readGrid([
        [5, 0, 3],
        [5, 1, 3],
      ]),
    /set source\.cellDegrees/,
  );
  const column = readGrid(
    [
      [5, 0, 3],
      [5, 1, 3],
    ],
    { cellDegrees: 1 },
  );
  assert.equal(column.width, 1);
  assert.equal(column.west, 4.5);
  assert.equal(column.east, 5.5);
  // Inferred, a cell size a manifest could not set is not the data's: two
  // meridians 100° apart are no 100° lattice.
  const meridians = [];
  for (const lon of [0, 100])
    for (let lat = 0; lat < 10; lat++) meridians.push([lon, lat, 5]);
  assert.throws(
    () => readGrid(meridians),
    /inferred grid cell size 100° × 1° is not in \(0\.01, 10\] \(set source\.cellDegrees\)/,
  );
  const coarse = readGrid([
    [0, 0, 3],
    [10, 0, 3],
    [0, 10, 3],
    [10, 10, 3],
  ]);
  assert.deepEqual(coarse.cellDegrees, [10, 10]);
  assert.equal(coarse.cells, 4);
});

test('a later record for a grid cell replaces an earlier one', () => {
  const grid = readGrid(
    [
      [0, 0, 1],
      [1, 0, 2],
      [0, 0, 7],
    ],
    { cellDegrees: 1 },
  );
  assert.deepEqual(grid.values, [7, 2]);
  assert.equal(grid.cells, 2);
  assert.equal(grid.above, 1);
});

test('too many grid cells, or too sparse a box, is refused rather than cut', () => {
  const row = Array.from({ length: 5 }, (_, i) => [i, 0, 3]);
  assert.throws(
    () => readGrid(row, { cellDegrees: 1, maxCells: 4 }),
    (error) =>
      error.name === 'LibraryFormatError' &&
      /more than 4 records/.test(error.message),
  );
  assert.equal(readGrid(row, { cellDegrees: 1, maxCells: 5 }).cells, 5);
  // 2 cells in an 11 × 11 box: more than 4 × maxCells.
  assert.throws(
    () =>
      readGrid(
        [
          [0, 0, 3],
          [10, 10, 3],
        ],
        { cellDegrees: 1, maxCells: 30 },
      ),
    /exceeds 4 × source\.maxCells/,
  );
  // Within the cap, two values in that box are still no field.
  assert.throws(
    () =>
      readGrid(
        [
          [0, 0, 3],
          [10, 10, 3],
        ],
        { cellDegrees: 1, maxCells: 100 },
      ),
    /too sparse: fewer than 1 in 4 of its 11 × 11 cells has a value/,
  );
  // Three scattered points read as a 0.02° lattice: refused, not drawn as
  // a 1,024 × 1,024 grid.
  assert.throws(
    () =>
      readGrid([
        [0, 0, 5],
        [0.02, 0.02, 5],
        [20.46, 20.46, 5],
      ]),
    /too sparse: fewer than 1 in 4 of its 1024 × 1024 cells/,
  );
});

test('a regional grid across or touching ±180 spans the world, measured by its narrowest box', () => {
  const block = (west, east) => {
    const records = [];
    for (let lon = west; lon <= east; lon++)
      for (let lat = 60; lat <= 62; lat++) records.push([lon, lat, 5]);
    return records;
  };
  // 170°–190° (190° is −170°): 21 columns round the antimeridian.
  const across = readGrid(block(170, 190), { cellDegrees: 1 });
  assert.equal(across.width, 360);
  assert.equal(across.west, -180.5);
  assert.equal(across.cells, 63);
  assert.equal(
    checkLibraryGrid(
      JSON.parse(JSON.stringify(across)),
      gridEntry({ cellDegrees: 1 }),
    ).cells,
    63,
  );
  // Touching 180°, which wraps to −180°: world-wide too.
  const touching = readGrid(block(100, 180), { cellDegrees: 1 });
  assert.equal(touching.width, 360);
  assert.equal(touching.cells, 243);
  // Either side of it with no value next to it: 160°–169° and 190°–199°
  // (−170° to −161°) are 40 columns round the antimeridian, not 340
  // across.
  const sides = readGrid([...block(160, 169), ...block(190, 199)], {
    cellDegrees: 1,
  });
  assert.equal(sides.width, 360);
  assert.equal(sides.west, -180.5);
  assert.equal(sides.cells, 60);
  const sent = JSON.parse(JSON.stringify(sides));
  assert.equal(checkLibraryGrid(sent, gridEntry({ cellDegrees: 1 })).cells, 60);
  // A copy sent as the 340 columns across is measured the same way.
  const across340 = {
    ...sent,
    west: -170.5,
    east: 169.5,
    width: 340,
    values: Array.from({ length: 3 }, () =>
      Array.from({ length: 340 }, (_, x) => (x < 10 || x >= 330 ? 5 : null)),
    ).flat(),
  };
  assert.equal(
    checkLibraryGrid(across340, gridEntry({ cellDegrees: 1 })).cells,
    60,
  );
  // Two small blocks half a world apart are no field.
  assert.throws(
    () => readGrid([...block(178, 182), ...block(0, 2)], { cellDegrees: 1 }),
    /too sparse/,
  );
  // Nor are two far apart that do not go round the antimeridian.
  assert.throws(
    () => readGrid([...block(0, 9), ...block(100, 109)], { cellDegrees: 1 }),
    /too sparse: fewer than 1 in 4 of its 110 × 3 cells/,
  );
});

test('the grid record list is the body itself or sits at source.records', () => {
  const records = [
    [0, 0, 3],
    [1, 1, 4],
  ];
  assert.equal(readGrid(records).cells, 2);
  assert.equal(
    readGrid({ data: { rows: records } }, { records: 'data.rows' }).cells,
    2,
  );
  assert.throws(
    () => readGrid({ data: {} }, { records: 'data.rows' }),
    /no record list at source\.records/,
  );
  assert.throws(() => readGrid({ rows: records }), /not a list/);
  assert.throws(() => readGrid([]), /no \[lon, lat, value\] records/);
  assert.throws(() => readGrid([[0, 95, 3]]), /no \[lon, lat, value\]/);
});

test('the OVATION excerpt reads as a 20 × 21 grid across the prime meridian', () => {
  const value = gridEntry({ records: 'coordinates', cellDegrees: 1 });
  const grid = parseLibraryBody('grid', OVATION, value.source, value.display);
  assert.equal(grid.cells, 420);
  assert.equal(grid.above, 270);
  assert.equal(grid.skipped, 0);
  assert.equal(grid.width, 20);
  assert.equal(grid.height, 21);
  assert.deepEqual(
    [grid.west, grid.south, grid.east, grid.north],
    [-10.5, 54.5, 9.5, 75.5],
  );
  const at = (lon, lat) =>
    grid.values[(75 - lat) * grid.width + (lon < 180 ? lon : lon - 360) + 10];
  for (const [lon, lat, aurora] of JSON.parse(OVATION).coordinates)
    assert.equal(at(lon, lat), aurora, `${lon}, ${lat}`);
  // Inferred from the records, the same lattice.
  const inferred = parseLibraryBody('grid', OVATION, {
    records: 'coordinates',
  });
  assert.deepEqual(inferred.cellDegrees, [1, 1]);
  assert.equal(inferred.cells, 420);
});

test('a grid probe passes only with cells at or above the threshold', () => {
  assert.deepEqual(
    probeLibraryGrid(OVATION, gridEntry({ records: 'coordinates' })),
    { ok: true, cells: 420, above: 270, skipped: 0 },
  );
  // The excerpt peaks at 19 %.
  assert.deepEqual(
    probeLibraryGrid(
      OVATION,
      gridEntry(
        { records: 'coordinates' },
        {
          threshold: 20,
          ramp: [
            { value: 20, color: '#2bd94f' },
            { value: 90, color: '#e8453c' },
          ],
        },
      ),
    ),
    { ok: false, cells: 420, above: 0, skipped: 0, error: 'empty' },
  );
  // Not a grid: not ok, and why, with no counts.
  assert.deepEqual(
    probeLibraryGrid(
      '{"coordinates": 5}',
      gridEntry({ records: 'coordinates' }),
    ),
    { ok: false, error: 'JSON has no record list at source.records' },
  );
});

test('a proxied grid is checked against the page manifest', () => {
  const value = gridEntry({ cellDegrees: 1, maxCells: 4 });
  const sent = JSON.parse(
    JSON.stringify(
      readGrid(
        [
          [0, 10, 1],
          [1, 10, 5],
          [0, 11, 3],
        ],
        { cellDegrees: 1, maxCells: 4 },
      ),
    ),
  );
  assert.deepEqual(sent.values, [3, null, 1, 5]);
  const grid = checkLibraryGrid(sent, value);
  assert.deepEqual(grid.values, [3, NaN, 1, 5]);
  assert.equal(grid.cells, 3);
  assert.equal(grid.above, 2);
  // Counts are made again under this page's threshold, not taken as sent.
  assert.equal(
    checkLibraryGrid({ ...sent, above: 99, cells: 99 }, value).above,
    2,
  );
  const refused = (change, pattern) =>
    assert.throws(
      () => checkLibraryGrid({ ...sent, ...change }, value),
      pattern,
    );
  refused({ type: 'FeatureCollection' }, /not a library grid/);
  refused({ width: 3 }, /not whole cells|not one per cell/);
  refused({ width: 1.5 }, /size is out of bounds/);
  refused({ width: 5, height: 4, east: 4.5, south: 7.5 }, /out of bounds/);
  refused({ cellDegrees: [2, 2] }, /not source\.cellDegrees/);
  refused({ cellDegrees: 'x' }, /must be numbers/);
  refused({ cellDegrees: [1e-300, 1e-300] }, /not source\.cellDegrees/);
  // Without source.cellDegrees, a cell size the parser would infer.
  const inferred = gridEntry({ maxCells: 4 });
  assert.equal(checkLibraryGrid(sent, inferred).cells, 3);
  for (const cellDegrees of [
    [1e-300, 1e-300],
    [0.01, 0.01],
    [12, 1],
    [1, 1e6],
  ])
    assert.throws(
      () => checkLibraryGrid({ ...sent, cellDegrees }, inferred),
      /cell size is out of bounds/,
      String(cellDegrees),
    );
  refused({ east: 3 }, /not whole cells/);
  refused({ west: 179.5, east: 181.5 }, /on the globe/);
  refused({ north: 91.5, south: 89.5 }, /on the globe/);
  refused({ values: [3, 'x', 1, 5] }, /numbers or null/);
  refused({ values: [3, 1, 5] }, /one per cell/);
  const wide = gridEntry({ cellDegrees: 1, maxCells: 2 });
  assert.throws(() => checkLibraryGrid(sent, wide), /more than 2 cells/);
  // A box mostly without values is no field, as the parser refuses it.
  refused(
    {
      west: -0.5,
      east: 4.5,
      south: 9.5,
      north: 10.5,
      width: 5,
      height: 1,
      values: [1, null, null, null, null],
    },
    /too sparse: fewer than 1 in 4 of its 5 × 1 cells/,
  );
});

test('a grid loads in one request and is never a feature list', async () => {
  const value = gridEntry({
    url: 'https://data.example.org/ovation.json',
    records: 'coordinates',
  });
  const requested = [];
  const grid = await loadLibraryDataset(value, async (url, budget) => {
    requested.push([url, budget.remainingBytes]);
    return OVATION;
  });
  assert.deepEqual(requested, [
    ['https://data.example.org/ovation.json', value.source.maxBytes],
  ]);
  assert.equal(grid.type, 'grid');
  assert.equal(grid.features, undefined);
  assert.equal(grid.above, 270);
});

test('SPC Day 1 catalog entry presents ranked NOAA polygon risk categories', async () => {
  const spc = LIBRARY_ENTRIES.find(
    ({ id }) => id === 'spc-day1-convective-outlook',
  );
  assert.ok(spc, 'SPC Day 1 entry must be registered in the catalog');

  // LABEL, DN and LABEL2 as SPC's outlook GeoJSON publishes them.
  const categories = [
    ['TSTM', 2, 'General Thunderstorms Risk'],
    ['MRGL', 3, 'Marginal Risk'],
    ['SLGT', 4, 'Slight Risk'],
    ['ENH', 5, 'Enhanced Risk'],
    ['MDT', 6, 'Moderate Risk'],
    ['HIGH', 8, 'High Risk'],
  ];
  const valid = '2026-11-14T12:00:00Z';
  const expires = '2026-11-15T12:00:00Z';
  const upstream = {
    type: 'FeatureCollection',
    features: categories.map(([key, dn, label], index) => ({
      type: 'Feature',
      properties: {
        LABEL: key,
        LABEL2: label,
        DN: dn,
        VALID_ISO: valid,
        EXPIRE_ISO: expires,
      },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [index - 120, 35],
            [index - 119.75, 35],
            [index - 119.75, 35.25],
            [index - 120, 35],
          ],
        ],
      },
    })),
  };

  let requestedUrl;
  const collection = await loadLibraryDataset(spc, async (requested) => {
    requestedUrl = requested;
    return JSON.stringify(upstream);
  });
  assert.equal(
    requestedUrl,
    spc.source.url,
    'the browser requests the SPC feed',
  );
  assert.equal(collection.truncated, false);
  const expected = [...categories].reverse();
  assert.deepEqual(
    collection.features.map(({ properties }) => [
      properties.__gevColorKey,
      properties.name,
    ]),
    expected.map(([key, , label]) => [key, label]),
    'higher-risk categories stay first and use their own label',
  );
  assert.equal(collection.features[0].properties.__gevRank, 600);
  assert.equal(collection.features.at(-1).properties.__gevRank, 0);
  assert.deepEqual(collection.features[0].properties.__gevDetails, [
    `VALID_ISO: ${valid}`,
    `EXPIRE_ISO: ${expires}`,
  ]);
  for (const [key] of categories)
    assert.ok(spc.display.colorBy.colors[key], `${key} has a colour`);
});
