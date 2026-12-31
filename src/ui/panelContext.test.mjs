import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantLocation } from './assistantLocation.js';
import { SATELLITE_NEARBY_LAYERS } from './spotConditions.js';
import {
  fitPanel,
  PANEL_MAX_BYTES,
  readPanelContext,
  sharedLocation,
} from './panelContext.js';
import { contextSearchOpen, contextSearchText } from './contextSearch.js';
import { imageryInInspect } from './contextLists.js';
import { clearCardShown, setCardShown } from './cardsShown.js';
import { presentLayerRow } from './layerRowState.js';
import { hazardSummary } from './hazardSummary.js';
import { LIST_ROWS } from './stores/entityCard.js';
import { boundedToolResult, jsonBytes } from '../voice/textProtocol.js';
import { describePlace, placeIdentity } from './placeCard.js';
import { nearPointId } from '../layers/streetLevel/photos.js';
import { parseCoordinateQuery } from '../search/coordinateParser.js';
import { describeEntity } from '../data/entityContext.js';
import { formatNumber, setLocale, t } from '../i18n/index.js';

const noHazards = async () => ({ rows: [], failed: [] });
function cards(over = {}) {
  return {
    card: null,
    view: { center: { lat: 10, lon: 20 } },
    liveLayers: () => [],
    // As in the store, the layers that are on are among all of them.
    allLayers() {
      return this.liveLayers().map((row) => ({ enabled: true, ...row }));
    },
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
  await setLocale('ru');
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

test('the assistant receives the shown subset of a worldwide vessel count', async () => {
  const stats = {
    count: 12000,
    capped: true,
    totalCount: 32000,
    totalCountWorldwide: true,
  };
  const row = { id: 'ais-live-vessels', name: 'Vessels', enabled: true, stats };
  const c = cards({
    inspectorRows: [row],
    layerModule: () => ({ getAnalystRecords: () => [] }),
  });
  for (const shown of [11998, 0]) {
    stats.cappedShownCount = shown;
    const [tile] = (await readPanelContext(c, opts())).view.countTiles;
    assert.equal(tile.scope, 'worldwide');
    assert.equal(tile.count, 32000);
    assert.equal(tile.shown, shown);
  }
  stats.totalCountWorldwide = false;
  const [loaded] = (await readPanelContext(c, opts())).view.countTiles;
  assert.equal(loaded.scope, 'loaded');
  assert.equal(loaded.count, stats.count);
  assert.equal(loaded.shown, undefined);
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

test('a sighting row ranked from a point the source no longer gives is not exported', async () => {
  const layerId = 'wildlife-sightings';
  // The row Inspect still holds was ranked from the old exact point; the
  // source now gives only an obscured cell for that id.
  const old = { id: 'w1', lat: 10.01, lon: 20.01 };
  const live = { id: 'w1', lat: 10.05, lon: 20.05, obscured: true };
  const c = cards({
    card: { key: 'places:p', layerId: 'places', lat: 10, lon: 20 },
    liveLayers: () => [{ id: layerId }],
    layerModule: () => ({ getAnalystRecords: () => [live] }),
    nearbyLayers: () => [
      {
        layerId,
        scope: 'nearby',
        count: 1,
        items: [
          {
            title: 'Lynx',
            distanceKm: 1.537,
            identity: { layerId, id: 'w1', record: old },
          },
        ],
        beyond: [],
      },
    ],
  });
  const panel = await readPanelContext(c, opts({ ready: Promise.resolve() }));
  assert.deepEqual(panel, { shows: 'changed', searchActive: false });
});

for (const part of ['rows', 'beyond']) {
  test(`a sighting on the card’s page ranked from a point the source no longer gives is not exported (${part})`, async (t) => {
    const layerId = 'wildlife-sightings';
    // The nearest row is current; the row on the card's second page was
    // ranked from an old exact point the source now gives only as a cell.
    const near = { id: 'w0', lat: 10.01, lon: 20.01 };
    const old = { id: 'w6', lat: 10.06, lon: 20.06 };
    const live = { id: 'w6', lat: 10.1, lon: 20.1, obscured: true };
    const c = cards({
      card: { key: 'places:p', layerId: 'places', lat: 10, lon: 20 },
      liveLayers: () => [{ id: layerId }],
      layerModule: () => ({ getAnalystRecords: () => [near, live] }),
      nearbyLayers: () => [
        {
          layerId,
          scope: 'nearby',
          count: 2,
          items: [
            {
              title: 'Lynx 1',
              distanceKm: 1.4,
              identity: { layerId, id: 'w0', record: near },
            },
          ],
          beyond: [],
        },
      ],
    });
    const onPage = {
      title: 'Lynx 6',
      distanceKm: 6.5,
      identity: { layerId, id: 'w6', record: old },
    };
    const owner = {};
    setCardShown('near:wildlife-sightings', owner, {
      folded: false,
      page: 1,
      pages: 2,
      rows: part === 'rows' ? [onPage] : [],
      overhead: [],
      beyond: part === 'beyond' ? [onPage] : [],
      filteredOut: [],
    });
    t.after(() => clearCardShown('near:wildlife-sightings', owner));
    const panel = await readPanelContext(c, opts({ ready: Promise.resolve() }));
    assert.deepEqual(panel, { shows: 'changed', searchActive: false });
  });
}

test('a Nearby card with only filtered-out rows exports the page and fold the user sees', async (t) => {
  const fires = Array.from({ length: 5 }, (_, i) => ({
    id: `F${11 + i}`,
    key: `local-firms:F${11 + i}`,
    frp: 1.5,
    distanceKm: 11 + i,
  }));
  const c = cards({
    card: place,
    liveLayers: () => [
      { id: 'local-firms', name: 'Active Fires', stats: { count: 20 } },
    ],
    layerModule: () => ({ getAnalystRecords: () => [] }),
    // The card's local-scope reader: every fire is below the threshold.
    inspectorGroup: (id) =>
      id === 'local-firms'
        ? { scope: 'nearby', count: 0, items: [], beyond: [] }
        : null,
  });
  const owner = {};
  t.after(() => clearCardShown('near:local-firms', owner));
  const firesList = async () =>
    (await readPanelContext(c, opts())).conditions.nearby.find(
      (l) => l.layerId === 'local-firms',
    );

  assert.equal(await firesList(), undefined);

  setCardShown('near:local-firms', owner, {
    folded: false,
    page: 2,
    pages: 4,
    rows: [],
    overhead: [],
    beyond: [],
    filteredOut: fires,
  });
  const paged = await firesList();
  assert.ok(paged);
  assert.deepEqual(paged.items, []);
  assert.equal(paged.page.number, 3);
  assert.equal(paged.page.of, 4);
  assert.deepEqual(
    paged.page.filteredOut.map((r) => r.id),
    ['F11', 'F12', 'F13', 'F14', 'F15'],
  );

  setCardShown('near:local-firms', owner, {
    folded: true,
    page: 0,
    pages: 4,
    rows: [],
    overhead: [],
    beyond: [],
    filteredOut: [],
  });
  const folded = await firesList();
  assert.ok(folded);
  assert.equal(folded.folded, true);
  assert.equal(folded.page, undefined);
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

test('the view export says which page of the Space Missions list shows, and when it is folded', async (t) => {
  const now = Date.now();
  const entries = Array.from({ length: 8 }, (_, i) => ({
    id: `m${i + 1}`,
    launchAt: now + (i + 1) * 3600000,
    status: 'Go',
    label: `M${i + 1}`,
    date: `D${i + 1}`,
  }));
  const owner = {};
  t.after(() => clearCardShown('space-missions', owner));
  const read = async () =>
    (
      await readPanelContext(
        cards(),
        opts({ now, missions: { enabled: true, roster: { entries } } }),
      )
    ).view.missions;
  setCardShown('space-missions', owner, {
    folded: false,
    page: 1,
    pages: 2,
    rows: entries.slice(5),
  });
  const second = await read();
  assert.deepEqual(
    second.entries.map(({ id }) => id),
    ['m1', 'm2', 'm3', 'm4', 'm5'],
  );
  assert.deepEqual(second.page, {
    number: 2,
    of: 2,
    items: [6, 7, 8].map((n) => ({
      upcoming: true,
      id: `m${n}`,
      title: `M${n}`,
      date: `D${n}`,
    })),
  });
  assert.equal(second.folded, undefined);
  setCardShown('space-missions', owner, {
    folded: true,
    page: 1,
    pages: 2,
    rows: [],
  });
  const folded = await read();
  assert.equal(folded.folded, true);
  assert.equal(folded.page, undefined);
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
        scope: i === 0 ? 'none' : 'view',
        count: i === 0 ? 0 : 900 - 100 * i,
        items: i === 0 ? [] : [{ title: id, identity: { layerId: id, id } }],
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

test('the view export lists layers held by Smart Layers after the ones switched on by hand', async () => {
  const layers = ['flights', 'earthquakes', 'volcanoes'].map((id) => ({ id }));
  const c = cards({
    readViewContextShown: () => true,
    liveLayers: () => layers,
    layerModule: () => ({ getAnalystRecords: () => [] }),
    inspectorGroups: () =>
      layers.map(({ id }) => ({
        layerId: id,
        scope: 'view',
        count: 1,
        items: [{ title: id, identity: { layerId: id, id } }],
      })),
  });
  const smart = { autoRank: (id) => (id === 'flights' ? 1 : 0) };
  const { view } = await readPanelContext(c, opts({ smart }));
  assert.deepEqual(
    view.layers.map(({ layerId }) => layerId),
    ['earthquakes', 'volcanoes', 'flights'],
  );
});

test('the view exports count tiles in manual then Smart Layers arrival order', async () => {
  const c = cards({
    inspectorRows: ['flights', 'earthquakes', 'volcanoes'].map((id) => ({
      id,
      enabled: true,
      stats: { count: 1 },
    })),
    layerModule: () => ({ getAnalystRecords: () => [] }),
  });
  const smart = { autoRank: (id) => ({ earthquakes: 1, flights: 2 })[id] ?? 0 };
  const { view } = await readPanelContext(c, opts({ smart }));
  assert.deepEqual(
    view.countTiles.map(({ layerId }) => layerId),
    ['volcanoes', 'earthquakes', 'flights'],
  );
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
  assert.equal(flightRead.cache, undefined);
  assert.equal(flightRead.limit, LIST_ROWS);
  assert.deepEqual([flightRead.anchor.lat, flightRead.anchor.lon], [10, 20]);
  assert.deepEqual(asked.map(([id]) => id).sort(), ['earthquakes', 'flights']);
  assert.deepEqual([...listed].sort(), ['earthquakes', 'flights', 'radio']);
  const ids = panel.conditions.nearby.map((l) => l.layerId);
  assert.equal(ids.filter((id) => id === 'flights').length, 1);
  assert.equal(ids.filter((id) => id === 'earthquakes').length, 1);
  assert.ok(ids.includes('dams'));
});

test("an item card's Conditions list a local-scope layer whose scoped read gives nothing", async () => {
  let listed = null;
  const c = cards({
    card: {
      key: 'places:p',
      layerId: 'places',
      identity: { id: 'p' },
      title: 'Place',
      lat: 10,
      lon: 20,
    },
    liveLayers: () => [
      { id: 'flights', name: 'Flights', stats: { count: 5 } },
      { id: 'earthquakes', name: 'Earthquakes', stats: { count: 1 } },
    ],
    nearbyLayers: (lat, lon, o) => {
      listed = o.excludeLayers;
      return ['flights', 'earthquakes']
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
    // Not the scope owner (a background tab), and one reader that throws.
    inspectorGroup: (id) => {
      if (id === 'earthquakes') throw new Error('index rebuilding');
      return null;
    },
  });
  const panel = await readPanelContext(c, opts({ query: '' }));
  assert.deepEqual(listed, ['radio']);
  assert.deepEqual(
    panel.conditions.nearby.map((l) => [l.layerId, l.items.length]).sort(),
    [
      ['earthquakes', 1],
      ['flights', 1],
    ],
  );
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
  c.settledTier = c.scopeTier;
  c.scopeTier = { globe: false, band: 3 };
  await readPanelContext(c, opts());
  assert.deepEqual(reads, []);
  c.settledTier = c.scopeTier;
  await readPanelContext(c, opts());
  assert.deepEqual(reads, [[12, 34]]);
  c.scopeTier = { globe: true, band: 0 };
  assert.deepEqual((await readPanelContext(c, opts())).view.fields, []);
  assert.deepEqual(reads, [[12, 34]]);
});

test('a camera coming down from globe height exports no weather until it stops', async () => {
  const local = { globe: false, band: 5 };
  const c = cards({ scopeTier: local, viewWeather: null });
  const status = async () =>
    (await readPanelContext(c, opts())).view.weather.status;
  for (const inspectorRows of [[], [{ id: 'flights', enabled: true }]]) {
    c.inspectorRows = inspectorRows;
    c.settledTier = { globe: true, band: 0 };
    assert.equal(await status(), 'hidden');
    c.settledTier = local;
    assert.notEqual(await status(), 'hidden');
  }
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
    assert.ok(jsonBytes(out[0]) <= PANEL_MAX_BYTES);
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
  // The card's nearCards (composeNearbyRows with a page of LIST_PAGE_SIZE, so rememberedRows fills up to 5) considers 5 remembered candidates: both bases are inside 25 km.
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

const itemsModule = { getAnalystRecords: () => [] };
const camera = {
  key: 'cctv:cam1',
  layerId: 'cctv',
  identity: { id: 'cam1' },
  title: 'Cam',
  lat: 47.6,
  lon: -122.3,
};
const flightRow = (id, distanceKm) => ({
  key: `flights:${id}`,
  title: id,
  distanceKm,
  identity: { layerId: 'flights', id },
});
/** A view read as Inspect's cards read it, with every layer an items layer. */
const viewCards = (over = {}) =>
  cards({
    view: { center: { lat: 10, lon: 20 }, heightM: 5000 },
    layerModule: () => itemsModule,
    readViewContextShown: () => true,
    scopeTier: { globe: false, band: 2 },
    panelSurface: 'view',
    ...over,
  });

for (const globe of [false, true]) {
  test(`an unavailable layer with an empty read exports its state, not a count of 0 (globe ${globe})`, async () => {
    const read = async (stats) => {
      const row = {
        id: 'mapped-installations',
        name: 'Mapped Installations',
        enabled: true,
        stats,
      };
      const c = viewCards({
        scopeTier: { globe, band: globe ? 0 : 2 },
        liveLayers: () => [row],
        inspectorRows: [row],
        inspectorGroups: () => [
          {
            layerId: row.id,
            layerName: row.name,
            count: 0,
            items: [],
            scope: globe ? 'loaded' : 'view',
          },
        ],
      });
      const panel = await readPanelContext(c, opts({ query: '' }));
      return panel.view.layers.find((l) => l.layerId === row.id);
    };
    const failed = await read({ error: 'HTTP 503', count: 0 });
    assert.equal(failed.status, 'unavailable', JSON.stringify(failed));
    assert.equal(failed.count, null);
    const healthy = await read({ count: 0, lastUpdate: Date.now() });
    assert.equal(healthy.status, 'ok');
    assert.equal(healthy.count, 0);
  });
}

test('a failed missions catalog exports its feed state, not a count of 0', async () => {
  const now = Date.now();
  const read = async (stats, entries) => {
    const c = cards({
      inspectorRows: [
        { id: 'rocket-launches', name: 'Space Missions', enabled: true, stats },
      ],
    });
    const missions = { enabled: true, roster: { entries } };
    return (await readPanelContext(c, opts({ missions, now }))).view.missions;
  };
  const failed = await read({ error: 'HTTP 503' }, []);
  assert.equal(failed.status, 'unavailable');
  assert.equal(failed.count, null);
  const stale = await read({ stale: true, count: 2, lastUpdate: now }, [
    { id: 'a', label: 'A', date: '2026-12-05', net: now + 86_400_000 },
    { id: 'b', label: 'B', date: '2026-12-06', net: now + 172_800_000 },
  ]);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.count, 2);
});

test('a search changed during a card read reports a changed panel', async (t) => {
  contextSearchOpen.value = true;
  contextSearchText.value = 'quake';
  t.after(() => {
    contextSearchOpen.value = false;
    contextSearchText.value = '';
  });
  const panel = await readPanelContext(cards({ card: { ...camera } }), {
    ...opts({
      hazards: async () => {
        contextSearchText.value = 'storm';
        return { rows: [], failed: [] };
      },
    }),
  });
  assert.deepEqual(panel, { shows: 'changed', searchActive: true });
});

test('view field readings say the centre they were read at', async () => {
  const c = cards({
    view: { center: { lat: 10, lon: 20 } },
    settledView: { center: { lat: 11, lon: 21 } },
    scopeTier: { globe: false, band: 3 },
    liveLayers: () => [{ id: 'wind', name: 'Wind' }],
    valueAt: () => ({ value: '12 km/h from NW' }),
  });
  const panel = await readPanelContext(c, opts());
  assert.deepEqual(panel.view.center, { lat: 10, lon: 20 });
  assert.deepEqual(panel.view.fieldsAt, { lat: 11, lon: 21 });
  assert.equal(panel.view.fields[0].value, '12 km/h from NW');
});

test('a failed spot hides weather but keeps field readings', async () => {
  const c = cards({
    view: { center: { lat: 10, lon: 20 } },
    settledView: { center: { lat: 11, lon: 21 } },
    scopeTier: { globe: false, band: 3 },
    viewWeather: { reading: null, failed: true, pending: true },
    liveLayers: () => [{ id: 'wind', name: 'Wind' }],
    valueAt: () => ({ value: '12 km/h from NW' }),
  });
  const panel = await readPanelContext(c, opts());
  assert.equal(panel.view.weather.status, 'hidden');
  assert.equal(panel.view.fields[0].value, '12 km/h from NW');
});

test('a weather refresh keeps the reading Inspect shows', async () => {
  const read = async (viewWeather) =>
    (
      await readPanelContext(
        cards({ scopeTier: { globe: false, band: 3 }, viewWeather }),
        opts(),
      )
    ).view.weather;
  const refreshing = await read({
    reading: {
      temperatureC: 12,
      weatherCode: 0,
      observedAt: new Date().toISOString(),
      source: 'met-no',
    },
    pending: true,
    freshnessAt: Date.now(),
  });
  assert.equal(refreshing.status, 'ok');
  assert.equal(refreshing.temperatureC, 12);
  assert.equal(refreshing.refreshing, true);
  assert.deepEqual(await read({ reading: null, pending: true }), {
    status: 'pending',
  });
  const failed = { reading: null, failed: true, pending: false };
  const missed = await read(failed);
  const retry = await read({ ...failed, pending: true });
  assert.deepEqual([missed.status, retry.status], ['hidden', 'hidden']);
});

test('Recent Imagery exports the day each slot shows', async (t) => {
  imageryInInspect.value = true;
  t.after(() => {
    imageryInInspect.value = false;
  });
  const c = cards({
    scopeTier: { globe: false, band: 3 },
    liveLayers: () => [{ id: 'recent-imagery', name: 'Recent Imagery' }],
    valueAt: () => ({ value: 'newest', at: Date.now() }),
    layerModule: (id) =>
      id === 'recent-imagery'
        ? {
            getValueAt() {},
            getSnapshot: () => ({
              mode: 'ab',
              shown: { a: 'L30:2026-11-20', b: 'S30:2026-11-28', swipe: 'ab' },
              preview: { slot: 'b' },
              comparison: { active: true, suspended: false },
              swapped: true,
              alpha: 0,
            }),
          }
        : null,
  });
  const panel = await readPanelContext(c, opts());
  assert.deepEqual(panel.view.imagery, {
    mode: 'ab',
    a: { day: '2026-11-20', source: 'Landsat 8/9', preview: false },
    opacity: 0,
    b: { day: '2026-11-28', source: 'Sentinel-2', preview: true },
    comparison: { active: true, suspended: false },
    left: 'b',
  });
});

test("a card's Nearby keeps the in-scope count apart from the Overhead count", async () => {
  const c = cards({
    card: {
      key: 'places:p',
      layerId: 'places',
      identity: { id: 'p' },
      title: 'Place',
      lat: 10,
      lon: 20,
    },
    liveLayers: () => [{ id: 'flights', name: 'Flights', stats: { count: 5 } }],
    inspectorGroup: () => ({
      scope: 'nearby',
      count: 2,
      items: [flightRow('a', 1), flightRow('b', 2)],
      beyond: [],
      overhead: {
        count: 3,
        items: [flightRow('c', 40), flightRow('d', 41), flightRow('e', 42)],
      },
    }),
  });
  const panel = await readPanelContext(c, opts());
  const flights = panel.conditions.nearby.find((l) => l.layerId === 'flights');
  assert.equal(flights.scope, 'nearby');
  assert.equal(flights.count, 2);
  assert.equal(flights.overhead.count, 3);
});

test('a compacted layer summary keeps its overhead count, unit and age', () => {
  const row = { title: 'x'.repeat(300), id: 'r' };
  const input = {
    shows: 'view',
    searchActive: false,
    view: {
      center: { lat: 1, lon: 2 },
      layers: [
        {
          layerId: 'alpr',
          layerName: 'ALPR',
          status: 'ok',
          scope: 'loaded',
          count: 12,
          unit: 'Cities',
          ageMs: 3_600_000,
          lastKnown: true,
          overhead: { count: 3, items: [row] },
          items: [row],
          beyond: [],
        },
      ],
    },
  };
  const expected = {
    shows: 'view',
    searchActive: false,
    view: {
      center: { lat: 1, lon: 2 },
      layers: [
        {
          layerId: 'alpr',
          layerName: 'ALPR',
          status: 'ok',
          scope: 'loaded',
          count: 12,
          unit: 'Cities',
          ageMs: 3_600_000,
          lastKnown: true,
          overhead: { count: 3 },
        },
      ],
    },
    truncated: true,
  };
  const budget = new TextEncoder().encode(JSON.stringify(expected)).length;
  assert.deepEqual(fitPanel(input, budget), expected);
});

test('a mission altitude is exported as altitude', async () => {
  const c = cards({ panelSurface: 'mission' });
  const missions = {
    enabled: true,
    mission: {
      id: 'm1',
      title: 'Starlink 12',
      distance: '400 KM',
      speed: '7.6 KM/S',
    },
  };
  const panel = await readPanelContext(c, opts({ missions }));
  assert.equal(panel.mission.distance, undefined);
  assert.equal(panel.mission.altitude, '400 KM');
});

test('a field reading Inspect marks Stale is exported as stale', async () => {
  const wind = {
    id: 'wind',
    name: 'Wind',
    enabled: true,
    stats: { count: 1, stale: true, lastUpdate: Date.now() },
  };
  assert.equal(presentLayerRow(wind).tone, 'stale');
  const c = cards({
    liveLayers: () => [wind],
    valueAt: () => ({
      value: '12 km/h from NW',
      detail: 'GFS forecast · 12:00',
      at: Date.UTC(2026, 11, 3, 12),
    }),
  });
  const panel = await readPanelContext(c, opts());
  const field = panel.view.fields.find((f) => f.layerId === 'wind');
  assert.equal(field.stale, true);
});

test("an approximate card reads its scoped Nearby apart from the card's answer", async () => {
  const asked = [];
  const c = cards({
    card: {
      key: 'wildlife-sightings:w',
      layerId: 'wildlife-sightings',
      identity: { id: 'w' },
      title: 'Orca',
      source: 'Acartia',
      lat: 48.51234,
      lon: -123.11234,
    },
    liveLayers: () => [{ id: 'flights', name: 'Flights', stats: { count: 5 } }],
    inspectorGroup: (id, radius, o) => {
      asked.push([id, o]);
      return { scope: 'nearby', count: 0, items: [], beyond: [] };
    },
  });
  await readPanelContext(c, opts({ query: '' }));
  const [, flightRead] = asked.find(([id]) => id === 'flights');
  assert.equal(flightRead.cache, false);
  assert.equal(flightRead.limit, 5);
  assert.deepEqual(
    [flightRead.anchor.lat, flightRead.anchor.lon],
    [48.51, -123.11],
  );
});

test('a hazard read whose requested sources all failed is not ok when FIRMS turns on meanwhile', async () => {
  let live = [];
  const c = cards({ card: { ...camera }, liveLayers: () => live });
  const panel = await readPanelContext(
    c,
    opts({
      hazards: async (lat, lon, radiusKm, { fires }) => {
        assert.equal(fires, false, 'read started with FIRMS off');
        live = [{ id: 'local-firms', name: 'Active Fires' }];
        return { rows: [], failed: ['quake', 'storm', 'wildfire'] };
      },
    }),
  );
  assert.equal(panel.conditions.hazards.status, 'unavailable');
});

test('the hazard match count survives the row cap', async () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({
    kind: 'quake',
    title: `M2.${i} earthquake`,
    detail: 'near X',
    distanceKm: 10 + i,
    time: Date.now(),
    item: { layerId: 'earthquakes', id: `q${i}` },
  }));
  const panel = await readPanelContext(
    cards({ card: { ...camera } }),
    opts({ hazards: async () => ({ rows, failed: [] }) }),
  );
  const hazards = panel.conditions.hazards;
  assert.equal(hazards.count, 14);
  assert.equal(hazards.rows.length, 5);
});

test('a fire threshold raised during the read never lists a detection both shown and filtered out', async () => {
  let min = 0;
  const firms = {
    getRowControls: () => ({
      filtersInCard: true,
      slider: { value: min, min: 0, valueText: `${min} MW` },
    }),
    getFilteredOutNearest: () => ({
      total: min ? 1 : 0,
      rows: min
        ? [{ id: 'f1', key: 'local-firms:f1', frp: 5, distanceKm: 2 }]
        : [],
    }),
  };
  const c = cards({
    card: { ...camera },
    liveLayers: () => [{ id: 'local-firms', name: 'Active Fires' }],
    layerModule: (id) => (id === 'local-firms' ? firms : null),
    nearbyLayers: () => [
      {
        layerId: 'local-firms',
        layerName: 'Active Fires',
        scope: 'nearby',
        count: min ? 0 : 1,
        items: min
          ? []
          : [
              {
                title: 'Fire',
                distanceKm: 2,
                identity: { layerId: 'local-firms', id: 'f1' },
              },
            ],
        beyond: [],
      },
    ],
  });
  const panel = await readPanelContext(
    c,
    opts({
      hazards: async () => {
        await null;
        min = 10;
        return { rows: [], failed: [] };
      },
    }),
  );
  const shown = (
    panel.conditions.nearby.find((l) => l.layerId === 'local-firms')?.items ??
    []
  ).map((row) => row.id);
  const outside = (
    panel.conditions.filters.find((f) => f.layerId === 'local-firms')?.outside
      ?.nearest ?? []
  ).map((row) => row.id);
  assert.deepEqual(
    shown.filter((id) => outside.includes(id)),
    [],
  );
  // The detection moved to Outside the filter, not off both lists.
  assert.ok(outside.includes('f1'), JSON.stringify(outside));
  assert.ok(!shown.includes('f1'), JSON.stringify(shown));
});

test('an emergency with an unconfirmed position is not exported with a distance', async () => {
  const row = (id, unconfirmed) => ({
    key: `flights:${id}`,
    title: id,
    distanceKm: 12.34,
    identity: {
      layerId: 'flights',
      id,
      label: id,
      record: {
        squawk: 7700,
        ...(unconfirmed && { positionUnconfirmed: true }),
      },
    },
  });
  const rows = [row('held', true), row('sure', false)];
  const panel = await readPanelContext(
    cards({
      card: { ...camera },
      liveLayers: () => [{ id: 'flights', name: 'Flights' }],
      nearbyLayers: () => [
        {
          layerId: 'flights',
          layerName: 'Flights',
          count: 2,
          items: rows,
          beyond: [],
        },
      ],
      alertsAt: () =>
        rows.map((r) => ({
          ...r,
          text: 'Emergency',
          words: null,
          titleWords: null,
        })),
    }),
    opts(),
  );
  const flights = panel.conditions.nearby.find((g) => g.layerId === 'flights');
  assert.deepEqual(
    flights.items.map((r) => r.id),
    ['sure'],
  );
  assert.deepEqual(
    panel.conditions.alerts.map((a) => a.id),
    ['sure'],
  );
});

test("a sighting withheld during the read leaves the card's Nearby", async () => {
  const sighting = { hidden: false };
  const c = cards({
    card: { ...camera },
    liveLayers: () => [{ id: 'wildlife-sightings', name: 'Wildlife' }],
    nearbyLayers: () => [
      {
        layerId: 'wildlife-sightings',
        layerName: 'Wildlife',
        scope: 'nearby',
        count: 1,
        items: [
          {
            title: 'Orca',
            distanceKm: 3.21,
            identity: {
              layerId: 'wildlife-sightings',
              id: 'w1',
              record: { locationWithheld: sighting.hidden },
            },
          },
        ],
        beyond: [],
      },
    ],
  });
  const panel = await readPanelContext(
    c,
    opts({
      hazards: async () => {
        await null;
        sighting.hidden = true;
        return { rows: [], failed: [] };
      },
    }),
  );
  const ids = panel.conditions.nearby.flatMap((g) =>
    [...g.items, ...g.beyond].map((row) => row.id),
  );
  assert.ok(!ids.includes('w1'), JSON.stringify(panel.conditions.nearby));
});

test('field and overlay layers on the globe export their state and age', async () => {
  const rows = [
    {
      id: 'wind',
      name: 'Wind',
      enabled: true,
      stats: { lastUpdate: Date.now() - 300_000 },
    },
    {
      id: 'weather-radar',
      name: 'Weather Radar',
      enabled: true,
      stats: { lastUpdate: Date.now() - 300_000 },
    },
  ];
  const c = viewCards({
    scopeTier: { globe: true, band: 0 },
    liveLayers: () => rows,
    inspectorRows: rows,
    layerModule: (id) =>
      id === 'wind' ? { getValueAt: () => ({ value: '10 km/h' }) } : {},
    valueAt: () => ({ value: '10 km/h' }),
  });
  const panel = await readPanelContext(c, opts({ query: '' }));
  for (const id of ['wind', 'weather-radar']) {
    const state = panel.view.layerStates.find((s) => s.layerId === id);
    assert.equal(state?.status, 'ok', JSON.stringify(panel.view.layerStates));
    assert.ok(state.updatedAgeMs >= 300_000);
  }
});

test('an overlay at a past time exports the age its frame had then', async () => {
  const at = Date.now() - 365 * 86_400_000;
  const rows = [
    {
      id: 'weather-radar',
      name: 'Weather Radar',
      enabled: true,
      stats: { lastUpdate: at - 300_000, atMs: at },
    },
  ];
  const c = viewCards({
    scopeTier: { globe: true, band: 0 },
    liveLayers: () => rows,
    inspectorRows: rows,
    layerModule: () => ({}),
    valueAt: () => null,
  });
  const panel = await readPanelContext(c, opts({ query: '' }));
  const state = panel.view.layerStates.find(
    (s) => s.layerId === 'weather-radar',
  );
  assert.equal(
    state?.updatedAgeMs,
    300_000,
    JSON.stringify(panel.view.layerStates),
  );
});

test('a sky-only search names an unavailable layer', async () => {
  const row = {
    id: 'flights',
    name: 'Flights',
    enabled: true,
    stats: { status: 'unavailable' },
  };
  const c = viewCards({
    view: {
      center: { lat: 10, lon: 20 },
      groundFootprint: false,
      heightM: 100,
    },
    liveLayers: () => [row],
    inspectorRows: [row],
    inView: () => [],
  });
  const panel = await readPanelContext(c, opts({ query: 'ual' }));
  assert.ok(
    panel.view.layers.some((l) => l.status === 'unavailable'),
    JSON.stringify(panel.view.layers),
  );
});

test('a layer card counting cities carries its unit', async () => {
  const row = {
    id: 'alpr',
    name: 'Mapped ALPR',
    enabled: true,
    stats: { count: 12, countNoun: 'Cities' },
  };
  const cities = Array.from({ length: 12 }, (_, i) => ({
    key: `alpr:c${i}`,
    title: `City ${i}`,
    distanceKm: 100 * i,
    identity: { layerId: 'alpr', id: `c${i}`, label: `City ${i}` },
  }));
  const c = viewCards({
    scopeTier: { globe: true, band: 0 },
    liveLayers: () => [row],
    inspectorRows: [row],
    inspectorGroups: () => [
      {
        layerId: 'alpr',
        layerName: 'Mapped ALPR',
        count: 12,
        items: cities.slice(0, 5),
        scope: 'loaded',
      },
    ],
  });
  const panel = await readPanelContext(c, opts({ query: '' }));
  assert.equal(panel.view.layers[0].unit, 'Cities');
});

test('a worldwide layer count carries its age when a card is set aside', async () => {
  const now = Date.now();
  const row = {
    id: 'flights',
    name: 'Flights',
    enabled: true,
    stats: { count: 3, lastUpdate: now },
  };
  const c = viewCards({
    card: { key: 'ships:1', layerId: 'ships' },
    panelSurface: 'view',
    scopeTier: { globe: true, band: 0 },
    liveLayers: () => [row],
    inspectorRows: [row],
    inspectorGroups: () => [
      {
        layerId: 'flights',
        layerName: 'Flights',
        count: 3,
        items: [],
        scope: 'loaded',
      },
    ],
  });
  const counts = {
    state: { counts: { flights: { count: 12000, at: now - 3_600_000 } } },
  };
  const panel = await readPanelContext(c, opts({ counts, now, query: '' }));
  const flights = panel.view.layers.find((l) => l.layerId === 'flights');
  assert.equal(flights.ageMs, 3_600_000);
  assert.equal(flights.lastKnown, true);
});

test('a ninth layer past the cap marks the export truncated', async () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    id: `l${i}`,
    name: `L${i}`,
    enabled: true,
    stats: { count: 1 },
  }));
  const c = viewCards({
    liveLayers: () => rows,
    inspectorRows: rows,
    inspectorGroups: (ids) =>
      ids.map((id) => ({
        layerId: id,
        layerName: id.toUpperCase(),
        count: 1,
        scope: 'view',
        items: [
          {
            key: `${id}:a`,
            title: 'a',
            distanceKm: 1,
            identity: { layerId: id, id: 'a' },
          },
        ],
      })),
  });
  const panel = await readPanelContext(c, opts({ query: '' }));
  assert.equal(panel.truncated, true);
  assert.equal(panel.view.layersOmitted, 1);
});

const overheadRow = (id) => ({
  key: `flights:${id}`,
  title: id,
  distanceKm: 0,
  identity: { layerId: 'flights', id, label: id },
});
const overheadCards = (group) =>
  cards({
    view: {
      center: { lat: 10, lon: 20 },
      rect: { west: 19.9, east: 20.1, south: 9.9, north: 10.1 },
      heightM: 8000,
    },
    liveLayers: () => [
      { id: 'flights', name: 'Flights', stats: { count: 10 } },
    ],
    layerModule: () => ({ getAnalystRecords: () => [] }),
    readViewContextShown: () => true,
    inspectorGroups: () => [group],
  });

test('the view export includes overhead-only aircraft', async () => {
  const group = {
    layerId: 'flights',
    layerName: 'Flights',
    scope: 'none',
    count: 0,
    items: [],
    beyond: [],
    overhead: {
      count: 1,
      items: [overheadRow('UAL1')],
      keys: new Set(['flights:UAL1']),
    },
  };
  const panel = await readPanelContext(
    overheadCards(group),
    opts({ query: '' }),
  );
  const flights = panel.view.layers.find((l) => l.layerId === 'flights');
  assert.equal(flights.scope, 'overhead');
  assert.equal(flights.count, 1);
  assert.ok(
    JSON.stringify(flights ?? {}).includes('UAL1'),
    'the overhead aircraft is exported',
  );
});

test('the view export counts ground aircraft apart from the overhead ones Inspect adds', async () => {
  const group = {
    layerId: 'flights',
    layerName: 'Flights',
    scope: 'view',
    count: 1,
    items: [overheadRow('GROUND1')],
    beyond: [],
    overhead: {
      count: 1,
      items: [overheadRow('UAL1')],
      keys: new Set(['flights:UAL1']),
    },
  };
  const panel = await readPanelContext(
    overheadCards(group),
    opts({ query: '' }),
  );
  const flights = panel.view.layers.find((l) => l.layerId === 'flights');
  assert.equal(flights.count, 1);
  assert.equal(flights.overhead.count, 1);
  assert.deepEqual(
    flights.overhead.items.map((r) => r.id),
    ['UAL1'],
  );
});

const pickedSpot = () =>
  describePlace(
    placeIdentity({ name: 'Home', lat: 10.1234, lon: 20.5678, from: 'spot' }),
  );

test('a picked spot exports no identifier finer than its shared location', async () => {
  const card = pickedSpot();
  const panel = await readPanelContext(
    cards({ card }),
    opts({ radiusKm: 25, query: '' }),
  );
  const json = JSON.stringify(panel);
  assert.equal(panel.item.lat, 10.123);
  assert.ok(
    !json.includes('10.1234') && !json.includes('20.5678'),
    json.slice(0, 400),
  );
});

test('the subject-only summary exports no finer identifier either', async () => {
  const card = {
    ...pickedSpot(),
    warnings: Array.from({ length: 60 }, (_, i) =>
      `warning text number ${i} `.repeat(6),
    ),
  };
  const panel = await readPanelContext(
    cards({ card }),
    opts({ radiusKm: 25, query: '' }),
  );
  const json = JSON.stringify(panel);
  assert.equal(panel.truncated, true);
  assert.ok(!('conditions' in panel), 'expected subject-only summary');
  assert.ok(!json.includes('10.1234') && !json.includes('20.5678'), json);
});

test('empty Nearby groups take no export slot ahead of a matching layer', async () => {
  const groups = Array.from({ length: 9 }, (_, i) => ({
    layerId: `layer${i}`,
    layerName: `Layer ${i}`,
    scope: 'nearby',
    count: i === 8 ? 1 : 0,
    items:
      i === 8
        ? [
            {
              title: 'Match',
              distanceKm: 2,
              identity: { layerId: 'layer8', id: 'm1' },
            },
          ]
        : [],
    beyond: [],
  }));
  const c = cards({
    card: {
      key: 'place:x',
      layerId: 'place',
      identity: { id: 'x' },
      title: 'Cape',
      lat: 28.5,
      lon: -80.6,
    },
    liveLayers: () => groups.map(({ layerId }) => ({ id: layerId })),
    nearbyLayers: () => groups,
  });
  const panel = await readPanelContext(
    c,
    opts({ radiusKm: 25, query: 'match' }),
  );
  assert.ok(!panel.truncated);
  const ids = panel.conditions.nearby.flatMap((g) => g.items.map((r) => r.id));
  assert.ok(
    ids.includes('m1'),
    `groups: ${panel.conditions.nearby.map((g) => g.layerId).join(',')}`,
  );
});

test('an open Street Level coverage-line card exports its point only at the shared precision', async () => {
  const id = nearPointId('mapillary', {
    lat: 10.123456,
    lon: 20.567812,
    sequenceId: 's1',
  });
  const record = {
    id,
    name: 'Mapillary',
    lat: 10.123456,
    lon: 20.567812,
    providerId: 'mapillary',
    provider: 'Mapillary',
    sequenceId: 's1',
  };
  const card = describeEntity(null, { layerId: 'street-level', id, record });
  assert.ok(card, 'card built');
  const panel = await readPanelContext(
    cards({ card, liveLayers: () => [{ id: 'street-level' }] }),
    opts({ radiusKm: 25, query: '' }),
  );
  const json = JSON.stringify(panel.item);
  assert.equal(panel.item.id, 'near:mapillary:10.123,20.568:s1');
  assert.equal(panel.item.key, 'street-level:near:mapillary:10.123,20.568:s1');
  assert.ok(
    !json.includes('10.123456') && !json.includes('20.567812'),
    json.slice(0, 400),
  );
});

test('a place opened from typed coordinates exports its title at the shared precision', async () => {
  const parsed = parseCoordinateQuery('10.123456, 20.567812');
  const card = describePlace(
    placeIdentity({
      name: parsed.label,
      lat: parsed.lat,
      lon: parsed.lon,
      from: 'search',
    }),
  );
  const panel = await readPanelContext(
    cards({ card }),
    opts({ radiusKm: 25, query: '' }),
  );
  assert.equal(panel.item.lat, 10.123);
  const json = JSON.stringify(panel);
  assert.ok(
    !json.includes('10.1235') && !json.includes('20.5678'),
    `title=${panel.item.title}`,
  );
});

test('a Street Level coverage row exports its point only at the shared precision', async () => {
  const card = describePlace(
    placeIdentity({
      name: 'Home',
      lat: 10.123456,
      lon: 20.567812,
      from: 'spot',
    }),
  );
  const id = nearPointId('kartaview', {
    lat: 10.123456,
    lon: 20.567812,
    sequenceId: 's1',
  });
  const group = {
    layerId: 'street-level',
    layerName: 'Street Level',
    scope: 'radius',
    count: 1,
    items: [
      {
        title: 'Street photo',
        distanceKm: 0,
        identity: { layerId: 'street-level', id },
      },
    ],
    beyond: [],
  };
  const panel = await readPanelContext(
    cards({
      card,
      nearbyLayers: () => [group],
      liveLayers: () => [{ id: 'street-level' }],
    }),
    opts({ radiusKm: 25, query: '' }),
  );
  const json = JSON.stringify(panel);
  assert.ok(!json.includes('10.123456'), json.slice(0, 1200));
  assert.ok(!json.includes('20.567812'), json.slice(0, 1200));
  const row = panel.conditions.nearby.find((g) => g.layerId === 'street-level')
    ?.items[0];
  assert.equal(row?.id, 'near:kartaview:10.123,20.568:s1');
});

test('a search narrows the exported card facts and description', async () => {
  const card = {
    key: 'flights:abc',
    layerId: 'flights',
    identity: { layerId: 'flights', id: 'abc' },
    title: 'ABC123',
    lat: 30,
    lon: -97,
    moving: true,
    facts: [
      { field: 'alt', label: 'Altitude', value: '10000 ft' },
      { field: 'spd', label: 'Speed', value: '300 kn' },
    ],
    description: 'Receiver-derived note',
  };
  const panel = await readPanelContext(
    cards({ card }),
    opts({ radiusKm: 25, query: 'altitude' }),
  );
  assert.equal(panel.searchActive, true);
  assert.equal(panel.item.description, null);
  assert.deepEqual(
    panel.item.facts.map((f) => f.label),
    ['Altitude'],
    JSON.stringify(panel.item.facts) + ' desc=' + panel.item.description,
  );
});

test('a search narrows the exported mission stages', async () => {
  const missions = {
    enabled: true,
    mission: {
      id: 'm1',
      title: 'M',
      stages: [{ name: 'Stage Alpha' }, { name: 'Stage Beta' }],
    },
  };
  const panel = await readPanelContext(
    cards({ panelSurface: 'mission' }),
    opts({ radiusKm: 25, missions, query: 'stage beta' }),
  );
  assert.deepEqual(
    panel.mission.stages.map((s) => s.name),
    ['Stage Beta'],
  );
});

const alertRows = Array.from({ length: 5 }, (_, i) => ({
  title: `Alert ${i}`,
  text: i === 4 ? 'mayday matchword' : 'ordinary',
  distanceKm: i + 1,
  identity: { layerId: 'ais-live-vessels', id: `v${i}` },
}));
const capePlace = {
  key: 'place:x',
  layerId: 'place',
  identity: { id: 'x' },
  title: 'Cape',
  lat: 28.5,
  lon: -80.6,
};
const quakeHazards = async () => ({
  rows: [
    { kind: 'quake', title: 'M4.1 quake', detail: 'shallow', distanceKm: 3 },
  ],
  failed: [],
});
const capeCards = () =>
  cards({
    card: capePlace,
    alertsAt: (lat, lon, { limit }) => alertRows.slice(0, limit),
  });

test('an unmatched search exports no hazard or alert the card hides', async () => {
  const panel = await readPanelContext(
    capeCards(),
    opts({ hazards: quakeHazards, radiusKm: 25, query: 'zzzz' }),
  );
  assert.deepEqual(
    panel.conditions.hazards.rows,
    [],
    'hazard rows exported under unmatched search',
  );
  assert.deepEqual(
    panel.conditions.alerts,
    [],
    'alerts exported under unmatched search',
  );
});

test('a search matching only the fifth alert finds it, as the card does', async () => {
  const panel = await readPanelContext(
    capeCards(),
    opts({ hazards: quakeHazards, radiusKm: 25, query: 'matchword' }),
  );
  assert.ok(
    panel.conditions.alerts.some((a) => a.text?.includes('matchword')),
    JSON.stringify(panel.conditions.alerts),
  );
});

test('search hides the rows outside the layer filter', async () => {
  const c = cards({
    card: capePlace,
    liveLayers: () => [{ id: 'local-firms' }],
    layerModule: () => ({
      getRowControls: () => ({
        filtersInCard: true,
        slider: { value: 5, min: 0, valueText: '5 MW' },
      }),
      getParams: () => ({}),
      getFilteredOutNearest: () => ({
        total: 3,
        rows: [{ id: 'FIRE-1', key: 'k1', frp: 1, distanceKm: 2 }],
      }),
    }),
  });
  const options = opts({ hazards: quakeHazards });
  assert.ok((await readPanelContext(c, options)).conditions.filters[0].outside);
  assert.equal(
    (await readPanelContext(c, { ...options, query: 'zzzz' })).conditions
      .filters[0].outside,
    null,
  );
});

test('an overlong source id is left out of the card and its rows', async () => {
  const long = 'station-'.repeat(40);
  const card = {
    key: `bikes:${long}`,
    layerId: 'bikes',
    identity: { layerId: 'bikes', id: long },
    title: 'Dock',
    lat: 10,
    lon: 20,
  };
  const group = {
    layerId: 'bikes',
    layerName: 'Bikes',
    scope: 'nearby',
    count: 1,
    items: [
      {
        title: 'Other dock',
        distanceKm: 1,
        identity: { layerId: 'bikes', id: long },
      },
    ],
    beyond: [],
  };
  const panel = await readPanelContext(
    cards({
      card,
      liveLayers: () => [{ id: 'bikes', name: 'Bikes' }],
      nearbyLayers: () => [group],
    }),
    opts({ radiusKm: 25, query: '' }),
  );
  assert.equal(panel.item.id, null);
  assert.equal(panel.item.key, null);
  assert.equal(panel.item.title, 'Dock');
  // The row is listed (its layer is on); only its id is left out.
  const row = panel.conditions.nearby
    .flatMap((g) => g.items)
    .find((r) => r.title === 'Other dock');
  assert.ok(row, JSON.stringify(panel.conditions.nearby));
  assert.equal(row.id, null);
  assert.ok(!JSON.stringify(panel).includes(long), 'the long id is exported');
});

test('a Contacts entry for an unconfirmed aircraft shares no position', async () => {
  const describe = ({ layerId, id }) =>
    layerId === 'flights' && id === 'abc123'
      ? { layerId, positionUnconfirmed: true }
      : null;
  const contact = {
    title: 'Contacts',
    distanceKm: 1,
    identity: {
      layerId: 'military-awareness',
      id: 'flights:abc123',
      record: { id: 'flights:abc123', lat: 10.01, lon: 20.01 },
    },
  };
  const group = {
    layerId: 'military-awareness',
    layerName: 'Contacts',
    scope: 'nearby',
    count: 1,
    items: [contact],
    beyond: [],
  };
  const spot = await readPanelContext(
    cards({
      card: pickedSpot(),
      describe,
      nearbyLayers: () => [group],
      liveLayers: () => [{ id: 'military-awareness' }],
    }),
    opts({ radiusKm: 25, query: '' }),
  );
  const rows = spot.conditions.nearby.flatMap((g) => g.items);
  assert.ok(!rows.some((r) => r.id === 'flights:abc123'), JSON.stringify(rows));

  const panel = await readPanelContext(
    cards({
      card: {
        key: 'military-awareness:flights:abc123',
        layerId: 'military-awareness',
        identity: { layerId: 'military-awareness', id: 'flights:abc123' },
        title: 'Contacts',
        lat: 10.01,
        lon: 20.01,
      },
      describe,
    }),
    opts({ radiusKm: 25, query: '' }),
  );
  assert.equal(panel.item.locationWithheld, true);
  assert.equal(panel.conditions ?? null, null);
});

const contactsCard = (describe) => ({
  card: {
    key: 'military-awareness:flights:abc123',
    layerId: 'military-awareness',
    identity: { id: 'military-awareness:flights:abc123' },
    title: 'RCH123',
    lat: 30.12345,
    lon: -97.54321,
  },
  describe,
});

test('a Contacts card whose subject Flights marks unconfirmed shares no position (control)', () => {
  assert.equal(
    sharedLocation(contactsCard(() => ({ positionUnconfirmed: true }))),
    null,
  );
});

test('a Contacts card whose subject has left Flights shares no position either', async () => {
  const shared = sharedLocation(contactsCard(() => null));
  assert.equal(
    shared,
    null,
    `the lost subject's last point is shared: ${JSON.stringify(shared)}`,
  );
  const contact = {
    title: 'Contacts',
    distanceKm: 1,
    identity: {
      layerId: 'military-awareness',
      id: 'flights:abc123',
      record: { id: 'flights:abc123', lat: 10.01, lon: 20.01 },
    },
  };
  const spot = await readPanelContext(
    cards({
      card: pickedSpot(),
      describe: () => null,
      nearbyLayers: () => [
        {
          layerId: 'military-awareness',
          layerName: 'Contacts',
          scope: 'nearby',
          count: 1,
          items: [contact],
          beyond: [],
        },
      ],
      liveLayers: () => [{ id: 'military-awareness' }],
    }),
    opts({ radiusKm: 25, query: '' }),
  );
  const rows = spot.conditions.nearby.flatMap((g) => g.items);
  assert.ok(!rows.some((r) => r.id === 'flights:abc123'), JSON.stringify(rows));
});

test('a Drone Airspace card exports its not-for-planning note', async () => {
  const card = describeEntity(null, {
    layerId: 'drone-airspace',
    id: 'zone1',
    record: { id: 'zone1', name: 'Zone', lat: 10, lon: 20 },
  });
  const panel = await readPanelContext(
    cards({ card }),
    opts({ radiusKm: 25, query: '' }),
  );
  assert.equal(
    panel.item.usageNote,
    'Informational only · not for flight planning',
  );
});

test('a quake card whose record left the feed exports the values it keeps', async () => {
  const card = {
    key: 'earthquakes:q1',
    layerId: 'earthquakes',
    identity: { layerId: 'earthquakes', id: 'q1' },
    title: 'M 4.2',
    lat: 10,
    lon: 20,
    observedAtMs: 1000,
    facts: [
      {
        field: 'magnitude',
        label: 'Magnitude',
        words: { text: 'M {n}', values: { n: 4.2 } },
      },
      {
        field: 'depthKm',
        label: 'Depth',
        words: { text: '{n} km', values: { n: 12 } },
      },
    ],
  };
  const panel = await readPanelContext(
    cards({ card, layerModule: () => ({ getContextRecord: () => null }) }),
    opts({ radiusKm: 25, query: '' }),
  );
  assert.equal(panel.item.quake.magnitude, 4.2);
  assert.equal(panel.item.quake.depthKm, 12);
  assert.equal(panel.item.quake.timeMs, 1000);
});

for (const query of ['Shallow', 'Moderate']) {
  test(`a quake card searched for ${query} exports the row Inspect shows`, async () => {
    const record = {
      id: 'q1',
      magnitude: 5.4,
      depthKm: 10,
      timeMs: Date.UTC(2026, 11, 3, 12),
      presentation: { severity: 'Moderate', depthBand: 'Shallow' },
    };
    const module = {
      getContextRecord: (id) => (id === 'q1' ? record : undefined),
    };
    const card = {
      key: 'earthquakes:q1',
      layerId: 'earthquakes',
      identity: { id: 'q1' },
      title: 'M 5.4 quake',
      facts: [
        { label: 'Magnitude', value: '5.4', field: 'magnitude' },
        { label: 'Depth', value: '10 km', field: 'depthKm' },
      ],
    };
    const c = cards({
      card,
      layerModule: (id) => (id === 'earthquakes' ? module : null),
    });
    const needle = query.toLowerCase();
    const shown = hazardSummary(c, card).rows.filter((row) =>
      `${row.label} ${row.value}`.toLowerCase().includes(needle),
    );
    assert.equal(shown.length, 1, 'the card shows one matching summary row');
    const panel = await readPanelContext(c, opts({ query: needle }));
    assert.deepEqual(
      panel.item.facts,
      shown.map(({ label, value }) => ({ label, value })),
    );
  });
}

test('a radar with no frame at the chosen time is not exported as ok', async () => {
  const row = {
    id: 'weather-radar',
    name: 'Weather Radar',
    enabled: true,
    stats: {
      count: 0,
      lastUpdate: null,
      loading: false,
      stale: false,
      source: 'NOAA nowCOAST',
    },
  };
  const c = cards({
    scopeTier: { globe: false, band: 3 },
    liveLayers: () => [row],
    inspectorRows: [row],
    layerModule: (id) =>
      id === 'weather-radar'
        ? { getRowControls: () => ({ summary: { shownTime: null } }) }
        : null,
  });
  const panel = await readPanelContext(c, opts());
  // Inspect (frameMissing) shows "No imagery" for this row.
  const state = panel.view.layerStates.find(
    (s) => s.layerId === 'weather-radar',
  );
  assert.notEqual(state.status, 'ok');
  assert.equal(state.detail, 'No imagery');
});

test('a stale cyclone list with a storm in view keeps its stale state in the export', async () => {
  const row = {
    id: 'weather-cyclones',
    name: 'Storms',
    enabled: true,
    stats: { count: 1, stale: true, lastUpdate: Date.now() - 3600e3 },
  };
  const c = cards({
    scopeTier: { globe: false, band: 3 },
    liveLayers: () => [row],
    inspectorRows: [row],
    layerModule: () => ({ getAnalystRecords: () => [] }),
    inView: () => [
      {
        layerId: 'weather-cyclones',
        layerName: 'Storms',
        count: 1,
        scope: 'view',
        items: [
          {
            identity: {
              layerId: 'weather-cyclones',
              id: 'al01',
              label: 'Storm A',
              lat: 10.1,
              lon: 20.1,
            },
            title: 'Storm A',
            distanceKm: 10,
          },
        ],
      },
    ],
  });
  const panel = await readPanelContext(c, opts());
  const list = panel.view.layers.find((l) => l.layerId === 'weather-cyclones');
  assert.equal(list.count, 1);
  assert.equal(list.items.length, 1);
  // Inspect shows the Stale tone and problem line for this layer.
  assert.equal(list.status, 'stale');
});

test('Flights before its first snapshot is not exported as a confirmed zero', async () => {
  // Flights getStats() has no loading flag; lastUpdate is null until the first snapshot.
  const row = {
    id: 'flights',
    name: 'Flights',
    enabled: true,
    stats: { count: 0, lastUpdate: null },
  };
  const c = cards({
    scopeTier: { globe: false, band: 3 },
    liveLayers: () => [row],
    inspectorRows: [row],
    layerModule: () => ({ getAnalystRecords: () => [] }),
    inView: () => [
      {
        layerId: 'flights',
        layerName: 'Flights',
        count: 0,
        scope: 'view',
        items: [],
      },
    ],
  });
  const panel = await readPanelContext(c, opts());
  const list = panel.view.layers.find((l) => l.layerId === 'flights');
  // Inspect (flightsFeedStatus, updatedAt null) shows Loading here.
  assert.equal(list.count, null);
  assert.equal(list.status, 'loading');
});

test("a mission export reads its pad's local scopes as its card does", async () => {
  const asked = [];
  const c = cards({
    panelSurface: 'mission',
    liveLayers: () => [{ id: 'flights', name: 'Flights', stats: { count: 5 } }],
    inspectorGroup: (id, radius, o) => {
      asked.push([id, o]);
      return { scope: 'nearby', count: 0, items: [], beyond: [] };
    },
  });
  const missions = {
    enabled: true,
    mission: { id: 'm1', title: 'Starlink 12', lat: 28.5, lon: -80.6 },
  };
  await readPanelContext(c, opts({ missions, query: '' }));
  const flights = asked.find(([id]) => id === 'flights');
  assert.ok(flights, 'Flights was read at the pad');
  const [, o] = flights;
  assert.notEqual(o.cache, false);
  assert.equal(o.limit, LIST_ROWS);
  assert.deepEqual([o.anchor.lat, o.anchor.lon], [28.5, -80.6]);
});

test('the view export lists a layer on its first load where its card stands', async () => {
  const rows = [
    { id: 'volcanoes', name: 'Volcanoes', enabled: true, stats: { count: 1 } },
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: false,
      lifecycleState: 'enabling',
      stats: { loading: true },
    },
    {
      id: 'shipwrecks',
      name: 'Shipwrecks',
      enabled: true,
      stats: { count: 1 },
    },
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: false,
      lifecycleState: 'enabling',
      stats: { loading: true },
    },
    { id: 'local-dams', name: 'Dams', enabled: false, stats: {} },
  ];
  const live = rows.filter((row) => row.enabled);
  const c = cards({
    readViewContextShown: () => true,
    allLayers: () => rows,
    liveLayers: () => live,
    layerModule: () => ({ getAnalystRecords: () => [] }),
    inspectorGroups: () =>
      live.map(({ id }) => ({
        layerId: id,
        scope: 'view',
        count: 1,
        items: [{ title: id, identity: { layerId: id, id } }],
      })),
  });
  const { view } = await readPanelContext(c, opts());
  assert.deepEqual(
    view.layers.map(({ layerId, status, count }) => [layerId, status, count]),
    [
      ['volcanoes', 'ok', 1],
      ['earthquakes', 'loading', null],
      ['shipwrecks', 'ok', 1],
    ],
  );
});

test('the view export holds what Inspect shows of fields, overlays and filters on their first load', async () => {
  const starting = (id, name) => ({
    id,
    name,
    enabled: false,
    lifecycleState: 'enabling',
    stats: { loading: true },
  });
  const wind = { id: 'wind', name: 'Wind', enabled: true, stats: { count: 1 } };
  const rows = [
    starting('weather-radar', 'Rain radar'),
    wind,
    starting('air-pressure', 'Pressure'),
    starting('local-firms', 'Active Fires'),
    { id: 'seamarks', name: 'Sea marks', enabled: false, stats: {} },
  ];
  const modules = {
    'weather-radar': {},
    seamarks: {},
    wind: { getValueAt() {} },
    'air-pressure': { getValueAt() {} },
    'local-firms': {
      getAnalystRecords: () => [],
      getRowControls: () => ({ filtersInCard: true, info: '3 of 9' }),
    },
  };
  const view = async (over) =>
    (
      await readPanelContext(
        cards({
          allLayers: () => rows,
          liveLayers: () => [wind],
          layerModule: (id) => modules[id],
          valueAt: (id) =>
            ({ wind: { value: '12 km/h' }, 'air-pressure': null })[id],
          ...over,
        }),
        opts(),
      )
    ).view;
  const states = (list) => list.map(({ layerId, status }) => [layerId, status]);

  const close = await view();
  assert.deepEqual(states(close.fields), [
    ['wind', 'ok'],
    ['air-pressure', 'pending'],
  ]);
  assert.deepEqual(states(close.layerStates), [['weather-radar', 'loading']]);
  assert.deepEqual(
    close.filters.map(({ layerId }) => layerId),
    ['local-firms'],
  );

  const globe = await view({ scopeTier: { globe: true, band: 0 } });
  assert.deepEqual(globe.fields, []);
  assert.deepEqual(states(globe.layerStates), [
    ['weather-radar', 'loading'],
    ['wind', 'ok'],
    ['air-pressure', 'loading'],
  ]);
});

test("an item's conditions leave out a field on its first load, as its card does", async () => {
  const c = cards({
    card: {
      key: 'earthquakes:one',
      layerId: 'earthquakes',
      identity: { id: 'one' },
      lat: 10,
      lon: 20,
    },
    allLayers: () => [
      {
        id: 'wind',
        name: 'Wind',
        enabled: false,
        lifecycleState: 'enabling',
        stats: { loading: true },
      },
    ],
    valueAt: () => null,
  });
  const { conditions } = await readPanelContext(c, opts());
  assert.deepEqual(conditions.fields, []);
});
