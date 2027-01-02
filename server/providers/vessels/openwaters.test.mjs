// Open Waters AIS: the box asked for around a view, the envelopes its answer
// becomes, and above all how often it is asked. Clocks, sleep and fetch are
// fakes, so nothing here touches the network or waits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OPENWATERS_MIN_GAP_MS,
  OPENWATERS_REFRESH_MS,
  createOpenWatersFeed,
  openWatersAreaRead,
  openWatersBboxes,
  openWatersBox,
  openWatersEnvelopes,
} from './openwaters.js';
import {
  AISSTREAM_STALE_MS,
  aisStreamRows,
  clearAisStreamCache,
  ingestAisStreamEnvelope,
} from './ais-store.js';

const ROTTERDAM = { lat: 51.95, lon: 4.1, radiusKm: 40 };
const SINGAPORE = { lat: 1.25, lon: 103.8, radiusKm: 40 };
const areaOf = ({ south, west, north, east }) =>
  (north - south) * (east - west);

/** An Open Waters vessel feature, heard `ageMs` ago. */
function feature(mmsi, { ageMs = 5_000, lon = 4.1, lat = 51.9, ...rest } = {}) {
  return {
    type: 'Feature',
    id: mmsi,
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
      mmsi,
      kind: 'vessel',
      position_at: new Date(Date.now() - ageMs).toISOString(),
      seen: new Date().toISOString(),
      source: 'station:x',
      msg_type: 'PositionReport',
      ...rest,
    },
  };
}

/**
 * A feed on a fake clock. Sleeping moves the clock; `respond` answers each
 * request with features, or `{ status, headers }`.
 */
function setup({
  respond = () => [feature(244000001)],
  gate = { nextRequestMono: 0, slowDownUntilMono: 0, slowDownError: null },
} = {}) {
  let mono = 1_000_000;
  const requests = [];
  const ingested = [];
  const feed = createOpenWatersFeed({
    clock: { wall: () => Date.now(), mono: () => mono },
    gate,
    sleep: async (ms) => {
      mono += ms;
    },
    ingest: (envelope, at) => {
      ingested.push({ envelope, at });
      return true;
    },
    fetchImpl: async (url, init) => {
      requests.push({ url: new URL(url), init, at: mono });
      const answer = await respond(requests.length);
      if (Array.isArray(answer))
        return Response.json({
          type: 'FeatureCollection',
          attribution: {},
          features: answer,
        });
      return new Response('refused', answer);
    },
  });
  return {
    feed,
    requests,
    ingested,
    advance: (ms) => (mono += ms),
    /** Whether the area's ships are in. */
    load: async (area, token, signal) =>
      (await feed.load({
        area,
        token,
        signal,
        maxAreaSqDeg: token ? 400 : 100,
      })) !== null,
  };
}

// --- The box ------------------------------------------------------------

test('a close view asks for whole degrees around it, so small moves ask for the same box', () => {
  const box = openWatersBox(ROTTERDAM, 100);
  assert.deepEqual(box, { south: 51, west: 3, north: 53, east: 5 });
  assert.deepEqual(
    openWatersBox({ ...ROTTERDAM, lat: 51.9, lon: 4.15 }, 100),
    box,
  );
});

test('no view asks for more than the area allowed', () => {
  for (const maxAreaSqDeg of [100, 400])
    for (let lat = -90; lat <= 90; lat += 2.7)
      for (const lon of [-180, -77.3, 0, 12.4, 179.9])
        for (const radiusKm of [10, 90, 300, 450]) {
          const box = openWatersBox({ lat, lon, radiusKm }, maxAreaSqDeg);
          const at = JSON.stringify({ lat, lon, radiusKm, box });
          assert.ok(areaOf(box) <= maxAreaSqDeg, at);
          assert.ok(box.north > box.south && box.east > box.west, at);
          assert.ok(box.south >= -90 && box.north <= 90, at);
          for (const bbox of openWatersBboxes(box)) {
            const [south, west, north, east] = bbox.split(',').map(Number);
            assert.ok(south < north && west < east, `${at} ${bbox}`);
            assert.ok(west >= -180 && east <= 180, `${at} ${bbox}`);
          }
        }
});

