/**
 * Asking whether each contact is known military, as layers do per contact
 * per frame, allocates nothing for an id as the feeds give it (lower-case):
 * sampled in a predictable V8 of the file's own
 * (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { createMilitaryRegistry } from './classification.js';
import { predictableTests } from '../../testSupport/predictableV8.mjs';

const allocationTest = predictableTests(import.meta.url);

allocationTest(
  'asking whether each of thousands of contacts is military allocates nothing',
  async () => {
    const registry = createMilitaryRegistry({
      source: { getSnapshot() {}, getIdentities() {} },
    });
    const ids = Array.from({ length: 3000 }, (_, i) =>
      (0x400000 + i * 7).toString(16),
    );
    registry.registerMilitaryIcaos(ids.slice(0, 300));
    // Answers counted in a typed array: nothing allocated to keep them.
    const asked = new Int32Array(2);
    const frame = () => {
      for (let i = 0; i < ids.length; i++)
        asked[registry.isMilitaryIcao(ids[i]) ? 1 : 0]++;
    };
    for (let f = 0; f < 600; f++) frame();
    asked.fill(0);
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
    assert.equal(asked[1], 200 * 300);
    assert.equal(asked[0], 200 * 2700);
    assert.deepEqual(found, []);
  },
);
