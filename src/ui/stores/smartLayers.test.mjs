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
