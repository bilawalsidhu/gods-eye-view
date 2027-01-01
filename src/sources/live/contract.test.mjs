import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFlightSource,
  createMilitarySource,
  createVesselSource,
  normalizeOpenSkyAircraft,
  normalizeReadsbAircraft,
  normalizeVesselObservation,
  openSkySnapshot,
  readsbSnapshot,
  readSnapshotTimeline,
  vesselSnapshot,
} from './index.js';
import { KNOT_MPS } from '../../data/units.js';

const now = 1800000000000;
const aircraft = [
  'AbC123',
  'TEST',
  'Example',
  now / 1000 - 15,
  now / 1000 - 2,
  -97,
  30,
  1000,
  false,
  100,
  250,
  -2,
  null,
  1040,
];
const response = (payload, headers = {}, status = 200) =>
  Response.json(payload, { headers, status });

test('civil observations retain identity, separate altitude datums and source epochs', () => {
  const snapshot = openSkySnapshot(
    { time: now / 1000 - 130, states: [aircraft] },
    { now, source: 'Test source', coverage: 'regional' },
  );
  const row = snapshot.records[0];
  assert.equal(row.id, 'abc123');
  assert.equal(row.baroAltitudeM, 1000);
  assert.equal(row.ellipsoidAltitudeM, 1040);
  assert.equal(row.positionTimeMs, now - 15000);
  assert.equal(row.contactTimeMs, now - 2000);
  assert.equal(snapshot.ageMs, 130000);
  assert.equal(snapshot.freshness, 'stale');
  assert.equal(snapshot.coverage, 'regional');
  const missing = openSkySnapshot(
    { states: [[...aircraft.slice(0, 3), null, null, ...aircraft.slice(5)]] },
    { now },
  );
  assert.equal(missing.observedAtMs, null);
  assert.equal(missing.freshness, 'unknown');
  assert.equal(missing.records[0].positionTimeMs, null);
});

test('mixed-invalid and duplicate admissions are explicitly incomplete; all-invalid rejects', () => {
  const invalid = [...aircraft];
  invalid[5] = 181;
  const partial = openSkySnapshot({ states: [aircraft, invalid, aircraft] });
  assert.equal(partial.records.length, 1);
  assert.equal(partial.complete, false);
  assert.equal(partial.rejectedCount, 2);
  assert.throws(() => openSkySnapshot({ states: [invalid] }), {
    code: 'malformed',
  });
  assert.throws(() => openSkySnapshot({}), { code: 'malformed' });
  assert.equal(openSkySnapshot({ states: [] }).complete, true);
});

test('position-less OpenSky rows are seen, not missing; malformed rows stay incomplete', () => {
  // OpenSky's spec allows null longitude/latitude; every live /states/all
  // carries such rows.
  const unpositioned = ['DEF456', ...aircraft.slice(1)];
  unpositioned[5] = null;
  unpositioned[6] = null;
  assert.equal(normalizeOpenSkyAircraft(aircraft)?.id, 'abc123');
  assert.equal(normalizeOpenSkyAircraft(unpositioned), null);
  const snapshot = openSkySnapshot({ states: [aircraft, unpositioned] });
  assert.equal(snapshot.records.length, 1);
  assert.equal(snapshot.complete, true);
  assert.deepEqual([...snapshot.retainIds], ['def456']);
  assert.equal(snapshot.rejectedCount, 1);
  const malformed = [...aircraft];
  malformed[5] = 181;
  const garbled = openSkySnapshot({
    states: [aircraft, unpositioned, malformed],
  });
  assert.equal(garbled.complete, false);
  assert.deepEqual([...garbled.retainIds], ['def456']);
  // No usable id, only half a position, a truncated row, or no row at all.
  for (const row of [
    [' ', ...unpositioned.slice(1)],
    Object.assign([...unpositioned], { 5: -97 }),
    ['DEF456'],
    null,
  ])
    assert.equal(openSkySnapshot({ states: [aircraft, row] }).complete, false);
  // Repeated position-less rows stay complete.
  const repeated = openSkySnapshot({
    states: [aircraft, unpositioned, unpositioned],
  });
  assert.equal(repeated.complete, true);
  // A feed with no positions at all still cannot prove absence.
  assert.throws(() => openSkySnapshot({ states: [unpositioned] }), {
    code: 'malformed',
  });
});

