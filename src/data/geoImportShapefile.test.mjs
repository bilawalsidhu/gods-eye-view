import test from 'node:test';
import assert from 'node:assert/strict';
import { GeoImportError, loadGeoFile } from './geoFileImport.js';
import {
  bundleShapefileFiles,
  prjKind,
  readDbfNames,
  readShpGeometries,
  shapefilePartsFile,
  shapefilesInZip,
  shapefilesToGeoJson,
} from './geoImportShapefile.js';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';

const WGS84 =
  'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const UTM =
  'PROJCS["WGS_1984_UTM_Zone_55S",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]]],PROJECTION["Transverse_Mercator"]]';

// Rings as a Shapefile writes them: outer clockwise, holes counter-clockwise.
const OUTER = [
  [0, 0],
  [0, 10],
  [10, 10],
  [10, 0],
  [0, 0],
];
const HOLE = [
  [2, 2],
  [4, 2],
  [4, 4],
  [2, 4],
  [2, 2],
];
const ISLAND = [
  [20, 0],
  [20, 5],
  [25, 5],
  [25, 0],
  [20, 0],
];

const encode = (text) => new TextEncoder().encode(text);

/**
 * A `.shp` of `type` holding `records`: null, a point `[x, y]`, or parts
 * (arrays of points) for lines and polygons.
 */
function shp(type, records) {
  const contents = records.map((record) => {
    if (record === null) {
      const out = new DataView(new ArrayBuffer(4));
      out.setInt32(0, 0, true);
      return out;
    }
    if (type === 1) {
      const out = new DataView(new ArrayBuffer(20));
      out.setInt32(0, 1, true);
      out.setFloat64(4, record[0], true);
      out.setFloat64(12, record[1], true);
      return out;
    }
    const points = record.flat();
    const out = new DataView(
      new ArrayBuffer(44 + record.length * 4 + points.length * 16),
    );
    out.setInt32(0, type, true);
    out.setInt32(36, record.length, true);
    out.setInt32(40, points.length, true);
    let start = 0;
    record.forEach((part, i) => {
      out.setInt32(44 + i * 4, start, true);
      start += part.length;
    });
    points.forEach(([x, y], i) => {
      const at = 44 + record.length * 4 + i * 16;
      out.setFloat64(at, x, true);
      out.setFloat64(at + 8, y, true);
    });
    return out;
  });
  const length = 100 + contents.reduce((n, c) => n + 8 + c.byteLength, 0);
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 9994, false);
  view.setInt32(24, length / 2, false);
  view.setInt32(28, 1000, true);
  view.setInt32(32, type, true);
  let offset = 100;
  contents.forEach((content, i) => {
    view.setInt32(offset, i + 1, false);
    view.setInt32(offset + 4, content.byteLength / 2, false);
    bytes.set(new Uint8Array(content.buffer), offset + 8);
    offset += 8 + content.byteLength;
  });
  return bytes;
}

/**
 * A `.dbf` with character `fields` ({name, length}, or `nameBytes` for a raw
 * name) and `rows` of values (strings, written as UTF-8, or raw bytes).
 * `deleted` marks rows by index; `ldid` is the language driver byte.
 */
function dbf(fields, rows, { deleted = [], ldid = 0 } = {}) {
  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((n, f) => n + f.length, 0);
  const bytes = new Uint8Array(headerLength + rows.length * recordLength + 1);
  const view = new DataView(bytes.buffer);
  bytes[0] = 3;
  bytes[29] = ldid;
  view.setUint32(4, rows.length, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);
  fields.forEach((field, i) => {
    const at = 32 + i * 32;
    bytes.set((field.nameBytes || encode(field.name)).subarray(0, 11), at);
    bytes[at + 11] = (field.type || 'C').charCodeAt(0);
    bytes[at + 16] = field.length;
  });
  bytes[headerLength - 1] = 0x0d;
  rows.forEach((row, r) => {
    let at = headerLength + r * recordLength;
    bytes[at] = deleted.includes(r) ? 0x2a : 0x20;
    at += 1;
    fields.forEach((field, i) => {
      const value =
        typeof row[i] === 'string'
          ? encode(row[i])
          : row[i] || new Uint8Array();
      bytes.fill(0x20, at, at + field.length);
      bytes.set(value.subarray(0, field.length), at);
      at += field.length;
    });
  });
  bytes[bytes.length - 1] = 0x1a;
  return bytes;
}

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

