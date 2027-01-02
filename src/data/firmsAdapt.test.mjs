// src/data/firmsAdapt.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adaptFirmsRecords,
  normalizeConfidence,
  normalizeSensor,
  parseAcquisitionMs,
} from './firmsAdapt.js';

/** A proxy record as served by /api/firms (firmsCsv.js parser shape). */
const proxyRecord = (overrides = {}) => ({
  lat: 38.99488,
  lon: -121.67046,
  frp: 0.53,
  confidence: 'n',
  brightness: 303.6,
  brightnessTi5: 290.73,
  daynight: 'N',
  acqDate: '2026-07-16',
  acqTime: '1006',
  satellite: 'N20',
  instrument: 'VIIRS',
  ...overrides,
});

test('adapter maps a proxy record into the internal fire-record shape', () => {
  const [fire] = adaptFirmsRecords([proxyRecord()]);
  assert.equal(fire.index, 0);
  assert.equal(fire.lat, 38.99488);
  assert.equal(fire.lon, -121.67046);
  assert.equal(fire.frp, 0.53);
  assert.equal(fire.confidence, 0.6); // 'n' (nominal) → 0.6
  assert.equal(fire.brightness, 303.6);
  assert.equal(fire.night, true); // daynight 'N'
  assert.equal(fire.acqMs, Date.UTC(2026, 6, 16, 10, 6));
  assert.equal(fire.sensor, 'VIIRS');
  assert.equal(fire.satellite, 'N20');
  assert.equal(fire.contextEntity, null);
  assert.equal(fire.position, null);
});

test('categorical confidence → 0..1 (l/n/h and word forms)', () => {
  assert.equal(normalizeConfidence('l'), 0.3);
  assert.equal(normalizeConfidence('n'), 0.6);
  assert.equal(normalizeConfidence('h'), 0.9);
  assert.equal(normalizeConfidence('low'), 0.3);
  assert.equal(normalizeConfidence('nominal'), 0.6);
  assert.equal(normalizeConfidence('high'), 0.9);
});

test('numeric confidence (MODIS-style) → value/100, clamped', () => {
  assert.equal(normalizeConfidence(85), 0.85);
  assert.equal(normalizeConfidence('85'), 0.85);
  assert.equal(normalizeConfidence(120), 1);
  assert.equal(normalizeConfidence('garbage'), 0);
});

test('unpadded acq_time parses in the adapter path ("45" = 00:45Z)', () => {
  const [fire] = adaptFirmsRecords([proxyRecord({ acqTime: '45' })]);
  assert.equal(fire.acqMs, Date.UTC(2026, 6, 16, 0, 45));
});

test('parseAcquisitionMs: memo cache is honored, invalid input → 0', () => {
  const cache = new Map();
  assert.equal(
    parseAcquisitionMs('2026-07-16', '1006', cache),
    Date.UTC(2026, 6, 16, 10, 6),
  );
  assert.equal(cache.size, 1);
  assert.equal(
    parseAcquisitionMs('2026-07-16', '1006', cache),
    Date.UTC(2026, 6, 16, 10, 6),
  );
  assert.equal(parseAcquisitionMs(undefined, '1006', cache), 0);
});

test('impossible acquisition dates stay untimed instead of rolling forward', () => {
  for (const [date, time] of [
    ['2026-02-30', '1200'],
    ['2026-04-31', '1200'],
    ['2026-13-01', '1200'],
    ['2026-07-16', '2400'],
    ['2026-07-16', '1260'],
  ]) {
    assert.equal(parseAcquisitionMs(date, time), 0, `${date}:${time}`);
    const [fire] = adaptFirmsRecords([
      proxyRecord({ acqDate: date, acqTime: time }),
    ]);
    assert.equal(fire.acqMs, 0, `${date}:${time}`);
    assert.equal(fire.lat, 38.99488);
  }
  const [leap] = adaptFirmsRecords([
    proxyRecord({ acqDate: '2024-02-29', acqTime: '45' }),
  ]);
  assert.equal(leap.acqMs, Date.UTC(2024, 1, 29, 0, 45));
});

test('FIRMS rejects missing, malformed and out-of-range acquisition fields without losing detections', () => {
  const invalid = [
    ['2026-02-29', '1200'],
    ['2026-00-01', '1200'],
    ['2026-01-00', '1200'],
    ['2026-01-32', '1200'],
    ['2026-07-16junk', '1200'],
    ['2026-07-16', null],
    ['2026-07-16', undefined],
    ['2026-07-16', ''],
    ['2026-07-16', '24:00'],
    ['2026-07-16', '2360'],
    ['2026-07-16', '-1'],
    [null, '1200'],
  ];
  const cache = new Map();
  for (const [date, time] of invalid) {
    assert.equal(parseAcquisitionMs(date, time, cache), 0, `${date}:${time}`);
    const [fire] = adaptFirmsRecords([
      proxyRecord({ acqDate: date, acqTime: time }),
    ]);
    assert.equal(fire.acqMs, 0, `${date}:${time}`);
    assert.equal(fire.index, 0); // Untimed observations remain selectable.
  }
  assert.equal(parseAcquisitionMs('2026-02-29', '1200', cache), 0);
  assert.ok(cache.has('2026-02-29:1200'));
});

