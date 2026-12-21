import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GeoImportError, loadGeoFile } from './geoFileImport.js';
import {
  projectionName,
  projectionToLonLat,
  withDatumShift,
} from './geoImportProjection.js';
import {
  convertProjectedShapefiles,
  shapefilePartsFile,
  shapefilesToGeoJson,
} from './geoImportShapefile.js';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';

const GCS = (name, datum, spheroid) =>
  `GEOGCS["${name}",DATUM["${datum}",SPHEROID[${spheroid}]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]`;
const WGS84 = GCS(
  'GCS_WGS_1984',
  'D_WGS_1984',
  '"WGS_1984",6378137.0,298.257223563',
);
const GRS80 = (name, datum) =>
  GCS(name, datum, '"GRS_1980",6378137.0,298.257222101');
const BESSEL = (name, datum) =>
  GCS(name, datum, '"Bessel_1841",6377397.155,299.1528128');
const param = (entries) =>
  Object.entries(entries)
    .map(([key, value]) => `PARAMETER["${key}",${value}]`)
    .join(',');
const projcs = (name, geogcs, projection, params, unit = '"Meter",1.0') =>
  `PROJCS["${name}",${geogcs},PROJECTION["${projection}"],${param(params)},UNIT[${unit}]]`;

// As GDAL wrote it in its autotest british_grid_sample.zip (poly.PRJ; GDAL
// autotest data, MIT/X licence).
const BRITISH_GRID_GDAL =
  'PROJCS["OSGB 1936 / British National Grid",GEOGCS["OSGB 1936",DATUM["D_OSGB_1936",SPHEROID["Airy_1830",6377563.396,299.3249646]],PRIMEM["Greenwich",0],UNIT["Degree",0.017453292519943295]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",49],PARAMETER["central_meridian",-2],PARAMETER["scale_factor",0.9996012717],PARAMETER["false_easting",400000],PARAMETER["false_northing",-100000],UNIT["Meter",1]]';
