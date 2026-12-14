// src/ui/spotHazards.test.mjs — a picked card's Nearby keeps the natural
// hazards near the item from their public feeds (earthquakes, tropical
// storms, wildfire perimeters) also while those layers are off; satellite
// fire hits are asked for only while FIRMS is on. Over happy-dom.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import { createPinia } from 'pinia';
import { createApp, h, nextTick, reactive, ref } from 'vue';
import { setContextRadiusKm, CONTEXT_RADIUS_STEPS } from './contextRadius.js';
import {
  closeContextSearch,
  contextSearchOpen,
  contextSearchText,
} from './contextSearch.js';
import { createCyclonesLayer } from '../layers/cyclones/index.js';
import SpotConditions from './views/panels/SpotConditions.vue';
import { useOmnibarStore } from './stores/omnibar.js';
import { useEntityCardStore } from './stores/entityCard.js';

const HERE = { lat: 30.27, lon: -97.74 };
// The feeds are dated from when this file loaded; a test reading their ages
// holds the clock there (`holdLoadTime`).
const LOADED_AT = Date.now();
const holdLoadTime = (t) =>
  t.mock.timers.enable({ apis: ['Date'], now: LOADED_AT });
const issuedAt = new Date(LOADED_AT - 3600_000).toISOString();
const FEEDS = {
  'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson': {
    type: 'FeatureCollection',
    features: [
      {
        id: 'q1',
        type: 'Feature',
        properties: {
          mag: 4.6,
          place: '10 km N of Austin',
          time: LOADED_AT - 3 * 3600_000,
        },
        geometry: { type: 'Point', coordinates: [-97.7, 30.35, 5] },
      },
    ],
  },
  '/api/cyclones': {
    schemaVersion: 1,
    source: 'NOAA NHC / CPHC',
    attribution: 'NOAA/NWS',
    coverage: 'Atlantic',
    fetchedAt: LOADED_AT,
    stale: false,
    unavailable: false,
    reason: null,
    storms: [
      {
        id: 'al052026',
        name: 'Testa',
        classification: 'TS',
        basin: 'AL',
        position: { longitude: -96.9, latitude: 29.4 },
        positionAt: issuedAt,
        issuedAt,
        advisoryNumber: '3',
        windKt: 45,
        pressureHpa: 1000,
        movement: { directionDegrees: null, speedKt: null },
        advisoryUrl: 'https://www.nhc.noaa.gov/text/MIATCMAT5.shtml',
        outlookUrl: 'https://www.nhc.noaa.gov/gtwo.php?basin=atlc&fdays=7',
        geometryStatus: 'pending',
        geometryAdvisoryNumber: null,
        forecastPoints: [],
        track: null,
        cone: null,
      },
    ],
  },
  '/api/fire-perimeters': {
    rows: [
      {
        name: 'Ridge Fire',
        acres: 1200,
        containedPct: 40,
        polygons: [
          [
            [
              [-97.9, 30.1],
              [-97.8, 30.1],
              [-97.8, 30.2],
              [-97.9, 30.1],
            ],
          ],
        ],
      },
    ],
    stale: false,
    fetchedAt: LOADED_AT,
  },
  '/api/firms': {
    fires: [{ lat: 30.3, lon: -97.6 }],
  },
};

