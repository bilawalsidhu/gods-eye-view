// An imported file keeps each feature's own fields (a Shapefile's .dbf
// attributes, GeoJSON properties, KML ExtendedData, a GPX description), up to
// 200 per feature with values cut to 200 characters, empty ones left out. A
// file whose fields would pass a million values in all keeps the first 50 of
// each feature instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { loadGeoFile } from './geoFileImport.js';
import { readDbfNames, shapefilesToGeoJson } from './geoImportShapefile.js';
import {
  BUDGET_IMPORT_FIELDS,
  MAX_FILE_FIELD_VALUES,
  MAX_IMPORT_FIELDS,
  fieldCount,
  fileLines,
  fitFieldBudget,
  importFields,
} from './geoImportShared.js';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';

const encode = (text) => new TextEncoder().encode(text);

function importViewer() {
  const viewer = {};
  const ground = bindFakeGroundRenderer(viewer, {
    eye: { lon: 0, lat: 0, height: 1_000_000 },
  });
  ground.renderer.camera.viewRectangle = () => ({
    west: -180,
    south: -90,
    east: 180,
    north: 90,
  });
  return viewer;
}

async function load(text, name) {
  const loaded = await loadGeoFile(new File([text], name), {
    viewer: importViewer(),
  });
  loaded.revoke();
  return loaded;
}

/** A point `.shp` with one record per position. */
function pointShp(points) {
  const length = 100 + points.length * 28;
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 9994, false);
  view.setInt32(24, length / 2, false);
  view.setInt32(28, 1000, true);
  view.setInt32(32, 1, true);
  points.forEach(([x, y], i) => {
    const at = 100 + i * 28;
    view.setInt32(at, i + 1, false);
    view.setInt32(at + 4, 10, false);
    view.setInt32(at + 8, 1, true);
    view.setFloat64(at + 12, x, true);
    view.setFloat64(at + 20, y, true);
  });
  return bytes;
}

/** A `.dbf` of `fields` ({name, type, length}) and rows of strings. */
function dbf(fields, rows, { deleted = [] } = {}) {
  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((n, f) => n + f.length, 0);
  const bytes = new Uint8Array(headerLength + rows.length * recordLength + 1);
  const view = new DataView(bytes.buffer);
  bytes[0] = 3;
  view.setUint32(4, rows.length, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);
  fields.forEach((field, i) => {
    bytes.set(encode(field.name), 32 + i * 32);
    bytes[32 + i * 32 + 11] = (field.type || 'C').charCodeAt(0);
    bytes[32 + i * 32 + 16] = field.length;
  });
  bytes[headerLength - 1] = 0x0d;
  rows.forEach((row, r) => {
    let at = headerLength + r * recordLength;
    bytes[at] = deleted.includes(r) ? 0x2a : 0x20;
    at += 1;
    fields.forEach((field, i) => {
      bytes.fill(0x20, at, at + field.length);
      bytes.set(encode(row[i] ?? '').subarray(0, field.length), at);
      at += field.length;
    });
  });
  bytes[bytes.length - 1] = 0x1a;
  return bytes;
}

test('fields keep numbers as numbers and the rest as short plain text', () => {
  const long = 'x'.repeat(300);
  const fields = importFields(
    Object.entries({
      NAME: 'Tanzania',
      POP_EST: 58005463,
      empty: '',
      blank: '   ',
      none: null,
      missing: undefined,
      nan: Number.NaN,
      lines: 'two\nlines',
      flag: false,
      tags: ['a', 'b'],
      nothing: {},
      long,
    }),
  );
  assert.deepEqual(fields.slice(0, 5), [
    ['NAME', 'Tanzania'],
    ['POP_EST', 58005463],
    ['lines', 'two lines'],
    ['flag', 'false'],
    ['tags', '["a","b"]'],
  ]);
  const [name, cut] = fields[5];
  assert.equal(name, 'long');
  assert.equal(cut.length, 200);
  assert.ok(cut.endsWith('…'));
  assert.equal(fields.length, 6);
  assert.equal(
    importFields([
      ['a', ''],
      ['', 'x'],
    ]),
    null,
  );
});