// The rest as ESRI writes each system's .prj.
const TM = (lon0, k, x0, y0, lat0 = 0) => ({
  False_Easting: x0,
  False_Northing: y0,
  Central_Meridian: lon0,
  Scale_Factor: k,
  Latitude_Of_Origin: lat0,
});
const LCC = (lon0, lat1, lat2, lat0, x0, y0) => ({
  False_Easting: x0,
  False_Northing: y0,
  Central_Meridian: lon0,
  Standard_Parallel_1: lat1,
  Standard_Parallel_2: lat2,
  Latitude_Of_Origin: lat0,
});
const NAD83 = GRS80('GCS_North_American_1983', 'D_North_American_1983');
const SYSTEMS = {
  'Lambert-93': projcs(
    'RGF_1993_Lambert_93',
    GRS80('GCS_RGF_1993', 'D_RGF_1993'),
    'Lambert_Conformal_Conic',
    LCC(3, 49, 44, 46.5, 700000, 6600000),
  ),
  'State Plane (US feet)': projcs(
    'NAD_1983_StatePlane_Texas_South_Central_FIPS_4204_Feet',
    NAD83,
    'Lambert_Conformal_Conic',
    LCC(
      -99,
      30.2833333333333,
      28.3833333333333,
      27.8333333333333,
      1968500,
      13123333.333,
    ),
    '"US survey foot",0.304800609601219',
  ),
  UTM: projcs(
    'WGS_1984_UTM_Zone_33N',
    WGS84,
    'Transverse_Mercator',
    TM(15, 0.9996, 500000, 0),
  ),
  'Antarctic polar': projcs(
    'WGS_1984_Antarctic_Polar_Stereographic',
    WGS84,
    'Stereographic_South_Pole',
    {
      False_Easting: 0,
      False_Northing: 0,
      Central_Meridian: 0,
      Standard_Parallel_1: -71,
    },
  ),
  LAEA: projcs(
    'ETRS_1989_LAEA',
    GRS80('GCS_ETRS_1989', 'D_ETRS_1989'),
    'Lambert_Azimuthal_Equal_Area',
    {
      False_Easting: 4321000,
      False_Northing: 3210000,
      Central_Meridian: 10,
      Latitude_Of_Origin: 52,
    },
  ),
  'Canada Lambert': projcs(
    'NAD_1983_Statistics_Canada_Lambert',
    NAD83,
    'Lambert_Conformal_Conic',
    LCC(-91.8666666666667, 49, 77, 63.390675, 6200000, 3000000),
  ),
  'Web Mercator': projcs(
    'WGS_1984_Web_Mercator_Auxiliary_Sphere',
    WGS84,
    'Mercator_Auxiliary_Sphere',
    {
      False_Easting: 0,
      False_Northing: 0,
      Central_Meridian: 0,
      Standard_Parallel_1: 0,
      Auxiliary_Sphere_Type: 0,
    },
  ),
  MGA: projcs(
    'GDA2020_MGA_Zone_55',
    GRS80('GDA2020', 'GDA2020'),
    'Transverse_Mercator',
    TM(147, 0.9996, 500000, 10000000),
  ),
  Albers: projcs(
    'USA_Contiguous_Albers_Equal_Area_Conic',
    NAD83,
    'Albers',
    LCC(-96, 29.5, 45.5, 37.5, 0, 0),
  ),
  'Swiss LV95': projcs(
    'CH1903+_LV95',
    BESSEL('GCS_CH1903+', 'D_CH1903+'),
    'Hotine_Oblique_Mercator_Azimuth_Center',
    {
      False_Easting: 2600000,
      False_Northing: 1200000,
      Scale_Factor: 1,
      Azimuth: 90,
      Longitude_Of_Center: 7.43958333333333,
      Latitude_Of_Center: 46.9524055555556,
    },
  ),
  'RD New': projcs(
    'RD_New',
    BESSEL('GCS_Amersfoort', 'D_Amersfoort'),
    'Double_Stereographic',
    {
      False_Easting: 155000,
      False_Northing: 463000,
      Central_Meridian: 5.38763888888889,
      Scale_Factor: 0.9999079,
      Latitude_Of_Origin: 52.1561605555556,
    },
  ),
  DHDN: projcs(
    'DHDN_3_Degree_Gauss_Zone_3',
    BESSEL('GCS_Deutsches_Hauptdreiecksnetz', 'D_Deutsches_Hauptdreiecksnetz'),
    'Gauss_Kruger',
    TM(9, 1, 3500000, 0),
  ),
  NAD27: projcs(
    'NAD_1927_UTM_Zone_14N',
    GCS(
      'GCS_North_American_1927',
      'D_North_American_1927',
      '"Clarke_1866",6378206.4,294.9786982',
    ),
    'Transverse_Mercator',
    TM(-99, 0.9996, 500000, 0),
  ),
  Tokyo: projcs(
    'Japan_Zone_9',
    BESSEL('GCS_Tokyo', 'D_Tokyo'),
    'Transverse_Mercator',
    TM(139.8333333333333, 0.9999, 0, 0, 36),
  ),
  'NTF (Paris, grads)': `PROJCS["NTF_Paris_Lambert_II_Extended",GEOGCS["GCS_NTF_Paris",DATUM["D_NTF",SPHEROID["Clarke_1880_IGN",6378249.2,293.4660212936265]],PRIMEM["Paris",2.337229166666667],UNIT["Grad",0.01570796326794897]],PROJECTION["Lambert_Conformal_Conic"],${param({ False_Easting: 600000, False_Northing: 2200000, Central_Meridian: 0, Standard_Parallel_1: 52, Scale_Factor: 0.99987742, Latitude_Of_Origin: 52 })},UNIT["Meter",1.0]]`,
};

/** Metres between two longitude/latitude points (small distances). */
function metres(a, b) {
  const rad = Math.PI / 180;
  const dLon = (b[0] - a[0]) * rad * Math.cos(((a[1] + b[1]) / 2) * rad);
  const dLat = (b[1] - a[1]) * rad;
  return Math.hypot(dLon, dLat) * 6371008.8;
}

