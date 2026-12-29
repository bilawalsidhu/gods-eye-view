import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnalystEngine, selectAnalystRows } from './analystEngine.js';
import { prepareArea } from './areaGeometry.js';
import { createAnnotationResolver } from '../annotations/resolver.js';
import { FEATURE_SOURCE_METHODS } from '../sources/featureSource.js';

// Stub world: a square "Texland" region, flights + ships + fires around it.
const TEXLAND = {
  name: 'Texland',
  ring: [
    [-100, 28],
    [-94, 28],
    [-94, 33],
    [-100, 33],
  ],
};
const FLIGHTS = [
  {
    id: 'SWA1',
    lat: 30.2,
    lon: -97.7,
    altitudeM: 11000,
    speedMps: 240,
    military: false,
    onGround: false,
    routeOrigin: 'AUS',
    routeDestination: 'LAX',
  },
  {
    id: 'RCH01',
    lat: 31.0,
    lon: -97.0,
    altitudeM: 13500,
    speedMps: 250,
    military: true,
    onGround: false,
    routeOrigin: null,
    routeDestination: null,
  },
  {
    id: 'N123',
    lat: 45.0,
    lon: -122.0,
    altitudeM: 2000,
    speedMps: 80,
    military: false,
    onGround: false,
    routeOrigin: null,
    routeDestination: null,
  },
  {
    id: 'GND1',
    lat: 30.19,
    lon: -97.66,
    altitudeM: 150,
    speedMps: 5,
    military: false,
    onGround: true,
    routeOrigin: null,
    routeDestination: null,
  },
];
const SHIPS = [
  {
    id: 'EVERGIVEN',
    lat: 29.5,
    lon: -94.9,
    speedKts: 12,
    shipType: 'Cargo',
    destination: 'OAKLAND',
    navStatus: 'under way',
  },
  {
    id: 'SLOWBOAT',
    lat: 29.6,
    lon: -95.0,
    speedKts: 0.2,
    shipType: 'Tanker',
    destination: 'HOUSTON',
    navStatus: 'anchored',
  },
];
const FIRES = [
  { id: 'FIRE-1', lat: 30.5, lon: -98.2, frp: 1500 },
  { id: 'FIRE-2', lat: 30.6, lon: -98.1, frp: 90 },
  { id: 'FIRE-3', lat: 51.9, lon: -121.9, frp: 2400 },
];

function makeEngine() {
  return createAnalystEngine({
    getRecords: (key) =>
      ({ flights: FLIGHTS, 'ais-live-vessels': SHIPS, 'local-firms': FIRES })[
        key
      ] || [],
    resolveRegionRing: async (name) => (/texland/i.test(name) ? TEXLAND : null),
    getViewContext: () => ({ lat: 30.27, lon: -97.74, viewRadiusKm: 150 }),
  });
}

/** Same world, but Contacts is up with a subject far from the parked camera. */
function makeContactsEngine(subject) {
  return createAnalystEngine({
    getRecords: (key) =>
      ({ flights: FLIGHTS, 'ais-live-vessels': SHIPS, 'local-firms': FIRES })[
        key
      ] || [],
    resolveRegionRing: async (name) => (/texland/i.test(name) ? TEXLAND : null),
    // Parked far away, as a high-altitude camera often is.
    getViewContext: () => ({ lat: 45.0, lon: -122.0, viewRadiusKm: 150 }),
    getContextSubject: () => subject,
  });
}

test('analyst: a radius query centers on the active contact, not the parked camera', async () => {
  // Field case: the Contacts panel counted a contact-centred window while the
  // camera sat off-coast at 441 km, so "how many within 250 km" answered from
  // the camera and disagreed with what the operator could see.
  const subject = { lat: 30.2, lon: -97.7, label: 'SWA1' };
  const r = await makeContactsEngine(subject).query({
    layers: ['flights'],
    scope: { kind: 'radius', km: 250 },
    limit: 50,
  });
  assert.equal(r.ok, true);
  // Austin-area flights, not the Oregon one the camera is parked over.
  assert.equal(r.count, 3);
  assert.equal(
    r.centeredOn,
    'SWA1',
    'the answer names the centre it measured from',
  );
  assert.ok(r.coverage.scope.includes('@SWA1'));
});

test('analyst: an explicit center still wins over the active contact', async () => {
  const subject = { lat: 30.2, lon: -97.7, label: 'SWA1' };
  const r = await makeContactsEngine(subject).query({
    layers: ['flights'],
    scope: { kind: 'radius', km: 250, center: { lat: 45.0, lon: -122.0 } },
    limit: 50,
  });
  assert.equal(
    r.count,
    1,
    'only the Oregon flight is within 250 km of the given center',
  );
  assert.equal(r.centeredOn, undefined, 'an explicit center is not relabelled');
});

test('analyst: with Contacts off, radius still centers on the view', async () => {
  const r = await makeContactsEngine(null).query({
    layers: ['flights'],
    scope: { kind: 'radius', km: 250 },
    limit: 50,
  });
  assert.equal(
    r.count,
    1,
    'view-centred behaviour is unchanged outside Contacts',
  );
  assert.equal(r.centeredOn, undefined);
  assert.equal(r.coverage.scope, 'radius:250km');
});

test('analyst: a subject without usable coordinates cannot lend its name to a camera-centred count', async () => {
  // The label is the only thing telling the operator WHICH centre produced the
  // number. A subject present but position-less fell back to the camera and
  // kept the contact's name on the answer, so a camera-centred count read as
  // contact-centred with nothing in the payload to catch it.
  const r = await makeContactsEngine({
    lat: null,
    lon: null,
    label: 'SWA1',
  }).query({
    layers: ['flights'],
    scope: { kind: 'radius', km: 250 },
    limit: 50,
  });
  assert.equal(
    r.count,
    1,
    'the count is the camera-centred one it actually measured',
  );
  assert.equal(
    r.centeredOn,
    undefined,
    'and it must not claim a centre it did not use',
  );
  assert.equal(r.coverage.scope, 'radius:250km');
  assert.equal(r.scopeLabel, 'within 250 km');
});

test('analyst: every scope names itself in words', async () => {
  // Rule 3 of the counting contract: a bare number is what made two honest
  // answers look like a contradiction, so each scope carries its own phrasing.
  const subject = { lat: 30.2, lon: -97.7, label: 'DYNO11' };
  const centred = await makeContactsEngine(subject).query({
    layers: ['flights'],
    scope: { kind: 'radius', km: 250 },
    limit: 1,
  });
  assert.equal(centred.scopeLabel, 'within 250 km of DYNO11');

  const plainRadius = await makeContactsEngine(null).query({
    layers: ['flights'],
    scope: { kind: 'radius', km: 250 },
    limit: 1,
  });
  assert.equal(plainRadius.scopeLabel, 'within 250 km');

  const inView = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'view' },
    limit: 1,
  });
  assert.equal(inView.scopeLabel, 'in view');

  const region = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'region', name: 'Texland' },
    limit: 1,
  });
  assert.equal(region.scopeLabel, 'over Texland');

  const anywhere = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    limit: 1,
  });
  assert.equal(anywhere.scopeLabel, 'anywhere in the loaded data');
});

test('analyst: count flights over a region', async () => {
  const r = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'region', name: 'Texland' },
    limit: 50,
  });
  assert.equal(r.ok, true);
  assert.equal(r.count, 3, 'Oregon flight excluded');
  assert.ok(r.coverage.scope.includes('Texland'));
});

test('analyst: region coverage identifies the source of the boundary used for counting', async () => {
  for (const source of ['natural-earth', 'bundled-admin', 'remote-boundary']) {
    const engine = createAnalystEngine({
      getRecords: () => FLIGHTS,
      resolveRegionRing: async () => ({ ...TEXLAND, source }),
    });
    const result = await engine.query({
      layers: ['flights'],
      scope: { kind: 'region', name: 'Texland' },
    });

    assert.equal(result.ok, true);
    assert.equal(result.count, 3, 'the boundary excludes the Oregon flight');
    assert.equal(result.coverage.scope, 'region:Texland');
    assert.equal(result.coverage.scopeSource, source);
  }
});

test('analyst: filter-only follow-ups retain the region source without resolving again', async () => {
  const lookups = [];
  const engine = createAnalystEngine({
    getRecords: () => FLIGHTS,
    resolveRegionRing: async (name) => {
      lookups.push(name);
      return { ...TEXLAND, source: 'natural-earth' };
    },
  });
  const first = await engine.query({
    layers: ['flights'],
    scope: { kind: 'region', name: 'Texland' },
  });
  const airborne = await engine.query({
    followUp: true,
    filters: [{ field: 'onGround', op: 'eq', value: false }],
  });
  const military = await engine.query({
    followUp: true,
    filters: [{ field: 'military', op: 'eq', value: true }],
  });

  assert.equal(first.count, 3);
  assert.equal(airborne.count, 2);
  assert.deepEqual(
    military.items.map((item) => item.id),
    ['RCH01'],
  );
  for (const result of [first, airborne, military]) {
    assert.equal(result.coverage.scope, 'region:Texland');
    assert.equal(result.scopeLabel, 'over Texland');
    assert.equal(result.coverage.scopeSource, 'natural-earth');
  }
  assert.deepEqual(lookups, ['Texland']);
});

test('analyst: an explicit replacement region replaces retained provenance', async () => {
  const engine = createAnalystEngine({
    getRecords: () => FLIGHTS,
    resolveRegionRing: async (name) =>
      name === 'Texland'
        ? { ...TEXLAND, source: 'natural-earth' }
        : {
            name,
            ring: [
              [-98, 30.5],
              [-96, 30.5],
              [-96, 31.5],
              [-98, 31.5],
            ],
            source: 'remote-boundary',
          },
  });
  await engine.query({
    layers: ['flights'],
    scope: { kind: 'region', name: 'Texland' },
  });
  const replacement = await engine.query({
    followUp: true,
    scope: { kind: 'region', name: 'Northern Texland' },
  });
  const followUp = await engine.query({ followUp: true });

  for (const result of [replacement, followUp]) {
    assert.deepEqual(
      result.items.map((item) => item.id),
      ['RCH01'],
    );
    assert.equal(result.coverage.scope, 'region:Northern Texland');
    assert.equal(result.coverage.scopeSource, 'remote-boundary');
  }
});