/** Twice the signed area: positive counter-clockwise. */
const area = (ring) =>
  ring.reduce((sum, [x, y], i) => {
    const [px, py] = ring[(i || ring.length) - 1];
    return sum + (x - px) * (y + py);
  }, 0) * -1;

test('polygon rings become GeoJSON polygons with holes in their outer ring, RFC 7946 order', () => {
  const { geometries, positions, over } = readShpGeometries(
    shp(5, [[OUTER, HOLE, ISLAND], [OUTER], null]),
  );
  assert.equal(over, false);
  assert.equal(positions, 20);
  const [multi, single, empty] = geometries;
  assert.equal(multi.type, 'MultiPolygon');
  assert.equal(multi.coordinates.length, 2, 'the island is its own polygon');
  const [withHole, island] = multi.coordinates;
  assert.equal(withHole.length, 2, 'the hole joined the ring around it');
  assert.ok(area(withHole[0]) > 0, 'outer ring counter-clockwise');
  assert.ok(area(withHole[1]) < 0, 'hole clockwise');
  assert.equal(island.length, 1);
  assert.deepEqual(single, {
    type: 'Polygon',
    coordinates: [OUTER.slice().reverse()],
  });
  assert.equal(empty, null, 'a null shape stays in step with the .dbf');
});

test('lines, points, and Z variants read their longitude and latitude', () => {
  const [multi, single] = readShpGeometries(
    shp(3, [
      [
        [
          [1, 1],
          [2, 2],
        ],
        [
          [3, 3],
          [4, 4],
        ],
      ],
      [
        [
          [1, 1],
          [2, 2],
          [3, 1],
        ],
      ],
    ]),
  ).geometries;
  assert.equal(multi.type, 'MultiLineString');
  assert.equal(single.type, 'LineString');
  assert.deepEqual(readShpGeometries(shp(1, [[151.2, -33.9]])).geometries, [
    { type: 'Point', coordinates: [151.2, -33.9] },
  ]);
  // PolygonZ (15) shares PolygonZ's x/y layout; the measures that follow are ignored.
  const z = shp(5, [[OUTER]]);
  const view = new DataView(z.buffer);
  view.setInt32(32, 15, true);
  view.setInt32(108, 15, true);
  assert.equal(readShpGeometries(z).geometries[0].type, 'Polygon');
});

test('malformed or unsupported .shp files throw before drawing anything', () => {
  assert.throws(
    () => readShpGeometries(new Uint8Array(100)),
    /Not a Shapefile/,
  );
  const multipatch = shp(5, [[OUTER]]);
  new DataView(multipatch.buffer).setInt32(32, 31, true);
  assert.throws(
    () => readShpGeometries(multipatch),
    /Unsupported shape type 31/,
  );
  const truncated = shp(5, [[OUTER]]);
  assert.throws(
    () => readShpGeometries(truncated.subarray(0, truncated.length - 16)),
    /Truncated/,
  );
});

test('projected coordinates are refused, from the .prj or from the numbers', () => {
  assert.equal(prjKind(UTM), 'projected');
  assert.equal(prjKind(WGS84), 'geographic');
  assert.equal(prjKind('GEOGCRS["GDA2020",DATUM["GDA2020"]]'), 'geographic');
  assert.equal(prjKind(''), 'absent');
  // A .prj that was not converted first is refused naming its system.
  assert.throws(
    () => shapefilesToGeoJson([{ shp: shp(5, [[OUTER]]), prj: encode(UTM) }]),
    (error) =>
      error instanceof GeoImportError &&
      /coordinate system, WGS 1984 UTM Zone 55S, cannot be converted/.test(
        error.message,
      ),
  );
  assert.throws(
    () => shapefilesToGeoJson([{ shp: shp(1, [[500000, 6250000]]) }]),
    (error) =>
      error instanceof GeoImportError &&
      /projected coordinates but has no \.prj/.test(error.message),
  );
});