test('a projected system is named readably from its .prj', () => {
  assert.equal(projectionName(BRITISH_GRID_GDAL), 'British National Grid');
  assert.equal(projectionName(SYSTEMS['RD New']), 'RD New');
  assert.equal(
    projectionName(SYSTEMS['State Plane (US feet)']),
    'NAD 1983 StatePlane Texas South Central FIPS 4204 Feet',
  );
  assert.equal(
    projectionName('﻿ PROJCRS["WGS 84 / UTM zone 33N",BASEGEOGCRS["WGS 84"]]'),
    'UTM zone 33N',
  );
  // Unnamed: its projection method instead.
  assert.equal(
    projectionName('PROJCS["",GEOGCS["x"],PROJECTION["Transverse_Mercator"]]'),
    'Transverse Mercator',
  );
});

test('a known point of each system lands where it belongs', async () => {
  // [system, x/y in the file, longitude/latitude it belongs at, metres allowed]
  const cases = [
    // Projection origins, exact in their own datum (WGS84 or one within a metre of it).
    ['Lambert-93', [700000, 6600000], [3, 46.5], 0.01],
    [
      'State Plane (US feet)',
      [1968500, 13123333.333],
      [-99, 27.8333333333333],
      0.01,
    ],
    ['UTM', [500000, 0], [15, 0], 0.01],
    ['LAEA', [4321000, 3210000], [10, 52], 0.01],
    [
      'Canada Lambert',
      [6200000, 3000000],
      [-91.8666666666667, 63.390675],
      0.01,
    ],
    ['Web Mercator', [20037508.342789244, 0], [180, 0], 0.01],
    ['MGA', [500000, 10000000], [147, 0], 0.01],
    ['Albers', [0, 0], [-96, 37.5], 0.01],
    // London and Zurich by EPSG's datum shifts (EPSG:27700, EPSG:2056).
    ['British', [530000, 180000], [-0.12835394, 51.50399083], 0.1],
    ['Swiss LV95', [2683000, 1248000], [8.5376903, 47.37760721], 0.1],
    // Amersfoort, RD New's origin, at its published ETRS89 position.
    ['RD New', [155000, 463000], [5.38720621, 52.1551744], 1],
    // Hamburg by proj4's other DHDN shift (EPSG:4314's), 190 m off unshifted.
    ['DHDN', [3565000, 5933000], [9.97898756, 53.52450888], 3],
    // Meades Ranch, NAD27's origin, at its NAD83 position; 30 m off unshifted.
    ['NAD27', [539551.3727, 4341534.9578], [-98.5421515, 39.22408672], 5],
    // Japan's geodetic origin at its JGD2000 position; 463 m off unshifted.
    ['Tokyo', [-8034.9362, -38283.1856], [139.74135442, 35.65809922], 2],
    ['NTF (Paris, grads)', [600000, 2428000], [2.33650566, 48.85034659], 0.5],
  ];
  for (const [system, xy, expected, allowed] of cases) {
    const wkt = system === 'British' ? BRITISH_GRID_GDAL : SYSTEMS[system];
    const { toLonLat } = await projectionToLonLat(wkt);
    const lonLat = toLonLat(...xy);
    const off = metres(lonLat, expected);
    assert.ok(off <= allowed, `${system}: ${off.toFixed(3)} m off`);
  }
  const { toLonLat } = await projectionToLonLat(SYSTEMS['Antarctic polar']);
  assert.ok(Math.abs(toLonLat(0, 0)[1] + 90) < 1e-9);
});

