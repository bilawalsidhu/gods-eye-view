// The columnar inspector index against the object index it replaced
// (src/testSupport/inspectorSpatialIndexReference.mjs): built from the same
// records, every read gives the same records, positions and cells in the same
// order, whole and part-way through a build.
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { greatCircleKm } from '../geoDistance.js';
import {
  CONTEXT_AREA,
  CONTEXT_LINES,
  CONTEXT_STATIC,
  contextLine,
} from '../data/contextGeometry.js';
import {
  createInspectorSpatialIndex,
  distanceToInspectorBounds,
  expandInspectorBounds,
  inspectorPointBounds,
  inspectorPointRecord,
} from './inspectorSpatialIndex.js';
import { aircraftOverheadTest } from './inspectorOverhead.js';
import { viewSummaryForLayer } from '../data/entityContext.js';
import { createReferenceInspectorSpatialIndex } from '../testSupport/inspectorSpatialIndexReference.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** A seeded generator of numbers in [0, 1). */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EDGE_LONS = [180, -180, 179.999, -179.999, 190, -190, 360, 0];
const EDGE_LATS = [90, -90, 89.999, -89.999];

/**
 * About `n` records: scattered, crowded into a few cities, on the
 * antimeridian and the poles, at repeated positions, under other field
 * names, without a position, and with lines, areas and parts.
 */
function records(n, rand, { geometry = true } = {}) {
  const out = [];
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const cities = Array.from({ length: 6 }, () => ({
    lat: rand() * 140 - 70,
    lon: rand() * 360 - 180,
  }));
  cities.push({ lat: 0, lon: 179.95 }, { lat: 89.9, lon: 10 });
  while (out.length < n) {
    const kind = rand();
    let record;
    if (kind < 0.4)
      record = { lat: rand() * 180 - 90, lon: rand() * 360 - 180 };
    else if (kind < 0.7) {
      const city = pick(cities);
      record = {
        lat: city.lat + (rand() - 0.5) * 0.6,
        lon: city.lon + (rand() - 0.5) * 0.6,
      };
    } else if (kind < 0.76)
      record = { lat: rand() * 20 - 10, lon: pick(EDGE_LONS) };
    else if (kind < 0.8)
      record = { lat: pick(EDGE_LATS), lon: rand() * 360 - 180 };
    else if (kind < 0.86 && out.length) {
      // The same position as an earlier record, or the same record again.
      const earlier = out[Math.floor(rand() * out.length)];
      record = rand() < 0.5 ? { ...earlier } : earlier;
    } else if (kind < 0.89)
      record = {
        latitude: String(rand() * 100 - 50),
        longitude: String(rand() * 300 - 150),
      };
    else if (kind < 0.9) record = { name: 'nowhere' };
    else if (kind < 0.91)
      record = { lat: rand() * 10, lon: rand() * 10, [CONTEXT_STATIC]: true };
    else if (!geometry)
      record = { lat: rand() * 180 - 90, lon: rand() * 360 - 180 };
    else record = geometryRecord(rand, pick(cities));
    out.push(record);
  }
  return out;
}

function geometryRecord(rand, near) {
  const kind = rand();
  const lat = near.lat + (rand() - 0.5) * 4;
  const lon = near.lon + (rand() - 0.5) * 4;
  const span = rand() < 0.2 ? 30 : rand() < 0.5 ? 5 : 0.5;
  const record =
    kind < 0.35
      ? {
          lat,
          lon,
          [CONTEXT_LINES]: [
            contextLine([
              { lat, lon },
              { lat: lat + rand() * span, lon: lon + rand() * span },
            ]),
          ],
        }
      : kind < 0.45
        ? {
            lat: 10,
            lon: 179,
            [CONTEXT_LINES]: [
              contextLine([
                { lat: 10, lon: 179 },
                { lat: 11, lon: -179 },
              ]),
            ],
          }
        : kind < 0.75
          ? {
              lat,
              lon,
              [CONTEXT_AREA]: [
                [
                  [lon, lat],
                  [lon + span, lat],
                  [lon + span, lat + span / 2],
                  [lon, lat + span / 2],
                  [lon, lat],
                ],
              ],
            }
          : {
              lat,
              lon,
              parts: [
                { lat: lat + rand(), lon: lon - rand() },
                { lat: lat - rand() * span, lon },
              ],
            };
  if (rand() < 0.3) record[CONTEXT_STATIC] = true;
  return record;
}

