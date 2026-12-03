import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantLocation } from './assistantLocation.js';
import { SATELLITE_NEARBY_LAYERS } from './spotConditions.js';
import { readPanelContext } from './panelContext.js';
import { boundedToolResult } from '../voice/textProtocol.js';
import { formatNumber, setLocale, t } from '../i18n/index.js';

const noHazards = async () => ({ rows: [], failed: [] });
function cards(over = {}) {
  return {
    card: null,
    view: { center: { lat: 10, lon: 20 } },
    liveLayers: () => [],
    valueAt: () => undefined,
    layerModule: () => null,
    sourceOf: () => null,
    readWeather: async () => null,
    nearbyLayers: () => [],
    inspectorRows: [],
    readViewContextShown: () => false,
    inView: () => [],
    inspectorGroups: () => [],
    get panelSurface() {
      return this.card ? 'item' : 'view';
    },
    viewWeather: null,
    ...over,
  };
}
const opts = (o = {}) => ({
  hazards: noHazards,
  waitMs: 50,
  radiusKm: 250,
  lastLoaded: { recent: () => null },
  ...o,
});

test('the assistant returns the localized fact that matched an item search', async (testContext) => {
  setLocale('ru');
  testContext.after(() => setLocale('en'));
  const label = t('Depth');
  const value = t('{n} km', { n: formatNumber(10.5) });
  const c = cards({
    card: {
      key: 'earthquakes:one',
      layerId: 'earthquakes',
      identity: { id: 'one' },
      facts: [
        {
          label: 'Depth',
          value: '10.5 km',
          words: { text: '{n} km', values: { n: 10.5 } },
        },
      ],
    },
  });
  assert.notEqual(label, 'Depth');
  assert.notEqual(value, '10.5 km');
  const panel = await readPanelContext(c, opts({ query: label.toLowerCase() }));
  assert.deepEqual(panel.item.facts, [{ label, value }]);
});

test('item layers without a point reading take no field slot', async () => {
  const items = Array.from({ length: 8 }, (_, i) => ({
    id: `items${i}`,
    name: `Items ${i}`,
  }));
  const c = cards({
    liveLayers: () => [...items, { id: 'wind', name: 'Wind' }],
    valueAt: (id) => (id === 'wind' ? { value: '12 km/h from NW' } : undefined),
  });
  const panel = await readPanelContext(c, opts());
  const ids = panel.view.fields.map((f) => f.layerId);
  assert.ok(ids.includes('wind'), `wind missing; fields: ${ids.join(',')}`);
});

test('wind forecast is a model estimate, not an observation', async () => {
  const c = cards({
    liveLayers: () => [{ id: 'wind', name: 'Wind' }],
    valueAt: () => ({
      value: '12 km/h from NW',
      detail: 'GFS forecast · 12:00',
      at: Date.UTC(2026, 11, 3, 12),
    }),
  });
  const panel = await readPanelContext(c, opts());
  const wind = panel.view.fields[0];
  assert.equal(wind.observedAtMs, null);
  assert.equal(wind.validAtMs, Date.UTC(2026, 11, 3, 12));
  assert.equal(wind.modelEstimate, true, JSON.stringify(wind));
});

test('a standalone mission shown over a followed card is the panel subject', async () => {
  const c = cards({
    panelSurface: 'mission',
    card: {
      key: 'flights:abc',
      layerId: 'flights',
      identity: { id: 'abc' },
      title: 'UAL1',
      lat: 30,
      lon: -97,
    },
  });
  const missions = {
    enabled: true,
    mission: { id: 'm1', title: 'Starlink 12', lat: 28.5, lon: -80.6 },
  };
  const panel = await readPanelContext(c, opts({ missions }));
  assert.equal(panel.shows, 'mission');
});

test('an item photo exports its photographer alongside the licence and link', async () => {
  const photo = {
    src: 'https://example.org/photo.jpg',
    photographer: 'A. Rivera',
    licence: 'CC BY',
    link: 'https://example.org/photo',
  };
  const c = cards({
    card: { key: 'flights:abc', layerId: 'flights', title: 'UAL1', photo },
  });
  const { item } = await readPanelContext(c, opts());
  assert.deepEqual(item.photo, {
    photographer: photo.photographer,
    licence: photo.licence,
    link: photo.link,
  });
});

test('a withheld card position is neither exported nor read at', async () => {
  const asked = [];
  const c = cards({
    card: {
      key: 'local-adsb:a1',
      layerId: 'local-adsb',
      identity: { id: 'a1' },
      title: 'N123',
      lat: 47.61234,
      lon: -122.33456,
    },
    locationWithheld: true,
    readWeather: async (lat, lon) => {
      asked.push([lat, lon]);
      return null;
    },
  });
  const panel = await readPanelContext(
    c,
    opts({
      hazards: async () => {
        asked.push('hazards');
        return null;
      },
    }),
  );
  assert.equal(panel.conditions, null);
  assert.equal(panel.item.lat, null, 'lat exported');
  assert.deepEqual(asked, [], 'weather read at the withheld point');
});

test('an enabled satellite subset tile uses the loaded count, as Inspect does', async () => {
  const now = Date.now();
  const c = cards({
    layerModule: () => ({ getAnalystRecords: () => [] }),
    inspectorRows: [
      {
        id: 'satellites',
        name: 'Satellites',
        enabled: true,
        stats: { count: 8, lastUpdate: now - 60_000 },
      },
    ],
  });
  const counts = {
    state: { counts: { satellites: { count: 1000, at: now - 3_600_000 } } },
  };
  const panel = await readPanelContext(c, opts({ counts, now }));
  assert.equal(
    panel.view.countTiles[0].count,
    8,
    JSON.stringify(panel.view.countTiles[0]),
  );
});

test('Inspect search hides unrelated worldwide count tiles', async () => {
  const now = Date.now();
  const flights = {
    id: 'flights',
    name: 'Flights',
    enabled: true,
    stats: { count: 40, lastUpdate: now },
  };
  const c = cards({
    scopeTier: { globe: true },
    liveLayers: () => [flights],
    inspectorRows: [flights],
  });
  const counts = { state: { counts: { flights: { count: 1700, at: now } } } };
  const unfiltered = await readPanelContext(
    c,
    opts({ counts, now, query: '' }),
  );
  assert.equal(unfiltered.view.countTiles[0].count, 1700);
  const searched = await readPanelContext(
    c,
    opts({ counts, now, query: 'no match' }),
  );
  assert.equal(searched.searchActive, true);
  assert.deepEqual(searched.view.layers, []);
  assert.deepEqual(searched.view.countTiles, []);
});

