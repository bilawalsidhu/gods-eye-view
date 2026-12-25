import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeEntity } from './entityContext.js';
import { setLocale } from '../i18n/index.js';
import { factValue } from '../ui/stores/entityCard.js';
import { sentenceCase } from './sentenceCase.js';
import {
  vesselFacts,
  vesselRowNote,
  vesselSizeFact,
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
    imo: '',
    lengthM: 144,
    beamM: 23,
    positionTime: '17:41:48',
    mark: null,
  });
});

test('an IMO number is read as given and kept only when its check digit fits', () => {
  for (const imo of ['9811000', 9811000, 'IMO 9811000', ' imo9811000 '])
    assert.equal(vesselFacts({ imo }).imo, '9811000');
  for (const imo of ['9811001', '0000000', '0', '981100', '02301234', null])
    assert.equal(vesselFacts({ imo }).imo, '');
});

test('unknown facts are null or empty, never NaN', () => {
  assert.deepEqual(vesselFacts(null), {
    typeToken: '',
    speedKn: null,
    courseDeg: null,
    destination: '',
    mmsi: '',
    imo: '',
    lengthM: null,
    beamM: null,
    positionTime: '',
    mark: null,
  });
});

test('the type reads in sentence case', () => {
  const facts = vesselFacts(LIVE);
  assert.equal(sentenceCase('LNG TANKER'), 'LNG tanker');
  assert.equal(vesselTypeLabel(facts), 'Cargo');
  assert.equal(sentenceCase('HIGH-SPEED'), 'High-speed');
  assert.equal(sentenceCase('Oil Products Tanker'), 'Oil Products Tanker');
});

test('size reads as length × beam, or the length alone', () => {
  assert.equal(vesselSizeFact(vesselFacts(LIVE)).value, '144 × 23 m');
  assert.equal(vesselSizeFact({ lengthM: 90, beamM: null }).value, '90 m');
  assert.equal(vesselSizeFact({ lengthM: null, beamM: 12 }), null);
});

test('a row note: type, speed when moving, and destination', () => {
  assert.equal(
    vesselRowNote({ ...LIVE, shipType: '84', destination: 'PERIOXI' }),
    'Tanker · → PERIOXI',
  );
  assert.equal(
    vesselRowNote({ ...LIVE, speedKts: 8, destination: 'GR JSY' }),
    'Cargo · 8 kt · → GR JSY',
  );
  assert.equal(vesselRowNote({ ...LIVE, speedKts: 0.1 }), 'Cargo · → NLRTM');
  assert.equal(vesselRowNote({ speedKts: 0 }), '');
});

test('the card reads course over ground only', () => {
  const record = { heading: 270, course: 90, speed: 10 };
  assert.equal(vesselFacts(record).courseDeg, 90);
  assert.equal(vesselFacts({ headingDeg: 45 }).courseDeg, null);
});

/** A vessel card's facts for a Context record. */
function cardFacts(record) {
  const row = {
    id: 'S1',
    name: 'S1',
    lat: 37,
    lon: 23,
    mmsi: '240490800',
    shipType: '70',
    ...record,
  };
  const layer = {
    id: 'ais-live-vessels',
    name: 'Vessels',
    enabled: true,
    module: { getAnalystRecords: () => [row] },
  };
  const layers = new Map([[layer.id, layer]]);
  return describeEntity(
    {
      layers,
      isEnabled: (id) => layers.get(id)?.enabled === true,
      getAll: () => [...layers.values()],
    },
    { layerId: layer.id, id: row.id },
  ).facts;
}

const course = (record) =>
  cardFacts(record).find((f) => f.field === 'courseDeg')?.value;

test('a missing course over ground is not filled with the heading', () => {
  assert.equal(course({ courseDeg: null, headingDeg: 45 }), '—');
});

test('a real course (0° included) is shown', () => {
  assert.equal(course({ courseDeg: 90, headingDeg: 45 }), '90°');
  assert.equal(course({ courseDeg: 0, headingDeg: 45 }), '0°');
});

test('a beam-only vessel shows its beam', () => {
  const facts = cardFacts({ length: null, beam: 12 });
  const beam = facts.find((f) => f.field === 'beam');
  assert.equal(beam.label, 'Beam');
  assert.equal(beam.value, '12 m');
  assert.equal(
    facts.some((f) => f.field === 'size'),
    false,
  );
});

test('controls keep their output', () => {
  const size = (r) => cardFacts(r).find((f) => f.field === 'size')?.value;
  assert.equal(size({ length: 144, beam: 23 }), '144 × 23 m');
  assert.equal(size({ length: 144, beam: null }), '144 m');
  assert.equal(size({ length: null, beam: null }), undefined);
});

test('an open vessel card shows its type in the new language', async () => {
  await setLocale('en');
  try {
    const type = cardFacts({ shipType: 80 }).find(
      (f) => f.field === 'vesselType',
    );
    assert.equal(factValue(type), 'Tanker');
    await setLocale('ru');
    assert.equal(factValue(type), 'Танкер');
  } finally {
    await setLocale('en');
  }
});
