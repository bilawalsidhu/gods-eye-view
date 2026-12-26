import { createSurfaceServices } from './surfaceServices.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APPLICATION_LAYER_METADATA,
  createApplicationCatalog,
} from './constructCatalog.js';
import { createApplicationFlights } from './layers/flights.js';
import { createApplicationVessels } from './layers/aisLiveVessels.js';
import { createApplicationTransit } from './layers/transit.js';
import { createApplicationRail } from './layers/rail.js';
import { createApplicationSatellites } from './layers/satellites.js';
import { createApplicationMilitary } from './layers/militaryFlights.js';
import { createApplicationBikeshare } from './layers/bikeshare.js';
import { createApplicationTraffic } from './layers/traffic.js';
import { createApplicationCctv } from './layers/cctv.js';
import { createStandaloneLayerSources } from '../standalone/layerSources.js';
import { catalogControlServices } from './catalog.js';
import { LayerLifecycle } from '../data/lifecycle.js';
import { fakeStreetLevelProvider } from '../testSupport/streetLevelFakes.mjs';
import { worldClock } from '../time/worldClock.js';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';
import { fakeInput } from '../input/testDoubles.mjs';

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function fixtureSources(ids, calls) {
  const sources = createStandaloneLayerSources();
  sources.military = {
    getSnapshot: async () => {
      throw new Error('Use identity acquisition');
    },
    async getIdentities(_query, { signal }) {
      calls.push(signal);
      return ids;
    },
  };
  return sources;
}

test('catalogs construct distinct layers and classification from their supplied source', async (t) => {
  const a = new AbortController();
  const b = new AbortController();
  t.after(() => {
    a.abort();
    b.abort();
    worldClock.goLive();
  });
  const callsA = [];
  const callsB = [];
  const first = createApplicationCatalog({
    sources: fixtureSources(['abc123'], callsA),
    signal: a.signal,
    surface: fixtureSurface(a.signal),
  });
  const second = createApplicationCatalog({
    sources: fixtureSources(['def456'], callsB),
    signal: b.signal,
    surface: fixtureSurface(b.signal),
  });
  const ids = first.layers.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length, 'layer ids are unique');
  assert.deepEqual(
    [...ids].sort(),
    APPLICATION_LAYER_METADATA.map(({ id }) => id).sort(),
    'every constructed layer has one serialization row and no row is orphaned',
  );
  assert.ok(first.get('local-adsb'), 'Local ADS-B is registered');
  assert.deepEqual(
    first.metadata.find(({ id }) => id === 'osm-places'),
    { id: 'osm-places', disposition: 'local-only' },
    'voice search results never enter share links or stored state',
  );
  assert.deepEqual(
    first.metadata.find(({ id }) => id === 'local-adsb'),
    { id: 'local-adsb', disposition: 'local-only' },
    'the hardware-local layer is never serialized into links',
  );
  assert.notEqual(first.weatherClock, second.weatherClock);
  // Time moves on the world clock, which the catalog's weather clock follows.
  assert.equal(first.weatherClock.world, worldClock);
  worldClock.seek(Date.parse('2026-09-21T12:00:00.000Z'));
  await flush();
  assert.match(
    first.get('wind').getRowControls().info,
    /Forecast · does not follow history/,
  );
  assert.equal(second.get('wind').getRowControls().summary.status, null);
  for (const id of ['weather-radar', 'weather-satellite', 'weather-lightning'])
    assert.equal(
      first.get(id).getDiagnostics().clock.target,
      '2026-09-21T12:00:00.000Z',
    );
  assert.ok(first.get('fire-perimeters'));
  assert.ok(first.get('gnss-integrity'));
  assert.ok(first.get('s2-ghostmaps'));
  assert.ok(first.get('drone-airspace'));
  assert.ok(first.get('news'));
  assert.ok(first.get('transit'));
  const order = first.layers.map(({ id }) => id);
  assert.deepEqual(
    order.slice(order.indexOf('traffic'), order.indexOf('directions') + 1),
    ['traffic', 'cctv', 'radio', 'transit', 'bikeshare', 'directions'],
  );
  assert.ok(first.get('bhote-koshi-2026'));
  assert.ok(first.get('bhote-koshi-locator'));
  const lifecycle = new LayerLifecycle({});
  for (const layer of first.layers) lifecycle.register(layer);
  const rows = lifecycle.getAll();
  for (const id of ['bhote-koshi-2026', 'bhote-koshi-locator']) {
    assert.equal(
      rows.find((row) => row.id === id)?.showInTogglePanel,
      false,
      `${id} remains registered for Scenes but is absent from Data Layers`,
    );
    assert.equal(typeof first.get(id).enable, 'function');
    assert.equal(typeof first.get(id).setParams, 'function');
  }
  assert.equal(
    rows.find((row) => row.id === 'flights')?.showInTogglePanel,
    true,
    'ordinary data layer entries remain visible',
  );
  assert.deepEqual(
    first.layers.map(({ id }) => id),
    second.layers.map(({ id }) => id),
  );
  for (const layer of first.layers)
    assert.notEqual(layer, second.get(layer.id));
  assert.equal(
    catalogControlServices(first).satellitesLayer,
    first.get('satellites'),
  );
  assert.equal(callsA.length, 0, 'construction must not acquire');
  await first.militaryRegistry.refreshMilitaryRegistryIfStale();
  await second.militaryRegistry.refreshMilitaryRegistryIfStale();
  assert.equal(first.militaryRegistry.isMilitaryIcao('abc123'), true);
  assert.equal(first.militaryRegistry.isMilitaryIcao('def456'), false);
  assert.equal(second.militaryRegistry.isMilitaryIcao('def456'), true);
  a.abort();
  worldClock.seek(Date.parse('2026-09-21T13:00:00.000Z'));
  await flush();
  assert.equal(
    first.weatherClock.getState().target,
    '2026-09-21T12:00:00.000Z',
    'an aborted catalog no longer follows the world clock',
  );
  assert.equal(
    second.weatherClock.getState().target,
    '2026-09-21T13:00:00.000Z',
  );
  assert.equal(callsA[0].aborted, true);
  assert.equal(first.militaryRegistry.isMilitaryIcao('abc123'), false);
  assert.equal(callsB[0].aborted, false);
  assert.equal(second.militaryRegistry.isMilitaryIcao('def456'), true);
});

