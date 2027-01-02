/**
 * A station model's flight axes hold arrays, so they must not share the
 * hidden class of the `{x, y, z}` vectors (`vec()`): arrays held in that
 * class turn every vector's number fields into boxed ones, and every vector
 * write anywhere in the app allocates. After a station model has run with
 * the station tracked, writing numbers into a vector allocates nothing.
 * Sampled in a predictable V8 of the file's own (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { createStationModel, stationFlightAxes } from './stationModel.js';
import { stationModelScene } from '../../testSupport/stationModelScene.mjs';
import { vec } from '../../geo/vector.js';
import { predictableTests } from '../../testSupport/predictableV8.mjs';

const allocationTest = predictableTests(import.meta.url);

allocationTest(
  'writing numbers into a vector allocates nothing once a station model has run',
  async () => {
    // The model's own axes, filled while the station is tracked (frames
    // 90-120 of the scene), and one made by stationFlightAxes.
    const scene = stationModelScene(createStationModel, { events: true });
    for (let f = 0; f < 130; f++) scene.step(f);
    assert.ok(
      stationFlightAxes(vec(6_771_000, 0, 0), vec(0, 7_660.5, 0)),
      'flight axes were made',
    );
    const v = vec(0.5, 0.5, 0.5);
    // Fractional numbers, never small integers, so each is a double; the
    // running number is the frame's own (one kept in a closure would box).
    function frame() {
      let k = v.x;
      for (let i = 0; i < 1000; i++) {
        k += 0.125;
        v.x = k;
        v.y = k * 1.5;
        v.z = k * 2.5;
      }
    }
    for (let i = 0; i < 50; i++) frame();
    const session = new Session();
    session.connect();
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 16,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (let i = 0; i < 200; i++) frame();
    const { profile } = await session.post('HeapProfiler.stopSampling');
    session.disconnect();
    let bytes = 0;
    const under = (node) => {
      bytes += node.selfSize;
      for (const child of node.children ?? []) under(child);
    };
    const visit = (node) => {
      if (node.callFrame.functionName === 'frame') under(node);
      else for (const child of node.children ?? []) visit(child);
    };
    visit(profile.head);
    assert.ok(Number.isFinite(v.x + v.y + v.z));
    assert.equal(bytes, 0, `${bytes} B in vector writes`);
  },
);