function fixture(
  t,
  {
    firmsOn,
    props = {},
    feeds = FEEDS,
    cover = null,
    layers = [],
    setLayerAnswer = true,
    viewShown = null,
  },
) {
  const asked = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    const body = await feeds[String(url)];
    if (body instanceof Response) return body.clone();
    return body ? Response.json(body) : new Response('', { status: 503 });
  };
  document.body.replaceChildren();
  const pinia = createPinia();
  // Every hazard layer is off; FIRMS only as asked.
  const firms = { id: 'local-firms', name: 'Active Fires', enabled: firmsOn };
  const turnedOn = [];
  useOmnibarStore(pinia).connect({
    setLayer: async (...args) => {
      turnedOn.push(args);
      return setLayerAnswer;
    },
    layers: () => [
      { id: 'earthquakes', name: 'Earthquakes', enabled: false },
      { id: 'weather-cyclones', name: 'Tropical Storms', enabled: false },
      { id: 'fire-perimeters', name: 'Fire Perimeters', enabled: false },
      firms,
    ],
  });
  // The data manager's layer changes, as the app's manager sends them.
  const listeners = new Set();
  const notifyLayers = () => {
    for (const listener of listeners) listener({ type: 'visibility' });
  };
  const flown = [];
  useOmnibarStore(pinia).connectRunner((name, args) =>
    flown.push([name, args]),
  );
  const manager = {
    layers: new Map(layers.map((layer) => [layer.id, layer])),
    isEnabled: (id) => layers.some((layer) => layer.id === id && layer.enabled),
    getAll: () => layers,
    subscribe: (listener) => (
      listeners.add(listener),
      () => listeners.delete(listener)
    ),
  };
  useEntityCardStore(pinia).connect({
    dataManager: () => manager,
    selectionCover: () => cover?.value ?? null,
  });
  const shown = reactive({
    lat: HERE.lat,
    lon: HERE.lon,
    excludeKey: 'flights:a1',
    ownLayer: 'flights',
    ...props,
  });
  const app = createApp({
    render: () =>
      h('article', { id: 'entity-card' }, [
        h('h3', { class: 'entity-card__title' }, 'Selected item'),
        h(SpotConditions, { ...shown, key: shown.excludeKey }),
      ]),
  }).use(pinia);
  // Whether Context shows the card (false on another phone sheet).
  if (viewShown) app.provide('contextViewShown', viewShown);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => {
    app.unmount();
    globalThis.fetch = realFetch;
    setContextRadiusKm(250);
  });
  return { asked, firms, shown, notifyLayers, flown, turnedOn, pinia };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  }
};
const rows = () =>
  [...document.querySelectorAll('.spot-conditions__hazards li')].map(
    (row) => row.className,
  );

test('an empty satellite swath fills each layer independently and retains public hazards', async (t) => {
  const makeLayer = (id, offsets) => ({
    id,
    name: id,
    enabled: true,
    module: {
      getAnalystRecords: () =>
        offsets.map((offset, index) => ({
          id: `${id}-${index}`,
          icao24: `00${index}`,
          callsign: `TEST${index}`,
          name: `Fixture ${index}`,
          lat: HERE.lat + offset,
          lon: HERE.lon,
        })),
    },
  });
  fixture(t, {
    firmsOn: false,
    props: { ownLayer: 'satellites', excludeKey: 'satellites:1', swathKm: 20 },
    layers: [
      makeLayer('flights', [0.2, 0.4, 0.6, 0.8, 1]),
      makeLayer('bikeshare', [0.3, 0.5, 0.7, 0.9]),
    ],
  });
  await settle();
  const near = document.querySelector('.spot-conditions__near');
  assert.ok(near);
  assert.match(near.textContent, /Outside the swath/);
  assert.equal(
    near.querySelectorAll('[data-spatial-layer="flights"] [data-row-key]')
      .length,
    5,
  );
  assert.equal(
    near.querySelector('[data-spatial-layer="flights"] strong').textContent,
    '0',
  );
  assert.equal(
    near.querySelectorAll('[data-spatial-layer="bikeshare"] [data-row-key]')
      .length,
    4,
  );
  assert.ok(document.querySelector('.spot-conditions__hazards li'));
});