test('analyst: an explicit scope without provenance clears the retained region source', async () => {
  for (const scope of [
    { kind: 'anywhere' },
    { kind: 'view' },
    { kind: 'radius', km: 150 },
    { kind: 'region', name: 'Uncredited Texland' },
  ]) {
    const engine = createAnalystEngine({
      getRecords: () => FLIGHTS,
      resolveRegionRing: async (name) => ({
        ...TEXLAND,
        name,
        ...(name === 'Texland' ? { source: 'natural-earth' } : {}),
      }),
      getViewContext: () => ({ lat: 30.27, lon: -97.74, viewRadiusKm: 150 }),
    });
    const first = await engine.query({
      layers: ['flights'],
      scope: { kind: 'region', name: 'Texland' },
    });
    const replacement = await engine.query({ followUp: true, scope });
    const followUp = await engine.query({ followUp: true });

    assert.equal(first.coverage.scopeSource, 'natural-earth');
    for (const result of [replacement, followUp]) {
      assert.equal(result.ok, true, scope.kind);
      assert.equal(result.count, 3, scope.kind);
      assert.equal(
        Object.hasOwn(result.coverage, 'scopeSource'),
        false,
        scope.kind,
      );
      assert.notEqual(result.coverage.scope, first.coverage.scope, scope.kind);
    }
  }
});

for (const [label, committedScope, scopeSource] of [
  [
    'replacement boundary source',
    'region:Presented Texland',
    'remote-boundary',
  ],
  ['window without a boundary source', 'window:presented', null],
]) {
  test(`analyst: pre-commit displayed cohort retains ${label} and its feed provenance`, async () => {
    const committedSnapshot = {
      id: 'flights',
      enabled: true,
      feedState: 'stale',
      source: 'displayed-cohort-feed',
      lastUpdate: 1_800_000_000_000,
    };
    let reads = 0;
    let lookups = 0;
    const engine = createAnalystEngine({
      getRecords: () => {
        reads++;
        return FLIGHTS;
      },
      getLayerSnapshot: () => ({
        id: 'flights',
        enabled: true,
        feedState: 'nominal',
        source: 'current-feed',
      }),
      resolveRegionRing: async () => {
        lookups++;
        return { ...TEXLAND, source: 'natural-earth' };
      },
    });
    await engine.query(
      { layers: ['flights'], scope: { kind: 'region', name: 'Texland' } },
      {
        beforeCommit: async (result) => {
          assert.equal(result.count, 3);
          assert.equal(result.coverage.scopeSource, 'natural-earth');
          const { scopeSource: _originalSource, ...coverage } = result.coverage;
          return {
            matched: [{ key: 'flights', rows: [FLIGHTS[1]] }],
            coverage: {
              ...coverage,
              scope: committedScope,
              ...(scopeSource ? { scopeSource } : {}),
              feedProvenance: { layers: [committedSnapshot] },
            },
            presentation: {
              scopeLabel: 'the presented cohort',
              display: { scope: 'the presented cohort window' },
              coverageScope: committedScope,
              ...(scopeSource ? { coverageScopeSource: scopeSource } : {}),
            },
          };
        },
      },
    );
    const followUp = await engine.query({ followUp: true });
    assert.equal(followUp.count, 1);
    assert.deepEqual(
      followUp.items.map((item) => item.id),
      ['RCH01'],
    );
    assert.equal(followUp.scopeLabel, 'the presented cohort');
    assert.equal(followUp.display.scope, 'the presented cohort window');
    assert.equal(followUp.coverage.scope, committedScope);
    if (scopeSource) assert.equal(followUp.coverage.scopeSource, scopeSource);
    else assert.equal(Object.hasOwn(followUp.coverage, 'scopeSource'), false);
    assert.equal(followUp.coverage.feedProvenance.overall, 'stale');
    assert.deepEqual(followUp.coverage.feedProvenance.layers, [
      committedSnapshot,
    ]);
    assert.equal(
      reads,
      1,
      'displayed cohort is not replaced by another feed read',
    );
    assert.equal(
      lookups,
      1,
      'follow-up retains the committed scope without resolving again',
    );
  });
}

test('analyst: attribute filter — above 40,000 ft (~12,192 m)', async () => {
  const r = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'altitudeM', op: 'gt', value: 12192 }],
  });
  assert.deepEqual(
    r.items.map((i) => i.id),
    ['RCH01'],
  );
});

test('analyst: military flag + region compose', async () => {
  const r = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'region', name: 'Texland' },
    filters: [{ field: 'military', op: 'eq', value: true }],
  });
  assert.equal(r.count, 1);
  assert.equal(r.items[0].id, 'RCH01');
});

test('analyst: ships headed to Oakland (destination contains)', async () => {
  const r = await makeEngine().query({
    layers: ['ais-live-vessels'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'destination', op: 'contains', value: 'oakland' }],
  });
  assert.deepEqual(
    r.items.map((i) => i.id),
    ['EVERGIVEN'],
  );
});

test('analyst: superlative — biggest fire in view radius', async () => {
  const r = await makeEngine().query({
    layers: ['local-firms'],
    scope: { kind: 'view' },
    sortBy: 'frp',
    limit: 1,
  });
  assert.equal(r.items[0].id, 'FIRE-1', 'BC monster is out of view scope');
  assert.equal(r.summary.frpMax, 1500);
});

test('analyst: nearest sorting attaches distanceKm ascending', async () => {
  const r = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'view' },
    sortBy: 'distance',
    limit: 3,
  });
  assert.ok(r.items[0].distanceKm <= r.items[1].distanceKm);
  assert.ok(Number.isFinite(r.items[0].distanceKm));
});

test('analyst: follow-up re-filters the remembered set without re-snapshot', async () => {
  const eng = makeEngine();
  const first = await eng.query({
    layers: ['flights'],
    scope: { kind: 'region', name: 'Texland' },
  });
  const r = await eng.query({
    followUp: true,
    filters: [{ field: 'onGround', op: 'eq', value: true }],
  });
  assert.equal(r.count, 1);
  assert.equal(r.items[0].id, 'GND1');
  assert.equal(r.coverage.followUp, true);
  assert.equal(r.scopeLabel, first.scopeLabel);
  assert.equal(r.display.scope, first.display.scope);
  assert.equal(r.coverage.scope, first.coverage.scope);
});

test('analyst: follow-ups preserve partial and unanswered coverage', async () => {
  const eng = createAnalystEngine({
    getRecords: (key) => (key === 'flights' ? FLIGHTS : []),
    getLayerSnapshot: (key) => ({
      enabled: key === 'flights',
      feedState: key === 'flights' ? 'nominal' : 'off',
    }),
    getViewContext: () => ({ lat: 30.27, lon: -97.74, viewRadiusKm: 150 }),
  });
  const first = await eng.query({
    layers: ['flights', 'military'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(first.partial, true);
  assert.deepEqual(first.unanswered, ['military']);

  const followUp = await eng.query({ followUp: true, limit: 1 });
  assert.equal(followUp.partial, true);
  assert.deepEqual(followUp.unanswered, ['military']);
  assert.deepEqual(
    followUp.coverage.layersQueried.map(({ layerKey, status }) => [
      layerKey,
      status,
    ]),
    first.coverage.layersQueried.map(({ layerKey, status }) => [
      layerKey,
      status,
    ]),
  );
});

test('analyst: cancelled pre-commit work cannot replace follow-up memory', async () => {
  const eng = makeEngine();
  await eng.query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'id', op: 'eq', value: 'SWA1' }],
  });
  let current = true;
  const stale = await eng.query(
    { layers: ['local-firms'], scope: { kind: 'anywhere' } },
    {
      isCurrent: () => current,
      beforeCommit: async () => {
        current = false;
      },
    },
  );
  assert.equal(stale.code, 'CANCELLED');
  const followUp = await eng.query({ followUp: true });
  assert.deepEqual(
    followUp.items.map((item) => item.id),
    ['SWA1'],
  );
});

test('analyst: failed pre-commit work cannot replace follow-up memory', async () => {
  const eng = makeEngine();
  await eng.query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'id', op: 'eq', value: 'SWA1' }],
  });
  await assert.rejects(
    eng.query(
      { layers: ['local-firms'], scope: { kind: 'anywhere' } },
      {
        beforeCommit: async () => {
          throw new Error('projection failed');
        },
      },
    ),
    /projection failed/,
  );
  const followUp = await eng.query({ followUp: true });
  assert.deepEqual(
    followUp.items.map((item) => item.id),
    ['SWA1'],
  );
});

test('analyst: follow-ups preserve partial and unanswered coverage', async () => {
  const eng = createAnalystEngine({
    getRecords: (key) => (key === 'flights' ? FLIGHTS : []),
    getLayerSnapshot: (key) => ({
      enabled: key === 'flights',
      feedState: key === 'flights' ? 'nominal' : 'off',
    }),
    getViewContext: () => ({ lat: 30.27, lon: -97.74, viewRadiusKm: 150 }),
  });
  const first = await eng.query({
    layers: ['flights', 'military'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(first.partial, true);
  assert.deepEqual(first.unanswered, ['military']);

  const followUp = await eng.query({ followUp: true, limit: 1 });
  assert.equal(followUp.partial, true);
  assert.deepEqual(followUp.unanswered, ['military']);
  assert.deepEqual(
    followUp.coverage.layersQueried.map(({ layerKey, status }) => [
      layerKey,
      status,
    ]),
    first.coverage.layersQueried.map(({ layerKey, status }) => [
      layerKey,
      status,
    ]),
  );
});

test('analyst: cancelled pre-commit work cannot replace follow-up memory', async () => {
  const eng = makeEngine();
  await eng.query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'id', op: 'eq', value: 'SWA1' }],
  });
  let current = true;
  const stale = await eng.query(
    { layers: ['local-firms'], scope: { kind: 'anywhere' } },
    {
      isCurrent: () => current,
      beforeCommit: async () => {
        current = false;
      },
    },
  );
  assert.equal(stale.code, 'CANCELLED');
  const followUp = await eng.query({ followUp: true });
  assert.deepEqual(
    followUp.items.map((item) => item.id),
    ['SWA1'],
  );
});

