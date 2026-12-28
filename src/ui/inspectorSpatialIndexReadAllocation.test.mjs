/**
 * An Inspector read over the columnar index allocates for the read and its
 * kept rows, not for each point it reads: ten times the points in view
 * allocate about the same. Sampled in a predictable V8 of its own
 * (testSupport/predictableV8.mjs).
 *
 * The reads are of parks in a view without its footprint clip: an airborne
 * aircraft's height and a footprint's test are worked out per point
 * whatever the index, and would hide what the index's reads allocate.
 */
import assert from 'node:assert/strict';
import { viewSummaryForLayer } from '../data/entityContext.js';
import {
  createInspectorSpatialIndex,
  expandInspectorBounds,
  inspectorPointRecord,
} from './inspectorSpatialIndex.js';
import { sampleAllocations } from '../testSupport/allocationSampler.mjs';
import { predictableTests } from '../testSupport/predictableV8.mjs';

const allocationTest = predictableTests(
  import.meta.url,
  'the Inspector read allocation tests pass in a predictable V8 of their own',
);

const RECT = { west: -74, east: -72, south: 40, north: 42 };
const CENTER = { lat: 41, lon: -73 };
const READS = 8;

/** An index of `n` parks: all in the view, or all just east of it. */
function parks(n, { outside = false } = {}) {
  const index = createInspectorSpatialIndex();
  let state = 2093;
  const rand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let i = 0; i < n; i++)
    index.add({
      id: `p${i}`,
      lat: 40 + rand() * 2,
      lon: (outside ? -71.9 : -74) + rand() * 2,
    });
  return index;
}

const row = { id: 'parks', enabled: true };
const manager = { layers: new Map([[row.id, row]]) };
// Kilometres from the view's east edge, measured without allocating (as the
// footprint's own distance is): the read's allocations are the index's.
const toRect = (at) =>
  Math.max(0, at.lon - RECT.east) * 111.2 * Math.cos((at.lat * Math.PI) / 180);

/** One In view read with nothing selected, as entityCard.js makes it. */
function inView(index) {
  return viewSummaryForLayer(manager, row, RECT, CENTER, {
    clipViewport: false,
    heightM: 60_000,
    perLayer: 5,
    inspector: {
      radius: 10,
      bounds: [RECT],
      index,
      isPoint: inspectorPointRecord,
      snapshot: { source: null, points: index.points([RECT]) },
    },
  });
}

/** One read of an empty view: its closest three, past the view. */
function closest(index) {
  return viewSummaryForLayer(manager, row, RECT, CENTER, {
    clipViewport: false,
    heightM: 60_000,
    perLayer: 5,
    includeEmpty: true,
    inspector: {
      radius: 10,
      bounds: [RECT],
      index,
      isPoint: inspectorPointRecord,
      closestLimit: 500,
      closest: toRect,
      closestCells: index.cellsByDistance(
        [expandInspectorBounds(RECT, 500)],
        toRect,
      ),
      snapshot: { source: null, points: index.points([RECT]) },
    },
  });
}

/** Bytes a read allocates, averaged over `READS` reads once optimized. */
async function bytesPerRead(read, index) {
  for (let i = 0; i < 200; i++) read(index);
  const frame = () => {
    for (let i = 0; i < READS; i++) read(index);
  };
  const { bytes } = await sampleAllocations(frame);
  return bytes / READS;
}

for (const [name, read, outside, rows] of [
  ['an In view read', inView, false, 5],
  ['a closest read past the view', closest, true, 3],
])
  allocationTest(
    `${name} allocates per read and kept row, not per point`,
    async (t) => {
      const few = parks(2_000, { outside });
      const many = parks(20_000, { outside });
      assert.equal(read(few).items.length, rows);
      assert.equal(read(many).items.length, rows);
      const small = await bytesPerRead(read, few);
      const large = await bytesPerRead(read, many);
      t.diagnostic(
        `${name}: ${Math.round(small)} B a read of 2,000 points, ${Math.round(large)} B of 20,000`,
      );
      // A position object for each of the 18,000 more points would be
      // about 1 MB.
      assert.ok(
        large - small < 32 * 1024,
        `${Math.round(large - small)} B more for 18,000 more points`,
      );
    },
  );