test('invalid or already cancelled construction fails before classification can acquire', () => {
  const lifetime = new AbortController();
  assert.throws(
    () =>
      createApplicationCatalog({
        sources: { flights: {} },
        signal: lifetime.signal,
        surface: fixtureSurface(lifetime.signal),
      }),
    /catalog source/,
  );
  lifetime.abort();
  assert.throws(
    () =>
      createApplicationCatalog({
        sources: createStandaloneLayerSources(),
        signal: lifetime.signal,
      }),
    { name: 'AbortError' },
  );
});

function fixtureSurface(signal) {
  return createSurfaceServices({
    terrainSource: { getHeights: async () => [] },
    signal,
    eventTarget: null,
  });
}

test('Mapillary can be omitted or replaced without changing catalog membership', (t) => {
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const sources = fixtureSources([], []);
  delete sources.mapillary;
  const options = {
    sources,
    signal: lifetime.signal,
    surface: fixtureSurface(lifetime.signal),
  };
  const catalog = createApplicationCatalog(options);
  assert.deepEqual(
    catalog.layers.map(({ id }) => id),
    createApplicationCatalog({
      ...options,
      sources: fixtureSources([], []),
    }).layers.map(({ id }) => id),
  );
  assert.deepEqual(catalog.get('street-level').providerIds, []);
  assert.equal(
    catalogControlServices(catalog).streetLevelLayer,
    catalog.get('street-level'),
  );
  assert.match(
    catalog.get('street-level').getUIState().coverage.hint,
    /No street-level imagery providers/,
  );
  const provider = fakeStreetLevelProvider({
    id: 'example',
    pickPrefix: 'example:',
  });
  const replacement = createApplicationCatalog({
    ...options,
    streetLevelProviders: [provider],
  });
  assert.deepEqual(replacement.get('street-level').providerIds, ['example']);
  assert.deepEqual(replacement.metadata, catalog.metadata);
  assert.equal(provider.calls.activate, 0, 'construction must not acquire');
  assert.deepEqual(
    createApplicationCatalog({
      ...options,
      sources: fixtureSources([], []),
      streetLevelProviders: [],
    }).get('street-level').providerIds,
    [],
  );
  assert.throws(
    () =>
      createApplicationCatalog({
        ...options,
        sources: { ...sources, mapillary: {} },
      }),
    /Mapillary source/,
  );
});

