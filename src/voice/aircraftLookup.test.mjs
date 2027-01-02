import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, coreTools } from '../tools/index.js';
import { createGevActionRunner } from './gevActions.js';
import { rankContactMatch, CONTACT_MATCH_TIER } from '../data/contactMatch.js';
import { LiveSourceError } from '../sources/live/contract.js';
import { lookupVoiceAircraft } from './aircraftLookup.js';

function fixture({
  records,
  freshness = 'current',
  coverage = 'global',
  error,
  onSnapshot,
} = {}) {
  const events = [];
  const rows = records || [
    {
      id: 'aaa111',
      callsign: 'UAL123',
      latitude: 30,
      longitude: -97,
      contactTimeMs: 1000,
    },
  ];
  const aircraft = {
    async getSnapshot(query, { signal }) {
      events.push(['feed', query]);
      await onSnapshot?.(signal);
      if (error) throw error;
      return {
        records: rows,
        source: 'stub',
        coverage,
        freshness,
        observedAtMs: 1000,
      };
    },
  };
  const catalog = composeCatalog({ tools: coreTools, services: { aircraft } });
  const loadCatalog = async () => ({
    lookupAircraft: (args, options) =>
      catalog.call('find_aircraft', args, options),
  });
  // Any layer or map call is a failure: a lookup must not touch either.
  const dataManager = {
    layers: new Map(),
    isEnabled: () => true,
    getAll: () => [],
    setEnabled: async () => {
      events.push(['enable']);
      return true;
    },
    async refreshLayer() {
      events.push(['refresh']);
      return true;
    },
  };
  return { events, loadCatalog, dataManager };
}

const viewer = { canvas: { addEventListener() {}, removeEventListener() {} } };

test('lookup finds feed aircraft absent from browser records without moving the map', async () => {
  const f = fixture();
  const out = await lookupVoiceAircraft(
    { query: 'ua 0123', lookupOnly: true },
    { loadCatalog: f.loadCatalog },
  );
  assert.equal(out.ok, true);
  assert.equal(out.tracking, false);
  assert.equal(out.data.rows[0].id, 'aaa111');
  assert.equal(out.data.feeds[0].source, 'stub');
  assert.equal(out.data.feeds[0].coverage, 'global');
  assert.equal(out.data.feeds[0].observed_at, new Date(1000).toISOString());
  assert.equal(out.data.view, null);
  assert.match(out.say, /Found/);
  assert.match(out.say, /stub/);
  assert.match(out.say, /1970-01-01T00:00:01.000Z/);
  assert.doesNotMatch(out.say, /tracking|following/i);
  assert.deepEqual(f.events, [['feed', {}]]);
  assert.equal(
    rankContactMatch({ query: 'ua 0123', callsign: 'UAL123' }),
    CONTACT_MATCH_TIER.CALLSIGN_EXACT,
  );
});

for (const query of ['ACA123', 'CCA123', 'FDB123']) {
  test(`hex-letter callsign ${query} is found as a callsign, not only an ICAO address`, async () => {
    const f = fixture({
      records: [
        {
          id: '4b1805',
          callsign: query,
          latitude: 30,
          longitude: -97,
          contactTimeMs: 1000,
        },
      ],
    });
    const out = await lookupVoiceAircraft(
      { query: query.toLowerCase(), lookupOnly: true },
      { loadCatalog: f.loadCatalog },
    );
    assert.equal(out.ok, true);
    assert.equal(out.data.rows.length, 1);
    assert.equal(out.data.rows[0].id, '4b1805');
    assert.equal(out.data.total, 1);
  });
}

test('a six-hex query that is an address and a callsign returns both aircraft once', async () => {
  const f = fixture({
    records: [
      { id: 'aca123', callsign: 'QQQ1', latitude: 1, longitude: 1 },
      { id: '4b1805', callsign: 'ACA123', latitude: 2, longitude: 2 },
    ],
  });
  const out = await lookupVoiceAircraft(
    { query: 'ACA123', lookupOnly: true },
    { loadCatalog: f.loadCatalog },
  );
  assert.deepEqual(out.data.rows.map((row) => row.id).sort(), [
    '4b1805',
    'aca123',
  ]);
  assert.equal(out.data.total, 2);
  assert.match(out.say, /2 aircraft/);
});

test('a plain ICAO address is found', async () => {
  const f = fixture();
  const out = await lookupVoiceAircraft(
    { query: 'AAA111', lookupOnly: true },
    { loadCatalog: f.loadCatalog },
  );
  assert.equal(out.data.rows[0].id, 'aaa111');
});

test('provider cooldown is returned without retries', async () => {
  const f = fixture({
    error: new LiveSourceError('limited', 'cooldown', { retryAfterMs: 60_000 }),
  });
  const out = await lookupVoiceAircraft(
    { query: 'UA123', lookupOnly: true },
    { loadCatalog: f.loadCatalog },
  );
  assert.equal(out.ok, false);
  assert.equal(out.code, 'retry_later');
  assert.equal(out.retryAfterSeconds, 60);
  assert.deepEqual(f.events, [['feed', {}]]);
});