test('analyst: failed pre-commit work cannot replace follow-up memory', async () => {
  const eng = makeEngine();
  await eng.query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'id', op: 'eq', value: 'SWA1' }],
  });
  await assert.rejects(
    eng.query(
      { layers: ['local-firms'], scope: { kind: 'anywhere' } },
      {
        beforeCommit: async () => {
          throw new Error('projection failed');
        },
      },
    ),
    /projection failed/,
  );
  const followUp = await eng.query({ followUp: true });
  assert.deepEqual(
    followUp.items.map((item) => item.id),
    ['SWA1'],
  );
});

test('analyst: unresolved region is an honest failure, not empty success', async () => {
  const r = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'region', name: 'Atlantis' },
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /Atlantis/);
});

test('analyst: a region lookup timeout is reported as region-timeout', async () => {
  const eng = createAnalystEngine({
    getRecords: () => FLIGHTS,
    resolveRegionRing: async (name) => ({
      name,
      ring: null,
      error: 'region-timeout',
    }),
    getViewContext: () => ({ lat: 30.27, lon: -97.74, viewRadiusKm: 150 }),
  });
  const r = await eng.query({
    layers: ['flights'],
    scope: { kind: 'region', name: 'Texas' },
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'region-timeout');
  assert.match(r.error, /Texas/);
  assert.equal(r.coverage.scope, 'region:Texas:timeout');
});

test('analyst: region lookup receives and obeys the owning action signal', async () => {
  const controller = new AbortController();
  let receivedSignal = null;
  const eng = createAnalystEngine({
    getRecords: () => FLIGHTS,
    resolveRegionRing: async (_name, { signal }) => {
      receivedSignal = signal;
      await new Promise((resolve) =>
        signal.addEventListener('abort', resolve, { once: true }),
      );
      return null;
    },
    getViewContext: () => ({
      lat: 30.27,
      lon: -97.74,
      viewRadiusKm: 150,
    }),
  });
  const pending = eng.query(
    { layers: ['flights'], scope: { kind: 'region', name: 'Texas' } },
    {
      signal: controller.signal,
      isCurrent: () => !controller.signal.aborted,
    },
  );
  await Promise.resolve();
  controller.abort();
  const result = await pending;
  assert.equal(receivedSignal, controller.signal);
  assert.equal(result.code, 'CANCELLED');
  assert.equal(result.cancelled, true);
});

for (const [label, reason, trackAuthority] of [
  ['default abort reason', undefined, false],
  ['custom error reason', new Error('operator stopped'), false],
  ['primitive reason and revoked authority', 'operator stopped', true],
]) {
  test(`analyst: real region resolver cancellation preserves memory (${label})`, async () => {
    const started = Promise.withResolvers();
    const geocode = Promise.withResolvers();
    const controller = new AbortController();
    const lookups = [];
    const { resolveRegionRingForQuery } = createAnnotationResolver({
      featureSource: Object.fromEntries(
        FEATURE_SOURCE_METHODS.map((method) => [
          method,
          async () => {
            throw new Error('offline region query reached feature source');
          },
        ]),
      ),
    });
    const placeSearch = {
      geocode(name, { signal }) {
        lookups.push(name);
        assert.equal(signal, controller.signal);
        started.resolve();
        return geocode.promise;
      },
    };
    const engine = createAnalystEngine({
      getRecords: () => FLIGHTS,
      resolveRegionRing: (name, { signal } = {}) =>
        resolveRegionRingForQuery(name, signal, placeSearch, {
          budgetMs: Infinity,
        }),
    });
    const first = await engine.query({
      layers: ['flights'],
      scope: { kind: 'region', name: 'Texas' },
    });
    assert.equal(first.ok, true);
    assert.equal(first.coverage.scopeSource, 'bundled-admin');
    assert.deepEqual(
      first.items.map((item) => item.id),
      ['SWA1', 'RCH01', 'GND1'],
    );
    let commits = 0;
    const pending = engine.query(
      {
        layers: ['flights'],
        scope: { kind: 'region', name: 'Cordillera Oriental' },
      },
      {
        signal: controller.signal,
        ...(trackAuthority
          ? { isCurrent: () => !controller.signal.aborted }
          : {}),
        beforeCommit: async () => {
          commits++;
        },
      },
    );
    await started.promise;
    controller.abort(reason);
    // Let an actual late geocode result cross the resolver's post-await check.
    geocode.resolve({
      place: {
        lat: 5,
        lng: -73,
        label: 'Cordillera Oriental',
        name: 'Cordillera Oriental',
        types: ['natural_feature'],
      },
    });
    const result = await pending;
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CANCELLED');
    assert.equal(result.cancelled, true);
    assert.equal(commits, 0);
    const followUp = await engine.query({ followUp: true });
    assert.deepEqual(
      followUp.items.map((item) => item.id),
      first.items.map((item) => item.id),
    );
    assert.equal(followUp.coverage.scope, first.coverage.scope);
    assert.equal(followUp.coverage.scopeSource, 'bundled-admin');
    assert.equal(followUp.scopeLabel, first.scopeLabel);
    assert.deepEqual(
      lookups,
      ['Cordillera Oriental'],
      'follow-up does not resolve again',
    );
  });
}

test('analyst: a rejected superseded region lookup returns cancellation and retains its prior cohort', async () => {
  const lookup = Promise.withResolvers();
  let current = true;
  const engine = createAnalystEngine({
    getRecords: () => FLIGHTS,
    resolveRegionRing: (name) =>
      name === 'Texland'
        ? { ...TEXLAND, source: 'natural-earth' }
        : lookup.promise,
  });
  const first = await engine.query({
    layers: ['flights'],
    scope: { kind: 'region', name: 'Texland' },
  });
  const pending = engine.query(
    { layers: ['flights'], scope: { kind: 'region', name: 'Replacement' } },
    { isCurrent: () => current },
  );
  current = false;
  lookup.reject(new Error('late lookup failed'));
  assert.equal((await pending).code, 'CANCELLED');
  const followUp = await engine.query({ followUp: true });
  assert.deepEqual(
    followUp.items.map((item) => item.id),
    first.items.map((item) => item.id),
  );
  assert.equal(followUp.coverage.scopeSource, 'natural-earth');
  assert.equal(followUp.coverage.scope, first.coverage.scope);
});

test('analyst: an aborted owner cannot commit a region provider that returns a late success', async () => {
  const controller = new AbortController();
  const lookup = Promise.withResolvers();
  const engine = createAnalystEngine({
    getRecords: () => FLIGHTS,
    resolveRegionRing: () => lookup.promise,
  });
  const pending = engine.query(
    { layers: ['flights'], scope: { kind: 'region', name: 'Texland' } },
    { signal: controller.signal },
  );
  controller.abort();
  lookup.resolve({ ...TEXLAND, source: 'natural-earth' });
  assert.equal((await pending).code, 'CANCELLED');
  assert.equal(engine.hasMemory(), false);
});

for (const error of [
  new Error('live lookup failed'),
  new DOMException('resource stopped', 'AbortError'),
]) {
  test(`analyst: live region ${error.name} propagates without changing memory`, async () => {
    const controller = new AbortController();
    const engine = createAnalystEngine({
      getRecords: () => FLIGHTS,
      resolveRegionRing: async (name) => {
        if (name === 'Texland') return { ...TEXLAND, source: 'natural-earth' };
        throw error;
      },
    });
    const first = await engine.query({
      layers: ['flights'],
      scope: { kind: 'region', name: 'Texland' },
    });
    await assert.rejects(
      engine.query(
        { layers: ['flights'], scope: { kind: 'region', name: 'Replacement' } },
        { signal: controller.signal },
      ),
      (thrown) => thrown === error,
    );
    assert.equal(controller.signal.aborted, false);
    const followUp = await engine.query({ followUp: true });
    assert.deepEqual(
      followUp.items.map((item) => item.id),
      first.items.map((item) => item.id),
    );
    assert.equal(followUp.coverage.scope, first.coverage.scope);
    assert.equal(followUp.coverage.scopeSource, 'natural-earth');
  });
}

test('analyst: route fields queryable from cached enrichment only', async () => {
  const r = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'routeDestination', op: 'eq', value: 'LAX' }],
  });
  assert.deepEqual(
    r.items.map((i) => i.id),
    ['SWA1'],
    'null route fields never match',
  );
});

test('analyst: rows with no value for a filtered field are reported as unknown, not as non-matches', async () => {
  // Three airline flights near the airport, one with a known route to it,
  // two with none (live flights mostly carry no route), plus another airline.
  const flights = [
    {
      id: 'DAL1',
      callsign: 'DAL1',
      lat: 40.64,
      lon: -73.78,
      routeDestination: null,
    },
    {
      id: 'DAL2',
      callsign: 'DAL2',
      lat: 40.7,
      lon: -73.8,
      routeDestination: '',
    },
    {
      id: 'DAL3',
      callsign: 'DAL3',
      lat: 40.6,
      lon: -73.7,
      routeDestination: 'ATL',
    },
    {
      id: 'UAL4',
      callsign: 'UAL4',
      lat: 40.65,
      lon: -73.79,
      routeDestination: null,
    },
  ];
  const engine = createAnalystEngine({
    getRecords: (key) => (key === 'flights' ? flights : []),
    getViewContext: () => ({ lat: 40.64, lon: -73.78, viewRadiusKm: 100 }),
  });
  const r = await engine.query({
    layers: ['flights'],
    scope: { kind: 'view' },
    filters: [
      { field: 'operator', op: 'contains', value: 'Delta' },
      { field: 'routeDestination', op: 'eq', value: 'JFK' },
    ],
  });
  assert.equal(r.count, 0);
  // DAL3 is a real non-match (going to ATL); UAL4 fails the airline filter.
  assert.deepEqual(r.unknownValues, [
    { field: 'routeDestination', records: 2 },
  ]);
  assert.deepEqual(r.summary.unknown, { routeDestination: 2 });
  assert.equal(r.summary.unknownRecords, 2);
  // Two unknown fields on one record: it is left out once.
  const both = await engine.query({
    layers: ['flights'],
    scope: { kind: 'view' },
    filters: [
      { field: 'routeOrigin', op: 'eq', value: 'LAX' },
      { field: 'routeDestination', op: 'eq', value: 'JFK' },
    ],
  });
  assert.deepEqual(both.summary.unknown, {
    routeOrigin: 3,
    routeDestination: 3,
  });
  assert.equal(both.summary.unknownRecords, 3);
  assert.match(
    r.display.caveat,
    /^routeDestination is unknown for 2 records that match the rest of the query/,
  );

  const known = await engine.query({
    layers: ['flights'],
    scope: { kind: 'view' },
    filters: [{ field: 'routeDestination', op: 'eq', value: 'ATL' }],
  });
  assert.equal(known.count, 1);
  assert.deepEqual(known.unknownValues, [
    { field: 'routeDestination', records: 3 },
  ]);

  const descending = await engine.query({
    layers: ['flights'],
    scope: { kind: 'view' },
    filters: [{ field: 'verticalRateMps', op: 'lt', value: 0 }],
  });
  assert.equal(descending.count, 0);
  assert.deepEqual(descending.unknownValues, [
    { field: 'verticalRateMps', records: 4 },
  ]);

  const one = await engine.query({
    layers: ['flights'],
    scope: { kind: 'view' },
    filters: [
      { field: 'callsign', op: 'eq', value: 'DAL1' },
      { field: 'routeDestination', op: 'eq', value: 'JFK' },
    ],
  });
  assert.match(
    one.display.caveat,
    /^routeDestination is unknown for 1 record that matches the rest of the query, so it is not counted/,
  );

  const plain = await engine.query({
    layers: ['flights'],
    scope: { kind: 'view' },
    filters: [{ field: 'operator', op: 'contains', value: 'Delta' }],
  });
  assert.equal(plain.count, 3);
  assert.equal(
    plain.unknownValues,
    undefined,
    'an airline match is not a missing value',
  );
});