test('a .prj is read as absent, geographic, projected or unrecognised', () => {
  const vertical =
    'VERT_CS["ODN height",VERT_DATUM["Ordnance Datum Newlyn",2005]]';
  assert.equal(prjKind('\ufeff  \n'), 'absent');
  assert.equal(
    prjKind(`COMPD_CS["UTM + height",${UTM},${vertical}]`),
    'projected',
  );
  assert.equal(
    prjKind(`COMPD_CS["WGS 84 + height",${WGS84},${vertical}]`),
    'geographic',
  );
  assert.equal(
    prjKind(
      'BOUNDCRS[SOURCECRS[PROJCRS["x",BASEGEOGCRS["y"]]],TARGETCRS[GEOGCRS["WGS 84"]]]',
    ),
    'projected',
  );
  assert.equal(
    prjKind(UTM.replace(/\[/g, '(').replace(/\]/g, ')')),
    'projected',
  );
  assert.equal(prjKind('GEOGCS("WGS 84",DATUM("WGS_1984"))'), 'geographic');
  assert.equal(
    prjKind('LOCAL_CS["site grid",LOCAL_DATUM["x",0]]'),
    'unrecognised',
  );
  assert.equal(prjKind('not well-known text'), 'unrecognised');
});

test('a truncated .shp is refused, not read as a shorter file', () => {
  const full = shp(1, [
    [1, 1],
    [2, 2],
    [3, 3],
  ]);
  assert.equal(readShpGeometries(full).geometries.length, 3);
  // Cut after the first record, and four bytes into the second's header.
  assert.throws(() => readShpGeometries(full.slice(0, 128)), /Truncated/);
  assert.throws(() => readShpGeometries(full.slice(0, 132)), /Truncated/);
  // A declared length ending inside a record header is cut short too.
  const cut = full.slice();
  new DataView(cut.buffer).setInt32(24, 132 / 2, false);
  assert.throws(() => readShpGeometries(cut), /Truncated/);
});

test('rings written in reversed winding still give their holes', () => {
  // Counter-clockwise outside and clockwise holes, as RFC 7946 orders them.
  const outer = OUTER.slice().reverse();
  const hole = HOLE.slice().reverse();
  const [reversed] = readShpGeometries(shp(5, [[outer, hole]])).geometries;
  assert.equal(reversed.type, 'Polygon');
  assert.equal(reversed.coordinates.length, 2);
  assert.ok(area(reversed.coordinates[0]) > 0, 'outer ring counter-clockwise');
  assert.ok(area(reversed.coordinates[1]) < 0, 'hole clockwise');
  assert.deepEqual(reversed.coordinates[0], outer);
  // An island in a lake stays its own polygon, in either winding.
  const lake = [
    [1, 1],
    [9, 1],
    [9, 9],
    [1, 9],
    [1, 1],
  ];
  const island = [
    [4, 4],
    [4, 6],
    [6, 6],
    [6, 4],
    [4, 4],
  ];
  const reverse = (ring) => ring.slice().reverse();
  for (const rings of [
    [OUTER, lake, island],
    [reverse(OUTER), reverse(lake), reverse(island)],
  ]) {
    const [geometry] = readShpGeometries(shp(5, [rings])).geometries;
    assert.equal(geometry.type, 'MultiPolygon');
    assert.deepEqual(
      geometry.coordinates.map((polygon) => polygon.length).sort(),
      [1, 2],
    );
  }
});

test('a .dbf header that does not fit its file is refused', () => {
  const ok = () => dbf([{ name: 'NAME', length: 4 }], [['A'], ['B']]);
  assert.deepEqual(readDbfNames(ok()).names, ['A', 'B']);
  // Record length 0 with a large count: refused, not read 100,000 times.
  const empty = ok();
  new DataView(empty.buffer).setUint16(10, 0, true);
  new DataView(empty.buffer).setUint32(4, 100000, true);
  assert.throws(() => readDbfNames(empty), /dbf/);
  // A field wider than its record would read the next record.
  const wide = ok();
  wide[32 + 16] = 8;
  assert.throws(() => readDbfNames(wide), /dbf/);
  // A header longer than the file.
  const long = ok();
  new DataView(long.buffer).setUint16(8, long.length + 1, true);
  assert.throws(() => readDbfNames(long), /dbf/);
  // More records declared than the file holds: only those it holds.
  const short = ok();
  new DataView(short.buffer).setUint32(4, 100000, true);
  assert.deepEqual(readDbfNames(short).names, ['A', 'B']);
});