test('a view that fits the area allowed is read whole, and a wider one says how much was', () => {
  for (const area of [
    ROTTERDAM,
    { lat: 60.49, lon: 4.49, radiusKm: 380 },
    { lat: 90, lon: 0, radiusKm: 10 },
    { lat: 90, lon: 0, radiusKm: 30 },
    { lat: -17, lon: 179.9, radiusKm: 300 },
  ])
    assert.equal(
      openWatersAreaRead(area, 100).radiusKm,
      area.radiusKm,
      JSON.stringify(area),
    );
  const pole = openWatersBox({ lat: 90, lon: 0, radiusKm: 10 }, 100);
  assert.deepEqual([pole.west, pole.east], [-180, 180]);
  // Cut to less than every longitude, a box holds no circle around the pole.
  assert.ok(
    openWatersAreaRead({ lat: 90, lon: 0, radiusKm: 90 }, 100).radiusKm < 1,
  );
  const wide = openWatersAreaRead({ lat: 40, lon: -30, radiusKm: 1500 }, 100);
  assert.ok(wide.radiusKm > 450 && wide.radiusKm < 560, `${wide.radiusKm}`);
});

test('a view over 180 degrees is asked for in two parts', () => {
  const box = openWatersBox({ lat: -17, lon: 179.8, radiusKm: 60 }, 100);
  assert.deepEqual(openWatersBboxes(box), [
    '-18,179,-16,180',
    '-18,-180,-16,-179',
  ]);
  const west = openWatersBox({ lat: -17, lon: -179.8, radiusKm: 60 }, 100);
  assert.deepEqual(openWatersBboxes(west), [
    '-18,179,-16,180',
    '-18,-180,-16,-179',
  ]);
});

// --- What an answer becomes ----------------------------------------------

test('a vessel reaches the store with its name, type, size and motion', (t) => {
  clearAisStreamCache();
  t.after(clearAisStreamCache);
  const report = openWatersEnvelopes(
    feature(304047000, {
      name: 'KESSU',
      type: 70,
      imo: 9519808,
      destination: 'MA JFL',
      length: 106,
      beam: 15,
      sog: 8.9,
      cog: 255.2,
      heading: 255,
    }),
  );
  for (const envelope of report.envelopes)
    assert.equal(ingestAisStreamEnvelope(envelope, false, report.at), true);
  const [row] = aisStreamRows(10).rows;
  assert.equal(row.mmsi, '304047000');
  assert.equal(row.name, 'KESSU');
  assert.equal(row.length, 106);
  assert.equal(row.beam, 15);
  assert.equal(row.speed, 8.9);
  assert.equal(row.course, 255.2);
  assert.equal(row.heading, 255);
  assert.equal(row.destination, 'MA JFL');
  assert.equal(row.last_position_epoch, Math.floor(report.at / 1000));
});

test('values AIS did not give stay unknown', (t) => {
  clearAisStreamCache();
  t.after(clearAisStreamCache);
  const report = openWatersEnvelopes(feature(244000002));
  for (const envelope of report.envelopes)
    ingestAisStreamEnvelope(envelope, false, report.at);
  const [row] = aisStreamRows(10).rows;
  assert.equal(row.speed, null);
  assert.equal(row.course, null);
  assert.equal(row.heading, null);
  assert.equal(row.length, null);
  assert.equal(row.name, 'MMSI 244000002');
});

test('aids, stations and rescue aircraft keep what they are', () => {
  const typeOf = (mmsi, kind) =>
    openWatersEnvelopes(feature(mmsi, { kind })).envelopes.at(-1).MessageType;
  assert.equal(typeOf(992446001, 'aton'), 'AidsToNavigationReport');
  assert.equal(typeOf(2442000, 'base'), 'BaseStationReport');
  assert.equal(
    typeOf(111244500, 'sar'),
    'StandardSearchAndRescueAircraftReport',
  );
  assert.equal(typeOf(970012345, 'sar'), 'PositionReport');
  assert.equal(typeOf(244000003, 'vessel'), 'PositionReport');
});