test('every field up to 200 is kept: all 168 of a Natural Earth country', () => {
  assert.equal(MAX_IMPORT_FIELDS, 200);
  const many = Array.from({ length: 168 }, (_, i) => [`F${i}`, `v${i}`]);
  const fields = importFields(many);
  assert.equal(fields.length, 168);
  assert.equal(fieldCount(fields), 168);
  assert.deepEqual(fields[167], ['F167', 'v167']);
});

test(`at most ${MAX_IMPORT_FIELDS} fields are kept, the first ones, a name only once, and all are counted`, () => {
  const many = Array.from({ length: 330 }, (_, i) => [
    `F${i}`,
    i % 3 ? `v${i}` : '',
  ]);
  const fields = importFields([['F1', 'first'], ...many]);
  assert.equal(fields.length, MAX_IMPORT_FIELDS);
  assert.deepEqual(fields[0], ['F1', 'first']);
  assert.ok(!fields.slice(1).some(([name]) => name === 'F1'));
  assert.ok(fields.every(([, value]) => value !== ''));
  // The 220 non-empty ones of F0..F329, F1 among them, once.
  assert.equal(fieldCount(fields), 220);
  assert.equal(fieldCount(null), 0);
});

test('a file within a million values keeps every field; over it, the first 50 of each feature', () => {
  assert.equal(MAX_FILE_FIELD_VALUES, 1_000_000);
  assert.equal(BUDGET_IMPORT_FIELDS, 50);
  const row = (n) =>
    importFields(Array.from({ length: n }, (_, i) => [`F${i}`, i]));
  const within = Array.from({ length: 5000 }, () => row(200));
  within[3] = undefined;
  assert.equal(fitFieldBudget(within), within, '1,000,000 - 200 values in all');
  const over = [
    row(168),
    undefined,
    ...Array.from({ length: 5999 }, () => row(168)),
  ];
  const fitted = fitFieldBudget(over);
  assert.equal(fitted.length, over.length);
  assert.equal(fitted[1], undefined);
  assert.equal(fitted[0].length, BUDGET_IMPORT_FIELDS);
  assert.deepEqual(fitted[0][49], ['F49', 49]);
  assert.equal(
    fieldCount(fitted[0]),
    168,
    'the feature still counts all its fields',
  );
  const short = fitFieldBudget([row(10), ...over.slice(2)]);
  assert.equal(short[0].length, 10);
  assert.equal(fieldCount(short[0]), 10);
});

test('chosen lines are up to three distinct names', () => {
  assert.deepEqual(fileLines(['A', 'B', 'A', '', 7, 'C', 'D']), [
    'A',
    'B',
    'C',
  ]);
  assert.deepEqual(fileLines(null), []);
  assert.deepEqual(fileLines('A'), []);
});

test('GeoJSON features keep their properties as fields, by their place in the file', async () => {
  const many = Object.fromEntries(
    Array.from({ length: 168 }, (_, i) => [`P${i}`, i]),
  );
  const loaded = await load(
    JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'A', kind: 'port', depth: 12.5 },
          geometry: { type: 'Point', coordinates: [1, 2] },
        },
        {
          type: 'Feature',
          properties: null,
          geometry: { type: 'Point', coordinates: [2, 2] },
        },
        {
          type: 'Feature',
          properties: many,
          geometry: { type: 'Point', coordinates: [3, 2] },
        },
      ],
    }),
    'ports.geojson',
  );
  assert.deepEqual(loaded.fields[0], [
    ['name', 'A'],
    ['kind', 'port'],
    ['depth', 12.5],
  ]);
  assert.equal(loaded.fields[1] ?? null, null);
  assert.equal(loaded.fields[2].length, 168);
  assert.deepEqual(loaded.fields[2][167], ['P167', 167]);
});

test('a GeoJSON member cannot pose as converted fields', async () => {
  const loaded = await load(
    JSON.stringify({
      type: 'Feature',
      fields: [['fake', 'x']],
      properties: { real: 'y' },
      geometry: { type: 'Point', coordinates: [1, 2] },
    }),
    'one.geojson',
  );
  assert.deepEqual(loaded.fields[0], [['real', 'y']]);
});

