// A 429 from /api/adsbdb must not leave an aircraft's metadata empty for the
// rest of the session.
//
// Both enrichment queues (Flights and Local ADS-B) mark a key as seen before
// they dispatch it, so a second request for the same aircraft is dropped. That
// is right for an answer or a 404, and wrong for a refusal: the server said
// "later", not "no". This case drives the real Flights source, whose fetch
// answers 429 once and then the aircraft, and checks the refusal arrives the
// way a live one does: through `httpError`, carrying the delay it sets for a
// rate limit.
//
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFlightSource } from '../sources/live/standalone.js';

/**
 * The wait `httpError` (sources/live/contract.js) gives every 429 as
 * `retryAfterMs`. The proxy's own `Retry-After` header is not read.
 */
const LIMITED_RETRY_MS = 45_000;

/** The Flights source over a proxy that refuses the first lookup, then answers. */
function refusingOnce() {
  const calls = [];
  const source = createFlightSource({
    fetchImpl: async (url) => {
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

test('a real 429 refuses through httpError with the rate-limit delay', async () => {
  const { source } = refusingOnce();
  await assert.rejects(source.getEnrichment({ kind: 'type', id: 'abc123' }), {
    code: 'limited',
    status: 429,
    retryAfterMs: LIMITED_RETRY_MS,
  });
});
