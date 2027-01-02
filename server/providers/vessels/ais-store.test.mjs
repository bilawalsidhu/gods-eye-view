import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import * as store from './ais-store.js';
import { aisCountScope, aisLiveProxy } from './ais-live.js';
import { createVesselSource } from '../../../src/sources/live/standalone.js';
import { normalizeVesselObservation } from '../../../src/sources/live/vessels.js';
import { nonVesselKind } from '../../../src/data/vesselTypes.js';

const {
  AISSTREAM_CACHE_MAX,
  AISSTREAM_STALE_MS,
  aisStreamRows,
  ingestAisStreamEnvelope,
  readAisTrack,
} = store;

// One clock for the whole file, only ever moved forward. The store is module
// state shared by every test here, so each test starts by stepping past the
// retention window: every vessel an earlier test left behind has expired.
// Static entries without a vessel row never expire, so a test that leaves
// many of them uses a store of its own.
let now = Date.parse('2030-01-01T00:00:00Z');
const useClock = (t) => {
  now += AISSTREAM_STALE_MS + 60_000;
  t.mock.method(Date, 'now', () => now);
};

/** Message helpers bound to one store module instance. */
const feed = (target) => {
  const position = (mmsi, lat = 53.4, extraMetaData = {}) =>
    target.ingestAisStreamEnvelope({
      MessageType: 'PositionReport',
      Message: { PositionReport: { UserID: Number(mmsi), Sog: 10, Cog: 90 } },
      MetaData: {
        MMSI: mmsi,
        latitude: lat,
        longitude: 6.2,
        time_utc: new Date(now).toISOString(),
        ...extraMetaData,
      },
    });
  // No position in the header, so this never creates a vessel row by itself.
  const staticData = (mmsi, body) =>
    target.ingestAisStreamEnvelope({
      MessageType: 'ShipStaticData',
      Message: { ShipStaticData: { UserID: Number(mmsi), ...body } },
      MetaData: { MMSI: mmsi },
    });
  const rows = () => target.aisStreamRows(AISSTREAM_CACHE_MAX).rows;
  const rowFor = (mmsi) => rows().find((row) => row.mmsi === mmsi);
  return { position, staticData, rows, rowFor };
};

const { position, staticData, rows, rowFor } = feed(store);
const mmsiAt = (index) => String(300000000 + index);

/** Fill the store to exactly the cap with vessels 0..cap-1, oldest first. */
const fillToCap = () => {
  for (let index = 0; index < AISSTREAM_CACHE_MAX; index++) {
    now += 1;
    position(mmsiAt(index));
  }
};

test('ingest leaves expired vessels to the timed prune', (t) => {
  useClock(t);
  store.pruneAisStreamCache();
  position('210000001');
  now += AISSTREAM_STALE_MS + 1;
  position('210000002');
  assert.equal(store.aisStreamCacheStats().vessels, 2);
  store.pruneAisStreamCache();
  assert.equal(store.aisStreamCacheStats().vessels, 1);
});

test('readers never see an expired vessel between timed prunes', (t) => {
  useClock(t);
  const mmsi = '211000001';
  position(mmsi, 53.4);
  now += 60_000;
  position(mmsi, 53.5);
  assert.equal(rowFor(mmsi).mmsi, mmsi);
  assert.equal(store.readAisTrack(mmsi).length, 2);

  // No prune and no other message: the entry is still in the maps.
  now += AISSTREAM_STALE_MS + 1;
  assert.equal(rowFor(mmsi), undefined);
  assert.deepEqual(store.readAisTrack(mmsi), []);
});

test('a vessel heard again after the retention window starts afresh, prune or not', (t) => {
  useClock(t);
  const mmsi = '211000004';
  staticData(mmsi, { Type: 70, Destination: 'HAMBURG' });
  position(mmsi, 53.4);
  now += 60_000;
  position(mmsi, 53.5);

  // Back before any prune ran: no old destination, no track across the gap.
  now += AISSTREAM_STALE_MS + 5_000;
  position(mmsi, 53.6);
  assert.equal(rowFor(mmsi).destination, '');
  assert.deepEqual(store.readAisTrack(mmsi), []);

  // A fresh static report reaching the expired row outlives the prune.
  now += AISSTREAM_STALE_MS + 5_000;
  staticData(mmsi, { Type: 70, Destination: 'NEWDEST' });
  store.pruneAisStreamCache();
  position(mmsi, 53.7);
  assert.equal(rowFor(mmsi).destination, 'NEWDEST');
});

test('a first fix older than the retention window never seeds a track', (t) => {
  useClock(t);
  const mmsi = '211000002';
  const old = new Date(now - AISSTREAM_STALE_MS - 60_000).toISOString();
  position(mmsi, 53.4, { time_utc: old });
  now += 60_000;
  position(mmsi, 53.5);
  assert.deepEqual(store.readAisTrack(mmsi), []);
});

test('past the cap the least recently updated vessel is evicted and its static entry kept', (t) => {
  useClock(t);
  store.pruneAisStreamCache();
  staticData(mmsiAt(0), { Type: 70, Destination: 'HAMBURG' });
  fillToCap();
  // Vessel 1 reports again, so it is no longer among the oldest.
  now += 1;
  position(mmsiAt(1));
  for (let index = 0; index < 3; index++) {
    now += 1;
    position(mmsiAt(AISSTREAM_CACHE_MAX + index));
    assert.equal(store.aisStreamCacheStats().vessels, AISSTREAM_CACHE_MAX);
  }

  const kept = new Set(rows().map((row) => row.mmsi));
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((index) => kept.has(mmsiAt(index))),
    [false, true, false, false, true],
  );
  for (let index = 0; index < 3; index++)
    assert.ok(kept.has(mmsiAt(AISSTREAM_CACHE_MAX + index)));

  // The evicted vessel's static entry waits for its next position.
  now += 1;
  position(mmsiAt(0));
  assert.equal(rowFor(mmsiAt(0)).type, '70');
  assert.equal(rowFor(mmsiAt(0)).destination, 'HAMBURG');
});