test("a Shapefile's .dbf attributes become fields: numbers parsed, empty ones skipped", async () => {
  const fields = [
    { name: 'NAME', type: 'C', length: 12 },
    { name: 'POP_EST', type: 'N', length: 12 },
    { name: 'NOTE', type: 'C', length: 6 },
    { name: 'UPDATED', type: 'D', length: 8 },
    { name: 'BAD', type: 'N', length: 4 },
  ];
  const rows = [
    ['Gone', '1', 'x', '', ''],
    ['Tanzania', '58005463.0', '', '20191231', '****'],
    ['Kenya', '-99', 'ok', '', ''],
  ];
  const { records } = readDbfNames(dbf(fields, rows, { deleted: [0] }));
  assert.deepEqual(records[1], [
    ['NAME', 'Tanzania'],
    ['POP_EST', 58005463],
    ['UPDATED', '2019-12-31'],
  ]);
  const { geojson } = shapefilesToGeoJson([
    {
      name: 'countries',
      shp: pointShp([
        [0, 0],
        [1, 1],
        [2, 2],
      ]),
      dbf: dbf(fields, rows, { deleted: [0] }),
    },
  ]);
  assert.equal(geojson.features.length, 2, 'the deleted record is skipped');
  const loaded = await loadGeoFile(
    new File(
      [
        pointShp([
          [0, 0],
          [1, 1],
          [2, 2],
        ]),
      ],
      'countries.shp',
    ),
    { viewer: importViewer() },
  );
  loaded.revoke();
  assert.equal(loaded.fields[0] ?? null, null, 'no .dbf, no fields');
});

test('a zipped Shapefile keeps the fields of the shapes it draws', async () => {
  const fields = Array.from({ length: 60 }, (_, i) => ({
    name: `F${i}`,
    type: 'C',
    length: 4,
  }));
  const rows = [
    fields.map((_, i) => `v${i}`),
    fields.map((_, i) => (i < 5 ? '' : `w${i}`)),
  ];
  const entries = [
    {
      name: 'c.shp',
      data: pointShp([
        [0, 0],
        [1, 1],
      ]),
    },
    { name: 'c.dbf', data: dbf(fields, rows) },
  ];
  const loaded = await loadGeoFile(new File([storedZip(entries)], 'c.zip'), {
    viewer: importViewer(),
  });
  loaded.revoke();
  assert.equal(loaded.format, 'shp');
  assert.equal(loaded.fields[0].length, 60);
  assert.deepEqual(loaded.fields[1][0], ['F5', 'w5']);
});

/** A zipped point Shapefile of `count` records with `columns` one-digit fields. */
function wideShapefile(count, columns) {
  const fields = Array.from({ length: columns }, (_, i) => ({
    name: `F${i}`,
    type: 'N',
    length: 1,
  }));
  const row = fields.map((_, i) => String(i % 10));
  const points = Array.from({ length: count }, (_, i) => [
    (i % 360) - 180,
    Math.floor(i / 360) % 90,
  ]);
  return new File(
    [
      storedZip([
        { name: 'w.shp', data: pointShp(points) },
        {
          name: 'w.dbf',
          data: dbf(
            fields,
            Array.from({ length: count }, () => row),
          ),
        },
      ]),
    ],
    'w.zip',
  );
}

test('a file whose fields pass a million values keeps the first 50 of each area, counting all, on every load', async () => {
  // 5,001 areas of 200 fields: 1,000,200 values.
  const file = wideShapefile(5001, 200);
  const first = await loadGeoFile(file, { viewer: importViewer() });
  first.revoke();
  assert.equal(first.fields.length, 5001);
  assert.equal(first.fields[0].length, BUDGET_IMPORT_FIELDS);
  assert.equal(fieldCount(first.fields[5000]), 200);
  // A reload imports the kept bytes again: the same rule, the same fields.
  const again = await loadGeoFile(
    new File([await file.arrayBuffer()], file.name),
    {
      viewer: importViewer(),
    },
  );
  again.revoke();
  assert.equal(again.fields[4321].length, BUDGET_IMPORT_FIELDS);
  assert.deepEqual(again.fields[4321], first.fields[4321]);
  assert.equal(fieldCount(again.fields[4321]), 200);
});