test('analyst: a follow-up states the unknown values of its own filters, not the remembered ones', async () => {
  const flights = [
    {
      id: 'DAL1',
      callsign: 'DAL1',
      lat: 40.64,
      lon: -73.78,
      altitudeM: 3000,
      routeDestination: null,
    },
    {
      id: 'DAL2',
      callsign: 'DAL2',
      lat: 40.7,
      lon: -73.8,
      altitudeM: 9000,
      routeDestination: null,
    },
    {
      id: 'DAL3',
      callsign: 'DAL3',
      lat: 40.6,
      lon: -73.7,
      altitudeM: 9000,
      routeDestination: 'JFK',
    },
  ];
  const JFK = { field: 'routeDestination', op: 'eq', value: 'JFK' };
  // The layer held more than it handed over, so the first answer has a
  // caveat of its own for the follow-up to keep.
  const capped = createAnalystEngine({
    getRecords: (key) => (key === 'flights' ? flights : []),
    getRecordCoverage: () => ({ truncated: true }),
    getViewContext: () => ({ lat: 40.64, lon: -73.78, viewRadiusKm: 100 }),
  });
  const first = await capped.query({
    layers: ['flights'],
    scope: { kind: 'view' },
  });
  assert.match(first.display.caveat, /^counted the first 3 loaded records/);
  const narrowed = await capped.query({ followUp: true, filters: [JFK] });
  assert.deepEqual(narrowed.unknownValues, [
    { field: 'routeDestination', records: 2 },
  ]);
  assert.equal(
    narrowed.display.caveat,
    `routeDestination is unknown for 2 records that match the rest of the query, so they are not counted; ${first.display.caveat}`,
  );
  // The next follow-up keeps the caveat but not the previous query's unknown note.
  const again = await capped.query({ followUp: true, filters: [JFK] });
  assert.equal(again.unknownValues, undefined);
  assert.equal(again.display.caveat, first.display.caveat);

  const engine = createAnalystEngine({
    getRecords: (key) => (key === 'flights' ? flights : []),
    getViewContext: () => ({ lat: 40.64, lon: -73.78, viewRadiusKm: 100 }),
  });
  const routed = await engine.query({
    layers: ['flights'],
    scope: { kind: 'view' },
    filters: [JFK],
  });
  assert.match(
    routed.display.caveat,
    /^routeDestination is unknown for 2 records/,
  );
  const high = await engine.query({
    followUp: true,
    filters: [{ field: 'altitudeM', op: 'gte', value: 5000 }],
  });
  assert.equal(high.count, 1);
  assert.equal(high.unknownValues, undefined);
  assert.equal(high.display.caveat, undefined);
});

test('analyst: a filter on a field one layer lacks does not count the other layers as unknown', async () => {
  const flights = [
    {
      id: 'DAL1',
      callsign: 'DAL1',
      lat: 40.64,
      lon: -73.78,
      routeDestination: 'JFK',
    },
    {
      id: 'DAL2',
      callsign: 'DAL2',
      lat: 40.7,
      lon: -73.8,
      routeDestination: null,
    },
  ];
  const others = {
    'ais-live-vessels': [
      {
        id: 'SHIP1',
        name: 'SHIP1',
        lat: 40.6,
        lon: -73.9,
        speedKts: 3,
        destination: 'NEW YORK',
      },
      {
        id: 'SHIP2',
        name: 'SHIP2',
        lat: 40.62,
        lon: -73.95,
        speedKts: 1,
        destination: 'NEWARK',
      },
    ],
    earthquakes: [
      {
        id: 'Q1',
        lat: 40.7,
        lon: -73.6,
        magnitude: 2.1,
        time: Date.now() - 3_600_000,
      },
    ],
  };
  for (const [other, rows] of Object.entries(others)) {
    const engine = createAnalystEngine({
      getRecords: (key) =>
        key === 'flights' ? flights : key === other ? rows : [],
      getViewContext: () => ({ lat: 40.64, lon: -73.78, viewRadiusKm: 100 }),
    });
    const r = await engine.query({
      layers: ['flights', other],
      scope: { kind: 'view' },
      filters: [{ field: 'routeDestination', op: 'eq', value: 'JFK' }],
    });
    assert.equal(r.ok, true, other);
    assert.equal(r.count, 1, other);
    // Only the flight without a destination: the other layer has no such field.
    assert.deepEqual(
      r.unknownValues,
      [{ field: 'routeDestination', records: 1 }],
      other,
    );
  }
  // Military aircraft carry no route in their feed: theirs is unknown too.
  const engine = createAnalystEngine({
    getRecords: (key) =>
      key === 'flights'
        ? flights
        : key === 'military'
          ? [{ id: 'RCH1', callsign: 'RCH1', lat: 40.65, lon: -73.7 }]
          : [],
    getViewContext: () => ({ lat: 40.64, lon: -73.78, viewRadiusKm: 100 }),
  });
  const r = await engine.query({
    layers: ['flights', 'military'],
    scope: { kind: 'view' },
    filters: [{ field: 'routeDestination', op: 'eq', value: 'JFK' }],
  });
  assert.equal(r.count, 1);
  assert.deepEqual(r.unknownValues, [
    { field: 'routeDestination', records: 2 },
  ]);
});

// A follow-up after a partial Flights+military answer (Flights still loading):
// the remembered rows are military only, the remembered layerKeys hold both.
// A military aircraft with no route is unknown for a route filter.
test('analyst: a follow-up over remembered military rows counts their route as unknown', async () => {
  const rows = [
    { id: 'm', icao24: 'm', lat: 30, lon: -97, routeDestination: null },
  ];
  const selection = await selectAnalystRows([{ key: 'military', rows }], {
    filters: [{ field: 'routeDestination', op: 'eq', value: 'JFK' }],
    layerKeys: ['flights', 'military'],
  });
  assert.equal(selection.count, 0);
  assert.equal(
    selection.summary.unknownRecords,
    1,
    JSON.stringify(selection.summary),
  );
  assert.deepEqual(selection.summary.unknown, { routeDestination: 1 });
});

test('analyst: satellites and local infrastructure are queryable layers', async () => {
  const SATS = [
    {
      id: 'ISS (ZARYA)',
      noradId: '25544',
      name: 'ISS (ZARYA)',
      lat: 30.3,
      lon: -97.7,
      altitudeM: 410000,
      satelliteClass: 'STATION · ISS',
      group: 'stations',
    },
    {
      id: 'GPS BIIR-2',
      noradId: '24876',
      name: 'GPS BIIR-2',
      lat: 51.0,
      lon: 0.0,
      altitudeM: 20200000,
      satelliteClass: 'NAV · GPS',
      group: 'gps-ops',
    },
  ];
  const DAMS = [
    {
      id: 'Austin Dam',
      name: 'Austin Dam',
      lat: 30.27,
      lon: -97.74,
      operator: 'LCRA',
      river: 'Colorado',
      output: '2 MW',
    },
    {
      id: 'Far Dam',
      name: 'Far Dam',
      lat: 45.0,
      lon: -122.0,
      operator: 'USACE',
      river: 'Columbia',
      output: '1000 MW',
    },
  ];
  const DCS = [
    {
      id: 'AUS-1',
      name: 'AUS-1',
      lat: 30.28,
      lon: -97.75,
      operator: 'Example Cloud',
      capacity: '27 MW',
    },
  ];
  const eng = createAnalystEngine({
    getRecords: (key) =>
      ({ satellites: SATS, 'local-dams': DAMS, 'local-datacenters': DCS })[
        key
      ] || [],
    resolveRegionRing: async (name) => (/texland/i.test(name) ? TEXLAND : null),
    getViewContext: () => ({ lat: 30.27, lon: -97.74, viewRadiusKm: 150 }),
  });

  const sats = await eng.query({
    layers: ['satellites'],
    scope: { kind: 'view' },
    sortBy: 'distance',
    limit: 2,
  });
  assert.equal(sats.ok, true);
  assert.equal(sats.count, 1, 'GPS sat is out of the Austin view radius');
  assert.equal(sats.items[0].noradId, '25544');
  assert.ok(Number.isFinite(sats.items[0].distanceKm));

  const nav = await eng.query({
    layers: ['satellites'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'satelliteClass', op: 'contains', value: 'NAV' }],
  });
  assert.deepEqual(
    nav.items.map((i) => i.id),
    ['GPS BIIR-2'],
  );

  const dams = await eng.query({
    layers: ['local-dams'],
    scope: { kind: 'view' },
    sortBy: 'distance',
    limit: 5,
  });
  assert.equal(dams.count, 1);
  assert.equal(dams.items[0].id, 'Austin Dam');
  assert.equal(dams.items[0].river, 'Colorado');

  const dcs = await eng.query({
    layers: ['local-datacenters'],
    scope: { kind: 'region', name: 'Texland' },
    filters: [{ field: 'operator', op: 'contains', value: 'cloud' }],
  });
  assert.equal(dcs.count, 1);
  assert.equal(dcs.items[0].id, 'AUS-1');
});

