import test from 'node:test';
import assert from 'node:assert/strict';
import { createCivilFlightLayer } from './index.js';
import { createFlightState } from './state.js';
import { createEnrichment } from './enrichment.js';
import { createTracking } from './tracking.js';
import { fakeInput } from '../../input/testDoubles.mjs';
import * as picking from '../../data/pickRegistry.js';
import { LiveSourceError } from '../../sources/live/contract.js';
import { ENRICH_DISPATCH_GAP_MS, ENRICH_MAX_INFLIGHT } from './policy.js';
import { turns } from '../../testSupport/until.mjs';
import { setFlightLevelRule } from '../../data/flightLevelRule.js';

function services() {
  const names = [
    'picking',
    'sprites',
    'trails',
    'aircraftPresentation',
    'camera',
    'militaryRegistry',
    'labels',
    'groundFloor',
    'meshFloor',
    'geoid',
    'focus',
    'readout',
    'context',
    'render',
    'recession',
  ];
  return {
    ...Object.fromEntries(names.map((name) => [name, {}])),
    groundSnap: { createGroundSnap: () => ({ clear() {} }) },
  };
}

/** The services enrichment reads: which hexes are military or a TR-3B. */
function enrichServices({ military = [], tr3b = [] } = {}) {
  return {
    militaryRegistry: { isMilitaryIcao: (id) => military.includes(id) },
    aircraftPresentation: { isTr3b: (id) => tr3b.includes(id) },
  };
}

test('constructing independent flight layers performs no source request and isolates selection', () => {
  let requests = 0;
  const source = {
    label: 'Fixture aircraft',
    getSnapshot() {
      requests++;
    },
  };
  const first = createCivilFlightLayer({ source, services: services() });
  const second = createCivilFlightLayer({ source, services: services() });
  first.testing._armFlightTrackingRestoreForTest('abc123');
  assert.equal(first.testing._pendingFlightTrackingRestoreForTest(), 'abc123');
  assert.equal(second.testing._pendingFlightTrackingRestoreForTest(), null);
  first.testing._setFlightTrackingRefreshOutcomeForTest({ ids: ['abc123'] });
  assert.notEqual(first.testing, second.testing);
  assert.equal(first.getStats().source, 'Fixture aircraft');
  assert.equal(requests, 0);
});

test('a layer without a source fails before touching the viewer', () => {
  const layer = createCivilFlightLayer({ services: services() });
  assert.throws(() => layer.init({}), /snapshot source/);
});

test('flight state owns distinct mutable records, scratch objects and floor samplers', () => {
  const first = createFlightState({ services: services() });
  const second = createFlightState({ services: services() });
  for (const key of [
    'records',
    'feed',
    '_grounded',
    '_floorPinned',
    '_positionHistory',
    '_displayFloorState',
    '_groundSnap',
    '_scratchNearbyPos',
    '_models',
    'lifetime',
  ]) {
    assert.notEqual(first[key], second[key], key);
  }
  assert.notEqual(first.records.data, second.records.data);
  assert.notEqual(first.records.missingPolls, second.records.missingPolls);
  assert.notEqual(first.records.geoidNCache, second.records.geoidNCache);
  assert.notEqual(
    first.feed._activeUpdateControllers,
    second.feed._activeUpdateControllers,
  );
});

test('aborted enrichment cannot write into a later lifecycle or decrement its active count', async (t) => {
  const pending = [];
  const { flightState, enrichment, queries, settle, advance } = enrichmentClock(
    t,
    () => new Promise((resolve) => pending.push(resolve)),
  );
  let writes = 0;
  enrichment._enqueueEnrich(
    'test',
    { kind: 'type', id: 'abc123' },
    () => writes++,
  );
  await settle();
  assert.deepEqual(queries, ['abc123']);
  flightState.lifetime.abort();
  flightState.lifetime = new AbortController();
  flightState._enrich.reset();
  pending[0]({ found: true });
  await settle();
  assert.equal(writes, 0);
  for (let i = 0; i <= ENRICH_MAX_INFLIGHT; i += 1) {
    advance(1_000);
    enrichment._enqueueEnrich(`next${i}`, { id: `next${i}` }, () => {});
    await settle();
  }
  assert.equal(
    queries.length,
    1 + ENRICH_MAX_INFLIGHT,
    'the later lifecycle has all its slots, no more',
  );
  flightState.lifetime.abort();
});