test('FIRMS preserves leap day, midnight, the last minute and UTC day boundaries', () => {
  for (const [date, time, expected] of [
    ['2024-02-29', '2359', Date.UTC(2024, 1, 29, 23, 59)],
    ['2026-02-28', '2359', Date.UTC(2026, 1, 28, 23, 59)],
    ['2026-03-01', '0', Date.UTC(2026, 2, 1)],
    ['2026-12-31', '2359', Date.UTC(2026, 11, 31, 23, 59)],
    ['2027-01-01', '0000', Date.UTC(2027, 0, 1)],
  ]) {
    assert.equal(parseAcquisitionMs(date, time), expected, `${date}:${time}`);
    const [fire] = adaptFirmsRecords([
      proxyRecord({ acqDate: date, acqTime: time }),
    ]);
    assert.equal(fire.acqMs, expected);
  }
});

test('daynight "D" → night false', () => {
  const [fire] = adaptFirmsRecords([proxyRecord({ daynight: 'D' })]);
  assert.equal(fire.night, false);
});

test('sensor normalization: VIIRS/MODIS detected, junk truncated', () => {
  assert.equal(normalizeSensor('VIIRS'), 'VIIRS');
  assert.equal(normalizeSensor('some_modis_file'), 'MODIS');
  assert.equal(normalizeSensor(''), '');
  assert.equal(normalizeSensor('ABCDEFGHIJKLMNOP'), 'ABCDEFGHIJKL'); // 12-char cap
});

test('records with non-finite lat/lon are skipped; index stays sequential', () => {
  const fires = adaptFirmsRecords([
    proxyRecord(),
    proxyRecord({ lat: 'nope' }),
    proxyRecord({ lon: Infinity }),
    proxyRecord({ lat: 40.1 }),
  ]);
  assert.equal(fires.length, 2);
  assert.deepEqual(
    fires.map((f) => f.index),
    [0, 1],
  );
});

test('non-finite frp/brightness → 0; empty input → []', () => {
  const [fire] = adaptFirmsRecords([
    proxyRecord({ frp: 'n/a', brightness: undefined }),
  ]);
  assert.equal(fire.frp, 0);
  assert.equal(fire.brightness, 0);
  assert.deepEqual(adaptFirmsRecords([]), []);
  assert.deepEqual(adaptFirmsRecords(null), []);
});

test('fires whose records come again read as if adapted anew, whatever came or went', () => {
  const confidences = ['n', 'low', 87, '', null, 'high'];
  const records = Array.from({ length: 60 }, (_, i) =>
    proxyRecord({
      lat: 10 + i / 7,
      lon: String(20 + i / 3),
      frp: i % 9 ? i / 10 : 'none',
      confidence: confidences[i % 6],
      brightness: i % 5 ? 300 + i : null,
      daynight: i % 2 ? 'D' : 'N',
      acqTime: String(100 + i),
      satellite: i % 4 ? 'N20' : undefined,
      instrument: i % 3 ? 'VIIRS' : 'MODIS',
    }),
  );
  const first = records.slice(0, 40);
  const before = { records: first, fires: adaptFirmsRecords(first) };
  before.fires[20]._detKey = 'kept';
  for (const list of [
    records.slice(10),
    records,
    [...records.slice(5, 20), ...records.slice(30)],
    [proxyRecord({ lat: 'x' }), ...records.slice(3, 50)],
  ]) {
    const again = adaptFirmsRecords(list, before);
    for (const fire of again)
      if (fire._detKey === 'kept') fire._detKey = undefined;
    assert.deepEqual(again, adaptFirmsRecords(list));
    for (const fire of again) assert.ok(!before.fires.includes(fire));
  }
});

test('a source that fills one array again gets its new fires, with nothing of those before', () => {
  const records = [proxyRecord(), proxyRecord({ lat: 1, frp: 9 })];
  const before = { records, fires: adaptFirmsRecords(records) };
  before.fires[0]._detKey = 'gone';
  records[0] = proxyRecord({ lat: 2, frp: 3 });
  assert.deepEqual(
    adaptFirmsRecords(records, before),
    adaptFirmsRecords(records),
  );
});

test('an empty entry after the fires held is skipped, as when adapted anew', () => {
  const record = proxyRecord();
  const before = { records: [record], fires: adaptFirmsRecords([record]) };
  const list = [record, undefined, null, proxyRecord({ lat: 3 })];
  assert.deepEqual(adaptFirmsRecords(list, before), adaptFirmsRecords(list));
});

test('reused mixed-source fires retain provider identity and unknown GOES measurements', () => {
  const nasa = proxyRecord();
  const goes = proxyRecord({
    provider: 'conae-goes',
    instrument: 'GOES',
    satellite: 'GOES-19',
    frp: null,
    confidence: null,
    brightness: null,
    acqMs: Date.UTC(2026, 6, 16),
  });
  const records = [nasa, goes];
  const fires = adaptFirmsRecords(records);
  fires[1]._detKey = 'conae-key';
  const next = adaptFirmsRecords([...records], { records, fires });
  assert.equal(next[0].provider, 'firms');
  assert.equal(next[1].provider, 'conae-goes');
  assert.equal(next[1].frp, null);
  assert.equal(next[1].confidence, null);
  assert.equal(next[1].brightness, null);
  assert.equal(next[1].acqMs, goes.acqMs);
  assert.equal(next[1]._detKey, 'conae-key');
});