test('capped cohorts report returned/total/truncated and keep it on follow-up', async () => {
  const engine = createAnalystEngine({
    getRecords: () => [{ id: 'sample dam', lat: 0, lon: 0, name: 'sample' }],
    getRecordCoverage: () => ({ total: 3000, truncated: true }),
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
  const result = await engine.query({
    layers: ['local-dams'],
    scope: { kind: 'anywhere' },
    sortBy: 'distance',
  });
  assert.equal(result.count, 1);
  const layer = result.coverage.layersQueried[0];
  assert.deepEqual(
    {
      returned: layer.returned,
      total: layer.total,
      truncated: layer.truncated,
    },
    { returned: 1, total: 3000, truncated: true },
  );
  assert.deepEqual(result.coverage.records, {
    returned: 1,
    total: 3000,
    truncated: true,
  });
  assert.match(result.display.caveat, /counted 1 of 3,000 loaded records/);
  const followUp = await engine.query({ followUp: true });
  assert.equal(followUp.coverage.layersQueried[0].total, 3000);
});

test('an uncapped cohort is complete and carries no caveat', async () => {
  const result = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
  });
  assert.deepEqual(result.coverage.records, {
    returned: 4,
    total: 4,
    truncated: false,
  });
  assert.equal(result.display.caveat, undefined);
  assert.equal(result.display.scope, 'anywhere in the loaded data');
});

test('unknown fields, operators, scopes and wrong-typed values are refused with the allowed values', async () => {
  const engine = makeEngine();
  const field = await engine.query({
    layers: ['flights'],
    filters: [{ field: 'time', op: 'gte', value: 5 }],
  });
  assert.equal(field.ok, false);
  assert.equal(field.code, 'UNKNOWN_FIELD');
  assert.ok(field.allowed.includes('altitudeM'));
  assert.match(
    field.error,
    /flights holds each record as it is now, with no history: earlier events \(a landing yesterday\) are not in it\./,
  );
  const quake = await engine.query({
    layers: ['earthquakes'],
    filters: [{ field: 'landed', op: 'eq', value: true }],
  });
  assert.equal(quake.code, 'UNKNOWN_FIELD');
  assert.doesNotMatch(quake.error, /no history/);
  const op = await engine.query({
    layers: ['flights'],
    filters: [{ field: 'altitudeM', op: 'wat', value: 5 }],
  });
  assert.equal(op.code, 'BAD_OPERATOR');
  assert.deepEqual(op.allowed, ['gt', 'gte', 'lt', 'lte', 'eq', 'neq']);
  const flag = await engine.query({
    layers: ['flights'],
    filters: [{ field: 'military', op: 'eq', value: 'false' }],
  });
  assert.equal(
    flag.code,
    'BAD_VALUE',
    'the string "false" must not match the TRUE record',
  );
  const num = await engine.query({
    layers: ['flights'],
    filters: [{ field: 'altitudeM', op: 'gt', value: 'high' }],
  });
  assert.equal(num.code, 'BAD_VALUE');
  const scope = await engine.query({
    layers: ['flights'],
    scope: { kind: 'polygon' },
  });
  assert.equal(scope.code, 'UNKNOWN_SCOPE');
  assert.deepEqual(scope.allowed, [
    'view',
    'region',
    'radius',
    'anywhere',
    'area',
    'drawn',
    'annotation',
  ]);
  const noId = await engine.query({
    layers: ['flights'],
    scope: { kind: 'area' },
  });
  assert.equal(noId.code, 'BAD_SCOPE', 'an area scope needs its areaId');
  const sort = await engine.query({ layers: ['flights'], sortBy: 'loudness' });
  assert.equal(sort.code, 'UNKNOWN_FIELD');
  assert.equal(
    engine.hasMemory(),
    false,
    'refusals never become follow-up memory',
  );
});

test('a typed boolean filter still matches exactly', async () => {
  const r = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'military', op: 'eq', value: false }],
  });
  assert.deepEqual(r.items.map((i) => i.id).sort(), ['GND1', 'N123', 'SWA1']);
});

test('distance honours sortDir: desc is farthest first', async () => {
  const far = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    sortBy: 'distance',
    sortDir: 'desc',
    limit: 1,
  });
  assert.equal(far.items[0].id, 'N123');
  const near = await makeEngine().query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    sortBy: 'distance',
    limit: 1,
  });
  assert.equal(near.items[0].id, 'SWA1');
});

test('a follow-up without a previous answer is refused, not a fresh flights query', async () => {
  const r = await makeEngine().query({ followUp: true, filters: [] });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'NO_RESULT_CONTEXT');
});

test('follow-ups never rewrite the remembered rows', async () => {
  const engine = makeEngine();
  await engine.query({ layers: ['flights'], scope: { kind: 'anywhere' } });
  await engine.query({ followUp: true, sortBy: 'distance' });
  const again = await engine.query({ followUp: true });
  assert.equal(
    again.count,
    4,
    'a follow-up keeps the remembered set, not the view',
  );
  assert.ok(again.items.every((item) => item.distanceKm === undefined));
});

test('a superseded slow region query cannot overwrite the newer follow-up memory', async () => {
  let releaseSlow;
  const engine = createAnalystEngine({
    getRecords: (key) =>
      ({ flights: FLIGHTS, 'ais-live-vessels': SHIPS })[key] || [],
    resolveRegionRing: () =>
      new Promise((resolve) => {
        releaseSlow = () => resolve(TEXLAND);
      }),
    getViewContext: () => ({ lat: 30.27, lon: -97.74, viewRadiusKm: 150 }),
  });
  let generation = 0;
  const slowGeneration = ++generation;
  const slow = engine.query(
    { layers: ['flights'], scope: { kind: 'region', name: 'Texland' } },
    { isCurrent: () => generation === slowGeneration },
  );
  const newGeneration = ++generation;
  const fresh = await engine.query(
    { layers: ['ais-live-vessels'], scope: { kind: 'anywhere' } },
    { isCurrent: () => generation === newGeneration },
  );
  assert.equal(fresh.ok, true);
  releaseSlow();
  const stale = await slow;
  assert.equal(stale.code, 'CANCELLED');
  const followUp = await engine.query({ followUp: true });
  assert.deepEqual(
    followUp.items.map((i) => i.layerKey),
    ['ais-live-vessels', 'ais-live-vessels'],
  );
});

test('off, loading and unavailable layers are refused distinctly; a real zero stays ok', async () => {
  const engineFor = (snapshot, rows = [], warming = false) =>
    createAnalystEngine({
      getRecords: () => rows,
      getLayerSnapshot: () => snapshot,
      isWarming: () => warming,
      getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
    });
  assert.equal(
    (
      await engineFor({ enabled: false, feedState: 'off' }).query({
        layers: ['earthquakes'],
      })
    ).code,
    'LAYER_OFF',
  );
  assert.equal(
    (
      await engineFor({ enabled: true, feedState: 'loading' }).query({
        layers: ['earthquakes'],
      })
    ).code,
    'NOT_READY',
  );
  assert.equal(
    (
      await engineFor({ enabled: true, feedState: 'nominal' }, [], true).query({
        layers: ['earthquakes'],
      })
    ).code,
    'NOT_READY',
  );
  assert.equal(
    (
      await engineFor({ enabled: true, feedState: 'unavailable' }).query({
        layers: ['earthquakes'],
      })
    ).code,
    'FEED_UNAVAILABLE',
  );
  const zero = await engineFor({ enabled: true, feedState: 'nominal' }, [
    { id: 'q', lat: 50, lon: 50, magnitude: 2 },
  ]).query({
    layers: ['earthquakes'],
    filters: [{ field: 'magnitude', op: 'gte', value: 5 }],
  });
  assert.equal(zero.ok, true);
  assert.equal(zero.count, 0);
  assert.equal(zero.coverage.layersQueried[0].status, 'ok');
});

test('time fields filter by ISO and derive ageHours; the feed window is exposed', async () => {
  const now = Date.parse('2026-09-23T12:00:00Z');
  const engine = createAnalystEngine({
    now: () => now,
    getRecords: () => [
      {
        id: 'recent',
        lat: 0,
        lon: 0,
        magnitude: 4,
        timeMs: now - 2 * 3_600_000,
      },
      {
        id: 'older',
        lat: 0,
        lon: 0,
        magnitude: 5,
        timeMs: now - 20 * 3_600_000,
      },
    ],
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
  const iso = await engine.query({
    layers: ['earthquakes'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'timeMs', op: 'gte', value: '2026-09-23T06:00:00Z' }],
  });
  assert.deepEqual(
    iso.items.map((i) => i.id),
    ['recent'],
  );
  const age = await engine.query({
    layers: ['earthquakes'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'ageHours', op: 'lte', value: 6 }],
  });
  assert.deepEqual(
    age.items.map((i) => i.id),
    ['recent'],
  );
  assert.equal(age.items[0].ageHours, 2);
  assert.equal(age.display.window, 'last 24 h');
  assert.equal(age.coverage.layersQueried[0].window, 'last 24 h');
});