test('a time ahead of the clock counts as now, and one far ahead is not believed', () => {
  const now = Date.now();
  const soon = openWatersEnvelopes(feature(244000015, { ageMs: -60_000 }), now);
  assert.equal(soon.at, now);
  assert.equal(
    soon.envelopes.at(-1).MetaData.time_utc,
    new Date(now).toISOString(),
  );
  assert.equal(
    openWatersEnvelopes(feature(244000015, { ageMs: -86_400_000 }), now),
    null,
  );
});

test('a feature without an MMSI, a position or its time becomes nothing', () => {
  assert.equal(openWatersEnvelopes(feature(undefined)), null);
  assert.equal(
    openWatersEnvelopes({ ...feature(244000004), geometry: null }),
    null,
  );
  assert.equal(
    openWatersEnvelopes(feature(244000004, { position_at: undefined })),
    null,
  );
});

test("a vessel's stay in the store runs from its position's time", (t) => {
  clearAisStreamCache();
  t.after(clearAisStreamCache);
  const report = openWatersEnvelopes(
    feature(244000005, { ageMs: AISSTREAM_STALE_MS - 60_000 }),
  );
  for (const envelope of report.envelopes)
    ingestAisStreamEnvelope(envelope, false, report.at);
  assert.equal(aisStreamRows(10).rows.length, 1);
  const later = Date.now() + 120_000;
  t.mock.method(Date, 'now', () => later);
  assert.equal(aisStreamRows(10).rows.length, 0);
});

test('an older answer does not take a vessel back', (t) => {
  clearAisStreamCache();
  t.after(clearAisStreamCache);
  for (const [ageMs, lon] of [
    [60_000, 4.2],
    [300_000, 4.1],
  ]) {
    const report = openWatersEnvelopes(feature(244000011, { ageMs, lon }));
    for (const envelope of report.envelopes)
      ingestAisStreamEnvelope(envelope, false, report.at);
  }
  assert.equal(aisStreamRows(10).rows[0].lon, 4.2);
});

test('a cap keeps the vessels in view over newer ones elsewhere', (t) => {
  clearAisStreamCache();
  t.after(clearAisStreamCache);
  for (const report of [
    openWatersEnvelopes(feature(244000012, { ageMs: 60_000 })),
    openWatersEnvelopes(
      feature(563000001, { ageMs: 1_000, lon: 103.8, lat: 1.2 }),
    ),
  ])
    for (const envelope of report.envelopes)
      ingestAisStreamEnvelope(envelope, false, report.at);
  const [row] = aisStreamRows(1, [ROTTERDAM]).rows;
  assert.equal(row.mmsi, '244000012');
  assert.equal(aisStreamRows(1).rows[0].mmsi, '563000001');
  // What was read comes before the rest of the view, and that before elsewhere.
  const wide = { lat: 1.2, lon: 90, radiusKm: 2_000 };
  const read = { ...ROTTERDAM };
  const ids = (areas) => aisStreamRows(1, areas).rows[0].mmsi;
  assert.equal(ids([wide]), '563000001');
  assert.equal(ids([read, { ...read, radiusKm: 20_100 }]), row.mmsi);
});

test('a clock set back does not freeze the vessels already held', (t) => {
  clearAisStreamCache();
  t.after(clearAisStreamCache);
  const put = (lon) => {
    const report = openWatersEnvelopes(feature(244000014, { lon }));
    for (const envelope of report.envelopes)
      ingestAisStreamEnvelope(envelope, false, report.at);
  };
  put(4.1);
  const earlier = Date.now() - 3_600_000;
  t.mock.method(Date, 'now', () => earlier);
  put(4.3);
  assert.equal(aisStreamRows(10).rows[0].lon, 4.3);
});