test('a synchronous enrichment failure stays bounded and releases its slot', async (t) => {
  const { flightState, enrichment, queries, settle, advance } = enrichmentClock(
    t,
    () => {
      throw new Error('fixture failure');
    },
  );
  for (let i = 0; i <= ENRICH_MAX_INFLIGHT; i += 1) {
    assert.doesNotThrow(() =>
      enrichment._enqueueEnrich(`k${i}`, { id: `k${i}` }, () => assert.fail()),
    );
    await settle();
    advance(1_000);
  }
  assert.equal(
    queries.length,
    ENRICH_MAX_INFLIGHT + 1,
    'every failure released its slot',
  );
  flightState.lifetime.abort();
});

test('voice context reads a track that rounds to north as 0°, not 360°', () => {
  const tracking = createTracking({
    flightState: {
      feed: { _lastSource: 'Fixture aircraft' },
      records: { data: new Map() },
    },
    services: services(),
    parts: {
      queries: {
        _describeFlight: () => ({ track: 359.6, altitudeM: 9000 }),
        _contactLabel: () => 'AAL1',
      },
    },
    layer: {},
  });
  assert.equal(
    tracking._contextSubjectMetadata('abc123').properties.heading,
    '0°',
  );
});

test('a flight that never reported an altitude reads as unknown, not FL328', () => {
  const tracking = createTracking({
    flightState: {
      feed: { _lastSource: 'Fixture aircraft', _backoff: 0 },
      records: {
        data: new Map([['abc123', { altitude: null, velocity: 120 }]]),
        missingPolls: new Map(),
      },
    },
    services: {
      ...services(),
      aircraftPresentation: { isTr3b: () => false },
    },
    parts: {
      queries: {
        _describeFlight: () => ({ altitudeM: null, onGround: false }),
        _contactLabel: () => 'AAL1',
      },
      motion: { _signalLost: () => null },
    },
    layer: {},
  });
  assert.equal(
    tracking._trackedLabelText('abc123'),
    'AAL1 · Alt unknown · 233 kts',
  );
  assert.equal(
    tracking._contextSubjectMetadata('abc123').properties.altitude,
    'Alt unknown',
  );
});

test('a followed flight shows a flight level only for a pressure altitude', (t) => {
  const tracking = createTracking({
    flightState: {
      feed: { _lastSource: 'Fixture aircraft', _backoff: 0 },
      records: {
        data: new Map([['abc123', { altitude: 11_064.24, velocity: 120 }]]),
        missingPolls: new Map(),
      },
    },
    services: {
      ...services(),
      aircraftPresentation: { isTr3b: () => false },
    },
    parts: {
      queries: {
        _describeFlight: () => ({ altitudeM: 11_064.24, onGround: false }),
        _contactLabel: () => 'AAL1',
      },
      motion: { _signalLost: () => null },
    },
    layer: {},
  });
  t.after(() => setFlightLevelRule(null));
  assert.equal(tracking._trackedLabelText('abc123'), 'AAL1 · FL363 · 233 kts');
  setFlightLevelRule(() => false);
  assert.equal(
    tracking._trackedLabelText('abc123'),
    'AAL1 · 36300 ft · 233 kts',
  );
});

test('a flight layer without an icon set declines contact refreshes', () => {
  // Before init and after destroy there are no icon rows: a TR-3B refresh
  // reports that the layer owns no such contact instead of throwing.
  const layer = createCivilFlightLayer({
    source: { label: 'Fixture aircraft', getSnapshot() {} },
    services: {
      ...services(),
      aircraftPresentation: { isTr3b: () => true, tr3bConvertedIds: () => [] },
    },
  });
  assert.equal(layer.refreshTr3b('abc123'), false);
  assert.equal(layer.trackById('abc123'), false);
});