test('perimeter age follows the snapshot time of the remembered rows', async () => {
  const discoveredTime = Date.UTC(2024, 6, 1);
  let at = Date.UTC(2024, 6, 2);
  const engine = createAnalystEngine({
    now: () => Date.UTC(2026, 6, 2),
    getRecords: () => [{ id: 'Pine', discoveredTime }],
    getRecordsAt: () => at,
  });
  const first = await engine.query({
    layers: ['fire-perimeters'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(first.items[0].ageHours, 24);
  at = null;
  const followUp = await engine.query({ followUp: true });
  assert.equal(followUp.items[0].ageHours, 24);
});

// A source that carries only some of the manifest's perimeter fields.
const ARCHIVE_FIELDS = [
  'name',
  'acres',
  'containedPct',
  'discoveredTime',
  'lastGrowthTime',
];
function perimeterEngine(fields, rows) {
  return createAnalystEngine({
    getRecords: (key) => (key === 'fire-perimeters' ? rows : []),
    getRecordFields: (key) => (key === 'fire-perimeters' ? fields : null),
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
}
const ARCHIVE_ROWS = [
  {
    id: 'Pine',
    lat: 36,
    lon: -119,
    name: 'Pine',
    acres: 1200,
    discoveredTime: Date.UTC(2026, 6, 1),
  },
  {
    id: 'Oak',
    lat: 37,
    lon: -120,
    name: 'Oak',
    acres: 80,
    discoveredTime: Date.UTC(2026, 6, 2),
  },
];

test('a filter on a field the source lacks is refused, not answered with zero', async () => {
  const engine = perimeterEngine(ARCHIVE_FIELDS, ARCHIVE_ROWS);
  const refused = await engine.query({
    layers: ['fire-perimeters'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'state', op: 'eq', value: 'CA' }],
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'FIELD_UNAVAILABLE');
  assert.equal(refused.field, 'state');
  assert.deepEqual(refused.layers, ['fire-perimeters']);
  assert.ok(!refused.allowed.includes('state'));
  assert.ok(
    refused.allowed.includes('acres') && refused.allowed.includes('ageHours'),
  );
  assert.equal('count' in refused, false, 'no count to read as zero');
  // A carried field that matches nothing is an honest zero.
  const zero = await engine.query({
    layers: ['fire-perimeters'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'acres', op: 'gt', value: 1e9 }],
  });
  assert.equal(zero.ok, true);
  assert.equal(zero.count, 0);
  const some = await engine.query({
    layers: ['fire-perimeters'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'acres', op: 'gt', value: 100 }],
  });
  assert.deepEqual(
    some.items.map((item) => item.id),
    ['Pine'],
  );
});

test('sorting by a field the source lacks is refused; follow-ups are checked too', async () => {
  const engine = perimeterEngine(ARCHIVE_FIELDS, ARCHIVE_ROWS);
  const sorted = await engine.query({
    layers: ['fire-perimeters'],
    scope: { kind: 'anywhere' },
    sortBy: 'personnel',
  });
  assert.equal(sorted.code, 'FIELD_UNAVAILABLE');
  assert.equal(sorted.field, 'personnel');
  assert.equal(
    (
      await engine.query({
        layers: ['fire-perimeters'],
        scope: { kind: 'anywhere' },
      })
    ).count,
    2,
  );
  const followUp = await engine.query({
    followUp: true,
    filters: [{ field: 'county', op: 'eq', value: 'Fresno' }],
  });
  assert.equal(followUp.code, 'FIELD_UNAVAILABLE');
  assert.equal(followUp.field, 'county');
  // The refusal leaves the remembered answer in place.
  assert.equal((await engine.query({ followUp: true })).count, 2);
});

test('ageHours needs the time field it counts from', async () => {
  const without = perimeterEngine(['name', 'acres'], ARCHIVE_ROWS);
  const refused = await without.query({
    layers: ['fire-perimeters'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'ageHours', op: 'lte', value: 24 }],
  });
  assert.equal(refused.code, 'FIELD_UNAVAILABLE');
  assert.equal(refused.field, 'ageHours');
});

test('no field list keeps every manifest field; an empty one keeps only id, lat and lon', async () => {
  const rows = [{ ...ARCHIVE_ROWS[0], state: 'US-CA' }, ARCHIVE_ROWS[1]];
  const byState = () => ({
    layers: ['fire-perimeters'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'state', op: 'eq', value: 'US-CA' }],
  });
  const undeclared = await perimeterEngine(null, rows).query(byState());
  assert.equal(undeclared.ok, true);
  assert.deepEqual(
    undeclared.items.map((item) => item.id),
    ['Pine'],
  );
  const empty = perimeterEngine([], rows);
  assert.equal((await empty.query(byState())).code, 'FIELD_UNAVAILABLE');
  const byId = await empty.query({
    layers: ['fire-perimeters'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'id', op: 'eq', value: 'Oak' }],
    sortBy: 'distance',
  });
  assert.equal(byId.ok, true, JSON.stringify(byId));
  assert.deepEqual(
    byId.items.map((item) => item.id),
    ['Oak'],
  );
});

test("a field of another queried layer is not checked against this layer's source", async () => {
  // frp is FIRMS-only: perimeter rows fail it, and the perimeter field list
  // does not refuse it.
  const engine = createAnalystEngine({
    getRecords: (key) =>
      key === 'local-firms'
        ? [{ id: 'hot', lat: 0, lon: 0, frp: 50 }]
        : ARCHIVE_ROWS,
    getRecordFields: (key) =>
      key === 'fire-perimeters' ? ARCHIVE_FIELDS : null,
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
  const result = await engine.query({
    layers: ['local-firms', 'fire-perimeters'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'frp', op: 'gt', value: 10 }],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['hot'],
  );
});

test('a fixed scope places a record at its area point; in view and around the pointer, where it is drawn', async () => {
  // Drawn at (0, 1); its area point is (0, 0), 111 km west.
  const engine = createAnalystEngine({
    getRecords: () => [{ id: 'a', lat: 0, lon: 1, areaLat: 0, areaLon: 0 }],
    resolveRegionRing: async () => ({
      name: 'Box',
      ring: [
        [-0.1, -0.1],
        [0.1, -0.1],
        [0.1, 0.1],
        [-0.1, 0.1],
      ],
    }),
    getViewContext: () => ({ lat: 0, lon: 1, viewRadiusKm: 25 }),
  });
  const count = async (spec) =>
    (await engine.query({ layers: ['fire-perimeters'], ...spec })).count;
  assert.equal(await count({ scope: { kind: 'region', name: 'Box' } }), 1);
  assert.equal(await count({}), 1, 'in view: where it is drawn');
  // Around a given place the area point counts; around the pointer, the drawn one.
  assert.equal(
    await count({
      scope: { kind: 'radius', km: 5, center: { lat: 0, lon: 0 } },
    }),
    1,
  );
  assert.equal(
    await count({
      scope: {
        kind: 'radius',
        km: 5,
        center: { lat: 0, lon: 0 },
        fromPointer: true,
      },
    }),
    0,
  );
  assert.equal(
    await count({
      scope: {
        kind: 'radius',
        km: 5,
        center: { lat: 0, lon: 1 },
        fromPointer: true,
      },
    }),
    1,
  );
  const sorted = await engine.query({
    layers: ['fire-perimeters'],
    scope: { kind: 'radius', km: 5, center: { lat: 0, lon: 0 } },
    sortBy: 'distance',
  });
  assert.equal(
    sorted.items[0].distanceKm,
    0,
    'distance to the point the radius measured',
  );
  // A follow-up applies its own scope's rule to the remembered rows.
  await engine.query({
    layers: ['fire-perimeters'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(await count({ followUp: true, scope: { kind: 'view' } }), 1);
  await engine.query({ layers: ['fire-perimeters'] });
  assert.equal(
    await count({ followUp: true, scope: { kind: 'region', name: 'Box' } }),
    1,
  );
});

test('follow-up provenance stays attached to old rows after a feed recovers', async () => {
  let state = 'stale';
  const engine = createAnalystEngine({
    getRecords: () => [{ id: 'A', lat: 0, lon: 0 }],
    getLayerSnapshot: () => ({
      id: 'flights',
      enabled: true,
      feedState: state,
    }),
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
  const first = await engine.query();
  state = 'nominal';
  const followUp = await engine.query({ followUp: true });
  assert.equal(first.coverage.feedProvenance.overall, 'stale');
  assert.equal(followUp.coverage.feedProvenance.overall, 'stale');
  engine.reset();
  assert.equal(engine.hasMemory(), false);
  assert.equal(
    (await engine.query()).coverage.feedProvenance.overall,
    'nominal',
  );
});

test('a large loaded set sorts and summarizes without overflowing the stack', async () => {
  const rows = Array.from({ length: 200_000 }, (_, i) => ({
    id: `FIRE-${i}`,
    lat: 0,
    lon: 0,
    frp: i,
  }));
  const engine = createAnalystEngine({
    getRecords: () => rows,
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
  const result = await engine.query({
    layers: ['local-firms'],
    scope: { kind: 'anywhere' },
    sortBy: 'frp',
    limit: 1,
  });
  assert.equal(result.count, 200_000);
  assert.equal(result.items[0].frp, 199_999);
  assert.equal(result.summary.frpMin, 0);
});

test('an enabled but empty layer says why on screen', async () => {
  const engine = createAnalystEngine({
    getRecords: () => [],
    getLayerSnapshot: () => ({ enabled: true, feedState: 'nominal' }),
    getEmptyNote: () => 'Fly below 400 km to a covered region',
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
  const result = await engine.query({ layers: ['transit'] });
  assert.equal(result.ok, true);
  assert.equal(result.count, 0);
  assert.equal(result.coverage.layersQueried[0].status, 'empty');
  assert.match(result.display.caveat, /transit: Fly below 400 km/);
});

test('a radius around a named place without a centre is refused, not measured around the camera', async () => {
  const r = await makeEngine().query({
    layers: ['ais-live-vessels'],
    scope: { kind: 'radius', name: 'Singapore', km: 200 },
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'BAD_SCOPE');
  const ok = await makeEngine().query({
    layers: ['ais-live-vessels'],
    scope: {
      kind: 'radius',
      name: 'Houston',
      km: 200,
      center: { lat: 29.6, lon: -95.0 },
    },
  });
  assert.equal(ok.ok, true);
});

test('a field copied with its hinted unit still resolves', async () => {
  const r = await makeEngine().query({
    layers: ['local-firms'],
    scope: { kind: 'anywhere' },
    sortBy: 'frp(MW)',
    filters: [{ field: 'frp (MW)', op: 'gt', value: 100 }],
  });
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.items.map((i) => i.id),
    ['FIRE-3', 'FIRE-1'],
  );
});

test('a written unit converts to the field unit or is refused', async () => {
  const engine = makeEngine();
  const feet = await engine.query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'altitudeM(ft)', op: 'gt', value: 40000 }],
  });
  assert.equal(feet.ok, true);
  assert.deepEqual(
    feet.items.map((i) => i.id),
    ['RCH01'],
    '40,000 ft is 12,192 m, not 40,000 m',
  );
  const same = await engine.query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'altitudeM (m)', op: 'gt', value: 12192 }],
  });
  assert.deepEqual(
    same.items.map((i) => i.id),
    ['RCH01'],
  );
  const knots = await engine.query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'speedMps(kts)', op: 'gt', value: 470 }],
  });
  assert.deepEqual(
    knots.items.map((i) => i.id),
    ['RCH01'],
    '470 kn is ~242 m/s',
  );
  const wrong = await engine.query({
    layers: ['flights'],
    filters: [{ field: 'altitudeM(kts)', op: 'gt', value: 1 }],
  });
  assert.equal(wrong.code, 'BAD_UNIT');
  const unitless = await engine.query({
    layers: ['flights'],
    filters: [{ field: 'callsign(ft)', op: 'eq', value: 'X' }],
  });
  assert.equal(unitless.code, 'BAD_UNIT');
  const hinted = await engine.query({
    layers: ['local-firms'],
    scope: { kind: 'anywhere' },
    sortBy: 'frp(MW)',
  });
  assert.equal(hinted.ok, true);
});