test('a Shapefile over the limit reads its fields only for the shapes it keeps, each with its own record', async () => {
  // 20,002 records, the first deleted: 20,001 shapes, one over the limit.
  const rows = 20_002;
  const fields = [
    { name: 'ID', type: 'N', length: 6 },
    { name: 'KIND', type: 'C', length: 4 },
  ];
  const file = () =>
    new File(
      [
        storedZip([
          {
            name: 'p.shp',
            data: pointShp(
              Array.from({ length: rows }, (_, i) => [(i % 360) - 180, 1]),
            ),
          },
          {
            name: 'p.dbf',
            data: dbf(
              fields,
              Array.from({ length: rows }, (_, i) => [String(i), 'stop']),
              { deleted: [0] },
            ),
          },
        ]),
      ],
      'p.zip',
    );
  const decode = TextDecoder.prototype.decode;
  let decodes = 0;
  TextDecoder.prototype.decode = function (...args) {
    decodes += 1;
    return decode.apply(this, args);
  };
  let offer;
  try {
    offer = await loadGeoFile(file(), { viewer: importViewer() }).catch(
      (e) => e,
    );
  } finally {
    TextDecoder.prototype.decode = decode;
  }
  assert.equal(offer.overLimit?.first, 20_000);
  assert.ok(decodes < 100, `${decodes} values read before the offer`);
  const first = await loadGeoFile(file(), {
    viewer: importViewer(),
    fit: { first: offer.overLimit.first },
  });
  first.revoke();
  assert.equal(first.fields.length, 20_000);
  assert.deepEqual(first.fields[0], [
    ['ID', 1],
    ['KIND', 'stop'],
  ]);
  assert.deepEqual(first.fields[19_999], [
    ['ID', 20_000],
    ['KIND', 'stop'],
  ]);
});

test('KML placemarks keep ExtendedData and a plain description; HTML descriptions are left out', async () => {
  const { DOMParser, XMLSerializer } = new Window();
  const saved = [globalThis.DOMParser, globalThis.XMLSerializer];
  globalThis.DOMParser = DOMParser;
  globalThis.XMLSerializer = XMLSerializer;
  try {
    const loaded = await load(
      `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>
        <Placemark><name>Nowhere</name><ExtendedData><Data name="skip"><value>no</value></Data></ExtendedData></Placemark>
        <Placemark><name>A</name><description>Quay four</description>
          <ExtendedData><Data name="owner"><value>Port Authority</value></Data>
            <Data name="empty"><value></value></Data>
            <SchemaData schemaUrl="#s"><SimpleData name="DEPTH">12</SimpleData></SchemaData></ExtendedData>
          <Point><coordinates>1,2</coordinates></Point></Placemark>
        <Placemark><name>B</name><description>&lt;b&gt;bold&lt;/b&gt;</description><Point><coordinates>2,2</coordinates></Point></Placemark>
      </Document></kml>`,
      'ports.kml',
    );
    assert.deepEqual(loaded.fields[0], [
      ['owner', 'Port Authority'],
      ['DEPTH', '12'],
      ['description', 'Quay four'],
    ]);
    assert.equal(loaded.fields[1] ?? null, null);
  } finally {
    [globalThis.DOMParser, globalThis.XMLSerializer] = saved;
  }
});

test('GPX waypoints, routes and tracks keep their description', async () => {
  const { DOMParser } = new Window();
  const saved = globalThis.DOMParser;
  globalThis.DOMParser = DOMParser;
  try {
    const loaded = await load(
      `<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1">
        <wpt lat="1" lon="2"><name>Camp</name><desc>By the river</desc></wpt>
        <rte><name>Road</name><rtept lat="1" lon="2"/><rtept lat="1.1" lon="2.1"/></rte>
        <trk><name>Walk</name><desc>Morning</desc><trkseg><trkpt lat="1" lon="2"/><trkpt lat="1.2" lon="2.2"/></trkseg></trk>
      </gpx>`,
      'trip.gpx',
    );
    assert.deepEqual(loaded.fields[0], [['desc', 'By the river']]);
    assert.equal(loaded.fields[1] ?? null, null);
    assert.deepEqual(loaded.fields[2], [['desc', 'Morning']]);
  } finally {
    globalThis.DOMParser = saved;
  }
});

/** A minimal stored (uncompressed) zip of `files` ({name, data}). */
function storedZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBytes = encode(name);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const dirSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);
  return new Uint8Array(
    [...locals, ...centrals, eocd].flatMap((part) => [...part]),
  );
}