test('the timed prune drops expired vessels and their static entries', (t) => {
  useClock(t);
  store.pruneAisStreamCache();
  assert.deepEqual(store.aisStreamCacheStats(), {
    vessels: 0,
    statics: 0,
    tracks: 0,
    pendingTracks: 0,
    stations: 0,
  });

  const mmsi = '211000003';
  // Static data ahead of the first position must still reach the row, and
  // must survive a prune while it waits.
  staticData(mmsi, { Type: 70, Destination: 'HAMBURG' });
  store.pruneAisStreamCache();
  position(mmsi, 53.4);
  now += 60_000;
  position(mmsi, 53.5);
  assert.equal(rowFor(mmsi).type, '70');
  assert.equal(rowFor(mmsi).destination, 'HAMBURG');
  const live = store.aisStreamCacheStats();
  assert.deepEqual([live.vessels, live.statics, live.tracks], [1, 1, 1]);

  now += AISSTREAM_STALE_MS + 1;
  store.pruneAisStreamCache();
  const pruned = store.aisStreamCacheStats();
  assert.deepEqual(
    [pruned.vessels, pruned.statics, pruned.tracks, pruned.pendingTracks],
    [0, 0, 0, 0],
  );
  position(mmsi, 53.6);
  assert.equal(rowFor(mmsi).type, '');
});

test('the AIS watchdog tick prunes a silent cache and stops once the server closes', (t) => {
  useClock(t);
  store.pruneAisStreamCache();
  // Without a key the tick opens no socket.
  const key = process.env.AISSTREAM_API_KEY;
  delete process.env.AISSTREAM_API_KEY;
  t.after(() => {
    if (key !== undefined) process.env.AISSTREAM_API_KEY = key;
  });
  t.mock.timers.enable({ apis: ['setInterval'] });
  const plugin = aisLiveProxy();
  t.after(() => plugin.closeBundle());
  plugin.configureServer({ middlewares: { use() {} } });

  position('211000005');
  now += AISSTREAM_STALE_MS + 1;
  t.mock.timers.tick(15_000);
  assert.equal(store.aisStreamCacheStats().vessels, 0);

  plugin.closeBundle();
  position('211000006');
  now += AISSTREAM_STALE_MS + 1;
  t.mock.timers.tick(30_000);
  assert.equal(store.aisStreamCacheStats().vessels, 1);
});

test('static entries that never get a position are capped in order of first arrival', async (t) => {
  useClock(t);
  const own = await import('./ais-store.js?static-cap');
  const { position, staticData, rowFor } = feed(own);
  for (let index = 0; index < AISSTREAM_CACHE_MAX + 5; index++)
    staticData(mmsiAt(index), { Type: 70 });
  // A vessel with a row keeps its static entry however old that entry is.
  position(mmsiAt(0));
  assert.equal(own.aisStreamCacheStats().statics, AISSTREAM_CACHE_MAX + 5);

  own.pruneAisStreamCache();
  assert.equal(own.aisStreamCacheStats().statics, AISSTREAM_CACHE_MAX);
  now += 1;
  position(mmsiAt(0));
  position(mmsiAt(3));
  position(mmsiAt(AISSTREAM_CACHE_MAX));
  assert.equal(rowFor(mmsiAt(0)).type, '70');
  assert.equal(rowFor(mmsiAt(3)).type, '');
  assert.equal(rowFor(mmsiAt(AISSTREAM_CACHE_MAX)).type, '70');
});

// ITU-R M.1371 encodes speed over ground in 0.1-knot units and course over
// ground in 0.1-degree units, reserving the top code of each field for "not
// available": SOG 1023 arrives as 102.3 knots and COG 3600 as 360 degrees.
// Both are finite numbers, so they reach consumers as ordinary readings unless
// the store rejects them here.
const positionReport = (mmsi, body) => ({
  MessageType: 'PositionReport',
  Message: { PositionReport: { UserID: Number(mmsi), ...body } },
  MetaData: {
    MMSI: mmsi,
    latitude: 53.40879,
    longitude: 6.19741,
    time_utc: '2026-09-17 20:00:00.000000000 +0000 UTC',
  },
});

test('speed over ground reported as unavailable is unknown, not 102.3 knots', () => {
  assert.equal(
    ingestAisStreamEnvelope(positionReport('244060365', { Sog: 102.3 })),
    true,
  );
  assert.equal(rowFor('244060365').speed, null);
});

test('course over ground reported as unavailable is unknown, not 360 degrees', () => {
  assert.equal(
    ingestAisStreamEnvelope(positionReport('245382000', { Cog: 360 })),
    true,
  );
  assert.equal(rowFor('245382000').course, null);
});

test('genuine speed and course readings survive the unavailable check', () => {
  ingestAisStreamEnvelope(
    positionReport('341260000', { Sog: 12.9, Cog: 74.6 }),
  );
  const row = rowFor('341260000');
  assert.equal(row.speed, 12.9);
  assert.equal(row.course, 74.6);
});

test('a stopped vessel keeps its zero speed and zero course', () => {
  ingestAisStreamEnvelope(positionReport('244374235', { Sog: 0, Cog: 0 }));
  const row = rowFor('244374235');
  assert.equal(row.speed, 0);
  assert.equal(row.course, 0);
});

test('the fastest encodable reading below the unavailable code is kept', () => {
  ingestAisStreamEnvelope(
    positionReport('244060366', { Sog: 102.2, Cog: 359.9 }),
  );
  const row = rowFor('244060366');
  assert.equal(row.speed, 102.2);
  assert.equal(row.course, 359.9);
});

