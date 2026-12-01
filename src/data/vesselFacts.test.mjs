import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sentenceCase,
  vesselFacts,
  vesselRowNote,
  vesselSizeText,
  vesselTypeLabel,
} from './vesselFacts.js';

const LIVE = {
  name: 'ECODIAMOND',
  mmsi: '240490800',
  shipType: '79',
  destination: 'NLRTM',
  length: 144,
  beam: 23,
};

test('a layer record and its Context record read as the same facts', () => {
  const layer = vesselFacts({
    type: '84',
    speed: 8.26,
    course: 211.6,
    heading: null,
    destination: ' PERIOXI ',
    mmsi: '240490800',
    length: 144,
    beam: 23,
    lastPositionEpoch: Date.UTC(2026, 0, 1, 17, 41, 48) / 1000,
  });
  const context = vesselFacts({
    shipType: '84',
    speedKts: 8.26,
    courseDeg: 211.6,
    headingDeg: null,
    destination: 'PERIOXI',
    mmsi: '240490800',
    length: 144,
    beam: 23,
    positionEpochSec: Date.UTC(2026, 0, 1, 17, 41, 48) / 1000,
  });
  assert.deepEqual(layer, context);
  assert.deepEqual(layer, {
    typeToken: 'TANKER',
    speedKn: 8.3,
    courseDeg: 212,
    destination: 'PERIOXI',
    mmsi: '240490800',
    lengthM: 144,
    beamM: 23,
    positionTime: '17:41:48',
    navState: '',
  });
});

test('unknown facts are null or empty, never NaN', () => {
  assert.deepEqual(vesselFacts(null), {
    typeToken: '',
    speedKn: null,
    courseDeg: null,
    destination: '',
    mmsi: '',
    lengthM: null,
    beamM: null,
    positionTime: '',
    navState: '',
  });
});

test('the type reads in capitals on the callout and sentence case elsewhere', () => {
  const facts = vesselFacts(LIVE);
  assert.equal(vesselTypeLabel(facts, { capitals: true }), 'CARGO');
  assert.equal(vesselTypeLabel(facts), 'Cargo');
  assert.equal(sentenceCase('HIGH-SPEED'), 'High-speed');
  assert.equal(sentenceCase('Oil Products Tanker'), 'Oil Products Tanker');
});

test('size reads as length × beam, or the length alone', () => {
  assert.equal(vesselSizeText(vesselFacts(LIVE)), '144 × 23 m');
  assert.equal(vesselSizeText({ lengthM: 90, beamM: null }), '90 m');
  assert.equal(vesselSizeText({ lengthM: null, beamM: 12 }), '');
});

test('a row note: type, speed when moving, else its anchor or mooring', () => {
  assert.equal(
    vesselRowNote({ ...LIVE, shipType: '84', destination: 'PERIOXI' }),
    'Tanker · → PERIOXI',
  );
  assert.equal(
    vesselRowNote({ ...LIVE, speedKts: 8, destination: 'GR JSY' }),
    'Cargo · 8 kt · → GR JSY',
  );
  assert.equal(
    vesselRowNote({ ...LIVE, speedKts: 0.1, navStatus: 1 }),
    'Cargo · At anchor · → NLRTM',
  );
  assert.equal(
    vesselRowNote({ ...LIVE, speedKts: 0, navStatus: 'Moored' }),
    'Cargo · Moored · → NLRTM',
  );
  assert.equal(vesselRowNote({ speedKts: 0 }), '');
});

test('the card reads course over ground; the callout may lead with heading', () => {
  const record = { heading: 270, course: 90, speed: 10 };
  assert.equal(vesselFacts(record).courseDeg, 90);
  assert.equal(vesselFacts(record, { headingFirst: true }).courseDeg, 270);
  assert.equal(vesselFacts({ headingDeg: 45 }).courseDeg, 45);
});