test('unambiguous numeric strings are numbers; blanks, booleans and words are not', async () => {
  const engine = makeEngine();
  const text = await engine.query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    filters: [{ field: 'altitudeM', op: 'gt', value: '12192' }],
  });
  assert.equal(text.ok, true);
  assert.deepEqual(
    text.items.map((i) => i.id),
    ['RCH01'],
  );
  for (const value of ['', '  ', true, 'high', '12k'])
    assert.equal(
      (
        await engine.query({
          layers: ['flights'],
          filters: [{ field: 'altitudeM', op: 'gt', value }],
        })
      ).code,
      'BAD_VALUE',
      JSON.stringify(value),
    );
});

test('any supplied centre must be a real coordinate', async () => {
  const engine = makeEngine();
  for (const center of [
    { lat: 0 },
    { lat: 999, lon: 0 },
    { lat: 10, lon: 200 },
    { lat: '10', lon: 20 },
  ])
    assert.equal(
      (
        await engine.query({
          layers: ['flights'],
          scope: { kind: 'radius', km: 100, center },
        })
      ).code,
      'BAD_SCOPE',
      JSON.stringify(center),
    );
  assert.equal(
    (
      await engine.query({
        layers: ['flights'],
        scope: { kind: 'radius', km: 100, center: { lat: 30.2, lon: -97.7 } },
      })
    ).ok,
    true,
  );
});