/** Several sets of bounds: viewports small and large, wrapped and worldwide. */
function boundsSets(rand, count) {
  const sets = [
    [{ west: -180, east: 180, south: -90, north: 90 }],
    [{ west: 179, east: -179, south: -5, north: 5 }],
    [{ west: 170, east: -170, south: 80, north: 90 }],
    [{ west: 0.4, east: 0.2, south: -1, north: 1 }],
    [{ west: -10, east: 10, south: -91, north: 91 }],
    [{ west: Number.NaN, east: 1, south: 0, north: 1 }],
    [
      { west: 179.5, east: -179.5, south: -1, north: 1 },
      { west: 179.6, east: -179.4, south: -0.5, north: 1.5 },
    ],
    [],
  ];
  for (let i = 0; i < count; i++) {
    const set = [];
    const parts = 1 + Math.floor(rand() * 3);
    for (let p = 0; p < parts; p++) {
      const size = [0.05, 0.5, 2, 4.9, 6, 40, 200][Math.floor(rand() * 7)];
      const south = rand() * 180 - 90;
      const west = rand() * 360 - 180;
      const rect = {
        west,
        east: ((west + size + 540) % 360) - 180,
        south,
        north: Math.min(90, south + size),
      };
      if (rand() < 0.3)
        set.push(expandInspectorBounds(rect, rand() < 0.5 ? 20 : 900));
      else if (rand() < 0.2)
        set.push(
          inspectorPointBounds({ lat: south, lon: west }, 1 + rand() * 300),
        );
      else set.push(rect);
    }
    sets.push(set);
  }
  return sets;
}

const serials = new WeakMap();
let serialCount = 0;
/** A number for each record object, the same for the same object. */
const serial = (point) => {
  if (!serials.has(point)) serials.set(point, serialCount++);
  return serials.get(point);
};
const position = (at) =>
  at === undefined
    ? undefined
    : {
        keys: Object.keys(at),
        values: [at.lat, at.lon, at.x, at.y, at.z],
        point: serial(at.point),
      };
const cells = (index, bounds) =>
  Array.from(index.positionCells(bounds), (cell) => ({
    length: cell.length,
    members: Array.from(cell, position),
  }));

function compareReads(reference, columns, list, sets, rand) {
  assert.equal(columns.count, reference.count);
  assert.equal(columns.pointOnly, reference.pointOnly);
  for (const record of [...list, { lat: 1, lon: 1 }, null, undefined]) {
    assert.deepEqual(
      position(columns.positionOf(record)),
      position(reference.positionOf(record)),
    );
    assert.deepEqual(columns.boxOf(record), reference.boxOf(record));
  }
  for (const bounds of sets) {
    const expected = [...reference.points(bounds)];
    const actual = [...columns.points(bounds)];
    assert.equal(actual.length, expected.length);
    assert.ok(
      actual.every((point, i) => point === expected[i]),
      `points(${JSON.stringify(bounds)})`,
    );
    assert.deepEqual(cells(columns, bounds), cells(reference, bounds));
    const anchor = { lat: rand() * 180 - 90, lon: rand() * 360 - 180 };
    const rect = bounds[0] ?? { west: 0, east: 1, south: 0, north: 1 };
    for (const measure of [
      (at) => greatCircleKm(anchor, at),
      (at) => distanceToInspectorBounds(at, rect),
    ]) {
      const read = (index) => {
        const asked = [];
        const ordered = Array.from(
          index.cellsByDistance(bounds, (at) => {
            asked.push(position(at));
            return measure(at);
          }),
          ({ cell, minKm }) => ({
            minKm,
            members: Array.from(cell, (at) => serial(at.point)),
          }),
        );
        return { asked, ordered };
      };
      assert.deepEqual(read(columns), read(reference));
    }
  }
}