test('a GNSS integrity source can set the layer evidence window', (t) => {
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const gnssLayer = (descriptor) => {
    const sources = fixtureSources([], []);
    sources['gnss-integrity'] = {
      getSnapshot: async () => ({}),
      ...descriptor,
    };
    return createApplicationCatalog({
      sources,
      signal: lifetime.signal,
      surface: fixtureSurface(lifetime.signal),
    }).get('gnss-integrity');
  };
  const shows = (layer, minutes) => {
    assert.equal(layer.provenance.window.minutes, minutes);
    const { info } = layer.getRowControls();
    assert.match(info, new RegExp(`visited views over ${minutes} min`));
  };
  shows(gnssLayer({ windowMs: 65 * 60_000 }), 65);
  shows(gnssLayer({}), 30);
  for (const windowMs of [
    undefined,
    null,
    NaN,
    Infinity,
    0,
    -60_000,
    '3600000',
  ])
    assert.equal(
      gnssLayer({ windowMs }).provenance.window.minutes,
      30,
      `${String(windowMs)} falls back to the default`,
    );
});

test("a host's air-quality field source reaches the layer; standalone asks its own server", async (t) => {
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const airQuality = (field) => {
    const sources = fixtureSources([], []);
    sources['air-quality'] = { getSnapshot: async () => [] };
    if (field !== undefined) sources['air-quality-field'] = field;
    const layer = createApplicationCatalog({
      sources,
      signal: lifetime.signal,
      surface: fixtureSurface(lifetime.signal),
    }).get('air-quality');
    const viewer = {};
    bindFakeDraw(viewer);
    layer.init(viewer);
    t.after(() => layer.destroy());
    return layer;
  };
  const asked = [];
  const layer = airQuality({
    getManifest: async (options) => {
      asked.push(options);
      throw Object.assign(new Error('none'), { code: 'not_configured' });
    },
    getStep: async () => assert.fail('no step without a run'),
  });
  layer.enable();
  await flush();
  assert.equal(asked.length, 1);
  // The standalone default asks the local server's field route; removed,
  // the layer has none to ask.
  const fieldAsks = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).startsWith('/api/air-quality/field')) fieldAsks.push(url);
    throw new Error('offline');
  });
  airQuality(undefined).enable();
  await flush();
  assert.deepEqual(fieldAsks, ['/api/air-quality/field/manifest']);
  airQuality(null).enable();
  await flush();
  assert.deepEqual(fieldAsks, ['/api/air-quality/field/manifest']);
  const standalone = createStandaloneLayerSources()['air-quality-field'];
  assert.equal(typeof standalone.getManifest, 'function');
  assert.equal(typeof standalone.getStep, 'function');
  assert.throws(
    () => airQuality({ getManifest: async () => ({}) }),
    /getManifest and getStep/,
  );
});

test('perimeterOptions reach Fire Perimeters: inciweb false never asks InciWeb', async (t) => {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const sources = fixtureSources([], []);
  sources['fire-perimeters'] = {
    getSnapshot: async () => ({
      at: null,
      fetchedAt: null,
      stale: false,
      revision: 'r',
      note: null,
      fires: [],
      pieces: [],
    }),
  };
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(String(url));
    return Response.json([]);
  });
  const viewer = { scene: { pick: () => null } };
  bindFakeDraw(viewer);
  const input = fakeInput(viewer);
  const layer = createApplicationCatalog({
    sources,
    signal,
    surface: fixtureSurface(signal),
    perimeterOptions: { inciweb: false, inputFor: () => input.input },
  }).get('fire-perimeters');
  t.after(() => {
    layer.destroy();
    input.destroy();
    lifetime.abort();
    worldClock.goLive();
  });
  layer.init(viewer);
  layer.enable(viewer);
  assert.equal(await layer.update(viewer), true);
  await new Promise(setImmediate);
  assert.deepEqual(
    requested.filter((url) => url.includes('inciweb')),
    [],
  );
});