test('the tracked trail head is drawn each frame while tracked and stops with the trail', async () => {
  const Cesium = await import('cesium');
  const { bindFakeDraw } = await import('../../testSupport/fakeDrawPort.mjs');
  const trails = await import('../../data/trailRenderer.js');
  const listeners = new Set();
  const frame = {
    on(phase, cb) {
      const entry = { phase, cb };
      listeners.add(entry);
      return () => listeners.delete(entry);
    },
  };
  const tick = () => {
    for (const { phase, cb } of [...listeners]) if (phase === 'preRender') cb();
  };
  const viewer = { isDestroyed: () => false };
  const { draw, unbind } = bindFakeDraw(viewer, { frame });
  const at = (lon) => Cesium.Cartesian3.fromDegrees(lon, 0, 1000);
  // Three reports ten seconds apart, ten minutes ago.
  const reportAt = (i) => {
    const epochMs = Date.now() - 600_000 + i * 10_000;
    return { epochMs, time: Cesium.JulianDate.fromDate(new Date(epochMs)) };
  };
  let headLon = 0.03;
  const flightState = {
    now: Date.now,
    _viewer: viewer,
    _trackedIcao: 'abc123',
    _trail: null,
    _trailFixes: [],
    _trailBackfillToken: 0,
    _trailHeadOff: null,
    _cockpitContactMode: false,
    _positionHistory: new Map([
      [
        'abc123',
        [0, 0.01, 0.02].map((lon, i) => ({
          ...reportAt(i),
          position: at(lon),
        })),
      ],
    ]),
    _scratchWarmupTime: new Cesium.JulianDate(),
    _scratchTrailHead: new Cesium.Cartesian3(),
    feed: { _source: {} },
    records: { data: new Map() },
    lifetime: new AbortController(),
  };
  const supplied = services();
  supplied.trails = trails;
  const tracking = createTracking({
    flightState,
    services: supplied,
    parts: {
      motion: {
        _isTrackWarmingUp: () => false,
        _trackedTrailCached: () => at(headLon),
        _trackedDisplayPosition: () => null,
        _trackedModelCenterWorld: () => null,
        _trackedModelEnvelopeM: () => 0,
      },
    },
    layer: {},
  });
  try {
    tracking._startTrail('abc123');
    assert.equal(listeners.size, 1, 'one frame listener');
    tick();
    const set = draw.find('trail:');
    const head = () => set.items.get(`${[...set.items.keys()][0]}:head`);
    assert.ok(
      Cesium.Cartesian3.equals(
        new Cesium.Cartesian3(...Object.values(head().positions[1])),
        at(0.03),
      ),
    );
    headLon = 0.04;
    tick();
    assert.ok(
      Cesium.Cartesian3.equalsEpsilon(
        new Cesium.Cartesian3(...Object.values(head().positions[1])),
        at(0.04),
        1e-6,
      ),
    );
    // Tracked again: still one listener.
    tracking._clearTrail();
    assert.equal(listeners.size, 0, 'cleared with the trail');
    tracking._startTrail('abc123');
    assert.equal(listeners.size, 1);
    tracking._destroyTrail();
    assert.equal(listeners.size, 0, 'gone with the trail');
  } finally {
    unbind();
  }
});

test('the tracked plane’s photo is asked once per hex and lands on its record', async () => {
  const queries = [];
  const answer = {
    found: true,
    src: 'https://t.plnspttrs.net/33043/1745410_822dfe330c_280.jpg',
    width: 420,
    height: 280,
    photographer: 'Jan Seler',
    link: 'https://www.planespotters.net/photo/1745410/x?utm_source=api',
  };
  const flightState = createFlightState({
    services: services(),
    source: {
      async getEnrichment(query) {
        queries.push(query);
        return answer;
      },
    },
  });
  const enrichment = createEnrichment({
    flightState,
    services: enrichServices(),
    parts: {},
  });
  flightState.records.data.set('a0f1bb', { callsign: 'AAL1' });
  flightState._trackedIcao = 'a0f1bb';
  flightState._trackedEntity = {};
  enrichment._requestPhotoEnrichment('A0F1BB');
  enrichment._requestPhotoEnrichment('a0f1bb');
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(queries, [{ kind: 'photo', id: 'a0f1bb' }]);
  assert.deepEqual(flightState.records.data.get('a0f1bb').photo, {
    src: answer.src,
    width: 420,
    height: 280,
    photographer: 'Jan Seler',
    link: answer.link,
  });
  enrichment._requestPhotoEnrichment('not-hex');
  assert.equal(queries.length, 1);
  flightState.lifetime.abort();
});

