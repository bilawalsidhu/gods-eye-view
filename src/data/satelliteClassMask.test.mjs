import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeSatelliteClassMask,
  normalizeSatelliteClassMask,
} from './satelliteClassMask.js';

const ALL = Object.freeze({
  stations: true,
  imaging: true,
  telecom: true,
  probes: true,
  debris: true,
  classified: true,
});
const NONE = Object.freeze(
  Object.fromEntries(Object.keys(ALL).map((id) => [id, false])),
);

test('letters written before the classified class show it where they show imaging', () => {
  assert.equal(decodeSatelliteClassMask('sitpd').classified, true);
  assert.equal(decodeSatelliteClassMask('tp').classified, false);
  assert.equal(decodeSatelliteClassMask('0').classified, false);
});

test('a class choice keeps its letters unless classified parts from imaging', () => {
  assert.equal(normalizeSatelliteClassMask(ALL), 'sitpd');
  assert.equal(normalizeSatelliteClassMask({ debris: false }), 'sitp');
  assert.equal(normalizeSatelliteClassMask(NONE), '0');
  assert.equal(
    normalizeSatelliteClassMask({ ...ALL, classified: false }),
    'sitpdx',
  );
  assert.equal(
    normalizeSatelliteClassMask({ ...ALL, imaging: false }),
    'stpdc',
  );
  assert.equal(normalizeSatelliteClassMask({ ...NONE, classified: true }), 'c');
});

test('every class choice comes back from its letters', () => {
  const ids = Object.keys(ALL);
  for (let bits = 0; bits < 1 << ids.length; bits += 1) {
    const choice = Object.fromEntries(
      ids.map((id, index) => [id, Boolean(bits & (1 << index))]),
    );
    const mask = normalizeSatelliteClassMask(choice);
    assert.deepEqual(decodeSatelliteClassMask(mask), choice, mask);
  }
});

test('letters out of order or unknown are refused', () => {
  // `c` with imaging and `x` without it say nothing the letters do not.
  for (const mask of ['', 'ds', 'sitpdq', 'cx', 'xs', 'sitpdc', 'ic', 'x', 'tx'])
    assert.equal(decodeSatelliteClassMask(mask), null, mask);
});