test('numeric .cpg code pages decode with their own encodings', () => {
  for (const [cpg, bytes, text] of [
    ['932', [0x93, 0x8c, 0x8b, 0x9e], '東京'],
    ['936', [0xb1, 0xb1, 0xbe, 0xa9], '北京'],
    ['949', [0xbc, 0xad, 0xbf, 0xef], '서울'],
    ['950', [0xa5, 0x78, 0xa5, 0x5f], '台北'],
    ['866', [0x8c, 0xae, 0xe1, 0xaa, 0xa2, 0xa0], 'Москва'],
    ['1251', [0xcc, 0xee, 0xf1, 0xea, 0xe2, 0xe0], 'Москва'],
    ['65001', [...encode('Zürich')], 'Zürich'],
  ]) {
    const file = dbf(
      [{ name: 'NAME', length: bytes.length }],
      [[new Uint8Array(bytes)]],
    );
    assert.equal(readDbfNames(file, encode(cpg)).names[0], text, `.cpg ${cpg}`);
  }
});

test('field names decode like the values', () => {
  const file = dbf(
    [{ name: 'x', nameBytes: encode('Café'), length: 4 }],
    [['abc']],
  );
  assert.deepEqual(readDbfNames(file, encode('UTF-8')).records[0], [
    ['Café', 'abc'],
  ]);
  assert.deepEqual(readDbfNames(file).records[0], [['Café', 'abc']]);
  const cyrillic = new Uint8Array([0xc8, 0xcc, 0xdf]); // ИМЯ in Windows-1251
  const named = dbf([{ name: 'x', nameBytes: cyrillic, length: 3 }], [['abc']]);
  assert.deepEqual(readDbfNames(named, encode('1251')).records[0], [
    ['ИМЯ', 'abc'],
  ]);
});

test('without a .cpg, the .dbf language driver names the encoding', () => {
  const moscow = new Uint8Array([0xcc, 0xee, 0xf1, 0xea, 0xe2, 0xe0]);
  const fields = [{ name: 'NAME', length: 6 }];
  assert.equal(
    readDbfNames(dbf(fields, [[moscow]], { ldid: 0xc9 })).names[0],
    'Москва',
  );
  // A .cpg still wins over it.
  assert.equal(
    readDbfNames(dbf(fields, [[moscow]], { ldid: 0xc9 }), encode('1252'))
      .names[0],
    'Ìîñêâà',
  );
  const tokyo = new Uint8Array([0x93, 0x8c, 0x8b, 0x9e]);
  assert.equal(
    readDbfNames(dbf([{ name: 'NAME', length: 4 }], [[tokyo]], { ldid: 0x13 }))
      .names[0],
    '東京',
  );
  // No driver byte: UTF-8, else Windows-1252, as before.
  assert.equal(readDbfNames(dbf(fields, [[moscow]])).names[0], 'Ìîñêâà');
});

test('integers too large for a number keep their digits', () => {
  const file = dbf(
    [
      { name: 'NAME', length: 2 },
      { name: 'ID', type: 'N', length: 19 },
    ],
    [
      ['a', '1234567890123456789'],
      ['b', '1234567890123456790'],
      ['c', '9007199254740991'],
      ['d', '12.5'],
    ],
  );
  assert.deepEqual(
    readDbfNames(file).records.map((record) => record[1][1]),
    ['1234567890123456789', '1234567890123456790', 9007199254740991, 12.5],
  );
});

test('the .dbf gives each feature a name, skipping deleted records', () => {
  const names = dbf(
    [
      { name: 'LGA_CODE24', length: 5 },
      { name: 'LGA_NAME24', length: 20 },
    ],
    [
      ['10050', 'Albury'],
      ['10180', 'Armidale'],
      ['10250', 'Ballina'],
    ],
    { deleted: [1] },
  );
  const read = readDbfNames(names);
  assert.deepEqual(read.names, ['Albury', 'Armidale', 'Ballina']);
  assert.deepEqual(read.deleted, [false, true, false]);
  const { geojson, over } = shapefilesToGeoJson([
    {
      shp: shp(1, [
        [146.9, -36.1],
        [151.7, -30.5],
        [153.6, -28.9],
      ]),
      dbf: names,
      prj: encode(WGS84),
    },
  ]);
  assert.equal(over, false);
  assert.deepEqual(
    geojson.features.map((feature) => feature.properties.name),
    ['Albury', 'Ballina'],
  );
});

