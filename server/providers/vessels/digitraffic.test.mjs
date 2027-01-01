// Digitraffic (Fintraffic) AIS feed: how its positions and vessel metadata
// become the envelopes the vessel store already reads, and how the poller
// behaves between polls and across failures. Both clocks and fetch are fakes,
// so nothing here touches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DIGITRAFFIC_LOCATIONS_URL,
  DIGITRAFFIC_METADATA_MS,
  DIGITRAFFIC_POLL_MS,
  DIGITRAFFIC_VESSELS_URL,
  createDigitrafficFeed,
  digitrafficPositionEnvelope,
  digitrafficStaticEnvelope,
} from './digitraffic.js';
import { nonVesselKind } from '../../../src/data/vesselTypes.js';
import {
  AISSTREAM_STALE_MS,
  aisStreamRows,
  ingestAisStreamEnvelope,
} from './ais-store.js';

const NOW = Date.parse('2026-12-13T08:30:00Z');

function fakeClock(startWall = NOW, startMono = 10_000) {
  let wall = startWall;
  let mono = startMono;
  return {
    clock: { wall: () => wall, mono: () => mono },
    advance(ms) {
      wall += ms;
      mono += ms;
    },
    get wall() {
      return wall;
    },
  };
}

/** A Digitraffic `locations` feature. */
function feature(
  mmsi,
  { ts = NOW - 5_000, lon = 24.9, lat = 60.1, ...rest } = {},
) {
  return {
    mmsi,
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
      mmsi,
      sog: 11.5,
      cog: 91.2,
      navStat: 0,
      rot: 0,
      posAcc: true,
      raim: false,
      heading: 90,
      timestamp: 12,
      timestampExternal: ts,
      ...rest,
    },
  };
}

const collection = (...features) => ({
  type: 'FeatureCollection',
  dataUpdatedTime: new Date(NOW).toISOString(),
  features,
});

/** A Digitraffic `vessels` metadata record. */
const vessel = (mmsi, rest = {}) => ({
  mmsi,
  name: 'FINNMAID ',
  callSign: 'OJAB',
  imo: 9010035,
  shipType: 60,
  destination: 'HELSINKI',
  referencePointA: 150,
  referencePointB: 30,
  referencePointC: 12,
  referencePointD: 14,
  timestamp: NOW - 3_600_000,
  ...rest,
});

/**
 * A fake Digitraffic. `respond(url)` returns a body, or a number for an HTTP
 * error, or `{ status, headers }`; it defaults to one vessel and its metadata.
 */
function setup({ respond, ...options } = {}) {
  const time = fakeClock();
  const calls = [];
  const ingested = [];
  const warnings = [];
  const handler =
    respond ||
    ((url) =>
      url === DIGITRAFFIC_LOCATIONS_URL
        ? collection(feature(230100100))
        : [vessel(230100100)]);
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    const answer = await handler(url, calls.length);
    if (typeof answer === 'number') return new Response('', { status: answer });
    if (answer?.status)
      return new Response('', {
        status: answer.status,
        headers: answer.headers,
      });
    return Response.json(answer);
  };
  const feed = createDigitrafficFeed({
    fetchImpl,
    ingest: (envelope) => {
      ingested.push(envelope);
      return true;
    },
    clock: time.clock,
    warn: (message) => warnings.push(message),
    ...options,
  });
  const urls = () => calls.map((call) => call.url);
  const positions = () =>
    ingested.filter((envelope) => envelope.MessageType === 'PositionReport');
  return { feed, time, calls, urls, ingested, positions, warnings };
}

// --- Mapping into the store's input ----------------------------------------

test('a Digitraffic position becomes a position row in the vessel store', () => {
  const envelope = digitrafficPositionEnvelope(
    feature(230555001, {
      ts: NOW - 20_000,
      lon: 24.95,
      lat: 60.15,
      sog: 12.4,
      cog: 271.3,
      heading: 270,
    }),
  );
  assert.equal(ingestAisStreamEnvelope(envelope), true);
  const row = aisStreamRows(50000).rows.find((r) => r.mmsi === '230555001');
  assert.equal(row.lat, 60.15, 'GeoJSON is [lon, lat]; the row is not swapped');
  assert.equal(row.lon, 24.95);
  assert.equal(row.speed, 12.4);
  assert.equal(row.course, 271.3);
  assert.equal(row.heading, 270);
  assert.equal(row.last_position_UTC, new Date(NOW - 20_000).toISOString());
});

