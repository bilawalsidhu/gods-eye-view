import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONTEXT_AREA,
  CONTEXT_LINES,
  contextLine,
} from '../../data/contextGeometry.js';
import { greatCircleKm } from '../../geoDistance.js';
import { rememberedRows } from './entityCard.js';

const center = { lat: 40, lon: -77 };
const REACH_KM = 100;

/** A square area whose outline counts how often it is read. */
function zone(id, lat, lon, reads) {
  const ring = [
    [lon, lat],
    [lon + 0.05, lat],
    [lon + 0.05, lat + 0.05],
    [lon, lat + 0.05],
    [lon, lat],
  ];
  const vertices = ring.map(([x, y]) => ({ lon: x, lat: y }));
  const line = contextLine(vertices, () => {
    reads.add(id);
    return vertices;
  });
  return Object.defineProperties(
    { id, name: id, lat, lon },
    {
      [CONTEXT_LINES]: { value: [line] },
      [CONTEXT_AREA]: { value: [[ring]] },
    },
  );
}

const measures = {
  'from a point': null,
  'from the view': {
    reachKm: REACH_KM,
    rect: null,
    edgeKm: (at) => Math.max(0, greatCircleKm(center, at) - REACH_KM),
    member: (at) => greatCircleKm(center, at) <= REACH_KM,
    visible: (at) => greatCircleKm(center, at) <= REACH_KM,
  },
};

for (const [name, measure] of Object.entries(measures))
  test(`the nearest areas are listed without reading the far outlines, ${name}`, () => {
    const reads = new Set();
    // Far to near, so that no order of the layer's own helps.
    const seen = Array.from({ length: 400 }, (_, i) =>
      zone(`z${i}`, 40, -77 + (400 - i) * 0.1, reads),
    );
    const module = { listsSeen: true, getAnalystRecords: () => seen };
    const listed = [{ key: 'zones:z399' }];
    const rows = rememberedRows(
      module,
      'zones',
      center,
      listed,
      11,
      '',
      measure,
    );
    assert.deepEqual(
      rows.map(({ key }) => key),
      Array.from({ length: 10 }, (_, i) => `zones:z${398 - i}`),
    );
    // Those within reach of the view, or listed, and a few around them.
    assert.ok(reads.size < 40, `${reads.size} outlines read`);
  });