test('a satellite card does not ask for the closest-flights fallback', async () => {
  let asked = null;
  const c = cards({
    card: {
      kind: 'satellite',
      key: 'satellites:25544',
      layerId: 'satellites',
      identity: { id: '25544' },
      title: 'SAT',
      lat: 10,
      lon: 20,
    },
    satellite: () => ({ sensor: { swathKm: 100 } }),
    nearbyLayers: (lat, lon, o) => {
      asked = o;
      return [];
    },
  });
  await readPanelContext(c, opts());
  assert.equal(asked.radiusKm, 50);
  assert.deepEqual(asked.beyondLayers, SATELLITE_NEARBY_LAYERS);
  assert.equal(
    asked.closestFlights,
    false,
    `radius ${asked.radiusKm}, closestFlights ${asked.closestFlights}`,
  );
});

test('a remembered record inside the radius counts as nearby', async () => {
  const module = {
    getSeenRecords: () => [{ id: 'i1', name: 'Base', lat: 10.027, lon: 20 }],
  };
  const c = cards({
    card: {
      key: 'places:p',
      layerId: 'places',
      identity: { id: 'p' },
      title: 'Place',
      lat: 10,
      lon: 20,
    },
    liveLayers: () => [{ id: 'military-installations' }],
    nearbyLayers: () => [
      {
        layerId: 'military-installations',
        layerName: 'Installations',
        scope: 'nearby',
        count: 0,
        items: [],
        beyond: [],
      },
    ],
    layerModule: (id) => (id === 'military-installations' ? module : null),
  });
  const panel = await readPanelContext(c, opts({ radiusKm: 25 }));
  const list = panel.conditions.nearby[0];
  assert.equal(list.count, 1);
  assert.equal(list.items.length, 1, JSON.stringify(list));
});

test('an obscured sighting distance is marked approximate', async () => {
  const record = { id: 'w1', lat: 10.1, lon: 20.1, obscured: true };
  const c = cards({
    card: {
      key: 'places:p',
      layerId: 'places',
      identity: { id: 'p' },
      title: 'Place',
      lat: 10,
      lon: 20,
    },
    liveLayers: () => [{ id: 'wildlife-sightings' }],
    layerModule: () => ({ getAnalystRecords: () => [record] }),
    nearbyLayers: () => [
      {
        layerId: 'wildlife-sightings',
        scope: 'nearby',
        count: 1,
        items: [
          {
            title: 'Lynx',
            distanceKm: 1.234,
            identity: {
              layerId: 'wildlife-sightings',
              id: 'w1',
              record,
            },
          },
        ],
        beyond: [],
      },
    ],
  });
  const panel = await readPanelContext(c, opts());
  const row = panel.conditions.nearby[0].items[0];
  assert.equal(row.approximate, true);
});

test('a nearby sighting is withheld if its position becomes unconfirmed while the scene settles', async () => {
  const layerId = 'wildlife-sightings';
  const record = { id: 'observation', lat: 10, lon: 20 };
  const group = {
    layerId,
    count: 1,
    scope: 'nearby',
    items: [
      {
        title: 'Observation',
        distanceKm: 1,
        identity: { layerId, id: record.id, record },
      },
    ],
  };
  let current = record;
  let finish;
  const ready = new Promise((resolve) => {
    finish = resolve;
  });
  const c = cards({
    card: { key: 'places:spot', layerId: 'places', lat: 10, lon: 20 },
    liveLayers: () => [{ id: layerId }],
    layerModule: () => ({ getAnalystRecords: () => [current] }),
    nearbyLayers: () => [group],
  });
  const pending = readPanelContext(c, opts({ ready }));
  await new Promise((resolve) => setImmediate(resolve));
  current = { ...record, positionUnconfirmed: true };
  finish();
  assert.deepEqual(await pending, { shows: 'changed', searchActive: false });
});

test('a lost aircraft card says it left the feed', async () => {
  const c = cards({
    lost: true,
    card: {
      key: 'flights:abc',
      layerId: 'flights',
      identity: { id: 'abc' },
      title: 'UAL1',
      observedAgeMs: 10_000,
    },
  });
  const panel = await readPanelContext(c, opts());
  assert.equal(panel.item.lost, true);
  assert.equal(panel.item.observedAgeMs, null);
});

test('a dense card panel survives the typed-chat tool budget', async () => {
  const long = (s) => `${s} ${'Ä'.repeat(60)}`;
  const row = (l, i, d) => ({
    title: long(`${l} row ${i}`),
    distanceKm: d,
    identity: { layerId: l, id: `${l}-${i}-abcdef` },
  });
  const groups = Array.from({ length: 8 }, (_, g) => ({
    layerId: `layer${g}`,
    layerName: `Layer ${g}`,
    scope: 'nearby',
    count: 40,
    items: Array.from({ length: 5 }, (_, i) => row(`layer${g}`, i, i + 1)),
    beyond: Array.from({ length: 5 }, (_, i) =>
      row(`layer${g}`, i + 5, 300 + i),
    ),
  }));
  const c = cards({
    card: {
      key: 'places:p',
      layerId: 'places',
      identity: { id: 'p' },
      title: long('Place'),
      lat: 10,
      lon: 20,
      facts: Array.from({ length: 12 }, (_, i) => ({
        label: `Fact ${i}`,
        value: long('value'),
      })),
    },
    liveLayers: () => groups.map(({ layerId }) => ({ id: layerId })),
    nearbyLayers: () => groups,
  });
  const panel = await readPanelContext(c, opts());
  const result = {
    ok: true,
    action: 'get_entity_context',
    scope: 'selected',
    scene: { place: 'x' },
    selected: { name: 'Place' },
    panel,
  };
  const bytes = Buffer.byteLength(JSON.stringify(result));
  assert.equal(panel.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(panel)) <= 6000);
  assert.ok(panel.conditions.nearby.every((group) => group.items?.length));
  const bounded = boundedToolResult(result);
  assert.notEqual(
    bounded.panel,
    '[omitted oversized field]',
    `panel ${bytes} bytes replaced whole`,
  );
});