test("AIS's 'not available' codes read as no value, not as a heading of 511", () => {
  const envelope = digitrafficPositionEnvelope(
    feature(230555002, { sog: 102.3, cog: 360, heading: 511 }),
  );
  ingestAisStreamEnvelope(envelope);
  const row = aisStreamRows(50000).rows.find((r) => r.mmsi === '230555002');
  assert.equal(row.speed, null);
  assert.equal(row.course, null);
  assert.equal(row.heading, null);
});

test('vessel metadata gives a row its name, type, IMO, destination and size', () => {
  ingestAisStreamEnvelope(digitrafficStaticEnvelope(vessel(230555003)));
  ingestAisStreamEnvelope(digitrafficPositionEnvelope(feature(230555003)));
  const row = aisStreamRows(50000).rows.find((r) => r.mmsi === '230555003');
  assert.equal(row.name, 'FINNMAID', 'the name is trimmed');
  assert.equal(row.type, '60');
  assert.equal(row.imo, '9010035');
  assert.equal(row.destination, 'HELSINKI');
  assert.equal(row.length, 180, 'bow plus stern reference points');
  assert.equal(row.beam, 26, 'port plus starboard reference points');
});

test('a feature without an MMSI or a position maps to nothing', () => {
  assert.equal(digitrafficPositionEnvelope(null), null);
  assert.equal(digitrafficPositionEnvelope(feature(0)), null);
  assert.equal(
    digitrafficPositionEnvelope({ ...feature(230555004), geometry: null }),
    null,
  );
  assert.equal(
    digitrafficPositionEnvelope(feature(230555004, { lon: Number.NaN })),
    null,
  );
  assert.equal(digitrafficStaticEnvelope({ name: 'NO MMSI' }), null);
});

// --- Polling ---------------------------------------------------------------

test('the first poll asks for positions and metadata, identifying itself and accepting gzip', async () => {
  const { feed, calls, urls, positions } = setup();
  await feed.ensure();
  assert.deepEqual(
    urls().sort(),
    [DIGITRAFFIC_LOCATIONS_URL, DIGITRAFFIC_VESSELS_URL].sort(),
  );
  for (const { init } of calls) {
    assert.match(init.headers['Digitraffic-User'], /gods-eye-view/);
    assert.match(init.headers['Accept-Encoding'], /gzip/);
  }
  assert.equal(positions().length, 1);
  const snapshot = feed.snapshot();
  assert.equal(snapshot.status, 'live');
  assert.equal(snapshot.error, null);
  assert.equal(snapshot.reconnectAttempt, 0);
});

test('metadata is ingested before positions, so a first row is named', async () => {
  const { feed, ingested } = setup();
  await feed.ensure();
  assert.deepEqual(
    ingested.map((envelope) => envelope.MessageType),
    ['ShipStaticData', 'PositionReport'],
  );
});

test('it polls every 30 s, not on every request', async () => {
  const { feed, time, urls } = setup();
  await feed.ensure();
  const first = urls().length;
  assert.equal(feed.ensure(), null, 'nothing is due');
  time.advance(DIGITRAFFIC_POLL_MS - 1);
  assert.equal(feed.ensure(), null, 'still a millisecond early');
  time.advance(1);
  await feed.ensure();
  assert.equal(
    urls().filter((url) => url === DIGITRAFFIC_LOCATIONS_URL).length,
    2,
  );
  assert.equal(urls().length, first + 1, 'positions only; metadata is not due');
});

test('metadata is asked for again every 10 minutes', async () => {
  const { feed, time, urls } = setup();
  await feed.ensure();
  for (
    let elapsed = 0;
    elapsed < DIGITRAFFIC_METADATA_MS;
    elapsed += DIGITRAFFIC_POLL_MS
  ) {
    time.advance(DIGITRAFFIC_POLL_MS);
    await feed.ensure();
  }
  assert.equal(
    urls().filter((url) => url === DIGITRAFFIC_VESSELS_URL).length,
    2,
  );
});

test('a position the store already has is not ingested again', async () => {
  const { feed, time, positions } = setup();
  await feed.ensure();
  time.advance(DIGITRAFFIC_POLL_MS);
  await feed.ensure();
  assert.equal(
    positions().length,
    1,
    'a vessel that stopped reporting must age out, not be refreshed by every poll',
  );
});

test('a newer position for the same vessel is ingested', async () => {
  let call = 0;
  const { feed, time, positions } = setup({
    respond: (url) =>
      url === DIGITRAFFIC_LOCATIONS_URL
        ? collection(feature(230100100, { ts: NOW - 5_000 + 30_000 * call++ }))
        : [],
  });
  await feed.ensure();
  time.advance(DIGITRAFFIC_POLL_MS);
  await feed.ensure();
  assert.equal(positions().length, 2);
});