test('a military aircraft or a converted TR-3B is never looked up for a photo', async () => {
  const queries = [];
  const flightState = createFlightState({
    services: services(),
    source: {
      async getEnrichment(query) {
        queries.push(query);
        return { found: false };
      },
    },
  });
  const enrichment = createEnrichment({
    flightState,
    services: enrichServices({ military: ['ae1234'], tr3b: ['a0f1bb'] }),
    parts: {},
  });
  for (const id of ['ae1234', 'a0f1bb']) {
    flightState.records.data.set(id, {});
    enrichment._requestPhotoEnrichment(id);
  }
  enrichment._requestPhotoEnrichment('AE1234');
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(queries, []);
  for (const id of ['ae1234', 'a0f1bb'])
    assert.equal(flightState._enrich.held(`p:${id}`), false);
  flightState.lifetime.abort();
});

test('a failed photo lookup reads missing, and a lookup the layer dropped is not left pending', async () => {
  let answer = () => new Promise(() => {});
  const flightState = createFlightState({
    services: services(),
    source: { getEnrichment: (query) => answer(query) },
  });
  const enrichment = createEnrichment({
    flightState,
    services: enrichServices(),
    parts: {},
  });
  enrichment._requestPhotoEnrichment('a0f1bb');
  assert.equal(enrichment._aircraftPhotoStatus('a0f1bb'), 'pending');
  // The layer stops: its queue forgets the lookup.
  flightState.lifetime.abort();
  flightState.lifetime = new AbortController();
  flightState._enrich.reset();
  assert.equal(enrichment._aircraftPhotoStatus('a0f1bb'), 'missing');
  answer = async () => {
    throw new Error('outage');
  };
  enrichment._requestPhotoEnrichment('a0f1bb');
  assert.equal(enrichment._aircraftPhotoStatus('a0f1bb'), 'pending');
  await new Promise((done) => setImmediate(done));
  assert.equal(enrichment._aircraftPhotoStatus('a0f1bb'), 'missing');
  flightState.lifetime.abort();
});

test('a photo answer in the upstream shape or a server’s cached shape lands checked', async (t) => {
  // A hand-driven clock: each lookup is asked a whole drip gap after the last.
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const SRC = 'https://t.plnspttrs.net/33043/1745410_822dfe330c_280.jpg';
  const LINK = 'https://www.planespotters.net/photo/1745410/x?utm_source=api';
  const answers = {
    a0f1bb: {
      photos: [
        {
          thumbnail_large: { src: SRC, size: { width: 420, height: 280 } },
          link: LINK,
          photographer: 'Jan Seler',
        },
      ],
    },
    abc123: {
      found: true,
      thumbnail: { src: SRC, width: 420, height: 280 },
      photographer: 'Jan Seler',
      link: LINK,
    },
    def456: {
      found: true,
      thumbnail: { src: 'https://evil.example/a.jpg', width: 1, height: 1 },
      photographer: 'Jan Seler',
      link: LINK,
    },
    fed789: { photos: [] },
  };
  const flightState = createFlightState({
    services: services(),
    source: { getEnrichment: async ({ id }) => answers[id] },
  });
  const enrichment = createEnrichment({
    flightState,
    services: enrichServices(),
    parts: {},
  });
  const ids = Object.keys(answers);
  for (const id of ids) flightState.records.data.set(id, {});
  for (const id of ids) {
    now += ENRICH_DISPATCH_GAP_MS;
    enrichment._requestPhotoEnrichment(id);
    await turns();
  }
  const photo = {
    src: SRC,
    width: 420,
    height: 280,
    photographer: 'Jan Seler',
    link: LINK,
  };
  assert.deepEqual(flightState.records.data.get('a0f1bb').photo, photo);
  assert.deepEqual(flightState.records.data.get('abc123').photo, photo);
  assert.equal(flightState.records.data.get('def456').photo, undefined);
  assert.equal(flightState.records.data.get('fed789').photo, undefined);
  flightState.lifetime.abort();
});

/** An enrichment queue over `answer(query)` with a hand-driven clock. */
function enrichmentClock(t, answer) {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const queries = [];
  const flightState = createFlightState({
    services: services(),
    source: {
      getEnrichment(query) {
        queries.push(query.id);
        return answer(query);
      },
    },
  });
  const enrichment = createEnrichment({
    flightState,
    services: enrichServices(),
    parts: { tracking: { _updateTrackedLabelModel() {} } },
  });
  const settle = () => new Promise((done) => setImmediate(done));
  const advance = (ms) => {
    now += ms;
  };
  return { flightState, enrichment, queries, settle, advance };
}

