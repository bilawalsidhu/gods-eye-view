import test from 'node:test';
import assert from 'node:assert/strict';
import { orbitalDestination } from './cockpitOrbital.js';
import {
  RADAR_SWATH_SPREAD,
  bandEdges,
  bandPolygons,
  groundRangeKm,
  initialBearingDeg,
  offNadirForIncidenceDeg,
  polygonHoldsPole,
  sunAboveHorizon,
  swathBands,
  terminatorOffsetKm,
  trackBreaks,
} from './cockpitSwath.js';
import { sunPositionFixed } from './geo/celestial.js';
import { loadImagingSensors } from './data/imagingSensors.js';
import { standardSwathKm } from './layers/satellites/sensors.js';

const near = (actual, expected, tolerance, label) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label ?? ''} ${actual} vs ${expected} ±${tolerance}`,
  );

const R_KM = 6371.0088;

/** Great-circle distance between two `{latitude, longitude}` points, km. */
function greatCircleKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.sqrt(h));
}

/** A track along a great circle: `count` points `stepKm` apart, 6 s apart. */
function greatCircleTrack({
  lat,
  lon,
  bearingDeg,
  startKm = 0,
  stepKm,
  count,
}) {
  return Array.from({ length: count }, (_, i) => {
    const point = orbitalDestination(
      lat,
      lon,
      bearingDeg,
      (startKm + i * stepKm) * 1000,
    );
    return { latitude: point.lat, longitude: point.lon, atMs: i * 6000 };
  });
}

const lonSpan = (quad) => {
  const lons = quad.map((point) => point.longitude);
  return Math.max(...lons) - Math.min(...lons);
};

test('groundRangeKm matches the spherical formula', () => {
  near(groundRangeKm(617e3, 45), 651, 2, 'WorldView-3 at 45°');
  assert.equal(groundRangeKm(617e3, 0), 0);
  // From 617 km the limb is at asin(R / (R + h)) ≈ 65.7° off nadir.
  assert.equal(groundRangeKm(617e3, 70), null, 'past the limb');
  assert.equal(groundRangeKm(Number.NaN, 30), null);
  assert.equal(groundRangeKm(617e3, null), null);
});

test('offNadirForIncidenceDeg inverts at Sentinel-1 height', () => {
  near(offNadirForIncidenceDeg(693e3, 46), 40.5, 0.3);
  assert.equal(offNadirForIncidenceDeg(693e3, 0), 0);
  assert.equal(offNadirForIncidenceDeg(null, 30), null);
});

const SENTINEL_2 = {
  type: 'multispectral',
  imagingMode: 'continuous_pushbroom',
  modes: [{ swathKm: 290 }],
  narrowestSwathKm: 290,
  maxOffNadirDeg: null,
  tasked: false,
  needsDaylight: true,
};
const WORLDVIEW_3 = {
  type: 'multispectral',
  imagingMode: 'tasked_agile',
  modes: [{ swathKm: 13.1 }],
  narrowestSwathKm: 13.1,
  maxOffNadirDeg: 45,
  tasked: true,
  needsDaylight: true,
};
const SENTINEL_1 = {
  type: 'SAR',
  imagingMode: 'side_looking_sar',
  modes: [
    { swathKm: 80 },
    { swathKm: 250, incidenceDeg: [29.1, 46] },
    { swathKm: 400 },
  ],
  narrowestSwathKm: 80,
  standardMode: 1,
  lookSide: 'right',
  usualLookSide: null,
  incidenceDeg: [18.3, 47],
  maxOffNadirDeg: 41.3,
  tasked: false,
  needsDaylight: false,
};
const GOES = {
  type: 'multispectral',
  imagingMode: 'geostationary',
  modes: [{ swathKm: 1000 }],
  narrowestSwathKm: 1000,
  tasked: false,
  needsDaylight: false,
};

test('swathBands: a pushbroom sensor has a centred swath and no reach', () => {
  const bands = swathBands(SENTINEL_2, 786e3);
  assert.deepEqual(bands.swath, [{ fromKm: -145, toKm: 145 }]);
  assert.deepEqual(bands.reach, []);
  assert.equal(bands.tasked, false);
  assert.equal(bands.needsDaylight, true);
  // No mode: a non-radar sensor is drawn as a pushbroom.
  const { imagingMode, ...bare } = SENTINEL_2;
  assert.equal(imagingMode, 'continuous_pushbroom');
  assert.deepEqual(swathBands(bare, 786e3).swath, [
    { fromKm: -145, toKm: 145 },
  ]);
});

test('swathBands: an agile sensor reaches as far as it points', () => {
  const bands = swathBands(WORLDVIEW_3, 617e3);
  assert.deepEqual(bands.swath, [{ fromKm: -6.55, toKm: 6.55 }]);
  assert.equal(bands.reach.length, 1);
  near(bands.reach[0].fromKm, -651, 2);
  near(bands.reach[0].toKm, 651, 2);
  assert.equal(bands.tasked, true);
  // A pointable pushbroom reaches too.
  const pointed = swathBands({ ...SENTINEL_2, maxOffNadirDeg: 25 }, 645e3);
  assert.equal(pointed.reach.length, 1);
});

test('swathBands: a right-looking radar draws to its right', () => {
  const bands = swathBands(SENTINEL_1, 693e3);
  assert.equal(bands.swath.length, 1);
  const [swath] = bands.swath;
  assert.ok(swath.fromKm > 0 && swath.toKm > swath.fromKm);
  // IW: 29.1° to 46° incidence, about 250 km of ground.
  near(swath.toKm - swath.fromKm, 250, 30, 'IW width');
  assert.equal(bands.reach.length, 1);
  const [reach] = bands.reach;
  assert.ok(reach.fromKm > 0 && reach.fromKm < swath.fromKm);
  assert.ok(reach.toKm >= swath.toKm);
  assert.equal(bands.needsDaylight, false);
  // Left-looking: the same strip mirrored.
  const left = swathBands({ ...SENTINEL_1, lookSide: 'left' }, 693e3);
  assert.deepEqual(left.swath, [{ fromKm: -swath.toKm, toKm: -swath.fromKm }]);
  // Without the standard mode's own incidence: Reach only.
  for (const sensor of [
    { ...SENTINEL_1, standardMode: null },
    { ...SENTINEL_1, standardMode: 0 },
  ]) {
    const plain = swathBands(sensor, 693e3);
    assert.deepEqual(plain.swath, [], 'no swath placed');
    assert.equal(plain.reach.length, 1);
  }
});

test('swathBands: a radar mode placeable anywhere in a wider range draws Reach only', () => {
  // A 30 km Stripmap that can sit anywhere from 20° to 45° incidence: ~290 km.
  const stripmap = {
    ...SENTINEL_1,
    lookSide: 'both',
    usualLookSide: 'right',
    modes: [{ swathKm: 30, incidenceDeg: [20, 45] }],
    narrowestSwathKm: 30,
    standardMode: 0,
    incidenceDeg: [15, 60],
  };
  const bands = swathBands(stripmap, 514e3);
  assert.deepEqual(bands.swath, []);
  assert.equal(bands.reach.length, 2);
  // Within the spread it draws: the same span published as ~250 km wide.
  const wide = {
    ...stripmap,
    modes: [{ swathKm: 250, incidenceDeg: [20, 45] }],
  };
  assert.equal(swathBands(wide, 514e3).swath.length, 1);
  // No published width to compare with: no swath.
  const unknown = { ...stripmap, modes: [{ incidenceDeg: [20, 45] }] };
  assert.equal(standardSwathKm({ ...unknown, narrowestSwathKm: null }), null);
  assert.deepEqual(
    swathBands({ ...unknown, narrowestSwathKm: null }, 514e3).swath,
    [],
  );
});

test("every bundled radar's drawn Swath is its mode's published width", async () => {
  const index = await loadImagingSensors();
  const sensors = new Set([
    ...index.byNorad.values(),
    ...index.patterns.map(({ sensor }) => sensor),
  ]);
  const drawn = new Map();
  for (const sensor of sensors) {
    if (sensor.imagingMode !== 'side_looking_sar') continue;
    const [swath] = swathBands(sensor, sensor.altitudeKm * 1000).swath;
    if (!swath) {
      drawn.set(sensor.id, null);
      continue;
    }
    const widthKm = swath.toKm - swath.fromKm;
    const published = standardSwathKm(sensor);
    drawn.set(sensor.id, widthKm);
    assert.ok(
      Math.abs(widthKm / published - 1) <= 0.15,
      `${sensor.id}: drawn ${widthKm.toFixed(0)} km vs ${published} km`,
    );
  }
  for (const id of [
    'terrasar-tandem',
    'cosmo-skymed',
    'csg',
    'alos-2',
    'kompsat-5',
    'iceye',
    'capella',
    'umbra',
    'gaofen-3',
  ])
    assert.equal(drawn.get(id), null, `${id}: Reach only`);
  for (const id of ['sentinel-1', 'nisar', 'rcm', 'alos-4'])
    assert.ok(drawn.get(id) > 0, `${id}: draws its Swath`);
  assert.ok(RADAR_SWATH_SPREAD > 1.15, 'the test holds tighter than the rule');
});

test('swathBands: a radar that looks both ways', () => {
  const both = { ...SENTINEL_1, lookSide: 'both', usualLookSide: 'left' };
  const bands = swathBands(both, 693e3);
  assert.equal(bands.swath.length, 1);
  assert.ok(bands.swath[0].toKm < 0, 'the swath on its usual side');
  assert.equal(bands.reach.length, 2);
  assert.ok(bands.reach.some((band) => band.fromKm > 0));
  assert.ok(bands.reach.some((band) => band.toKm < 0));
  const unknown = swathBands({ ...both, usualLookSide: null }, 693e3);
  assert.deepEqual(unknown.swath, [], 'no usual side: Reach only');
  assert.equal(unknown.reach.length, 2);
});

test('swathBands: geostationary, and radar without its geometry, draw nothing', () => {
  for (const sensor of [
    GOES,
    { ...SENTINEL_1, imagingMode: null },
    { ...SENTINEL_1, lookSide: null },
    { ...SENTINEL_1, incidenceDeg: null },
    null,
  ]) {
    const bands = swathBands(sensor, 693e3);
    assert.deepEqual(bands.swath, []);
    assert.deepEqual(bands.reach, []);
  }
});

test('bandEdges offsets to the right of flight', () => {
  const track = greatCircleTrack({
    lat: -1,
    lon: 10,
    bearingDeg: 0,
    stepKm: 40,
    count: 4,
  });
  const edges = bandEdges(track, { fromKm: -50, toKm: 100 });
  assert.equal(edges.from.length, track.length);
  track.forEach((point, i) => {
    // Northbound: the right is east.
    assert.ok(edges.to[i].longitude > point.longitude);
    assert.ok(edges.from[i].longitude < point.longitude);
    near(greatCircleKm(point, edges.to[i]), 100, 0.01);
    near(greatCircleKm(point, edges.from[i]), 50, 0.01);
  });
  assert.equal(bandEdges(track.slice(0, 1), { fromKm: 0, toKm: 1 }), null);
  assert.equal(bandEdges(null, { fromKm: 0, toKm: 1 }), null);
});

test('the initial bearing reads clockwise from north', () => {
  const at = (lat, lon) => ({ latitude: lat, longitude: lon });
  near(initialBearingDeg(at(0, 0), at(1, 0)), 0, 1e-9);
  near(initialBearingDeg(at(0, 0), at(0, 1)), 90, 1e-9);
  near(initialBearingDeg(at(0, 0), at(-1, 0)), 180, 1e-9);
  near(initialBearingDeg(at(0, 0), at(0, -1)), 270, 1e-9);
  near(initialBearingDeg(at(0, 179.5), at(0, -179.5)), 90, 1e-9);
});

test('a pole inside a polygon is found, and only then', () => {
  const ring = (lat) =>
    [0, 90, 180, 270].map((lon) => ({ latitude: lat, longitude: lon }));
  assert.equal(polygonHoldsPole(ring(85)), true);
  assert.equal(polygonHoldsPole(ring(-85)), true);
  const cell = [
    [80, 10],
    [80, 20],
    [70, 20],
    [70, 10],
  ].map(([latitude, longitude]) => ({ latitude, longitude }));
  assert.equal(polygonHoldsPole(cell), false);
});

test('bandPolygons draws a band as one polygon, edge out and back', () => {
  const track = greatCircleTrack({
    lat: 10,
    lon: 20,
    bearingDeg: 30,
    stepKm: 40,
    count: 6,
  });
  const edges = bandEdges(track, { fromKm: -145, toKm: 145 });
  const polygons = bandPolygons(edges);
  assert.equal(polygons.length, 1);
  const [polygon] = polygons;
  assert.equal(polygon.start, 0);
  assert.equal(polygon.end, track.length - 1);
  assert.deepEqual(polygon.ring, [...edges.from, ...[...edges.to].reverse()]);
});

test('bandPolygons splits a band where its steps change state', () => {
  const track = greatCircleTrack({
    lat: 0,
    lon: 0,
    bearingDeg: 90,
    stepKm: 40,
    count: 11,
  });
  const edges = bandEdges(track, { fromKm: -10, toKm: 10 });
  // Steps 0-3 lit, 4-6 dark, 7-9 lit.
  const lit = (i) => i < 4 || i > 6;
  const seen = [];
  const polygons = bandPolygons(edges, {
    keyOf: (i, quad) => {
      seen.push(i);
      assert.deepEqual(quad, [
        edges.from[i],
        edges.from[i + 1],
        edges.to[i + 1],
        edges.to[i],
      ]);
      return lit(i);
    },
  });
  assert.deepEqual(seen, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(
    polygons.map(({ start, end, key }) => [start, end, key]),
    [
      [0, 4, true],
      [4, 7, false],
      [7, 10, true],
    ],
  );
  // Neighbours share their boundary corners: no gap between them.
  for (let k = 1; k < polygons.length; k += 1) {
    const { start } = polygons[k];
    assert.deepEqual(polygons[k].ring[0], edges.from[start]);
    assert.deepEqual(
      polygons[k - 1].ring.at(-1),
      edges.to[polygons[k - 1].start],
    );
    assert.ok(polygons[k - 1].ring.includes(edges.from[start]));
  }
});

test('bandPolygons wraps across the antimeridian without a globe-wide ring', () => {
  // Eastbound along the equator from 178°E, past 180°.
  const track = greatCircleTrack({
    lat: 0,
    lon: 178,
    bearingDeg: 90,
    stepKm: 40,
    count: 12,
  });
  assert.ok(
    track.some((point) => point.longitude < 0),
    'crosses 180°',
  );
  const polygons = bandPolygons(bandEdges(track, { fromKm: -145, toKm: 145 }));
  assert.equal(polygons.length, 1);
  const { ring } = polygons[0];
  assert.ok(lonSpan(ring) < 5, `${lonSpan(ring)}°`);
  // Each corner keeps its place on the globe.
  const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;
  const edges = bandEdges(track, { fromKm: -145, toKm: 145 });
  ring
    .slice(0, track.length)
    .forEach((corner, i) =>
      near(wrap(corner.longitude), wrap(edges.from[i].longitude), 1e-9),
    );
});

test('a polar pass keeps every step but the one over the pole', () => {
  // A 98.2° orbit near its highest point, 81.8°N: a great circle from the
  // equator heading 8.2°, every 40 km.
  const track = greatCircleTrack({
    lat: 0,
    lon: 0,
    bearingDeg: 8.2,
    startKm: 6800,
    stepKm: 40,
    count: 161,
  });
  const narrow = bandPolygons(bandEdges(track, { fromKm: -92.5, toKm: 92.5 }));
  assert.equal(narrow.length, 1, 'a narrow swath misses it');
  // 2,330 km wide (MODIS): one edge passes the pole.
  const wide = bandPolygons(bandEdges(track, { fromKm: -1165, toKm: 1165 }));
  assert.equal(wide.length, 2, 'cut at the step over the pole');
  assert.equal(wide[1].start, wide[0].end + 1, 'only that step left out');
  assert.equal(wide[0].start, 0);
  assert.equal(wide[1].end, track.length - 1);
  for (const { ring } of wide) {
    assert.equal(polygonHoldsPole(ring), false);
    assert.ok(lonSpan(ring) <= 180);
  }
});

test('a gap in the track breaks the band', () => {
  const full = greatCircleTrack({
    lat: 0,
    lon: 0,
    bearingDeg: 45,
    stepKm: 40,
    count: 10,
  });
  // Samples 4 and 5 failed to propagate.
  const track = full.filter((_, i) => i !== 4 && i !== 5);
  const breaks = trackBreaks(track, 6000);
  assert.deepEqual(breaks, [4], 'the first point after the gap');
  const edges = bandEdges(track, { fromKm: -145, toKm: 145 }, { breaks });
  const polygons = bandPolygons(edges, { breaks });
  assert.deepEqual(
    polygons.map(({ start, end }) => [start, end]),
    [
      [0, 3],
      [4, track.length - 1],
    ],
    'none bridges the gap',
  );
  // Either side of the gap the edges stay square to their own run.
  near(greatCircleKm(track[3], edges.to[3]), 145, 0.01);
  near(initialBearingDeg(track[3], edges.to[3]), 135, 0.5);
  assert.deepEqual(trackBreaks(full, 6000), []);
});

test('sunAboveHorizon reads the Sun against the local vertical', () => {
  const sun = { x: 1.5e11, y: 0, z: 0 };
  assert.equal(sunAboveHorizon({ latitude: 0, longitude: 0 }, sun), true);
  assert.equal(sunAboveHorizon({ latitude: 0, longitude: 180 }, sun), false);
  assert.equal(sunAboveHorizon({ latitude: 10, longitude: 89 }, sun), true);
  assert.equal(sunAboveHorizon({ latitude: 10, longitude: 91 }, sun), false);
});

test('terminatorOffsetKm finds where the day/night line crosses the line across the track', () => {
  // The March equinox at noon UTC: the dusk line runs near 90°E.
  const sun = sunPositionFixed(Date.UTC(2026, 2, 20, 12));
  // Northbound at 88°E: the line lies a little east, to the right.
  const point = { latitude: 10, longitude: 88 };
  const km = terminatorOffsetKm(point, 0, sun);
  assert.ok(km > 0 && km < 500, String(km));
  const lit = (offsetKm) => {
    const at = orbitalDestination(
      10,
      88,
      offsetKm > 0 ? 90 : 270,
      Math.abs(offsetKm) * 1000,
    );
    return sunAboveHorizon({ latitude: at.lat, longitude: at.lon }, sun);
  };
  assert.equal(lit(km - 1), true, 'day just before it');
  assert.equal(lit(km + 1), false, 'night just past it');
  // Southbound, the same line is to the left.
  near(terminatorOffsetKm(point, 180, sun), -km, 1e-6, 'mirrored');
  // Along an eastbound equator the line across the track is a meridian,
  // parallel to the day/night line: a crossing is far off, or none.
  const along = terminatorOffsetKm({ latitude: 0, longitude: 60 }, 90, sun);
  assert.ok(along === null || Math.abs(along) > 5000, String(along));
});

test('bandEdges with splitKmAt adds a line held within the band', () => {
  const track = [0, 1, 2].map((i) => ({ latitude: i, longitude: 0 }));
  const band = { fromKm: -100, toKm: 100 };
  const edges = bandEdges(track, band, {
    splitKmAt: (i) => [-500, 20, null][i],
  });
  assert.deepEqual(edges.splitKm, [-100, 20, -100]);
  assert.deepEqual(edges.split[0], edges.from[0]);
  assert.deepEqual(edges.split[2], edges.from[2]);
  near(greatCircleKm(edges.split[1], edges.from[1]), 120, 1e-6);
  assert.equal(bandEdges(track, band).split, undefined);
});
