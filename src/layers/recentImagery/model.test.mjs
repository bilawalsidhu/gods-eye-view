import test from 'node:test';
import assert from 'node:assert/strict';

import {
  boxForSite,
  boxFromPin,
  boxesOverlap,
  lonSpanDeg,
  maxCloudPercent,
  withinMaxCloud,
  nonCrossingBoxes,
  boxSideKm,
  coverageFor,
  boxCentre,
  dequantizeBox,
  fitCentreLat,
  fitViewHeightM,
  formatCandidateReadout,
  gibsTemplate,
  groupGranulesByDay,
  hlsDaysOver,
  mergeCandidates,
  parseCandidateKey,
  quantizeBox,
  rankLatest,
  thumbnailOrder,
  utcDay,
  validateBox,
  sizeRefusal,
  tenMetreAllowed,
  viirsCandidates,
  wvsSnapshotUrl,
  boxViewHeightM,
  boxViewFrame,
  isClearDay,
  lookbackWindow,
  olderClearDays,
  olderDaysToMeasure,
  siteCloudPct,
  siteKeyOf,
} from './model.js';
import { BOX, candidate } from './testDoubles.mjs';
import { READOUT_WORDS } from './display.js';

function granule(overrides = {}) {
  return {
    id: 'g',
    product: 'S30',
    timeStart: '2026-09-18T17:12:00.000Z',
    timeEnd: '2026-09-18T17:12:30.000Z',
    cloud: 12,
    footprint: null,
    ...overrides,
  };
}

function hls(product, day, clouds, extra = {}) {
  const granules = clouds.map((cloud, index) =>
    granule({
      id: `${product}-${day}-${index}`,
      product,
      timeStart: `${day}T17:1${index}:00.000Z`,
      timeEnd: `${day}T17:1${index}:30.000Z`,
      cloud,
    }),
  );
  return { ...groupGranulesByDay(granules)[0], ...extra };
}

test('a whole-globe view is refused for its size, not for reaching the poles', () => {
  const globe = validateBox({ west: -180, south: -90, east: 180, north: 90 });
  assert.equal(globe.reason, 'too-large');
  assert.match(globe.message, /^Box is [\d,]+ km wide · limit 1,000 km$/);
});

test('boxesOverlap: shared ground, edges included, across the dateline both ways', () => {
  assert.equal(boxesOverlap(BOX, BOX), true);
  assert.equal(
    boxesOverlap(BOX, { west: -97.7, south: 30.3, east: -97.6, north: 30.4 }),
    true,
    'touching corners overlap',
  );
  assert.equal(
    boxesOverlap(BOX, { west: 30.4, south: 50.4, east: 30.6, north: 50.5 }),
    false,
  );
  const fiji = { west: 179, south: -18, east: -177, north: -17 };
  assert.equal(
    boxesOverlap(fiji, { west: -178, south: -17.5, east: -176, north: -16 }),
    true,
  );
  assert.equal(
    boxesOverlap({ west: 178, south: -18, east: 179.5, north: -17 }, fiji),
    true,
  );
  assert.equal(
    boxesOverlap(fiji, { west: 0, south: -18, east: 1, north: -17 }),
    false,
  );
  assert.equal(boxesOverlap(BOX, null), false);
});

test('validateBox refuses polar, degenerate, invalid and oversized boxes, and accepts a short dateline arc', () => {
  const reason = (box) => validateBox(box).reason;
  const dateline = validateBox({ west: 179, south: 0, east: -179, north: 1 });
  assert.equal(dateline.ok, true);
  assert.equal(dateline.box.west, 179);
  assert.equal(dateline.box.east, -179);
  assert.equal(
    reason({ west: 170, south: 0, east: -170, north: 1 }),
    'too-large',
    'a 20° dateline arc is still over the 1,000 km cap',
  );
  assert.equal(
    reason({ west: 180, south: 0, east: -180, north: 1 }),
    'degenerate',
  );
  assert.equal(
    reason({ west: 0, south: 84, east: 0.5, north: 85.05111 }),
    'polar',
  );
  assert.equal(
    reason({ west: 0, south: -85.0512, east: 0.5, north: -84 }),
    'polar',
  );
  // Refusals fit the one-line notice.
  assert.equal(
    validateBox({ west: 0, south: 84, east: 0.5, north: 85.05111 }).message,
    'Imagery stops at ±85.05° latitude',
  );
  assert.equal(
    validateBox({ west: 0, south: 84.9, east: 0.05, north: 85 }).ok,
    true,
  );
  assert.equal(
    reason({ west: 10, south: 10, east: 10, north: 11 }),
    'degenerate',
  );
  assert.equal(
    reason({ west: Infinity, south: 0, east: 1, north: 1 }),
    'invalid',
  );
  assert.equal(reason({ west: -181, south: 0, east: 1, north: 1 }), 'invalid');
  assert.equal(reason(undefined), 'invalid');
  // The cap is 1,000 km a side, and the refusal says how big the box is.
  const tall = validateBox({ west: 0, south: 0, east: 0.1, north: 10 });
  assert.equal(tall.reason, 'too-large');
  assert.equal(tall.message, 'Box is 1,113 km wide · limit 1,000 km');
  assert.equal(
    reason({ west: 0, south: 0, east: 10, north: 0.1 }),
    'too-large',
  );
  assert.equal(validateBox({ west: 0, south: 0, east: 8, north: 8 }).ok, true);
  assert.equal(
    sizeRefusal('View', 2400),
    'View is 2,400 km wide · limit 1,000 km',
  );
  // Latitudes are ordered; longitudes are never swapped.
  assert.deepEqual(
    validateBox({ west: -97.8, south: 30.3, east: -97.7, north: 30.2 }).box,
    BOX,
  );
});

