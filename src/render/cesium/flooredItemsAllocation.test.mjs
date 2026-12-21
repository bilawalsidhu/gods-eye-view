/**
 * Floored items (flooredItems.js) allocate nothing per frame once settled:
 * an eye dragged over them, none crossing the band, the set's other items
 * written again on every frame (a pulse), or the eye still. Sampled in a
 * predictable V8 of the file's own (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import * as Cesium from 'cesium';
import { createFlooredItems } from './flooredItems.js';
import { predictableTests } from '../../testSupport/predictableV8.mjs';

const allocationTest = predictableTests(import.meta.url);

/** Bytes allocated under each function named `frame`, as `name:line size`. */
async function allocationsUnderFrame(run) {
  const session = new Session();
  session.connect();
  await session.post('HeapProfiler.enable');
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 16,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  run();
  const { profile } = await session.post('HeapProfiler.stopSampling');
  session.disconnect();
  const found = [];
  const under = (node) => {
    if (node.selfSize > 0)
      found.push(
        `${node.callFrame.functionName || '(anonymous)'}:${node.callFrame.lineNumber + 1} ${node.selfSize} B`,
      );
    for (const child of node.children ?? []) under(child);
  };
  const visit = (node) => {
    if (node.callFrame.functionName === 'frame') under(node);
    else for (const child of node.children ?? []) visit(child);
  };
  visit(profile.head);
  return found;
}

allocationTest(
  'a drag over floored items, none crossing the band, with the set’s other items written each frame, allocates nothing',
  async () => {
    // The clock, a number kept in a typed array: one in a closure's variable
    // is boxed anew each time it changes.
    const clock = new Float64Array(1);
    const eye = Cesium.Cartesian3.fromDegrees(-74, 40.75, 1_000);
    const scene = {
      camera: { positionWC: eye },
      getHeight: () => 12.5,
      updateHeight: () => () => {},
      requestRender() {},
    };
    const port = createFlooredItems({
      scene,
      now: () => clock[0],
      requestRender: () => {},
    });
    const kept = new Map();
    const handle = {
      set(list) {
        kept.clear();
        for (let i = 0; i < list.length; i++) kept.set(list[i].id, list[i]);
      },
      upsert(list) {
        for (let i = 0; i < list.length; i++) kept.set(list[i].id, list[i]);
      },
      remove() {},
      clear() {},
      setOptions() {},
      dispose() {},
    };
    port.wrap(handle, () => Cesium.HeightReference.CLAMP_TO_GROUND);
    // Near ones within 500 m of the drag, 1 km under it, so always near;
    // far ones 20 km and more away.
    const items = [];
    for (let i = 0; i < 300; i++) {
      const far = i % 2 === 1;
      items.push({
        id: `p${i}`,
        pos: {
          lon: -74 + (far ? 0.25 + (i % 7) * 0.01 : ((i % 11) - 5) * 0.0008),
          lat: 40.75 + ((i % 13) - 6) * (far ? 0.01 : 0.0006),
          height: 10.5,
        },
        height: 'clampGround',
        floor: 10.5,
        pixelSize: 9,
      });
    }
    handle.set(items);
    const beacons = Array.from({ length: 12 }, (_, i) => ({
      id: `b${i}`,
      pos: { lon: -74 + i * 0.01, lat: 40.7, height: 0 },
      height: 'absolute',
      pixelSize: 20,
    }));
    handle.upsert(beacons);
    // The drag: back and forth over 1.2 km, 30 m a frame, along a path
    // made before.
    const xyz = new Float64Array(81 * 3);
    const at = new Cesium.Cartesian3();
    for (let k = 0; k <= 80; k++) {
      Cesium.Cartesian3.fromDegrees(
        -74.0071 + k * 0.000355,
        40.75,
        1_000,
        Cesium.Ellipsoid.WGS84,
        at,
      );
      xyz[k * 3] = at.x;
      xyz[k * 3 + 1] = at.y;
      xyz[k * 3 + 2] = at.z;
    }
    const sizes = Array.from({ length: 10 }, (_, i) => 20 + i);
    let n = 0;
    // The camera moves (Cesium's work, outside what is sampled).
    const moveEye = () => {
      const k = Math.abs((n % 160) - 80) * 3;
      eye.x = xyz[k];
      eye.y = xyz[k + 1];
      eye.z = xyz[k + 2];
      n += 1;
    };
    // A frame: the beacons breathe, written again, then the floored items'
    // frame runs.
    const frame = () => {
      clock[0] += 16.5;
      for (let i = 0; i < beacons.length; i++)
        beacons[i].pixelSize = sizes[(n + i) % 10];
      handle.upsert(beacons);
      port.beforeRender();
    };
    // Settled: the near ones came near and their glides ended.
    for (let f = 0; f < 30_000; f++) {
      moveEye();
      frame();
    }
    for (let f = 0; f < 600; f++) frame();
    let nearCount = 0;
    for (const item of items)
      if (handle.flooredHeight(item.id) === 12.5) nearCount += 1;
    assert.equal(nearCount, 150, 'the near half clamped');
    assert.deepEqual(
      await allocationsUnderFrame(() => {
        for (let f = 0; f < 400; f++) {
          moveEye();
          frame();
        }
      }),
      [],
      'dragged',
    );
    assert.deepEqual(
      await allocationsUnderFrame(() => {
        for (let f = 0; f < 400; f++) frame();
      }),
      [],
      'still',
    );
  },
);