test('a failed lookup is asked again only after its cool-down', async (t) => {
  let fail = true;
  const { flightState, enrichment, queries, settle, advance } = enrichmentClock(
    t,
    async () => {
      if (fail) throw new Error('503');
      return { found: true, typeCode: 'A321' };
    },
  );
  flightState.records.data.set('a0f1bb', {});
  enrichment._requestTypeEnrichment('a0f1bb');
  await settle();
  assert.deepEqual(queries, ['a0f1bb']);
  advance(59_000);
  enrichment._requestTypeEnrichment('a0f1bb');
  await settle();
  assert.deepEqual(queries, ['a0f1bb'], 'not within the cool-down');
  fail = false;
  advance(1_000);
  enrichment._requestTypeEnrichment('a0f1bb');
  await settle();
  assert.deepEqual(queries, ['a0f1bb', 'a0f1bb'], 'asked again after it');
  assert.equal(flightState.records.data.get('a0f1bb').typeCode, 'A321');
  advance(120_000);
  enrichment._requestTypeEnrichment('a0f1bb');
  await settle();
  assert.equal(queries.length, 2, 'an answer is final');
  flightState.lifetime.abort();
});

test('a synchronous source failure cools down like a rejected one', async (t) => {
  const { flightState, enrichment, queries, settle, advance } = enrichmentClock(
    t,
    () => {
      throw new Error('boom');
    },
  );
  enrichment._requestPhotoEnrichment('a0f1bb');
  await settle();
  advance(60_000);
  enrichment._requestPhotoEnrichment('a0f1bb');
  await settle();
  assert.deepEqual(queries, ['a0f1bb', 'a0f1bb']);
  flightState.lifetime.abort();
});

test('a "not found" answer is never asked again', async (t) => {
  const { flightState, enrichment, queries, settle, advance } = enrichmentClock(
    t,
    async ({ kind }) => (kind === 'photo' ? { photos: [] } : { found: false }),
  );
  enrichment._requestTypeEnrichment('a0f1bb');
  await settle();
  advance(1_000); // past the dispatch drip
  enrichment._requestPhotoEnrichment('a0f1bb');
  await settle();
  assert.equal(queries.length, 2);
  advance(3_600_000);
  enrichment._requestTypeEnrichment('a0f1bb');
  enrichment._requestPhotoEnrichment('a0f1bb');
  await settle();
  assert.equal(queries.length, 2);
  flightState.lifetime.abort();
});

test('a lookup cut off by the layer’s teardown schedules no retry', async (t) => {
  let release;
  const { flightState, enrichment, settle, advance } = enrichmentClock(
    t,
    (query) =>
      new Promise((_resolve, reject) => {
        release = () => reject(new DOMException('aborted', 'AbortError'));
      }),
  );
  enrichment._requestTypeEnrichment('a0f1bb');
  await settle();
  flightState.lifetime.abort();
  release();
  await settle();
  advance(60_000);
  assert.equal(
    flightState._enrich.held('t:a0f1bb'),
    true,
    'no cool-down was scheduled: the key stays held',
  );
});

test('a permanent refusal is final; a timeout, rate limit, outage or authorization refusal cools down', async (t) => {
  const errors = {
    aaaaa1: new LiveSourceError('denied', 'adsbdb HTTP 404', { status: 404 }),
    aaaaa2: new LiveSourceError('unsupported', 'Enrichment unavailable'),
    aaaaa3: new LiveSourceError('limited', 'adsbdb rate limited', {
      status: 429,
    }),
    aaaaa4: new LiveSourceError('unavailable', 'adsbdb HTTP 503', {
      status: 503,
    }),
    aaaaa5: new LiveSourceError('unavailable', 'adsbdb HTTP 408', {
      status: 408,
    }),
    aaaaa6: new Error('network'),
    aaaaa7: new LiveSourceError('denied', 'Unauthorized', { status: 401 }),
    aaaaa8: new LiveSourceError('denied', 'Forbidden', { status: 403 }),
  };
  const { flightState, enrichment, queries, settle, advance } = enrichmentClock(
    t,
    async ({ id }) => {
      throw errors[id];
    },
  );
  const ids = Object.keys(errors);
  for (const id of ids) {
    enrichment._requestTypeEnrichment(id);
    await settle();
    advance(1_000); // past the dispatch drip
  }
  assert.deepEqual(queries, ids);
  advance(60_000);
  for (const id of ids) {
    enrichment._requestTypeEnrichment(id);
    await settle();
    advance(1_000);
  }
  assert.deepEqual(
    queries.slice(ids.length),
    ['aaaaa3', 'aaaaa4', 'aaaaa5', 'aaaaa6', 'aaaaa7', 'aaaaa8'],
    'a 404 and an unsupported lookup are never asked again',
  );
  flightState.lifetime.abort();
});