// --- How often it asks ---------------------------------------------------

test('a request names the app, asks for recent ships in the box, and sends no token unless there is one', async () => {
  const { load, requests } = setup();
  assert.equal(await load(ROTTERDAM), true);
  const [{ url, init }] = requests;
  assert.equal(
    url.origin + url.pathname,
    'https://ais.openwaters.io/v1/vessels',
  );
  assert.deepEqual(url.searchParams.getAll('bbox'), ['51,3,53,5']);
  assert.equal(url.searchParams.get('max_age'), '1800');
  assert.match(
    init.headers['User-Agent'],
    /^gods-eye-view\S*\/\d\S* \(\+https:\/\//,
  );
  assert.equal(init.headers.Authorization, undefined);

  const held = setup();
  await held.load(ROTTERDAM, 'ow-token');
  assert.equal(held.requests[0].init.headers.Authorization, 'Bearer ow-token');
});

test('a view that stays put is read about once a minute, however often it is asked for', async () => {
  const { load, requests, advance } = setup();
  for (let second = 0; second < 600; second += 1) {
    assert.equal(await load(ROTTERDAM), true);
    advance(1_000);
  }
  assert.equal(requests.length, 600_000 / OPENWATERS_REFRESH_MS);
});

test('zooming in inside a box already read asks for nothing', async () => {
  const { load, requests } = setup();
  await load({ ...ROTTERDAM, radiusKm: 300 });
  await load({ ...ROTTERDAM, radiusKm: 20 });
  assert.equal(requests.length, 1);
});

test('crossing 180 degrees and back does not read the same water twice', async () => {
  const { load, requests } = setup();
  await load({ lat: 1, lon: 179.9, radiusKm: 40 });
  await load({ lat: 1, lon: -179.9, radiusKm: 40 });
  assert.equal(requests.length, 1);
});

test('a client that left while waiting has no request made for it', async () => {
  const { load, requests } = setup();
  await load(ROTTERDAM);
  const gone = new AbortController();
  const waiting = load(SINGAPORE, undefined, gone.signal);
  gone.abort();
  assert.equal(await waiting, false);
  assert.equal(requests.length, 1);
});

test('moving without a pause never asks more than ten times a minute', async () => {
  const { load, requests, advance } = setup();
  for (let step = 0; step < 60; step += 1) {
    await load({ lat: -60 + step * 2, lon: step * 3 - 90, radiusKm: 100 });
    advance(200);
  }
  const starts = requests.map(({ at }) => at);
  for (const start of starts) {
    const minute = starts.filter((at) => at >= start && at < start + 60_000);
    assert.ok(minute.length <= 10, `${minute.length} in one minute`);
  }
  for (let i = 1; i < starts.length; i += 1)
    assert.ok(starts[i] - starts[i - 1] >= OPENWATERS_MIN_GAP_MS);
});

test('many tabs on one view share one request, and on different views take turns', async () => {
  const same = setup();
  const answers = await Promise.all(
    Array.from({ length: 20 }, () => same.load(ROTTERDAM)),
  );
  assert.ok(answers.every(Boolean));
  assert.equal(same.requests.length, 1);

  const apart = setup();
  await Promise.all([apart.load(ROTTERDAM), apart.load(SINGAPORE)]);
  assert.equal(apart.requests.length, 2);
  assert.ok(
    apart.requests[1].at - apart.requests[0].at >= OPENWATERS_MIN_GAP_MS,
  );
});

test('a 429 stops every request until Retry-After has run out', async () => {
  const { feed, load, requests, advance } = setup({
    respond: (n) =>
      n === 1
        ? { status: 429, headers: { 'Retry-After': '120' } }
        : [feature(244000006)],
  });
  assert.equal(await load(ROTTERDAM), false);
  assert.equal(feed.snapshot().status, 'reconnecting');
  for (let second = 0; second < 119; second += 1) {
    assert.equal(await load(second % 2 ? SINGAPORE : ROTTERDAM), false);
    advance(1_000);
  }
  assert.equal(requests.length, 1);
  advance(2_000);
  assert.equal(await load(ROTTERDAM), true);
  assert.equal(feed.snapshot().status, 'live');
  assert.equal(feed.snapshot().error, null);
});

test('a restarted server, or a new token, still waits out a 429', async () => {
  const { feed, load, requests, advance } = setup({
    respond: (n) =>
      n === 1
        ? { status: 429, headers: { 'Retry-After': '600' } }
        : [feature(244000013)],
  });
  await load(ROTTERDAM);
  feed.dispose();
  advance(60_000);
  assert.equal(await load(ROTTERDAM, 'new-token'), false);
  assert.equal(requests.length, 1);
  assert.equal(feed.snapshot().status, 'reconnecting');
  assert.match(feed.snapshot().error, /429/);
  advance(541_000);
  assert.equal(await load(ROTTERDAM, 'new-token'), true);
});

test('a shorter 429 never shortens the wait another reader was given', async () => {
  const gate = {
    nextRequestMono: 0,
    slowDownUntilMono: 0,
    slowDownError: null,
  };
  const refused = (seconds) =>
    setup({
      gate,
      respond: () => ({ status: 429, headers: { 'Retry-After': seconds } }),
    });
  await refused('600').load(ROTTERDAM);
  const until = gate.slowDownUntilMono;
  const late = refused('1');
  late.advance(7_000);
  // A request that was already out when the first refusal came.
  gate.slowDownUntilMono = 0;
  const answer = late.load(ROTTERDAM);
  gate.slowDownUntilMono = until;
  await answer;
  assert.equal(gate.slowDownUntilMono, until);
});

test('an outage backs off: few requests an hour, and it reads as down', async () => {
  const { feed, load, requests, advance } = setup({
    respond: () => ({ status: 503 }),
  });
  for (let second = 0; second < 3_600; second += 5) {
    await load(ROTTERDAM);
    advance(5_000);
  }
  assert.ok(requests.length <= 16, `${requests.length} requests in an hour`);
  assert.equal(feed.snapshot().status, 'down');
  assert.ok(feed.snapshot().nextAttemptAt > 0);
});

test('a refused token is not tried again and again, and says which setting to check', async () => {
  const { feed, load, requests, advance } = setup({
    respond: () => ({ status: 401 }),
  });
  for (let minute = 0; minute < 59; minute += 1) {
    await load(ROTTERDAM, 'bad');
    advance(60_000);
  }
  assert.equal(requests.length, 1);
  assert.equal(feed.snapshot().status, 'config-error');
  assert.match(feed.snapshot().error, /OPENWATERS_API_TOKEN/);
  assert.equal(feed.snapshot().nextAttemptAt, null);
});

test('positions past the store’s retention are left out', async () => {
  const { load, ingested } = setup({
    respond: () => [
      feature(244000007, { ageMs: AISSTREAM_STALE_MS + 1_000 }),
      feature(244000008),
    ],
  });
  await load(ROTTERDAM);
  assert.deepEqual(
    [...new Set(ingested.map(({ envelope }) => envelope.MetaData.MMSI))],
    [244000008],
  );
});

test('an answer that lands after dispose ingests nothing, and a restart does not ask sooner', async () => {
  let answer;
  const { feed, load, requests, ingested } = setup({
    respond: (n) =>
      n === 1
        ? new Promise((resolve) => (answer = resolve))
        : [feature(244000009)],
  });
  const first = load(ROTTERDAM);
  await new Promise((resolve) => setImmediate(resolve));
  feed.dispose();
  answer([feature(244000010)]);
  assert.equal(await first, false);
  assert.deepEqual(ingested, []);
  assert.equal(feed.snapshot().status, 'idle');
  assert.equal(await load(ROTTERDAM), true);
  assert.ok(requests[1].at - requests[0].at >= OPENWATERS_MIN_GAP_MS);
});
