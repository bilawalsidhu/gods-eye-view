// A 429 from /api/adsbdb must not leave an aircraft's metadata empty for the
// rest of the session.
//
// Both enrichment queues (Flights and Local ADS-B) mark a key as seen before
// they dispatch it, so a second request for the same aircraft is dropped. That
// is right for an answer or a 404, and wrong for a refusal: the server said
// "later", not "no". These cases drive the real queues over the real Flights
// source, whose fetch answers 429 once and then the aircraft, so the refusal
// reaches the queue the way a live one does: through `httpError`, carrying the
// delay it sets for a rate limit.
//
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFlightSource } from '../sources/live/standalone.js';
import { createLocalAdsbEnrichment } from './localAdsb/enrichment.js';
import { createFlightState } from './flights/state.js';
import { createEnrichment } from './flights/enrichment.js';

/**
 * The wait `httpError` (sources/live/contract.js) gives every 429 as
 * `retryAfterMs`. The proxy's own `Retry-After` header is not read.
 */
const LIMITED_RETRY_MS = 45_000;

/**
 * A type lookup asks the aircraft type database first and adsbdb only for an
 * address it lacks. The fakes below answer the database with a miss and count
 * only adsbdb calls.
 */
const isDatabase = (url) => String(url).includes('/api/aircraft-types');
const databaseMiss = () =>
  new Response(JSON.stringify({ aircraft: {}, typeNames: {} }), {
    status: 200,
  });

/**
 * The Flights source over a proxy whose database lacks the aircraft and whose
 * adsbdb refuses the first lookup, then answers.
 */
function refusingOnce() {
  const calls = [];
  const source = createFlightSource({
    fetchImpl: async (url) => {
      if (isDatabase(url)) return databaseMiss();
      calls.push(String(url));
      if (calls.length === 1)
        return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
          status: 429,
          headers: { 'Retry-After': '60' },
        });
      return new Response(
        JSON.stringify({
          found: true,
          typeCode: 'B738',
          typeName: 'Boeing 737-800',
        }),
        { status: 200 },
      );
    },
  });
  return { source, calls };
}

/**
 * Real wall time for the source to read the reply and the queue to file the
 * outcome; a case that expects no call waits this long and checks.
 */
const settle = () => new Promise((done) => setTimeout(done, 100));
/** Wait for an expected outcome, for up to five seconds of wall time. */
const settleUntil = async (done) => {
  const deadline = performance.now() + 5000; // Date may be mocked
  while (!done() && performance.now() < deadline)
    await new Promise((next) => setTimeout(next, 5));
};

/** The services Flights enrichment reads: neither military nor a TR-3B. */
const enrichServices = {
  militaryRegistry: { isMilitaryIcao: () => false },
  aircraftPresentation: { isTr3b: () => false },
};

test('a real 429 refuses through httpError with the rate-limit delay', async () => {
  const { source } = refusingOnce();
  await assert.rejects(source.getEnrichment({ kind: 'type', id: 'abc123' }), {
    code: 'limited',
    status: 429,
    retryAfterMs: LIMITED_RETRY_MS,
  });
});

test('Local ADS-B asks again after a 429 once its delay has passed', async (t) => {
  const { source, calls } = refusingOnce();
  let clock = 1_000_000;
  const enrichment = createLocalAdsbEnrichment({
    source,
    onChange() {},
    now: () => clock,
  });
  t.after(() => enrichment.destroy());
  const record = { icao: 'abc123', category: 'A3' };

  enrichment.request(record);
  await settle();
  assert.equal(calls.length, 1);

  clock += LIMITED_RETRY_MS - 1;
  enrichment.request(record);
  await settle();
  assert.equal(calls.length, 1, 'no retry inside the refusal delay');

  clock += 1;
  enrichment.request(record);
  await settleUntil(() => enrichment.get('abc123')?.typeCode);
  assert.equal(calls.length, 2, 'the aircraft is asked for again');
  assert.match(calls[1], /\/api\/adsbdb\/type\/abc123$/);
  assert.equal(enrichment.get('abc123')?.typeCode, 'B738');
});

test('an answered lookup is still asked for only once', async (t) => {
  const calls = [];
  let clock = 1_000_000;
  const enrichment = createLocalAdsbEnrichment({
    source: createFlightSource({
      fetchImpl: async (url) => {
        if (isDatabase(url)) return databaseMiss();
        calls.push(String(url));
        return new Response(JSON.stringify({ found: false }), { status: 200 });
      },
    }),
    onChange() {},
    now: () => clock,
  });
  t.after(() => enrichment.destroy());
  enrichment.request({ icao: 'def456' });
  await settle();
  clock += LIMITED_RETRY_MS;
  enrichment.request({ icao: 'def456' });
  await settle();
  assert.equal(calls.length, 1, 'a not-found answer is final, not a refusal');
});

test('Flights asks again after a 429 once its delay has passed', async (t) => {
  // The Flights queue reads Date.now(); its 200 ms drip stays on real timers.
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { source, calls } = refusingOnce();
  const flightState = createFlightState({
    source,
    services: {
      groundSnap: { createGroundSnap: () => ({ clear() {} }) },
    },
  });
  t.after(() => flightState.lifetime.abort());
  const enrichment = createEnrichment({
    flightState,
    services: enrichServices,
    parts: {},
  });
  let applied = null;
  const ask = () =>
    enrichment._enqueueEnrich(
      't:abc123',
      { kind: 'type', id: 'abc123' },
      (data) => {
        applied = data;
      },
    );

  ask();
  await settle();
  assert.equal(calls.length, 1);

  t.mock.timers.tick(LIMITED_RETRY_MS - 1);
  ask();
  await settle();
  assert.equal(calls.length, 1, 'no retry inside the refusal delay');

  t.mock.timers.tick(1);
  ask();
  await settleUntil(() => applied);
  assert.equal(calls.length, 2, 'the aircraft is asked for again');
  assert.equal(applied?.typeCode, 'B738');
});

test('a refused database lookup still gets the type from adsbdb', async () => {
  const calls = [];
  const source = createFlightSource({
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (isDatabase(url))
        return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
          status: 429,
        });
      return new Response(
        JSON.stringify({
          found: true,
          typeCode: 'B738',
          typeName: 'Boeing 737-800',
        }),
        { status: 200 },
      );
    },
  });
  const answer = await source.getEnrichment({ kind: 'type', id: 'abc123' });
  assert.equal(answer?.typeCode, 'B738');
  assert.equal(calls.length, 2);
  assert.match(calls[1], /\/api\/adsbdb\/type\/abc123$/);
});