// Position uses the same scheme: latitude 91 and longitude 181 mean "not
// available". A transponder without a fix must neither appear at the pole nor
// seed its trail with that point, yet it still proves the feed is live.
test('a position reported as unavailable is not stored, but still counts as feed liveness', () => {
  const report = positionReport('244690000', { Sog: 0 });
  report.MetaData.latitude = 91;
  report.MetaData.longitude = 181;
  assert.equal(ingestAisStreamEnvelope(report), true);
  assert.equal(rowFor('244690000'), undefined);
  assert.deepEqual(readAisTrack('244690000'), []);
});

test('a fix following an unavailable position starts the trail at the real fix', (t) => {
  // Keep the fixtures' 2026-09-17 report times inside the retention window.
  t.mock.method(Date, 'now', () => Date.parse('2026-09-17T20:06:00Z'));
  const unavailable = positionReport('244690001', { Sog: 9 });
  unavailable.MetaData.latitude = 91;
  unavailable.MetaData.longitude = 181;
  ingestAisStreamEnvelope(unavailable);

  const first = positionReport('244690001', { Sog: 9 });
  const second = positionReport('244690001', { Sog: 9 });
  second.MetaData.latitude = 53.41879;
  second.MetaData.time_utc = '2026-09-17 20:05:00.000000000 +0000 UTC';
  ingestAisStreamEnvelope(first);
  ingestAisStreamEnvelope(second);

  const row = rowFor('244690001');
  assert.equal(row.lat, 53.41879);
  const track = readAisTrack('244690001');
  assert.equal(track.length, 2);
  for (const sample of track) assert.ok(Math.abs(sample.lat) <= 90);
});

const sarAircraftReport = (mmsi, body) => ({
  MessageType: 'StandardSearchAndRescueAircraftReport',
  Message: {
    StandardSearchAndRescueAircraftReport: { UserID: Number(mmsi), ...body },
  },
  MetaData: {
    MMSI: mmsi,
    latitude: 53.40879,
    longitude: 6.19741,
    time_utc: '2026-09-17 20:00:00.000000000 +0000 UTC',
  },
});

test('a SAR aircraft keeps a whole-knot speed above 102.2 knots; 1023 is unknown', () => {
  ingestAisStreamEnvelope(
    sarAircraftReport('111244100', { Sog: 140, Cog: 90 }),
  );
  assert.equal(rowFor('111244100').speed, 140);
  assert.equal(rowFor('111244100').course, 90);
  ingestAisStreamEnvelope(
    sarAircraftReport('111244101', { Sog: 1023, Cog: 90 }),
  );
  assert.equal(rowFor('111244101').speed, null);
});

test('a static data report keeps the motion and fix time of a tracked vessel', () => {
  ingestAisStreamEnvelope(
    positionReport('244690000', { Sog: 12.4, Cog: 86.7, TrueHeading: 87 }),
  );
  // AISStream's MetaData carries the last known position on every message,
  // static data included.
  assert.equal(
    ingestAisStreamEnvelope({
      MessageType: 'ShipStaticData',
      Message: {
        ShipStaticData: {
          UserID: 244690000,
          Name: 'EXAMPLE VESSEL',
          Type: 70,
          Destination: 'ROTTERDAM',
          ImoNumber: 9876543,
        },
      },
      MetaData: {
        MMSI: '244690000',
        latitude: 53.40879,
        longitude: 6.19741,
        time_utc: '2026-09-17 20:05:00.000000000 +0000 UTC',
      },
    }),
    true,
  );
  const row = rowFor('244690000');
  assert.equal(row.speed, 12.4);
  assert.equal(row.course, 86.7);
  assert.equal(row.heading, 87);
  assert.equal(row.last_position_UTC, '2026-09-17T20:00:00.000Z');
  assert.equal(row.destination, 'ROTTERDAM');
  assert.equal(row.imo, '9876543');
});

// AISStream carries both Class B parts; the unused part has Valid: false.
const classBStatic = (part, value) => ({
  MessageID: 24,
  RepeatIndicator: 0,
  Valid: true,
  Reserved: 0,
  PartNumber: part === 'B',
  ReportA: { Valid: part === 'A', Name: part === 'A' ? value : '' },
  ReportB: {
    Valid: part === 'B',
    ShipType: part === 'B' ? value : 0,
    VendorIDName: '',
    VenderIDModel: 0,
    VenderIDSerial: 0,
    CallSign: '',
    Dimension: { A: 0, B: 0, C: 0, D: 0 },
    FixType: 0,
    Spare: 0,
  },
});

