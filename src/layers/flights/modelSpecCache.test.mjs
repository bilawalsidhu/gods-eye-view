/**
 * The layers' model spec cache, read through nested maps (type, category,
 * callsign rule), keeps what the cache key named: two aircraft share a spec
 * exactly when their keys (`aircraftModelSpecCacheKey`) are the same, but
 * for keys whose text ran into each other (a `|` in a type or category),
 * which are now apart. And a
 * spec asked again allocates nothing: sampled in a predictable V8 of the
 * file's own (testSupport/predictableV8.mjs).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { fetchPublicFile } from '../../testSupport/fleetGlb.mjs';
import { loadFleetModelSet } from '../../data/fleetModels.js';
import {
  aircraftLayerModelSpec,
  aircraftModelSpecCacheKey,
} from './modelSpec.js';
import { predictableTests } from '../../testSupport/predictableV8.mjs';

const TYPES = JSON.parse(
  readFileSync(
    new URL('../../../public/models/fleet/types.json', import.meta.url),
  ),
);

/**
 * Aircraft over every type the set names, with categories and callsigns
 * (`feedOnly`: categories as feeds give them, strings or none; a category
 * of another kind is made a key's text, a new string).
 */
function aircraft(feedOnly = false) {
  const types = [
    ...Object.keys(TYPES.aircraft),
    ...Object.keys(TYPES.helicopters),
    ...Object.keys(TYPES.aircraft_callsign),
    'ZZZZ',
    '',
  ];
  const categories = feedOnly
    ? [undefined, null, '', 'A1', 'A3', 'C1', 'C3']
    : [undefined, null, '', 'A1', 'A3', 'C1', 'C3', 3];
  const callsigns = [
    undefined,
    null,
    'FIRE12',
    'PUSH4',
    'TUG7',
    'SQB1',
    'DAL123',
  ];
  const out = [];
  for (const typeCode of types)
    for (const category of categories)
      for (const callsign of callsigns)
        out.push({ typeCode, category, callsign });
  // By `type`, not `typeCode`.
  out.push(
    { type: 'B738', category: 'A3' },
    { type: 'ZVEH', callsign: 'FIRE1' },
  );
  return out;
}

test('two aircraft share a cached spec exactly when their cache keys match', async () => {
  await loadFleetModelSet({ fetchImpl: fetchPublicFile });
  const list = aircraft();
  const byKey = new Map();
  for (const a of list) {
    const key = aircraftModelSpecCacheKey(a);
    const spec = aircraftLayerModelSpec(a);
    assert.ok(spec.model, `${key}: a spec once the set has loaded`);
    const seen = byKey.get(key);
    if (seen === undefined) byKey.set(key, spec);
    else assert.equal(spec, seen, `${key}: the spec its key's first held`);
  }
  // And no two keys share one.
  const specs = new Set(byKey.values());
  assert.equal(specs.size, byKey.size, 'one spec a key');
});

test("a type or category holding the key's separator no longer shares a spec it should not", async () => {
  await loadFleetModelSet({ fetchImpl: fetchPublicFile });
  const a = { typeCode: 'A|B', category: 'C' };
  const b = { typeCode: 'A', category: 'B|C' };
  // Their keys' text was the same.
  assert.equal(aircraftModelSpecCacheKey(a), aircraftModelSpecCacheKey(b));
  // Kept apart: each its own entry.
  assert.notEqual(aircraftLayerModelSpec(a), aircraftLayerModelSpec(b));
});

const allocationTest = predictableTests(import.meta.url);

allocationTest(
  'a spec asked again for thousands of aircraft allocates nothing',
  async () => {
    await loadFleetModelSet({ fetchImpl: fetchPublicFile });
    // Airport vehicles (a type picking its model by callsign) work their
    // callsign's rule out on each ask, a few new strings: few in a feed.
    const list = aircraft(true).filter(
      (a) => !Object.hasOwn(TYPES.aircraft_callsign, a.typeCode ?? a.type),
    );
    // Every one asked once: cached.
    for (const a of list) aircraftLayerModelSpec(a);
    const asked = new Int32Array(1);
    const frame = () => {
      for (let i = 0; i < list.length; i++)
        if (aircraftLayerModelSpec(list[i]).model) asked[0]++;
    };
    for (let f = 0; f < 200; f++) frame();
    asked[0] = 0;
    const session = new Session();
    session.connect();
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 16,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (let f = 0; f < 100; f++) frame();
    const { profile } = await session.post('HeapProfiler.stopSampling');
    session.disconnect();
    // Every byte made while asking (the loop itself makes none).
    let bytes = 0;
    const all = (node) => {
      bytes += node.selfSize;
      for (const child of node.children ?? []) all(child);
    };
    all(profile.head);
    assert.equal(asked[0], 100 * list.length);
    const perAsk = bytes / (100 * list.length);
    assert.ok(perAsk < 1, `${perAsk.toFixed(2)} B an ask`);
  },
);