test('ED50 and Pulkovo 1942 .prj files without a shift get EPSG’s', async () => {
  const INTERNATIONAL = '"International_1924",6378388.0,297.0';
  const KRASOVSKY = '"Krasovsky_1940",6378245.0,298.3';
  const withShift = (wkt, shift) =>
    wkt.replace(/(SPHEROID\[[^\]]*\])/, `$1,TOWGS84[${shift}]`);
  // [.prj as ESRI writes it, x/y in the file, EPSG's 3-parameter shift]
  const cases = [
    [
      // Barcelona; EPSG:1133, ED50 to WGS 84 (1). 154 m off unshifted.
      projcs(
        'ED_1950_UTM_Zone_31N',
        GCS('GCS_European_1950', 'D_European_1950', INTERNATIONAL),
        'Transverse_Mercator',
        TM(3, 0.9996, 500000, 0),
      ),
      [430000, 4580000],
      '-87,-98,-121',
    ],
    [
      // Moscow; EPSG:1254, Pulkovo 1942 to WGS 84 (1). 117 m off unshifted.
      projcs(
        'Pulkovo_1942_GK_Zone_7',
        GCS('GCS_Pulkovo_1942', 'D_Pulkovo_1942', KRASOVSKY),
        'Gauss_Kruger',
        TM(39, 1, 7500000, 0),
      ),
      [7413000, 6180000],
      '28,-130,-95',
    ],
  ];
  for (const [wkt, xy, shift] of cases) {
    const read = (await projectionToLonLat(wkt)).toLonLat(...xy);
    const expected = (await projectionToLonLat(withShift(wkt, shift))).toLonLat(
      ...xy,
    );
    // The same datum under a name outside the table: no shift.
    const unlisted = wkt.replace(/DATUM\["D_/, 'DATUM["D_Unlisted_');
    const unshifted = (await projectionToLonLat(unlisted)).toLonLat(...xy);
    assert.ok(metres(read, expected) < 0.01, projectionName(wkt));
    assert.ok(metres(unshifted, expected) > 100, 'the shift matters here');
  }
});

test('a .prj wrapping a projected system converts; one naming none is refused', async () => {
  const shp = polygonShp([square(530000, 180000)]);
  const vertical =
    'VERT_CS["ODN height",VERT_DATUM["Ordnance Datum Newlyn",2005],UNIT["metre",1]]';
  const UTM32 = projcs(
    'WGS_1984_UTM_Zone_32N',
    WGS84,
    'Transverse_Mercator',
    TM(9, 0.9996, 500000, 0),
  );
  const BOUND = `BOUNDCRS[SOURCECRS[PROJCRS["WGS 84 / UTM zone 32N",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]]],PRIMEM["Greenwich",0,ANGLEUNIT["degree",0.0174532925199433]]],CONVERSION["UTM zone 32N",METHOD["Transverse Mercator",ID["EPSG",9807]],PARAMETER["Latitude of natural origin",0,ANGLEUNIT["degree",0.0174532925199433]],PARAMETER["Longitude of natural origin",9,ANGLEUNIT["degree",0.0174532925199433]],PARAMETER["Scale factor at natural origin",0.9996,SCALEUNIT["unity",1]],PARAMETER["False easting",500000,LENGTHUNIT["metre",1]],PARAMETER["False northing",0,LENGTHUNIT["metre",1]]],CS[Cartesian,2],AXIS["easting",east,ORDER[1],LENGTHUNIT["metre",1]],AXIS["northing",north,ORDER[2],LENGTHUNIT["metre",1]]]],TARGETCRS[GEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]]],PRIMEM["Greenwich",0,ANGLEUNIT["degree",0.0174532925199433]],CS[ellipsoidal,2],AXIS["latitude",north,ORDER[1],ANGLEUNIT["degree",0.0174532925199433]],AXIS["longitude",east,ORDER[2],ANGLEUNIT["degree",0.0174532925199433]]]],ABRIDGEDTRANSFORMATION["WGS 84 to WGS 84",METHOD["Geocentric translations (geog2D domain)",ID["EPSG",9603]],PARAMETER["X-axis translation",0,ID["EPSG",8605]],PARAMETER["Y-axis translation",0,ID["EPSG",8606]],PARAMETER["Z-axis translation",0,ID["EPSG",8607]]]]`;
  // [.prj, x/y, where it belongs, the system named]
  const cases = [
    [
      `COMPD_CS["OSGB 1936 / British National Grid + ODN height",${BRITISH_GRID_GDAL},${vertical}]`,
      [530000, 180000],
      [-0.12835394, 51.50399083],
      'British National Grid',
    ],
    [BOUND, [500000, 5400000], [9, 48.753013], 'UTM zone 32N'],
    [
      UTM32.replace(/\[/g, '(').replace(/\]/g, ')'),
      [500000, 5400000],
      [9, 48.753013],
      'WGS 1984 UTM Zone 32N',
    ],
  ];
  for (const [prj, xy, expected, name] of cases) {
    const { shapefiles, systems } = await convertProjectedShapefiles([
      { shp, prj: new TextEncoder().encode(prj) },
    ]);
    assert.deepEqual(systems, [name]);
    assert.ok(metres(shapefiles[0].toLonLat(...xy), expected) < 1, name);
  }
  await assert.rejects(
    convertProjectedShapefiles([
      {
        shp,
        prj: new TextEncoder().encode(
          'LOCAL_CS["site grid",LOCAL_DATUM["x",0],UNIT["metre",1]]',
        ),
      },
    ]),
    (error) =>
      error instanceof GeoImportError &&
      error.message ===
        'That Shapefile’s coordinate system, site grid, cannot be converted to longitude and latitude.' &&
      error.values.system === 'site grid',
  );
});

test('a datum shift is added only where the .prj has none', () => {
  assert.match(
    withDatumShift(SYSTEMS.DHDN),
    /DATUM\["D_Deutsches_Hauptdreiecksnetz",SPHEROID\[[^\]]*\],TOWGS84\[598\.1,73\.7,418\.2,0\.202,0\.045,-2\.455,6\.7\]\]/,
  );
  const own = SYSTEMS.DHDN.replace(
    '299.1528128]',
    '299.1528128],TOWGS84[1,2,3,0,0,0,0]',
  );
  assert.equal(withDatumShift(own), own);
  assert.equal(withDatumShift(SYSTEMS.UTM), SYSTEMS.UTM);
  // Well-known text 2 says its shifts its own way; it passes unchanged.
  const wkt2 =
    'PROJCRS["x",BASEGEOGCRS["DHDN",DATUM["Deutsches Hauptdreiecksnetz"]]]';
  assert.equal(withDatumShift(wkt2), wkt2);
});