test('a host builds the Flights and Vessels layers itself with the arguments the catalog would use', (t) => {
  const signal = new AbortController();
  t.after(() => signal.abort());
  const seen = {};
  const own = (id, build) => (args) => {
    seen[id] = args;
    return build(args);
  };
  const sources = fixtureSources([], []);
  const placement = {
    layer: (kind) => (kind === 'aircraft' ? { place: () => null } : null),
  };
  const catalog = createApplicationCatalog({
    sources,
    signal: signal.signal,
    surface: fixtureSurface(signal.signal),
    placement,
    layerFactories: {
      flights: own('flights', createApplicationFlights),
      vessels: own('vessels', createApplicationVessels),
    },
  });
  assert.equal(seen.flights.source, sources.flights);
  assert.equal(seen.vessels.source, sources.vessels);
  assert.ok(seen.flights.surface && seen.flights.militaryRegistry);
  assert.equal(typeof seen.vessels.displayParams, 'function');
  assert.equal(catalog.get('flights')?.id, 'flights');
  // The provider each guarded placement was made from, for a host that guards it itself.
  assert.equal(seen.flights.placementProvider, placement);
  assert.equal(seen.vessels.placementProvider, placement);
  assert.equal(typeof seen.flights.placement.place, 'function');
});

test('a host builds the Transit and Rail layers itself with the arguments the catalog would use', (t) => {
  const signal = new AbortController();
  t.after(() => signal.abort());
  const seen = {};
  const own = (id, build) => (args) => {
    seen[id] = args;
    return build(args);
  };
  const sources = fixtureSources([], []);
  const catalog = createApplicationCatalog({
    sources,
    signal: signal.signal,
    surface: fixtureSurface(signal.signal),
    layerFactories: {
      transit: own('transit', createApplicationTransit),
      rail: own('rail', createApplicationRail),
    },
  });
  assert.equal(seen.transit.source, sources.transit);
  assert.equal(seen.rail.source, sources.rail);
  assert.ok(seen.transit.surface && seen.rail.surface);
  assert.equal(typeof seen.transit.displayParams, 'function');
  assert.ok(Object.hasOwn(seen.rail, 'placementProvider'));
  assert.equal(catalog.get('transit')?.id, 'transit');
  assert.equal(catalog.get('rail')?.id, 'rail');
});

test('a host builds the Satellites layer itself with the arguments the catalog would use', (t) => {
  const signal = new AbortController();
  t.after(() => signal.abort());
  let seen = null;
  const sources = fixtureSources([], []);
  const catalog = createApplicationCatalog({
    sources,
    signal: signal.signal,
    surface: fixtureSurface(signal.signal),
    layerFactories: {
      satellites: (args) => {
        seen = args;
        return createApplicationSatellites(args);
      },
    },
  });
  assert.equal(seen.source, sources.satellites);
  assert.ok(Object.hasOwn(seen, 'placementProvider'));
  assert.equal(catalog.get('satellites')?.id, 'satellites');
});

test('a host builds the Military layer itself with the arguments the catalog would use', (t) => {
  const signal = new AbortController();
  t.after(() => signal.abort());
  let seen = null;
  const sources = fixtureSources([], []);
  const placement = {
    layer: (kind) => (kind === 'military' ? { place: () => null } : null),
  };
  const catalog = createApplicationCatalog({
    sources,
    signal: signal.signal,
    surface: fixtureSurface(signal.signal),
    placement,
    layerFactories: {
      military: (args) => {
        seen = args;
        return createApplicationMilitary(args);
      },
    },
  });
  assert.equal(seen.source, sources.military);
  assert.ok(seen.surface && seen.militaryRegistry);
  assert.equal(seen.placementProvider, placement);
  assert.equal(typeof seen.placement.place, 'function');
  assert.equal(catalog.get('military')?.id, 'military');
});

