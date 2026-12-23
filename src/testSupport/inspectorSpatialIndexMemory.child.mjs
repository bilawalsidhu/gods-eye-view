// The child of inspectorSpatialIndexColumns.test.mjs, run as
// `node --expose-gc inspectorSpatialIndexMemory.child.mjs <objects|columns>`:
// the heap an inspector index of 100,000 points holds once built and read,
// past the records themselves, with the object index it replaced (`objects`)
// or the columnar index (`columns`). Typed arrays' contents live outside the
// JavaScript heap, so `bytes` is heap used plus array buffers. Prints
// `{points, bytes, heap, arrayBuffers}`.
import { createInspectorSpatialIndex } from '../ui/inspectorSpatialIndex.js';
import { createReferenceInspectorSpatialIndex } from './inspectorSpatialIndexReference.mjs';

const POINTS = 100_000;
const [kind] = process.argv.slice(2);
const create =
  kind === 'objects'
    ? createReferenceInspectorSpatialIndex
    : createInspectorSpatialIndex;

let state = 2093;
const rand = () => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return state / 4294967296;
};
// Half scattered, half crowded into cities, as a feed's records are.
const records = Array.from({ length: POINTS }, (_, i) =>
  i % 2
    ? { id: i, lat: rand() * 160 - 80, lon: rand() * 360 - 180 }
    : {
        id: i,
        lat: 40 + Math.floor(rand() * 8) * 3 + rand(),
        lon: -120 + Math.floor(rand() * 8) * 20 + rand(),
      },
);
// Warm the reader once so its code and shared caches are not counted.
const warm = create();
for (const record of records.slice(0, 100)) warm.add(record);
[...warm.points([{ west: -180, east: 180, south: -90, north: 90 }])];

const used = () => {
  for (let i = 0; i < 4; i++) globalThis.gc();
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return { heapUsed, arrayBuffers };
};
const base = used();
const index = create();
for (const record of records) index.add(record);
// A first read: the columnar index packs its cells then.
const read = [
  ...index.points([{ west: -125, east: -115, south: 38, north: 50 }]),
].length;
const after = used();
const heap = after.heapUsed - base.heapUsed;
const arrayBuffers = after.arrayBuffers - base.arrayBuffers;
console.log(
  JSON.stringify({
    points: index.count,
    read,
    bytes: heap + arrayBuffers,
    heap,
    arrayBuffers,
    kept: records.length,
  }),
);