test('position-less readsb rows are seen, not missing; malformed rows stay incomplete', () => {
  // readsb omits lat/lon for a contact heard without a current position; a
  // live adsb.lol /v2/mil fetch had 82 such rows of 239.
  const positioned = { hex: 'ae638d', lat: 20.3, lon: -158.5, seen_pos: 0.2 };
  const heard = { hex: 'ADFAC3', type: 'mode_s', rr_lat: 19.9, seen: 24.2 };
  const lastPosition = {
    hex: '3b752d',
    lastPosition: { lat: 45.3, lon: 5.98, seen_pos: 61.56 },
  };
  const read = (ac) => readsbSnapshot({ ac }, { observedAtMs: null });
  const snapshot = read([positioned, heard, lastPosition]);
  assert.equal(snapshot.records.length, 1);
  assert.equal(snapshot.complete, true);
  assert.deepEqual([...snapshot.retainIds], ['adfac3', '3b752d']);
  assert.equal(snapshot.rejectedCount, 2);
  // No usable id, only half a position, an unreadable one, or no row at all.
  for (const row of [
    { ...heard, hex: ' ' },
    { ...heard, lat: 30 },
    { ...heard, lon: -97 },
    { ...heard, lat: 'x', lon: 'y' },
    null,
  ])
    assert.equal(read([positioned, heard, row]).complete, false);
  // A feed with no positions at all still cannot prove absence.
  assert.throws(() => read([heard]), { code: 'malformed' });
});

test('readsb units and position/contact ages are normalized once against the source epoch', () => {
  const row = normalizeReadsbAircraft(
    {
      hex: 'abc123',
      lat: '30',
      lon: '-97',
      alt_baro: 10000,
      alt_geom: 10100,
      gs: 120,
      baro_rate: -600,
      seen: 2,
      seen_pos: 12,
    },
    now,
  );
  assert.equal(row.baroAltitudeM, 3048);
  assert.equal(row.ellipsoidAltitudeM, 3078.48);
  assert.equal(row.speedMps, 120 * 0.514444);
  assert.equal(row.verticalRateMps, -600 * 0.00508);
  assert.equal(row.positionTimeMs, now - 12000);
  assert.equal(row.contactTimeMs, now - 2000);
  const ground = normalizeReadsbAircraft(
    { hex: 'abc123', lat: 30, lon: -97, alt_baro: 'ground' },
    null,
  );
  assert.equal(ground.onGround, true);
  assert.equal(ground.baroAltitudeM, null);
  assert.equal(ground.positionTimeMs, null);
  assert.equal(
    readsbSnapshot({ ac: [] }, { observedAtMs: null }).freshness,
    'unknown',
  );
});

test('a readsb aircraft with no track takes its true heading, never its magnetic one', () => {
  const course = (extra) =>
    normalizeReadsbAircraft(
      { hex: 'a4418c', lat: 37.6, lon: -122.38, alt_baro: 'ground', ...extra },
      now,
    ).courseDeg;
  assert.equal(
    course({ track: 56.25, true_heading: 40 }),
    56.25,
    'track first',
  );
  assert.equal(course({ true_heading: 185.62 }), 185.62, 'true heading');
  assert.equal(course({ mag_heading: 278.44 }), null, 'not magnetic');
  assert.equal(course({}), null, 'none');
});

test('readsb vertical rate falls back to the GNSS rate when no baro rate is sent', () => {
  // readsb reports the rate under geom_rate when the aircraft's source is
  // GNSS; 26 of 157 positioned rows in a live /v2/mil fetch had only that.
  const row = { hex: 'ae638d', lat: 20.3, lon: -158.5, geom_rate: -2432 };
  assert.equal(
    normalizeReadsbAircraft(row, now).verticalRateMps,
    -2432 * 0.00508,
  );
  assert.equal(
    normalizeReadsbAircraft({ ...row, baro_rate: -2400 }, now).verticalRateMps,
    -2400 * 0.00508,
  );
});