test('a .prj proj4 cannot read is refused with its system’s name', async () => {
  const winkel = projcs('World_Winkel_Tripel_NGS', WGS84, 'Winkel_Tripel', {
    False_Easting: 0,
    False_Northing: 0,
    Central_Meridian: 0,
    Standard_Parallel_1: 50.467,
  });
  for (const wkt of [winkel, 'PROJCS["World_Winkel_Tripel_NGS", broken']) {
    await assert.rejects(
      projectionToLonLat(wkt),
      (error) =>
        error instanceof GeoImportError &&
        error.message ===
          'That Shapefile’s coordinate system, World Winkel Tripel NGS, cannot be converted to longitude and latitude.' &&
        error.values.system === 'World Winkel Tripel NGS',
    );
  }
});

test('proj4 loads only when a projected file arrives', () => {
  for (const name of [
    'geoImportProjection.js',
    'geoImportShapefile.js',
    'geoFileImport.js',
  ]) {
    const source = readFileSync(new URL(name, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /^\s*import\b[^;]*['"]proj4['"]/m, name);
  }
  assert.match(
    readFileSync(new URL('geoImportProjection.js', import.meta.url), 'utf8'),
    /await import\('proj4'\)/,
  );
});

// ---- through the import ---------------------------------------------------

/** A `.shp` of polygons, one ring each, written clockwise as Shapefiles are. */
function polygonShp(rings) {
  const records = rings.map((ring) => {
    const out = new DataView(new ArrayBuffer(48 + ring.length * 16));
    out.setInt32(0, 5, true);
    out.setInt32(36, 1, true);
    out.setInt32(40, ring.length, true);
    ring.forEach(([x, y], i) => {
      out.setFloat64(48 + i * 16, x, true);
      out.setFloat64(56 + i * 16, y, true);
    });
    return out;
  });
  const length = 100 + records.reduce((n, r) => n + 8 + r.byteLength, 0);
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 9994, false);
  view.setInt32(24, length / 2, false);
  view.setInt32(28, 1000, true);
  view.setInt32(32, 5, true);
  let offset = 100;
  records.forEach((record, i) => {
    view.setInt32(offset, i + 1, false);
    view.setInt32(offset + 4, record.byteLength / 2, false);
    bytes.set(new Uint8Array(record.buffer), offset + 8);
    offset += 8 + record.byteLength;
  });
  return bytes;
}

/** A clockwise square of `size` metres with its south-west corner at x/y. */
const square = (x, y, size = 1000) => [
  [x, y],
  [x, y + size],
  [x + size, y + size],
  [x + size, y],
  [x, y],
];

function importViewer() {
  const viewer = {
    entities: { add: () => ({}), remove: () => {} },
    dataSources: { add: async () => {}, remove: () => {} },
    scene: { requestRender: () => {} },
  };
  bindFakeGroundRenderer(viewer, {
    west: -180,
    south: -90,
    east: 180,
    north: 90,
  });
  return viewer;
}

/** The zipped parts of one Shapefile, as picking them together makes it. */
const zipped = (name, parts) =>
  shapefilePartsFile({
    name: `${name}.zip`,
    shapefileParts: Object.fromEntries(
      Object.entries(parts).map(([ext, data]) => [
        ext,
        new File([data], `${name}.${ext}`),
      ]),
    ),
  });

test('a Shapefile on British National Grid imports converted, and says so', async () => {
  const london = polygonShp([square(530000, 180000)]);
  const prj = new TextEncoder().encode(BRITISH_GRID_GDAL);
  const loaded = await loadGeoFile(
    await zipped('british_grid_sample', { shp: london, prj }),
    { viewer: importViewer() },
  );
  try {
    assert.equal(loaded.format, 'shp');
    assert.equal(loaded.entityCount, 1);
    assert.equal(loaded.convertedFrom, 'British National Grid');
  } finally {
    loaded.revoke();
  }
  // The corner lands in London.
  const { toLonLat } = await projectionToLonLat(BRITISH_GRID_GDAL);
  const { geojson } = shapefilesToGeoJson([{ shp: london, prj, toLonLat }]);
  const ring = geojson.features[0].geometry.coordinates[0];
  assert.ok(
    ring.some((point) => metres(point, [-0.12835394, 51.50399083]) < 0.1),
  );
  // A file in longitude and latitude says nothing of a conversion.
  const plain = await loadGeoFile(
    await zipped('plain', { shp: polygonShp([square(0, 0, 1)]) }),
    { viewer: importViewer() },
  );
  try {
    assert.equal(plain.convertedFrom, null);
  } finally {
    plain.revoke();
  }
});

test('an unreadable .prj, or metres with no .prj, are still refused', async () => {
  const viewer = importViewer();
  const shp = polygonShp([square(530000, 180000)]);
  const winkel = new TextEncoder().encode(
    'PROJCS["World_Winkel_Tripel_NGS",GEOGCS["GCS_WGS_1984"],PROJECTION["Winkel_Tripel"]]',
  );
  await assert.rejects(
    loadGeoFile(await zipped('world', { shp, prj: winkel }), { viewer }),
    /coordinate system, World Winkel Tripel NGS, cannot be converted/,
  );
  await assert.rejects(
    loadGeoFile(await zipped('noprj', { shp }), { viewer }),
    /That Shapefile uses projected coordinates but has no \.prj file to convert them from\./,
  );
});
