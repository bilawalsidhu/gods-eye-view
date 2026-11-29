import test from 'node:test';
import assert from 'node:assert/strict';
import * as store from './ais-store.js';
import { aisLiveProxy } from './ais-live.js';

const { AISSTREAM_CACHE_MAX, AISSTREAM_STALE_MS } = store;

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
  const rows = () => target.aisStreamRows(AISSTREAM_CACHE_MAX);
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

test('a one-row request gives its row to a ship, not a beacon', (t) => {
  useClock(t);
  position(mmsiAt(1));
  now += 1000;
  position('974123457');
  assert.deepEqual(
    store.aisStreamRows(1).map((row) => row.mmsi),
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
    store.aisStreamRows(2).map((row) => row.mmsi),
    [mmsiAt(11), mmsiAt(10)],
  );
  assert.equal(store.aisStreamVesselCount().count, 2);
  assert.ok(noInternalFields());

  // No type, so this destination makes the row a platform.
  staticData(mmsiAt(11), { Destination: 'STEADY OBJECT' });
  assert.deepEqual(order(), [mmsiAt(10), mmsiAt(11)]);
  assert.deepEqual(
    store.aisStreamRows(1).map((row) => row.mmsi),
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
    own.aisStreamRows(AISSTREAM_CACHE_MAX).map((row) => row.mmsi),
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
    own.aisStreamRows(AISSTREAM_CACHE_MAX).map((row) => row.mmsi),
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

test('a full cache gives up a station before any ship', async (t) => {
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
    new Set(own.aisStreamRows(AISSTREAM_CACHE_MAX).map((row) => row.mmsi));
  for (let index = 0; index < AISSTREAM_CACHE_MAX - 1; index++) ship(index);
  station('002320001');
  assert.equal(own.aisStreamCacheStats().vessels, AISSTREAM_CACHE_MAX);
  // A new ship pushes the station out, not the ship heard longest ago.
  ship(AISSTREAM_CACHE_MAX - 1);
  let rows = kept();
  assert.equal(rows.has('002320001'), false);
  assert.ok(rows.has(mmsiAt(0)), 'the oldest ship stays');
  assert.equal(own.aisStreamCacheStats().stations, 0);
  // A station heard into a cache full of ships does not push one out.
  station('002320002');
  rows = kept();
  assert.equal(own.aisStreamCacheStats().vessels, AISSTREAM_CACHE_MAX);
  for (let index = 0; index < AISSTREAM_CACHE_MAX; index++)
    if (!rows.has(mmsiAt(index))) assert.fail(`ship ${mmsiAt(index)} evicted`);
});