test('vessel identity, opaque reference and heading/course remain distinct, unknowns stay null', () => {
  const row = normalizeVesselObservation(
    {
      mmsi: '123456789',
      lat: 30,
      lon: -97,
      speed: 10,
      heading: 45,
      course: 60,
      last_position_epoch: now / 1000,
      extra: 'discard',
    },
    'opaque-reference',
  );
  assert.equal(row.id, '123456789');
  assert.equal(row.mmsi, '123456789');
  assert.equal(row.reference, 'opaque-reference');
  assert.equal(row.headingDeg, 45);
  assert.equal(row.courseDeg, 60);
  assert.equal(row.speedMps, 10 * KNOT_MPS);
  assert.equal(row.altitudeDatum, 'sea-surface');
  assert.equal(row.observedAtMs, now);
  assert.equal('extra' in row, false);
  // Only a source's own true marks a virtual aid to navigation.
  assert.equal(row.virtual, false);
  const base = { mmsi: '993672001', lat: 30, lon: -97 };
  assert.equal(
    normalizeVesselObservation({ ...base, virtual: true }).virtual,
    true,
  );
  for (const virtual of ['true', 1, false, null])
    assert.equal(
      normalizeVesselObservation({ ...base, virtual }).virtual,
      false,
    );
  assert.equal(
    normalizeVesselObservation({ mmsi: 'x', lat: null, lon: null }),
    null,
  );
});

test('construction is inert; adapters preserve routes, viewport query, cache epoch and history datum', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    if (url.startsWith('/api/flights?'))
      return response(
        { time: now / 1000, states: [aircraft] },
        {
          'x-flight-source': 'adsb.lol',
          'x-flight-coverage': '250 nm regional',
        },
      );
    if (url.startsWith('/api/flights/track'))
      return response({ path: [[now / 1000 - 30, 30, -97, 1000, 45, false]] });
    if (url === '/api/military')
      return response(
        { ac: [{ hex: 'abc123', lat: 30, lon: -97, seen_pos: 15 }] },
        { 'x-feed-age-ms': '60000', 'x-feed-cache': 'STALE' },
      );
    return response({
      timestamp: now / 1000 - 60,
      trace: [[10, 30, -97, 1000]],
    });
  };
  const civil = createFlightSource({ fetchImpl, now: () => now });
  const military = createMilitarySource({ fetchImpl, now: () => now });
  assert.equal(requests.length, 0);
  const signal = new AbortController().signal;
  const snapshot = await civil.getSnapshot(
    { latitude: 30.123456, longitude: -97 },
    { signal },
  );
  assert.equal(requests[0].url, '/api/flights?lat=30.1235&lon=-97.0000');
  assert.equal(requests[0].init.signal, signal);
  assert.equal(snapshot.source, 'adsb.lol');
  assert.equal(snapshot.coverage, '250 nm regional');
  assert.equal((await civil.getTrack('abc123')).records[0].baroAltitudeM, 1000);
  const mil = await military.getSnapshot();
  assert.equal(mil.observedAtMs, now - 60000);
  assert.equal(mil.records[0].positionTimeMs, now - 75000);
  assert.equal(mil.stale, true);
  assert.equal(military.getTrack, undefined);
  assert.ok(
    requests.every(({ url }) => !url.startsWith('/api/military/track')),
  );
});