test('mixed off/loading/unavailable layers refuse; a partly answerable query says so', async () => {
  const snapshots = {
    earthquakes: { enabled: true, feedState: 'unavailable' },
    'local-firms': { enabled: true, feedState: 'loading' },
    flights: { enabled: false, feedState: 'off' },
  };
  const engine = createAnalystEngine({
    getRecords: (key) => (key === 'ais-live-vessels' ? SHIPS : []),
    getLayerSnapshot: (key) =>
      snapshots[key] || { enabled: true, feedState: 'nominal' },
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
  const none = await engine.query({
    layers: ['earthquakes', 'local-firms', 'flights'],
  });
  assert.equal(none.ok, false);
  assert.equal(none.code, 'NOT_READY');
  assert.deepEqual(
    none.layerStatus.map((l) => l.status),
    ['error', 'loading', 'off'],
  );
  assert.equal(
    none.error,
    'local-firms, flights are still loading or off — no records yet. earthquakes is unavailable right now.',
  );
  assert.equal(
    engine.hasMemory(),
    false,
    'a refusal never becomes follow-up memory',
  );
  const down = await engine.query({ layers: ['earthquakes', 'flights'] });
  assert.equal(down.code, 'FEED_UNAVAILABLE');
  const partial = await engine.query({
    layers: ['ais-live-vessels', 'earthquakes'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(partial.ok, true);
  assert.equal(partial.partial, true);
  assert.deepEqual(partial.unanswered, ['earthquakes']);
  assert.match(partial.display.caveat, /earthquakes error/);
});

test('a layer whose time coverage does not reach the world clock says where its data is, never that it is loading', async () => {
  const atMs = Date.parse('2026-06-12T12:00:00Z');
  const coverage = { start: Date.parse('2026-06-17T00:00:00Z'), end: null };
  const engine = createAnalystEngine({
    now: () => atMs,
    // Flights still holds records of another time: none of them count.
    getRecords: (key) =>
      ({ 'ais-live-vessels': SHIPS, flights: FLIGHTS })[key] || [],
    // The layer reads as loading: with its coverage known, that no longer decides.
    getLayerSnapshot: () => ({ enabled: true, feedState: 'loading' }),
    getTimeOutsideCoverage: (key) => (key === 'flights' ? coverage : null),
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
  const none = await engine.query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(none.ok, false);
  assert.equal(none.code, 'OUTSIDE_COVERAGE');
  assert.equal(
    none.error,
    'flights has data from 2026-06-17T00:00Z; the world clock (2026-06-12T12:00Z) is before that, so it has no records at this time.',
  );
  assert.doesNotMatch(none.error, /loading/);
  assert.deepEqual(none.layersOutsideCoverage, [
    {
      layerKey: 'flights',
      dataFrom: '2026-06-17T00:00:00.000Z',
      dataTo: null,
      note: none.error,
    },
  ]);
  assert.deepEqual(none.layerStatus, [
    { layerKey: 'flights', status: 'outside_coverage' },
  ]);

  // Answerable layers still answer; the one without data at the time is named.
  const partial = await engine.query({
    layers: ['ais-live-vessels', 'flights'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(partial.ok, true);
  assert.equal(partial.count, SHIPS.length);
  assert.deepEqual(partial.unanswered, ['flights']);
  assert.deepEqual(
    partial.layersOutsideCoverage.map((l) => l.layerKey),
    ['flights'],
  );
  assert.match(
    partial.display.caveat,
    /flights: has data from 2026-06-17T00:00Z/,
  );
  assert.ok(
    partial.items.every((item) => item.layerKey === 'ais-live-vessels'),
  );
  const flightsQueried = partial.coverage.layersQueried.find(
    (l) => l.layerKey === 'flights',
  );
  assert.equal(flightsQueried.returned, 0);
  assert.equal(flightsQueried.total, 0);
  const again = await engine.query({ followUp: true, sortBy: 'speedKts' });
  assert.equal(again.count, SHIPS.length, 'follow-up memory holds no flights');
  assert.ok(again.items.every((item) => item.layerKey === 'ais-live-vessels'));

  // A failed read is no warm-up: unavailable, not loading.
  const warming = createAnalystEngine({
    getRecords: () => [],
    getLayerSnapshot: () => ({ enabled: true, feedState: 'unavailable' }),
    isWarming: () => true,
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
  assert.equal(
    (await warming.query({ layers: ['military'] })).code,
    'FEED_UNAVAILABLE',
  );

  // Another layer still loading is named alone, with the coverage words after.
  const mixed = await engine.query({ layers: ['flights', 'earthquakes'] });
  assert.equal(mixed.code, 'NOT_READY');
  assert.match(
    mixed.error,
    /^earthquakes is still loading or off — no records yet\. flights has data from/,
  );
});

test('a layer whose read at the time failed counts none of what it still holds', async () => {
  let truncatedAsked = 0;
  const engine = createAnalystEngine({
    // Military still holds aircraft from before its read failed.
    getRecords: (key) =>
      ({ 'ais-live-vessels': SHIPS, military: FLIGHTS })[key] || [],
    getRecordCoverage: () => {
      truncatedAsked += 1;
      return { truncated: true };
    },
    getLayerSnapshot: () => ({ enabled: true, feedState: 'live' }),
    getTimeReadFailed: (key) => key === 'military',
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
  const none = await engine.query({
    layers: ['military'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(none.ok, false);
  assert.equal(none.code, 'FEED_UNAVAILABLE');
  assert.deepEqual(none.layerStatus, [
    { layerKey: 'military', status: 'error' },
  ]);
  const partial = await engine.query({
    layers: ['ais-live-vessels', 'military'],
    scope: { kind: 'anywhere' },
  });
  assert.equal(partial.ok, true);
  assert.equal(partial.count, SHIPS.length);
  assert.deepEqual(partial.unanswered, ['military']);
  assert.ok(
    partial.items.every((item) => item.layerKey === 'ais-live-vessels'),
  );
  const military = partial.coverage.layersQueried.find(
    (l) => l.layerKey === 'military',
  );
  assert.equal(military.status, 'error');
  assert.equal(military.total, 0);
  assert.equal(military.truncated, false);
  assert.equal(truncatedAsked, 1, 'only the vessels were read');
});

test('returned items are copies: mutating them cannot change the remembered answer', async () => {
  const engine = makeEngine();
  const first = await engine.query({
    layers: ['flights'],
    scope: { kind: 'anywhere' },
    sortBy: 'altitudeM',
  });
  for (const item of first.items) {
    item.altitudeM = -1;
    item.id = 'MUTATED';
  }
  const again = await engine.query({ followUp: true, sortBy: 'altitudeM' });
  assert.deepEqual(
    again.items.map((i) => i.id),
    ['RCH01', 'SWA1', 'N123', 'GND1'],
  );
  assert.equal(FLIGHTS[1].altitudeM, 13500, 'the provider rows are untouched');
});

test('ranking 250k rows yields to the page and stops when superseded', async () => {
  const rows = Array.from({ length: 250_000 }, (_, i) => ({
    id: `F${i}`,
    lat: (i % 170) - 85,
    lon: (i % 350) - 175,
    frp: (i * 7919) % 100_003,
  }));
  const engine = createAnalystEngine({
    getRecords: () => rows,
    getViewContext: () => ({ lat: 0, lon: 0, viewRadiusKm: 25 }),
  });
  let ticks = 0;
  const timer = setInterval(() => ticks++, 0);
  const result = await engine.query({
    layers: ['local-firms'],
    scope: { kind: 'anywhere' },
    sortBy: 'frp',
    limit: 1,
  });
  clearInterval(timer);
  assert.equal(result.count, 250_000);
  assert.equal(result.items[0].frp, 100_002);
  assert.ok(ticks > 0, 'the scan yielded between slices');
  let current = true;
  const pending = engine.query(
    {
      layers: ['local-firms'],
      scope: { kind: 'anywhere' },
      sortBy: 'distance',
    },
    { isCurrent: () => current },
  );
  current = false;
  assert.equal(
    (await pending).code,
    'CANCELLED',
    'a superseded scan stops at the next slice',
  );
});

test('analyst: a follow-up naming other layers than the last answer is refused', async () => {
  const engine = createAnalystEngine({
    getRecords: (key) =>
      ({ flights: FLIGHTS, 'local-firms': FIRES })[key] || [],
    resolveRegionRing: async () => null,
    getViewContext: () => ({ lat: 30.27, lon: -97.74, viewRadiusKm: 150 }),
  });
  await engine.query({ layers: ['flights'], scope: { kind: 'anywhere' } });
  const r = await engine.query({ layers: ['local-firms'], followUp: true });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'FOLLOW_UP_MISMATCH');
  assert.equal(
    engine.hasMemory(),
    true,
    'the earlier answer is still the last answer',
  );
});

// ── Area handles: region multipolygons and the area / drawn / annotation scopes ──

const box = (w, s, e, n) => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];

function makeAreaEngine(overrides = {}) {
  return createAnalystEngine({
    getRecords: (key) =>
      ({ flights: FLIGHTS, 'local-firms': FIRES })[key] || [],
    resolveRegionRing: async () => null,
    getViewContext: () => ({ lat: 30.27, lon: -97.74, viewRadiusKm: 150 }),
    ...overrides,
  });
}

test('analyst: a region counts every part of a multipolygon and skips its holes', async () => {
  // Main part around Austin with a hole over the airport ground traffic, and a
  // separate island over Oregon: the old largest-ring shortcut dropped N123.
  const engine = makeAreaEngine({
    resolveRegionRing: async () => ({
      name: 'Archipelago',
      geometry: [
        [box(-100, 28, -94, 33), box(-97.7, 30.1, -97.6, 30.25)],
        [box(-123, 44, -121, 46)],
      ],
      source: 'osm',
    }),
  });
  const r = await engine.query({
    layers: ['flights'],
    scope: { kind: 'region', name: 'Archipelago' },
    limit: 10,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((i) => i.id).sort(), ['N123', 'RCH01']);
  assert.equal(r.count, 2, 'SWA1 and GND1 sit in the hole');
  assert.match(r.display.scope, /over Archipelago · osm/);
});

test('analyst: an ambiguous region asks instead of counting', async () => {
  const engine = makeAreaEngine({
    resolveRegionRing: async () => ({
      ok: false,
      needsClarification: true,
      candidates: [
        { candidateId: 'osm:r1', name: 'Georgia', level: 'country' },
      ],
      error: '"Georgia" matches 2 places — ask which one.',
    }),
  });
  const r = await engine.query({
    layers: ['flights'],
    scope: { kind: 'region', name: 'Georgia' },
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'NEEDS_CLARIFICATION');
  assert.equal(r.candidates.length, 1);
  assert.match(
    r.then,
    /resolve_area.*candidateId.*analyst_query.*kind.*area/,
    'the model gets a route back',
  );
  assert.equal(engine.hasMemory(), false);
});

test('analyst: region lookup receives the caller lifetime signal', async () => {
  const controller = new AbortController();
  let received;
  const engine = makeAreaEngine({
    resolveRegionRing: async (_name, options) => {
      received = options?.signal;
      return { error: 'region-timeout' };
    },
  });
  const result = await engine.query(
    {
      layers: ['flights'],
      scope: { kind: 'region', name: 'Signal Region' },
    },
    { signal: controller.signal },
  );
  assert.equal(received, controller.signal);
  assert.equal(result.code, 'region-timeout');
});

test('analyst: area and region scopes carry their level for the card; view and radius do not', async () => {
  const prepared = prepareArea([[box(-100, 28, -94, 33)]]);
  const engine = makeAreaEngine({
    resolveRegionRing: async () => ({ ...TEXLAND, level: 'natural' }),
    resolveAreaScope: async ({ areaId }) => ({
      ok: true,
      area: { areaId, name: 'Georgia', level: 'admin1', prepared },
    }),
  });
  const level = async (scope) =>
    (await engine.query({ layers: ['flights'], scope })).display.areaLevel;
  assert.equal(await level({ kind: 'region', name: 'Texland' }), 'natural');
  assert.equal(
    await level({ kind: 'area', areaId: 'ne:state:georgia' }),
    'admin1',
  );
  assert.equal(await level({ kind: 'view' }), undefined);
  assert.equal(await level({ kind: 'radius', km: 50 }), undefined);
});

test('analyst: an area scope counts inside the stored handle and names it', async () => {
  const prepared = prepareArea([[box(-99, 30, -97.5, 31)]]);
  const seen = [];
  const engine = makeAreaEngine({
    resolveAreaScope: async (scope) => {
      seen.push(scope);
      if (scope.kind === 'area' && scope.areaId === 'osm:r42')
        return {
          ok: true,
          area: {
            areaId: 'osm:r42',
            name: 'Hill Country',
            prepared,
            source: 'osm',
          },
        };
      if (scope.kind === 'drawn')
        return {
          ok: true,
          area: {
            areaId: 'anno:anno-7',
            name: 'the drawn area',
            prepared,
            source: 'drawn',
          },
        };
      return { ok: false, code: 'AREA_UNKNOWN', error: 'No such area' };
    },
  });
  const fires = await engine.query({
    layers: ['local-firms'],
    scope: { kind: 'area', areaId: 'osm:r42' },
  });
  assert.equal(fires.ok, true);
  assert.equal(fires.count, 2);
  assert.equal(fires.scopeLabel, 'inside Hill Country');
  assert.equal(fires.areaId, 'osm:r42');
  assert.equal(fires.coverage.scope, 'area:osm:r42');
  const followUp = await engine.query({ followUp: true, limit: 1 });
  assert.equal(followUp.scopeLabel, 'inside Hill Country');
  assert.match(followUp.display.scope, /inside Hill Country/);
  assert.equal(followUp.coverage.scope, 'area:osm:r42');
  assert.equal(followUp.areaId, 'osm:r42');
  const drawn = await engine.query({
    layers: ['flights'],
    scope: { kind: 'drawn' },
  });
  assert.equal(drawn.ok, true);
  assert.equal(drawn.count, 2, 'SWA1 and GND1 sit inside the drawn box');
  const missing = await engine.query({
    layers: ['flights'],
    scope: { kind: 'area', areaId: 'osm:r0' },
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'AREA_UNKNOWN');
  assert.deepEqual(
    seen.map((s) => s.kind),
    ['area', 'drawn', 'area'],
  );
});

test('analyst: an area scope superseded while resolving is cancelled and leaves no memory', async () => {
  let current = true;
  const engine = makeAreaEngine({
    resolveAreaScope: async () => {
      current = false; // a newer turn arrived while the area was looked up
      return {
        ok: true,
        area: { name: 'X', prepared: prepareArea([[box(-100, 28, -94, 33)]]) },
      };
    },
  });
  const r = await engine.query(
    { layers: ['flights'], scope: { kind: 'annotation' } },
    { isCurrent: () => current },
  );
  assert.equal(r.code, 'CANCELLED');
  assert.equal(engine.hasMemory(), false);
});

test('analyst: without an area provider the area scopes refuse plainly', async () => {
  const r = await makeAreaEngine().query({
    layers: ['flights'],
    scope: { kind: 'drawn' },
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'AREA_UNAVAILABLE');
});

test('a follow-up on handed-off places keeps the area they were found in', async () => {
  const rows = [
    {
      id: 'node/1',
      lat: 27.7,
      lon: 85.3,
      name: 'Bir Hospital',
      kind: 'hospital',
      emergency: 'yes',
    },
    {
      id: 'node/2',
      lat: 27.71,
      lon: 85.31,
      name: 'Teaching Hospital',
      kind: 'hospital',
      emergency: 'no',
    },
  ];
  const engine = createAnalystEngine({
    getRecords: (key) => (key === 'osm-places' ? rows : []),
    resolveRegionRing: async () => null,
    getViewContext: () => ({ lat: 27.7, lon: 85.3, viewRadiusKm: 20 }),
  });
  assert.equal(
    engine.remember('osm-places', rows, {
      presentation: {
        scopeLabel: 'inside Kathmandu',
        coverageScope: 'area:area-1',
        areaId: 'area-1',
      },
    }),
    true,
  );
  const result = await engine.query({
    layers: ['osm-places'],
    followUp: true,
    filters: [{ field: 'emergency', op: 'eq', value: 'yes' }],
  });
  assert.equal(result.count, 1);
  assert.equal(result.scopeLabel, 'inside Kathmandu');
  assert.equal(result.coverage.scope, 'area:area-1');
});

test('a follow-up on a capped handed-off set is not complete', async () => {
  const rows = [
    {
      id: 'node/1',
      lat: 27.7,
      lon: 85.3,
      name: 'Bir Hospital',
      kind: 'hospital',
      emergency: 'yes',
    },
  ];
  const engine = createAnalystEngine({
    getRecords: (key) => (key === 'osm-places' ? rows : []),
    resolveRegionRing: async () => null,
    getViewContext: () => ({ lat: 27.7, lon: 85.3, viewRadiusKm: 20 }),
  });
  engine.remember('osm-places', rows, { truncated: true });
  const result = await engine.query({ layers: ['osm-places'], followUp: true });
  assert.equal(result.count, 1);
  assert.equal(result.complete, false);
  assert.equal(result.coverage.records.truncated, true);
  assert.equal(result.coverage.records.total, null, 'the true size is unknown');
});

test('analyst: a follow-up after a radius around a place measures from that place', async () => {
  // The camera is parked far from the given place (Oregon vs Austin).
  const eng = makeContactsEngine(null);
  const center = { lat: 30.2, lon: -97.7 };
  const first = await eng.query({
    layers: ['flights'],
    scope: { kind: 'radius', km: 250, center },
    sortBy: 'distance',
  });
  assert.equal(first.ok, true);
  assert.equal(first.items[0].id, 'SWA1');
  assert.equal(first.items[0].distanceKm, 0);
  const next = await eng.query({ followUp: true, sortBy: 'distance' });
  assert.equal(next.ok, true);
  assert.deepEqual(
    next.items.map((item) => [item.id, item.distanceKm]),
    first.items.map((item) => [item.id, item.distanceKm]),
  );
});