test('dbf text is read as UTF-8, then Windows-1252, unless a .cpg names it', () => {
  const fields = [{ name: 'NAME', length: 12 }];
  assert.deepEqual(readDbfNames(dbf(fields, [['Zürich']])).names, ['Zürich']);
  const latin = new Uint8Array([0x5a, 0xfc, 0x72, 0x69, 0x63, 0x68]);
  assert.deepEqual(readDbfNames(dbf(fields, [[latin]])).names, ['Zürich']);
  assert.deepEqual(readDbfNames(dbf(fields, [[latin]]), encode('1252')).names, [
    'Zürich',
  ]);
  assert.deepEqual(
    readDbfNames(dbf([{ name: 'CODE', length: 4 }], [['A1']])).names,
    [undefined],
    'no name-like field, no name',
  );
});

test('longitudes a rounding step past 180 are read as 180', () => {
  const ring = [
    [170, -10],
    [170, 10],
    [180.00000000000006, 10],
    [180.00000000000006, -10],
    [170, -10],
  ];
  const { geojson } = shapefilesToGeoJson([
    { shp: shp(5, [[ring]]), prj: encode(WGS84) },
  ]);
  const xs = geojson.features[0].geometry.coordinates[0].map(([x]) => x);
  assert.equal(Math.max(...xs), 180);
  assert.equal(Math.min(...xs), 170);
});

test('an empty polygon or a point without numbers is skipped, not the file', () => {
  const empty = shp(5, [[OUTER], [ISLAND]]);
  // The first record claims no parts and no points (an empty shape).
  const view = new DataView(empty.buffer);
  view.setInt32(100 + 8 + 36, 0, true);
  view.setInt32(100 + 8 + 40, 0, true);
  assert.equal(readShpGeometries(empty).geometries.filter(Boolean).length, 1);
  const points = shp(1, [
    [NaN, NaN],
    [5, 5],
  ]);
  const read = readShpGeometries(points);
  assert.deepEqual(read.geometries, [
    null,
    { type: 'Point', coordinates: [5, 5] },
  ]);
});

test('a file over the point limit stops reading', () => {
  const read = shapefilesToGeoJson([{ shp: shp(5, [[OUTER], [OUTER]]) }], {
    maxPositions: 7,
  });
  assert.equal(read.over, true);
});

test('parts picked together import as one item; others pass through', () => {
  const file = (name, size = 1) => ({ name, size });
  const roads = file('Roads.SHP', 10);
  const roadsDbf = file('roads.dbf', 4);
  const roadsPrj = file('roads.prj', 2);
  const lone = file('rivers.shp');
  const orphan = file('lakes.dbf');
  const other = file('trip.gpx');
  const out = bundleShapefileFiles([
    other,
    roadsDbf,
    roads,
    lone,
    roadsPrj,
    orphan,
  ]);
  assert.equal(out.length, 4);
  assert.equal(out[0], other);
  assert.deepEqual(out[1], {
    name: 'Roads.SHP',
    size: 16,
    shapefileParts: { dbf: roadsDbf, shp: roads, prj: roadsPrj },
  });
  assert.equal(out[2], lone, 'a lone .shp imports by itself');
  assert.equal(out[3], orphan, 'a part without its .shp is explained later');
});

test('the sidecars ArcGIS and QGIS write beside a .shp join its bundle', () => {
  const file = (name) => ({ name, size: 1 });
  const parts = ['roads.shp', 'roads.shx', 'roads.dbf', 'roads.prj'].map(file);
  const sidecars = [
    'roads.sbn',
    'roads.sbx',
    'roads.shp.xml',
    'Roads.QIX',
    'roads.fix',
    'roads.aih',
    'roads.ain',
    'roads.NAME.atx',
  ].map(file);
  const lakes = file('lakes.shp');
  const lakesIndex = file('lakes.qix');
  const strayIndex = file('rivers.sbn');
  const out = bundleShapefileFiles([
    ...sidecars,
    ...parts,
    lakes,
    lakesIndex,
    strayIndex,
  ]);
  assert.equal(out.length, 3);
  assert.deepEqual(Object.keys(out[0].shapefileParts).sort(), [
    'dbf',
    'prj',
    'shp',
    'shx',
  ]);
  assert.equal(out[0].size, 4, 'the sidecars stay out of the zip');
  assert.equal(out[1], lakes, 'a .shp with only a sidecar imports by itself');
  assert.equal(out[2], strayIndex, 'a sidecar without its .shp passes through');
});