test('the columnar index answers every read as the object index did', () => {
  const rand = random(2093);
  const list = records(50_000, rand);
  const reference = createReferenceInspectorSpatialIndex();
  const columns = createInspectorSpatialIndex();
  const sets = boundsSets(rand, 150);
  // Read part-way through the build, in the slices the cache adds.
  for (let start = 0; start < list.length; start += 2048) {
    for (const record of list.slice(start, start + 2048)) {
      reference.add(record);
      columns.add(record);
    }
    if ((start / 2048) % 6 === 1)
      compareReads(
        reference,
        columns,
        list.slice(0, start + 2048),
        sets.slice(0, 12),
        rand,
      );
  }
  compareReads(reference, columns, list, sets, rand);
});

test('a point-only columnar index answers as the object index did', () => {
  const rand = random(7);
  const list = records(20_000, rand, { geometry: false });
  const reference = createReferenceInspectorSpatialIndex();
  const columns = createInspectorSpatialIndex();
  for (const record of list) {
    reference.add(record);
    columns.add(record);
  }
  assert.equal(columns.pointOnly, true);
  compareReads(reference, columns, list, boundsSets(rand, 60), rand);
});

test('a cell scores its points from the columns as from their positions', () => {
  const rand = random(11);
  const index = createInspectorSpatialIndex();
  for (const record of records(5_000, rand, { geometry: false }))
    index.add(record);
  const [x, y, z] = [0.6, 0.0, 0.8];
  for (const cell of index.positionCells([
    { west: -180, east: 180, south: -90, north: 90 },
  ]))
    for (let i = cell.start; i < cell.end; i++) {
      const at = index.positionAt(cell.ids[i]);
      assert.equal(
        index.unitDot(cell.ids[i], x, y, z),
        x * at.x + y * at.y + z * at.z,
      );
    }
});

test('100,000 points take a fraction of the heap they took as objects', (t) => {
  const heap = (kind) => {
    const child = spawnSync(
      process.execPath,
      [
        '--expose-gc',
        path.join(here, '../testSupport/inspectorSpatialIndexMemory.child.mjs'),
        kind,
      ],
      { encoding: 'utf8' },
    );
    const line = `${child.stdout}`.trim().split('\n').at(-1);
    assert.equal(child.status, 0, `${child.stdout}\n${child.stderr}`);
    return JSON.parse(line);
  };
  const before = heap('objects');
  const after = heap('columns');
  t.diagnostic(
    `index of ${before.points} points: objects ${JSON.stringify(before)}, columns ${JSON.stringify(after)}`,
  );
  assert.ok(after.bytes < before.bytes / 2);
});

/**
 * The object index behind the columnar index's reads by id: each id is a
 * position object of the object index, kept as it is, never rewritten. A
 * reader that kept a reused position without copying it would answer
 * differently from the columnar index than from this.
 */
function objectIndexById(reference) {
  const byId = [];
  const ids = new Map();
  const idOf = (at) => {
    if (!ids.has(at)) {
      ids.set(at, byId.length);
      byId.push(at);
    }
    return ids.get(at);
  };
  const adapter = {
    get count() {
      return reference.count;
    },
    get pointOnly() {
      return reference.pointOnly;
    },
    positionOf: (point) => reference.positionOf(point),
    boxOf: (point) => reference.boxOf(point),
    points: (bounds) => reference.points(bounds),
    idOf(point) {
      const at = reference.positionOf(point);
      return at ? idOf(at) : -1;
    },
    positionAt: (id) => byId[id],
    unitDot(id, x, y, z) {
      const at = byId[id];
      return x * at.x + y * at.y + z * at.z;
    },
    cellRuns(bounds) {
      const list = [];
      const starts = [0];
      const cells = [];
      for (const cell of reference.positionCells(bounds)) {
        for (const at of cell) list.push(idOf(at));
        cells.push(cells.length);
        starts.push(list.length);
      }
      return { ids: list, starts, cells, count: cells.length };
    },
    *cellsByDistance(bounds, distance) {
      for (const { cell, minKm } of reference.cellsByDistance(
        bounds,
        distance,
      )) {
        const list = cell.map(idOf);
        yield {
          cell,
          minKm,
          index: adapter,
          ids: list,
          start: 0,
          end: list.length,
        };
      }
    },
  };
  return adapter;
}