test('regional lookup names coverage and never claims a global absence', async () => {
  const f = fixture({ records: [], coverage: 'regional Austin only' });
  const out = await lookupVoiceAircraft(
    { query: 'UA123', lookupOnly: true },
    { loadCatalog: f.loadCatalog },
  );
  assert.equal(out.tracking, false);
  assert.match(out.say, /regional Austin only/);
});

test('cancellation during the feed read returns a cancelled result', async () => {
  const abort = new AbortController();
  const f = fixture({ onSnapshot: () => abort.abort() });
  const out = await lookupVoiceAircraft(
    { query: 'UA123', lookupOnly: true },
    { loadCatalog: f.loadCatalog, signal: abort.signal },
  );
  assert.equal(out.ok, false);
  assert.match(out.error, /cancelled/);
});

test('invalid long identity is rejected before the feed answers', async () => {
  const f = fixture();
  const out = await lookupVoiceAircraft(
    { query: 'A'.repeat(200), lookupOnly: true },
    { loadCatalog: f.loadCatalog },
  );
  assert.equal(out.ok, false);
  assert.deepEqual(f.events, []);
});

test('actual action runner dispatches lookupOnly to the feed lookup', async () => {
  const f = fixture();
  const runner = createGevActionRunner({
    viewer,
    dataManager: f.dataManager,
    toolCatalog: f.loadCatalog,
  });
  const out = await runner('track_entity', {
    query: 'UA123',
    lookupOnly: true,
  });
  assert.equal(out.ok, true);
  assert.equal(out.tracking, false);
  assert.deepEqual(f.events, [['feed', {}]]);
  runner.dispose();
});

test('lookupOnly without feed services never falls back to map following', async () => {
  const f = fixture();
  const runner = createGevActionRunner({ viewer, dataManager: f.dataManager });
  const out = await runner('track_entity', {
    query: 'UAL123',
    lookupOnly: true,
  });
  assert.equal(out.ok, false);
  assert.match(out.error, /unavailable/);
  assert.deepEqual(f.events, []);
  runner.dispose();
});

test('a loaded aircraft still follows when the feed would throw', async () => {
  const f = fixture({ error: new Error('cooldown') });
  const tracked = [];
  const module = {
    findByQuery: () => ({ icao24: 'aaa111', callsign: 'UAL123' }),
    trackById: (id) => {
      tracked.push(id);
      return true;
    },
  };
  f.dataManager.layers.set('flights', { module });
  const runner = createGevActionRunner({
    viewer,
    dataManager: f.dataManager,
    styleManager: { runImmediateNavigation: (_noun, navigate) => navigate() },
    toolCatalog: f.loadCatalog,
  });
  const out = await runner('track_entity', { query: 'UAL123' });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(tracked, ['aaa111']);
  assert.deepEqual(
    f.events.filter(([event]) => event === 'feed'),
    [],
  );
  runner.dispose();
});

for (const args of [
  { query: 'Ever Given', layerId: 'ais-live-vessels' },
  { query: 'ISS', layerId: 'satellites' },
  { query: 'Ever Given' },
  { query: 'ISS' },
  { query: 'UA123', layerId: 'ais-live-vessels' },
  { query: 'aaa111', layerId: 'satellites' },
]) {
  test(`lookupOnly refuses non-aircraft target ${JSON.stringify(args)} before loading feeds`, async () => {
    const f = fixture();
    let catalogLoads = 0;
    const runner = createGevActionRunner({
      viewer,
      dataManager: f.dataManager,
      toolCatalog: async () => {
        catalogLoads++;
        return f.loadCatalog();
      },
    });
    const out = await runner('track_entity', { ...args, lookupOnly: true });
    assert.equal(out.ok, false);
    assert.equal(out.tracking, false);
    assert.match(
      out.error,
      /lookupOnly supports aircraft flight numbers or ICAO identifiers only/,
    );
    assert.equal(catalogLoads, 0);
    assert.deepEqual(f.events, []);
    runner.dispose();
  });
}

test('an airline-shaped ICAO address is queried as an address, not only as a callsign', async () => {
  const f = fixture({
    records: [
      { id: 'ba1234', callsign: 'QQQ1', latitude: 1, longitude: 1 },
      { id: '4b1805', callsign: 'BAW1234', latitude: 2, longitude: 2 },
    ],
  });
  const out = await lookupVoiceAircraft(
    { query: 'BA1234', lookupOnly: true },
    { loadCatalog: f.loadCatalog },
  );
  assert.deepEqual(out.data.rows.map((row) => row.id).sort(), [
    '4b1805',
    'ba1234',
  ]);
});