test('a host builds the Bikeshare layer itself with the arguments the catalog would use', (t) => {
  const signal = new AbortController();
  t.after(() => signal.abort());
  let seen = null;
  const sources = fixtureSources([], []);
  const catalog = createApplicationCatalog({
    sources,
    signal: signal.signal,
    surface: fixtureSurface(signal.signal),
    layerFactories: {
      bikeshare: (args) => {
        seen = args;
        return createApplicationBikeshare(args);
      },
    },
  });
  assert.equal(seen.source, sources.bikeshare);
  assert.ok(seen.surface);
  assert.ok(Object.hasOwn(seen, 'placementProvider'));
  assert.equal(catalog.get('bikeshare')?.id, 'bikeshare');
});

test('a host builds the Traffic layer itself with the arguments the catalog would use', (t) => {
  const signal = new AbortController();
  t.after(() => signal.abort());
  let seen = null;
  const sources = fixtureSources([], []);
  const catalog = createApplicationCatalog({
    sources,
    signal: signal.signal,
    surface: fixtureSurface(signal.signal),
    layerFactories: {
      traffic: (args) => {
        seen = args;
        return createApplicationTraffic(args);
      },
    },
  });
  assert.equal(seen.source, sources.traffic);
  assert.ok(seen.surface);
  assert.ok(Object.hasOwn(seen, 'placementProvider'));
  assert.equal(catalog.get('traffic')?.id, 'traffic');
});

test('a host builds the CCTV layer itself with the arguments the catalog would use', (t) => {
  const signal = new AbortController();
  t.after(() => signal.abort());
  let seen = null;
  const presentation = { markerMode: 'glow' };
  const sources = fixtureSources([], []);
  const catalog = createApplicationCatalog({
    sources,
    signal: signal.signal,
    surface: fixtureSurface(signal.signal),
    layerPresentation: { cctv: presentation },
    layerFactories: {
      cctv: (args) => {
        seen = args;
        return createApplicationCctv(args);
      },
    },
  });
  assert.equal(seen.source, sources.cctv);
  assert.ok(seen.surface);
  assert.equal(seen.presentation, presentation);
  assert.ok(Object.hasOwn(seen, 'placementProvider'));
  assert.equal(catalog.get('cctv')?.id, 'cctv');
});

test('a layer declares its provider as its source, never a feed state its row adds', async (t) => {
  // The row appends the feed's state itself ("NASA FIRMS · LIVE · updated
  // 2m ago"); a source that already says LIVE reads it twice.
  const { FEED_STATE_LABEL_KEYS } = await import('../ui/layerRowState.js');
  const { LayerPanel } = await import('../ui/layerPanel.js');
  const signal = new AbortController();
  t.after(() => signal.abort());
  const catalog = createApplicationCatalog({
    sources: fixtureSources([], []),
    signal: signal.signal,
    surface: fixtureSurface(signal.signal),
  });
  const states = new Set(
    ['LIVE', 'STALE', ...Object.values(FEED_STATE_LABEL_KEYS)].map((word) =>
      word.toUpperCase(),
    ),
  );
  for (const layer of catalog.layers) {
    const source = typeof layer.source === 'string' ? layer.source : '';
    const words = source.split(' · ').map((part) => part.trim().toUpperCase());
    assert.ok(
      !words.some((word) => states.has(word)),
      `${layer.id} source "${source}" names a feed state`,
    );
  }
  const firms = catalog.get('local-firms');
  assert.equal(firms.source, 'NASA FIRMS');
  const meta = LayerPanel.prototype._buildMetaText({
    id: firms.id,
    source: firms.source,
    enabled: true,
    stats: {
      lastUpdate: Date.now() - 120_000,
      loadingLabel: 'LIVE · updated 2m ago',
    },
  });
  assert.equal(meta, 'NASA FIRMS · LIVE · updated 2m ago');
});
