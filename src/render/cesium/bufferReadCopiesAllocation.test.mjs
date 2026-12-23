/**
 * Reads of a kept buffer (bufferReadCopies.js) allocate nothing once the
 * buffer has been read the same way before: positions and indices read again
 * and again, as a height read over 3D tiles reads them. Sampled in a
 * predictable V8 of the file's own (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import * as Cesium from 'cesium';
import { keepBufferReadCopies } from './bufferReadCopies.js';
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

/** A WebGL 2 context holding buffers in memory, as Cesium's Buffer uses it. */
function fakeGl() {
  const bound = new Map();
  return {
    isContextLost: () => false,
    createBuffer: () => ({ bytes: null }),
    deleteBuffer() {},
    bindBuffer(target, buffer) {
      bound.set(target, buffer);
    },
    bufferData(target, data) {
      bound.get(target).bytes = new Uint8Array(
        data.buffer,
        data.byteOffset,
        data.byteLength,
      ).slice();
    },
    getBufferSubData(target, srcByteOffset, dst) {
      dst.set(bound.get(target).bytes.subarray(srcByteOffset));
    },
  };
}

allocationTest(
  'reading kept positions and indices again allocates nothing',
  async () => {
    keepBufferReadCopies(Cesium);
    const context = { _gl: fakeGl(), _webgl2: true };
    const positions = new Float32Array(3 * 500);
    for (let i = 0; i < positions.length; i++) positions[i] = i * 0.25;
    const vertices = Cesium.Buffer.createVertexBuffer({
      context,
      typedArray: positions,
      usage: Cesium.BufferUsage.STATIC_DRAW,
    });
    const indices = Cesium.Buffer.createIndexBuffer({
      context,
      typedArray: new Uint16Array(900).map((_, i) => i % 500),
      usage: Cesium.BufferUsage.STATIC_DRAW,
      indexDatatype: Cesium.IndexDatatype.UNSIGNED_SHORT,
    });
    // The caller's arrays, made once (pickModel makes its own each pick,
    // outside what is sampled here).
    const readPositions = new Float32Array(3 * 400);
    const readIndices = new Uint16Array(900);
    const frame = () => {
      vertices.getBufferData(readPositions, 12, 0, readPositions.length);
      indices.getBufferData(readIndices);
    };
    for (let i = 0; i < 20_000; i++) frame();
    assert.deepEqual(readPositions, positions.subarray(3, 3 + 1200));
    assert.deepEqual(
      await allocationsUnderFrame(() => {
        for (let i = 0; i < 2_000; i++) frame();
      }),
      [],
    );
  },
);