test('satellite Nearby fills five satellite rows even when flights already fill their own list', async (t) => {
  for (const { swathKm, inside, outside, divider, label } of [
    {
      swathKm: null,
      inside: [],
      outside: [3, 4, 5, 6, 7, 8],
      divider: 'Beyond 250 km',
      label: 'no sensor',
    },
    {
      swathKm: 20,
      inside: [0.01],
      outside: [0.2, 0.3, 0.4, 0.5, 0.6],
      divider: 'Outside the swath',
      label: 'one inside',
    },
    {
      swathKm: 20,
      inside: [0.01, 0.02, 0.03, 0.04],
      outside: [0.2, 0.3],
      divider: 'Outside the swath',
      label: 'four inside',
    },
  ]) {
    await t.test(label, async (t) => {
      const records = [0, ...inside, ...outside].map((offset, index) => ({
        noradId: String(index + 1),
        name: `Fixture satellite ${index + 1}`,
        lat: HERE.lat + offset,
        lon: HERE.lon,
      }));
      fixture(t, {
        firmsOn: false,
        props: { ownLayer: 'satellites', excludeKey: 'satellites:1', swathKm },
        layers: [
          {
            id: 'satellites',
            name: 'Satellites',
            enabled: true,
            module: { getAnalystRecords: () => records },
          },
          {
            id: 'flights',
            name: 'Live Flights',
            enabled: true,
            module: {
              getAnalystRecords: () =>
                Array.from({ length: 6 }, (_, index) => ({
                  icao24: `00${index}`,
                  callsign: `TEST${index}`,
                  lat: HERE.lat + 0.01 * (index + 1),
                  lon: HERE.lon,
                })),
            },
          },
        ],
      });
      await settle();
      const near = document.querySelector('.spot-conditions__near');
      assert.equal(
        near.querySelector('[data-spatial-layer="flights"] strong').textContent,
        '6',
      );
      const satellites = near.querySelector(
        '[data-spatial-layer="satellites"]',
      );
      assert.ok(satellites);
      // Nothing inside a radius (no sensor): the head counts the nearest
      // listed past it; inside a swath it counts what the swath holds.
      assert.equal(
        satellites.querySelector('strong').textContent,
        swathKm ? String(inside.length) : '5',
      );
      assert.ok(
        satellites
          .querySelector('.layer-card__divider')
          .textContent.includes(divider),
      );
      assert.deepEqual(
        [...satellites.querySelectorAll('[data-row-key]')].map(
          (row) => row.dataset.rowKey,
        ),
        [
          'satellites:2',
          'satellites:3',
          'satellites:4',
          'satellites:5',
          'satellites:6',
        ],
      );
    });
  }
});

test('with the hazard layers off, a picked card still lists the quake, storm and fire perimeter near it, and asks nothing of FIRMS', async (t) => {
  holdLoadTime(t);
  const { asked } = fixture(t, { firmsOn: false });
  await settle();
  const detail = (kind) =>
    document.querySelector(
      `.spot-conditions__hazard--${kind} .spot-conditions__row-detail`,
    ).textContent;
  assert.match(detail('quake'), /10 km N of Austin · 3 h ago/);
  assert.match(detail('storm'), /1 h ago/);
  assert.doesNotMatch(
    detail('wildfire'),
    /ago/,
    'an undated report has no observation age',
  );
  assert.deepEqual(rows().sort(), [
    'spot-conditions__hazard--quake',
    'spot-conditions__hazard--storm',
    'spot-conditions__hazard--wildfire',
  ]);
  const text = document.querySelector('.spot-conditions__hazards').textContent;
  for (const name of [/M4\.6 earthquake/, /Tropical storm Testa/, /Ridge Fire/])
    assert.match(text, name);
  assert.equal(
    asked.some((url) => url.includes('/api/firms')),
    false,
    'no FIRMS request while its layer is off',
  );
});

test('a hazard at the card location shows zero distance without a direction', async (t) => {
  fixture(t, { firmsOn: false, props: { lat: 30.35, lon: -97.7 } });
  await settle();
  assert.equal(
    document
      .querySelector(
        '.spot-conditions__hazard--quake .spot-conditions__row-meta',
      )
      .textContent.trim(),
    '0.0 km',
  );
});

test('with FIRMS on, its satellite fire hits are listed too', async (t) => {
  const { asked } = fixture(t, { firmsOn: true });
  await settle();
  assert.ok(asked.some((url) => url.includes('/api/firms')));
  assert.ok(rows().includes('spot-conditions__hazard--hotspots'));
});

// The feed cache is shared and lasts five minutes; these tests move the
// clock past it where they need a fresh read.
let clockShift = 0;
const realNow = Date.now;
const shiftClock = (t, ms) => {
  clockShift += ms;
  Date.now = () => realNow() + clockShift;
  t.after(() => {
    Date.now = realNow;
  });
};
const firmsAsks = (asked) =>
  asked.filter((url) => url.includes('/api/firms')).length;

test('a successful read with nothing near shows no hazard block', async (t) => {
  shiftClock(t, 6 * 60_000);
  fixture(t, { firmsOn: true, props: { lat: -40, lon: 170 } });
  await settle();
  assert.equal(document.querySelector('.spot-conditions__hazards'), null);
});

test('pending hazard feeds show Loading', async (t) => {
  shiftClock(t, 6 * 60_000);
  const reply = Promise.withResolvers();
  fixture(t, {
    firmsOn: false,
    feeds: Object.fromEntries(
      Object.keys(FEEDS).map((url) => [url, reply.promise]),
    ),
  });
  t.after(() => reply.resolve());
  await settle();
  const block = document.querySelector('.spot-conditions__hazards');
  assert.equal(block.querySelector('.spot-conditions__count').textContent, '…');
  assert.equal(
    block.querySelector('.spot-conditions__source').textContent,
    'Loading',
  );
});