for (const [index, scenario] of [
  {
    type: 'ShipStaticData',
    initial: [
      {
        Name: 'OLD VESSEL',
        Type: 70,
        Destination: 'ROTTERDAM',
        ImoNumber: 9876543,
      },
    ],
    updates: [
      {
        Name: 'NEW VESSEL',
        Type: 80,
        Destination: 'HAMBURG',
        ImoNumber: 9876544,
      },
    ],
    empty: { Name: ' ', Type: 0, Destination: '', ImoNumber: 0 },
    expected: {
      name: 'NEW VESSEL',
      type: '80',
      destination: 'HAMBURG',
      imo: '9876544',
    },
  },
  {
    type: 'StaticDataReport',
    initial: [classBStatic('A', 'OLD VESSEL'), classBStatic('B', 36)],
    updates: [classBStatic('A', 'NEW VESSEL'), classBStatic('B', 37)],
    empty: classBStatic('A', ''),
    expected: { name: 'NEW VESSEL', type: '37', destination: '', imo: '' },
  },
].entries()) {
  test(`${scenario.type} replaces static fields without inventing a position fix`, (t) => {
    const mmsi = String(244690100 + index);
    const start = Date.parse('2026-09-17T20:00:00Z');
    let now = start;
    t.mock.method(Date, 'now', () => now);
    const position = (
      lat,
      body = { Sog: 12.4, Cog: 86.7, TrueHeading: 87 },
    ) => {
      const envelope = positionReport(mmsi, body);
      Object.assign(envelope.MetaData, {
        latitude: lat,
        time_utc: new Date(now).toISOString(),
      });
      return ingestAisStreamEnvelope(envelope);
    };
    const sendStatic = (body) =>
      ingestAisStreamEnvelope({
        MessageType: scenario.type,
        Message: { [scenario.type]: { UserID: Number(mmsi), ...body } },
        MetaData: {
          MMSI: mmsi,
          ShipName: 'STALE HEADER',
          latitude: 54,
          longitude: 7,
          time_utc: new Date(now).toISOString(),
        },
      });
    position(53.40879);
    for (const body of scenario.initial) assert.equal(sendStatic(body), true);
    now += 60_000;
    position(53.41879);
    const before = rowFor(mmsi);
    const track = readAisTrack(mmsi);
    assert.equal(track.length, 2);

    now += 5 * 60_000;
    for (const body of scenario.updates) assert.equal(sendStatic(body), true);
    assert.deepEqual(rowFor(mmsi), { ...before, ...scenario.expected });
    assert.deepEqual(readAisTrack(mmsi), track);

    // Empty or omitted static fields must not erase known metadata, including
    // the cached values used when the next actual position arrives.
    assert.equal(sendStatic(scenario.empty), true);
    assert.deepEqual(rowFor(mmsi), { ...before, ...scenario.expected });
    assert.deepEqual(readAisTrack(mmsi), track);
    if (scenario.type === 'StaticDataReport') {
      sendStatic({
        ...classBStatic('A', ''),
        ReportA: { Valid: false, Name: 'INVALID NAME' },
        ReportB: { ...classBStatic('B', 99).ReportB, Valid: false },
      });
      assert.deepEqual(rowFor(mmsi), { ...before, ...scenario.expected });
    }
    now = start + 60_000 + AISSTREAM_STALE_MS + 1;
    assert.equal(
      rowFor(mmsi),
      undefined,
      'static traffic must not renew position freshness',
    );
    // Heard again after the retention window, the vessel starts afresh: its
    // static values and its track went with the expired row.
    position(53.42879, { Sog: 0, Cog: 0, TrueHeading: 0 });
    const next = rowFor(mmsi);
    assert.equal(next.name, `MMSI ${mmsi}`);
    assert.equal(next.type, '');
    assert.equal(next.destination, '');
    assert.equal(next.imo, '');
    assert.equal(next.speed, 0);
    assert.equal(next.course, 0);
    assert.equal(next.heading, 0);
    assert.equal(next.last_position_epoch, Math.floor(now / 1000));
    assert.deepEqual(readAisTrack(mmsi), []);
  });
}

test('partial static data keeps newer live metadata ahead of the old static cache', () => {
  const mmsi = '244690200';
  const staticReport = (body) => ({
    MessageType: 'ShipStaticData',
    Message: { ShipStaticData: { UserID: Number(mmsi), ...body } },
    MetaData: { MMSI: mmsi },
  });
  ingestAisStreamEnvelope(staticReport({ Name: 'OLD VESSEL', Type: 70 }));
  const extended = positionReport(mmsi, {});
  extended.MessageType = 'ExtendedClassBPositionReport';
  extended.Message = {
    ExtendedClassBPositionReport: {
      UserID: Number(mmsi),
      Type: 80,
      Sog: 12,
      Cog: 86,
    },
  };
  extended.MetaData.ShipName = 'NEW VESSEL';
  ingestAisStreamEnvelope(extended);
  const before = rowFor(mmsi);
  ingestAisStreamEnvelope(staticReport({ Destination: 'HAMBURG' }));
  assert.deepEqual(rowFor(mmsi), { ...before, destination: 'HAMBURG' });
  ingestAisStreamEnvelope(positionReport(mmsi, { Sog: 12, Cog: 86 }));
  assert.equal(rowFor(mmsi).name, 'NEW VESSEL');
  assert.equal(rowFor(mmsi).type, '80');
  assert.equal(rowFor(mmsi).destination, 'HAMBURG');
});

// A static report's dimensions are the antenna's distances to bow (A), stern
// (B), port (C) and starboard (D): length A+B, beam C+D. Zero is AIS's "not
// available", so a vessel reporting none has no size, not a size of zero.
test('a static report gives a vessel its hull length and beam', () => {
  ingestAisStreamEnvelope(positionReport('636019825', { Sog: 14 }));
  ingestAisStreamEnvelope({
    MessageType: 'ShipStaticData',
    Message: {
      ShipStaticData: {
        UserID: 636019825,
        Name: 'EVER GIVEN',
        Type: 70,
        Dimension: { A: 330, B: 70, C: 30, D: 29 },
      },
    },
    MetaData: { MMSI: '636019825' },
  });
  const row = rowFor('636019825');
  assert.equal(row.length, 400);
  assert.equal(row.beam, 59);

  ingestAisStreamEnvelope(positionReport('636019826', { Sog: 3 }));
  ingestAisStreamEnvelope({
    MessageType: 'ShipStaticData',
    Message: {
      ShipStaticData: {
        UserID: 636019826,
        Type: 52,
        Dimension: { A: 0, B: 0, C: 0, D: 0 },
      },
    },
    MetaData: { MMSI: '636019826' },
  });
  assert.equal(rowFor('636019826').length, null);
  assert.equal(rowFor('636019826').beam, null);
});