test('a zip lists each Shapefile with its parts, skipping Mac resource forks', () => {
  const entries = new Map([
    ['LGA_2024/LGA_2024.shp', new Uint8Array([1])],
    ['LGA_2024/lga_2024.DBF', new Uint8Array([2])],
    ['LGA_2024/LGA_2024.prj', new Uint8Array([3])],
    ['__MACOSX/LGA_2024/._LGA_2024.shp', new Uint8Array([9])],
    ['readme.txt', new Uint8Array([4])],
  ]);
  assert.deepEqual(shapefilesInZip(entries), [
    {
      name: 'LGA_2024',
      shp: new Uint8Array([1]),
      dbf: new Uint8Array([2]),
      prj: new Uint8Array([3]),
    },
  ]);
});

test('a shape with no name reads as its layer (the .shp name) and record number', () => {
  const { geojson } = shapefilesToGeoJson([
    {
      name: 'roads',
      shp: shp(1, [
        [146.9, -36.1],
        [151.7, -30.5],
      ]),
      dbf: dbf([{ name: 'CODE', length: 4 }], [['A1'], ['B2']]),
    },
  ]);
  assert.deepEqual(
    geojson.features.map((feature) => feature.properties.name),
    ['roads 1', 'roads 2'],
  );
  // With no layer name either, the shape stays unnamed (the list says Feature N).
  const bare = shapefilesToGeoJson([{ shp: shp(1, [[146.9, -36.1]]) }]);
  assert.deepEqual(bare.geojson.features[0].properties, {});
});

/** A viewer bound to the ground renderer double the import draws into. */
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

test('a zipped Shapefile, or its parts chosen together, imports as named shapes', async () => {
  const parts = {
    shp: shp(5, [[OUTER, HOLE], [ISLAND]]),
    dbf: dbf([{ name: 'NAME', length: 10 }], [['Square'], ['Island']]),
    prj: encode(WGS84),
  };
  const zipped = new File(
    [
      storedZip([
        { name: 'areas/areas.shp', data: parts.shp },
        { name: 'areas/areas.dbf', data: parts.dbf },
        { name: 'areas/areas.prj', data: parts.prj },
      ]),
    ],
    'areas.zip',
  );
  const picked = bundleShapefileFiles([
    new File([parts.shp], 'areas.shp'),
    new File([parts.dbf], 'areas.dbf'),
    new File([parts.prj], 'areas.prj'),
  ]);
  assert.equal(picked.length, 1);
  for (const file of [zipped, await shapefilePartsFile(picked[0])]) {
    const loaded = await loadGeoFile(file, { viewer: importViewer() });
    try {
      assert.equal(loaded.format, 'shp');
      assert.equal(loaded.entityCount, 2);
    } finally {
      loaded.revoke();
    }
  }
});

test('Shapefile refusals say what to do', async () => {
  const viewer = importViewer();
  await assert.rejects(
    loadGeoFile(new File([new Uint8Array(8)], 'areas.dbf'), { viewer }),
    /part of a Shapefile: import it with its \.shp file/,
  );
  await assert.rejects(
    loadGeoFile(
      new File([storedZip([{ name: 'a.txt', data: encode('x') }])], 'a.zip'),
      { viewer },
    ),
    /That zip holds no KML document or Shapefile\./,
  );
  await assert.rejects(
    loadGeoFile(new File([new Uint8Array(120)], 'broken.shp'), { viewer }),
    /That SHP file could not be read\./,
  );
  await assert.rejects(
    loadGeoFile(new File([encode('hello')], 'notes.txt'), { viewer }),
    /Only GeoJSON, KML, KMZ, GPX and Shapefile files can be imported\./,
  );
});