test('failure of every requested hazard feed shows Unavailable', async (t) => {
  shiftClock(t, 6 * 60_000);
  fixture(t, { firmsOn: false, feeds: {} });
  await settle();
  const block = document.querySelector('.spot-conditions__hazards');
  const count = block.querySelector('.spot-conditions__count');
  assert.equal(count.textContent, '—');
  assert.equal(count.title, 'Unavailable');
  assert.match(block.textContent, /USGS: Unavailable/);
  assert.match(block.textContent, /NOAA NHC: Unavailable/);
  assert.match(block.textContent, /NIFC WFIGS: Unavailable/);
  assert.doesNotMatch(block.textContent, /NASA FIRMS/);
});

test('unavailable cyclone data and a missing FIRMS key are identified alongside healthy rows', async (t) => {
  shiftClock(t, 6 * 60_000);
  const { firms, notifyLayers } = fixture(t, {
    firmsOn: true,
    feeds: {
      ...FEEDS,
      '/api/cyclones': {
        ...FEEDS['/api/cyclones'],
        unavailable: true,
        storms: [],
      },
      '/api/firms': Response.json({ error: 'no_key' }, { status: 503 }),
    },
  });
  await settle();
  const credit = document.querySelector(
    '.spot-conditions__hazards .spot-conditions__source',
  );
  assert.match(credit.textContent, /USGS/);
  assert.doesNotMatch(credit.textContent, /USGS: Unavailable/);
  assert.match(credit.textContent, /NOAA NHC: Unavailable/);
  assert.match(credit.textContent, /NASA FIRMS: Unavailable/);
  assert.equal(rows().length, 2);
  firms.enabled = false;
  notifyLayers();
  await settle();
  assert.doesNotMatch(credit.textContent, /NASA FIRMS/);
});

test('FIRMS turned off is read live: a radius change asks nothing of FIRMS before the next poll', async (t) => {
  shiftClock(t, 6 * 60_000);
  const { asked, firms } = fixture(t, { firmsOn: true });
  await settle();
  const before = firmsAsks(asked);
  assert.ok(before >= 1, 'FIRMS asked while on');
  // Its cached snapshot expires, FIRMS goes off, the radius moves at once.
  shiftClock(t, 6 * 60_000);
  firms.enabled = false;
  setContextRadiusKm(CONTEXT_RADIUS_STEPS.find((km) => km !== 250));
  await settle();
  assert.equal(
    firmsAsks(asked),
    before,
    'no /api/firms request with FIRMS off',
  );
  assert.ok(
    !rows().includes('spot-conditions__hazard--hotspots'),
    'no fire-hit row with FIRMS off',
  );
});

test('hazards reuse cached feeds until the scheduled five-minute refresh reads them again', async (t) => {
  const ttl = 5 * 60_000;
  clockShift += ttl + 60_000;
  t.mock.timers.enable({
    apis: ['Date', 'setInterval'],
    now: realNow() + clockShift,
  });
  const { asked } = fixture(t, { firmsOn: false });
  await settle();
  const reads = () =>
    asked.filter((url) => url.includes('/api/cyclones')).length;
  assert.equal(reads(), 1);
  t.mock.timers.tick(ttl - 1);
  setContextRadiusKm(CONTEXT_RADIUS_STEPS.find((km) => km !== 250));
  await settle();
  assert.equal(reads(), 1, 'changing radius still uses the cached feed');
  t.mock.timers.tick(1);
  await settle();
  assert.equal(reads(), 2, 'the scheduled refresh fetches the expired feed');
  clockShift += ttl;
});

test('a satellite card warns of hazards within the Context radius, not just its swath', async (t) => {
  fixture(t, { firmsOn: false, props: { swathKm: 4, ownLayer: 'satellites' } });
  await settle();
  assert.ok(
    rows().includes('spot-conditions__hazard--quake'),
    'the quake about 10 km off',
  );
});

