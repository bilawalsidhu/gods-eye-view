import test from 'node:test';
import assert from 'node:assert/strict';
import { createLru } from './lru.js';

test('reading an entry renews it, so the least recently used one goes', () => {
  const lru = createLru(2);
  lru.set('a', 1);
  lru.set('b', 2);
  assert.equal(lru.get('a'), 1);
  lru.set('c', 3);
  assert.equal(lru.get('b'), undefined);
  assert.equal(lru.get('a'), 1);
  assert.equal(lru.get('c'), 3);
});

test('setting an existing key renews it; delete and clear remove entries', () => {
  const lru = createLru(2);
  lru.set('a', 1);
  lru.set('b', 2);
  lru.set('a', 10);
  lru.set('c', 3);
  assert.equal(lru.get('b'), undefined);
  assert.equal(lru.get('a'), 10);
  lru.delete('a');
  assert.equal(lru.get('a'), undefined);
  lru.clear();
  assert.equal(lru.get('c'), undefined);
});
