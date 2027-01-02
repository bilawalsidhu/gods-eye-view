/**
 * The bounds a record is indexed under spare its outline from being read:
 * out of the frame when they are, and in view when it can change no kept row.
 * Every answer is the one the outlines themselves give.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import * as h3 from 'h3-js';
import {
  viewFrameBoxTest,
  viewFrameOf,
  viewFrameReachKm,
  viewFrameTest,
} from '../geo/viewFrame.js';
import { unitVector } from '../geo/vector.js';
import { createGnssH3Records } from '../layers/gnss/model.js';
import { openViews, poseAt, viewOf } from '../testSupport/cameraPoses.mjs';
import {
  createInspectorSpatialIndex,
  inspectorPointBounds,
  inspectorPointRecord,
} from '../ui/inspectorSpatialIndex.js';
import { CONTEXT_AREA, CONTEXT_LINES, contextLine } from './contextGeometry.js';
import { viewSummaryForLayer } from './entityContext.js';

const { binGnssCells } = createGnssH3Records(h3);

/** Numbers in [0, 1), the same each run. */
function numbers(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** An area with its outline, `n` corners around a place. */
function area(id, lat, lon, size, n = 5) {
  const ring = Array.from({ length: n + 1 }, (_, i) => {
    const turn = ((i % n) / n) * 2 * Math.PI;
    return {
      lat: Math.max(-89.9, Math.min(89.9, lat + size * Math.sin(turn))),
      lon: ((lon + size * Math.cos(turn) + 540) % 360) - 180,
    };
  });
  return {
    id,
    lat,
    lon,
    [CONTEXT_LINES]: [contextLine(ring)],
    [CONTEXT_AREA]: ring.map((p) => [p.lon, p.lat]),
  };
}

/** Cells, areas and long lines around a place, near and far. */
function recordsAround(lat, lon) {
  const next = numbers(Math.round((lat + 90) * 1000 + lon + 181));
  const ids = new Set();
  const near = (spread) => [
    Math.max(-89, Math.min(89, lat + (next() - 0.5) * spread)),
    ((lon + (next() - 0.5) * spread * 2 + 540) % 360) - 180,
  ];
  for (let i = 0; i < 260; i++)
    ids.add(h3.latLngToCell(...near(i % 2 ? 6 : 50), i % 5 ? 4 : 2));
  const cells = binGnssCells(
    new Map(
      [...ids].map((cell) => [cell, { cell, seenAt: 0, degradedAt: null }]),
    ),
  );
  const areas = Array.from({ length: 40 }, (_, i) =>
    area(`area-${i}`, ...near(40), 0.05 + next() * (i % 8 ? 2 : 25)),
  );
  const lines = Array.from({ length: 20 }, (_, i) => {
    const [a, b] = [near(60), near(60)];
    const path = [a, b].map(([y, x]) => ({ lat: y, lon: x }));
    return {
      id: `line-${i}`,
      ...path[0],
      [CONTEXT_LINES]: [contextLine(path)],
    };
  });
  // Records of several parts, and lines of a GeoJSON layer.
  const parted = Array.from({ length: 10 }, (_, i) => {
    const [a, b] = [near(30), near(30)];
    return {
      ...area(`parts-${i}`, ...a, 0.3),
      parts: [a, b].map(([y, x]) => ({ lat: y, lon: x })),
    };
  });
  const drawn = lines.slice(0, 8).map((line, i) => ({
    ...line,
    id: `drawn-${i}`,
    key: `geojson:roads:${i}`,
  }));
  // Records in the air: in view where the ground below them is not.
  const aloft = Array.from({ length: 120 }, (_, i) => {
    const [y, x] = near(i % 2 ? 4 : 40);
    return { ...area(`aloft-${i}`, y, x, 0.01), altitudeM: 12_000 };
  });
  return [...cells, ...areas, ...lines, ...parted, ...drawn, ...aloft];
}

const PLACES = [
  [46, -10],
  [0, 0],
  [-17, 179.6],
  [71, -179.8],
  [86, 20],
  [-55, 100],
];

function posesOver(lat, lon) {
  const poses = {};
  for (const height of [3000, 60_000, 700_000, 2_500_000])
    for (const [heading, pitch] of [
      [0, -90],
      [35, -60],
      [210, -25],
    ])
      poses[`${height} m, ${heading}, ${pitch}`] = poseAt(
        lat,
        lon,
        height,
        heading,
        pitch,
      );
  return { ...poses, ...openViews(lat, lon) };
}

function read(index, points, view, options = {}) {
  const { inspector, rect = view.rect, ...rest } = options;
  return viewSummaryForLayer(
    { layers: new Map([['areas', { module: {} }]]) },
    { id: 'areas', enabled: true, name: 'Areas' },
    rect,
    view.center,
    {
      perLayer: 3,
      includeEmpty: true,
      frame: view.frustum,
      clipViewport: true,
      heightM: view.heightM,
      eye: view.eye,
      corners: view.corners,
      throwOnReadError: true,
      ...rest,
      inspector: {
        radius: 100,
        bounds: [rect],
        index,
        collectPopulation: true,
        isPoint: inspectorPointRecord,
        snapshot: { source: null, points },
        ...inspector,
      },
    },
  );
}

/** The index without the bounds it holds: every outline is read. */
const withoutBounds = (index) =>
  Object.create(index, { boxOf: { value: () => undefined } });

for (const [lat, lon] of PLACES)
  test(`bounds change no answer over ${lat}, ${lon}`, () => {
    const points = recordsAround(lat, lon);
    const index = createInspectorSpatialIndex();
    for (const point of points) index.add(point);
    const plain = withoutBounds(index);
    let seen = 0;
    for (const [name, pose] of Object.entries(posesOver(lat, lon))) {
      const view = viewOf(pose);
      const raised = viewFrameOf(pose, () => 1600);
      const reachKm = viewFrameReachKm(view.frustum, 0);
      for (const [mode, options] of Object.entries({
        framed: {},
        // As the Inspector reads it: everything the frame can reach.
        'to its reach': {
          rect:
            reachKm === null
              ? view.rect
              : inspectorPointBounds(view.eye, reachKm),
        },
        ...(raised && { 'high ground': { frame: raised } }),
        'from the eye': { inspector: { nearestOnly: true } },
        'one row': { perLayer: 1 },
        'no frame': { frame: null },
        paged: {
          inspector: { page: { score: 0.99999, order: 2 } },
        },
        sampled: { inspector: { sampleRadiusKm: 60 } },
        globe: { hemisphere: true, clipViewport: false },
      })) {
        const expected = read(plain, points, view, options);
        const actual = read(index, points, view, options);
        assert.deepEqual(actual, expected, `${name}, ${mode}`);
        seen += expected?.count ?? 0;
      }
    }
    assert.ok(seen > 1000, `the views show records: ${seen}`);
  });

test('a box is refused only when no ground in it is in the frame', () => {
  const next = numbers(7);
  let refused = 0;
  let shown = 0;
  for (const [lat, lon] of PLACES)
    for (const pose of Object.values(posesOver(lat, lon)))
      for (const groundM of [0, 1600]) {
        const frame = viewFrameOf(pose, groundM ? () => groundM : null);
        if (!frame) continue;
        const mayShow = viewFrameBoxTest(frame);
        const visible = viewFrameTest(frame);
        for (let i = 0; i < 60; i++) {
          const size = 10 ** (next() * 3 - 1.5);
          const south = Math.max(
            -90,
            Math.min(89, lat + (next() - 0.5) * 60 - size),
          );
          const west = lon + (next() - 0.5) * 120 - size;
          const box = {
            south,
            north: Math.min(90, south + 2 * size * next()),
            west,
            east: west + 2 * size * next(),
          };
          if (mayShow(box)) {
            shown++;
            continue;
          }
          refused++;
          for (let a = 0; a <= 6; a++)
            for (let b = 0; b <= 6; b++)
              assert.equal(
                visible({
                  lat: box.south + ((box.north - box.south) * a) / 6,
                  lon: box.west + ((box.east - box.west) * b) / 6,
                }),
                false,
              );
        }
      }
  assert.ok(
    refused > 1000 && shown > 100,
    `${refused} refused, ${shown} shown`,
  );
  assert.equal(viewFrameBoxTest(null), null);
});

test('few outlines are read when most records are far from the view', () => {
  const view = viewOf(poseAt(46, -10, 60_000));
  let reads = 0;
  const points = [];
  for (let lat = 20; lat < 70; lat += 1)
    for (let lon = -40; lon < 20; lon += 1) {
      const record = area(`${lat}/${lon}`, lat, lon, 0.2);
      const lines = record[CONTEXT_LINES];
      Object.defineProperty(record, CONTEXT_LINES, {
        get: () => (reads++, lines),
      });
      points.push(record);
    }
  const index = createInspectorSpatialIndex();
  for (const point of points) index.add(point);
  reads = 0;
  read(index, points, view);
  assert.ok(reads < points.length / 50, `${reads} of ${points.length} read`);
});

test('a frame with axes of any length keeps the ground it shows', () => {
  const pose = poseAt(0, 0, 1000);
  const frame = {
    position: pose.position,
    direction: { x: -1, y: 0, z: 0 },
    right: { x: 0, y: 4, z: 0 },
    up: { x: 0, y: 0, z: 1 },
    tanX: 1,
    tanY: 1,
    groundM: 0,
  };
  assert.equal(viewFrameTest(frame)({ lat: 0, lon: 0 }), true);
  const box = { south: 0, north: 0, west: 0, east: 0.02 };
  assert.equal(viewFrameBoxTest(frame)(box), true);
});

test('a row scoring just over 1 is not lost to a full list', () => {
  // The unit vector of this place times itself rounds to over 1.
  const center = { lat: 1e-6, lon: 1e-6 };
  const { x, y, z } = unitVector(center.lat, center.lon);
  assert.ok(x * x + y * y + z * z > 1);
  // This one's score rounds to 1: the list is full at 1.
  const beside = { id: 'beside', lat: 5e-7, lon: 5e-7 };
  const across = area('across', 0, 0.00001, 0.0001, 4);
  across[CONTEXT_LINES] = [contextLine([center, { lat: 0.0002, lon: 0.0002 }])];
  const points = [beside, across];
  const index = createInspectorSpatialIndex();
  for (const point of points) index.add(point);
  const view = { ...viewOf(poseAt(0, 0, 3000)), center };
  const options = { perLayer: 1 };
  assert.deepEqual(
    read(index, points, view, options),
    read(withoutBounds(index), points, view, options),
  );
});

test('an area in view is not read once it can be no nearer than the rows kept', () => {
  const view = viewOf(poseAt(46, -10, 700_000));
  let reads = 0;
  const points = [];
  for (let i = 0; i < 400; i++) {
    const [row, column] = [Math.floor(i / 20) - 10, (i % 20) - 10];
    const record = area(`${i}`, 46 + row * 0.1, -10 + column * 0.1, 0.03);
    const lines = record[CONTEXT_LINES];
    Object.defineProperty(record, CONTEXT_LINES, {
      get: () => (reads++, lines),
    });
    points.push(record);
  }
  points.sort(
    (a, b) =>
      Math.hypot(a.lat - 46, a.lon + 10) - Math.hypot(b.lat - 46, b.lon + 10),
  );
  const index = createInspectorSpatialIndex();
  for (const point of points) index.add(point);
  reads = 0;
  assert.equal(read(index, points, view).count, points.length);
  assert.ok(reads < 40, `${reads} of ${points.length} read`);
});