test('cancellation after slow body parsing rejects even with a transport that ignores abort', async () => {
  let release;
  const controller = new AbortController();
  const source = createFlightSource({
    fetchImpl: async () => ({
      ok: true,
      json: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    }),
  });
  const pending = source.getSnapshot({}, { signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  release({ states: [aircraft] });
  await assert.rejects(pending, { name: 'AbortError' });
});

test('denials and outages never start another source and do not echo arbitrary response bodies', async () => {
  for (const status of [401, 403, 429, 502]) {
    let calls = 0;
    const source = createFlightSource({
      fetchImpl: async () => {
        calls++;
        return response({ error: 'sensitive upstream detail' }, {}, status);
      },
    });
    await assert.rejects(source.getSnapshot(), (error) => {
      assert.equal(error.status, status);
      assert.equal(error.message.includes('sensitive'), false);
      assert.ok(error.retryAfterMs >= 20000);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('AIS reports limited received coverage and keeps connection state separate from positions', async () => {
  const source = createVesselSource({
    origin: () => 'http://example.test',
    fetchImpl: async (url) => {
      if (url.includes('/track?'))
        return response({ samples: [{ lat: 30, lon: -97, t: now / 1000 }] });
      assert.equal(url, 'http://example.test/api/vessels?maxRows=500');
      return response({
        status: 'reconnecting',
        refreshing: true,
        rows: [
          {
            mmsi: '123456789',
            lat: 30,
            lon: -97,
            last_position_UTC: new Date(now).toISOString(),
          },
        ],
        newestPositionAt: new Date(now).toISOString(),
      });
    },
  });
  const snapshot = await source.getSnapshot({ maxRows: 500 });
  assert.equal(snapshot.complete, false);
  assert.equal(snapshot.stale, true);
  assert.equal(snapshot.observedAtMs, now);
  assert.equal(snapshot.transportStatus, 'reconnecting');
  assert.equal(
    (await source.getTrack('123456789')).records[0].observedAtMs,
    now,
  );
});

test('vessel count coverage respects the returned subscription over the requested area', async () => {
  const area = { lat: 30, lon: -97, radiusKm: 30 };
  let countScope;
  const source = createVesselSource({
    fetchImpl: async () => response({ countScope, status: 'live', rows: [] }),
  });
  for (const unknown of [
    undefined,
    'configured-region',
    'truncated',
    'requested-area',
    'unexpected',
  ]) {
    countScope = unknown;
    assert.equal(
      (await source.getSnapshot({ area })).loadedCountArea,
      undefined,
    );
  }
  countScope = 'worldwide';
  assert.equal((await source.getSnapshot({ area })).loadedCountArea, null);
});

test('a truncated vessel response is a capped snapshot, with its total when given', async () => {
  let body;
  const source = createVesselSource({
    fetchImpl: async () => response(body),
  });
  body = {
    countScope: 'truncated',
    totalCount: 215047,
    status: 'live',
    rows: [],
  };
  let snapshot = await source.getSnapshot();
  assert.equal(snapshot.capped, true);
  assert.equal(snapshot.totalCount, 215047);
  assert.equal(snapshot.totalCountWorldwide, true);
  body = { countScope: 'truncated', status: 'live', rows: [] };
  snapshot = await source.getSnapshot();
  assert.equal(snapshot.capped, true);
  assert.equal(snapshot.totalCount, null);
  for (const countScope of ['worldwide', 'warming-up', undefined]) {
    body = { countScope, totalCount: 215047, status: 'live', rows: [] };
    snapshot = await source.getSnapshot();
    assert.equal(snapshot.capped, false, String(countScope));
    assert.equal(snapshot.totalCount, null, String(countScope));
  }
});

test('an invalid optional vessel total leaves valid rows intact', async () => {
  const rows = [{ mmsi: '123456789', lat: 30, lon: -97 }];
  for (const totalCount of [{ toString: 1 }, [5], 1.5, 2 ** 53, 0, -1, '5']) {
    const source = createVesselSource({
      fetchImpl: async () => response({ rows, truncated: true, totalCount }),
    });
    const snapshot = await source.getSnapshot();
    assert.equal(snapshot.records.length, 1);
    assert.equal(snapshot.totalCount, null);
  }
});

test('vessel truncation is independent of coverage during warm-up', async () => {
  const body = { truncated: true, totalCount: 80000, status: 'live', rows: [] };
  const source = createVesselSource({ fetchImpl: async () => response(body) });
  for (const countScope of [
    'warming-up',
    'configured-region',
    'worldwide',
    undefined,
  ]) {
    body.countScope = countScope;
    const snapshot = await source.getSnapshot();
    assert.equal(snapshot.capped, true);
    assert.equal(snapshot.totalCount, 80000);
    assert.equal(snapshot.totalCountWorldwide, countScope === 'worldwide');
    assert.equal(snapshot.loadedCountArea, undefined);
  }
  body.countScope = 'truncated';
  body.truncated = false;
  assert.equal((await source.getSnapshot()).capped, false);
});

test('createVesselSource translates totalCountAt onto the browser clock when payload.now is present', async () => {
  const serverNow = Date.parse('2026-12-22T12:00:00Z');
  const browserNow = serverNow + 90 * 60_000;
  const totalCountAtMs = serverNow - 45_000;
  const totalCountAt = new Date(totalCountAtMs).toISOString();
  const baseBody = {
    rows: [],
    truncated: true,
    totalCount: 15_000,
    totalCountAt,
    countScope: 'truncated',
    status: 'live',
  };
  const skewed = createVesselSource({
    now: () => browserNow,
    fetchImpl: async () => response({ ...baseBody, now: serverNow }),
  });
  assert.equal(
    (await skewed.getSnapshot()).totalCountAt,
    totalCountAtMs + (browserNow - serverNow),
  );
  const uncalibrated = createVesselSource({
    now: () => browserNow,
    fetchImpl: async () => response(baseBody),
  });
  assert.equal((await uncalibrated.getSnapshot()).totalCountAt, totalCountAtMs);
});

for (const body of ['null', '<html></html>']) {
  test(`a successful ${body} vessel response is malformed`, async () => {
    const source = createVesselSource({
      fetchImpl: async () => new Response(body),
    });
    await assert.rejects(source.getSnapshot(), {
      name: 'LiveSourceError',
      code: 'malformed',
    });
  });
}

test('a malformed vessel row cannot prevent admission of valid positions', async () => {
  const source = createVesselSource({
    fetchImpl: async () =>
      response({
        status: 'live',
        rows: [null, { mmsi: '123456789', lat: 30, lon: -97 }],
      }),
  });
  const snapshot = await source.getSnapshot();
  assert.equal(snapshot.records.length, 1);
  assert.equal(snapshot.rejectedCount, 1);
  assert.equal(snapshot.complete, false);
});

test('out-of-range source epochs do not reach Date or globe time constructors', () => {
  const row = [...aircraft];
  row[3] = 1e100;
  row[4] = 1e100;
  const snapshot = openSkySnapshot({ time: 1e100, states: [row] });
  assert.equal(snapshot.observedAtMs, null);
  assert.equal(snapshot.records[0].positionTimeMs, null);
  assert.equal(snapshot.records[0].contactTimeMs, null);
});

test('classification identities include positionless aircraft without admitting them to rendering', async () => {
  const source = createMilitarySource({
    fetchImpl: async () =>
      response({
        ac: [
          { hex: ' ABC123 ' },
          { hex: 'abc123' },
          { hex: 'def456', lat: 30, lon: -97 },
        ],
      }),
  });
  assert.deepEqual(await source.getIdentities(), ['abc123', 'def456']);
  const snapshot = await source.getSnapshot();
  assert.deepEqual(
    snapshot.records.map((record) => record.id),
    ['def456'],
  );
  assert.equal(snapshot.complete, true);
  assert.deepEqual([...snapshot.retainIds], ['abc123']);
});

test('identity lookup validates its response and honors body-parse cancellation', async () => {
  const malformed = createMilitarySource({
    fetchImpl: async () => response({ ac: [{}] }),
  });
  await assert.rejects(malformed.getIdentities(), /Malformed/);
  const abort = new AbortController();
  const source = createMilitarySource({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      async json() {
        abort.abort();
        return { ac: [{ hex: 'abc123' }] };
      },
    }),
  });
  await assert.rejects(source.getIdentities({}, { signal: abort.signal }), {
    name: 'AbortError',
  });
});

test('squawks are validated and omitted OpenSky status differs from an explicit ADS-B clear', () => {
  const squawking = [...aircraft, '7700'];
  const civil = openSkySnapshot({ states: [squawking] }, { now }).records[0];
  assert.equal(civil.squawk, '7700');
  assert.equal(civil.emergency, undefined);
  assert.equal(openSkySnapshot({ states: [aircraft] }).records[0].squawk, null);
  const mil = normalizeReadsbAircraft(
    { hex: 'abc123', lat: 30, lon: -97, squawk: '7600', emergency: 'NORDO' },
    now,
  );
  assert.equal(mil.squawk, '7600');
  assert.equal(mil.emergency, 'nordo');
  const quiet = normalizeReadsbAircraft(
    { hex: 'abc123', lat: 30, lon: -97 },
    now,
  );
  assert.equal(quiet.squawk, null);
  assert.equal(quiet.emergency, null);
});

test('a photo enrichment asks Planespotters directly and returns the checked photo', async () => {
  const requests = [];
  const source = createFlightSource({
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return response({
        photos: [
          {
            thumbnail_large: {
              src: 'https://t.plnspttrs.net/33043/1745410_822dfe330c_280.jpg',
              size: { width: 420, height: 280 },
            },
            link: 'https://www.planespotters.net/photo/1745410/x?utm_source=api',
            photographer: 'Jan Seler',
          },
        ],
      });
    },
  });
  const signal = new AbortController().signal;
  const photo = await source.getEnrichment(
    { kind: 'photo', id: 'a0f1bb' },
    { signal },
  );
  assert.equal(
    requests[0].url,
    'https://api.planespotters.net/pub/photos/hex/a0f1bb',
  );
  assert.ok(requests[0].init.signal, 'the request is cancellable');
  assert.equal(requests[0].init.credentials, 'omit');
  assert.deepEqual(photo, {
    found: true,
    src: 'https://t.plnspttrs.net/33043/1745410_822dfe330c_280.jpg',
    width: 420,
    height: 280,
    photographer: 'Jan Seler',
    link: 'https://www.planespotters.net/photo/1745410/x?utm_source=api',
  });
});

test('a photo enrichment reads an empty answer as no photo and refuses a bad hex', async () => {
  let calls = 0;
  const source = createFlightSource({
    fetchImpl: async (_url, _init) => {
      calls++;
      return response({ photos: [] });
    },
  });
  assert.deepEqual(
    await source.getEnrichment({ kind: 'photo', id: 'a0f1bb' }),
    { found: false },
  );
  await assert.rejects(source.getEnrichment({ kind: 'photo', id: '../x' }), {
    code: 'unsupported',
  });
  assert.equal(calls, 1);
});

test('a photo enrichment outage rejects without echoing the body', async () => {
  for (const status of [403, 429, 502]) {
    const source = createFlightSource({
      fetchImpl: async () => response({ error: 'sensitive' }, {}, status),
    });
    await assert.rejects(
      source.getEnrichment({ kind: 'photo', id: 'a0f1bb' }),
      (error) => {
        assert.equal(error.status, status);
        assert.equal(error.message.includes('sensitive'), false);
        return true;
      },
    );
  }
});

test('a source declares a timeline only with a coverage reader and a positive step', () => {
  assert.equal(readSnapshotTimeline(null), null);
  assert.equal(readSnapshotTimeline({ getSnapshot() {} }), null);
  assert.equal(readSnapshotTimeline({ timeline: { stepMs: 10_000 } }), null);
  assert.equal(
    readSnapshotTimeline({ timeline: { coverage: () => null, stepMs: 0 } }),
    null,
  );
  assert.equal(
    readSnapshotTimeline({
      timeline: { coverage: () => null, stepMs: 10_000, subscribe: 'no' },
    }),
    null,
  );
  const span = { start: 1000, end: 5000 };
  const plain = readSnapshotTimeline({
    timeline: { coverage: () => span, stepMs: 10_000 },
  });
  assert.equal(plain.stepMs, 10_000);
  assert.deepEqual(plain.coverage(), span);
  assert.equal(plain.subscribe, null);
  const listeners = [];
  const told = readSnapshotTimeline({
    timeline: {
      coverage: () => null,
      stepMs: 5_000,
      subscribe(listener) {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      },
    },
  });
  const stop = told.subscribe(() => {});
  assert.equal(listeners.length, 1);
  stop();
  assert.equal(listeners.length, 0);
});

test('vessel snapshots key rows by the id idFor gives; the MMSI is an attribute', () => {
  const at = { lat: 30, lon: -97 };
  const rows = [
    { uuid: 'hull-a', mmsi: '123456789', ...at },
    { uuid: 'hull-b', mmsi: '123456789', ...at },
    { uuid: 'hull-c', mmsi: 'not-an-mmsi', ...at },
    { uuid: 'hull-a', mmsi: '123456789', ...at },
  ];
  const keyed = vesselSnapshot(
    { rows },
    { idFor: (row) => row.uuid || row.mmsi },
  );
  assert.deepEqual(
    keyed.records.map(({ id, mmsi, reference }) => [id, mmsi, reference]),
    [
      ['hull-a', '123456789', 'hull-a'],
      ['hull-b', '123456789', 'hull-b'],
      ['hull-c', '', 'hull-c'],
    ],
  );
  assert.equal(keyed.rejectedCount, 1, 'a repeated id is one vessel');

  // AISStream rows have only MMSIs: one MMSI is one vessel, as before.
  const ais = vesselSnapshot({ rows });
  assert.deepEqual(
    ais.records.map(({ id, mmsi, reference }) => [id, mmsi, reference]),
    [
      ['123456789', '123456789', '123456789'],
      ['not-an-mmsi', '', 'not-an-mmsi'],
    ],
  );
  const referenced = vesselSnapshot(
    { rows: rows.slice(0, 1) },
    { idFor: (row) => row.uuid, referenceFor: (row) => `track:${row.uuid}` },
  );
  assert.equal(referenced.records[0].reference, 'track:hull-a');
});

test('a vessel with no name is not named by its id; a ten-digit MMSI is an MMSI', () => {
  const at = { lat: 30, lon: -97 };
  const [unnamed, longMmsi, named] = vesselSnapshot(
    {
      rows: [
        { uuid: 'f00dcafe-0000-0000-0000-000000000001', ...at },
        { uuid: 'hull-x', mmsi: '1234567890', ...at },
        { uuid: 'hull-y', mmsi: '244123456', name: 'EVER GIVEN', ...at },
      ],
    },
    { idFor: (row) => row.uuid },
  ).records;
  assert.equal(unnamed.name, '');
  assert.equal(unnamed.mmsi, '');
  assert.deepEqual(
    [longMmsi.mmsi, longMmsi.name],
    ['1234567890', '1234567890'],
  );
  assert.equal(named.name, 'EVER GIVEN');
});

test('aircraft a feed names as estimated are marked estimated, and only those', () => {
  const row = (id) => [id, 'TEST1', 'US', 1, 1, -77, 39, 1000, false, 100, 90];
  const vectors = openSkySnapshot({
    time: 1,
    states: [row('abc123'), row('def456')],
    estimatedByIcao: ['ABC123', 'zzz999'],
  }).records;
  assert.equal(vectors[0].estimated, true);
  assert.equal('estimated' in vectors[1], false);
  assert.equal(
    'estimated' in openSkySnapshot({ states: [row('abc123')] }).records[0],
    false,
  );
  const rows = readsbSnapshot(
    {
      ac: [
        { hex: 'abc123', lat: 39, lon: -77, estimated: true },
        { hex: 'def456', lat: 39, lon: -77 },
      ],
    },
    { observedAtMs: null },
  ).records;
  assert.equal(rows[0].estimated, true);
  assert.equal('estimated' in rows[1], false);
});

test('a type sent alongside the state vectors becomes the record type code', () => {
  const row = (id) => [id, 'TEST1', 'US', 1, 1, -77, 39, 1000, false, 100, 90];
  const snapshot = openSkySnapshot({
    time: 1,
    states: [row('abc123'), row('def456')],
    typeByIcao: { abc123: ' ec45 ', zzz999: 'B738' },
  });
  assert.equal(snapshot.records[0].typeCode, 'EC45');
  assert.equal(snapshot.records[1].typeCode, null);
  assert.equal(
    openSkySnapshot({ states: [row('abc123')] }).records[0].typeCode,
    null,
  );
});

test('a feed ground transmitter reaches the observation in both shapes', () => {
  const vector = (id) => [
    id,
    'TXLU03',
    null,
    now / 1000,
    now / 1000,
    11.78,
    48.35,
    null,
    true,
  ];
  const snapshot = openSkySnapshot(
    {
      time: now / 1000,
      states: [vector('342351'), vector('3c41c2')],
      transmitterByIcao: ['342351'],
    },
    { now },
  );
  const byId = new Map(snapshot.records.map((row) => [row.id, row]));
  assert.equal(byId.get('342351').transmitter, true);
  assert.equal(Object.hasOwn(byId.get('3c41c2'), 'transmitter'), false);
  const row = {
    hex: '342351',
    lat: 48.35,
    lon: 11.78,
    alt_baro: 'ground',
    category: 'C0',
    type: 'adsb_icao_nt',
  };
  assert.equal(normalizeReadsbAircraft(row, now).transmitter, true);
  assert.equal(
    Object.hasOwn(
      normalizeReadsbAircraft({ ...row, type: 'adsb_icao' }, now),
      'transmitter',
    ),
    false,
  );
});

test('a transport failure keeps the generic wording unless the transport explained it', async () => {
  const failing = (error) =>
    createFlightSource({
      fetchImpl: async () => {
        throw error;
      },
    });
  const at = { latitude: 30, longitude: -97 };
  await assert.rejects(
    failing(new TypeError('fetch failed')).getSnapshot(at),
    (error) =>
      error.name === 'LiveSourceError' && /network error$/.test(error.message),
  );
  // The MCP server's fetch names the host it could not reach as a ToolError.
  const explained = Object.assign(new Error('Could not reach example.test'), {
    name: 'ToolError',
  });
  await assert.rejects(failing(explained).getSnapshot(at), (error) => {
    assert.equal(error, explained);
    return true;
  });
});