const place = {
  key: 'places:p',
  layerId: 'places',
  lat: 47.61234,
  lon: -122.33456,
};

test('a card set aside under the Inspect overview is not the panel subject', async () => {
  let reads = 0;
  const panel = await readPanelContext(
    cards({ card: place, panelSurface: 'view', readWeather: () => reads++ }),
    opts(),
  );
  assert.equal(panel.shows, 'view');
  assert.equal(reads, 0);
});

test('an obscured sighting exports only its cell centre', async () => {
  const panel = await readPanelContext(
    cards({ card: { ...place, obscured: true } }),
    opts(),
  );
  assert.equal(panel.item.lat, null);
  assert.equal(panel.item.lon, null);
  assert.equal(panel.item.approximateCellCenter.cellSizeDegrees, 0.2);
  assert.deepEqual(panel.conditions.at, panel.item.approximateCellCenter);
});

test('an Acartia sighting is rounded to two decimals', async () => {
  const panel = await readPanelContext(
    cards({ card: { ...place, source: 'Acartia' } }),
    opts(),
  );
  assert.equal(panel.item.roundedToDegrees, 0.01);
  assert.equal(panel.item.lat, 47.61);
  assert.deepEqual(panel.conditions.at, { lat: 47.61, lon: -122.33 });
});

test('a location withheld during the read stays out of the answer', async () => {
  let fieldReads = 0;
  const c = cards({
    card: place,
    liveLayers: () => [{ id: 'air-quality', enabled: true }],
    valueAt: () => {
      fieldReads++;
      return null;
    },
  });
  const panel = await readPanelContext(
    c,
    opts({
      hazards: async () => {
        c.locationWithheld = true;
        return null;
      },
    }),
  );
  assert.equal(panel.conditions, null);
  assert.equal(panel.item.lat, null);
  assert.equal(fieldReads, 0);
});

test('an enabled field layer gets no count tile', async () => {
  const c = cards({
    inspectorRows: [{ id: 'wind', enabled: true, stats: { count: 20 } }],
    layerModule: () => ({ getValueAt: () => null }),
  });
  assert.deepEqual((await readPanelContext(c, opts())).view.countTiles, []);
});

test('a remembered row past the radius merges into beyond by distance', async () => {
  const c = cards({
    card: { ...place, lat: 10, lon: 20 },
    liveLayers: () => [{ id: 'shipwrecks' }],
    nearbyLayers: () => [
      {
        layerId: 'shipwrecks',
        count: 0,
        items: [],
        beyond: [{ title: 'Live', distanceKm: 40 }],
      },
    ],
    layerModule: () => ({
      getSeenRecords: () => [{ id: 'kept', name: 'Kept', lat: 10.27, lon: 20 }],
    }),
  });
  const [list] = (await readPanelContext(c, opts({ radiusKm: 25 }))).conditions
    .nearby;
  assert.deepEqual(
    list.beyond.map((row) => Math.round(row.distanceKm)),
    [30, 40],
  );
});

test("a Context search narrows the card's nearby lists", async () => {
  let asked;
  const c = cards({
    card: place,
    liveLayers: () => [{ id: 'wildlife-sightings', name: 'Wildlife' }],
    nearbyLayers: (_lat, _lon, options) => {
      asked = options;
      return [{ layerId: 'wildlife-sightings', items: [], count: 0 }];
    },
    layerModule: () => ({
      getSeenRecords: () => [
        { id: 'a', name: 'Fox', lat: place.lat, lon: place.lon },
      ],
    }),
  });
  const panel = await readPanelContext(c, opts({ query: 'lynx' }));
  assert.equal(panel.searchActive, true);
  assert.equal('search' in panel, false);
  assert.ok(!JSON.stringify(panel).includes('lynx'));
  assert.equal(asked.query, 'lynx');
  assert.equal(asked.beyond, 0);
  assert.equal(asked.closestFlights, false);
  assert.deepEqual(panel.conditions.nearby, []);
});

test('a Context search narrows the view lists', async () => {
  let asked;
  await readPanelContext(
    cards({
      inView: (options) => {
        asked = options;
        return [];
      },
    }),
    opts({ query: 'lynx' }),
  );
  assert.equal(asked.query, 'lynx');
  assert.equal(asked.viewport, true);
});

test('a missing field reading follows the pending or unavailable feed state', async () => {
  for (const [stats, expected] of [
    [{ loading: true }, 'pending'],
    [{ status: 'unavailable' }, 'unavailable'],
  ]) {
    const c = cards({
      liveLayers: () => [{ id: 'gnss-integrity', stats }],
      valueAt: () => null,
    });
    assert.equal(
      (await readPanelContext(c, opts())).view.fields[0].status,
      expected,
    );
  }
});

test('rows near an obscured subject are approximate', async () => {
  const c = cards({
    card: { ...place, obscured: true },
    liveLayers: () => [{ id: 'shipwrecks' }],
    nearbyLayers: () => [
      { layerId: 'shipwrecks', items: [{ title: 'Kept', distanceKm: 1 }] },
    ],
  });
  const conditions = (
    await readPanelContext(
      c,
      opts({ hazards: async () => ({ rows: [{ distanceKm: 10 }] }) }),
    )
  ).conditions;
  assert.equal(conditions.approximate, true);
  assert.equal(conditions.nearby[0].items[0].approximate, true);
  assert.equal(conditions.hazards.rows[0].approximate, true);
});

test('a lost card ages from its observation time', async () => {
  const now = Date.now();
  const c = cards({
    card: { ...place, observedAtMs: now - 600_000 },
    lost: true,
  });
  assert.equal(
    (await readPanelContext(c, opts({ now }))).item.observedAgeMs,
    600_000,
  );
});

