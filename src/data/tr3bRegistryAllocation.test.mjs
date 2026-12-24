/**
 * Asking whether each contact is a TR-3B, as the fleet pass does for every
 * contact every frame, allocates nothing for an id as the feeds give it
 * (lower-case, nothing to trim), converted or not: sampled in a predictable
 * V8 of the file's own (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { isTr3b, clearTr3bRegistry, setTr3b } from './tr3bRegistry.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';

const allocationTest = predictableTests(import.meta.url);

/** ICAO addresses, as the feeds give them. */
const IDS = Array.from({ length: 3000 }, (_, i) =>
  (0x400000 + i * 7).toString(16),
);

/** Bytes allocated under `frame` over 200 calls of it, after 600 to warm. */
async function sampled(frame) {
  for (let f = 0; f < 600; f++) frame();
  const session = new Session();
  session.connect();
  await session.post('HeapProfiler.enable');
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 16,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let f = 0; f < 200; f++) frame();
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
  'with none converted, asking for each of thousands of contacts allocates nothing',
  async () => {
    clearTr3bRegistry();
    // Answers counted in a typed array: nothing allocated to keep them.
    const asked = new Int32Array(2);
    const frame = () => {
      for (let i = 0; i < IDS.length; i++) asked[isTr3b(IDS[i]) ? 1 : 0]++;
    };
    const found = await sampled(frame);
    assert.equal(asked[1], 0);
    assert.equal(asked[0], 800 * IDS.length);
    assert.deepEqual(found, []);
  },
);

allocationTest(
  'with one converted, asking for each of thousands of other contacts allocates nothing',
  async () => {
    clearTr3bRegistry();
    setTr3b('ffffff', true);
    const asked = new Int32Array(2);
    const frame = () => {
      for (let i = 0; i < IDS.length; i++) asked[isTr3b(IDS[i]) ? 1 : 0]++;
    };
    const found = await sampled(frame);
    clearTr3bRegistry();
    assert.equal(asked[1], 0);
    assert.equal(asked[0], 800 * IDS.length);
    assert.deepEqual(found, []);
  },
);

allocationTest(
  'a contact converted, asked by the key it was converted under, allocates nothing',
  async () => {
    clearTr3bRegistry();
    setTr3b(IDS[0], true);
    const asked = new Int32Array(1);
    const frame = () => {
      for (let i = 0; i < 3000; i++) if (isTr3b(IDS[0])) asked[0]++;
    };
    const found = await sampled(frame);
    clearTr3bRegistry();
    assert.equal(asked[0], 800 * 3000);
    assert.deepEqual(found, []);
  },
);