test('a Class B report carries its dimensions in part B', () => {
  ingestAisStreamEnvelope(positionReport('244000777', { Sog: 6 }));
  ingestAisStreamEnvelope({
    MessageType: 'StaticDataReport',
    Message: {
      StaticDataReport: {
        UserID: 244000777,
        ReportB: {
          Valid: true,
          ShipType: 37,
          Dimension: { A: 8, B: 4, C: 2, D: 2 },
        },
      },
    },
    MetaData: { MMSI: '244000777' },
  });
  const row = rowFor('244000777');
  assert.equal(row.length, 12);
  assert.equal(row.beam, 4);
});

test('an aid-to-navigation report is a row named by its kind of aid, not a ship type', () => {
  assert.equal(
    ingestAisStreamEnvelope({
      MessageType: 'AidsToNavigationReport',
      Message: {
        AidsToNavigationReport: {
          UserID: 993672001,
          Type: 20,
          Name: 'SF APPROACH N',
        },
      },
      MetaData: {
        MMSI: '993672001',
        latitude: 37.79,
        longitude: -122.52,
        time_utc: '2026-09-17 20:00:00.000000000 +0000 UTC',
      },
    }),
    true,
  );
  const row = rowFor('993672001');
  assert.equal(row.type, 'Cardinal Mark N');
  assert.equal(row.name, 'SF APPROACH N');
  assert.equal(row.speed, null);
});

test("an aid's name runs on into its name extension", () => {
  ingestAisStreamEnvelope({
    MessageType: 'AidsToNavigationReport',
    Message: {
      AidsToNavigationReport: {
        UserID: 993672002,
        Type: 13,
        Name: 'SAN FRANCISCO MAIN S',
        NameExtension: 'HIP CHANNEL 2',
      },
    },
    MetaData: {
      MMSI: '993672002',
      ShipName: 'SAN FRANCISCO MAIN S',
      latitude: 37.79,
      longitude: -122.52,
      time_utc: '2026-09-17 20:00:00.000000000 +0000 UTC',
    },
  });
  assert.equal(rowFor('993672002').name, 'SAN FRANCISCO MAIN SHIP CHANNEL 2');
});

test('a capped row request keeps every vessel ahead of aids to navigation', () => {
  // The aid reports last, so it is the newest row.
  ingestAisStreamEnvelope(positionReport('244060901', { Sog: 3 }));
  ingestAisStreamEnvelope({
    MessageType: 'AidsToNavigationReport',
    Message: { AidsToNavigationReport: { UserID: 993672003, Type: 24 } },
    MetaData: {
      MMSI: '993672003',
      latitude: 37.79,
      longitude: -122.52,
      time_utc: '2026-09-17 20:00:00.000000000 +0000 UTC',
    },
  });
  const rows = aisStreamRows(50000).rows;
  const firstAid = rows.findIndex((row) => row.mmsi.startsWith('99'));
  const lastVessel = rows.findLastIndex((row) => !row.mmsi.startsWith('99'));
  assert.ok(firstAid > lastVessel, `${firstAid} > ${lastVessel}`);
  const vesselCount =
    rows.length - rows.filter((row) => row.mmsi.startsWith('99')).length;
  assert.ok(
    aisStreamRows(vesselCount).rows.every((row) => !row.mmsi.startsWith('99')),
  );
});

test('a virtual aid to navigation is marked virtual; a real one carries no flag', () => {
  const aidReport = (mmsi, VirtualAtoN) => ({
    MessageType: 'AidsToNavigationReport',
    Message: {
      AidsToNavigationReport: { UserID: Number(mmsi), Type: 28, VirtualAtoN },
    },
    MetaData: {
      MMSI: mmsi,
      latitude: 37.79,
      longitude: -122.52,
      time_utc: '2026-09-17 20:00:00.000000000 +0000 UTC',
    },
  });
  ingestAisStreamEnvelope(aidReport('993672004', true));
  ingestAisStreamEnvelope(aidReport('993672005', false));
  assert.equal(rowFor('993672004').virtual, true);
  assert.equal('virtual' in rowFor('993672005'), false);
  // A later real report of the same aid drops the flag.
  ingestAisStreamEnvelope(aidReport('993672004', false));
  assert.equal('virtual' in rowFor('993672004'), false);
});

test('an MMSI AISStream sends as a number keeps its leading zeros', (t) => {
  useClock(t);
  store.pruneAisStreamCache();
  // A coast station, 00MIDxxxx: as a number it has seven digits.
  position(2442234);
  position('211000009');
  const station = rowFor('002442234');
  assert.ok(station, 'stored under its nine digits');
  assert.equal(rowFor('2442234'), undefined);
  // The station is not a vessel: it is listed after every ship and not
  // counted as one.
  assert.deepEqual(
    rows().map((row) => row.mmsi),
    ['211000009', '002442234'],
  );
  // Heard on the worldwide subscription, it is still no vessel to count.
  store.ingestAisStreamEnvelope(
    {
      MessageType: 'PositionReport',
      Message: { PositionReport: { UserID: 2442234, Sog: 0, Cog: 0 } },
      MetaData: {
        MMSI: 2442234,
        latitude: 53.4,
        longitude: 6.2,
        time_utc: new Date(now).toISOString(),
      },
    },
    true,
  );
  assert.equal(store.aisStreamVesselCount(), null);
  // Its track is found by either spelling.
  assert.deepEqual(
    store.readAisTrack(2442234),
    store.readAisTrack('002442234'),
  );
});

test('the newest position time is the newest row, not an old beacon at the head', (t) => {
  useClock(t);
  position('974123456');
  now += 20 * 60_000;
  position(mmsiAt(1));
  position(mmsiAt(2));
  const current = rows();
  // The distress beacon leads the rows although it is the oldest fix.
  assert.equal(current[0].mmsi, '974123456');
  assert.equal(store.newestAisPositionAt(current), new Date(now).toISOString());
  assert.equal(store.newestAisPositionAt([]), null);
  // A later millisecond wins, in the same second as an earlier row or not.
  now += 400;
  position(mmsiAt(3));
  assert.equal(store.newestAisPositionAt(rows()), new Date(now).toISOString());
});