test('an aircraft waiting for its type is looked up next once its card asks', async (t) => {
  const { flightState, enrichment, queries, settle, advance } = enrichmentClock(
    t,
    async () => ({ found: false }),
  );
  for (const id of ['aaaaa1', 'aaaaa2', 'aaaaa3', 'aaaaa4'])
    enrichment._requestTypeEnrichment(id);
  enrichment._requestTypeEnrichment('aaaaa3', true);
  for (const id of ['bbbbb1', 'bbbbb2', 'bbbbb3', 'bbbbb4']) {
    await settle();
    advance(ENRICH_DISPATCH_GAP_MS);
    enrichment._requestTypeEnrichment(id);
  }
  await settle();
  assert.deepEqual(queries, ['aaaaa1', 'aaaaa3', 'aaaaa2', 'aaaaa4', 'bbbbb1']);
  flightState.lifetime.abort();
});

test('a route lookup is pending until it answers with a route, without one, or fails', async (t) => {
  const answers = {
    UAL1: {
      found: true,
      origin: { code: 'SFO' },
      destination: { code: 'LHR' },
    },
    UAL2: { found: false },
    // An airline without its airports is no route.
    UAL3: {
      found: true,
      airline: 'United',
      origin: null,
      destination: null,
    },
  };
  const { flightState, enrichment, settle, advance } = enrichmentClock(
    t,
    async ({ id }) => {
      if (!answers[id]) throw new Error('503');
      return answers[id];
    },
  );
  const aircraft = {
    aaaaa1: 'UAL1',
    aaaaa2: 'UAL2',
    aaaaa3: 'ual3 ',
    aaaaa4: 'UAL4',
  };
  const status = (id) => enrichment._aircraftRouteStatus(id);
  for (const [id, callsign] of Object.entries(aircraft)) {
    flightState.records.data.set(id, { callsign });
    assert.equal(status(id), null, 'never asked for');
    enrichment._requestRouteEnrichment(id);
    assert.equal(status(id), 'pending');
    await settle();
    advance(ENRICH_DISPATCH_GAP_MS);
  }
  assert.equal(status('aaaaa1'), 'found');
  assert.equal(status('AAAAA2'), 'missing');
  assert.equal(status('aaaaa3'), 'missing');
  assert.equal(status('aaaaa4'), 'failed');
  // Asked again after its cool-down.
  advance(60_000);
  answers.UAL4 = answers.UAL1;
  enrichment._requestRouteEnrichment('aaaaa4');
  assert.equal(status('aaaaa4'), 'pending');
  await settle();
  assert.equal(status('aaaaa4'), 'found');
  // A light aircraft's callsign is never looked up, nor is a gone contact's.
  flightState.records.data.set('aaaaa5', { callsign: 'N123AB' });
  enrichment._requestRouteEnrichment('aaaaa5');
  assert.equal(status('aaaaa5'), null);
  assert.equal(status('fffff1'), null);
  // One the layer dropped when it stopped is not left pending.
  flightState.records.data.set('aaaaa6', { callsign: 'UAL6' });
  enrichment._requestRouteEnrichment('aaaaa6');
  flightState.lifetime.abort();
  flightState._enrich.reset();
  assert.equal(status('aaaaa6'), 'failed');
});