test('a position older than the store keeps vessels is left out', async () => {
  const { feed, positions } = setup({
    respond: (url) =>
      url === DIGITRAFFIC_LOCATIONS_URL
        ? collection(
            feature(230100100, { ts: NOW - AISSTREAM_STALE_MS - 1_000 }),
            feature(230100101, { ts: NOW - 60_000 }),
          )
        : [],
  });
  await feed.ensure();
  assert.deepEqual(
    positions().map((envelope) => envelope.MetaData.MMSI),
    [230100101],
  );
});

test('metadata that fails to load does not fail the poll', async () => {
  const { feed, positions, warnings } = setup({
    respond: (url) =>
      url === DIGITRAFFIC_LOCATIONS_URL ? collection(feature(230100100)) : 503,
  });
  await feed.ensure();
  assert.equal(feed.snapshot().status, 'live');
  assert.equal(positions().length, 1);
  assert.equal(warnings.length, 1);
});

test('metadata alone rate-limited waits as long as Retry-After says', async () => {
  const { feed, time, urls } = setup({
    respond: (url) =>
      url === DIGITRAFFIC_LOCATIONS_URL
        ? collection(feature(230100100))
        : { status: 429, headers: { 'Retry-After': '300' } },
  });
  const metadataReads = () =>
    urls().filter((url) => url === DIGITRAFFIC_VESSELS_URL).length;
  for (let waited = 0; waited < 299_000; waited += DIGITRAFFIC_POLL_MS) {
    await feed.ensure();
    time.advance(DIGITRAFFIC_POLL_MS);
  }
  assert.equal(metadataReads(), 1);
  await feed.ensure();
  assert.equal(metadataReads(), 2);
});

test('a position dated far ahead is left out, and a true one after it is not', async () => {
  let ts = NOW + 86_400_000;
  const { feed, time, positions } = setup({
    respond: (url) =>
      url === DIGITRAFFIC_LOCATIONS_URL
        ? collection(feature(230100100, { ts }))
        : [],
  });
  await feed.ensure();
  assert.equal(positions().length, 0);
  time.advance(DIGITRAFFIC_POLL_MS);
  ts = NOW + 10_000;
  await feed.ensure();
  assert.equal(positions().length, 1);
});

test('a position a little ahead of the clock counts as now, once', async () => {
  let ts = NOW + 300_000;
  const { feed, time, positions } = setup({
    respond: (url) =>
      url === DIGITRAFFIC_LOCATIONS_URL
        ? collection(feature(230100101, { ts }))
        : [],
  });
  await feed.ensure();
  assert.equal(positions().length, 1);
  assert.equal(positions()[0].MetaData.time_utc, new Date(NOW).toISOString());
  time.advance(DIGITRAFFIC_POLL_MS);
  await feed.ensure();
  assert.equal(positions().length, 1, 'the same position is not taken again');
  ts = NOW + DIGITRAFFIC_POLL_MS;
  await feed.ensure();
  time.advance(DIGITRAFFIC_POLL_MS);
  await feed.ensure();
  assert.equal(positions().length, 2, 'a true one after it is');
});

test('a second request while a poll is out does not start another', async () => {
  const { feed, urls } = setup();
  const first = feed.ensure();
  assert.equal(feed.ensure(), first);
  assert.equal(feed.snapshot().status, 'connecting');
  await first;
  assert.equal(urls().length, 2);
});

// --- Failure ---------------------------------------------------------------

test('a failed poll reads reconnecting, then recovers to live', async () => {
  let failing = true;
  const { feed, time } = setup({
    respond: (url) =>
      failing && url === DIGITRAFFIC_LOCATIONS_URL
        ? 503
        : url === DIGITRAFFIC_LOCATIONS_URL
          ? collection(feature(230100100))
          : [],
  });
  await feed.ensure();
  let snapshot = feed.snapshot();
  assert.equal(snapshot.status, 'reconnecting');
  assert.equal(snapshot.reconnectAttempt, 1);
  assert.match(snapshot.error, /Digitraffic.*503/);
  assert.equal(snapshot.nextAttemptAt - time.wall, DIGITRAFFIC_POLL_MS);

  failing = false;
  time.advance(DIGITRAFFIC_POLL_MS);
  await feed.ensure();
  snapshot = feed.snapshot();
  assert.equal(snapshot.status, 'live');
  assert.equal(snapshot.reconnectAttempt, 0);
  assert.equal(snapshot.error, null);
});