test('a new beacon refreshes the feed but not the capped ship total', (t) => {
  useClock(t);
  const { position: worldwide } = feed({
    ingestAisStreamEnvelope: (envelope) =>
      ingestAisStreamEnvelope(envelope, true),
  });
  const shipTime = new Date(now).toISOString();
  for (let i = 0; i < 10; i++) worldwide(mmsiAt(i));
  now += 20 * 60_000;
  worldwide('974123456');
  const cut = aisStreamRows(10);
  assert.equal(cut.worldwideVesselCount, 10);
  assert.equal(
    store.newestAisPositionAt(cut.rows),
    new Date(now).toISOString(),
  );
  assert.equal(cut.worldwideVesselCountAt, shipTime);
});

test('a one-row request gives its row to a ship, not a beacon', (t) => {
  useClock(t);
  position(mmsiAt(1));
  now += 1000;
  position('974123457');
  assert.deepEqual(
    store.aisStreamRows(1).rows.map((row) => row.mmsi),
    [mmsiAt(1)],
  );
});

test('a static report that changes what a row is moves it to its run, and the run never reaches the output', (t) => {
  useClock(t);
  const worldwide = (mmsi) =>
    store.ingestAisStreamEnvelope(
      {
        MessageType: 'PositionReport',
        Message: { PositionReport: { UserID: Number(mmsi), Sog: 10, Cog: 90 } },
        MetaData: {
          MMSI: mmsi,
          latitude: 53.4,
          longitude: 6.2,
          time_utc: new Date(now).toISOString(),
        },
      },
      true,
    );
  const order = () => rows().map((row) => row.mmsi);
  const noInternalFields = () =>
    rows().every(
      (row) =>
        !('_kind' in row) && !('_updatedAt' in row) && !('_worldwide' in row),
    );

  worldwide(mmsiAt(10));
  now += 1000;
  worldwide(mmsiAt(11));
  assert.deepEqual(
    store.aisStreamRows(2).rows.map((row) => row.mmsi),
    [mmsiAt(11), mmsiAt(10)],
  );
  assert.equal(store.aisStreamVesselCount().count, 2);
  assert.ok(noInternalFields());

  // No type, so this destination makes the row a platform.
  staticData(mmsiAt(11), { Destination: 'STEADY OBJECT' });
  assert.deepEqual(order(), [mmsiAt(10), mmsiAt(11)]);
  assert.deepEqual(
    store.aisStreamRows(1).rows.map((row) => row.mmsi),
    [mmsiAt(10)],
  );
  assert.equal(store.aisStreamVesselCount().count, 1);
  assert.ok(noInternalFields());

  // A ship-type code makes it a vessel again.
  staticData(mmsiAt(11), { Type: 70 });
  assert.deepEqual(order(), [mmsiAt(11), mmsiAt(10)]);
  assert.equal(store.aisStreamVesselCount().count, 2);
  assert.ok(noInternalFields());
});

/** One AISStream report of `messageType` from `mmsi` at the clock's time. */
const report = (target, messageType, mmsi, body = {}, lat = 53.4) =>
  target.ingestAisStreamEnvelope({
    MessageType: messageType,
    Message: { [messageType]: { UserID: Number(mmsi), ...body } },
    MetaData: {
      MMSI: Number(mmsi),
      latitude: lat,
      longitude: 6.2,
      time_utc: new Date(now).toISOString(),
    },
  });

test('at most AISSTREAM_STATION_MAX base stations are kept, the oldest dropped first', async (t) => {
  useClock(t);
  const own = await import('./ais-store.js?station-cap');
  const { AISSTREAM_STATION_MAX } = own;
  const stationAt = (index) => `002${String(index).padStart(6, '0')}`;
  for (let index = 0; index < 3; index++) {
    now += 1;
    report(own, 'PositionReport', mmsiAt(index), { Sog: 10, Cog: 90 });
  }
  for (let index = 0; index < AISSTREAM_STATION_MAX + 5; index++) {
    now += 1;
    report(own, 'BaseStationReport', stationAt(index));
  }
  const stats = own.aisStreamCacheStats();
  assert.equal(stats.stations, AISSTREAM_STATION_MAX);
  assert.equal(stats.vessels, AISSTREAM_STATION_MAX + 3);
  const kept = new Set(
    own.aisStreamRows(AISSTREAM_CACHE_MAX).rows.map((row) => row.mmsi),
  );
  // The ships stay, however long since they were heard; the stations heard
  // longest ago go.
  for (let index = 0; index < 3; index++) assert.ok(kept.has(mmsiAt(index)));
  for (let index = 0; index < 5; index++)
    assert.equal(kept.has(stationAt(index)), false, stationAt(index));
  assert.ok(kept.has(stationAt(AISSTREAM_STATION_MAX + 4)));
  // A station heard again moves to the back of the queue.
  now += 1;
  report(own, 'BaseStationReport', stationAt(5));
  now += 1;
  report(own, 'BaseStationReport', stationAt(0));
  const after = new Set(
    own.aisStreamRows(AISSTREAM_CACHE_MAX).rows.map((row) => row.mmsi),
  );
  assert.ok(after.has(stationAt(5)));
  assert.equal(after.has(stationAt(6)), false);
});