test('a route answer for a callsign the plane no longer flies is dropped', async (t) => {
  const pending = [];
  const { flightState, enrichment, settle, advance } = enrichmentClock(
    t,
    (query) => new Promise((resolve) => pending.push({ query, resolve })),
  );
  const meta = { callsign: 'UAL9' };
  flightState.records.data.set('a0f1bb', meta);
  enrichment._requestRouteEnrichment('a0f1bb');
  await settle();
  meta.callsign = 'UAL10'; // the next poll's callsign
  advance(1_000);
  enrichment._requestRouteEnrichment('a0f1bb');
  await settle();
  assert.deepEqual(
    pending.map(({ query }) => query.id),
    ['UAL9', 'UAL10'],
  );
  const route = (code) => ({
    found: true,
    airline: `${code} Air`,
    origin: { code: `${code}O` },
    destination: { code: `${code}D` },
  });
  pending[0].resolve(route('OLD'));
  await settle();
  assert.equal(meta.route, undefined, 'the late UAL9 answer is ignored');
  assert.equal(meta.airline, undefined);
  pending[1].resolve(route('NEW'));
  await settle();
  assert.deepEqual(meta.route, {
    origin: { code: 'NEWO' },
    destination: { code: 'NEWD' },
  });
  assert.equal(meta.routeCallsign, 'UAL10');
  flightState.lifetime.abort();
});

// The card or label painted on top takes the click: an aircraft under another
// layer's card is not even picked, so it is neither tracked nor released.
test("another layer's card over an aircraft keeps the click", (t) => {
  const previousDocument = globalThis.document;
  globalThis.document = Object.assign(new EventTarget(), {
    body: { classList: { contains: () => false } },
  });
  let picks = 0;
  const viewer = {
    scene: {
      canvas: new EventTarget(),
      pick: () => {
        picks++;
        return null;
      },
    },
  };
  const input = fakeInput(viewer);
  const flightState = createFlightState({ services: services() });
  flightState._trackedEntityChangedRemove = () => {};
  const tracking = createTracking({
    flightState,
    services: { ...services(), picking },
    parts: {},
    layer: {},
  });
  tracking._installClickHandler(viewer);
  let top = { sourceId: 'earthquake-card', entryId: 'earthquake-card:ak1' };
  picking.setClickCardHitTest(() => top);
  t.after(() => {
    picking.setClickCardHitTest(null);
    flightState._clickSubscription?.();
    input.destroy();
    flightState.lifetime.abort();
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });
  input.tap({ x: 10, y: 10 });
  assert.equal(picks, 0, 'covered: the scene under the card is not picked');
  top = null;
  input.tap({ x: 10, y: 10 });
  assert.ok(picks > 0, 'open map: the click reaches the scene');
});

test("a type lookup overrides the feed's type and fills the type name", async () => {
  const queries = [];
  const source = {
    getEnrichment(query) {
      queries.push(query);
      return Promise.resolve({
        found: true,
        typeCode: 'B738',
        typeName: 'Boeing 737-800',
        registration: 'N123AB',
      });
    },
  };
  const flightState = createFlightState({ source, services: services() });
  const view = {
    viewerLatDeg: null,
    viewerLonDeg: null,
    trackedId: null,
    floorWarmPoints: [],
  };
  const { meta } = flightState.records.receive(
    {
      id: 'abc123',
      reference: 'abc123',
      longitude: -77,
      latitude: 39,
      callsign: 'TEST1',
      baroAltitudeM: 1000,
      typeCode: 'EC45',
    },
    view,
  );
  assert.equal(meta.klass, 'helicopter', 'classed by the feed type at once');
  const restyled = [];
  const synced = [];
  const enrichment = createEnrichment({
    flightState,
    services: enrichServices(),
    parts: {
      icons: { _applyIconPresentation: (id) => restyled.push(id) },
      rendering: { _syncModelToClass: (id) => synced.push(id) },
    },
  });
  // A present feed type does not skip the lookup.
  enrichment._requestTypeEnrichment('abc123', true);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(queries, [{ kind: 'type', id: 'abc123' }]);
  const looked = flightState.records.data.get('abc123');
  assert.equal(looked.typeCode, 'B738');
  assert.equal(looked.typeName, 'Boeing 737-800');
  assert.equal(looked.registration, 'N123AB');
  assert.equal(looked.klass, 'airliner');
  assert.deepEqual(restyled, ['abc123']);
  assert.deepEqual(synced, ['abc123']);
  // The next poll's feed type no longer wins.
  const next = flightState.records.receive(
    {
      id: 'abc123',
      reference: 'abc123',
      longitude: -77,
      latitude: 39,
      callsign: 'TEST1',
      baroAltitudeM: 1000,
      typeCode: 'EC45',
    },
    view,
  ).meta;
  assert.equal(next.typeCode, 'B738');
  assert.equal(next.klass, 'airliner');
  flightState.lifetime.abort();
});