test('the hazard rows credit their feeds in the card', async (t) => {
  fixture(t, { firmsOn: false });
  await settle();
  const credit = document.querySelector(
    '.spot-conditions__hazards .spot-conditions__source',
  );
  assert.ok(credit, 'a source line under the hazards');
  for (const name of ['USGS', 'NOAA NHC', 'NIFC WFIGS'])
    assert.match(credit.textContent, new RegExp(name));
  assert.doesNotMatch(credit.textContent, /NASA FIRMS/);
});

test('turning FIRMS off or on changes its rows at once, and a stale row does nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { firms, notifyLayers, flown } = fixture(t, { firmsOn: true });
  await settle();
  const hotspot = () =>
    document.querySelector('.spot-conditions__hazard--hotspots button');
  assert.ok(hotspot(), 'fire hits listed with FIRMS on');
  const stale = hotspot();
  // FIRMS goes off; the layer change arrives, the 4 s poll does not.
  firms.enabled = false;
  notifyLayers();
  await settle();
  assert.equal(hotspot(), null, 'the row goes at once');
  stale.click();
  await settle();
  assert.deepEqual(flown, [], 'a row kept from before does nothing');
  // And back on: the row returns without waiting for the poll.
  firms.enabled = true;
  notifyLayers();
  await settle();
  assert.ok(hotspot(), 'the row returns at once');
  hotspot().click();
  const [[action, args]] = flown;
  assert.equal(action, 'fly_to_location');
  assert.ok(Number.isFinite(args.latitude) && Number.isFinite(args.longitude));
  assert.equal(
    args.query,
    undefined,
    'coordinate flight keeps the selected card',
  );
});

test('the hazard heading counts results beyond the five displayed rows', async (t) => {
  shiftClock(t, 6 * 60_000);
  const feed = Object.keys(FEEDS).find((url) =>
    url.includes('earthquake.usgs.gov'),
  );
  const [quake] = FEEDS[feed].features;
  fixture(t, {
    firmsOn: false,
    feeds: {
      ...FEEDS,
      [feed]: {
        ...FEEDS[feed],
        features: Array.from({ length: 13 }, (_, index) => ({
          ...quake,
          id: `q${index}`,
          properties: { ...quake.properties, place: `Near Austin ${index}` },
          geometry: {
            type: 'Point',
            coordinates: [-97.7 + index * 0.01, 30.35, 5],
          },
        })),
      },
    },
  });
  await settle();
  assert.equal(rows().length, 5);
  assert.equal(
    document.querySelector('.spot-conditions__hazards .spot-conditions__count')
      ?.textContent,
    '15',
  );
  t.after(closeContextSearch);
  contextSearchOpen.value = true;
  contextSearchText.value = 'Near Austin';
  await nextTick();
  assert.equal(rows().length, 12);
  assert.equal(
    document.querySelector('.spot-conditions__hazards .spot-conditions__count')
      ?.textContent,
    '13',
  );
});

test('picking a hazard whose layer is off turns that layer on to open the hazard there', async (t) => {
  const { flown, turnedOn } = fixture(t, { firmsOn: false });
  await settle();
  const quake = document.querySelector(
    '.spot-conditions__hazard--quake button',
  );
  assert.equal(
    quake.querySelector('.spot-conditions__row-layer').title,
    'Layer off',
  );
  quake.click();
  await settle();
  // Its layer turns on as a row click would; the quake then opens on it.
  assert.deepEqual(turnedOn, [['earthquakes', true]]);
  assert.equal(flown.length, 0, 'no bare fly-to while the item opens');
});

test('the hazard opens as its own item once its layer is on, with Back to this card', async (t) => {
  const { turnedOn, pinia } = fixture(t, { firmsOn: false });
  const store = useEntityCardStore(pinia);
  const opened = [];
  store.open = (identity, options) => (opened.push([identity, options]), true);
  await settle();
  document.querySelector('.spot-conditions__hazard--quake button').click();
  await settle();
  assert.deepEqual(turnedOn, [['earthquakes', true]]);
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0].layerId, 'earthquakes');
  assert.ok(opened[0][0].id, 'the quake by its id');
  // Back returns focus to the hazard row that opened it.
  assert.deepEqual(opened[0][1], {
    fromCard: true,
    fly: true,
    viaKey: `hazard:earthquakes:${opened[0][0].id}`,
  });
  assert.ok(
    document.querySelector(
      `.spot-conditions__hazard--quake button[data-row-key="hazard:earthquakes:${opened[0][0].id}"]`,
    ),
    'the row carries the key Back looks for',
  );
});