test('repeated failures back off, then read down', async () => {
  const { feed, time } = setup({ respond: () => 503 });
  const gaps = [];
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    await feed.ensure();
    const snapshot = feed.snapshot();
    gaps.push(snapshot.nextAttemptAt - time.wall);
    assert.equal(snapshot.reconnectAttempt, attempt);
    time.advance(snapshot.nextAttemptAt - time.wall);
  }
  assert.deepEqual(gaps, [30_000, 60_000, 120_000, 300_000, 300_000, 300_000]);
  assert.equal(feed.snapshot().status, 'down');
});

test('a 429 waits at least as long as Retry-After says', async () => {
  const { feed, time } = setup({
    respond: () => ({ status: 429, headers: { 'Retry-After': '120' } }),
  });
  await feed.ensure();
  const snapshot = feed.snapshot();
  assert.equal(snapshot.status, 'reconnecting');
  assert.equal(snapshot.nextAttemptAt - time.wall, 120_000);
  assert.match(snapshot.error, /429/);
});

test('a body that is not a feature collection is a failed poll', async () => {
  const { feed, positions } = setup({ respond: () => ({ not: 'geojson' }) });
  await feed.ensure();
  assert.equal(feed.snapshot().status, 'reconnecting');
  assert.equal(positions().length, 0);
});

test('a network error is a failed poll, and its detail stays in the message', async () => {
  const { feed } = setup({
    respond: () => {
      throw new TypeError('fetch failed');
    },
  });
  await feed.ensure();
  assert.equal(feed.snapshot().status, 'reconnecting');
  assert.match(feed.snapshot().error, /fetch failed/);
});

test('a poll that lands after dispose ingests nothing', async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { feed, ingested } = setup({
    respond: async (url) => {
      await gate;
      return url === DIGITRAFFIC_LOCATIONS_URL
        ? collection(feature(230100100))
        : [];
    },
  });
  const poll = feed.ensure();
  feed.dispose();
  release();
  await poll;
  assert.equal(ingested.length, 0);
  assert.equal(feed.snapshot().status, 'idle');
});

test('before the first poll the feed reads idle', () => {
  const { feed } = setup();
  const snapshot = feed.snapshot();
  assert.equal(snapshot.status, 'idle');
  assert.equal(snapshot.lastMessageAt, null);
  assert.equal(snapshot.nextAttemptAt, null);
});

// --- A recorded poll --------------------------------------------------------

// digitraffic.fixture.json is a real poll of the live service (through this
// module, 13 Dec 2026), trimmed to seven vessels plus one with no position.
const recorded = JSON.parse(
  readFileSync(new URL('./digitraffic.fixture.json', import.meta.url), 'utf8'),
);

test('a recorded Digitraffic poll fills the vessel store with named, typed vessels', async (t) => {
  const at = Date.parse(recorded.recordedAt) + 5_000;
  t.mock.method(Date, 'now', () => at);
  const time = fakeClock(at);
  const feed = createDigitrafficFeed({
    fetchImpl: async (url) =>
      Response.json(
        url === DIGITRAFFIC_LOCATIONS_URL
          ? recorded.locations
          : recorded.vessels,
      ),
    ingest: ingestAisStreamEnvelope,
    clock: time.clock,
  });
  await feed.ensure();
  assert.equal(feed.snapshot().status, 'live');

  const mmsis = new Set(recorded.locations.features.map((f) => String(f.mmsi)));
  const rows = new Map(
    aisStreamRows(50000)
      .rows.filter((row) => mmsis.has(row.mmsi))
      .map((row) => [row.mmsi, row]),
  );
  assert.equal(rows.size, 6, 'seven positions, one of them 104 minutes old');
  assert.equal(
    rows.has('219029880'),
    false,
    'TERN FORS last reported over 30 minutes ago',
  );
  assert.equal(
    rows.has('273330620'),
    false,
    'metadata alone puts no vessel on the map',
  );

  const cargo = rows.get('245250000');
  assert.equal(cargo.name, 'DIEZEBORG');
  assert.equal(cargo.type, '70');
  assert.equal(cargo.imo.length, 7);
  assert.ok(cargo.length > 0 && cargo.beam > 0);
  assert.equal(rows.get('229090000').name, 'MEIN SCHIFF 3');
  assert.equal(
    rows.get('265048080').name,
    'MMSI 265048080',
    'a vessel with no metadata is shown by its MMSI',
  );

  const pilot = rows.get('276675000');
  assert.equal(pilot.speed, 0);
  assert.equal(pilot.course, null, 'course 360 is AIS for not available');
  assert.equal(pilot.heading, null, 'heading 511 is AIS for not available');

  for (const row of rows.values())
    assert.equal(nonVesselKind(row), null, `${row.name} is a vessel`);
});