test('a SAR aircraft report keeps its altitude and what gave it', (t) => {
  useClock(t);
  const sar = (mmsi, body) =>
    report(store, 'StandardSearchAndRescueAircraftReport', mmsi, {
      Sog: 140,
      Cog: 90,
      ...body,
    });
  sar('111232501', { Altitude: 450, AltFromBaro: false });
  sar('111232502', { Altitude: 300, AltFromBaro: true });
  sar('111232503', { Altitude: 4095 });
  assert.deepEqual(
    [rowFor('111232501').altitude, rowFor('111232501').altitude_source],
    [450, 'gnss'],
  );
  assert.deepEqual(
    [rowFor('111232502').altitude, rowFor('111232502').altitude_source],
    [300, 'barometric'],
  );
  // 4095 is "not available": no altitude, as a ship's row has none.
  assert.equal('altitude' in rowFor('111232503'), false);
  position('211000099');
  assert.equal('altitude' in rowFor('211000099'), false);
});

test('a Message 9 SAR aircraft with a non-standard MMSI stays excluded from vessel counts regardless of altitude availability', async (t) => {
  useClock(t);
  const own = await import('./ais-store.js?sar-nonstandard-mmsi');
  const ingestWorldwide = (messageType, mmsi, body) =>
    own.ingestAisStreamEnvelope(
      {
        MessageType: messageType,
        Message: { [messageType]: { UserID: Number(mmsi), ...body } },
        MetaData: {
          MMSI: Number(mmsi),
          latitude: 53.4,
          longitude: 6.2,
          time_utc: new Date(now).toISOString(),
        },
      },
      true,
    );
  // First Message 9 report arrives with unavailable altitude (4095).
  now += 1;
  ingestWorldwide('StandardSearchAndRescueAircraftReport', '31936', {
    Sog: 120,
    Cog: 90,
    Altitude: 4095,
  });
  assert.equal(own.aisStreamVesselCount(), null);
  const firstRow = own.aisStreamRows(10).rows.find((r) => r.mmsi === '31936');
  assert.equal(firstRow?.sarAircraft, true);
  const normalizedFirst = normalizeVesselObservation(firstRow);
  assert.equal(normalizedFirst.sarAircraft, true);
  assert.equal(normalizedFirst.altitudeM, null);
  assert.equal(nonVesselKind(normalizedFirst), 'aircraft');

  // Altitude transitions 420 -> 4095 ("unavailable") -> 0 never flip the count.
  now += 1;
  ingestWorldwide('StandardSearchAndRescueAircraftReport', '31937', {
    Sog: 120,
    Cog: 90,
    Altitude: 420,
    AltFromBaro: false,
  });
  assert.equal(own.aisStreamVesselCount(), null);
  now += 1;
  ingestWorldwide('StandardSearchAndRescueAircraftReport', '31937', {
    Sog: 120,
    Cog: 90,
    Altitude: 4095,
  });
  assert.equal(own.aisStreamVesselCount(), null);
  const lostAltRow = own.aisStreamRows(10).rows.find((r) => r.mmsi === '31937');
  assert.equal('altitude' in lostAltRow, false);
  assert.equal(lostAltRow.sarAircraft, true);
  assert.equal(
    nonVesselKind(normalizeVesselObservation(lostAltRow)),
    'aircraft',
  );
  now += 1;
  ingestWorldwide('StandardSearchAndRescueAircraftReport', '31937', {
    Sog: 100,
    Cog: 90,
    Altitude: 0,
  });
  assert.equal(own.aisStreamVesselCount(), null);

  // Regular ship is counted; SAR aircraft still lead the safety run.
  now += 1;
  ingestWorldwide('PositionReport', '211000001', { Sog: 10, Cog: 90 });
  assert.equal(own.aisStreamVesselCount()?.count, 1);
  const rows = own.aisStreamRows(10).rows;
  assert.equal(rows[0].mmsi, '31937');
  assert.equal(
    'sarAircraft' in rows.find((r) => r.mmsi === '211000001'),
    false,
  );
});

test('a full cache gives up the row heard longest ago, station or ship', async (t) => {
  useClock(t);
  const own = await import('./ais-store.js?station-full');
  const ship = (index) => {
    now += 1;
    report(own, 'PositionReport', mmsiAt(index), { Sog: 10, Cog: 90 });
  };
  const station = (mmsi) => {
    now += 1;
    report(own, 'BaseStationReport', mmsi);
  };
  const kept = () =>
    new Set(own.aisStreamRows(AISSTREAM_CACHE_MAX).rows.map((row) => row.mmsi));
  station('002320001');
  for (let index = 0; index < AISSTREAM_CACHE_MAX - 2; index++) ship(index);
  station('002320002');
  assert.equal(own.aisStreamCacheStats().vessels, AISSTREAM_CACHE_MAX);
  // The station heard first is the row heard longest ago: it goes.
  ship(AISSTREAM_CACHE_MAX - 2);
  let rows = kept();
  assert.equal(rows.has('002320001'), false);
  assert.ok(rows.has(mmsiAt(0)));
  // Next the oldest ship goes; the station heard just now stays.
  ship(AISSTREAM_CACHE_MAX - 1);
  rows = kept();
  assert.equal(rows.has(mmsiAt(0)), false);
  assert.ok(rows.has('002320002'), 'a recently heard station stays');
  assert.equal(own.aisStreamCacheStats().stations, 1);
  assert.equal(own.aisStreamCacheStats().vessels, AISSTREAM_CACHE_MAX);
});