test('a hazard whose layer will not turn on opens nothing', async (t) => {
  const { turnedOn, pinia, flown } = fixture(t, {
    firmsOn: false,
    setLayerAnswer: false,
  });
  const store = useEntityCardStore(pinia);
  const opened = [];
  store.open = (identity) => (opened.push(identity), true);
  await settle();
  document.querySelector('.spot-conditions__hazard--quake button').click();
  await settle();
  assert.deepEqual(turnedOn, [['earthquakes', true]]);
  assert.equal(opened.length, 0);
  assert.equal(flown.length, 0);
});

test('a satellite card lists no remembered rows for layers it does not list past the swath', async (t) => {
  const layers = ['local-dams', 'bikeshare'].map((id) => ({
    id,
    enabled: true,
    name: id,
    module: {
      getAnalystRecords: () => [],
      getSeenRecords: () => [
        {
          id: 'one',
          name: 'Remembered site',
          lat: HERE.lat + 0.5,
          lon: HERE.lon,
        },
      ],
    },
  }));
  fixture(t, {
    props: { ownLayer: 'satellites', excludeKey: 'satellites:1', swathKm: 20 },
    layers,
  });
  await settle();
  assert.ok(
    !document.querySelector('.spot-conditions__near [data-layer="local-dams"]'),
  );
  assert.match(
    document.querySelector('.spot-conditions__near [data-layer="bikeshare"]')
      .textContent,
    /Remembered site/,
  );
});

for (const move of ['camera move', 'fly-only hazard pick']) {
  test(`a pending hazard pick gives way to a ${move}`, async (t) => {
    const { pinia, notifyLayers, flown } = fixture(t, { firmsOn: true });
    const store = useEntityCardStore(pinia);
    let revision = 0,
      calls = 0;
    store.cameraRevision = () => revision;
    store.open = () => (++calls, false);
    await settle();
    document.querySelector('.spot-conditions__hazard--quake button').click();
    await settle();
    assert.equal(calls, 1);
    if (move === 'camera move') revision++;
    else {
      document
        .querySelector('.spot-conditions__hazard--hotspots button')
        .click();
      assert.equal(flown.length, 1);
    }
    notifyLayers();
    // The pick retries on the layer update, in Vue's next flush.
    await settle();
    assert.equal(calls, 1);
  });
}

for (const [kind, note] of [
  ['quake', "Couldn't find that quake on its layer"],
  ['storm', "Couldn't find that storm on its layer"],
  ['wildfire', "Couldn't find that fire on its layer"],
]) {
  test(`a ${kind} pick its layer never shows says so after the wait, until the next pick`, async (t) => {
    shiftClock(t, 6 * 60_000);
    const perimeters = FEEDS['/api/fire-perimeters'];
    const { pinia } = fixture(t, {
      firmsOn: true,
      feeds: {
        ...FEEDS,
        '/api/fire-perimeters': {
          ...perimeters,
          rows: [{ ...perimeters.rows[0], stableId: 'ridge' }],
        },
      },
    });
    const store = useEntityCardStore(pinia);
    store.open = () => false;
    await settle();
    const status = () =>
      document.querySelector('.spot-conditions__hazards [role="status"]');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    document.querySelector(`.spot-conditions__hazard--${kind} button`).click();
    for (let i = 0; i < 5; i++) await nextTick();
    t.mock.timers.tick(59_999);
    await nextTick();
    assert.equal(status(), null, 'nothing while it still waits');
    t.mock.timers.tick(1);
    await nextTick();
    assert.equal(status()?.textContent, note);
    document.querySelector('.spot-conditions__hazard--hotspots button').click();
    await nextTick();
    assert.equal(status(), null, 'the next pick clears it');
  });
}