test('the Ask attachment and the panel share the same location precision', async () => {
  for (const card of [
    place,
    { ...place, source: 'Acartia' },
    { ...place, obscured: true },
  ]) {
    const { item } = await readPanelContext(cards({ card }), opts());
    const shared = assistantLocation(card);
    if (shared.approximateCellCenter)
      assert.deepEqual(
        item.approximateCellCenter,
        shared.approximateCellCenter,
      );
    else {
      assert.equal(item.lat, shared.lat);
      assert.equal(item.lon, shared.lon);
      assert.equal(item.roundedToDegrees, shared.roundedToDegrees);
    }
  }
  assert.equal(assistantLocation({}), null);
});

test('the mission roster preview puts the next launch first', async () => {
  const now = Date.now();
  const entries = [
    { id: 'past', launchAt: now - 86400000, status: 'Success' },
    { id: 'later', launchAt: now + 86400000, status: 'Go' },
    { id: 'soon', launchAt: now + 3600000, status: 'Go' },
  ];
  const panel = await readPanelContext(
    cards(),
    opts({ now, missions: { enabled: true, roster: { entries } } }),
  );
  assert.deepEqual(
    panel.view.missions.entries.map(({ id, upcoming }) => [id, upcoming]),
    [
      ['soon', true],
      ['later', true],
      ['past', false],
    ],
  );
});

