import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeDump1090Aircraft } from '../../sources/adsbRecords.js';
import { ENRICH_RETRY_COOLDOWN_MS } from '../flights/policy.js';
import { createLocalAdsbEnrichment, localAdsbClass } from './enrichment.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness(t, status) {
  const clock = { now: 100_000 };
  const queries = [];
  let fail = true;
  const enrichment = createLocalAdsbEnrichment({
    now: () => clock.now,
    source: {
      getEnrichment(query) {
        queries.push(query.id);
        if (fail)
          throw Object.assign(new Error(`adsbdb HTTP ${status}`), { status });
        return { found: true, typeCode: 'B407' };
      },
    },
  });
  t.after(() => enrichment.destroy());
  return {
    queries,
    enrichment,
    async request() {
      enrichment.request({ icao: 'abc123' });
      await settle();
      await settle();
    },
    recover() {
      fail = false;
      clock.now += ENRICH_RETRY_COOLDOWN_MS + 1;
    },
  };
}

test('a temporary adsbdb failure is asked again after the cool-down', async (t) => {
  const app = harness(t, 503);
  await app.request();
  assert.deepEqual(app.queries, ['abc123']);
  await app.request();
  assert.equal(app.queries.length, 1, 'not within the cool-down');
  app.recover();
  await app.request();
  assert.deepEqual(app.queries, ['abc123', 'abc123']);
  assert.equal(app.enrichment.get('abc123').typeCode, 'B407');
});

test('a 404 from adsbdb is final', async (t) => {
  const app = harness(t, 404);
  await app.request();
  app.recover();
  await app.request();
  assert.deepEqual(app.queries, ['abc123']);
});

/** A receiver's aircraft.json with one row. */
const heard = (row) =>
  normalizeDump1090Aircraft(
    { now: 1_790_127_100, aircraft: [{ hex: 'a1b2c3', seen: 0, ...row }] },
    1_790_127_100_000,
  )[0];

test('a ground transmitter heard locally classes as a station, as on Flights', () => {
  // A receiver's C0 non-transponder row standing on the ground.
  const nt = heard({
    type: 'adsb_icao_nt',
    category: 'C0',
    alt_baro: 'ground',
    gs: 0,
  });
  assert.equal(nt.transmitter, true);
  assert.deepEqual(localAdsbClass(nt), { klass: 'station', evidence: true });
  // Whatever type a lookup gives it.
  assert.equal(localAdsbClass(nt, { typeCode: 'A320' }).klass, 'station');
  // A TXLU transmitter and a test transmitter on the ground.
  const txlu = heard({ flight: 'TXLU13  ', alt_baro: 'ground' });
  assert.deepEqual(localAdsbClass(txlu), { klass: 'station', evidence: true });
  const test = heard({ flight: 'ADSTEST ', alt_baro: 'ground' });
  assert.deepEqual(localAdsbClass(test), {
    klass: 'testtransmitter',
    evidence: true,
  });
});

test('a transmitter callsign reported airborne classes as any other aircraft', () => {
  const airborne = heard({ flight: 'TXLU13', alt_baro: 3000, category: 'A1' });
  assert.equal(localAdsbClass(airborne).klass, 'light');
  // A moving C0 row is no fixed transmitter.
  const moving = heard({
    type: 'adsb_icao_nt',
    category: 'C0',
    alt_baro: 'ground',
    gs: 30,
  });
  assert.equal(moving.transmitter, undefined);
  assert.notEqual(localAdsbClass(moving).klass, 'station');
});

test('a looked-up type the flight proves wrong is dropped for good', async (t) => {
  const app = harness(t, 503);
  app.recover();
  await app.request();
  const at = (alt_baro, gs) =>
    heard({ hex: 'abc123', alt_baro, gs, category: 'A3' });
  const classNow = (record) => {
    app.enrichment.dropWrongType(record);
    return localAdsbClass(record, app.enrichment.get('abc123'));
  };
  assert.equal(classNow(at(3000, 120)).klass, 'helicopter');
  assert.equal(classNow(at(35_000, 470)).klass, 'airliner');
  assert.equal(app.enrichment.get('abc123').typeCode, null);
  const approach = at(3000, 140);
  const airliner = { klass: 'airliner', evidence: true };
  assert.deepEqual(classNow(approach), airliner);
  // Another small aircraft's type for it is dropped too, at any speed.
  const meta = app.enrichment.get('abc123');
  meta.typeCode = 'C172';
  meta.typeName = 'Cessna 172';
  assert.deepEqual(classNow(approach), airliner);
  assert.equal(meta.typeCode, null);
  assert.equal(meta.typeName, null);
  // One that can be right is kept.
  meta.typeCode = 'A333';
  assert.equal(classNow(approach).klass, 'widebody');
  assert.equal(meta.typeCode, 'A333');
});