test('ZOOM IN: the height whose top-down view is 400 km wide, clamped to 5–400 km; a box centre', () => {
  const near = (actual, expected, label) =>
    assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: ${actual}`);
  // A 1000 × 500 canvas with Cesium's 60° horizontal FOV: tan(fovy / 2) is
  // tan(30°) / 2, so the view is 2 · h · tan(30°) wide.
  const fovy = 2 * Math.atan(Math.tan(Math.PI / 6) / 2);
  const height = fitViewHeightM({ width: 1000, height: 500, fovy });
  near(height, 400_000 / (2 * Math.tan(Math.PI / 6)), 'wide canvas');
  near(
    2 * height * Math.tan(fovy / 2) * 2,
    400_000,
    'the view at that height is 400 km wide',
  );
  // A tall canvas would need more than 400 km; a very wide one less than 5.
  assert.equal(
    fitViewHeightM({ width: 200, height: 1000, fovy: Math.PI / 3 }),
    400_000,
  );
  assert.equal(fitViewHeightM({ width: 1000, height: 500, fovy: 3.1 }), 5_000);
  // No canvas or FOV: a square 60° view.
  near(
    fitViewHeightM({ width: 0, height: 0, fovy: undefined }),
    400_000 / (2 * Math.tan(Math.PI / 6)),
    'fallback',
  );
  assert.deepEqual(boxCentre({ west: 0, south: 0, east: 20, north: 10 }), {
    lon: 10,
    lat: 5,
  });
  assert.deepEqual(boxCentre({ west: 179, south: 0, east: -179, north: 2 }), {
    lon: 180,
    lat: 1,
  });
  assert.equal(boxCentre(null), null);
});

test('fitCentreLat keeps the fitted view inside ±85.05°', () => {
  assert.equal(fitCentreLat(50, 400_000, Math.PI / 3), 50);
  assert.ok(Math.abs(fitCentreLat(88, 400_000, Math.PI / 3) - 82.954) < 1e-3);
  assert.ok(Math.abs(fitCentreLat(-88, 400_000, Math.PI / 3) + 82.954) < 1e-3);
  assert.equal(
    fitCentreLat(88, 400_000),
    fitCentreLat(88, 400_000, Math.PI / 3),
    'without a FOV, a 60° view',
  );
});

test('box width is the longitude span at the mid-latitude; a dateline box uses the short arc', () => {
  const equator = boxSideKm({ west: 0, south: -0.5, east: 1, north: 0.5 });
  assert.ok(Math.abs(equator.width - 111.32) < 1e-6);
  assert.ok(Math.abs(equator.height - 111.32) < 1e-6);
  const north = boxSideKm({ west: 0, south: 59.5, east: 1, north: 60.5 });
  assert.ok(north.width > 55 && north.width < 56.5, String(north.width));
  const nearlyGlobal = { west: -179.9, south: 30, east: 179.9, north: 30.1 };
  assert.ok(boxSideKm(nearlyGlobal).width > 30000);
  assert.equal(validateBox(nearlyGlobal).reason, 'too-large');
  const crossing = boxSideKm({
    west: 179,
    south: -0.5,
    east: -179,
    north: 0.5,
  });
  assert.ok(Math.abs(crossing.width - 222.64) < 0.01, String(crossing.width));
});

test('boxFromPin builds a 15 km square within 2% at any latitude and refuses what cannot validate', () => {
  for (const [lon, lat] of [
    [-97.75, 30.27],
    [18.07, 59.33],
    [0, 0],
    [-70, -45],
  ]) {
    const box = boxFromPin(lon, lat);
    const { width, height } = boxSideKm(box);
    assert.ok(Math.abs(width - 15) < 0.3, `width ${width} at ${lat}`);
    assert.ok(Math.abs(height - 15) < 0.3, `height ${height} at ${lat}`);
    assert.ok(Math.abs((box.west + box.east) / 2 - lon) < 1e-9);
  }
  assert.ok(Math.abs(boxSideKm(boxFromPin(10, 10, 50)).width - 50) < 1);
  assert.equal(boxFromPin(NaN, 0), null);
  assert.equal(boxFromPin(0, 0, 5000), null, 'over the cap');
  assert.equal(boxFromPin(181, 0), null, 'longitude out of range');
  assert.equal(
    boxFromPin(0, 0, 400000),
    null,
    'half-width of 90 degrees or more',
  );
  assert.equal(boxFromPin(0, 89), null, 'clamped to a degenerate polar box');
  assert.equal(boxFromPin(0, 85.04).north, 85.0511, 'clamped, still valid');
});

test('a site box is its outline padded 7.5% a side, across the dateline too', () => {
  const site = { west: -97.8, south: 30.2, east: -97.6, north: 30.4 };
  const { box, centred } = boxForSite(site);
  assert.equal(centred, false);
  for (const [edge, value] of Object.entries({
    west: -97.815,
    south: 30.185,
    east: -97.585,
    north: 30.415,
  }))
    assert.ok(Math.abs(box[edge] - value) < 1e-9, `${edge} ${box[edge]}`);
  // Fiji's outline spans the dateline: the padded box stays the short arc.
  const fiji = boxForSite({
    west: 179.8,
    south: -17,
    east: -179.8,
    north: -16.6,
  });
  assert.ok(fiji.box.west > fiji.box.east, 'still a dateline box');
  assert.ok(Math.abs(fiji.box.west - 179.77) < 1e-9, `west ${fiji.box.west}`);
  assert.ok(Math.abs(fiji.box.east - -179.77) < 1e-9, `east ${fiji.box.east}`);
  assert.equal(validateBox(fiji.box).ok, true);
  // Padding that passes ±180 wraps into the short-arc form.
  const edge = boxForSite({ west: 179.5, south: 0, east: 179.99, north: 0.5 });
  assert.ok(edge.box.west > edge.box.east && edge.box.east < -179.9);
  assert.equal(boxForSite({ west: NaN, south: 0, east: 1, north: 1 }), null);
});

test('a small site grows about its centre to 1 km a side', () => {
  // A data centre about 100 m across.
  const site = { west: 8.68, south: 50.11, east: 8.6814, north: 50.1109 };
  const { box, centred } = boxForSite(site);
  assert.equal(centred, false);
  const { width, height } = boxSideKm(box);
  assert.ok(Math.abs(width - 1) < 0.01, `width ${width}`);
  assert.ok(Math.abs(height - 1) < 0.01, `height ${height}`);
  const centre = boxCentre(box);
  assert.ok(Math.abs(centre.lon - 8.6807) < 1e-9);
  assert.ok(Math.abs(centre.lat - 50.11045) < 1e-9);
  // A long thin dam grows across only; along, it keeps its padding.
  const dam = boxSideKm(
    boxForSite({ west: 10, south: 45, east: 10.05, north: 45.0001 }).box,
  );
  assert.ok(Math.abs(dam.height - 1) < 0.01, `height ${dam.height}`);
  assert.ok(dam.width > 4, `width ${dam.width}`);
  // One point (a zero-size outline) gets the 1 km box too.
  const point = boxSideKm(
    boxForSite({ west: 5, south: 5, east: 5, north: 5 }).box,
  );
  assert.ok(
    Math.abs(point.width - 1) < 0.01 && Math.abs(point.height - 1) < 0.01,
  );
});

test('a site over the size cap gets the largest box allowed, centred on it', () => {
  // About 1,500 km wide.
  const site = { west: -120, south: 35, east: -104, north: 42 };
  const { box, centred } = boxForSite(site);
  assert.equal(centred, true);
  assert.equal(validateBox(box).ok, true);
  const { width, height } = boxSideKm(box);
  assert.ok(width > 999 && height > 999, `${width} × ${height}`);
  const centre = boxCentre(box);
  assert.ok(Math.abs(centre.lon - -112) < 1e-9);
  assert.ok(Math.abs(centre.lat - 38.5) < 1e-9);
  // Its padding alone carries a 960 km site over the cap.
  const padded = boxForSite({ west: 0, south: 0, east: 0.1, north: 8.6 });
  assert.equal(padded.centred, true);
});

test('a site the layer cannot show keeps its box, for the layer to refuse', () => {
  const polar = boxForSite({ west: 10, south: 86, east: 10.2, north: 86.1 });
  assert.equal(polar.centred, false);
  assert.equal(validateBox(polar.box).reason, 'polar');
  // Padding never carries a site inside the limit beyond it.
  const near = boxForSite({ west: 10, south: 85.04, east: 10.1, north: 85.05 });
  assert.equal(validateBox(near.box).ok, true);
});

test('the share-link quantization round-trips', () => {
  const ints = quantizeBox({
    west: -97.812345678,
    south: 30.2,
    east: -97.7,
    north: 30.3999999,
  });
  assert.deepEqual(ints, {
    west: -9781235,
    south: 3020000,
    east: -9770000,
    north: 3040000,
  });
  assert.deepEqual(quantizeBox(dequantizeBox(ints)), ints);
  assert.equal(quantizeBox(null), null);
  assert.equal(dequantizeBox({ west: 'x' }), null);
});

test('days and candidate keys are real UTC calendar days', () => {
  assert.equal(utcDay('2026-09-18T20:00:00-05:00'), '2026-09-19');
  assert.equal(utcDay(new Date(Date.UTC(2026, 0, 1))), '2026-01-01');
  assert.equal(utcDay('2026-02-30'), null);
  assert.equal(utcDay('nope'), null);
  assert.deepEqual(parseCandidateKey('L30:2026-09-10'), {
    product: 'L30',
    day: '2026-09-10',
  });
  assert.equal(parseCandidateKey('X30:2026-09-10'), null);
  assert.equal(parseCandidateKey('S30:2026-02-30'), null);
});

test('granules group into one candidate per product and UTC day, newest first', () => {
  const candidates = groupGranulesByDay([
    granule({ id: 'a', cloud: 12, timeEnd: '2026-09-18T17:12:40Z' }),
    granule({
      id: 'b',
      cloud: 18,
      timeStart: '2026-09-18T17:20:00Z',
      timeEnd: '2026-09-18T17:20:40Z',
    }),
    granule({
      id: 'c',
      cloud: null,
      product: 'L30',
      timeStart: '2026-09-18T16:00:00Z',
      timeEnd: null,
    }),
    granule({ id: 'd', cloud: 3, timeStart: '2026-09-10T17:00:00Z' }),
    granule({ id: 'e', timeStart: 'garbage' }),
    granule({ id: 'f', product: 'nope' }),
  ]);
  assert.deepEqual(
    candidates.map((c) => c.key),
    ['S30:2026-09-18', 'L30:2026-09-18', 'S30:2026-09-10'],
  );
  const [s18, l18] = candidates;
  assert.deepEqual(s18.cloud, { min: 12, max: 18 });
  assert.deepEqual(s18.timeRange, {
    start: '2026-09-18T17:12:00.000Z',
    end: '2026-09-18T17:20:40.000Z',
  });
  assert.equal(s18.availability, 'present');
  assert.equal(l18.cloud, null, 'missing cloud stays unknown');
  assert.equal(l18.timeRange.end, '2026-09-18T16:00:00.000Z');
});

test('VIIRS lists the last 30 UTC days as unprobed full-coverage days', () => {
  const days = viirsCandidates('2026-03-01T13:00:00Z', 3);
  assert.deepEqual(
    days.map((c) => c.key),
    ['VIIRS:2026-03-01', 'VIIRS:2026-02-28', 'VIIRS:2026-02-27'],
  );
  assert.equal(days[0].availability, 'unknown');
  assert.equal(days[0].coverage, 'full');
  assert.equal(viirsCandidates('2026-09-21').length, 30);
  assert.deepEqual(viirsCandidates('bad'), []);
});

test('merging sorts newest day first, then S30, L30, VIIRS, and the first key wins', () => {
  const merged = mergeCandidates([
    viirsCandidates('2026-09-18', 2),
    [hls('L30', '2026-09-18', [5]), hls('S30', '2026-09-17', [5])],
    [hls('S30', '2026-09-18', [7]), hls('S30', '2026-09-18', [99])],
  ]);
  assert.deepEqual(
    merged.map((c) => c.key),
    [
      'S30:2026-09-18',
      'L30:2026-09-18',
      'VIIRS:2026-09-18',
      'S30:2026-09-17',
      'VIIRS:2026-09-17',
    ],
  );
  assert.deepEqual(merged[0].cloud, { min: 7, max: 7 });
});

test('a complete collection keeps its clear day when only the other collection was capped', () => {
  const view = { west: 0.1, south: 0.1, east: 0.9, north: 0.9 };
  const footprint = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  const scene = (product, day, cloud) =>
    granule({
      id: `${product}-${day}`,
      product,
      cloud,
      footprint,
      timeStart: `${day}T17:12:00Z`,
      timeEnd: `${day}T17:14:00Z`,
    });
  const cloudy = Array.from({ length: 10 }, (_, i) =>
    scene('S30', `2026-11-${20 + i}`, 80),
  );
  const candidates = groupGranulesByDay([
    ...cloudy,
    scene('L30', '2026-12-01', 5),
  ]);
  const answer = { candidates, truncated: true, errors: [] };
  const ranked = rankLatest(
    hlsDaysOver({ ...answer, truncatedProducts: ['S30'] }, view),
  );
  assert.equal(ranked.reason, 'clear');
  assert.equal(ranked.candidate.day, '2026-12-01');
  assert.notEqual(rankLatest(hlsDaysOver(answer, view)).reason, 'clear');
});

test("a capped collection's oldest day cuts only its own days, not the other collection's", () => {
  const view = { west: 0.1, south: 0.1, east: 0.9, north: 0.9 };
  const footprint = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  const scene = (product, day, cloud) =>
    granule({
      id: `${product}-${day}`,
      product,
      cloud,
      footprint,
      timeStart: `${day}T17:12:00Z`,
      timeEnd: `${day}T17:14:00Z`,
    });
  // S30 was capped with Dec 2 its oldest day read, clear but maybe partial;
  // L30 came back whole, its clear Dec 1 older than S30's cut.
  const candidates = groupGranulesByDay([
    scene('S30', '2026-12-03', 80),
    scene('S30', '2026-12-02', 4),
    scene('L30', '2026-12-02', 70),
    scene('L30', '2026-12-01', 5),
  ]);
  const days = hlsDaysOver(
    { candidates, truncated: true, truncatedProducts: ['S30'], errors: [] },
    view,
  );
  assert.deepEqual(
    days.map((c) => c.key),
    ['S30:2026-12-03', 'L30:2026-12-02', 'L30:2026-12-01'],
  );
  const ranked = rankLatest(days);
  assert.equal(ranked.reason, 'clear');
  assert.equal(ranked.candidate.key, 'L30:2026-12-01');
});

test('a cloudy footprint whose bounds reach the view but whose polygon does not leaves the day clear', () => {
  const view = { west: 0.03, south: 0.03, east: 1.03, north: 1.03 };
  const scene = (id, cloud, footprint) =>
    granule({
      id,
      cloud,
      footprint,
      timeStart: '2026-12-01T17:12:00Z',
      timeEnd: '2026-12-01T17:14:00Z',
    });
  const clear = scene('clear', 4, [
    [-0.5, -0.5],
    [1.5, -0.5],
    [1.5, 1.5],
    [-0.5, 1.5],
  ]);
  const outside = scene('outside', 80, [
    [0.99, 1.1],
    [1.1, 0.99],
    [1.21, 1.1],
    [1.1, 1.21],
  ]);
  const inside = scene('inside', 80, [
    [0.91, 1.02],
    [1.02, 0.91],
    [1.13, 1.02],
    [1.02, 1.13],
  ]);
  const rankWith = (neighbour) =>
    rankLatest(
      hlsDaysOver(
        {
          candidates: groupGranulesByDay([clear, neighbour]),
        },
        view,
      ),
    );
  assert.equal(rankWith(outside).reason, 'clear');
  assert.notEqual(rankWith(inside).reason, 'clear');
});

test('coverage samples the box corners and centre against the union of footprints', () => {
  const ring = (west, east) => [
    [west, 30],
    [east, 30],
    [east, 31],
    [west, 31],
  ];
  const withRings = (...rings) => ({
    granules: rings.map((footprint) => granule({ footprint })),
  });
  assert.equal(coverageFor(withRings(ring(-98, -97)), BOX), 'full');
  assert.equal(coverageFor(withRings(ring(-98, -97.75)), BOX), 'partial');
  assert.equal(
    coverageFor(withRings(ring(-98, -97.75), ring(-97.75, -97)), BOX),
    'full',
  );
  assert.equal(coverageFor(withRings(null), BOX), 'unknown');
});

test('coverage of a dateline box uses the short arc, not the long way', () => {
  const box = { west: 179, south: 0, east: -179, north: 1 };
  const ring = (west, east, south = -0.1, north = 1.1) => [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
  ];
  const withRings = (...rings) => ({
    granules: rings.map((footprint) => granule({ footprint })),
  });
  assert.equal(
    coverageFor(withRings(ring(178.5, -178.5)), box),
    'full',
    'one footprint that crosses ±180',
  );
  assert.equal(
    coverageFor(withRings(ring(178.9, 180), ring(-180, -178.9)), box),
    'full',
    'a pair split exactly at ±180',
  );
  assert.equal(
    coverageFor(withRings(ring(179, 180)), box),
    'partial',
    'one side does not cover the other',
  );
});

test('START HERE is the newest all-clear HLS day; unknown cloud is never clear', () => {
  const candidates = [
    hls('S30', '2026-09-20', [10, null]),
    hls('S30', '2026-09-19', [5, 21]),
    hls('S30', '2026-09-18', [0, 20]),
  ];
  assert.deepEqual(rankLatest([...candidates].reverse()), {
    candidate: candidates[2],
    reason: 'clear',
    certain: true,
  });
  assert.equal(rankLatest(candidates, { truncated: true }).certain, false);
  // Then the newest cloudy HLS day, then the newest non-empty VIIRS day.
  const cloudy = rankLatest([
    hls('L30', '2026-09-20', [45]),
    hls('S30', '2026-09-19', [null]),
  ]);
  assert.equal(cloudy.candidate.key, 'L30:2026-09-20');
  assert.equal(cloudy.reason, 'cloudy');
  const viirs = viirsCandidates('2026-09-21', 3);
  viirs[0] = { ...viirs[0], availability: 'empty' };
  const empty = { ...hls('S30', '2026-09-21', [0]), availability: 'empty' };
  const overview = rankLatest([empty, ...viirs]);
  assert.equal(overview.candidate.key, 'VIIRS:2026-09-20');
  assert.equal(overview.reason, 'overview');
  assert.equal(rankLatest([]).candidate, null);
});

test('START HERE prefers a day that covers the whole box over a newer sliver', () => {
  const full = (day, clouds) => hls('S30', day, clouds, { coverage: 'full' });
  const sliver = (day, clouds) =>
    hls('S30', day, clouds, { coverage: 'partial' });
  const pick = (list) => {
    const { candidate, reason } = rankLatest(list);
    return `${candidate?.day} ${reason}`;
  };
  assert.equal(
    pick([sliver('2026-09-20', [0]), full('2026-09-18', [10])]),
    '2026-09-18 clear',
  );
  assert.equal(
    pick([full('2026-09-20', [null]), sliver('2026-09-19', [0])]),
    '2026-09-20 cloudy',
  );
  // Unknown coverage (no footprints) counts as whole-box.
  assert.equal(
    pick([
      hls('S30', '2026-09-20', [5], { coverage: 'unknown' }),
      full('2026-09-18', [5]),
    ]),
    '2026-09-20 clear',
  );
  // Only slivers: the newest clear one, then the newest at all.
  assert.equal(
    pick([sliver('2026-09-20', [50]), sliver('2026-09-19', [0])]),
    '2026-09-19 partial',
  );
  assert.equal(
    pick([sliver('2026-09-20', [50]), sliver('2026-09-19', [null])]),
    '2026-09-20 partial',
  );
  assert.equal(
    pick([...viirsCandidates('2026-09-21', 2), sliver('2026-09-19', [70])]),
    '2026-09-19 partial',
    'a sliver still beats the overview',
  );
});

test('the readout is one UTC line with age, sensor, resolution and scene cloud', () => {
  const now = '2026-09-21T12:00:00Z';
  const readout = (granules) =>
    formatCandidateReadout(groupGranulesByDay(granules)[0], now, READOUT_WORDS);
  assert.equal(
    readout([granule({ timeStart: '2026-09-18T17:12:10Z' })]),
    'Sep 18, 2026 17:12Z · 3 days ago · Sentinel-\u20602 via HLS · 30\u00a0m · 12% scene cloud',
  );
  assert.equal(
    readout([
      granule({ id: 'a' }),
      granule({
        id: 'b',
        cloud: 18.4,
        timeStart: '2026-09-18T17:20:00Z',
        timeEnd: '2026-09-18T17:20:30Z',
      }),
    ]),
    'Sep 18, 2026 17:12–17:20Z · 3 days ago · Sentinel-\u20602 via HLS · 30\u00a0m · 12–18% scene cloud',
  );
  assert.equal(
    readout([
      granule({
        product: 'L30',
        cloud: null,
        timeStart: '2026-09-20T16:05:00Z',
        timeEnd: null,
      }),
    ]),
    'Sep 20, 2026 16:05Z · yesterday · Landsat 8/9 via HLS · 30\u00a0m · cloud unknown',
  );
  assert.equal(
    formatCandidateReadout(
      viirsCandidates('2026-09-21', 1)[0],
      now,
      READOUT_WORDS,
    ),
    'Sep 21, 2026 · today · VIIRS NOAA-\u206021 · 250\u00a0m · overview · cloud unknown',
  );
  assert.equal(formatCandidateReadout(null), '');
});

test('GIBS templates put y before x; Worldview snapshots take south,west,north,east', () => {
  assert.equal(
    gibsTemplate('S30', '2026-09-18'),
    'https://gibs-{s}.earthdata.nasa.gov/wmts/epsg3857/best/HLS_S30_Nadir_BRDF_Adjusted_Reflectance/default/2026-09-18/GoogleMapsCompatible_Level12/{z}/{y}/{x}.png',
  );
  assert.equal(
    gibsTemplate('VIIRS', '2026-09-21'),
    'https://gibs-{s}.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA21_CorrectedReflectance_TrueColor/default/2026-09-21/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg',
  );
  assert.match(gibsTemplate('L30', '2026-09-10'), /HLS_L30_.*Level12.*\.png$/);
  assert.throws(() => gibsTemplate('MODIS', '2026-01-01'), /Unknown/);
  assert.equal(
    wvsSnapshotUrl({
      product: 'S30',
      day: '2026-09-18',
      box: BOX,
      width: 256,
      height: 256,
    }),
    'https://wvs.earthdata.nasa.gov/api/v1/snapshot?REQUEST=GetSnapshot&LAYERS=HLS_S30_Nadir_BRDF_Adjusted_Reflectance&CRS=EPSG:4326&TIME=2026-09-18&BBOX=30.2,-97.8,30.3,-97.7&WIDTH=256&HEIGHT=256&FORMAT=image/png',
  );
  assert.throws(
    () => wvsSnapshotUrl({ product: 'S30', day: 'x', box: null }),
    TypeError,
  );
  assert.throws(
    () =>
      wvsSnapshotUrl({
        product: 'S30',
        day: '2026-09-18',
        box: { west: 179, south: 0, east: -179, north: 1 },
        width: 64,
        height: 64,
      }),
    /snapshot cannot cross the dateline/,
  );
});

test('thumbnails load the focused card, then the visible cards outward, then the margins', () => {
  assert.deepEqual(thumbnailOrder(5, 3, 7, 20), [5, 6, 4, 7, 3, 8, 2, 9, 1]);
  assert.deepEqual(thumbnailOrder(19, 17, 19, 20), [19, 18, 17, 16, 15]);
  assert.deepEqual(thumbnailOrder(50, 7, 3, 10), [7, 6, 5, 4, 3, 8, 2, 9, 1]);
  assert.deepEqual(thumbnailOrder(0, 0, 0, 0), []);
});

test('boxFromPin returns the short-arc box for a pin near the dateline', () => {
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  const half = 7.5 / 111.32; // 7.5 km in degrees at the equator, about 0.06737
  const spanOk = (box) => {
    const { width, height } = boxSideKm(box);
    assert.ok(Math.abs(width - 15) < 0.3, `width ${width}`);
    assert.ok(Math.abs(height - 15) < 0.3, `height ${height}`);
    assert.ok(lonSpanDeg(box.west, box.east) < 1, 'never a ~360 degree span');
  };
  // 179.9 and -179.9 are 0.1 degrees from the line: a 15 km box stays on one side.
  for (const lon of [179.9, -179.9]) {
    const box = boxFromPin(lon, 0);
    spanOk(box);
    assert.ok(box.west < box.east, `no wrap needed at ${lon}`);
    assert.ok(near((box.west + box.east) / 2, lon));
  }
  // A pin on the line, or close enough that the box passes it, wraps.
  for (const lon of [180, -180, 179.99, -179.99]) {
    const box = boxFromPin(lon, 0);
    spanOk(box);
    assert.ok(box.west > box.east, `crossing at ${lon}`);
    assert.ok(box.west <= 180 && box.east >= -180, 'edges stay within +-180');
    assert.ok(
      near(
        box.west,
        (lon > 0 || lon === -180 ? Math.abs(lon) : 360 + lon) - half,
      ),
    );
    assert.equal(
      nonCrossingBoxes(box).length,
      2,
      'splits for tiling and Worldview',
    );
    assert.ok(
      Math.abs(
        Math.abs(boxCentre(box).lon) - Math.abs(lon === -180 ? 180 : lon),
      ) < 1e-6,
    );
  }
  // 0 is an ordinary box.
  const mid = boxFromPin(0, 0);
  spanOk(mid);
  assert.ok(mid.west < mid.east && near(mid.west, -half));
  // Off the equator the east-west extent widens but stays a short arc.
  const high = boxFromPin(-179.99, 60);
  spanOk(high);
  assert.ok(high.west > high.east);
});

test('missing imagery edges do not turn into invented zero coordinates', () => {
  for (const value of [null, undefined, '', ' ', false, true]) {
    const box = { west: value, south: 0, east: 1, north: 1 };
    assert.equal(validateBox(box).ok, false);
    assert.equal(validateBox(box).reason, 'invalid');
    assert.equal(boxCentre(box), null);
  }
  assert.equal(validateBox({ west: 0, south: 0, east: 1, north: 1 }).ok, true);
  assert.equal(
    validateBox({ west: '0', south: '0', east: '1', north: '1' }).ok,
    true,
  );
});

test('every edge and every box entry point refuses a missing edge', async () => {
  const blanks = [null, undefined, '', ' ', false, [], {}];
  for (const edge of ['west', 'south', 'east', 'north']) {
    for (const value of blanks) {
      const box = { west: 1, south: 1, east: 2, north: 2, [edge]: value };
      assert.equal(validateBox(box).ok, false, `${edge}=${String(value)}`);
      // A share link with any blank edge decodes to no box.
      assert.equal(dequantizeBox(box), null, `share ${edge}`);
    }
  }
  assert.ok(dequantizeBox({ west: 0, south: 0, east: 100000, north: 100000 }));
});

test('S2 sorts before S30 on the same day', () => {
  const merged = mergeCandidates([
    [hls('S30', '2026-11-29', [5]), hls('S2', '2026-11-29', [5])],
  ]);
  assert.deepEqual(
    merged.map((c) => c.product),
    ['S2', 'S30'],
  );
});

test('START HERE takes a clear S2 day over the same day HLS', () => {
  const result = rankLatest([
    hls('S30', '2026-11-29', [5]),
    hls('S2', '2026-11-29', [5]),
  ]);
  assert.equal(result.candidate.product, 'S2');
  assert.equal(result.reason, 'clear');
});

test('a newer clear HLS day beats an older clear S2 day', () => {
  const result = rankLatest([
    hls('S30', '2026-11-29', [5]),
    hls('S2', '2026-11-27', [5]),
  ]);
  assert.equal(result.reason, 'clear');
  assert.equal(result.candidate.product, 'S30');
});

test('a clear S2 day one day older beats a newer clear HLS day', () => {
  const { candidate, reason } = rankLatest([
    hls('S30', '2026-11-29', [5]),
    hls('S2', '2026-11-28', [5]),
  ]);
  assert.equal(candidate.product, 'S2');
  assert.equal(reason, 'clear');
});

test('prefer mode takes an older clear S2 day', () => {
  const { candidate } = rankLatest(
    [hls('S30', '2026-11-29', [5]), hls('S2', '2026-11-22', [5])],
    { tenMetre: 'prefer' },
  );
  assert.equal(candidate.product, 'S2');
});

test('prefer mode keeps the tier order', () => {
  const { candidate } = rankLatest(
    [hls('S30', '2026-11-29', [5]), hls('S2', '2026-11-28', [95])],
    { tenMetre: 'prefer' },
  );
  assert.equal(candidate.product, 'S30');
});

test('a cloudy S2 day does not beat a newer clear HLS day', () => {
  assert.equal(
    rankLatest([hls('S30', '2026-11-29', [5]), hls('S2', '2026-11-28', [95])])
      .candidate.product,
    'S30',
  );
});

test('the 10 m limit is 200 km', () => {
  const square = (km) => {
    const half = km / 2 / 111.32;
    return { west: -half, east: half, south: -half, north: half };
  };
  assert.equal(tenMetreAllowed(square(199.9)), true);
  assert.equal(tenMetreAllowed(square(200.1)), false);
});

test('the 200 km limit is measured on the share-rounded box and survives a round trip', () => {
  for (const [south, east, allowed] of [
    [-5000, 179662, true],
    [-5000, 179663, false],
    [5995000, 359324, true],
    [5995000, 359325, false],
  ]) {
    const box = dequantizeBox({ west: 0, east, south, north: south + 10000 });
    assert.equal(tenMetreAllowed(box), allowed);
    assert.equal(tenMetreAllowed(dequantizeBox(quantizeBox(box))), allowed);
  }
});

test('the Sentinel-2 10 m readout names L2A, 10 m and the tile cloud', () => {
  assert.equal(
    formatCandidateReadout(
      groupGranulesByDay([
        granule({
          product: 'S2',
          cloud: 7,
          timeStart: '2026-09-20T07:22:45Z',
          timeEnd: '2026-09-20T07:22:45Z',
        }),
      ])[0],
      '2026-09-21T12:00:00Z',
      READOUT_WORDS,
    ),
    'Sep 20, 2026 07:22Z · yesterday · Sentinel-⁠2 L2A · 10 m · 7% tile cloud',
  );
});

test('the height whose top-down view shows a whole box, a little wider than the box', () => {
  const view = {
    width: 1000,
    height: 500,
    fovy: 2 * Math.atan(Math.tan(Math.PI / 6) / 2),
  };
  const halfV = Math.tan(view.fovy / 2);
  const halfH = halfV * 2;
  const kmPerDeg = 111.32;
  for (const box of [
    { west: 51.3, south: 25.1, east: 51.7, north: 25.5 },
    { west: -97.8, south: 30.2, east: -97.79, north: 30.4 },
    { west: 10, south: 59, east: 12, north: 59.2 },
  ]) {
    const km = boxViewHeightM(box, view) / 1000;
    const lat = ((box.south + box.north) / 2) * (Math.PI / 180);
    const wideKm = (box.east - box.west) * kmPerDeg * Math.cos(lat);
    const tallKm = (box.north - box.south) * kmPerDeg;
    // Both sides fit, and the tighter one fills most of the view.
    assert.ok(km * halfH * 2 >= wideKm, `${JSON.stringify(box)} wide`);
    assert.ok(km * halfV * 2 >= tallKm, `${JSON.stringify(box)} tall`);
    const fill = Math.max(wideKm / (km * halfH * 2), tallKm / (km * halfV * 2));
    assert.ok(
      fill > 0.7 && fill < 0.95,
      `${JSON.stringify(box)} fills ${fill}`,
    );
  }
  // Across the dateline as its mirror on the other side.
  const across = boxViewHeightM(
    { west: 179.8, south: -17, east: -179.9, north: -16.8 },
    view,
  );
  const mirror = boxViewHeightM(
    { west: -0.2, south: -17, east: 0.1, north: -16.8 },
    view,
  );
  assert.ok(Math.abs(across - mirror) < 1e-6);
  assert.equal(boxViewHeightM(null, view), null);
});

test('boxViewFrame frames the box in the part of the view the panels leave clear', () => {
  const view = {
    width: 1000,
    height: 500,
    fovy: 2 * Math.atan(Math.tan(Math.PI / 6) / 2),
  };
  const box = { west: 51.3, south: 25.1, east: 51.7, north: 25.5 };
  const kmPerDeg = 111.32;
  const cosLat = Math.cos(25.3 * (Math.PI / 180));
  // No panels: the whole view, over the box's centre.
  assert.deepEqual(boxViewFrame(box, view), {
    viewM: boxViewHeightM(box, view),
    lon: 51.5,
    lat: 25.3,
    x: 0.5,
  });
  // Where a point lands on screen, in CSS px, for a top-down camera.
  const screen = (frame, lon, lat) => {
    const mPerPx = (frame.viewM * Math.tan(view.fovy / 2)) / (view.height / 2);
    return {
      x:
        view.width / 2 +
        ((lon - frame.lon) * kmPerDeg * cosLat * 1000) / mPerPx,
      y: view.height / 2 - ((lat - frame.lat) * kmPerDeg * 1000) / mPerPx,
    };
  };
  // A 400 px rail on the left and a 100 px dock along the bottom.
  const insets = { left: 400, right: 0, top: 0, bottom: 100 };
  const frame = boxViewFrame(box, { ...view, insets });
  assert.ok(
    frame.viewM > boxViewHeightM(box, view),
    'higher than without panels',
  );
  const middle = screen(frame, 51.5, 25.3);
  assert.ok(Math.abs(middle.x - 700) < 1e-6, `centre x ${middle.x}`);
  assert.equal(frame.x, 0.7, 'the divider starts over the box');
  assert.ok(Math.abs(middle.y - 200) < 1e-6, `centre y ${middle.y}`);
  const sw = screen(frame, box.west, box.south);
  const ne = screen(frame, box.east, box.north);
  assert.ok(sw.x >= 400 && ne.x <= 1000, `x ${sw.x}..${ne.x}`);
  assert.ok(ne.y >= 0 && sw.y <= 400, `y ${ne.y}..${sw.y}`);
  // A sheet over almost all of the view's height is framed as if absent.
  const sheet = boxViewFrame(box, { ...view, insets: { bottom: 420 } });
  assert.deepEqual(sheet, boxViewFrame(box, view));
  assert.equal(boxViewFrame(null, { ...view, insets }), null);
});

test('a centred site box stays under the cap through a share link', () => {
  // Sites over the cap at many latitudes and widths; the link rounds edges.
  for (let lat = -70; lat <= 70; lat += 3.7)
    for (let span = 9; span <= 40; span += 2.3) {
      const site = {
        west: 10,
        south: lat - 5,
        east: 10 + span,
        north: lat + 5,
      };
      const result = boxForSite(site);
      assert.equal(result.centred, true, JSON.stringify(site));
      const restored = dequantizeBox(quantizeBox(result.box));
      assert.equal(
        validateBox(restored).ok,
        true,
        `${JSON.stringify(site)} → ${validateBox(restored).message}`,
      );
    }
});

test('withinMaxCloud: a day passes when its cloudiest scene is at or under the limit', () => {
  const day = (max, product = 'S30') => ({
    product,
    cloud: max === null ? null : { min: 0, max },
  });
  assert.equal(withinMaxCloud(day(20), 20), true);
  assert.equal(withinMaxCloud(day(21), 20), false);
  // Unknown cloud cannot be said to be under a limit.
  assert.equal(withinMaxCloud(day(null), 50), false);
  // Any.
  assert.equal(withinMaxCloud(day(90), null), true);
  // The daily overview has no cloud figure and always passes.
  assert.equal(withinMaxCloud(day(null, 'VIIRS'), 10), true);
  assert.equal(withinMaxCloud(day(9, 'S2'), 10), true);
});

test('withinMaxCloud compares the whole percent a day card shows', () => {
  const day = (max) => ({ product: 'S30', cloud: { min: 0, max } });
  // The card reads "10% cloud" for 10.2%, so ≤10% keeps it.
  assert.equal(withinMaxCloud(day(10.2), 10), true);
  // 10.6% reads "11% cloud" and leaves.
  assert.equal(withinMaxCloud(day(10.6), 10), false);
});

test('maxCloudPercent reads the option values and rejects the rest', () => {
  assert.deepEqual(
    ['any', '50', '20', '10', '33', null, undefined, 20].map(maxCloudPercent),
    [null, 50, 20, 10, null, null, null, 20],
  );
});

test('isClearDay is the clear tier of rankLatest', () => {
  const clear = candidate('S2', '2026-09-20', 10);
  const cloudy = candidate('S2', '2026-09-21', 43);
  assert.equal(isClearDay(clear), true);
  assert.equal(isClearDay(cloudy), false);
  assert.equal(isClearDay(clear, 5), false);
  assert.equal(isClearDay(candidate('VIIRS', '2026-09-21')), false);
  assert.equal(isClearDay({ ...clear, coverage: 'partial' }), false);
  assert.equal(rankLatest([cloudy, clear]).candidate.key, clear.key);
});

test('lookbackWindow ends where the 30-day window starts and spans 60', () => {
  // The 30-day window starts at 2026-11-07T00:00Z, whatever the hour now.
  for (const now of ['2026-12-06T08:00:00Z', '2026-12-06T23:30:00Z']) {
    const w = lookbackWindow(new Date(now));
    assert.equal(w.now.toISOString(), '2026-11-06T23:59:59.999Z');
    assert.equal(w.days, 60);
  }
});

test('olderClearDays keeps the 3 newest clear optical days, never VIIRS', () => {
  const list = [
    candidate('VIIRS', '2026-11-04'),
    candidate('S2', '2026-11-05', 10),
    candidate('L30', '2026-10-30', 3),
    candidate('S2', '2026-10-25', 80),
    candidate('S2', '2026-10-16', 0),
    candidate('S30', '2026-10-06', 2),
  ];
  const kept = olderClearDays(list);
  assert.deepEqual(
    kept.map((c) => c.day),
    ['2026-11-05', '2026-10-30', '2026-10-16'],
  );
  assert.ok(kept.every((c) => c.older === true));
  assert.equal(list[1].older, undefined, 'the input is not changed');
  assert.deepEqual(
    olderClearDays(list, { maxCloud: 5 }).map((c) => c.day),
    ['2026-10-30', '2026-10-16', '2026-10-06'],
  );
});

test('a day names the satellites that took its granules; the overview is NOAA-21’s', () => {
  const granule = (id, satellite) => ({
    id,
    product: 'S30',
    timeStart: '2026-09-18T17:12:00Z',
    cloud: 5,
    satellite,
  });
  const [day] = groupGranulesByDay([
    granule('a', 'S2C'),
    granule('b', 'S2B'),
    granule('c', 'S2C'),
    granule('d', null),
  ]);
  assert.deepEqual(day.satellites, ['S2B', 'S2C']);
  assert.deepEqual(viirsCandidates('2026-09-21', 1)[0].satellites, ['N21']);
});

const site = (c, cloudPct) => ({ ...c, siteCloud: { cloudPct, snowPct: 0 } });

test('a site figure makes a 60 % tile day clear', () => {
  const day = site(candidate('S2', '2026-12-05', 60), 4);
  assert.equal(isClearDay(day), true);
  assert.equal(rankLatest([day]).reason, 'clear');
});

test('a site figure makes a 5 % tile day cloudy', () => {
  const day = site(candidate('S2', '2026-12-05', 5), 45);
  assert.equal(isClearDay(day), false);
  assert.equal(rankLatest([day]).reason, 'cloudy');
});

test('an unmeasured 10 m day keeps the tile rule', () => {
  assert.equal(isClearDay(candidate('S2', '2026-12-05', 5)), true);
  assert.equal(isClearDay(candidate('S2', '2026-12-05', 60)), false);
  assert.equal(siteCloudPct(candidate('S2', '2026-12-05', 5)), null);
});

test('a Landsat day ignores siteCloud', () => {
  const day = site(candidate('L30', '2026-12-05', 60), 4);
  assert.equal(siteCloudPct(day), null);
  assert.equal(isClearDay(day), false);
  assert.equal(withinMaxCloud(day, 20), false);
});

test('an HLS S30 day is judged by its Sentinel-2 overpass', () => {
  const day = site(candidate('S30', '2026-12-05', 5), 60);
  assert.equal(siteKeyOf(day), 'S2:2026-12-05');
  assert.equal(siteCloudPct(day), 60);
  assert.equal(isClearDay(day), false);
  assert.equal(withinMaxCloud(day, 20), false);
});

test('withinMaxCloud uses the rounded site figure', () => {
  const tile = candidate('S2', '2026-12-05', 60);
  assert.equal(withinMaxCloud(site(tile, 20.4), 20), true);
  assert.equal(withinMaxCloud(site(tile, 20.6), 20), false);
  assert.equal(
    withinMaxCloud(site(candidate('S2', '2026-12-05', 5), 70), 20),
    false,
  );
});

test('olderClearDays with siteRequired skips unmeasured 10 m days but keeps HLS', () => {
  const list = [
    candidate('S2', '2026-11-05', 10),
    site(candidate('S2', '2026-11-01', 60), 3),
    candidate('L30', '2026-10-30', 3),
    site(candidate('S2', '2026-10-25', 2), 50),
  ];
  assert.deepEqual(
    olderClearDays(list, { siteRequired: true }).map((c) => c.day),
    ['2026-11-01', '2026-10-30'],
  );
  assert.deepEqual(
    olderClearDays(list).map((c) => c.day),
    ['2026-11-05', '2026-11-01', '2026-10-30'],
  );
});

test('olderDaysToMeasure skips 99 % tiles and stops after keep clear days', () => {
  const list = [
    candidate('VIIRS', '2026-11-06'),
    candidate('S2', '2026-11-05', 99),
    candidate('S2', '2026-11-04', 30),
    site(candidate('S2', '2026-11-01', 60), 3),
    candidate('L30', '2026-10-30', 3),
    candidate('S2', '2026-10-28', 10),
    candidate('S30', '2026-10-20', 1),
    candidate('S2', '2026-10-16', 0),
  ];
  assert.deepEqual(olderDaysToMeasure(list), [
    'S2:2026-11-04',
    'S2:2026-10-28',
  ]);
  assert.deepEqual(olderDaysToMeasure(list, { keep: 1 }), ['S2:2026-11-04']);
});

test('a 10 m readout says cloud here once measured, tile cloud before', () => {
  const now = '2026-12-06T12:00:00Z';
  const day = candidate('S2', '2026-12-05', 12);
  assert.match(
    formatCandidateReadout(day, now, READOUT_WORDS),
    / · 12% tile cloud$/,
  );
  assert.match(
    formatCandidateReadout(
      { ...day, siteCloud: { cloudPct: 31.4, snowPct: 0 } },
      now,
      READOUT_WORDS,
    ),
    / · 31% cloud here$/,
  );
  assert.match(
    formatCandidateReadout(
      candidate('S30', '2026-12-05', 12),
      now,
      READOUT_WORDS,
    ),
    / · 12% scene cloud$/,
  );
});