// Labels and cards that follow floored items, read on every frame: a child
// V8 of their own.
const pinTest = predictableTests(
  import.meta.url,
  'labels following floored items allocate nothing in a predictable V8',
);

pinTest(
  'labels and cards following floored items, read every frame, allocate nothing once the items stand still',
  async () => {
    const { pinAnchor, pinHeight } = await import('../../data/floorPins.js');
    const clock = new Float64Array(1);
    const eye = Cesium.Cartesian3.fromDegrees(-74, 40.75, 1_000);
    const scene = {
      camera: { positionWC: eye },
      getHeight: () => 12.5,
      updateHeight: () => () => {},
      requestRender() {},
    };
    const port = createFlooredItems({
      scene,
      now: () => clock[0],
      requestRender: () => {},
    });
    const handle = {
      set() {},
      upsert() {},
      remove() {},
      clear() {},
      setOptions() {},
      dispose() {},
    };
    port.wrap(handle, () => Cesium.HeightReference.CLAMP_TO_GROUND);
    // Half near (clamped, at the ground read), half far (on their floor).
    const places = Array.from({ length: 40 }, (_, i) => ({
      id: `p${i}`,
      lon: -74 + (i % 2 ? 0.3 : 0.0005) + (i % 5) * 0.0003,
      lat: 40.75 + (i % 7) * 0.0002,
    }));
    handle.set(
      places.map(({ id, lon, lat }) => ({
        id,
        pos: { lon, lat, height: 10.5 },
        height: 'clampGround',
        floor: 10.5,
      })),
    );
    const anchors = places.map(({ id, lon, lat }) =>
      pinAnchor(() => handle, id, lon, lat, 10.5),
    );
    const heights = places.map(({ id }) => pinHeight(() => handle, id, 10.5));
    const sum = new Float64Array(1);
    const frame = () => {
      clock[0] += 16.5;
      port.beforeRender();
      for (let i = 0; i < anchors.length; i++) {
        sum[0] += anchors[i]().z;
        sum[0] += heights[i]();
      }
    };
    // Settled: the near ones came near, their glides over.
    for (let f = 0; f < 3_000; f++) frame();
    assert.equal(heights[0](), 12.5, 'a near one on the ground read');
    assert.equal(heights[1](), 10.5, 'a far one on its floor');
    assert.deepEqual(
      await allocationsUnderFrame(() => {
        for (let f = 0; f < 400; f++) frame();
      }),
      [],
    );
  },
);