/** Aircraft, some aloft, some on the ground, crowded and scattered. */
function aircraftRecords(n, rand) {
  return Array.from({ length: n }, (_, i) => {
    const crowded = i % 3 !== 0;
    const lat = crowded ? 40 + rand() * 2 : rand() * 140 - 70;
    const lon = crowded ? -74 + rand() * 2 : rand() * 360 - 180;
    return {
      id: `a${i}`,
      hex: `h${i}`,
      callsign: `${['UAL', 'DAL', 'AAL'][i % 3]}${i}`,
      lat,
      lon,
      onGround: i % 5 === 0,
      altitudeM: i % 5 === 0 ? 0 : 300 + rand() * 11_000,
    };
  });
}

/** The reads the Inspector makes of one layer, as entityCard.js builds them. */
function summaries(layerId, index, rand) {
  const row = { id: layerId, enabled: true };
  const manager = { layers: new Map([[row.id, row]]) };
  const out = [];
  for (let n = 0; n < 24; n++) {
    const center =
      rand() < 0.6
        ? { lat: 40 + rand() * 2, lon: -74 + rand() * 2 }
        : { lat: rand() * 120 - 60, lon: rand() * 360 - 180 };
    const size = [0.05, 0.3, 1, 4][n % 4];
    const rect = {
      west: center.lon - size,
      east: center.lon + size,
      south: center.lat - size,
      north: center.lat + size,
    };
    const anchor = { lat: center.lat + 0.01, lon: center.lon - 0.01 };
    const radius = [2, 10, 60][n % 3];
    const closestLimit = 1500;
    const closestOf = (bounds, distance) => ({
      closestLimit,
      closest: distance,
      closestCells: index.cellsByDistance(
        [expandInspectorBounds(bounds, closestLimit)],
        distance,
      ),
    });
    const inView = (extra = {}, bounds = [rect]) => ({
      radius,
      bounds,
      index,
      isPoint: inspectorPointRecord,
      snapshot: { source: null, points: index.points(bounds) },
      ...extra,
    });
    const read = (inspector, options = {}) =>
      viewSummaryForLayer(manager, row, rect, center, {
        clipViewport: true,
        heightM: 60_000,
        includeEmpty: true,
        perLayer: 5,
        inspector,
        ...options,
      });
    const toRect = (at) => distanceToInspectorBounds(at, rect);
    const fromAnchor = (at) => greatCircleKm(anchor, at);
    const near = [inspectorPointBounds(anchor, radius)];
    out.push(
      // Nothing selected: In view.
      read(inView()),
      // Search.
      read(inView(), { query: ['UAL', 'a1', 'zz'][n % 3] }),
      // A page past the first rows.
      read(inView({ page: { score: 0.9999, order: 3 } })),
      // Past the view: the nearest outside it.
      read(inView({ beyond: 4, ...closestOf(rect, toRect) })),
      read(
        inView(closestOf(rect, toRect), [
          { ...rect, east: rect.west + 0.001, north: rect.south + 0.001 },
        ]),
      ),
      // Overhead, with and without the aircraft test.
      read(
        inView({
          overhead: {
            radius: 40,
            distance: toRect,
            rowDistance: fromAnchor,
            aircraft: aircraftOverheadTest({ ...anchor, altitudeM: 0 }),
            previous: new Set(),
          },
        }),
      ),
      read(
        inView({
          overhead: {
            radius: 40,
            distance: toRect,
            aircraft: null,
            previous: new Set(),
          },
        }),
      ),
      // A selected item's radius, the dense read and the one leaving it out.
      read(inView({ localScopes: { anchor } }, near)),
      read(
        inView(
          {
            localScopes: { anchor, excludeKey: `${layerId}:a3` },
            ...closestOf(near[0], fromAnchor),
            beyond: 3,
          },
          near,
        ),
      ),
    );
  }
  return out;
}

for (const [layerId, make] of [
  ['flights', (rand) => aircraftRecords(20_000, rand)],
  ['parks', (rand) => records(20_000, rand)],
]) {
  test(`the Inspector's ${layerId} reads answer from the columns as from the objects`, () => {
    const list = make(random(5));
    const reference = createReferenceInspectorSpatialIndex();
    const columns = createInspectorSpatialIndex();
    for (const record of list) {
      reference.add(record);
      columns.add(record);
    }
    const expected = summaries(layerId, objectIndexById(reference), random(9));
    const actual = summaries(layerId, columns, random(9));
    assert.ok(expected.some((summary) => summary?.items?.length));
    assert.deepEqual(actual, expected);
  });
}
