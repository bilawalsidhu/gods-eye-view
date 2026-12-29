import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { useSmartLayersStore } from './smartLayers.js';

test('Smart Layers ranks only held layers and a returning layer arrives last', () => {
  const smart = useSmartLayersStore(createPinia());
  const hold = (...autoActiveIds) =>
    smart.publish({ enabled: true, autoActiveIds });
  hold('satellites');
  assert.equal(smart.autoRank('flights'), 0);
  assert.ok(smart.autoRank('satellites') > 0);
  hold('flights', 'satellites');
  assert.ok(smart.autoRank('flights') > smart.autoRank('satellites'));
  hold('flights');
  assert.equal(smart.autoRank('satellites'), 0);
  hold('satellites', 'flights');
  assert.ok(smart.autoRank('satellites') > smart.autoRank('flights'));
});

test('pending Cameras keep their arrival rank but get the AUTO chip only when active', () => {
  const smart = useSmartLayersStore(createPinia());
  smart.publish({
    enabled: true,
    autoActiveIds: ['transit'],
    pendingAutoIds: ['cctv'],
  });
  const rank = smart.autoRank('cctv');
  assert.ok(rank > smart.autoRank('transit'));
  assert.equal(smart.autoIds.has('cctv'), false);
  smart.publish({ enabled: true, autoActiveIds: ['transit', 'rail', 'cctv'] });
  assert.equal(smart.autoRank('cctv'), rank);
  assert.ok(smart.autoRank('rail') > rank);
  assert.equal(smart.autoIds.has('cctv'), true);
});