test('a fresh or cut response is not certified worldwide', async (t) => {
  useClock(t);
  store.pruneAisStreamCache();
  // A local stand-in for AISStream, so the proxy subscribes to the default
  // world box and only the cut decides the scope.
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(upstream, 'listening');
  const sockets = [];
  let subscribed;
  const subscription = new Promise((resolve) => (subscribed = resolve));
  upstream.on('connection', (socket) => {
    sockets.push(socket);
    socket.on('message', (raw) => subscribed(JSON.parse(raw)));
  });
  const environment = {
    AIS_PROVIDER: 'aisstream',
    AISSTREAM_API_KEY: 'fixture-key',
    AISSTREAM_URL: `ws://127.0.0.1:${upstream.address().port}`,
    AISSTREAM_BOUNDING_BOXES: undefined,
    AISSTREAM_MESSAGE_TYPES: undefined,
    AISSTREAM_SILENCE_TIMEOUT_MS: '0',
  };
  const saved = {};
  for (const [name, value] of Object.entries(environment)) {
    saved[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  t.mock.timers.enable({ apis: ['setInterval'] });
  let handler;
  const plugin = aisLiveProxy();
  t.after(async () => {
    plugin.closeBundle();
    for (const socket of sockets) socket.terminate();
    await new Promise((resolve) => upstream.close(resolve));
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  plugin.configureServer({
    middlewares: {
      use(_path, fn) {
        handler = fn;
      },
    },
  });
  const request = async (url) => {
    let body = '';
    const res = {
      statusCode: 0,
      setHeader() {},
      end(text) {
        body = text;
      },
    };
    await handler({ url, method: 'GET' }, res, () => {});
    return body;
  };
  // The first request opens the socket; the proxy subscribes on open.
  await request('/?maxRows=10');
  assert.deepEqual((await subscription).BoundingBoxes, [
    [
      [-90, -180],
      [90, 180],
    ],
  ]);
  // Just subscribed: the store cannot hold the retention window yet.
  assert.equal(
    JSON.parse(await request('/?maxRows=30')).countScope,
    'warming-up',
  );
  const { position: worldwidePosition } = feed({
    ingestAisStreamEnvelope: (envelope) =>
      ingestAisStreamEnvelope(envelope, true),
  });
  for (let index = 0; index < 3; index++) worldwidePosition(mmsiAt(index));
  worldwidePosition('974123456'); // A distress beacon is not a ship.
  const warm = JSON.parse(await request('/?maxRows=2'));
  assert.equal(warm.countScope, 'warming-up');
  assert.equal(warm.totalCount, 3);
  assert.equal(warm.truncated, true);
  assert.ok(Number.isFinite(warm.now));
  const warmSource = createVesselSource({
    fetchImpl: async () => Response.json(warm),
  });
  const warmSnapshot = await warmSource.getSnapshot();
  assert.equal(warmSnapshot.capped, true);
  assert.equal(warmSnapshot.totalCount, 3);
  now += AISSTREAM_STALE_MS;
  // 10 older vessels at Singapore, 20 newer ones in the North Sea.
  for (let index = 0; index < 30; index++) {
    now += 1;
    worldwidePosition(
      mmsiAt(index),
      index < 10 ? 1.29 : 53.4,
      index < 10 ? { longitude: 103.85 } : {},
    );
  }
  const whole = JSON.parse(await request('/?maxRows=30'));
  assert.equal(whole.rows.length, 30);
  assert.equal(whole.countScope, 'worldwide');
  assert.equal(whole.truncated, false);
  assert.equal(whole.totalCount, null);
  assert.equal(whole.totalCountAt, null);
  const body = await request('/?maxRows=10&lat=1.29&lon=103.85&radius_km=25');
  const cut = JSON.parse(body);
  assert.equal(cut.countScope, 'truncated');
  assert.equal(cut.totalCount, 30);
  assert.ok(Number.isFinite(cut.now));
  assert.equal(typeof cut.totalCountAt, 'string');
  const source = createVesselSource({
    now: () => cut.now,
    fetchImpl: async () => new Response(body, { status: 200 }),
  });
  const snapshot = await source.getSnapshot({
    area: { lat: 1.29, lon: 103.85, radiusKm: 25 },
    maxRows: 10,
  });
  assert.equal(snapshot.totalCountAt, Date.parse(cut.totalCountAt));
  assert.notEqual(snapshot.loadedCountArea, null);

  async function resubscribe(boxes) {
    plugin.closeBundle();
    if (boxes) process.env.AISSTREAM_BOUNDING_BOXES = JSON.stringify(boxes);
    else delete process.env.AISSTREAM_BOUNDING_BOXES;
    const connected = once(upstream, 'connection');
    const opening = JSON.parse(await request('/?maxRows=1'));
    const [socket] = await connected;
    await once(socket, 'message');
    assert.equal(opening.totalCount, null);
    assert.equal(opening.countScope, 'configured-region');
  }
  await resubscribe([
    [
      [0, 0],
      [10, 10],
    ],
  ]);
  now += 1;
  position(mmsiAt(30), 4.2);
  const regional = JSON.parse(await request('/?maxRows=1'));
  assert.equal(regional.rows[0].mmsi, mmsiAt(30));
  assert.equal(regional.countScope, 'configured-region');
  assert.equal(regional.truncated, true);
  assert.equal(regional.totalCount, null);
  assert.equal(regional.totalCountAt, null);

  await resubscribe();
  const mixed = JSON.parse(await request('/?maxRows=1'));
  assert.equal(mixed.countScope, 'warming-up');
  assert.equal(mixed.truncated, true);
  assert.equal(mixed.totalCount, null);
  assert.equal(mixed.totalCountAt, null);
});

test('aisCountScope certifies only the world box, heard for the retention window, uncut', () => {
  const heard = { worldwide: true, listeningMs: AISSTREAM_STALE_MS };
  assert.equal(aisCountScope({ ...heard, truncated: false }), 'worldwide');
  assert.equal(aisCountScope({ ...heard, truncated: true }), 'truncated');
  assert.equal(
    aisCountScope({
      ...heard,
      truncated: false,
      listeningMs: AISSTREAM_STALE_MS - 1,
    }),
    'warming-up',
  );
  assert.equal(
    aisCountScope({ ...heard, worldwide: false, truncated: false }),
    'configured-region',
  );
});