test("a storm hazard opens its storm's card on the real store, and Back returns to the origin", async (t) => {
  const cyclone = createCyclonesLayer({
    feed: { getSnapshot: async () => FEEDS['/api/cyclones'] },
    createRendering: () => ({
      setSnapshot: async () => true,
      setSelection() {},
      clear() {},
      destroy() {},
    }),
  });
  cyclone.init(null);
  cyclone.enable();
  t.after(() => cyclone.destroy());
  const { pinia, notifyLayers } = fixture(t, {
    firmsOn: false,
    layers: [
      {
        id: 'weather-cyclones',
        enabled: true,
        name: 'Storms',
        module: cyclone,
      },
      {
        id: 'flights',
        enabled: true,
        name: 'Flights',
        module: {
          getAnalystRecords: () => [{ id: 'a1', name: 'Origin', ...HERE }],
        },
      },
    ],
  });
  const store = useEntityCardStore(pinia);
  t.after(() => store.clear());
  assert.ok(store.open({ layerId: 'flights', id: 'a1' }));
  const origin = store.card.key;
  await settle();
  document.querySelector('.spot-conditions__hazard--storm button').click();
  await nextTick();
  assert.equal(store.card.key, origin);
  await cyclone.update();
  notifyLayers();
  await settle();
  assert.equal(store.card.identity.id, 'cyclone:al052026');
  assert.ok(store.back());
  assert.equal(store.card.key, origin);
});

test('one named storm in the radius lists once in Nearby', async (t) => {
  const cyclone = createCyclonesLayer({
    feed: { getSnapshot: async () => FEEDS['/api/cyclones'] },
    createRendering: () => ({
      setSnapshot: async () => true,
      setSelection() {},
      clear() {},
      destroy() {},
    }),
  });
  cyclone.init(null);
  cyclone.enable();
  await cyclone.update();
  t.after(() => cyclone.destroy());
  const { pinia } = fixture(t, {
    firmsOn: false,
    layers: [
      {
        id: 'weather-cyclones',
        enabled: true,
        name: 'Storms',
        module: cyclone,
      },
      {
        id: 'flights',
        enabled: true,
        name: 'Flights',
        module: {
          getAnalystRecords: () => [{ id: 'a1', name: 'Origin', ...HERE }],
        },
      },
    ],
  });
  const store = useEntityCardStore(pinia);
  t.after(() => store.clear());
  assert.ok(store.open({ layerId: 'flights', id: 'a1' }));
  await settle();
  const text = document.body.textContent.replace(/\s+/g, ' ');
  const head = /Cyclone advisories (\d+)/.exec(text);
  assert.ok(head, 'the storms group is listed');
  assert.equal(head[1], '1', `one advisory counted (got ${head[1]})`);
  const group = text.slice(head.index, text.indexOf('Live', head.index));
  assert.equal(
    (group.match(/Testa/g) || []).length,
    1,
    `one Testa row: ${group}`,
  );
});

for (const changed of [false, true]) {
  test(
    changed
      ? 'a hazard pick still waiting is dropped when Clean View comes on'
      : 'a waiting hazard pick opens while its cover stays the same',
    async (t) => {
      const cover = { value: { cleanView: null, reconstruction: null } };
      const { pinia, notifyLayers } = fixture(t, { firmsOn: false, cover });
      let ready = false;
      const opened = [];
      useEntityCardStore(pinia).open = (identity) =>
        ready && (opened.push(identity), true);
      await settle();
      document.querySelector('.spot-conditions__hazard--quake button').click();
      await settle();
      if (changed) cover.value = { cleanView: 1, reconstruction: null };
      ready = true;
      notifyLayers();
      await settle();
      assert.equal(opened.length, changed ? 0 : 1);
    },
  );
}

