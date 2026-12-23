import test from 'node:test';
import assert from 'node:assert/strict';
import { createReferenceSources } from './reference.js';
import { createStandaloneReferenceSources } from '../standalone/layerSources.js';

test('reference factories retain compatibility without starting acquisition or sharing instances', (t) => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', () => {
    requests++;
    throw new Error('unexpected acquisition');
  });
  assert.equal(createReferenceSources, createStandaloneReferenceSources);
  const first = createReferenceSources();
  const second = createReferenceSources();
  assert.deepEqual(Object.keys(first), [
    'earthquakes',
    'volcanoes',
    'power-outages',
    'tsunami',
    'airspace',
    'flood-gauges',
    'air-quality',
    'fire-perimeters',
    'drone-airspace',
    'wildlife-sightings',
    'cables',
    'gnss-integrity',
  ]);
  assert.notEqual(first.earthquakes, second.earthquakes);
  assert.notEqual(first['air-quality'], second['air-quality']);
  assert.notEqual(first['fire-perimeters'], second['fire-perimeters']);
  assert.notEqual(first['drone-airspace'], second['drone-airspace']);
  assert.notEqual(first['wildlife-sightings'], second['wildlife-sightings']);
  assert.notEqual(first.cables, second.cables);
  assert.notEqual(first['gnss-integrity'], second['gnss-integrity']);
  assert.equal(typeof first.earthquakes.getSnapshot, 'function');
  assert.notEqual(first.volcanoes, second.volcanoes);
  assert.equal(typeof first.volcanoes.getSnapshot, 'function');
  assert.notEqual(first['power-outages'], second['power-outages']);
  assert.equal(typeof first['power-outages'].getSnapshot, 'function');
  assert.notEqual(first.tsunami, second.tsunami);
  assert.equal(typeof first.tsunami.getSnapshot, 'function');
  assert.notEqual(first.airspace, second.airspace);
  assert.equal(typeof first.airspace.getSnapshot, 'function');
  assert.notEqual(first['flood-gauges'], second['flood-gauges']);
  assert.equal(typeof first['flood-gauges'].getSnapshot, 'function');
  assert.equal(typeof first['air-quality'].getSnapshot, 'function');
  assert.equal(typeof first['fire-perimeters'].getSnapshot, 'function');
  assert.equal(typeof first['drone-airspace'].getSnapshot, 'function');
  assert.equal(typeof first['wildlife-sightings'].getSnapshot, 'function');
  assert.equal(typeof first.cables.fetch, 'function');
  assert.equal(typeof first['gnss-integrity'].getSnapshot, 'function');
  assert.equal(requests, 0);
});