test('the view export keeps Inspect’s card order before its layer cap', async () => {
  const ids = [
    'l1',
    'satellites',
    'flights',
    'l2',
    'l3',
    'l4',
    'l5',
    'l6',
    'l9',
  ];
  const c = cards({
    scopeTier: { globe: true, band: 0 },
    readViewContextShown: () => true,
    liveLayers: () => ids.map((id) => ({ id, name: id, stats: { count: 1 } })),
    layerModule: () => ({ getAnalystRecords: () => [] }),
    inspectorGroups: (ids) =>
      ids.map((id, i) => ({
        layerId: id,
        layerName: id,
        scope: 'view',
        count: id === 'l9' ? 30000 : i + 1,
        items: [],
        beyond: [],
      })),
  });
  const panel = await readPanelContext(c, opts({ query: '' }));
  assert.deepEqual(
    panel.view.layers.map(({ layerId }) => layerId),
    ['flights', 'satellites', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6'],
  );
});

test('failed layer reads fill only the remaining search result slots', async () => {
  const failures = ['failed1', 'failed2'].map((layerId) => ({
    layerId,
    scope: 'view',
    count: null,
    items: [],
    readFailed: true,
  }));
  const matches = Array.from({ length: 7 }, (_, i) => ({
    layerId: `layer${i}`,
    scope: 'view',
    count: 1,
    items: [{ title: 'match', identity: { layerId: `layer${i}`, id: 'a' } }],
  }));
  const groups = [...failures, ...matches];
  const c = cards({
    liveLayers: () => groups.map(({ layerId }) => ({ id: layerId })),
    layerModule: () => ({ getAnalystRecords: () => [] }),
    inView: () => groups,
  });
  const { view } = await readPanelContext(c, opts({ query: 'match' }));
  assert.deepEqual(
    view.layers.map(({ layerId }) => layerId),
    [...matches.map(({ layerId }) => layerId), 'failed1'],
  );
});

test('a globe view hides the weather reading even with no layers on', async () => {
  const c = cards({
    scopeTier: { globe: true, band: 0 },
    inspectorRows: [],
    viewWeather: { reading: { temperatureC: 18 } },
  });
  const globe = await readPanelContext(c, opts());
  assert.deepEqual(globe.view.weather, { status: 'hidden' });
  c.scopeTier = { globe: false, band: 3 };
  const near = await readPanelContext(c, opts());
  assert.equal(near.view.weather.temperatureC, 18);
});

test('an empty view shows weather below Regional once its tier is known', async () => {
  const c = cards({
    scopeTier: null,
    inspectorRows: [],
    viewWeather: { reading: { temperatureC: 18 } },
  });
  assert.deepEqual((await readPanelContext(c, opts())).view.weather, {
    status: 'hidden',
  });
  for (const band of [1, 2]) {
    c.scopeTier = { globe: false, band };
    const out = await readPanelContext(c, opts());
    assert.notEqual(out.view.weather.status, 'hidden', `band ${band}`);
  }
  c.inspectorRows = [{ id: 'flights', enabled: true }];
  const withLayers = await readPanelContext(c, opts());
  assert.deepEqual(withLayers.view.weather, { status: 'hidden' });
});

test('a country-scale view export does not request the aircraft Overhead group', async () => {
  const ranges = [];
  const c = cards({
    scopeTier: { globe: false, band: 2 },
    readViewContextShown: () => true,
    liveLayers: () => [{ id: 'flights' }],
    layerModule: () => ({ getAnalystRecords: () => [] }),
    inspectorGroups: (_ids, { overheadRadius }) => {
      ranges.push(overheadRadius);
      return [];
    },
  });
  await readPanelContext(c, opts());
  assert.deepEqual(ranges, [undefined]);
  c.scopeTier = { globe: false, band: 3 };
  await readPanelContext(c, opts());
  assert.ok(Number.isFinite(ranges.at(-1)));
});

test('the layer opened from its count tile leads the view export past the layer cap', async () => {
  const layers = Array.from({ length: 9 }, (_, i) => ({ id: `layer-${i}` }));
  const c = cards({
    readViewContextShown: () => true,
    liveLayers: () => layers,
    layerModule: () => ({ getAnalystRecords: () => [] }),
    inspectorGroups: () =>
      layers.map(({ id }, i) => ({
        layerId: id,
        scope: 'view',
        count: 900 - 100 * i,
        items: [{ title: id, identity: { layerId: id, id } }],
      })),
  });
  const ordinary = await readPanelContext(c, opts());
  assert.ok(!ordinary.view.layers.some((layer) => layer.layerId === 'layer-8'));
  c.leadLayer = 'layer-8';
  const { view } = await readPanelContext(c, opts());
  assert.equal(view.layers.length, 8);
  assert.equal(view.layers[0].layerId, 'layer-8');
  assert.ok(!view.layers.some((layer) => layer.layerId === 'layer-7'));
});

test('a search exports the Cameras and Radio matches Inspect lists', async () => {
  const c = cards({
    scopeTier: { globe: false },
    liveLayers: () => [{ id: 'cctv', name: 'Cameras' }, { id: 'radio' }],
    layerModule: (id) =>
      id === 'cctv'
        ? {
            getAnalystRecords: () => [
              { id: 'east', name: 'Congress East', lat: 10, lon: 22 },
              { id: 'west', name: 'Congress West', lat: 10, lon: 20 },
              { id: 'station', name: 'Station Square', lat: 10, lon: 20 },
            ],
          }
        : {
            getLoadedRadioStations: () => [
              { id: 'fm', name: 'Congress FM' },
              { id: 'am', name: 'AM News' },
            ],
          },
  });
  c.inspectorLists = {
    cameras: {
      count: 2,
      items: [
        { id: 'west', distanceKm: 0 },
        { id: 'east', distanceKm: 1 },
      ],
    },
    radio: { count: 1, items: [{ id: 'fm', title: 'Congress FM' }] },
  };
  const { view } = await readPanelContext(c, opts({ query: 'congress' }));
  assert.equal(view.cameras.count, 2);
  assert.deepEqual(
    view.cameras.items.map((row) => row.id),
    ['west', 'east'],
  );
  assert.equal(view.cameras.items[0].distanceKm, 0);
  assert.equal(view.radio.count, 1);
  assert.deepEqual(view.radio.items, [{ layerId: 'radio', id: 'fm' }]);
  c.inspectorLists = {
    cameras: { count: 0, items: [] },
    radio: { count: 0, items: [] },
  };
  const noMatch = await readPanelContext(c, opts({ query: 'missing' }));
  assert.equal(noMatch.view.cameras, undefined);
  assert.equal(noMatch.view.radio, undefined);
  c.inspectorLists.cameras.state = 'loading';
  c.inspectorLists.radio.state = 'failed';
  const unsettled = await readPanelContext(c, opts({ query: 'missing' }));
  assert.deepEqual(unsettled.view.cameras, {
    status: 'pending',
    count: null,
    items: [],
  });
  assert.deepEqual(unsettled.view.radio, {
    status: 'unavailable',
    count: null,
    items: [],
  });
});

test('a layer on its first load exports loading, not a count of 0', async () => {
  const c = cards({
    readViewContextShown: () => true,
    liveLayers: () => [
      { id: 'ships', name: 'Ships', stats: { count: 0, loading: true } },
    ],
    layerModule: () => ({ getAnalystRecords: () => [] }),
    inspectorGroups: () => [
      {
        layerId: 'ships',
        layerName: 'Ships',
        scope: 'view',
        count: 0,
        items: [],
        beyond: [],
      },
    ],
  });
  const panel = await readPanelContext(c, opts({ query: '' }));
  const ships = panel.view.layers.find((l) => l.layerId === 'ships');
  assert.equal(ships.status, 'loading');
  assert.equal(ships.count, null);
});

test("an item card's Conditions export the Overhead group the card shows", async () => {
  const asked = [];
  let listed = null;
  const c = cards({
    card: {
      key: 'places:p',
      layerId: 'places',
      identity: { id: 'p' },
      title: 'Place',
      lat: 10,
      lon: 20,
      groundAltitudeM: 3000,
    },
    liveLayers: () => [
      { id: 'flights', name: 'Flights', stats: { count: 5 } },
      { id: 'earthquakes', name: 'Earthquakes', stats: { count: 1 } },
      { id: 'dams', name: 'Dams', stats: { count: 1 } },
    ],
    nearbyLayers: (lat, lon, o) => {
      listed = o.excludeLayers;
      return ['flights', 'earthquakes', 'dams']
        .filter((id) => !o.excludeLayers?.includes(id))
        .map((id) => ({
          layerId: id,
          layerName: id,
          scope: 'nearby',
          count: 1,
          items: [
            {
              key: `${id}:n`,
              title: 'N',
              distanceKm: 1,
              identity: { layerId: id, id: 'n' },
            },
          ],
          beyond: [],
        }));
    },
    inspectorGroup: (id, radius, o) => {
      asked.push([id, o]);
      return {
        scope: 'none',
        count: 0,
        items: [],
        beyond: [],
        overhead: {
          count: 2,
          items: [
            {
              key: 'flights:a',
              title: 'A',
              distanceKm: 40,
              identity: { layerId: 'flights', id: 'a' },
            },
            {
              key: 'flights:b',
              title: 'B',
              distanceKm: 45,
              identity: { layerId: 'flights', id: 'b' },
            },
          ],
        },
      };
    },
  });
  const panel = await readPanelContext(c, opts({ query: '' }));
  const flights = panel.conditions.nearby.find((l) => l.layerId === 'flights');
  assert.equal(
    flights?.overhead?.count,
    2,
    JSON.stringify(panel.conditions.nearby),
  );
  const [, flightRead] = asked.find(([id]) => id === 'flights');
  assert.ok(Number.isFinite(flightRead.overheadRadius));
  assert.equal(flightRead.anchor.altitudeM, 3000);
  assert.equal(flightRead.cache, false);
  assert.deepEqual(asked.map(([id]) => id).sort(), ['earthquakes', 'flights']);
  assert.deepEqual([...listed].sort(), ['earthquakes', 'flights', 'radio']);
  const ids = panel.conditions.nearby.map((l) => l.layerId);
  assert.equal(ids.filter((id) => id === 'flights').length, 1);
  assert.equal(ids.filter((id) => id === 'earthquakes').length, 1);
  assert.ok(ids.includes('dams'));
});

test('a mission export reads no point weather', async () => {
  let reads = 0;
  const c = cards({
    panelSurface: 'mission',
    readWeather: async () => {
      reads++;
      return null;
    },
  });
  const missions = {
    enabled: true,
    mission: { id: 'm1', title: 'Starlink 12', lat: 28.5, lon: -80.6 },
  };
  const panel = await readPanelContext(c, opts({ missions }));
  assert.equal(panel.shows, 'mission');
  assert.equal(reads, 0);
});

test('globe and moving view field reads use the same centre as Inspect', async () => {
  const reads = [];
  const c = cards({
    scopeTier: { globe: true },
    settledView: { center: { lat: 12, lon: 34 } },
    liveLayers: () => [{ id: 'wind', name: 'Wind' }],
    valueAt: (_id, lat, lon) => {
      reads.push([lat, lon]);
    },
  });
  assert.deepEqual((await readPanelContext(c, opts())).view.fields, []);
  assert.deepEqual(reads, []);
  c.scopeTier = { globe: false, band: 3 };
  await readPanelContext(c, opts());
  assert.deepEqual(reads, [[12, 34]]);
});

test('a reopened place pin exports weather without nearby records or hazard reads', async () => {
  const c = cards({
    fromPin: true,
    card: {
      layerId: 'place',
      key: 'place:here',
      title: 'Park',
      lat: 10,
      lon: 20,
      place: {},
    },
    nearbyLayers: () => assert.fail('the pin does not show nearby rows'),
  });
  const panel = await readPanelContext(
    c,
    opts({
      hazards: () => assert.fail('the pin does not show hazard rows'),
    }),
  );
  assert.deepEqual(Object.keys(panel.conditions), ['weather']);
});

test('an omitted Context surface exports no card or nearby data', async () => {
  const c = cards({
    panelSurface: null,
    card: { layerId: 'place', lat: 10, lon: 20 },
  });
  assert.deepEqual(await readPanelContext(c, opts()), { shows: 'hidden' });
});

{
  const items = { getAnalystRecords: () => [] };
  const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
  const PANEL_MAX_BYTES = 6_000;

  test("byte-budget compaction keeps a worldwide count's scope and sample status", async () => {
    const long = (i) => 'Ж'.repeat(150) + i;
    const ids = Array.from({ length: 7 }, (_, i) => `layer-${i}`);
    const out = [];
    for (const readFailed of [true, false]) {
      const c = cards({
        scopeTier: { globe: true },
        readViewContextShown: () => true,
        liveLayers: () => [
          { id: 'flights', name: 'Flights', stats: { count: 10 } },
          ...ids.map((id) => ({ id, name: long(id), stats: { count: 5 } })),
        ],
        inspectorRows: Array.from({ length: 12 }, (_, i) => ({
          id: `tile-${i}`,
          name: 'Заборонені зони та зони обмеження польотів '.repeat(3),
          enabled: true,
          stats: { count: 10 + i, lastUpdate: Date.now() },
        })),
        layerModule: () => items,
        inspectorGroups: () => [
          {
            layerId: 'flights',
            layerName: 'Flights',
            scope: 'view',
            count: 0,
            items: [],
            beyond: [],
            readFailed,
          },
          ...ids.map((id, n) => ({
            layerId: id,
            layerName: long(id),
            scope: 'view',
            count: 5000 + n,
            items: Array.from({ length: 5 }, (_, k) => ({
              title: long(k),
              distanceKm: k,
              identity: { layerId: id, id: `${id}-${k}`, label: long(k) },
            })),
            beyond: [],
          })),
        ],
      });
      const panel = await readPanelContext(
        c,
        opts({
          query: '',
          counts: {
            state: { counts: { flights: { count: 1700, at: Date.now() } } },
          },
        }),
      );
      out.push(panel);
    }
    const failed = out[0].view.layers.find((l) => l.layerId === 'flights');
    const ok = out[1].view.layers.find((l) => l.layerId === 'flights');
    assert.ok(bytes(out[0]) <= PANEL_MAX_BYTES);
    assert.equal(failed.scope, 'worldwide');
    assert.equal(ok.sampleStatus, undefined);
    assert.equal(failed.count, 1700);
    assert.equal(failed.items, undefined, 'flights group was compacted');
    assert.equal(
      failed.sampleStatus,
      'unavailable',
      'compaction dropped sampleStatus',
    );
  });
}

{
  const A = {
    id: 'A',
    title: 'Mission A',
    lat: 28,
    lon: -80,
    stages: [],
    payloads: [],
  };
  const B = {
    id: 'B',
    title: 'Mission B',
    lat: 5,
    lon: -52,
    stages: [],
    payloads: [],
  };
  const hazardAt = (lat) => ({
    rows: [{ kind: 'quakes', title: 'haz@' + lat }],
    failed: [],
  });

  test('a mission replaced during the read discards the old answer', async () => {
    const missions = { enabled: true, mission: A };
    const c = cards({ panelSurface: 'mission' });
    const panel = await readPanelContext(
      c,
      opts({
        query: '',
        missions,
        hazards: async (lat) => {
          if (missions.mission === A) missions.mission = B;
          return hazardAt(lat);
        },
      }),
    );
    assert.deepEqual(panel, { shows: 'changed', searchActive: false });
  });

  test('a mission dismissed during the read discards its answer', async () => {
    const missions = { enabled: true, mission: A };
    const c = cards({ panelSurface: 'mission' });
    const panel = await readPanelContext(
      c,
      opts({
        query: '',
        missions,
        hazards: async (lat) => {
          c.panelSurface = 'view';
          missions.mission = null;
          return hazardAt(lat);
        },
      }),
    );
    assert.deepEqual(panel, { shows: 'changed', searchActive: false });
  });
}

test('remembered rows inside the radius count as the card counts them when four beyond rows exist', async () => {
  const module = {
    getSeenRecords: () => [
      { id: 'i1', name: 'Base A', lat: 10.027, lon: 20 },
      { id: 'i2', name: 'Base B', lat: 10.036, lon: 20 },
    ],
  };
  const live = (i, km) => ({
    key: `military-installations:l${i}`,
    title: `Live ${i}`,
    distanceKm: km,
    identity: { layerId: 'military-installations', id: `l${i}` },
  });
  const c = cards({
    card: {
      key: 'places:p',
      layerId: 'places',
      identity: { id: 'p' },
      title: 'Place',
      lat: 10,
      lon: 20,
    },
    liveLayers: () => [{ id: 'military-installations' }],
    nearbyLayers: () => [
      {
        layerId: 'military-installations',
        layerName: 'Installations',
        scope: 'nearby',
        count: 0,
        items: [],
        beyond: [live(1, 40), live(2, 42), live(3, 44), live(4, 46)],
      },
    ],
    layerModule: (id) => (id === 'military-installations' ? module : null),
  });
  const panel = await readPanelContext(c, opts({ radiusKm: 25 }));
  const list = panel.conditions.nearby[0];
  // The card (SpotConditions.vue:224-228) considers 5 remembered candidates: both bases are inside 25 km.
  assert.equal(list.count, 2, JSON.stringify(list));
  assert.deepEqual(
    list.items.map((r) => r.id),
    ['i1', 'i2'],
    JSON.stringify(list),
  );
});

{
  function quakeView() {
    // 1.6 km north of the view centre, well inside a regional view.
    const module = {
      getSeenRecords: () => [
        { id: 'q1', name: 'Quake one', lat: 10.0144, lon: 20 },
      ],
    };
    return cards({
      view: {
        center: { lat: 10, lon: 20 },
        rect: { west: 19.5, east: 20.5, south: 9.5, north: 10.5 },
        heightM: 30000,
      },
      liveLayers: () => [{ id: 'earthquakes', name: 'Earthquakes' }],
      readViewContextShown: () => true,
      inspectorGroups: () => [
        {
          layerId: 'earthquakes',
          layerName: 'Earthquakes',
          scope: 'view',
          count: 0,
          items: [],
          beyond: [],
        },
      ],
      layerModule: (id) => (id === 'earthquakes' ? module : null),
    });
  }

  test('an in-view remembered record joins the view count as Inspect shows it', async () => {
    const c = quakeView();
    const panel = await readPanelContext(c, opts());
    const list = panel.view.layers[0];
    assert.equal(list.count, 1, JSON.stringify(list));
    assert.deepEqual(
      list.items.map((r) => r.id),
      ['q1'],
      JSON.stringify(list),
    );
  });

  test('a remembered record outside the view is measured from its edge', async () => {
    const c = quakeView();
    c.view.center.lon = 21;
    c.view.rect = { west: 20.5, east: 21.5, south: 9.5, north: 10.5 };
    const [list] = (await readPanelContext(c, opts())).view.layers;
    assert.equal(list.count, 0);
    assert.deepEqual(list.items, []);
    assert.equal(list.beyond[0].id, 'q1');
    assert.ok(list.beyond[0].distanceKm > 50 && list.beyond[0].distanceKm < 60);
  });
}

test('a count tile of cities carries its unit', async () => {
  const now = Date.now();
  const c = cards({
    layerModule: () => ({ getAnalystRecords: () => [] }),
    inspectorRows: [
      {
        id: 'alpr-cameras',
        name: 'Mapped ALPR',
        enabled: true,
        stats: { count: 12, countNoun: 'Cities', lastUpdate: now },
      },
    ],
  });
  const panel = await readPanelContext(c, opts({ now }));
  const tile = panel.view.countTiles[0];
  assert.ok(tile, 'tile exported');
  assert.equal(tile.unit, 'Cities');
});

test('the mission roster export follows the Context search', async () => {
  const now = Date.now();
  const entries = Array.from({ length: 7 }, (_, i) => ({
    id: `m${i}`,
    label: i === 6 ? 'Zeta needle mission' : `Mission ${i}`,
    date: '2026-12-10',
    launchAt: now + (i + 1) * 3_600_000,
  }));
  const panel = await readPanelContext(
    cards(),
    opts({
      now,
      query: 'needle',
      missions: { enabled: true, roster: { entries } },
    }),
  );
  assert.equal(panel.view.missions.count, 1);
  assert.ok(
    panel.view.missions.entries.some((e) => e.id === 'm6'),
    'the only matching mission is missing',
  );
});

test('a card switched during the read is not reported as withheld', async () => {
  const ual = {
    key: 'flights:ual1',
    layerId: 'flights',
    identity: { id: 'ual1' },
    title: 'UAL1',
    lat: 30,
    lon: -97,
    basis: 'record',
  };
  const dal = {
    key: 'flights:dal2',
    layerId: 'flights',
    identity: { id: 'dal2' },
    title: 'DAL2',
    lat: 31,
    lon: -96,
  };
  const c = cards({
    card: ual,
    panelSurface: 'item',
    locationWithheld: false,
    lost: false,
  });
  const panel = await readPanelContext(
    c,
    opts({
      hazards: async () => {
        c.card = dal;
        c.lost = true;
        return null;
      },
    }),
  );
  assert.deepEqual(panel, { shows: 'changed', searchActive: false });
});

test('a surface switched during the read is not reported as withheld', async () => {
  const ual = {
    key: 'flights:ual1',
    layerId: 'flights',
    identity: { id: 'ual1' },
    title: 'UAL1',
    lat: 30,
    lon: -97,
  };
  const c = cards({ card: ual, panelSurface: 'item', locationWithheld: false });
  const panel = await readPanelContext(
    c,
    opts({
      hazards: async () => {
        c.panelSurface = 'view';
        return null;
      },
    }),
  );
  assert.deepEqual(panel, { shows: 'changed', searchActive: false });
});

test('a switched card ends the read without retrying conditions', async () => {
  let reads = 0;
  const c = cards({
    card: { key: 'flights:0', layerId: 'flights', lat: 30, lon: -97 },
  });
  const panel = await readPanelContext(
    c,
    opts({
      query: 'flight',
      hazards: async () => {
        c.card = { ...c.card, key: `flights:${++reads}` };
        return null;
      },
    }),
  );
  assert.equal(reads, 1);
  assert.deepEqual(panel, { shows: 'changed', searchActive: true });
});

{
  const stale = {
    key: 'wildlife-sightings:9',
    layerId: 'wildlife-sightings',
    identity: { id: '9' },
    title: 'Bear',
    lat: 45.12345,
    lon: -110.54321,
    basis: 'record',
  };

  test('the panel read refreshes the card before any point read', async () => {
    const calls = [];
    const c = cards({
      card: stale,
      panelSurface: 'item',
      refresh: (options) => calls.push(options),
      readWeather: async () => {
        calls.push('weather');
        return null;
      },
    });
    await readPanelContext(c, opts());
    assert.deepEqual(calls, [{ forAction: true }, 'weather']);
  });

  test('a sighting the refresh finds gone is neither read at nor exported', async () => {
    const asked = [];
    const c = cards({
      card: stale,
      panelSurface: 'item',
      refresh: () => {
        c.lost = true;
        c.locationWithheld = true;
      },
      readWeather: async (...args) => {
        asked.push(args);
        return null;
      },
    });
    const panel = await readPanelContext(
      c,
      opts({
        hazards: async (...args) => {
          asked.push(args);
          return null;
        },
      }),
    );
    assert.deepEqual(asked, []);
    assert.equal(panel.item.lat, null);
    assert.equal(panel.item.locationWithheld, true);
    assert.equal(panel.conditions, null);
  });
}

{
  const place = {
    key: 'place:1',
    layerId: 'place',
    identity: { id: '1' },
    title: 'Spot',
    lat: 30,
    lon: -97,
    place: { layer: '' },
  };

  test('hotspot rows are not exported once Active Fires goes off mid-read', async () => {
    let on = true;
    const c = cards({
      card: place,
      panelSurface: 'item',
      locationWithheld: false,
      liveLayers: () => (on ? [{ id: 'local-firms' }] : []),
    });
    const panel = await readPanelContext(
      c,
      opts({
        hazards: async () => {
          on = false;
          return {
            rows: [{ kind: 'hotspots', title: 'Fire', distanceKm: 3 }],
            failed: ['hotspots'],
          };
        },
      }),
    );
    const kinds = panel.conditions.hazards.rows.map((r) => r.kind);
    assert.deepEqual(
      { kinds, failed: panel.conditions.hazards.unavailable },
      { kinds: [], failed: [] },
    );
  });
}

{
  const items = { getAnalystRecords: () => [] };
  test('a search over a feed whose layer row is unavailable names it as unavailable', async () => {
    const out = [];
    for (const status of ['unavailable', undefined]) {
      const c = cards({
        scopeTier: { globe: true },
        liveLayers: () => [
          {
            id: 'local-dams',
            name: 'Dams',
            stats: status ? { status, error: 'down' } : { count: 0 },
          },
        ],
        inspectorRows: [
          {
            id: 'local-dams',
            name: 'Dams',
            enabled: true,
            stats: status ? { status, error: 'down' } : { count: 0 },
          },
        ],
        layerModule: () => items,
        inView: () => [
          {
            layerId: 'local-dams',
            layerName: 'Dams',
            scope: 'view',
            count: 0,
            items: [],
            beyond: [],
            readFailed: false,
          },
        ],
      });
      const panel = await readPanelContext(c, opts({ query: 'dam' }));
      out.push(panel.view);
    }
    assert.deepEqual(
      out[0].layers.map((l) => [l.layerId, l.status]),
      [['local-dams', 'unavailable']],
    );
    assert.deepEqual(out[1].layers, []);
  });
}

{
  const items = { getAnalystRecords: () => [] };

  test('a search over a failed layer read is distinguishable from no matches', async () => {
    const out = [];
    for (const readFailed of [true, false]) {
      const c = cards({
        scopeTier: { globe: true },
        liveLayers: () => [{ id: 'local-dams', name: 'Dams', stats: {} }],
        layerModule: () => items,
        inView: () => [
          {
            layerId: 'local-dams',
            layerName: 'Dams',
            scope: 'view',
            count: readFailed ? null : 0,
            items: [],
            beyond: [],
            readFailed,
          },
        ],
      });
      const panel = await readPanelContext(c, opts({ query: 'dam' }));
      out.push(panel.view);
    }
    assert.deepEqual(
      out[0].layers.map((layer) => [layer.layerId, layer.status]),
      [['local-dams', 'unavailable']],
    );
    assert.deepEqual(out[1].layers, []);
  });
}

{
  const items = { getAnalystRecords: () => [] };

  test('a failed Flights sample stays distinguishable under a worldwide count', async () => {
    const out = [];
    for (const readFailed of [true, false]) {
      const c = cards({
        scopeTier: { globe: true },
        readViewContextShown: () => true,
        liveLayers: () => [
          { id: 'flights', name: 'Flights', stats: { count: 10 } },
        ],
        layerModule: () => items,
        inspectorGroups: () => [
          {
            layerId: 'flights',
            layerName: 'Flights',
            scope: 'view',
            count: 0,
            items: [],
            beyond: [],
            readFailed,
          },
        ],
      });
      const panel = await readPanelContext(
        c,
        opts({
          query: '',
          counts: {
            state: { counts: { flights: { count: 1700, at: Date.now() } } },
          },
        }),
      );
      out.push(panel.view.layers.find((l) => l.layerId === 'flights'));
    }
    assert.equal(out[0].count, 1700);
    assert.equal(out[1].count, 1700);
    assert.equal(out[0].sampleStatus, 'unavailable');
    assert.equal(out[1].sampleStatus, undefined);
    assert.notDeepEqual(
      out[0],
      out[1],
      'failed sample exported exactly like a successful empty one',
    );
  });
}

test('satellite details and launch-pin identities are preserved in the export', async () => {
  const satellite = cards({
    card: {
      layerId: 'satellites',
      key: 'satellites:1',
      identity: { id: '1' },
      title: 'ISS',
    },
    satellite: () => ({ cosparId: '1998-067A', orbitClass: 'LEO' }),
  });
  const found = await readPanelContext(satellite, opts({ query: '1998-067a' }));
  assert.deepEqual(found.item.facts, [
    { label: 'COSPAR ID', value: '1998-067A' },
  ]);
  for (const id of ['a', 'b']) {
    const key = `mission:${id}`;
    const pin = cards({
      card: {
        layerId: 'place',
        key,
        identity: { id: key },
        title: 'Pad',
        lat: 10,
        lon: 20,
        place: { missionId: id },
      },
    });
    const panel = await readPanelContext(pin, opts());
    assert.equal(panel.item.id, key);
    assert.equal(panel.item.key, key);
  }
});

test('categorical fire confidence has no numeric percentage', async () => {
  const c = cards({
    card: {
      layerId: 'local-firms',
      key: 'local-firms:fire',
      identity: { id: 'fire' },
    },
    layerModule: () => ({
      getContextRecord: () => ({
        sensor: 'VIIRS',
        confidence: 0.6,
        presentation: { confidenceWord: 'nominal', numericConfidence: null },
      }),
    }),
  });
  const panel = await readPanelContext(c, opts());
  assert.equal(panel.item.fire.confidence, null);
  assert.equal(panel.item.fire.confidenceWord, 'nominal');
});