test('the expired-pick note stays when its only hazard leaves the list', async (t) => {
  shiftClock(t, 6 * 60_000);
  const { pinia, shown } = fixture(t, {
    firmsOn: false,
    feeds: {
      ...FEEDS,
      '/api/cyclones': { ...FEEDS['/api/cyclones'], storms: [] },
      '/api/fire-perimeters': { ...FEEDS['/api/fire-perimeters'], rows: [] },
    },
  });
  useEntityCardStore(pinia).open = () => false;
  await settle();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  document.querySelector('.spot-conditions__hazard--quake button').click();
  for (let i = 0; i < 5; i++) await nextTick();
  t.mock.timers.tick(60_000);
  await nextTick();
  shown.lat += 5;
  for (let i = 0; i < 10; i++) {
    await nextTick();
    t.mock.timers.tick(500);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(document.querySelector('.spot-conditions__hazard--quake'), null);
  assert.equal(
    document.querySelector('.spot-conditions__hazards [role="status"]')
      ?.textContent,
    "Couldn't find that quake on its layer",
  );
});

test('keyboard opening a hazard keeps focus inside Context', async (t) => {
  const { pinia, shown } = fixture(t, { firmsOn: false });
  const store = useEntityCardStore(pinia);
  store.open = (identity) => {
    shown.excludeKey = `${identity.layerId}:${identity.id}`;
    return true;
  };
  await settle();
  const button = document.querySelector(
    '.spot-conditions__hazard--quake button',
  );
  button.focus();
  assertSameNode(document.activeElement, button);
  button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  await settle();
  assert.match(shown.excludeKey, /^earthquakes:/, 'the quake opened');
  assertSameNode(
    document.activeElement,
    document.querySelector('#entity-card .entity-card__title'),
  );
});

test('a radius that leaves nothing listed keeps its control to widen again', async (t) => {
  // A fresh feed snapshot: the five-minute cache is module-wide.
  shiftClock(t, 6 * 60_000);
  setContextRadiusKm(250);
  // One quake about 100 km north of the card; nothing else; no layer on.
  const feeds = {
    ...FEEDS,
    'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson':
      {
        type: 'FeatureCollection',
        features: [
          {
            id: 'q100',
            type: 'Feature',
            properties: { mag: 4.6, place: 'far', time: Date.now() - 3600_000 },
            geometry: {
              type: 'Point',
              coordinates: [HERE.lon, HERE.lat + 0.9, 5],
            },
          },
        ],
      },
    '/api/cyclones': { ...FEEDS['/api/cyclones'], storms: [] },
    '/api/fire-perimeters': { ...FEEDS['/api/fire-perimeters'], rows: [] },
  };
  fixture(t, { firmsOn: false, feeds, layers: [] });
  await settle();
  assert.ok(
    document.querySelector('.spot-conditions__hazard--quake'),
    'quake listed at 250 km',
  );
  assert.ok(document.querySelector('.spot-conditions__radius'));
  setContextRadiusKm(25);
  await settle();
  assert.equal(
    document.querySelector('.spot-conditions__hazard--quake'),
    null,
    'quake gone at 25 km',
  );
  assert.ok(
    document.querySelector('.spot-conditions__radius'),
    'the radius control stays so it can be widened again',
  );
});

test('a pending hazard pick gives way to a later photo or place pick, and outranks an earlier one', async (t) => {
  const { pinia, notifyLayers } = fixture(t, { firmsOn: true });
  const store = useEntityCardStore(pinia);
  let calls = 0;
  store.open = () => (++calls, false);
  await settle();
  const earlier = store.claimDeferredPick();
  document.querySelector('.spot-conditions__hazard--quake button').click();
  await settle();
  assert.equal(earlier(), false, 'an earlier photo pick gives way');
  assert.equal(calls, 1);
  // A later photo or place pick takes over: the hazard opens no more.
  store.claimDeferredPick();
  notifyLayers();
  await settle();
  assert.equal(calls, 1);
});

test('a pending hazard pick ends when its card leaves the screen', async (t) => {
  const viewShown = ref(true);
  const { pinia, notifyLayers } = fixture(t, { firmsOn: true, viewShown });
  const store = useEntityCardStore(pinia);
  let calls = 0;
  store.open = () => (++calls, false);
  await settle();
  document.querySelector('.spot-conditions__hazard--quake button').click();
  await settle();
  assert.equal(calls, 1);
  viewShown.value = false;
  await settle();
  viewShown.value = true;
  notifyLayers();
  await settle();
  assert.equal(calls, 1);
});

test('turning the hazard layer off ends its pending pick without a missing note', async (t) => {
  const quakes = {
    id: 'earthquakes',
    name: 'Earthquakes',
    enabled: true,
    module: { getAnalystRecords: () => [] },
  };
  const { pinia, notifyLayers } = fixture(t, {
    firmsOn: true,
    layers: [quakes],
  });
  const store = useEntityCardStore(pinia);
  let calls = 0;
  store.open = () => (++calls, false);
  await settle();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  document.querySelector('.spot-conditions__hazard--quake button').click();
  for (let i = 0; i < 5; i++) await nextTick();
  quakes.enabled = false;
  notifyLayers();
  for (let i = 0; i < 5; i++) await nextTick();
  quakes.enabled = true;
  notifyLayers();
  for (let i = 0; i < 5; i++) await nextTick();
  t.mock.timers.tick(60_000);
  await nextTick();
  assert.equal(calls, 1);
  assert.equal(
    document.querySelector('.spot-conditions__hazards [role="status"]'),
    null,
  );
});
