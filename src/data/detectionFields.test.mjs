import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { declareDetectionFields } from './detectionFields.js';

const declared = () => {
  const object = {};
  declareDetectionFields(object);
  return Object.keys(object);
};

test('it declares every field detection writes on a layer object, each unwritten', () => {
  const source = readFileSync(
    new URL('./detection.js', import.meta.url),
    'utf8',
  );
  // Detection's names for a layer's object: `obj`, `item`, `tracked`.
  const written = new Set(
    [...source.matchAll(/\b(?:obj|item|tracked)\.(_[A-Za-z]+) =\s/g)].map(
      (m) => m[1],
    ),
  );
  assert.deepEqual([...written].sort(), [...declared()].sort());
  const object = {};
  declareDetectionFields(object);
  for (const value of Object.values(object)) assert.equal(value, undefined);
});
