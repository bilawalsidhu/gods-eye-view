/**
 * Reading Nearby's satellites from a new positions answer makes no object
 * for each satellite once its points exist: the light points are updated in
 * place, so what one read allocates does not grow with the catalog. Sampled
 * in a predictable V8 of its own (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { createRecords } from './records.js';
import { POSITION_FOUND } from './sgp4Geodetic.js';
import { predictableTests } from '../../testSupport/predictableV8.mjs';

const allocationTest = predictableTests(
  import.meta.url,
  'the Nearby satellites allocation test passes in a predictable V8 of its own',
);

const AT = Date.UTC(2026, 0, 1);

/**
 * Bytes sampled under the test's `read` for `reads` reads of `count`
 * satellites, and where they were made.
 */
async function sampledBytes(count, reads) {
  const catalog = new Map();
  const index = new Map();
  for (let i = 0; i < count; i++) {
    const noradId = 10_000 + i;
    catalog.set(noradId, {
      name: `SAT-${i}`,
      satrec: { id: i },
      group: i % 4 === 0 ? 'dense' : 'weather',
      satelliteClass: 'weather',
    });
    index.set(noradId, i);
  }
  const answers = [0, 1].map((k) => ({
    atMs: AT,
    receivedAtMs: Date.now(),
    key: 1,
    index,
    status: new Uint8Array(count).fill(POSITION_FOUND),
    lat: Float64Array.from(
      { length: count },
      (_, i) => ((i * 7 + k) % 170) - 85,
    ),
    lon: Float64Array.from(
      { length: count },
      (_, i) => ((i * 13 + k) % 350) - 175,
    ),
    altitudeM: new Float64Array(count).fill(550_000 + k),
    speedMps: new Float64Array(count).fill(k ? NaN : 7600),
  }));
  let latest = answers[0];
  let requests = 0;
  const state = {
    _enabled: true,
    _catalog: catalog,
    _catalogRevision: 1,
    _trackedNorad: 10_001,
    now: () => AT,
  };
  const parts = {
    positions: {
      available: () => true,
      latest: () => latest,
      isCurrent: () => true,
      request: () => requests++,
    },
    controls: { _classVisible: () => true },
    rendering: { _pointPosition: () => null },
  };
  const records = createRecords({ state, parts });
  let total = 0;
  // A new answer each read, as the worker gives, read as Nearby does.
  const read = (n) => {
    latest = answers[n & 1];
    const answer = records.getNearbyRecords(100_000);
    total += answer.points.length;
  };
  for (let n = 0; n < 3000; n++) read(n);
  const session = new Session();
  session.connect();
  await session.post('HeapProfiler.enable');
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 16,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let n = 0; n < reads; n++) read(n);
  const { profile } = await session.post('HeapProfiler.stopSampling');
  session.disconnect();
  assert.equal(requests, 0);
  assert.equal(total, (3000 + reads) * count);
  let bytes = 0;
  const sites = new Map();
  const under = (node) => {
    bytes += node.selfSize;
    if (node.selfSize) {
      const site = `${node.callFrame.functionName} ${node.callFrame.url.split('/').pop()}:${node.callFrame.lineNumber + 1}`;
      sites.set(site, (sites.get(site) || 0) + node.selfSize);
    }
    for (const child of node.children ?? []) under(child);
  };
  const visit = (node) => {
    if (
      node.callFrame.functionName === 'read' &&
      node.callFrame.url.endsWith('/nearbyAllocation.test.mjs')
    )
      under(node);
    else for (const child of node.children ?? []) visit(child);
  };
  visit(profile.head);
  return { bytes, sites: [...sites] };
}

allocationTest(
  'a new answer read for Nearby makes no object for each satellite',
  async () => {
    const reads = 200;
    const { bytes, sites } = await sampledBytes(2000, reads);
    // One object a satellite would be 2000 × 16 B or more a read; what is
    // left is the read's own few objects (its result, its callbacks).
    assert.ok(
      bytes / reads < 512,
      `${bytes / reads} B a read: ${JSON.stringify(sites)}`,
    );
  },
);
