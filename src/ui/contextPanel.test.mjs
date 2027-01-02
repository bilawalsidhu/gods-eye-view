import {
  _resetOwnerFlagsForTest,
  ownerFlagStyle,
  preloadOwnerFlags,
} from './ownerFlag.js';
// src/ui/contextPanel.test.mjs — the Context panel: what is picked, led by
// its hero, or situational awareness of the layers that are on, over
// happy-dom.
import '../testSupport/registerDom.mjs';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from '../render/cesium/draw.js';
import { readPanelContext } from './panelContext.js';
import { createGevActionRunner, showStreetLevel } from '../voice/gevActions.js';
import { styleFixture } from '../testSupport/styleFixture.mjs';
import { fakeLayerManager } from '../testSupport/fakeLayerManager.mjs';
import { satelliteTle } from '../testSupport/satelliteTle.mjs';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import assert from 'node:assert/strict';
import { useCctvStore } from './stores/cctv.js';
import { useLiveStore } from './stores/live.js';
import { useWorldTimeStore } from './stores/worldTime.js';
import { useStationStore } from './stores/station.js';
import { LiveControls } from './liveControls.js';
import { createPinia, setActivePinia } from 'pinia';
import {
  computed,
  createApp,
  h,
  nextTick,
  render as renderVue,
  watch,
} from 'vue';
import ContextView from './views/ContextView.vue';
import Omnibar from './views/panels/Omnibar.vue';
import WorldTimeline from './views/panels/WorldTimeline.vue';
import { resetListCardMemory } from './kit/ContextListCard.vue';
import LayerPanelsView from './views/LayerPanelsView.vue';
import PhoneTabBar from './views/panels/PhoneTabBar.vue';
import EntityPreview from './views/panels/EntityPreview.vue';
import { LayerPanel } from './layerPanel.js';
import { worldClock as pageWorldClock } from '../time/worldClock.js';
import { createLayerFinder } from './layerFinderFilter.js';
import { layerGuide, layerSettingsGuide } from './omnibarGuide.js';
import { useLayerFinderStore } from './stores/layerFinder.js';
import {
  createContextCardOpener,
  INSPECTOR_PULSE_MS,
  LIST_ROWS,
  useEntityCardStore,
} from './stores/entityCard.js';
import { coverStartPanels } from './coveredStartPanels.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { useStreetLevelStore } from './stores/streetLevel.js';
import { usePinnedStore } from './stores/pinned.js';
import { useDockedStore } from './stores/docked.js';
import { placeStreetLevelViewer } from './streetLevelViewerPlacement.js';
import { StreetLevelControls } from './streetLevelControls.js';
import { StyleManager } from './applicationShell.js';
import { applicationPinia } from './vueRuntime.js';
import { createGoogleProvider } from '../layers/streetLevel/providers/google/index.js';
import { createStreetLevelLayer } from '../layers/streetLevel/index.js';
import {
  fakeCesiumViewer,
  posingStreetLevelProvider,
} from '../testSupport/streetLevelFakes.mjs';
import { _setFrameStillCaptureForTest } from './frameStill.js';
import {
  CAMERA_SETTINGS_EVENT,
  CONTEXT_MISSIONS_EVENT,
  CONTEXT_SHOW_VIEW_EVENT,
} from './contextEvents.js';
import { placeIdentity, placePin } from './placeCard.js';
import { photonResultTypes } from '../keylessGeocoder.js';
import { resetPlaceSuggestions } from '../search/placeSuggestions.js';
import { useSpaceMissionsStore } from './stores/spaceMissions.js';
import { useLayerCountsStore } from './stores/layerCounts.js';
import { useSmartLayersStore } from './stores/smartLayers.js';
import { createLayerCounts } from './layerCounts.js';
import { getConfiguredLayerCounts } from '../services/application.js';
import { useVoiceStore } from './stores/voice.js';
import { installEntityContext } from './entityContextBridge.js';
import { bindRenderer } from '../render/rendererOf.js';
import { fakeInput } from '../input/testDoubles.mjs';
import { fakeCameraPort } from '../testSupport/fakeCameraPort.mjs';
import { fakeDrawPort } from '../testSupport/fakeDrawPort.mjs';
import { fromDegrees, toLonLatH } from '../geo/ellipsoid.js';
import { worldClock } from '../time/worldClock.js';
import { greatCircleKm } from '../geoDistance.js';
import { createApplicationSatellites } from '../app/layers/satellites.js';
import { fakeSceneFrame } from '../testSupport/fakeCesiumScene.mjs';
import { indexImagingSensors } from '../layers/satellites/sensors.js';
import imagingSensorsPack from '../data/local_data/imaging_sensors/imaging_sensors.json' with { type: 'json' };
import { useOmnibarStore } from './stores/omnibar.js';
import { useRadioStore } from './stores/radio.js';
import { createRadioLayer } from '../layers/radio/index.js';
import { _resetPinnedStationForTest } from './pinnedStation.js';
import { useRadioLayer } from './radioContext.js';
import { presentCctvPanel } from './cctvPresentation.js';
import {
  contextRadiusKm,
  contextRadiusVisible,
  overheadRangeKm,
  setContextRadiusKm,
  setOverheadRangeKm,
} from './contextRadius.js';
import {
  closeContextSearch,
  contextSearchOpen,
  contextSearchText,
} from './contextSearch.js';
import { loadFleetModelSet, resetFleetModelSet } from '../data/fleetModels.js';
import fs from 'node:fs';
import { HERO_AUTOPLAY_MS } from './entityHeroViews.js';
import { useBhoteKoshiPanelStore } from './stores/bhoteKoshiPanel.js';
import { useDisplayStore } from './stores/display.js';
import { useContextStore } from './stores/context.js';
import { useCockpitStore } from './stores/cockpit.js';
import { createControls as createBikeShareControls } from '../layers/bikeshare/controls.js';
import {
  registerPickOwner,
  unregisterPickOwner,
} from '../data/pickRegistry.js';
import { resolvePickedContext } from '../data/pickedContext.js';
import { OSM_OVERLAYS } from '../data/osmOverlays.js';
import { createControls as createWildlifeControls } from '../layers/wildlifeSightings/controls.js';
import { normalizeInatObservations } from '../layers/wildlifeSightings/records.js';
import { aircraftIcon } from '../data/aircraftIcons.js';
import { GNSS_LEVEL_COLORS, gnssAreaRecord } from '../layers/gnss/records.js';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';
import { usAqiBand } from '../layers/airQuality/usAqi.js';
import { onAqiPeriods } from '../testSupport/airQualityViewer.mjs';
import { createAirQualityLayer } from '../layers/airQuality/index.js';
import { LayerLifecycle } from '../data/lifecycle.js';
import { searchHls } from '../layers/recentImagery/catalog.js';
import { firePerimeterSnapshot } from '../layers/perimeters/records.js';
import { setLocale } from '../i18n/index.js';
import { applicationI18n } from './i18n.js';

import { CockpitCoordinator } from './cockpitCoordinator.js';
import {
  imageryInInspect,
  resetContextLists,
  setContextListPresence,
  showContextList,
} from './contextLists.js';
import { createRecentImageryPanel } from './recentImagery.js';
import {
  bindPanelDisclosure,
  collapsePanelOnEscape,
} from './panelDisclosure.js';
import { createRecentImageryLayer } from '../layers/recentImagery/index.js';
import {
  BOX,
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  manualTimers,
  settle as settleImagery,
} from '../layers/recentImagery/testDoubles.mjs';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { fakeGlobePort } from '../testSupport/fakeGlobePort.mjs';
import { until } from '../testSupport/until.mjs';
import { lastLoadedCounts } from './contextLists.js';

const turn = () => new Promise((resolve) => setImmediate(resolve));

test('ViewContext leaves service reads and request lifetimes to the bridge', () => {
  const source = fs.readFileSync(
    new URL('./views/panels/ViewContext.vue', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(
    source,
    /\b(?:setTimeout|AbortController|readWeather|ensureLayerCounts|noteLiveCount)\b/,
  );
});

// Austin, Texas: a zoomed-in view, well below globe scale.
const HERE = { lat: 30.27, lon: -97.74 };
const WHOLE_GLOBE = { west: -180, south: -90, east: 180, north: 90 };
function localView(center = HERE) {
  const { lat, lon } = center;
  return {
    center,
    heightM: 40_000,
    rect: { west: lon - 1, east: lon + 1, south: lat - 1, north: lat + 1 },
  };
}
const flight = (id, lat, lon) => ({
  id,
  icao24: id,
  callsign: id.toUpperCase(),
  lat,
  lon,
  altitudeM: 2500,
});

/**
 * Mount Context with a data manager whose layers are given as
 * `{id, name, enabled, records, stats}`. Returns what the tests read.
 */
// The renderer's previews, as stubs: each draws nothing and never fails.
const stubPreview = () => ({ setActive() {}, update() {}, destroy() {} });
const STUB_PREVIEWS = {
  model: stubPreview,
  route: stubPreview,
  cockpit: stubPreview,
};

/** The fleet's catalog and type map loaded as the layers load them, each model a stand-in byte. */
async function withFleet(t) {
  const file = (name) =>
    fs.readFileSync(
      new URL(`../../public/models/fleet/${name}`, import.meta.url),
      'utf8',
    );
  const info = console.info;
  console.info = () => {};
  t.after(() => {
    console.info = info;
    resetFleetModelSet();
  });
  await loadFleetModelSet({
    fetchImpl: async (url) =>
      url.endsWith('.json')
        ? new Response(file(url.slice(url.lastIndexOf('/') + 1)))
        : new Response(new Uint8Array(1)),
  });
}

function fixture(
  t,
  layers,
  {
    previews = null,
    fetchImpl = null,
    brief = null,
    getCounts = getConfiguredLayerCounts,
    openPanel = null,
    useInspector = Boolean(fetchImpl || brief),
    viewer = { scene: {} },
    draw,
    weatherClock,
    frame,
    // The eye's height, vertical field of view and the canvas's rows, for a
    // renderer that tells them.
    eye = null,
    startOpen = true,
    finderControls = true,
    pinia: sharedPinia,
  } = {},
) {
  let pinia = sharedPinia ?? createPinia();
  // Layer cards keep their page and fold per session: start each test fresh.
  resetListCardMemory();
  lastLoadedCounts.clear();
  // Weather and hazard reads stay off the network: every feed answers 503.
  const realFetch = globalThis.fetch;
  globalThis.fetch =
    fetchImpl || (async () => new Response('', { status: 503 }));
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  if (finderControls) t.after(useLayerFinderStore(pinia).attachControls());
  let app = createApp(ContextView).use(pinia);
  let cards = useEntityCardStore(pinia);
  let chrome = usePanelChromeStore(pinia);
  const radius = contextRadiusKm.value;
  const overhead = overheadRangeKm.value;
  let owner = null;
  let disconnect = () => cards.connect(null);
  let mounted = false;
  const unmount = () => {
    if (!mounted) return;
    mounted = false;
    app.unmount();
  };
  // Cleanup is registered before anything can throw: a fixture that fails
  // part way must not leave the app mounted, its timers running and the
  // fetch stub in place, or the test file never exits.
  t.after(() => {
    disconnect();
    if (owner) chrome.detach(owner);
    unmount();
    if (!sharedPinia) useWorldTimeStore(pinia).$dispose();
    resetListCardMemory();
    setContextRadiusKm(radius);
    setOverheadRangeKm(overhead);
    closeContextSearch();
    contextSearchText.value = '';
    globalThis.fetch = realFetch;
    // node:test keeps every test's after hook for the whole run, and this hook
    // closes over the app; pinia keeps the app in `_a` and its devtools plugin
    // keeps the component tree in __VUE_DEVTOOLS_PLUGINS__. Without these
    // releases each unmounted app stays alive until the run ends, and the file
    // runs out of heap. `_a` is a private pinia field, set again by the next
    // `createApp(...).use(pinia)`.
    app = null;
    // The stores' action wrappers close over their own state, and the app's
    // store map keeps them for the whole run. Drop both so the state, the
    // cards and the chrome can go with the app. A shared pinia outlives the
    // fixture, so only its app reference is dropped here.
    cards = null;
    chrome = null;
    pinia._a = null;
    if (!sharedPinia) {
      pinia._s.clear();
      pinia = null;
    }
    // The buffer only exists while pinia registers its devtools plugin, so an
    // unguarded access would throw in every teardown when it is absent.
    globalThis.__VUE_DEVTOOLS_PLUGINS__?.splice(0);
  });
  app.mount(host);
  mounted = true;
  owner = chrome.connect({});
  // The layers given, kept live: a test can turn one off or empty it.
  const rows = layers.map((layer) =>
    Object.assign(layer, {
      module: {
        getAnalystRecords: () => layer.records || [],
        ...(layer.id === 'cctv'
          ? {
              findByQuery: (id) =>
                layer.records?.find((record) => record.id === id),
            }
          : {}),
        ...(layer.module || {}),
      },
    }),
  );
  const followed = [];
  const flown = [];
  const picked = [];
  const letGone = [];
  const asked = [];
  const shared = fakeLayerManager(t, rows);
  let manager = shared.manager;
  // A test announces a layer change to the data manager's listeners.
  const notifyLayers = (change = { type: 'enabled' }) => {
    shared.announce(change);
    if (!useInspector) cards.publishInspectorRows(manager.getAll());
  };
  const dataManager = () => manager;
  let point;
  let clickGround;
  if (useInspector) {
    const input = fakeInput(viewer);
    clickGround = input.click;
    const listeners = new Map();
    let pose = {};
    const unbind = bindRenderer(viewer, {
      draw,
      frame,
      ...(eye && { canvas: { height: eye.rows } }),
      camera: {
        pose: () => (eye ? { ...pose, fovy: eye.fovy } : pose),
        ...(eye && { eyeHeight: () => eye.heightM }),
        viewRectangle: () => WHOLE_GLOBE,
        on(event, listener) {
          listeners.set(event, listener);
          return () => listeners.delete(event);
        },
      },
    });
    point = (center, height = 40_000) => {
      pose = { ...center, height };
      listeners.get('moveEnd')();
    };
    const counts = useLayerCountsStore(pinia);
    const dispose = installEntityContext({
      viewer,
      pinia,
      getDataManager: dataManager,
      regionalBrief: brief,
      inspector: {
        counts: createLayerCounts({
          getCounts,
          readState: () => counts.state,
          writeState: counts.publish,
          readShown: cards.readViewContextShown,
        }),
        weatherClock,
      },
    });
    disconnect = () => {
      dispose();
      unbind();
      input.destroy();
    };
  } else {
    cards.connect({
      dataManager: () => manager,
      previews: () => previews,
      openPanel,
      // As the app answers it: aircraft and satellites can be followed.
      canFollow: (card) =>
        ['flights', 'military', 'satellites'].includes(card?.layerId),
      follow: (card) => followed.push(card.key),
      flyTo: (card) => flown.push(card.key),
      // As the app answers it: a layer that selects by id takes the pick.
      pick: (card) =>
        typeof manager.layers.get(card.layerId)?.module?.pickById ===
          'function' && Boolean(picked.push(card.key)),
      letGo: (card) => letGone.push(card.key),
      ask: (card, title) => asked.push({ key: card.key, title }),
    });
    cards.publishInspectorRows(manager.getAll());
  }
  chrome.publish(owner, 'global-context-panel', { collapsed: !startOpen });
  chrome.publish(owner, 'data-panel', { collapsed: true });
  const $ = (selector) => document.querySelector(selector);
  const close = () =>
    chrome.publish(owner, 'global-context-panel', { collapsed: true });
  return {
    $,
    cards,
    pinia,
    followed,
    flown,
    picked,
    letGone,
    asked,
    close,
    notifyLayers,
    notifyLayerActivity: shared.announceActivity,
    point,
    clickGround,
    open: () =>
      chrome.publish(owner, 'global-context-panel', { collapsed: false }),
    unmount,
    replaceManager: (next) => {
      manager = next;
    },
    dataManager,
  };
}

const flightsOn = (records, stats = {}) => ({
  id: 'flights',
  name: 'Live Flights',
  enabled: true,
  records,
  stats: { count: records.length, lastUpdate: Date.now(), ...stats },
});

test('Context owns the right rail and keeps the Radio fold hidden until needed', async (t) => {
  const { $ } = fixture(t, [flightsOn([])]);
  await nextTick();
  const panel = $('#global-context-panel');
  assert.equal(panel.parentElement.id, 'right-context-rail');
  // Radio's own controls stay in the page, folded away until its stations show.
  assert.equal($('#radio-panel').tagName, 'DETAILS');
  assert.equal($('#radio-panel').closest('#right-context-rail'), null);
  assert.ok($('#radio-panel').closest('.radio-fold-home[hidden]'));
  assert.ok($('#context-body'));
});

const NEAREST = '.nearby-lists__row--nearest button';

// With three or more layers on, layer cards start folded: open them all,
// as a tap on each head does, to read their rows.
async function openLayerCards() {
  for (const toggle of document.querySelectorAll(
    '.layer-card__toggle[aria-expanded="false"]',
  ))
    toggle.click();
  await nextTick();
}

// These small catalogs fit in one scheduled spatial-index build. The
// layer cards are then opened: these tests read their rows (the fold has a
// test of its own).
async function settleInspectorIndex({ fold = false } = {}) {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  if (!fold) await openLayerCards();
}

test('nothing picked: one list per layer that is on, nearest first; its first row is picked as a click picks it', async (t) => {
  const { $, cards, followed, flown, picked, letGone } = fixture(t, [
    {
      ...flightsOn([
        flight('far01', 30.9, -97.74),
        flight('near01', 30.31, -97.74),
      ]),
      module: { pickById: () => true },
    },
    // A closer vessel on a layer that is off never counts.
    {
      id: 'ais-live-vessels',
      name: 'Live Vessels',
      enabled: false,
      records: [
        {
          id: 'boat01',
          mmsi: 'boat01',
          name: 'BOAT',
          lat: 30.271,
          lon: -97.741,
        },
      ],
    },
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const lists = [...document.querySelectorAll('.nearby-lists__layer')];
  assert.deepEqual(
    lists.map((list) => list.dataset.layer),
    ['flights'],
    'only layers that are on',
  );
  const rows = [...lists[0].querySelectorAll('li')].map(
    (row) => row.textContent,
  );
  assert.match(rows[0], /NEAR01/, 'sorted by distance');
  assert.match(rows[1], /FAR01/);
  const nearest = $(NEAREST);
  assert.ok(nearest, 'the first row is marked nearest');
  assert.match(nearest.textContent, /NEAR01.*Nearest/);
  assert.doesNotMatch(
    document.querySelector('.view-context').textContent,
    /BOAT/,
  );
  nearest.click();
  await nextTick();
  assert.equal(cards.card?.identity.id, 'near01');
  assert.deepEqual(followed, [], 'a tap does not follow');
  assert.deepEqual(
    picked,
    [cards.card.key],
    'its layer selects and centres it, as a click on it does',
  );
  assert.deepEqual(flown, [], 'no framing flight besides');
  // Closing the card lets the selection go, though nothing follows it.
  const key = cards.card.key;
  cards.clear();
  assert.deepEqual(letGone, [key]);
});

test('a selected flight displays route progress between its two airports', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([flight('near01', HERE.lat, HERE.lon)]),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  $(NEAREST).click();
  await nextTick();
  const offset = (0.9996 / 6371) * (180 / Math.PI);
  cards.card = {
    ...cards.card,
    altitudeM: 3000,
    route: {
      verified: true,
      from: 'AAA',
      to: 'BBB',
      fromAt: { lat: HERE.lat - offset, lon: HERE.lon },
      toAt: { lat: HERE.lat + offset, lon: HERE.lon },
    },
  };
  await nextTick();
  assert.match($('.route-profile__head').textContent, /50% flown/);
  assert.match($('.route-profile__ends').textContent, /AAA.*BBB/);
  assert.equal($('.route-profile__note').textContent, 'FL100');

  cards.card = {
    ...cards.card,
    altitudeM: 10_760,
    speedMps: 125,
    route: {
      ...cards.card.route,
      toAt: { lat: HERE.lat + 19 * offset, lon: HERE.lon },
    },
  };
  await nextTick();
  await t.test('early climb reaches cruise before descent', () => {
    assert.match($('.route-profile__head').textContent, /5% flown/);
    const points = $('.route-profile__ahead').getAttribute('d').split(' L');
    const cruise = points[1].split(' ')[1];
    assert.deepEqual(points.slice(1), [
      `22 ${cruise}`,
      `178 ${cruise}`,
      '200 38',
    ]);
  });
  await t.test(
    'remaining time is marked as an estimate in the text and chart name',
    () => {
      const note = $('.route-profile__note').textContent;
      assert.match(note, /^FL350 · ~.*left/);
      assert.equal($('.route-profile__chart').getAttribute('aria-label'), note);
    },
  );
});

test('Nearby traffic card footer localizes the flow source and preserves provider credits', async (t) => {
  t.after(() => setLocale('en'));
  setLocale('es');
  const { $, cards } = fixture(t, [
    {
      id: 'traffic',
      name: 'Street Traffic',
      enabled: true,
      records: [
        {
          ...HERE,
          id: 'road',
          name: 'Congress Avenue',
          source: 'simulated-keyless',
        },
      ],
    },
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  $('.nearby-lists [data-row-layer="traffic"]').click();
  await nextTick();
  assert.match(
    $('.entity-card__source-line').textContent,
    /Simulado \(sin clave de TomTom\)/,
  );
  assert.equal(
    cards.sourceOf({ layerId: 'traffic', source: 'Road-Feed (TX)' }),
    'Road-Feed (TX)',
  );
  assert.equal(
    cards.sourceOf({ layerId: 'other', source: 'simulated-keyless' }),
    'simulated-keyless',
  );
});

test('Nearby fire cards localize the last growth fact', async (t) => {
  t.after(() => setLocale('en'));
  setLocale('fr');
  const growth = Date.UTC(2026, 6, 15);
  const {
    fires: [fire],
  } = firePerimeterSnapshot(
    [
      {
        stableId: 'fixture-fire',
        name: 'Fixture Fire',
        polygonTime: growth,
        polygons: [
          [
            [
              [-97.75, 30.26],
              [-97.73, 30.26],
              [-97.73, 30.28],
              [-97.75, 30.26],
            ],
          ],
        ],
      },
    ],
    { now: growth + 60_000 },
  );
  const { anchor, ...record } = fire;
  const { $, cards } = fixture(t, [
    {
      id: 'fire-perimeters',
      name: 'Fire Perimeters',
      enabled: true,
      records: [{ ...record, ...anchor }],
    },
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  $('.nearby-lists [data-row-layer="fire-perimeters"]').click();
  await nextTick();

  // A wildfire incident's facts read as open rows under the actions.
  const facts = $('#entity-card [data-fact-rows]');
  assert.ok(facts);
  const growthLabel = [...facts.querySelectorAll('dt')].find(
    (part) => part.textContent === 'Dernière progression',
  );
  assert.ok(growthLabel);
  assert.equal(growthLabel.nextElementSibling.textContent, '15 juil. 2026');
});

/**
 * A fire perimeter's record and its layer's outline reader, mapped `growth`;
 * `at` overrides the outline's date, `polygons` its area.
 */
function outlinedFire(
  growth,
  {
    at,
    polygons = [
      [
        [
          [-97.75, 30.26],
          [-97.73, 30.26],
          [-97.73, 30.28],
          [-97.75, 30.26],
        ],
      ],
    ],
  } = {},
) {
  const {
    fires: [fire],
  } = firePerimeterSnapshot(
    [
      {
        stableId: 'fixture-fire',
        name: 'Fixture Fire',
        polygonTime: growth,
        polygons,
      },
    ],
    { now: growth + 60_000 },
  );
  const { anchor, perimeterTime, ...record } = fire;
  return {
    id: 'fire-perimeters',
    name: 'Fire Perimeters',
    enabled: true,
    records: [{ ...record, ...anchor }],
    module: {
      contextOutline: (item) =>
        item.id === record.id
          ? { area: polygons, at: at === undefined ? perimeterTime : at }
          : null,
    },
  };
}

test('a fire card opens Recent Imagery over its perimeter, dated', async (t) => {
  // This year: an earlier one is dated with its year too. The clock is held
  // at the imagery's own now, so a New Year never adds the year.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 8, 21, 15) });
  const growth = Date.UTC(2026, 6, 15);
  const timers = manualTimers();
  const catalog = fakeCatalog();
  const imagery = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  const flights = [];
  const viewer = {
    camera: { flyTo: (options) => flights.push(options) },
    scene: { requestRender() {} },
  };
  bindFakeCesiumCamera(viewer, { globe: fakeGlobePort() });
  imagery.init(viewer);
  t.after(() => {
    imagery.destroy();
    resetContextLists();
  });
  const imageryRow = {
    id: 'recent-imagery',
    name: 'Recent Imagery',
    enabled: false,
    stats: {},
    module: imagery,
  };
  const { $, cards, dataManager } = fixture(t, [
    outlinedFire(growth),
    imageryRow,
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  const turnedOn = [];
  dataManager().setEnabled = async (id, value, { origin }) => {
    turnedOn.push([id, value, origin]);
    imageryRow.enabled = value;
    imagery.enable();
  };
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  assert.equal($('[data-imagery-here]'), null, 'a flight has no outline');

  cards.select(
    { layerId: 'fire-perimeters', id: 'fixture-fire' },
    { follow: false },
  );
  await nextTick();
  const button = $('[data-imagery-here]');
  assert.ok(button, 'a fire perimeter offers its imagery');
  // After the icon's glyph name.
  assert.match(button.textContent, /Recent imagery here · perimeter Jul 15$/);
  button.focus();
  button.click();
  await turn();
  await nextTick();
  assert.equal(document.activeElement, button, 'focus stays on the button');
  assert.deepEqual(turnedOn, [['recent-imagery', true, 'user']]);
  const { box } = imagery.getSnapshot();
  assert.ok(Math.abs(box.west - -97.7515) < 1e-9, `west ${box.west}`);
  assert.ok(Math.abs(box.north - 30.2815) < 1e-9, `north ${box.north}`);
  assert.equal(catalog.searches.length, 1);
  assert.equal(flights.length, 1, 'the camera flies over the fire');
});

test('the card says why a site gets only its centre, or no box', async (t) => {
  const imagery = createRecentImageryLayer({
    catalog: fakeCatalog(),
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
  });
  const viewer = { camera: { flyTo() {} }, scene: { requestRender() {} } };
  bindFakeCesiumCamera(viewer, { globe: fakeGlobePort() });
  imagery.init(viewer);
  t.after(() => {
    imagery.destroy();
    resetContextLists();
  });
  const square = (west, south, side) => [
    [
      [
        [west, south],
        [west + side, south],
        [west + side, south + side],
        [west, south + side],
        [west, south],
      ],
    ],
  ];
  const growth = Date.UTC(2026, 6, 15);
  const [huge, polar] = [square(-110, 30, 20), square(10, 86, 1)].map(
    (polygons) => outlinedFire(growth, { polygons }),
  );
  const imageryRow = {
    id: 'recent-imagery',
    name: 'Recent Imagery',
    enabled: true,
    stats: {},
    module: imagery,
  };
  for (const [fire, said] of [
    [huge, 'Site is larger than one box covers · showing its centre'],
    [polar, 'Imagery stops at ±85.05° latitude'],
  ]) {
    const { $, cards } = fixture(t, [fire, imageryRow]);
    cards.select(
      { layerId: 'fire-perimeters', id: 'fixture-fire' },
      { follow: false },
    );
    await nextTick();
    $('[data-imagery-here]').click();
    await turn();
    await nextTick();
    assert.equal(
      $('#entity-card .entity-card__fly-note').textContent,
      said,
      'shown while the card stays open',
    );
  }
});

/** A fire card pressing "Recent imagery here", with the catalog in hand. */
async function pressImageryHere(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const catalog = fakeCatalog();
  const imagery = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
  });
  imagery.setParams({ detail: '30m' });
  const viewer = { camera: { flyTo() {} }, scene: { requestRender() {} } };
  bindFakeCesiumCamera(viewer, { globe: fakeGlobePort() });
  imagery.init(viewer);
  // The fixture's manager reports the layer on; the layer itself must be.
  imagery.enable();
  t.after(() => {
    imagery.destroy();
    resetContextLists();
  });
  const site = [
    [
      [
        [-110, 30],
        [-109.95, 30],
        [-109.95, 30.05],
        [-110, 30.05],
        [-110, 30],
      ],
    ],
  ];
  const fire = outlinedFire(Date.UTC(2026, 8, 15), { polygons: site });
  const imageryRow = {
    id: 'recent-imagery',
    name: 'Recent Imagery',
    enabled: true,
    stats: {},
    module: imagery,
  };
  const { $, cards } = fixture(t, [fire, imageryRow]);
  cards.select(
    { layerId: 'fire-perimeters', id: 'fixture-fire' },
    { follow: false },
  );
  await nextTick();
  $('[data-imagery-here]').click();
  await turn();
  await nextTick();
  const note = () => $('#entity-card .entity-card__fly-note').textContent;
  const answer = async (candidates) => {
    catalog.searches
      .at(-1)
      .resolve({ candidates, truncated: false, errors: [] });
    for (let i = 0; i < 3; i += 1) await turn();
    await nextTick();
  };
  return { imagery, catalog, note, answer };
}

test('the card says when no clear day was found for its site', async (t) => {
  const { catalog, note, answer } = await pressImageryHere(t);
  assert.equal(note(), '', 'nothing to say while searching');
  await answer([candidate('S30', '2026-09-20', 43)]);
  assert.equal(catalog.searches.at(-1).request.days, 60, 'the look-back');
  await answer([]);
  assert.equal(note(), 'no clear day in 90 days · newest shown, 43% cloud');
  t.mock.timers.tick(5000);
  await nextTick();
  assert.equal(
    note(),
    'no clear day in 90 days · newest shown, 43% cloud',
    'it stays while the box is on screen',
  );
});

test('the card line clears when another box is drawn', async (t) => {
  const { imagery, note, answer } = await pressImageryHere(t);
  await answer([candidate('S30', '2026-09-20', 43)]);
  await answer([]);
  assert.match(note(), /no clear day/);
  imagery.setBox({ west: -100, south: 40, east: -99.9, north: 40.1 });
  await turn();
  await nextTick();
  assert.equal(note(), '');
});

async function settledCloudyNote(t) {
  const context = await pressImageryHere(t);
  await context.answer([candidate('S30', '2026-09-20', 43)]);
  await context.answer([]);
  assert.equal(
    context.note(),
    'no clear day in 90 days · newest shown, 43% cloud',
  );
  return context;
}

test('the card line clears when the imagery layer is turned off', async (t) => {
  const { imagery, note } = await settledCloudyNote(t);
  imagery.disable();
  await turn();
  await nextTick();
  assert.equal(note(), '');
});

test('Fly to keeps the card line', async (t) => {
  const { note } = await settledCloudyNote(t);
  const flyButton = [...document.querySelectorAll('#entity-card button')].find(
    (button) => /Fly to/.test(button.textContent),
  );
  flyButton.click();
  await turn();
  await nextTick();
  assert.equal(note(), 'no clear day in 90 days · newest shown, 43% cloud');
});

test('a refused site says why, not the previous site line', async (t) => {
  const { imagery } = await settledCloudyNote(t);
  const polygons = [
    [
      [
        [10, 86],
        [11, 86],
        [11, 87],
        [10, 87],
        [10, 86],
      ],
    ],
  ];
  const polar = outlinedFire(Date.UTC(2026, 8, 15), { polygons });
  const imageryRow = {
    id: 'recent-imagery',
    name: 'Recent Imagery',
    enabled: true,
    stats: {},
    module: imagery,
  };
  const { $, cards } = fixture(t, [polar, imageryRow]);
  cards.select(
    { layerId: 'fire-perimeters', id: 'fixture-fire' },
    { follow: false },
  );
  await nextTick();
  $('[data-imagery-here]').click();
  await turn();
  await nextTick();
  assert.equal(
    $('#entity-card .entity-card__fly-note').textContent,
    'Imagery stops at ±85.05° latitude',
  );
});

test('a fire card with a date out of range offers its imagery undated', async (t) => {
  const imagery = createRecentImageryLayer({
    catalog: fakeCatalog(),
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
  });
  const viewer = { camera: {}, scene: { requestRender() {} } };
  bindFakeCesiumCamera(viewer, { globe: fakeGlobePort() });
  imagery.init(viewer);
  t.after(() => {
    imagery.destroy();
    resetContextLists();
  });
  const { $, cards } = fixture(t, [
    outlinedFire(Date.UTC(2026, 6, 15), { at: -1e300 }),
    {
      id: 'recent-imagery',
      name: 'Recent Imagery',
      enabled: false,
      stats: {},
      module: imagery,
    },
  ]);
  cards.select(
    { layerId: 'fire-perimeters', id: 'fixture-fire' },
    { follow: false },
  );
  await nextTick();
  const button = $('[data-imagery-here]');
  assert.ok(button, 'the card still renders its button');
  assert.match(button.textContent, /Recent imagery here$/);
});

test('a fire card offers no imagery where Recent Imagery is not in the build', async (t) => {
  const { $, cards } = fixture(t, [outlinedFire(Date.UTC(2026, 6, 15))]);
  cards.select(
    { layerId: 'fire-perimeters', id: 'fixture-fire' },
    { follow: false },
  );
  await nextTick();
  assert.ok($('.entity-card'));
  assert.equal($('[data-imagery-here]'), null);
});

test('filtered Nearby keeps Acartia attribution and viewing guidance visible on selection', async (t) => {
  contextSearchStyles(t);
  const center = { lat: 48.5, lon: -123.1 };
  const sighting = {
    ...center,
    stableId: 'acartia:9',
    origin: 'acartia',
    commonName: 'Harbor seal',
    cetacean: false,
    observedAt: Date.now(),
    provider: { name: 'Synthetic Whale Network', entity: 'Partner' },
    link: 'https://acartia.io/',
  };
  const { methods } = createWildlifeControls({
    state: { enabled: true, rows: new Map([[sighting.stableId, sighting]]) },
    services: { now: Date.now },
    parts: {},
  });
  const { $, cards, flown } = fixture(t, [
    {
      id: 'wildlife-sightings',
      name: 'Wildlife Sightings',
      stats: { source: 'iNaturalist' },
      enabled: true,
      module: {
        getAnalystRecords: (...args) =>
          methods.getAnalystRecords(...args).map((record) => ({
            ...record,
            website: 'https://example.com/',
          })),
      },
    },
  ]);
  cards.setView(localView(center));
  contextSearchOpen.value = true;
  contextSearchText.value = 'seal';
  await nextTick();
  assert.ok($('#context-body').classList.contains('context-searching'));

  const button = $('.nearby-lists [data-row-layer="wildlife-sightings"]');
  assert.match(button.textContent, /Harbor seal/);
  assert.match(
    button.querySelector('.nearby-lists__meta').textContent,
    /approximate/,
  );
  button.click();
  await nextTick();

  assert.equal(cards.card.identity.id, sighting.stableId);
  assert.deepEqual(flown, [cards.card.key]);
  const card = $('.entity-card');
  const sourceLine = card.querySelector('.entity-card__source-line');
  assert.match(sourceLine.textContent, /^Acartia(?: ·|$)/);
  const credit = [...card.querySelectorAll('p')].find((paragraph) =>
    paragraph.textContent.includes(
      'Reported by Synthetic Whale Network (Partner)',
    ),
  );
  assert.match(credit.textContent, /CC BY 4\.0/);
  assert.notEqual(getComputedStyle(credit).display, 'none');
  const source = card.querySelector('a[href="https://acartia.io/"]');
  const guidance = card.querySelector('a[href="https://www.bewhalewise.org"]');
  assert.match(source.textContent, /Acartia/);
  assert.ok(guidance, 'Acartia viewing guidance is linked on a seal card');
  for (const link of [source, guidance]) {
    for (let node = link; node !== card; node = node.parentElement) {
      assert.notEqual(getComputedStyle(node).display, 'none', link.textContent);
    }
  }
  const website = 'a[href="https://example.com/"]';
  assert.equal(card.querySelector(website), null);
  contextSearchText.value = '';
  await nextTick();
  assert.ok(card.querySelector(website));
  contextSearchText.value = 'seal';
  await nextTick();
  card.querySelector('button[aria-label="Close card"]').click();
  await nextTick();
  assert.equal(contextSearchText.value, 'seal');
  assert.ok($('.nearby-lists [data-row-layer="wildlife-sightings"]'));
});

test('filtered Nearby keeps the iNaturalist observation link visible on selection', async (t) => {
  contextSearchStyles(t);
  const link = 'https://www.inaturalist.org/observations/1';
  const { $, cards } = fixture(t, [
    {
      id: 'wildlife-sightings',
      name: 'Wildlife Sightings',
      enabled: true,
      records: [
        {
          ...HERE,
          id: 'inat:1',
          name: 'Barred Owl',
          source: 'iNaturalist',
          obscured: true,
          link,
        },
      ],
    },
  ]);
  cards.setView(localView());
  contextSearchOpen.value = true;
  contextSearchText.value = 'owl';
  await nextTick();
  const row = $('.nearby-lists [data-row-layer="wildlife-sightings"]');
  assert.match(
    row.querySelector('.nearby-lists__meta').textContent,
    /approximate/,
  );
  row.click();
  await nextTick();
  const where = $('.entity-card__where').textContent;
  assert.ok(!$('.entity-hero .close-up-map'));
  assert.ok($('.entity-hero__placeholder'));
  assert.match(where, /Location obscured to a 0\.2° cell/);
  assert.doesNotMatch(where, /\.\d{3}°/);
  const source = $(`.entity-card__attribution-links a[href="${link}"]`);
  assert.ok(source);
  assert.notEqual(getComputedStyle(source.parentElement).display, 'none');
  assert.equal($('.entity-card a[href="https://www.bewhalewise.org"]'), null);
});

test('a withheld wildlife position stops the card’s coordinate-based previews and conditions', async (t) => {
  const sighting = { ...HERE, id: 'inat:1', name: 'Barred Owl' };
  const layerId = 'wildlife-sightings';
  const { $, cards, notifyLayers, dataManager } = fixture(t, [
    {
      id: layerId,
      name: 'Wildlife Sightings',
      enabled: true,
      records: [sighting],
    },
  ]);
  const weatherRequests = [];
  cards.readWeather = (_lat, _lon, { signal }) => {
    weatherRequests.push(signal);
    return new Promise((resolve) =>
      signal.addEventListener('abort', () => resolve(null), { once: true }),
    );
  };
  assert.equal(
    cards.open({ layerId, id: sighting.id }, { fromPin: true, follow: false }),
    true,
  );
  await nextTick();
  assert.ok($('.entity-hero .close-up-map'));
  assert.ok($('.spot-conditions'));

  sighting.positionUnconfirmed = true;
  cards.refresh({ forAction: true });
  await nextTick();
  assert.equal(cards.locationWithheld, true);
  assert.equal($('.entity-card__title').textContent, 'Barred Owl');
  assert.ok(!$('.entity-hero .close-up-map'), 'no position-derived imagery');
  assert.ok(!$('.spot-conditions'), 'no position-derived conditions');
  assert.ok($('.entity-hero__placeholder'));

  sighting.positionUnconfirmed = false;
  cards.refresh({ forAction: true });
  await nextTick();
  assert.equal(cards.locationWithheld, false);
  assert.ok($('.entity-hero .close-up-map'));
  assert.ok($('.spot-conditions'));

  const beforeOff = weatherRequests.length;
  assert.ok(beforeOff > 0);
  const layer = dataManager().layers.get(layerId);
  layer.enabled = false;
  notifyLayers();
  cards.refresh();
  await nextTick();
  assert.equal(cards.card?.title, 'Barred Owl', 'the pin remains open');
  assert.equal(cards.locationWithheld, true);
  assert.equal($('.spot-conditions'), null);
  assert.equal($('.entity-hero .close-up-map'), null);
  assert.ok(weatherRequests.at(-1).aborted);
  cards.refresh();
  await nextTick();
  assert.equal(weatherRequests.length, beforeOff);
  layer.enabled = true;
  notifyLayers();
  cards.refresh();
  await nextTick();
  assert.equal(cards.locationWithheld, false);
  assert.ok($('.spot-conditions'));
});

test('selected cards qualify nearby distances when either end is an obscured sighting', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'local-dams',
      enabled: true,
      records: [{ ...HERE, id: 'dam', name: 'Dam' }],
    },
    {
      id: 'local-datacenters',
      enabled: true,
      records: [{ ...HERE, id: 'dc', name: 'Datacenter' }],
    },
    {
      id: 'wildlife-sightings',
      enabled: true,
      records: [{ ...HERE, id: 'inat:1', name: 'Owl', obscured: true }],
    },
  ]);
  const distances = () => {
    const block = [
      ...$('.spot-conditions').querySelectorAll('.nearby-lists [data-row-key]'),
    ];
    return Object.fromEntries(
      block.map((row) => [
        row.querySelector('.nearby-lists__name').textContent,
        row.querySelector('.nearby-lists__meta').textContent,
      ]),
    );
  };
  cards.select({ layerId: 'local-dams', id: 'dam' });
  await nextTick();
  assert.match(distances().Owl, /approximate/);
  assert.equal(distances().Datacenter, '0 m');
  cards.select({ layerId: 'wildlife-sightings', id: 'inat:1' });
  await nextTick();
  assert.match(distances().Dam, /approximate/);
});

test('a Nearby iNaturalist whale shows viewing guidance without Acartia credit', async (t) => {
  const center = { lat: 48.5, lon: -123.1 };
  const now = Date.now();
  const [sighting] = normalizeInatObservations([
    {
      id: 2,
      geojson: { coordinates: [center.lon, center.lat] },
      quality_grade: 'research',
      time_observed_at: new Date(now).toISOString(),
      taxon: {
        id: 41521,
        ancestor_ids: [40151, 152871],
        name: 'Orcinus orca',
        preferred_common_name: 'Orca',
      },
    },
  ]);
  const { methods } = createWildlifeControls({
    state: { enabled: true, rows: new Map([[sighting.stableId, sighting]]) },
    services: { now: () => now },
    parts: {},
  });
  const { $, cards } = fixture(t, [
    {
      id: 'wildlife-sightings',
      name: 'Wildlife Sightings',
      enabled: true,
      module: { getAnalystRecords: methods.getAnalystRecords },
    },
  ]);
  cards.setView(localView(center));
  await settleInspectorIndex();
  $('.nearby-lists [data-row-layer="wildlife-sightings"]').click();
  await nextTick();
  const card = $('.entity-card');
  assert.equal(cards.card.identity.id, 'inat:2');
  assert.ok(
    card.querySelector('a[href="https://www.inaturalist.org/observations/2"]'),
  );
  const guidance = card.querySelector('a[href="https://www.bewhalewise.org"]');
  assert.ok(guidance);
  assert.equal(guidance.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(card.querySelector('a[href="https://acartia.io/"]'), null);
});

test('Context never turns Flights on, and distinguishes an empty observation from loading or failure', async (t) => {
  const row = { ...flightsOn([]), enabled: false };
  const { $, cards, pinia, notifyLayers } = fixture(t, [row]);
  const changes = [];
  useOmnibarStore(pinia).connect({
    layers: () => [row],
    setLayer(id, enabled) {
      changes.push([id, enabled]);
      row.enabled = enabled;
      row.stats.loading = true;
      notifyLayers();
      return true;
    },
  });
  cards.setView(localView());
  await settleInspectorIndex();
  // Layers are switched in Data Layers only: no Turn on Flights here.
  assert.equal(Boolean($('[data-flights-off]')), false);
  assert.doesNotMatch(
    $('.view-context').textContent,
    /Turn on Flights|Live Flights off/,
  );
  row.enabled = true;
  row.stats.loading = true;
  notifyLayers();
  await settleInspectorIndex();
  const tile = () =>
    $(':is(.view-context__tile, .layer-card)[data-layer="flights"]')
      .textContent;
  assert.match(tile(), /Loading/);
  assert.doesNotMatch(tile(), /No nearby aircraft/);
  row.stats = { count: 0, status: 503, error: 'Offline' };
  notifyLayers();
  await settleInspectorIndex();
  assert.doesNotMatch(tile(), /No nearby aircraft/);
  assert.match(tile(), /Unavailable|Offline|Error/i);
  row.stats = { count: 0, lastUpdate: Date.now() };
  notifyLayers();
  await settleInspectorIndex();
  assert.match(tile(), /No nearby aircraft/);
  row.records = [flight('abc123', HERE.lat, HERE.lon)];
  row.stats = { count: 1, lastUpdate: Date.now() + 1 };
  notifyLayers();
  await settleInspectorIndex();
  assert.doesNotMatch(tile(), /No nearby aircraft/);
  assert.match($('.view-context').textContent, /ABC123/);
  row.enabled = false;
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(Boolean($('[data-flights-off]')), false);
  assert.deepEqual(changes, [], 'Context switched nothing');
});

test('Flights reads Loading before its first update and No nearby aircraft on a fallback feed', async (t) => {
  const row = flightsOn([], { lastUpdate: undefined });
  const { $, cards, notifyLayers } = fixture(t, [row]);
  cards.setView(localView());
  await settleInspectorIndex();
  const tile = () =>
    $(':is(.view-context__tile, .layer-card)[data-layer="flights"]')
      .textContent;
  assert.match(tile(), /Loading/);
  assert.doesNotMatch(tile(), /Unavailable/);
  row.stats = { count: 0, lastUpdate: Date.now(), source: 'adsb.lol' };
  notifyLayers();
  await settleInspectorIndex();
  assert.match(tile(), /No nearby aircraft/);
});

test('ordinary Inspect lists the nearest civilian flight past the view, with distance, before an empty local result', async (t) => {
  const layer = flightsOn([
    { ...flight('town01', HERE.lat + 3, HERE.lon), onGround: false },
  ]);
  const { $, cards, flown, followed, notifyLayers } = fixture(t, [
    { id: 'town-parks', name: 'Town parks', enabled: true, records: [] },
    { id: 'town-ponds', name: 'Town ponds', enabled: true, records: [] },
    layer,
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const tile = () =>
    $(':is(.view-context__tile, .layer-card)[data-layer="flights"]');
  const button = () => $('.nearby-lists button[data-row-layer="flights"]');
  // None in view: the count is what is listed past the view.
  assert.match(tile().getAttribute('aria-label'), /None in view · 1$/);
  assert.equal(
    tile().querySelector('.layer-card__divider')?.textContent,
    'Beyond the view',
  );
  const tileIds = () =>
    [
      ...document.querySelectorAll(
        ':is(.view-context__tile, .layer-card)[data-layer]',
      ),
    ].map((el) => el.dataset.layer);
  assert.deepEqual(
    tileIds(),
    ['flights', 'town-parks', 'town-ponds'],
    'Flights leads, then the other layers in panel order',
  );
  assert.doesNotMatch(tile().textContent, /No nearby aircraft/);
  assert.match(button().textContent, /TOWN01/);
  assert.match(
    button().querySelector('.nearby-lists__meta').textContent,
    /^22\d km$/,
    'distance to the view edge',
  );
  assert.equal(cards.card, null);
  assert.deepEqual(flown, []);
  assert.deepEqual(followed, []);

  layer.records = [];
  layer.stats = { count: 0, lastUpdate: layer.stats.lastUpdate + 1 };
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(button(), null);
  assert.match(tile().textContent, /No nearby aircraft/);
});

test('the satellite tile shows the overhead range in the active language', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'satellites',
      name: 'Satellites',
      enabled: true,
      records: [{ noradId: '1', name: 'SAT', ...HERE }],
    },
  ]);
  t.after(() => setLocale('en'));
  setLocale('de');
  setOverheadRangeKm(50);
  cards.setView(localView());
  await settleInspectorIndex();
  const tile = $(
    ':is(.view-context__tile, .layer-card)[data-layer="satellites"]',
  );
  assert.equal(
    tile.querySelector('.view-context__tile-age').textContent,
    'Überflug innerhalb von 50 km',
  );
});

test('an overhead card reports in-range rows past the loaded page sample', async (t) => {
  // Two more in range than a card lists (LIST_ROWS).
  const records = Array.from({ length: LIST_ROWS + 2 }, (_, i) => ({
    noradId: String(i + 1),
    name: `Near satellite ${i + 1}`,
    lat: HERE.lat + i * 0.001,
    lon: HERE.lon,
  }));
  const { $, cards } = fixture(t, [
    {
      id: 'satellites',
      name: 'Satellites',
      enabled: true,
      records: [
        ...records,
        {
          noradId: '50',
          name: 'Outside satellite',
          lat: HERE.lat + 3,
          lon: HERE.lon,
        },
      ],
    },
  ]);
  setOverheadRangeKm(50);
  cards.setView(localView());
  await settleInspectorIndex();
  const card = () => $('.layer-card[data-layer="satellites"]');
  assert.equal(
    card().querySelector('strong').textContent,
    String(LIST_ROWS + 2),
  );
  for (let page = 0; page < LIST_ROWS / 5 - 1; page++) {
    card().querySelector('[data-list-next]').click();
    await nextTick();
  }
  assert.match(card().textContent, /2 more in range/);
  assert.doesNotMatch(card().textContent, /Outside satellite/);
});

test('changing the radius leaves visible flights and their counts in place', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([flight('far01', 30.65, -97.74)], {
      status: 200,
      coverage: 'worldwide upstream snapshot',
    }),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const previousRadius = contextRadiusKm.value;
  t.after(() => setContextRadiusKm(previousRadius));
  assert.match(
    $(':is(.view-context__tile, .layer-card)[data-layer="flights"]')
      .textContent,
    /1/,
  );
  assert.match($(NEAREST).textContent, /FAR01/);
  // About 42 km away: outside a 25 km radius.
  setContextRadiusKm(25);
  await nextTick();
  assert.match($(NEAREST).textContent, /FAR01/);
  assert.match(
    $(':is(.view-context__tile, .layer-card)[data-layer="flights"] strong')
      .textContent,
    /^1$/,
  );
  assert.match(
    $('.layer-card[data-layer="flights"] .layer-card__scope').textContent,
    /In view/,
  );
});

test('Nearby uses ordinary records and reserves zero for a completed radius read', async (t) => {
  contextSearchStyles(t);
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  let recovered = false;
  const unavailable = () => {
    throw new Error('layer read unavailable');
  };
  const { $, cards } = fixture(t, [
    {
      id: 'local-dams',
      name: 'Dams',
      enabled: true,
      stats: { count: 1 },
      module: {
        getNearbyContextPoints: unavailable,
        getAnalystRecords: () => [{ id: 'dam', name: 'Fallback dam', ...HERE }],
      },
    },
    {
      id: 'local-datacenters',
      name: 'Data centres',
      enabled: true,
      stats: { count: 1 },
      module: {
        getNearbyContextPoints: unavailable,
        getAnalystRecords: () =>
          recovered
            ? [{ id: 'site', name: 'Recovered site', ...HERE }]
            : unavailable(),
      },
    },
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      stats: { count: 1 },
      records: [{ id: 'far', lat: 40, lon: HERE.lon }],
    },
    {
      id: 'ais-live-vessels',
      name: 'Vessels',
      enabled: true,
      stats: { loading: true },
    },
  ]);
  setContextRadiusKm(25);
  cards.setView(localView());
  await settleInspectorIndex();
  const tile = (id) =>
    $(`:is(.view-context__tile, .layer-card)[data-layer="${id}"]`);
  const count = (id) => tile(id).querySelector('strong').textContent;
  const ids = [
    'local-dams',
    'local-datacenters',
    'earthquakes',
    'ais-live-vessels',
  ];
  assert.deepEqual(ids.map(count), ['1', 'Unavailable', '0', '…']);
  assert.equal(
    tile('local-datacenters')
      .querySelector('.view-context__dot')
      .getAttribute('aria-label'),
    'Live',
    'the failed radius read and the provider feed have separate states',
  );
  assert.match($('[data-row-layer="local-dams"]').textContent, /Fallback dam/);
  assert.equal($('.nearby-lists__layer[data-layer="local-datacenters"]'), null);

  contextSearchOpen.value = true;
  contextSearchText.value = 'fallback dam';
  await nextTick();
  // A card with no matches steps aside during the search.
  assert.equal(getComputedStyle(tile('local-datacenters')).display, 'none');
  const matching = $('[data-row-layer="local-dams"]');
  assert.match(matching.textContent, /Fallback dam/);
  assert.notEqual(
    getComputedStyle(matching.closest('.nearby-lists')).display,
    'none',
  );
  const searchStatus = () => $('.view-context__empty[role="status"]');
  const incomplete = () => {
    const status = searchStatus();
    assert.match(status?.textContent ?? '', /Unavailable layers: .+/);
    assert.equal(status.closest('.view-context__tiles'), null);
    assert.notEqual(getComputedStyle(status).display, 'none');
  };
  incomplete();

  contextSearchText.value = 'nomatchxyz';
  await nextTick();
  assert.equal(count('local-datacenters'), 'Unavailable');
  assert.equal($('[data-row-layer="local-dams"]'), null);
  incomplete();

  recovered = true;
  t.mock.timers.tick(INSPECTOR_PULSE_MS);
  await settleInspectorIndex();
  assert.match(
    searchStatus()?.textContent ?? '',
    /Nothing matches.*nomatchxyz/,
  );

  closeContextSearch();
  await settleInspectorIndex();
  assert.equal(count('local-datacenters'), '1');
  assert.match(
    $('[data-row-layer="local-datacenters"]').textContent,
    /Recovered site/,
  );
});

test('a picked item leads with its hero, then its actions; its full details fold away', async (t) => {
  const { $, cards } = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])]);
  assert.equal(
    cards.select({ layerId: 'flights', id: 'test01' }, { follow: false }),
    true,
  );
  await nextTick();
  const card = $('#entity-card');
  const order = [
    '.entity-hero',
    '.entity-card__head',
    '.entity-card__actions',
  ].map((selector) => {
    const node = card.querySelector(selector);
    assert.ok(node, selector);
    return node;
  });
  for (let index = 1; index < order.length; index++)
    assert.ok(
      order[index - 1].compareDocumentPosition(order[index]) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      'the hero, its name and its actions come first, in that order',
    );
  const more = card.querySelector('.entity-card__more');
  assert.ok(more, 'the full details are there');
  assert.equal(more.open, false, 'the full details start folded');
  assert.ok(
    order[2].compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING,
    'the details come after the actions',
  );
  assert.equal(
    Boolean($('.view-context')),
    false,
    'awareness gives way to the card',
  );
});

test('TR-3B appears only in the 3D preview controls', async (t) => {
  await withFleet(t);
  const { $, cards, pinia } = fixture(
    t,
    [flightsOn([flight('test01', 30.3, -97.7)])],
    { previews: STUB_PREVIEWS },
  );
  const cockpit = useCockpitStore(pinia);
  cockpit.publishPresence({ entryAvailable: true, tr3b: { converted: false } });
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  cards.following = cards.card.key;
  await nextTick();
  assert.equal(
    Boolean($('.entity-card__action--tr3b')),
    false,
    'no TR-3B button in the row',
  );
  const cockpitView = [
    ...document.querySelectorAll(
      '#entity-card .entity-card__preview-switch button',
    ),
  ].find((button) => button.title === 'Cockpit view');
  assert.ok(cockpitView);
  cockpitView.click();
  await nextTick();
  assert.equal(
    Boolean($('.entity-hero__ufo')),
    false,
    'not on the cockpit view',
  );
});

test('a model preview converts and restores the aircraft through its own Cockpit owner', async (t) => {
  await withFleet(t);
  const { $, cards, pinia } = fixture(
    t,
    [flightsOn([flight('test01', 30.3, -97.7)])],
    { previews: STUB_PREVIEWS },
  );
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  cards.following = cards.card.key;

  const otherPinia = createPinia();
  const otherCards = useEntityCardStore(otherPinia);
  otherCards.connect({ previews: () => STUB_PREVIEWS });
  otherCards.card = cards.card;
  otherCards.following = cards.card.key;
  const host = document.body.appendChild(document.createElement('div'));
  const otherApp = createApp(EntityPreview, {
    card: otherCards.card,
    title: 'Other preview',
  }).use(otherPinia);
  otherApp.mount(host);
  t.after(() => {
    otherApp.unmount();
    otherCards.connect(null);
    host.remove();
  });

  const receiveToggle = (appPinia) => {
    const cockpitStore = useCockpitStore(appPinia);
    const viewer = { scene: {} };
    const { port } = fakeCameraPort();
    const unbind = bindRenderer(viewer, {
      camera: port,
      frame: { on: () => () => {} },
    });
    const coordinator = new CockpitCoordinator({
      viewer,
      cockpitStore,
      services: {},
      readDataManager: () => null,
      readContext: () => null,
    });
    t.after(() => {
      coordinator.stop();
      unbind();
    });
    let converted = false;
    const publish = () => cockpitStore.publishPresence({ tr3b: { converted } });
    publish();
    // Observe the controller before its own eligibility can mask a cross-app call.
    return t.mock.method(coordinator.cockpitView, 'toggleTrackedTr3b', () => {
      converted = !converted;
      publish();
    });
  };
  const origin = receiveToggle(pinia);
  const other = receiveToggle(otherPinia);
  await nextTick();
  $('#entity-card button[title="3D model"]').click();
  await nextTick();
  const button = () =>
    $('#entity-card .entity-card__preview-switch .entity-hero__ufo');
  assert.equal(button().getAttribute('aria-pressed'), 'false');
  assert.equal(
    $('#entity-card button[title="3D model"]').getAttribute('aria-pressed'),
    'true',
  );
  assert.equal(button().title, 'Reclassify as TR-3B');
  setActivePinia(otherPinia);
  button().click();
  await nextTick();
  assert.equal(button().title, 'Restore real aircraft');
  assert.equal(button().getAttribute('aria-pressed'), 'true');
  setActivePinia(otherPinia);
  button().click();
  await nextTick();
  assert.equal(button().title, 'Reclassify as TR-3B');
  assert.equal(origin.mock.callCount(), 2);
  assert.equal(other.mock.callCount(), 0);
});

test('a local earthquake tile breaks down every counted event inside the viewport', async (t) => {
  const records = [
    { ...HERE, id: 'minor-a', magnitude: 3.1 },
    { ...HERE, id: 'minor-b', magnitude: 3.3 },
    { ...HERE, id: 'moderate', magnitude: 4.4 },
    { ...HERE, id: 'strong', magnitude: 5.2 },
    { ...HERE, lat: HERE.lat + 4, id: 'outside', magnitude: 6.1 },
  ];
  const read = t.mock.fn(() => records);
  const { $, cards } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      stats: { count: records.length },
      module: { getAnalystRecords: read },
    },
  ]);
  cards.setView({
    center: HERE,
    heightM: 40_000,
    rect: { west: -98, east: -97, south: 30, north: 31 },
  });
  await settleInspectorIndex();

  const tile = $(
    ':is(.view-context__tile, .layer-card)[data-layer="earthquakes"]',
  );
  assert.equal(tile.querySelector('strong').textContent, '4');
  const bar = tile.querySelector('[role="img"].view-context__bar');
  assert.ok(bar, 'the local count includes a breakdown bar');
  const legend = bar.getAttribute('aria-label');
  assert.match(legend, /Below M4 2/);
  assert.match(legend, /M4 to 5 1/);
  assert.match(legend, /M5 to 6 1/);
  assert.doesNotMatch(legend, /M6 and above/);
  assert.equal(read.mock.callCount(), 1);
});

test('globe view: a count per layer that is on, with its feed state, and no Layers on rows', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'ais-live-vessels',
      name: 'Live Vessels',
      enabled: true,
      records: [],
      stats: { count: 2, scope: 'area' },
    },
    { id: 'earthquakes', name: 'Earthquakes', enabled: false, records: [] },
  ]);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  const tiles = [
    ...document.querySelectorAll(
      '.view-context__block:not(.context-list-card)',
    ),
  ];
  assert.equal(tiles.length, 1, 'each layer that is on, once');
  assert.equal(
    [...document.querySelectorAll('.view-context__label')].at(-1).textContent,
    'Layers',
  );
  assert.equal(
    tiles[0].querySelector('.view-context__tile-age').textContent,
    'Loaded',
    'the area feed reports only its loaded sample',
  );
  assert.equal(
    tiles[0].querySelector('strong').textContent,
    '0',
    'neither catalog vessel has a visible record',
  );
  assert.ok(
    tiles[0].querySelector('.view-context__dot--nominal'),
    'a live feed shows a live dot',
  );
  assert.equal(
    document.querySelector('.view-context__blocks button'),
    null,
    'no switches',
  );
  assert.equal(Boolean($('.view-context__live')), false, 'no Layers on rows');
  assert.equal(Boolean($(NEAREST)), false, 'no nearest at globe scale');
  assert.match($('.view-context__region').textContent, /UTC/);
});

test('street traffic counts visible road segments at both zoom levels', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'traffic',
      name: 'Street Traffic',
      enabled: true,
      records: [{ id: 'road-a', name: 'Major road', ...HERE }],
      stats: { count: 5 },
    },
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const local = $(
    ':is(.view-context__tile, .layer-card)[data-layer="traffic"]',
  );
  assert.equal(local.querySelector('strong').textContent, '1');
  assert.match(local.textContent, /Road segments/);
  assert.ok(local.querySelector('[data-row-key="traffic:road-a"]'));
  assert.equal(
    local.querySelector('.nearby-lists__count'),
    null,
    'one road-segment count',
  );
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  const globe = $('.view-context__block[data-layer="traffic"]');
  assert.equal(globe.querySelector('strong').textContent, '1');
  assert.match(globe.textContent, /Road segments/);
});

test('a worldwide count is visible before the local sample index settles', async (t) => {
  // Ages are read against a clock held still, not the live one.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 30, 17, 30) });
  const { $, cards, pinia } = fixture(t, [
    flightsOn([flight('near01', HERE.lat, HERE.lon)]),
  ]);
  const counts = useLayerCountsStore(pinia);
  counts.publish({ ...counts.state, counts: { flights: { count: 1700 } } });
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await nextTick();
  const block = $('.view-context__block[data-layer="flights"]');
  assert.equal(block.querySelector('strong').textContent, '1,700');
  assert.match(block.getAttribute('aria-label'), /Total.*1,700/);
  await settleInspectorIndex();
  assert.match(block.textContent, /NEAR01/);
  assert.equal(
    block.querySelector('.view-context__count-unit')?.textContent,
    'Loaded',
  );

  const totalAge = /Last known 2 h ago/;
  assert.doesNotMatch(block.textContent, /Last known/);
  counts.publish({
    ...counts.state,
    counts: { flights: { count: 1700, at: Date.now() - 2 * 3_600_000 } },
  });
  await nextTick();
  assert.match(block.textContent, totalAge);
  assert.match(block.getAttribute('aria-label'), totalAge);
  counts.publish({
    ...counts.state,
    counts: { flights: { count: 1700, at: Date.now() } },
  });
  await nextTick();
  assert.doesNotMatch(block.textContent, /Last known/);
  t.after(() => worldClock.goLive());
  assert.doesNotMatch(block.getAttribute('aria-label'), /Total · Live/);
  worldClock.pause();
  worldClock.seek(Date.now() - 3_600_000);
  await nextTick();
  assert.match(block.getAttribute('aria-label'), /Total · Live/);
  worldClock.goLive();
  await nextTick();
  assert.doesNotMatch(block.getAttribute('aria-label'), /Total · Live/);

  t.mock.method(cards, 'inspectorGroups', () => [
    { layerId: 'flights', readFailed: true, count: null, items: [] },
  ]);
  cards.setView({
    center: { ...HERE, lat: HERE.lat + 1 },
    heightM: 20_000_000,
  });
  await nextTick();
  assert.equal(block.querySelector('strong').textContent, '1,700');
  assert.match(
    block.querySelector('[role="status"]').textContent,
    /Loaded · Unavailable/,
  );
  assert.match(block.getAttribute('aria-label'), /Total.*1,700/);
});

test('the globe satellite headline and breakdown use loaded records even with a cached core count', async (t) => {
  const satellites = {
    id: 'satellites',
    name: 'Satellites',
    enabled: true,
    records: [
      { id: 'one', satelliteClass: 'Station', ...HERE },
      { id: 'two', satelliteClass: 'Weather', ...HERE },
      {
        id: 'far',
        satelliteClass: 'Science',
        lat: -HERE.lat,
        lon: HERE.lon + 180,
      },
    ],
    stats: { count: 5 },
  };
  const { $, cards, notifyLayers, pinia } = fixture(t, [satellites]);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  const block = $('.view-context__block[data-layer="satellites"]');
  assert.equal(block.querySelector('strong').textContent, '3');
  assert.equal(block.querySelectorAll('.view-context__bar span').length, 3);
  const legend = block
    .querySelector('.view-context__bar')
    .getAttribute('aria-label');
  assert.match(legend, /Station 1/);
  assert.match(legend, /Weather 1/);
  assert.match(legend, /Science 1/);
  satellites.records.push({ id: 'three', satelliteClass: 'Weather', ...HERE });
  satellites.stats.count++;
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(block.querySelector('strong').textContent, '4');
  assert.match(
    block.querySelector('.view-context__bar').getAttribute('aria-label'),
    /Weather 2/,
  );
  const counts = useLayerCountsStore(pinia);
  for (const count of [2, 1000]) {
    counts.publish({ ...counts.state, counts: { satellites: { count } } });
    await nextTick();
    assert.equal(block.querySelector('strong').textContent, '4');
    assert.equal(
      block.querySelector('.layer-card__scope').textContent,
      'Loaded',
    );
    assert.match(
      block.querySelector('.view-context__bar').getAttribute('aria-label'),
      /Weather 2/,
    );
  }
});

test('each bar part has its own tone; only a folded tail is the grey Other', async (t) => {
  // One ship of each of the seven vessel categories by its AIS type code.
  const codes = ['80', '70', '60', '30', '52', '37', '90'];
  const ships = codes.map((code, i) => ({
    id: `ship-${i}`,
    shipType: code,
    mmsi: `36699910${i}`,
    ...HERE,
  }));
  // Six satellite classes: four kept, the last two folded into an Other
  // that is the largest part.
  const satellites = ['Station', 'Weather', 'Navigation', 'Science']
    .flatMap((name) => [name, name, name])
    .concat(['Comms', 'Comms', 'Military', 'Military'])
    .map((name, i) => ({ id: `sat-${i}`, satelliteClass: name, ...HERE }));
  const { $, cards } = fixture(t, [
    {
      id: 'ais-live-vessels',
      name: 'Vessels',
      enabled: true,
      records: ships,
      stats: { count: ships.length },
    },
    {
      id: 'satellites',
      name: 'Satellites',
      enabled: true,
      records: satellites,
      stats: { count: satellites.length },
    },
  ]);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  const tones = (layer, part) =>
    [
      ...$(`.view-context__block[data-layer="${layer}"]`).querySelectorAll(
        part,
      ),
    ].map((node) => node.dataset.tone);
  const seven = ['0', '1', '2', '3', '4', '5', '6'];
  assert.deepEqual(
    tones('ais-live-vessels', '.view-context__bar span').sort(),
    seven,
  );
  // The key under the bar names the leading three.
  assert.deepEqual(tones('ais-live-vessels', '.view-context__bar-key span'), [
    '0',
    '1',
    '2',
  ]);
  const keyed = $(
    '.view-context__block[data-layer="satellites"] .view-context__bar-key span',
  );
  assert.match(keyed.textContent, /Other 4/);
  assert.equal(keyed.dataset.tone, 'other');
  assert.deepEqual(tones('satellites', '.view-context__bar span'), [
    'other',
    '0',
    '1',
    '2',
    '3',
  ]);
});

test('the incident locator shows its state alongside its place rows at globe height', async (t) => {
  const locator = {
    id: 'bhote-koshi-locator',
    name: 'Bhote Koshi',
    enabled: true,
    stats: { count: 1 },
    records: [
      { id: 'story', name: 'Site', lat: 28.01, lon: 86 },
      { id: 'bridge', name: 'Bridge', lat: 28.02, lon: 86 },
    ],
  };
  const { $, cards } = fixture(t, [locator]);
  cards.setView({ center: { lat: 28, lon: 86 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  const block = $('.view-context__block[data-layer="bhote-koshi-locator"]');
  assert.equal(block.querySelector('strong').textContent, '2');
  assert.equal(
    block.querySelector('.view-context__dot').getAttribute('aria-label'),
    'Live',
  );
  assert.equal(block.querySelectorAll('[data-row-key]').length, 2);
});

test('a layer refreshing items it holds keeps its state; a feed in trouble adds a line under the tiles', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([flight('a', 30.3, -97.7)], {
      loading: true,
      source: 'OpenSky',
      statusMessage: 'Refreshing',
    }),
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [],
      stats: { loading: true },
    },
    {
      id: 'ais-live-vessels',
      name: 'Live Vessels',
      enabled: true,
      records: [],
      stats: { count: 0, error: 'socket closed', source: 'AISStream' },
    },
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const feedState = (id) =>
    $(
      `:is(.view-context__tile, .layer-card)[data-layer="${id}"] .view-context__dot`,
    ).getAttribute('aria-label');
  assert.equal(feedState('flights'), 'Live', 'a refresh keeps the live state');
  assert.equal(feedState('earthquakes'), 'Loading');
  const problems = [...document.querySelectorAll('.view-context__problem')].map(
    (node) => node.textContent,
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /AISStream/);
  const vessels = '[data-layer="ais-live-vessels"] strong';
  assert.equal($('.layer-card' + vessels).textContent, 'Unavailable');
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  assert.equal($('.view-context__block' + vessels).textContent, 'Unavailable');
  const unavailable = $('.view-context__block[data-layer="ais-live-vessels"]');
  for (const label of [
    unavailable.textContent,
    unavailable.getAttribute('aria-label'),
  ]) {
    assert.doesNotMatch(label, /Loaded/);
  }
});

test('an unavailable Mapped Installations tile reports empty scope only after recovery', async (t) => {
  const layer = {
    id: 'military-installations',
    name: 'Mapped Installations',
    enabled: true,
    records: [],
    stats: {
      count: 0,
      status: 'unavailable',
      error: 'Mapped names temporarily unavailable',
      retryAt: Date.now() + 117000,
    },
  };
  const { $, cards, notifyLayers } = fixture(t, [layer]);
  cards.setView({ ...localView(), heightM: 300_000 });
  await settleInspectorIndex();
  const tile = $(
    ':is(.view-context__tile, .layer-card)[data-layer="military-installations"]',
  );
  const check = (shown, hidden) => {
    for (const label of [tile.textContent, tile.getAttribute('aria-label')]) {
      assert.match(label, shown);
      assert.doesNotMatch(label, hidden);
    }
  };
  check(/Unavailable/, /None in view/);
  layer.stats = {
    count: 0,
    loading: true,
    status: 'loading',
    statusMessage: 'Loading',
  };
  notifyLayers();
  await settleInspectorIndex();
  check(/Loading/, /None in view/);
  layer.stats = { count: 0, lastUpdate: Date.now() };
  notifyLayers();
  await settleInspectorIndex();
  check(/None in view/, /Unavailable|Loading/);
});

test('a weather feed problem keeps its registered or verbatim provider', async (t) => {
  const layer = {
    id: 'weather-radar',
    name: 'Weather Radar',
    enabled: true,
    source: 'RainViewer',
    stats: { stale: true, sourceVerbatim: true, source: '' },
  };
  const { $, cards, notifyLayers } = fixture(t, [layer]);
  cards.setView(localView());
  await nextTick();
  const problem = () => $('.view-context__problem').textContent;
  assert.match(problem(), /RainViewer/);
  setLocale('de');
  t.after(() => setLocale('en'));
  layer.stats = { ...layer.stats, source: 'Local' };
  notifyLayers();
  await nextTick();
  assert.match(problem(), /Local/);
  assert.doesNotMatch(problem(), /RainViewer/);
});

test('data that only stopped updating reads in the usual colour; a failed refresh is a warning', async (t) => {
  const layer = {
    id: 'weather-radar',
    name: 'Weather Radar',
    enabled: true,
    source: 'RainViewer',
    stats: { stale: true, lastUpdate: Date.now() - 3 * 3_600_000 },
  };
  const { $, cards, notifyLayers } = fixture(t, [layer]);
  cards.setView(localView());
  await nextTick();
  const line = () => $('.view-context__problem');
  assert.match(line().textContent, /Updated 3 h ago/);
  assert.equal(line().textContent.match(/Updated/g).length, 1);
  assert.ok(line().classList.contains('view-context__problem--quiet'));
  layer.stats = { ...layer.stats, error: 'RainViewer HTTP 503' };
  notifyLayers();
  await nextTick();
  assert.ok(!line().classList.contains('view-context__problem--quiet'));
});

test('playback re-words an age counted to the scene time at once; clock subscriptions are reused', async (t) => {
  const T = Date.UTC(2026, 5, 1, 12);
  pageWorldClock.follow('weather-radar');
  pageWorldClock.seek(T);
  t.after(() => {
    pageWorldClock.follow('weather-radar', false);
    pageWorldClock.goLive();
  });
  let subscribed = 0;
  const subscribe = pageWorldClock.subscribe;
  t.mock.method(pageWorldClock, 'subscribe', (listener) => {
    subscribed++;
    return subscribe(listener);
  });
  // Its stats as last published: at T, never re-published here.
  const layer = {
    id: 'weather-radar',
    name: 'Weather Radar',
    enabled: true,
    source: 'RainViewer',
    stats: { stale: true, lastUpdate: T - 3 * 60_000, atMs: T },
  };
  const { $, cards } = fixture(t, [layer]);
  cards.setView(localView());
  await nextTick();
  const line = () => $('.view-context__problem').textContent;
  assert.match(line(), /Updated 3 min ago/);
  assert.equal(subscribed, 3);
  pageWorldClock.seek(T + 2 * 60_000);
  await nextTick();
  assert.match(line(), /Updated 5 min ago/);
  for (let step = 1; step <= 5; step++) {
    pageWorldClock.seek(T + 2 * 60_000 + step * 1_000);
    await nextTick();
  }
  assert.match(line(), /Updated 5 min ago/);
  assert.equal(subscribed, 3);
});

test('cached GNSS shows its source and age without printing regional coverage metadata', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'gnss-integrity',
      name: 'GNSS Integrity',
      enabled: true,
      records: [],
      stats: {
        stale: true,
        fallback: false,
        source: 'adsb.lol',
        coverage: {
          kind: 'regional',
          latitude: 43.65,
          longitude: -79.38,
          radiusNm: 250,
        },
      },
    },
  ]);
  cards.setView(localView());
  await nextTick();
  const problem = $('.view-context__problem').textContent;
  assert.match(problem, /adsb\.lol/);
  assert.match(problem, /Cached/);
  assert.doesNotMatch(problem, /\[object Object\]/);
});

test(
  'with nothing on, Context shows a few facts and points to Data Layers',
  { skip: 'Suggested layers are deferred' },
  async (t) => {
    const { $, cards } = fixture(t, [
      { id: 'flights', name: 'Live Flights', enabled: false, records: [] },
    ]);
    cards.setView({ center: HERE, heightM: 40_000, groundM: 149 });
    await nextTick();
    const facts = [...document.querySelectorAll('.view-context__tile')].map(
      (node) => node.textContent,
    );
    assert.ok(facts.some((fact) => /Daylight/.test(fact)));
    // Day length is short on the tile and in full in its title.
    const daylight = daylightTile();
    assert.match(
      daylight.querySelector('strong').textContent,
      /^(\d+h )?\d+m$/,
    );
    assert.match(daylight.getAttribute('title'), /minutes?$/);
    assert.ok(facts.some((fact) => /Elevation.*149/.test(fact)));
    cards.setView(localView());
    await nextTick();
    assert.doesNotMatch(
      $('.view-context__tiles--facts').textContent,
      /Elevation/,
    );
    assert.equal($('.view-context__suggest-item')?.dataset.layer, 'flights');
    assert.match(
      $('.view-context__suggest-open').textContent,
      /See them in Data Layers/,
    );
    assert.equal(
      $('.view-context__pointer:not(.view-context__suggest-open)'),
      null,
    );
    assert.equal(cards.layerOff('flights'), true);
    assert.equal(
      Boolean($('.view-context__radius')),
      false,
      'no radius with nothing to count',
    );
    cards.setView({ center: HERE, heightM: 20_000_000 });
    await nextTick();
    // With no other eligible layers, Flights is also suggested at globe scale.
    assert.equal($('.view-context__suggest-item')?.dataset.layer, 'flights');
    assert.match(
      $('.view-context__suggest-open').textContent,
      /See them in Data Layers/,
    );
    assert.match($('.view-context__region').textContent, /No layers on/);
  },
);

test('with nothing on, Context shows daylight and elevation facts and no radius', async (t) => {
  const { $, cards } = fixture(t, [
    { id: 'flights', name: 'Live Flights', enabled: false, records: [] },
  ]);
  cards.setView({ center: HERE, heightM: 40_000, groundM: 149 });
  await nextTick();
  const facts = [...document.querySelectorAll('.view-context__tile')].map(
    (node) => node.textContent,
  );
  assert.ok(facts.some((fact) => /Daylight/.test(fact)));
  // Day length is short on the tile and in full in its title.
  const daylight = daylightTile();
  assert.match(daylight.querySelector('strong').textContent, /^(\d+h )?\d+m$/);
  assert.match(daylight.getAttribute('title'), /minutes?$/);
  assert.ok(facts.some((fact) => /Elevation.*149/.test(fact)));
  cards.setView(localView());
  await nextTick();
  assert.doesNotMatch(
    $('.view-context__tiles--facts').textContent,
    /Elevation/,
  );
  assert.equal(cards.layerOff('flights'), true);
  assert.equal(
    Boolean($('.view-context__radius')),
    false,
    'no radius with nothing to count',
  );
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await nextTick();
  assert.match($('.view-context__region').textContent, /No layers on/);
});

function contextSearchStyles(t) {
  const style = document.createElement('style');
  // Happy DOM drops the multiline :is() rule. Chromium checks the original.
  style.textContent = fs
    .readFileSync(new URL('./styles/context-dock.css', import.meta.url), 'utf8')
    .replace(/\s+/g, ' ');
  document.head.append(style);
  t.after(() => style.remove());
}

test('a remote local view shows the center coordinates and the general Data Layers action', async (t) => {
  const { $, cards } = fixture(t, [{ id: 'street-level', enabled: false }]);
  cards.setView({ center: { lat: -39.125, lon: -132.375 }, heightM: 40_000 });
  await turn();
  await nextTick();
  assert.match(
    $('.view-context__region').textContent,
    /39\.125°S\s+132\.375°W/,
  );
  assert.match($('.view-context__pointer').textContent, /Turn on layers/);
  assert.equal($('.view-context__suggest-open'), null);
});

test('Context offers Data Layers when chat covers the open panel', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    { id: 'street-level', enabled: false },
  ]);
  cards.setView({ center: { lat: -39.125, lon: -132.375 }, heightM: 40_000 });
  const chrome = usePanelChromeStore(pinia);
  const owner = chrome.connect({});
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  chrome.publish(owner, 'data-panel', { collapsed: false });
  await turn();
  await nextTick();
  assert.equal($('.view-context__pointer'), null);
  const release = coverStartPanels(() => {});
  t.after(release);
  await nextTick();
  assert.match($('.view-context__pointer').textContent, /Turn on layers/);
});

test('keyboard selection focuses Close card and returns focus to the same Nearby row', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([flight('near01', 30.31, -97.74)]),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const row = $('.nearby-lists [data-row-key]');
  const rowKey = row.dataset.rowKey;
  row.focus();
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  await nextTick();
  await nextTick();
  const close = $('button[aria-label="Close card"]');
  assert.equal(document.activeElement, close);
  close.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  await nextTick();
  await nextTick();
  assert.equal(document.activeElement.dataset.rowKey, rowKey);
});

test('keyboard selection of a summary row returns focus to that row', async (t) => {
  const area = {
    key: 'gnss-integrity:cell-a',
    text: '3 of 4 aircraft',
    lat: 33.1,
    lon: 35.2,
  };
  const { $, cards } = fixture(t, [
    {
      ...fieldLayer('gnss-integrity', 'GNSS integrity', () => null),
      module: {
        getContextPopulation: () => [area],
        getContextSummary: () => ({ items: [area] }),
      },
    },
  ]);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  const row = $('.view-context__summary-rows button');
  row.focus();
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  await nextTick();
  await nextTick();
  const close = $('button[aria-label="Close card"]');
  assert.equal(document.activeElement, close);
  close.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  await nextTick();
  await nextTick();
  assert.equal(
    document.activeElement.dataset.rowKey,
    'summary:gnss-integrity:gnss-integrity:cell-a',
  );
});

for (const phone of [false, true]) {
  test(`a pick scrolls the ${phone ? 'phone' : 'desktop'} panel to the top, refresh keeps it and close restores the view`, async (t) => {
    const { $, cards } = fixture(t, [
      flightsOn([flight('test01', 30.3, -97.7), flight('test02', 30.4, -97.7)]),
    ]);
    if (phone) {
      document.body.classList.add('mobile-shell');
      document.body.dataset.mobileSheet = 'context';
      t.after(() => {
        document.body.classList.remove('mobile-shell');
        delete document.body.dataset.mobileSheet;
      });
    }

    cards.setView(localView());
    await settleInspectorIndex();
    const owner = phone
      ? $('#right-context-rail')
      : $('.global-context-panel-inner');
    const body = $('.cyber-panel-body');
    const reset = t.mock.method(owner, 'scrollTo', ({ top }) => {
      owner.scrollTop = top;
    });
    const bodyReset = t.mock.method(body, 'scrollTo');
    owner.scrollTop = 300;
    const pick = $('.nearby-lists button[data-row-key]');
    assert.ok(pick, 'a real Nearby row');
    pick.click();
    await nextTick();
    await turn();
    assert.ok($('#entity-card'));
    assert.equal(owner.scrollTop, 0);
    assert.equal(reset.mock.callCount(), 1);
    assert.equal(bodyReset.mock.callCount(), 0);

    owner.scrollTop = 130;
    cards.refresh();
    cards.select(cards.card.identity, { follow: false });
    await nextTick();
    await turn();
    assert.equal(owner.scrollTop, 130);
    assert.equal(reset.mock.callCount(), 1);

    $('.entity-card__close').click();
    await nextTick();
    assert.ok(!$('#entity-card'));
    await turn();
    assert.equal(cards.card, null);
    assert.equal(owner.scrollTop, 300);
    assert.equal(reset.mock.callCount(), 2);
  });
}

test('reselecting the same aircraft by voice brings its card back from Pinned', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  const identity = { layerId: 'flights', id: 'test01' };
  cards.select(identity, { follow: false });
  await nextTick();
  $('.entity-card__action--pin').click();
  await nextTick();
  $('#context-tab-pinned').click();
  await nextTick();
  assert.equal($('#entity-card'), null);
  cards.refresh();
  await nextTick();
  assert.equal($('#entity-card'), null, 'a refresh leaves the tab alone');
  const opener = createContextCardOpener(pinia);
  assert.equal(opener.show(identity, { since: opener.generation() }), true);
  await nextTick();
  assert.equal($('#context-tab-inspect').getAttribute('aria-selected'), 'true');
  assert.ok($('#entity-card'));
});

// A Mapillary coverage line over Austin and the photo it opens, in a view
// that holds both; `viewLine` is the line the view reads.
const COVERAGE_LINE = {
  id: 'near:mapillary:30.300000,-97.740000:line',
  name: 'Mapillary',
  providerId: 'mapillary',
  sequenceId: 'line',
  ...HERE,
};
const COVERAGE_PHOTO = {
  id: 'mapillary:photo',
  name: 'Congress Avenue',
  ...HERE,
};
async function coverageLineScene(t, viewLine = () => COVERAGE_LINE) {
  const scene = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      stats: { count: 0 },
      module: {
        getAnalystRecords: () => [COVERAGE_PHOTO],
        getRecordsNear: () => [COVERAGE_LINE],
        getViewRecords: (_, area) =>
          area?.rect ? [viewLine(), COVERAGE_PHOTO] : [COVERAGE_PHOTO],
      },
    },
  ]);
  scene.cards.setView({
    center: HERE,
    heightM: 200_000,
    rect: { west: -98, south: 29, east: -97, north: 31 },
  });
  await settleInspectorIndex();
  return scene;
}

test('a keyboard-picked coverage line keeps its feed, details and return focus when its photo arrives', async (t) => {
  const line = COVERAGE_LINE;
  let viewLine = line;
  const photo = COVERAGE_PHOTO;
  const { $, cards } = await coverageLineScene(t, () => viewLine);
  const row = $('.layer-card .nearby-lists [data-row-key*="near:mapillary:"]');
  assert.ok(row, 'the drawn line is available in the viewport group');
  const rowKey = row.dataset.rowKey;
  row.focus();
  row.click();
  await nextTick();
  await nextTick();
  cards.refresh();
  assert.equal(cards.lost, false);
  assert.equal($('.entity-card__source-line').textContent.trim(), 'Mapillary');
  const close = $('.entity-card__close');
  assert.equal(document.activeElement, close);
  const details = $('.entity-card__more');
  if (details) details.open = true;
  cards.advance({ layerId: 'street-level', id: photo.id });
  await nextTick();
  if (details) assert.equal($('.entity-card__more'), details);
  viewLine = {
    ...line,
    id: 'near:mapillary:30.301000,-97.740000:line',
    lat: 30.301,
  };
  cards.setView({
    ...cards.view,
    center: { ...HERE, lat: HERE.lat + 0.01 },
  });
  close.click();
  await settleInspectorIndex();
  await nextTick();
  assert.equal(document.activeElement.dataset.rowKey, rowKey);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  assert.equal(
    $('.view-context__block[data-layer="street-level"] strong').textContent,
    '1',
    'globe tile counts remembered photos',
  );
});

test('at globe height Street Level lists its marked cities, not remembered photos, while it counts Cities', async (t) => {
  const cities = [
    {
      id: 'sl:city:Q16559',
      name: 'Austin',
      lat: 30.27,
      lon: -97.74,
      images: 10,
    },
    { id: 'sl:city:Q16557', name: 'Dallas', lat: 32.78, lon: -96.8, images: 5 },
  ];
  const { cards } = await fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      stats: { count: 2, countNoun: 'Cities' },
      module: {
        getAnalystRecords: () => [COVERAGE_PHOTO],
        getRecordsNear: () => [],
        getViewRecords: () => cities,
        getCities: () => cities,
        isCity: (id) => cities.some((city) => city.id === id),
      },
    },
  ]);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  const group = cards.inspectorGroup('street-level');
  assert.equal(group.count, 2);
  assert.deepEqual(
    group.items.map((row) => row.identity.id),
    cities.map((city) => city.id),
  );
});

test('a coverage line’s card can be pinned once its photo has loaded, under the photo’s key', async (t) => {
  const photo = COVERAGE_PHOTO;
  const { $, cards, pinia } = await coverageLineScene(t);
  $('.layer-card .nearby-lists [data-row-key*="near:mapillary:"]').click();
  await nextTick();
  await nextTick();
  const pin = () => $('.entity-card__action--pin');
  assert.equal(pin().disabled, true, 'a line names no photo yet');
  cards.advance({ layerId: 'street-level', id: photo.id });
  await nextTick();
  assert.equal(pin().disabled, false);
  pin().click();
  assert.deepEqual(
    usePinnedStore(pinia).pins.map((entry) => entry.key),
    [`street-level:${photo.id}`],
  );
});

test('globe search keeps successful matches visible when a layer cannot be read', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  let recovered = false;
  const site = {
    id: 'local-datacenters',
    name: 'Data centres',
    enabled: false,
    stats: { count: 1 },
    records: [{ id: 'site', name: 'Test dam control site', ...HERE }],
  };
  const { $, cards, notifyLayers } = fixture(t, [
    {
      id: 'local-dams',
      name: 'Dams',
      enabled: true,
      stats: { count: 1 },
      module: {
        getAnalystRecords() {
          if (!recovered) throw new Error('dam records unavailable');
          return [{ id: 'dam', name: 'Test dam', ...HERE }];
        },
      },
    },
    site,
  ]);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  const status = () =>
    $('.view-context__blocks [role="status"]')?.textContent.trim();
  const names = () =>
    [
      ...document.querySelectorAll(
        '.view-context__block-rows .nearby-lists__name',
      ),
    ].map((row) => row.textContent);
  assert.equal(
    $('.view-context__block[data-layer="local-dams"] strong').textContent,
    'Unavailable',
  );
  assert.equal(status(), undefined);

  contextSearchOpen.value = true;
  contextSearchText.value = 'est dam';
  await nextTick();
  assert.match(status(), /^Unavailable layers: .*Dam/i);
  assert.deepEqual(names(), []);

  site.enabled = true;
  notifyLayers();
  await settleInspectorIndex();
  assert.match(status(), /^Unavailable layers: .*Dam/i);
  assert.deepEqual(names(), ['Test dam control site']);

  recovered = true;
  t.mock.timers.tick(INSPECTOR_PULSE_MS);
  await settleInspectorIndex();
  assert.equal(status(), undefined);
  assert.deepEqual(names(), ['Test dam', 'Test dam control site']);

  contextSearchText.value = 'nomatchxyz';
  await nextTick();
  assert.equal(status(), '0 results');
  assert.deepEqual(names(), []);
});

test('Context search leaves the Data Layers action available with all layers off', async (t) => {
  contextSearchStyles(t);
  const layer = {
    ...flightsOn([
      flight('paris', HERE.lat, HERE.lon),
      flight('lyon', HERE.lat, HERE.lon),
    ]),
    enabled: false,
  };
  const { $, cards, pinia, notifyLayers } = fixture(t, [layer]);
  const open = t.mock.method(usePanelChromeStore(pinia), 'act');
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await nextTick();
  const selectors = ['.view-context__tiles--facts', '.view-context__camera'];
  $('[aria-label="Search in Context"]').click();
  await nextTick();
  await nextTick();
  const input = $('.context-search__input');
  assert.ok(document.activeElement === input);
  const type = () => {
    input.value = 'paris';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  type();
  await nextTick();
  assert.ok($('#context-body').classList.contains('context-searching'));
  assert.equal(
    $('.view-context__empty[role="status"]')?.textContent.trim(),
    '0 results',
  );
  for (const selector of selectors)
    assert.equal(getComputedStyle($(selector)).display, 'none', selector);
  const action = $('.view-context__pointer:not(.view-context__suggest-open)');
  assert.notEqual(getComputedStyle(action).display, 'none');
  action.click();
  assert.deepEqual(
    open.mock.calls.map(({ arguments: args }) => args),
    [
      ['reveal', 'data-panel'],
      ['toggle', 'data-panel'],
    ],
  );
  $('.context-search__clear').click();
  await nextTick();
  for (const selector of selectors)
    assert.notEqual(getComputedStyle($(selector)).display, 'none', selector);
  layer.enabled = true;
  notifyLayers();
  cards.setView(localView());
  type();
  await settleInspectorIndex();
  const matches = document.querySelectorAll('[data-row-layer="flights"]');
  assert.equal(matches.length, 1);
  assert.match(matches[0].textContent, /PARIS/);
});

test('a nearest vessel is flown to, since it cannot be followed', async (t) => {
  const { $, cards, followed, flown } = fixture(t, [
    {
      id: 'ais-live-vessels',
      name: 'Live Vessels',
      enabled: true,
      records: [
        { id: 'boat01', mmsi: 'boat01', name: 'BOAT', lat: 30.28, lon: -97.74 },
      ],
    },
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  $(NEAREST).click();
  await nextTick();
  assert.equal(cards.card?.identity.id, 'boat01');
  assert.deepEqual(followed, []);
  assert.deepEqual(flown, [cards.card.key]);
});

test('the nearby lists follow the Context search', async (t) => {
  contextSearchStyles(t);
  const { $, cards } = fixture(t, [
    flightsOn([flight('near01', 30.31, -97.74)]),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  assert.ok($(NEAREST));
  contextSearchOpen.value = true;
  contextSearchText.value = 'nomatchxyz';
  await nextTick();
  assert.equal(
    Boolean($(NEAREST)),
    false,
    'nothing matches, so nothing is nearest',
  );
  assert.match($('.view-context__empty').textContent, /nomatchxyz/);
  contextSearchText.value = 'near01';
  await nextTick();
  assert.match($(NEAREST).textContent, /NEAR01/);
  assert.notEqual(getComputedStyle($('.layer-card')).display, 'none');
  assert.notEqual(getComputedStyle($('.nearby-lists')).display, 'none');
});

test('More details starts folded for every new pick', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7), flight('test02', 30.4, -97.7)]),
  ]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  $('.entity-card__more').open = true;
  cards.select({ layerId: 'flights', id: 'test02' }, { follow: false });
  await nextTick();
  assert.equal($('.entity-card__more').open, false);
});

test('a Weather overview keeps its section and only clearing the pick restores the view', async (t) => {
  const { $, cards } = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])]);
  cards.setView(localView());
  await settleInspectorIndex();
  const panel = $('.global-context-panel-inner');
  const scroll = t.mock.method(panel, 'scrollTo', ({ top }) => {
    panel.scrollTop = top;
  });
  panel.scrollTop = 300;
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  await turn();
  assert.equal(panel.scrollTop, 0);

  const detail = { inspect: true, overview: true, section: 'weather' };
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, { detail }),
  );
  assert.equal(await detail.sectionShown, true);
  assert.equal(scroll.mock.callCount(), 1);

  panel.scrollTop = 120;
  $('[data-missions-back]').click();
  await nextTick();
  $('.entity-card__close').click();
  await nextTick();
  await turn();
  assert.equal(panel.scrollTop, 300);
});

test('clearing a pick leaves the view where it was scrolled while on screen', async (t) => {
  const { $, cards } = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])]);
  cards.setView(localView());
  await settleInspectorIndex();
  const panel = $('.global-context-panel-inner');
  t.mock.method(panel, 'scrollTo', ({ top }) => {
    panel.scrollTop = top;
  });
  panel.scrollTop = 300;
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  await turn();
  assert.equal(panel.scrollTop, 0);
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, overview: true },
    }),
  );
  await nextTick();
  panel.scrollTop = 800;
  cards.clear();
  await nextTick();
  await turn();
  assert.equal(panel.scrollTop, 800);
});

for (const scrolled of [false, true]) {
  test(`closing a camera${scrolled ? ' scrolled since' : ''} returns the list to its scroll position`, async (t) => {
    const { $, cards } = fixture(t, [
      {
        id: 'cctv',
        name: 'Cameras',
        enabled: true,
        records: [{ id: 'cam1', name: 'I-35 @ 12th', ...HERE }],
      },
    ]);
    cards.setView(localView());
    await settleInspectorIndex();
    const panel = $('.global-context-panel-inner');
    t.mock.method(panel, 'scrollTo', ({ top }) => {
      panel.scrollTop = top;
    });
    panel.scrollTop = 300;
    cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
    await nextTick();
    await turn();
    assert.ok($('.view-context'), 'the list stays on screen');
    assert.equal(panel.scrollTop, 0);
    if (scrolled) panel.scrollTop = 900;
    cards.clear();
    await nextTick();
    await turn();
    assert.equal(panel.scrollTop, 300);
  });
}

test('after several picks in a row the panel returns to where the view was with nothing picked', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: ['cam1', 'cam2'].map((id) => ({ id, name: id, ...HERE })),
    },
    flightsOn([flight('test01', 30.3, -97.7), flight('test02', 30.4, -97.7)]),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const panel = $('.global-context-panel-inner');
  t.mock.method(panel, 'scrollTo', ({ top }) => {
    panel.scrollTop = top;
  });
  const pickThenScroll = async (layerId, id, top) => {
    cards.select({ layerId, id }, { follow: false, fly: false });
    await nextTick();
    await turn();
    assert.equal(panel.scrollTop, 0, `${id} opens at the top`);
    panel.scrollTop = top;
  };
  for (const second of [
    ['cctv', 'cam2'],
    ['flights', 'test01'],
  ]) {
    panel.scrollTop = 300;
    await pickThenScroll('cctv', 'cam1', 900);
    await pickThenScroll(...second, 40);
    cards.clear();
    await nextTick();
    await turn();
    assert.equal(panel.scrollTop, 300, `a camera, then ${second[1]}`);
  }

  await pickThenScroll('flights', 'test01', 130);
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, overview: true },
    }),
  );
  await nextTick();
  panel.scrollTop = 900;
  await pickThenScroll('flights', 'test02', 130);
  cards.clear();
  await nextTick();
  await turn();
  assert.equal(panel.scrollTop, 300, 'an overview, then a flight');
});

test('a request for Inspect shows its overview over the open card, and Back returns to the card', async (t) => {
  const { $, cards } = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  assert.ok($('#entity-card'));
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, overview: true },
    }),
  );
  await nextTick();
  assert.ok($('.view-context'), 'Inspect shows the view');
  assertSameNode($('#entity-card'), null);
  assert.equal(cards.card?.identity?.id, 'test01', 'the card stays open');
  $('[data-missions-back]').click();
  await nextTick();
  assert.ok($('#entity-card'), 'Back returns to the card');
});

test("a request for Inspect's readouts closes the Context search", async (t) => {
  const { imageryInInspect } = await import('./contextLists.js');
  imageryInInspect.value = true;
  t.after(() => {
    imageryInInspect.value = false;
  });
  const { $ } = fixture(t, [flightsOn([])]);
  contextSearchOpen.value = true;
  contextSearchText.value = 'zzz';
  await nextTick();
  assert.ok($('#context-body').classList.contains('context-searching'));
  const detail = { inspect: true, overview: true };
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, { detail }),
  );
  await nextTick();
  assert.equal(detail.shown, true);
  assert.equal(contextSearchOpen.value, false);
  assert.equal(contextSearchText.value, 'zzz');
  assert.equal(
    $('#context-body').classList.contains('context-searching'),
    false,
  );
  assert.ok($('.view-context'));
});

test('an explicit request for the card takes it back from the Inspect overview', async (t) => {
  const { $, cards } = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  const inspect = (detail) =>
    globalThis.dispatchEvent(
      new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
        detail: { inspect: true, ...detail },
      }),
    );
  inspect({ overview: true });
  await nextTick();
  assertSameNode($('#entity-card'), null);
  inspect({ card: true });
  await nextTick();
  assert.ok($('#entity-card'));
  assert.equal(cards.panelSurface, 'item');
});

test('an overview request that closes a focused search keeps keyboard focus in Context', async (t) => {
  const { imageryInInspect } = await import('./contextLists.js');
  imageryInInspect.value = true;
  t.after(() => {
    imageryInInspect.value = false;
  });
  const { $ } = fixture(t, [flightsOn([])]);
  contextSearchOpen.value = true;
  contextSearchText.value = 'zzz';
  await nextTick();
  const input = $('.context-search__input') || $('.context-search input');
  assert.ok(input, 'search input rendered');
  input.focus();
  assertSameNode(document.activeElement, input);
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, overview: true },
    }),
  );
  await nextTick();
  await nextTick();
  await turn();
  const active = document.activeElement;
  assert.ok(
    active &&
      active !== document.body &&
      active.isConnected &&
      active.closest('#global-context-panel'),
    'focus fell out of Context',
  );
});

test('an explicit request for the card leaves a mission over it, and the mission’s Back reaches the card', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  showPadMission(pinia, HERE);
  const missions = useSpaceMissionsStore(pinia);
  missions.connect({ deselectMission: () => missions.publish(null) });
  await nextTick();
  assert.equal(cards.panelSurface, 'mission');
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, card: true },
    }),
  );
  assert.equal(cards.panelSurface, 'mission');
  await nextTick();
  $('#space-mission-panel [data-missions-back]').click();
  await nextTick();
  assert.equal(cards.panelSurface, 'item');
  assert.ok($('#entity-card'));
});

test('Pin adds Inspect and Pinned tabs; a pin opens on Inspect; unpinning the last removes the tabs', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7), flight('test02', 30.4, -97.7)]),
  ]);
  const pinned = usePinnedStore(pinia);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  assert.equal(
    Boolean($('.context-pin-tabs')),
    false,
    'no tabs with nothing pinned',
  );
  const pin = $('.entity-card__action--pin');
  assert.ok(pin, 'Pin is among the actions');
  assert.equal(
    Boolean($('.entity-hero .entity-card__action--pin')),
    false,
    'never on the hero',
  );
  pin.click();
  await nextTick();
  assert.ok($('#context-tab-inspect') && $('#context-tab-pinned'));
  assert.match($('#context-tab-pinned').textContent, /Pinned · 1/);
  assert.equal($('#context-tab-inspect').getAttribute('aria-selected'), 'true');
  $('#context-tab-pinned').click();
  await nextTick();
  assert.equal(
    Boolean($('#entity-card')),
    false,
    'Pinned shows the grid, not the card',
  );
  assert.equal(
    document.querySelectorAll('.pinned-grid__tile').length,
    1,
    'one tile, no empty slots',
  );
  // A new pick shows on Inspect.
  cards.select({ layerId: 'flights', id: 'test02' }, { follow: false });
  await nextTick();
  assert.equal(pinned.tab, 'inspect');
  assert.equal(cards.card.identity.id, 'test02');
  // Tapping a pin selects it and switches to Inspect; the pin stays.
  pinned.show('pinned');
  await nextTick();
  $('.pinned-grid__open').click();
  await nextTick();
  assert.equal(cards.card.identity.id, 'test01');
  assert.equal(pinned.tab, 'inspect');
  assert.equal(pinned.pins.length, 1);
  pinned.unpin(pinned.pins[0].key);
  await nextTick();
  assert.equal(Boolean($('.context-pin-tabs')), false);
  // The last pin gone takes the tabs with it, but its Undo stays in reach.
  const undo = $('.pin-undo-notice button');
  assert.ok(undo, 'Undo is offered after the last unpin');
  undo.click();
  await nextTick();
  assert.equal(pinned.pins.length, 1, 'Undo puts it back');
  pinned.unpin(pinned.pins[0].key);
});

// A pinned place wears its card map's marker, an amber ring around its
// glyph (the airport glyph for an airport, a pin otherwise), apart from the
// items pinned beside it, which wear the sprite the map drew them with.
test('pinned places wear their place marker; pinned aircraft keep the plane', async (t) => {
  const { $, pinia } = fixture(t, [flightsOn([])]);
  const pinned = usePinnedStore(pinia);
  const airport = {
    ident: 'KDCA',
    iata: 'DCA',
    name: 'Ronald Reagan Washington National Airport',
    lat: 38.8521,
    lon: -77.0377,
  };
  pinned.pin(placePin(placeIdentity({ airport }), airport.name));
  pinned.pin(
    placePin(
      placeIdentity({
        name: 'Austin',
        lat: 30.27,
        lon: -97.74,
        from: 'search',
      }),
      'Austin',
    ),
  );
  pinned.pin({
    key: 'flights:n8832j',
    kind: 'item',
    title: 'N8832J',
    icon: 'flight',
    mark: 'helicopter',
    still: '/still/n.png',
    identity: { layerId: 'flights', id: 'n8832j' },
  });
  t.after(() =>
    pinned.pins.map((pin) => pin.key).forEach((key) => pinned.unpin(key)),
  );
  pinned.show('pinned');
  await nextTick();
  const tiles = [...document.querySelectorAll('.pinned-grid__tile')].map(
    (tile) => {
      const icon = tile.querySelector('.pinned-grid__icon');
      return [
        tile.textContent.includes('N8832J')
          ? 'aircraft'
          : tile.textContent.includes('Austin')
            ? 'place'
            : 'airport',
        icon.style.getPropertyValue('--mark') || icon.textContent.trim(),
        icon.classList.contains('pinned-grid__icon--place'),
      ];
    },
  );
  assert.deepEqual(tiles.sort(), [
    ['aircraft', `url("${aircraftIcon('helicopter')}")`, false],
    ['airport', 'local_airport', true],
    ['place', 'location_on', true],
  ]);
  assert.ok($('.pinned-grid__icon--place'));
});

test('pins have no limit: a fifth keeps all five, the grid holds them all, and Undo on unpin puts one back', async (t) => {
  const { $, pinia } = fixture(t, [flightsOn([])]);
  const pinned = usePinnedStore(pinia);
  const item = (n) => ({
    key: `flights:${n}`,
    kind: 'item',
    title: `ITEM${n}`,
    icon: 'flight',
    still: `/still/${n}.png`,
    identity: { layerId: 'flights', id: String(n) },
  });
  for (const n of [1, 2, 3, 4, 5, 6]) pinned.pin(item(n));
  t.after(() =>
    pinned.pins.map((pin) => pin.key).forEach((key) => pinned.unpin(key)),
  );
  await nextTick();
  assert.deepEqual(
    pinned.pins.map((pin) => pin.title),
    ['ITEM1', 'ITEM2', 'ITEM3', 'ITEM4', 'ITEM5', 'ITEM6'],
    'nothing made room',
  );
  assert.equal(
    Boolean($('.context-pin-notice')),
    false,
    'no replaced-the-oldest notice',
  );
  pinned.show('pinned');
  await nextTick();
  assert.equal(document.querySelectorAll('.pinned-grid__tile').length, 6);
  assert.match($('.pinned-grid__title').textContent, /Pinned · 6/);
  assert.doesNotMatch(
    $('.pinned-grid__title').textContent,
    /of/,
    'no cap in the title',
  );
  // Unpinning says what went and offers Undo, which puts it back where it was.
  document.querySelectorAll('.pinned-grid__unpin')[2].click();
  await nextTick();
  assert.equal(pinned.pins.length, 5);
  assert.match($('.pin-undo-notice').textContent, /Unpinned ITEM3/);
  $('.pin-undo-notice button').click();
  await nextTick();
  assert.deepEqual(
    pinned.pins.map((pin) => pin.title),
    ['ITEM1', 'ITEM2', 'ITEM3', 'ITEM4', 'ITEM5', 'ITEM6'],
  );
  assert.equal(pinned.stillOf('flights:3'), '/still/3.png', 'with its still');
  assert.equal(Boolean($('.pin-undo-notice')), false);
});

test('Esc anywhere in Context clears the pick first, then the search (text kept); pins stay', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'flights:x',
    kind: 'item',
    title: 'X',
    icon: 'flight',
    identity: { layerId: 'flights', id: 'x' },
  });
  t.after(() => pinned.unpin('flights:x'));
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  contextSearchOpen.value = true;
  contextSearchText.value = 'swa';
  await nextTick();
  // From the search field, the pick still goes first.
  assert.equal(escKey($('.context-search__input')), true);
  await nextTick();
  assert.equal(cards.card, null, 'the pick goes first');
  assert.equal(contextSearchOpen.value, true);
  // From a header button, the search closes next and keeps its text.
  assert.equal(escKey($('#global-context-panel .context-dock-btn')), true);
  assert.equal(contextSearchOpen.value, false, 'then the search');
  assert.equal(contextSearchText.value, 'swa', 'its text is kept');
  assert.equal(
    escKey($('#global-context-panel .cyber-panel-body')),
    false,
    'then the panel may collapse',
  );
  assert.equal(pinned.pins.length, 1, 'pins stay');
});

// Vue drops an event stamped in the same millisecond as a listener it just
// attached; a person never types that fast. The clock reaching the next
// millisecond is what a key press waits for.
async function nextMillisecond() {
  const attached = Date.now();
  while (Date.now() <= attached) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function escKey(target) {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

// The pick is cleared only where it shows: on Lists or Pinned it is out of
// view, so Esc there leaves it.
test('Esc on the Lists or the Pinned tab leaves the pick; on Inspect it clears it', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  t.after(resetContextLists);
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'flights:x',
    kind: 'item',
    title: 'X',
    icon: 'flight',
    identity: { layerId: 'flights', id: 'x' },
  });
  t.after(() => pinned.unpin('flights:x'));
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  const searchButton = () => $('[aria-label="Search in Context"]');
  searchButton().click();
  contextSearchText.value = 'training';
  await nextTick();
  await nextTick();
  assert.ok(document.activeElement === $('.context-search__input'));
  pinned.show('pinned');
  await nextTick();
  await nextTick();
  assert.ok(!searchButton(), 'Pinned has no Inspect search button');
  assert.ok(!$('.context-search__input'), 'Pinned has no Inspect search field');
  assert.ok(document.activeElement === $('#context-tab-pinned'));
  assert.equal($('#context-tab-pinned').getAttribute('aria-selected'), 'true');
  assert.equal(
    escKey($('#context-tab-pinned')),
    false,
    'nothing for Context to do on Pinned',
  );
  assert.equal(
    cards.card?.identity.id,
    'test01',
    'the pick stays while Pinned shows',
  );
  setContextListPresence('weather', { count: 2 });
  showContextList('weather');
  await nextTick();
  assert.equal($('#context-tab-lists').getAttribute('aria-selected'), 'true');
  assert.equal(
    escKey($('#weather-panel-body')),
    false,
    'nothing for Context to do on Lists',
  );
  assert.equal(
    cards.card?.identity.id,
    'test01',
    'the pick stays while a list shows',
  );
  assert.ok(!searchButton(), 'Lists has no Inspect search button');
  assert.ok(!$('.context-search__input'), 'Lists has no Inspect search field');
  assert.equal(contextSearchOpen.value, true, 'the Inspect query is retained');
  $('#context-tab-inspect').click();
  await nextTick();
  assert.equal($('.context-search__input').value, 'training');
  const dialog = document.body.appendChild(document.createElement('div'));
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.hidden = true;
  t.after(() => dialog.remove());
  assert.equal(escKey($('#context-tab-inspect')), true);
  assert.equal(cards.card, null, 'on Inspect the pick clears');
});

// Folded, Context shows neither the pick nor the search: its Esc leaves both.
test('Esc on a folded Context leaves the pick it does not show', async (t) => {
  const { $, cards, close } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  close();
  await nextTick();
  const title = $('#global-context-panel .context-title-open');
  assert.ok(title, 'Context is folded');
  assert.equal(escKey(title), false, 'nothing for Context to do');
  assert.equal(cards.card?.identity.id, 'test01', 'the pick stays');
});

/**
 * Recent Imagery's real readout and layer, in Context's list body; with
 * `inInspect`, reported as the app does, so it shows in Inspect.
 */
async function recentImageryInContext(t, { inInspect = false } = {}) {
  const timers = manualTimers();
  const catalog = fakeCatalog();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  layer.setParams({ detail: '30m' });
  layer.setSources({ viirs: true });
  const viewer = {
    camera: {},
    scene: { canvas: { clientWidth: 1000 }, requestRender() {} },
  };
  bindFakeCesiumCamera(viewer, { globe: fakeGlobePort() });
  // The layer panel updates the readout on the frame after the layer
  // invalidates it; here it updates at once.
  let readout = null;
  layer.init(viewer, { panel: { invalidate: () => readout?.update() } });
  layer.attachMapStackController(fakeController());
  let active = false;
  const tool = {
    start() {
      active = true;
      layer.setToolActive(true);
    },
    cancel() {
      active = false;
      layer.setToolActive(false);
    },
    isActive: () => active,
  };
  readout = createRecentImageryPanel({
    container: document.getElementById('recent-imagery-panel-body'),
    layer,
    viewer,
    tool,
    createSplit: () => ({ setValue() {}, destroy() {} }),
    fetchImpl: async () => new Response(''),
    onPresence: (state) =>
      inInspect
        ? (imageryInInspect.value = Boolean(state))
        : setContextListPresence('recent-imagery', state),
  });
  t.after(() => {
    readout.destroy?.();
    resetContextLists();
    imageryInInspect.value = false;
  });
  layer.enable();
  layer.setBox(BOX);
  catalog.resolveLast();
  await settleImagery();
  await nextTick();
  return { layer, tool, readout };
}

test("the Recent Imagery day step points at boxes its run's panel draws", async (t) => {
  const style = document.createElement('style');
  // Happy DOM needs a single line for selectors split across lines.
  style.textContent = fs
    .readFileSync(new URL('./styles/entity-card.css', import.meta.url), 'utf8')
    .replace(/\s*\n\s*/g, ' ');
  document.head.append(style);
  t.after(() => style.remove());
  const { $ } = fixture(t, [flightsOn([])]);
  const { layer } = await recentImageryInContext(t, { inInspect: true });
  // The run's panel, as Context ▸ Runs shows it: the readout moves in.
  const { default: RecentImageryRunPanel } =
    await import('./views/panels/RecentImageryRunPanel.vue');
  const panel = createApp(RecentImageryRunPanel, {
    run: { runId: 'r1', liveOn: true, status: 'succeeded' },
  });
  panel.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => panel.unmount());
  await nextTick();
  await nextTick();
  const steps = layerGuide(
    { id: 'recent-imagery', shown: 'Recent Imagery' },
    () => true,
    { readAltitude: () => 0 },
  );
  // The day step rings something with a box of its own: the days with no
  // day pinned, another day's tile with one.
  const drawn = (element) => {
    if (getComputedStyle(element).display === 'contents') return false;
    for (let node = element; node; node = node.parentElement)
      if (getComputedStyle(node).display === 'none') return false;
    return true;
  };
  const dayTarget = () => steps.at(-1).targets()[0];
  assert.equal(layer.getSnapshot().pins.a.key, null);
  assert.ok(dayTarget().closest('.view-context__imagery'));
  assert.ok(drawn(dayTarget()), 'the days');
  const shown = layer.getSnapshot().candidates.find((day) => day.drapable);
  layer.setAssignment('a', shown.key);
  await nextTick();
  assert.equal($('#ri-slot-a').dataset.state, 'pinned');
  assert.notEqual(dayTarget().closest('.ri-card').dataset.key, shown.key);
  assert.ok(drawn(dayTarget()), 'another day');
});

test('Recent Imagery consumes Escape only while its box tool or preview is active', async (t) => {
  const { $, cards } = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  const { layer, tool, readout } = await recentImageryInContext(t);
  showContextList('recent-imagery');
  contextSearchOpen.value = true;
  await nextTick();
  const root = readout.root;
  // A day's row, where the keyboard is in the list.
  const strip = root.querySelector('.ri-card-open');
  assert.ok(root.closest('#global-context-panel'), 'the readout is in Context');
  // Previewing a day (the first day shows at once): Esc from elsewhere in
  // the readout clears the preview and nothing else.
  assert.ok(layer.getSnapshot().preview.key, 'a day is previewed');
  assert.equal(root.hasAttribute('data-owns-escape'), true);
  assert.equal(escKey(root.querySelector('#ri-opacity')), true);
  assert.equal(layer.getSnapshot().preview.key, null, 'the preview is cleared');
  assert.equal(contextSearchOpen.value, true, 'the search stays open');
  assert.equal(cards.card?.identity.id, 'test01', 'the pick stays');
  await nextTick();
  assert.equal(
    root.hasAttribute('data-owns-escape'),
    false,
    'idle, Esc is not its own',
  );
  // Drawing a box: Esc on a day’s row cancels the tool and nothing else.
  tool.start();
  await nextTick();
  assert.equal(root.hasAttribute('data-owns-escape'), true);
  assert.equal(escKey(strip), true);
  assert.equal(tool.isActive(), false, 'the box tool is cancelled');
  assert.equal(contextSearchOpen.value, true, 'the search stays open');
  // The list has no search field. Once idle, it leaves Escape to the outer panel.
  assert.equal($('.context-search__input'), null);
  await nextTick();
  assert.equal(root.hasAttribute('data-owns-escape'), false);
  strip.focus();
  let blurred = 0;
  strip.addEventListener('blur', () => blurred++);
  assert.equal(escKey(strip), false);
  assert.equal(
    contextSearchOpen.value,
    true,
    'the hidden Inspect search is preserved',
  );
  assert.equal(blurred, 0, 'the row keeps focus');
  assert.equal(
    cards.card?.identity.id,
    'test01',
    'the pick, out of view on Lists, stays',
  );
});

test('Esc while typing a camera calibration value cancels the edit and keeps the card', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
      },
    },
  ]);
  const cctv = useCctvStore(pinia);
  cctv.publish(
    presentCctvPanel({ enabled: true, activeCameraId: 'cam1' }, true),
  );
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  $('#context-tab-camera').click();
  await nextTick();
  await nextTick();
  const finished = [];
  cctv.setCalEdit({
    field: 'heading',
    label: 'HDG ',
    ariaLabel: 'Heading',
    step: '1',
    value: '90',
    finish: (commit) => finished.push(commit),
  });
  await nextTick();
  const input = $('#context-tab-panel .cctv-cal-input');
  assert.ok(input, 'the value is being typed in the Camera settings tab');
  await nextMillisecond();
  escKey(input);
  assert.deepEqual(finished, [false], 'the edit is cancelled');
  assert.equal(cards.card?.identity.id, 'cam1', 'the camera card stays');
  // The card is out of view on Camera settings, so Esc there leaves it; on
  // Inspect it clears the pick.
  assert.equal(escKey($('#context-tab-camera')), false);
  assert.equal(cards.card?.identity.id, 'cam1');
  $('#context-tab-inspect').click();
  await nextTick();
  assert.equal(escKey($('#context-tab-inspect')), true);
  assert.equal(cards.card, null);
});

test('clearing the pick from inside its card keeps focus in Context', async (t) => {
  const { $, cards } = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  const button = $('.entity-card__action--pin');
  button.focus();
  escKey(button);
  await nextTick();
  assert.equal(cards.card, null);
  assert.equal(
    document.activeElement,
    $('#global-context-panel .cyber-panel-body'),
    'focus moves to the panel body, ahead of the card leaving',
  );
});

/**
 * A Radio layer module double: two stations near Austin, one far away. It
 * plays as the layer does: playStation works with the layer off, pause
 * keeps the station, stop lets it go, and turning off (`turnOff`, as Clear
 * all or Radio off do) keeps only a stream the player asked to keep.
 */
function radioLayer({ playing = null } = {}) {
  const stations = [
    {
      id: 'kut',
      name: 'KUT 90.5',
      lat: 30.28,
      lon: -97.74,
      tags: ['news'],
      state: 'Texas',
      country: 'US',
    },
    { id: 'kutx', name: 'KUTX 98.9', lat: 30.3, lon: -97.7, tags: ['music'] },
    { id: 'far', name: 'FAR FM', lat: 40.7, lon: -74, tags: ['talk'] },
  ];
  const listeners = new Set();
  const calls = [];
  let keep = null;
  const derive = (next) => ({
    ...next,
    playingStation:
      stations.find((station) => station.id === next.playingStationId) || null,
    filteredCount: next.filteredCount ?? stations.length,
  });
  let state = derive({
    enabled: true,
    filter: 'all',
    categories: [
      { id: 'all', label: 'All' },
      { id: 'news', label: 'News' },
    ],
    presentationActive: true,
    acceptedCatalogGeneration: 1,
    selected: stations[0],
    audioState: playing ? 'playing' : 'stopped',
    playingStationId: playing,
    volume: 0.8,
  });
  const radio = {
    calls,
    stations,
    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
    emit(patch) {
      state = derive({ ...state, ...patch });
      for (const listener of listeners) listener(state);
    },
    state: () => state,
    getUIState: () => state,
    getRadioAcceptedCatalogSnapshot: () => ({ stations }),
    filterRadioStations: (all) => all,
    selectStation(id, options) {
      calls.push(['select', id, options?.autoplay ?? false]);
      const station = stations.find((each) => each.id === id);
      if (!station) return false;
      radio.emit(
        options?.autoplay
          ? { selected: station, audioState: 'loading', playingStationId: id }
          : { selected: station },
      );
      return true;
    },
    playStation(id) {
      calls.push(['play', id]);
      const station = stations.find((each) => each.id === id);
      if (!station) return false;
      radio.emit({
        selected: station,
        audioState: 'loading',
        playingStationId: id,
      });
      return true;
    },
    pause() {
      calls.push(['pause']);
      radio.emit({ audioState: 'paused' });
      return true;
    },
    togglePlayback: () => calls.push(['toggle']),
    stopPlayback() {
      calls.push(['stop']);
      radio.emit({ audioState: 'stopped', playingStationId: null });
    },
    cycleStation(direction, { stationIds, autoplay }) {
      calls.push(['cycle', direction, stationIds, autoplay]);
      return true;
    },
    stepStationWhileOff(direction) {
      calls.push(['step', direction]);
      return true;
    },
    keepStreamWhenOff: (predicate) => (keep = predicate),
    /** Radio turning off as the layer does: a kept stream plays on. */
    turnOff() {
      const kept =
        state.playingStationId && keep?.(state.playingStationId) === true;
      radio.emit({
        enabled: false,
        presentationActive: false,
        ...(kept ? {} : { audioState: 'stopped', playingStationId: null }),
      });
    },
  };
  return radio;
}

test('Radio on: its loaded stations show in one shared list card with the tuner; only the selected one can be pinned', async (t) => {
  const radio = radioLayer();
  const { $, cards, pinia, close } = fixture(t, [
    { id: 'radio', name: 'Radio', enabled: true, records: [] },
  ]);
  const dm = cards.layerModule;
  cards.layerModule = (id) => (id === 'radio' ? radio : dm(id));
  cards.setView(localView());
  await nextTick();
  await turn();
  await nextTick();
  const list = $('[data-list-card=radio]');
  const rows = [...list.querySelectorAll('[data-list-key]')];
  assert.deepEqual(
    rows.map((row) => row.dataset.listKey),
    ['kut', 'kutx', 'far'],
  );
  assert.match(rows[0].textContent, /KUT 90\.5/);
  assert.equal(
    document.querySelectorAll('.radio-stations .entity-card__action--pin')
      .length,
    1,
    'one Pin, on the selected station',
  );
  assert.ok(
    list.querySelector('#radio-fold-slot #radio-panel'),
    'the fold is in the shared card',
  );
  assert.ok(
    rows.at(-1).compareDocumentPosition($('#radio-panel')) &
      Node.DOCUMENT_POSITION_FOLLOWING,
    'the tuner follows the station rows',
  );
  rows[1].focus();
  rows[1].click();
  assert.deepEqual(
    radio.calls.at(-1),
    ['select', 'kutx', true],
    'a row plays its station',
  );
  await nextTick();
  assert.equal(document.activeElement, rows[1]);
  assert.equal(
    rows[1].querySelector('[aria-current]')?.getAttribute('aria-current'),
    'true',
  );
  $('.radio-stations .entity-card__action--pin').click();
  await nextTick();
  const pinned = usePinnedStore(pinia);
  t.after(() => pinned.unpin('radio:kutx'));
  assert.deepEqual(
    pinned.pins.map((pin) => [pin.key, pin.kind]),
    [['radio:kutx', 'station']],
  );
  // Closing Context takes the list away; the fold goes back to its home.
  close();
  await nextTick();
  await nextTick();
  assert.ok(
    $('.radio-fold-home > #radio-panel'),
    'the fold is back in the page',
  );
});

async function radioWithStations(t, count) {
  resetListCardMemory();
  t.after(resetListCardMemory);
  const radio = radioLayer();
  for (let i = radio.stations.length; i < count; i++)
    radio.stations.push({
      id: `near${i}`,
      name: `Near ${i}`,
      lat: 30.27 + i * 0.01,
      lon: -97.74,
      tags: ['music'],
    });
  const fixed = fixture(t, [
    { id: 'radio', name: 'Radio', enabled: true, records: [] },
  ]);
  const dm = fixed.cards.layerModule;
  fixed.cards.layerModule = (id) => (id === 'radio' ? radio : dm(id));
  fixed.cards.setView(localView());
  await nextTick();
  await turn();
  await nextTick();
  return { ...fixed, radio };
}

test('Radio pages the full catalog at each zoom and preserves the focused row when the view moves', async (t) => {
  const { $, cards, radio } = await radioWithStations(t, 12);
  const list = $('[data-list-card=radio]');
  const rows = () => [...list.querySelectorAll('[data-list-key]')];
  const keys = () => rows().map((row) => row.dataset.listKey);
  const range = () => list.querySelector('[data-list-range]').textContent;
  assert.deepEqual(keys(), ['kut', 'kutx', 'far', 'near3', 'near4']);
  assert.match(list.querySelector('h4').textContent, /12/);
  assert.equal(range(), '1–5 of 12');
  rows()[2].focus();
  for (const heightM of [120_000, 20_000_000, 5_000]) {
    cards.setView({ ...localView(), heightM, center: { lat: -28, lon: 135 } });
    await nextTick();
    assert.deepEqual(keys(), ['kut', 'kutx', 'far', 'near3', 'near4']);
    assert.equal(document.activeElement, rows()[2]);
  }
  assert.equal($('.radio-stations__widen'), null);
  const next = list.querySelector('[data-list-next]');
  next.focus();
  next.click();
  await nextTick();
  assert.equal(document.activeElement, next);
  assert.deepEqual(keys(), ['near5', 'near6', 'near7', 'near8', 'near9']);
  assert.equal(range(), '6–10 of 12');
  next.click();
  await nextTick();
  assert.deepEqual(keys(), ['near10', 'near11']);
  assert.equal(cards.inspectorLists.radio.count, 12);
  assert.deepEqual(
    cards.inspectorLists.radio.items,
    keys().map((id) => ({ id })),
  );
  assert.equal(range(), '11–12 of 12');
  assert.equal(next.getAttribute('aria-disabled'), 'true');
  assert.equal(radio.calls.length, 0);
});

test('Radio Context search resets paging and matches distant stations by metadata', async (t) => {
  const { $, radio } = await radioWithStations(t, 12);
  const list = $('[data-list-card=radio]');
  const rows = () => [...list.querySelectorAll('[data-list-key]')];
  list.querySelector('[data-list-next]').click();
  await nextTick();
  radio.stations[2].country = 'United States';
  const previousText = contextSearchText.value;
  t.after(() => {
    contextSearchText.value = previousText;
  });
  contextSearchOpen.value = true;
  contextSearchText.value = 'United States';
  await nextTick();
  assert.deepEqual(
    rows().map((row) => row.dataset.listKey),
    ['far'],
  );
  assert.equal(list.querySelector('[data-list-range]').textContent, '1–1 of 1');
  rows()[0].click();
  assert.deepEqual(radio.calls.at(-1), ['select', 'far', true]);
});

test('Radio keeps its tuner in place while the directory loads, fails, then delivers degraded stations', async (t) => {
  const { $, radio } = await radioWithStations(t, 3);
  let loaded = [];
  radio.getLoadedRadioStations = () => loaded;
  radio.getRadioAcceptedCatalogSnapshot = () => ({ stations: [] });
  radio.emit({ acceptedCatalogGeneration: null });
  await nextTick();
  const card = $('[data-list-card=radio]');
  const fold = card.querySelector('#radio-panel');
  assert.ok(fold);
  assert.ok(card.querySelector('.view-context__dot--loading'));
  assert.doesNotMatch(card.textContent, /0 results/);
  radio.emit({ error: 'Radio directory unavailable' });
  await nextTick();
  assert.ok(card.querySelector('.view-context__dot--unavailable'));
  loaded = radio.stations;
  radio.emit({ degraded: true, error: null });
  await nextTick();
  assert.equal(card.querySelectorAll('[data-list-key]').length, 3);
  assert.ok(card.querySelector('.view-context__dot--degraded'));
  assert.equal(card.querySelector('#radio-panel'), fold);
});

/** Context open on the station list near Austin, Radio on (`playing`: a station heard). */
async function radioOnWithList(t, { playing = 'kut' } = {}) {
  const radio = radioLayer({ playing });
  const fixed = fixture(t, [
    { id: 'radio', name: 'Radio', enabled: true, records: [] },
  ]);
  const dm = fixed.cards.layerModule;
  fixed.cards.layerModule = (id) => (id === 'radio' ? radio : dm(id));
  fixed.cards.setView(localView());
  await nextTick();
  await turn();
  await nextTick();
  const pinned = usePinnedStore(fixed.pinia);
  t.after(() => pinned.unpin('radio:kut'));
  return { ...fixed, radio, pinned };
}

// A station's name is third-party text: Fly to goes to the station's own
// coordinates and never looks its name up as a place.
test("Radio's Fly to flies to the station's coordinates, not to a place named like it", async (t) => {
  const { $, radio, pinia } = await radioOnWithList(t);
  const calls = [];
  useOmnibarStore(pinia).connectRunner(async (name, args) => {
    calls.push([name, args]);
    return { ok: true };
  });
  t.after(() => useOmnibarStore(pinia).connectRunner(null));
  for (const name of ['JFK', 'Austin']) {
    const station = { ...radio.stations[0], name };
    radio.emit({ selected: station });
    await nextTick();
    [...document.querySelectorAll('.radio-stations button')]
      .find((button) => /Fly to/.test(button.textContent))
      .click();
    assert.deepEqual(
      calls.at(-1),
      ['fly_to_location', { latitude: station.lat, longitude: station.lon }],
      name,
    );
  }
  assert.ok(
    $('.radio-stations .nearby-lists__layer ul'),
    'the station list stays',
  );
});

const MINI_CONTROLS = [
  '.radio-mini__pin',
  '[aria-label="Previous filtered station"]',
  '.radio-mini__play',
  '[aria-label="Next filtered station"]',
  '.radio-mini__close',
  '.radio-volume__mute',
];
const miniControls = ($) =>
  MINI_CONTROLS.map((selector) => Boolean($(`.radio-mini ${selector}`)));

test('Radio on with the station list open: an unpinned station playing is in the mini player, live, with every control', async (t) => {
  const { $ } = await radioOnWithList(t);
  assert.ok($('.radio-stations .nearby-lists__layer ul'), 'the list is open');
  assert.match($('.radio-mini').textContent, /KUT 90\.5/);
  assert.equal($('.radio-mini .feed-dot').dataset.state, 'live');
  assert.deepEqual(
    miniControls($),
    MINI_CONTROLS.map(() => true),
  );
});

// Radio on, Context open as a panel on its station list, nothing selected:
// playing the nearest station brings the mini player at once, loading, with
// the list still in view, and it stays while the stream loads and plays.
test('Radio’s header folds the list without interrupting its stream', async (t) => {
  const { $, radio } = await radioOnWithList(t);
  const toggle = () => $('[data-list-card="radio"] .layer-card__toggle');
  assert.equal(toggle()?.getAttribute('aria-expanded'), 'true');
  const calls = radio.calls.slice();
  toggle().click();
  await nextTick();
  assert.equal(toggle().getAttribute('aria-expanded'), 'false');
  assert.match($('[data-list-card="radio"] h4 strong').textContent, /3/);
  assert.equal($('.radio-stations [data-list-key]'), null);
  assert.equal($('.radio-stations__now'), null);
  assert.equal($('.radio-stations__privacy'), null);
  assert.equal($('#radio-fold-slot'), null);
  assert.equal($('.radio-mini .feed-dot').dataset.state, 'live');
  assert.deepEqual(radio.calls, calls);

  contextSearchOpen.value = true;
  contextSearchText.value = 'KUT';
  await nextTick();
  assert.ok($('.radio-stations [data-list-key="kut"]'));
  closeContextSearch();
  await nextTick();
  assert.equal(toggle().getAttribute('aria-expanded'), 'false');

  toggle().click();
  await nextTick();
  assert.ok($('#radio-fold-slot'));
  assert.ok($('.radio-stations [data-list-key="kut"]'));
  assert.equal(radio.state().playingStationId, 'kut');
});

test('Radio on, nothing selected: playing a station from the open list shows the mini player at once, loading, then live', async (t) => {
  const { $, radio } = await radioOnWithList(t, { playing: null });
  radio.emit({ selected: null, audioState: 'stopped', playingStationId: null });
  await nextTick();
  assert.ok($('.radio-stations .nearby-lists__layer ul'), 'the list is open');
  assert.equal($('.radio-mini'), null, 'nothing selected, nothing to show');
  document.querySelector('.radio-stations button[data-list-key]').click();
  await nextTick();
  assert.ok(
    $('.radio-stations .nearby-lists__layer ul'),
    'the list stays in view',
  );
  assert.ok($('.radio-mini'), 'shown as the station starts');
  assert.equal(
    $('.radio-mini .feed-dot').dataset.state,
    'loading',
    'not live while it loads',
  );
  assert.equal(
    $('.radio-mini .feed-dot').getAttribute('aria-label'),
    'Loading',
  );
  radio.emit({ audioState: 'playing' });
  await nextTick();
  assert.equal(
    $('.radio-mini .feed-dot').dataset.state,
    'live',
    'still shown, playing',
  );
  assert.deepEqual(
    miniControls($),
    MINI_CONTROLS.map(() => true),
  );
});

test('a station selected and paused or loading keeps the mini player with Radio on', async (t) => {
  const { $, radio } = await radioOnWithList(t, { playing: null });
  assert.match(
    $('.radio-mini').textContent,
    /KUT 90\.5/,
    'selected, not yet playing',
  );
  assert.equal($('.radio-mini .feed-dot'), null);
  radio.emit({ audioState: 'loading', playingStationId: 'kut' });
  await nextTick();
  assert.equal(
    $('.radio-mini .feed-dot').dataset.state,
    'loading',
    'loading is not live',
  );
  assert.equal(
    $('.radio-mini .feed-dot').getAttribute('aria-label'),
    'Loading',
  );
  radio.emit({ audioState: 'buffering' });
  await nextTick();
  assert.equal(
    $('.radio-mini .feed-dot').dataset.state,
    'loading',
    'nor is buffering',
  );
  radio.emit({ audioState: 'playing' });
  await nextTick();
  assert.equal($('.radio-mini .feed-dot').dataset.state, 'live');
  assert.equal($('.radio-mini .feed-dot').getAttribute('aria-label'), 'Live');
  radio.emit({ audioState: 'paused' });
  await nextTick();
  assert.equal($('.radio-mini .feed-dot').dataset.state, 'paused');
  assert.deepEqual(
    miniControls($),
    MINI_CONTROLS.map(() => true),
    'every control, whatever the state',
  );
});

test('Now playing and the mini player read one playback state, both ways', async (t) => {
  const { $, radio } = await radioOnWithList(t);
  const nowState = () => $('.radio-stations__state').textContent;
  const nowButton = () => $('.radio-stations__actions button').textContent;
  assert.match(nowState(), /Playing/);
  assert.match(nowButton(), /Pause/);
  assert.equal(
    $('.radio-mini__play').getAttribute('aria-label'),
    'Pause KUT 90.5',
  );
  // Pausing in the mini player.
  $('.radio-mini__play').click();
  await nextTick();
  assert.deepEqual(radio.calls.at(-1), ['pause']);
  assert.match(nowState(), /Paused/);
  assert.match(nowButton(), /Play/);
  assert.equal($('.radio-mini .feed-dot').dataset.state, 'paused');
  // Playing from Now playing.
  $('.radio-stations__actions button').click();
  await nextTick();
  assert.deepEqual(radio.calls.at(-1), ['play', 'kut']);
  assert.match(nowState(), /Loading/);
  assert.equal(
    $('.radio-mini .feed-dot').dataset.state,
    'loading',
    'Loading, as Now playing says',
  );
  assert.equal(
    $('.radio-mini__play').getAttribute('aria-label'),
    'Pause KUT 90.5',
  );
  // Pausing from Now playing; the mini player follows.
  radio.emit({ audioState: 'playing' });
  await nextTick();
  $('.radio-stations__actions button').click();
  await nextTick();
  assert.equal(
    $('.radio-mini__play').getAttribute('aria-label'),
    'Play KUT 90.5',
  );
  // Another station heard while KUT stays selected: neither says KUT plays.
  radio.emit({ audioState: 'playing', playingStationId: 'kutx' });
  await nextTick();
  assert.match(nowState(), /Ready/);
  assert.match(
    $('.radio-mini').textContent,
    /KUTX 98\.9/,
    'the player holds the station heard',
  );
});

test('the mini player steps only through matching stations while the Radio list shows', async (t) => {
  const { $, radio } = await radioOnWithList(t);
  contextSearchOpen.value = true;
  contextSearchText.value = '90.5';
  await nextTick();
  const previous = $('.radio-mini [aria-label="Previous filtered station"]');
  const next = $('.radio-mini [aria-label="Next filtered station"]');
  const transport = previous.closest('[role="group"]');
  assert.equal(next.closest('[role="group"]'), transport);
  const privacy = document.getElementById(
    transport.getAttribute('aria-describedby'),
  );
  assert.match(privacy.textContent, /broadcasters.*IP address/);
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, true);
  contextSearchText.value = 'KUT';
  await nextTick();
  next.click();
  assert.deepEqual(radio.calls.at(-1), ['cycle', 1, ['kut', 'kutx'], true]);
});

test('the mini player’s Pin toggles, and unpinning never stops the station', async (t) => {
  const { $, radio, pinned, pinia } = await radioOnWithList(t);
  const display = useDisplayStore(pinia);
  display.publishPhoneShell({ enabled: true, sheet: null });
  const chrome = usePanelChromeStore(pinia);
  const owner = chrome.connect({
    reveal(id) {
      if (id === 'global-context-panel')
        display.publishPhoneShell({ enabled: true, sheet: 'context' });
    },
  });
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  t.after(() => chrome.detach(owner));
  await nextTick();
  const pin = () => $('.radio-mini__pin');
  assert.equal(pin().getAttribute('aria-pressed'), 'false');
  assert.equal(
    pin().getAttribute('aria-label'),
    'Pin KUT 90.5 to the Pinned tab',
  );
  assert.equal(pin().title, pin().getAttribute('aria-label'));
  pin().click();
  await nextTick();
  assert.equal(pinned.isPinned('radio:kut'), true);
  assert.equal(display.phoneShell.sheet, 'context');
  assert.ok($('.pinned-grid [data-pin-key="radio:kut"]'));
  assert.equal(pin().getAttribute('aria-pressed'), 'true');
  assert.equal(pin().disabled, false, 'still a button');
  assert.equal(pin().getAttribute('aria-label'), 'Unpin KUT 90.5');
  assert.equal(pin().title, pin().getAttribute('aria-label'));
  const before = radio.calls.length;
  pin().click();
  await nextTick();
  assert.equal(pinned.isPinned('radio:kut'), false);
  assert.deepEqual(radio.calls.slice(before), [], 'no stop or pause');
  assert.equal(radio.state().audioState, 'playing');
  assert.equal(
    $('.radio-mini .feed-dot').dataset.state,
    'live',
    'the player stays',
  );
  // Pinned during this playback, it stays kept through Radio off.
  radio.turnOff();
  await settle();
  assert.equal(radio.state().audioState, 'playing');
  assert.equal($('.radio-mini .feed-dot').dataset.state, 'live');
});

test('a station never pinned while it played stops with Radio off, and the player goes', async (t) => {
  const { $, radio } = await radioOnWithList(t);
  radio.turnOff();
  await settle();
  assert.equal(radio.state().audioState, 'stopped');
  assert.equal($('.radio-mini'), null);
});

test('Close stops the station heard and puts the player away, pinned or not', async (t) => {
  const { $, radio, pinned } = await radioOnWithList(t);
  $('.radio-mini__close').click();
  await nextTick();
  assert.deepEqual(radio.calls.at(-1), ['stop']);
  assert.equal($('.radio-mini'), null);
  // Pinned: Close still stops it.
  radio.playStation('kut');
  pinned.pin({
    key: 'radio:kut',
    kind: 'station',
    title: 'KUT 90.5',
    icon: 'radio',
    identity: { layerId: 'radio', id: 'kut' },
  });
  await nextTick();
  assert.ok($('.radio-mini'), 'back as the station plays again');
  $('.radio-mini__close').click();
  await nextTick();
  assert.deepEqual(radio.calls.at(-1), ['stop']);
  assert.equal($('.radio-mini'), null);
  assert.equal(radio.state().playingStationId, null);
});

test('Close from the keyboard hands focus to Context, which stays', async (t) => {
  const { $ } = await radioOnWithList(t);
  const close = $('.radio-mini__close');
  close.focus();
  close.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  await nextTick();
  await nextTick();
  assert.equal($('.radio-mini'), null);
  assert.ok(
    document.activeElement?.closest('#global-context-panel'),
    `focus is in Context, not on ${document.activeElement?.tagName}`,
  );
});

test('Clean View over an expanded Inspect card is exported as hidden', async (t) => {
  const { $, cards } = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])]);
  t.after(() => document.body.classList.remove('ui-clean-view'));
  cards.setView(localView());
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  assert.ok($('#entity-card'));
  document.body.classList.add('ui-clean-view');
  await turn();
  await nextTick();
  let hazardCalls = 0;
  const panel = await readPanelContext(cards, {
    ...panelReadOptions(),
    hazards: async () => {
      hazardCalls++;
      return { rows: [], failed: [] };
    },
  });
  assert.equal(hazardCalls, 0);
  assert.equal(panel.shows, 'hidden', 'covered rail exported as visible');
});

test('the Cockpit over an expanded Inspect card is exported as hidden', async (t) => {
  const { cards, pinia } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  cards.setView(localView());
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  const cockpit = useCockpitStore(pinia);
  cockpit.publishPresence({ active: true });
  t.after(() => cockpit.publishPresence({ active: false }));
  await nextTick();
  const panel = await readPanelContext(cards, panelReadOptions());
  assert.equal(
    panel.shows,
    'hidden',
    'Cockpit-covered rail exported as visible',
  );
});

test('keyboard Close returns to the phone tab bar when Context is covered', async (t) => {
  const { $, pinia, radio } = await radioOnWithList(t);
  const display = useDisplayStore(pinia);
  const host = document.body.appendChild(document.createElement('div'));
  const bar = createApp(PhoneTabBar).use(pinia);
  bar.mount(host);
  t.after(() => {
    bar.unmount();
    host.remove();
  });
  const tabs = [
    { sheet: 'layers', label: 'Layers', icon: 'layers' },
    { sheet: 'more', label: 'More', icon: 'more_horiz' },
  ];
  for (const sheet of ['more', null]) {
    display.publishPhoneShell({ enabled: true, sheet, tabs });
    radio.playStation('kut');
    await nextTick();
    const close = $('.radio-mini__close');
    close.focus();
    close.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    await nextTick();
    await nextTick();
    assert.equal($('.radio-mini'), null);
    assert.equal(
      document.activeElement?.dataset.mobileSheet,
      sheet ?? 'layers',
    );
    assert.equal(display.phoneShell.sheet, sheet);
  }
});

test('where nothing hovers, the mini player’s speaker is a volume disclosure and Mute is inside', async (t) => {
  const realMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = (query) => ({
    matches: query === '(hover: none)',
    media: query,
  });
  t.after(() => (globalThis.matchMedia = realMatchMedia));
  const { $ } = await radioOnWithList(t);
  const speaker = $('.radio-mini .radio-volume > .radio-volume__mute');
  assert.equal(speaker.getAttribute('aria-label'), 'Radio volume');
  assert.equal(speaker.getAttribute('aria-expanded'), 'false');
  assert.equal(speaker.hasAttribute('aria-pressed'), false);
  speaker.click();
  await nextTick();
  assert.equal(speaker.getAttribute('aria-expanded'), 'true');
  const mute = $('.radio-mini .radio-volume__slider .radio-volume__mute');
  assert.equal(mute.getAttribute('aria-label'), 'Mute radio');
  assert.equal(mute.getAttribute('aria-pressed'), 'false');
});

test('volume: Now playing, the mini player and the Tuner fold set one user volume, and mute and unmute together', async (t) => {
  const { $, radio, pinia } = await radioOnWithList(t);
  // As RadioControls answers it: the layer's params, persisted, then the
  // layer's state (the fold presents the same state).
  const persisted = [];
  const owner = useRadioStore(pinia).connect({
    setRadioVolume(percent) {
      persisted.push(percent / 100);
      radio.emit({ volume: percent / 100 });
    },
  });
  t.after(() => useRadioStore(pinia).detach(owner));
  const nowSlider = () => $('.radio-stations__volume .radio-volume__range');
  const miniSlider = () => $('.radio-mini .radio-volume__range');
  const slide = (input, value) => {
    input.value = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  assert.equal(nowSlider().getAttribute('aria-label'), 'Volume, 80%');
  assert.equal(miniSlider().getAttribute('aria-label'), 'Volume, 80%');
  slide(nowSlider(), 40);
  await nextTick();
  assert.equal(miniSlider().value, '40', 'the mini player follows Now playing');
  assert.equal(miniSlider().getAttribute('aria-label'), 'Volume, 40%');
  slide(miniSlider(), 65);
  await nextTick();
  assert.equal(nowSlider().value, '65', 'Now playing follows the mini player');
  // The fold's slider is the same action.
  slide($('#radio-volume'), 30);
  await nextTick();
  assert.equal(nowSlider().value, '30');
  assert.equal(miniSlider().value, '30');
  assert.deepEqual(persisted, [0.4, 0.65, 0.3]);
  // Mute in the mini player mutes both; unmute in Now playing brings 30 back.
  const miniMute = $('.radio-mini .radio-volume__mute');
  assert.equal(miniMute.getAttribute('aria-label'), 'Mute radio');
  miniMute.click();
  await nextTick();
  const nowMute = $('.radio-stations__volume .radio-volume__mute');
  assert.equal(nowMute.getAttribute('aria-pressed'), 'true');
  assert.equal(nowMute.getAttribute('aria-label'), 'Unmute radio');
  assert.equal(nowSlider().value, '0');
  nowMute.click();
  await nextTick();
  assert.equal(miniSlider().value, '30');
  assert.equal(
    $('.radio-mini .radio-volume__mute').getAttribute('aria-pressed'),
    'false',
  );
  assert.deepEqual(persisted, [0.4, 0.65, 0.3, 0, 0.3]);
  // Voice ducking lowers what is heard, never the volume shown.
  radio.emit({ voiceDucked: true, effectiveVolume: 0 });
  await nextTick();
  assert.equal(nowSlider().value, '30');
  assert.equal(miniSlider().value, '30');
  assert.equal(
    $('.radio-mini .radio-volume__mute').getAttribute('aria-pressed'),
    'false',
  );
});

test('volume: unmute after sliding down to zero brings back the level the slide started from', async (t) => {
  const { $, radio, pinia } = await radioOnWithList(t);
  const owner = useRadioStore(pinia).connect({
    setRadioVolume(percent) {
      radio.emit({ volume: percent / 100 });
    },
  });
  t.after(() => useRadioStore(pinia).detach(owner));
  const nowSlider = () => $('.radio-stations__volume .radio-volume__range');
  const slide = (input, value) => {
    input.value = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const slider = nowSlider();
  slider.focus();
  for (const value of [60, 40, 20, 3, 1, 0]) {
    slide(slider, value);
    await nextTick();
  }
  slider.blur();
  $('.radio-stations__volume .radio-volume__mute').click();
  await nextTick();
  assert.equal(nowSlider().value, '80', 'the level before the slide');
  // A slide elsewhere (the Tuner fold) ending on a level too low to hear
  // brings back half volume.
  for (const value of [1, 0]) {
    slide($('#radio-volume'), value);
    await nextTick();
  }
  $('.radio-stations__volume .radio-volume__mute').click();
  await nextTick();
  assert.equal(nowSlider().value, '50');
});

// Expanded to the full-height column, Context covers the corner: the same
// mini player moves to the column's foot, inside Context, the station
// playing on, and goes back to the corner as it was when Context shrinks.
const expandButton = () =>
  document.querySelector(
    '#global-context-panel .context-dock-btn[aria-label$="full-height column"], #global-context-panel .context-dock-btn[aria-label^="Shrink Context"]',
  );
test('expanding Context moves the mini player to the column’s foot without stopping the station; shrinking takes it back', async (t) => {
  const { $, radio } = await radioOnWithList(t);
  const mini = $('.radio-mini');
  assert.ok(
    mini.closest('.context-corner'),
    'in the corner while a station plays',
  );
  expandButton().click();
  await nextTick();
  assert.equal(expandButton().getAttribute('aria-pressed'), 'true', 'expanded');
  assert.equal(
    document.querySelectorAll('.radio-mini').length,
    1,
    'one player, never two',
  );
  assert.equal($('.radio-mini'), mini, 'the same player, moved');
  assert.ok(
    mini.closest('#global-context-panel #context-mini-foot'),
    'at the foot of the column',
  );
  assert.equal(mini.closest('.context-corner'), null, 'not in the corner');
  assert.equal($('#context-mini-foot').style.display, '', 'its foot shows');
  assert.equal(radio.state().audioState, 'playing', 'the station plays on');
  assert.equal(
    radio.calls.some(([name]) => /stop|pause/i.test(name)),
    false,
    'nothing stopped it',
  );
  expandButton().click();
  await nextTick();
  assert.equal(document.querySelectorAll('.radio-mini').length, 1);
  assert.equal($('.radio-mini'), mini, 'still the same player');
  assert.ok(
    mini.closest('.context-corner'),
    'back in the corner once Context shrinks',
  );
  assert.equal(
    $('#context-mini-foot').style.display,
    'none',
    'the foot is put away',
  );
  assert.equal(mini.dataset.state, 'live', 'still live');
});

test('while expanded the mini player at the column’s foot controls playback', async (t) => {
  const { $, radio } = await radioOnWithList(t);
  expandButton().click();
  await nextTick();
  const foot = () => $('#context-mini-foot .radio-mini');
  assert.ok(foot(), 'in the column');
  assert.deepEqual(
    MINI_CONTROLS.map((selector) => Boolean(foot().querySelector(selector))),
    MINI_CONTROLS.map(() => true),
    'every control there',
  );
  foot().querySelector('.radio-mini__play').click();
  await nextTick();
  assert.ok(
    radio.calls.some(([name]) => /pause|toggle/.test(name)),
    'Pause reached the station',
  );
  assert.equal(radio.state().audioState, 'paused');
  assert.equal(foot().dataset.state, 'paused');
  foot().querySelector('.radio-mini__play').click();
  await nextTick();
  assert.ok(
    radio.calls.some(([name, id]) => name === 'play' && id === 'kut'),
    'and Play starts it again',
  );
  assert.equal(foot().dataset.state, 'loading');
  foot().querySelector('[aria-label="Next filtered station"]').click();
  await nextTick();
  foot().querySelector('.radio-mini__close').click();
  await nextTick();
  assert.equal(
    $('.radio-mini'),
    null,
    'Close takes it away from the column too',
  );
  expandButton().click();
  await nextTick();
});

// Radio's source is chosen on its Data Layers row; Context shows only that
// source, with no switch or tabs of its own.
test('Context shows only the Radio source chosen on its row: the stations, or the local receiver', async (t) => {
  const { $, radio } = await radioOnWithList(t, { playing: null });
  assert.ok(
    $('.radio-stations .nearby-lists__layer ul'),
    'the internet stations',
  );
  assert.equal($('.local-receiver'), null);
  radio.emit({
    enabled: false,
    source: 'local',
    localReceiver: true,
    selected: null,
    audioState: 'stopped',
    playingStationId: null,
  });
  await nextTick();
  assert.equal(
    $('.radio-stations .nearby-lists__layer ul'),
    null,
    'no station list',
  );
  assert.equal(
    $('.radio-stations:not(.local-receiver)'),
    null,
    'no Now playing for a station',
  );
  const local = $('.local-receiver');
  assert.ok(local, 'the local receiver instead');
  assert.match(local.textContent, /LOCAL SDR/);
  assert.match(local.textContent, /CONNECT/);
  assert.equal(
    document.querySelectorAll(
      '#global-context-panel [data-chip-id^="radio-source"], #global-context-panel [role="tab"][id*="radio"]',
    ).length,
    0,
    'no switch or tabs in Context',
  );
  assert.equal(
    $('#global-context-panel #sdr-radio-card'),
    null,
    'the full card stays on the row',
  );
  radio.emit({ enabled: true, source: 'internet', localReceiver: false });
  await nextTick();
  assert.ok($('.radio-stations .nearby-lists__layer ul'), 'the stations again');
  assert.equal($('.local-receiver'), null);
});

// On a phone the corner sits above the voice bar. The World Timeline lifts
// the bar without resizing it; the class it puts on <html> says so.
test('on a phone the corner follows the voice bar when the World Timeline lifts it', async (t) => {
  const { $ } = await radioOnWithList(t);
  const corner = $('.context-corner');
  assert.ok(
    corner.querySelector('.radio-mini'),
    'something stands in the corner',
  );
  const bar = document.createElement('div');
  bar.id = 'command-dock';
  let barTop = 698;
  bar.getBoundingClientRect = () => ({
    top: barTop,
    bottom: barTop + 56,
    height: 56,
    left: 0,
    right: 390,
    width: 390,
  });
  document.body.append(bar);
  document.body.classList.add('mobile-shell');
  t.after(() => {
    bar.remove();
    document.body.classList.remove('mobile-shell');
    document.documentElement.classList.remove('has-world-timeline');
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  globalThis.dispatchEvent(new Event('resize'));
  await settle();
  const bottom = (top) => `${Math.round(globalThis.innerHeight - top + 8)}px`;
  assert.equal(
    corner.style.getPropertyValue('--phone-dock-bottom'),
    bottom(698),
  );
  barTop = 618;
  document.documentElement.classList.add('has-world-timeline');
  await settle();
  await settle();
  assert.equal(
    corner.style.getPropertyValue('--phone-dock-bottom'),
    bottom(618),
  );
});

// Under an open Context the dock and the mini player stand at the foot of
// the column, wherever the panel above them ends, and the panel gives up
// their height: neither measures the other, so a dock arriving lays the
// column out once. Until the panel has made room they wait unseen rather
// than show over its last rows.
test('under an open Context the corner stands at the column’s foot, whatever the panel’s height, and waits unseen until the panel makes room', async (t) => {
  const { $, pinia, close, open } = await radioOnWithList(t);
  const corner = $('.context-corner');
  const stack = $('#right-context-rail');
  const panel = $('#global-context-panel');
  assert.ok(
    corner.querySelector('.radio-mini'),
    'something stands in the corner',
  );
  const FOOT = 700;
  const HEIGHT = 37;
  stack.dataset.columnBottom = String(FOOT);
  Object.defineProperty(corner, 'offsetHeight', {
    configurable: true,
    get: () => HEIGHT,
  });
  corner.getBoundingClientRect = () => {
    const bottom =
      globalThis.innerHeight - parseFloat(corner.style.bottom || '0');
    return {
      left: 1218,
      right: 1548,
      width: 330,
      top: bottom - HEIGHT,
      bottom,
      height: HEIGHT,
    };
  };
  let panelBottom = 600;
  panel.getBoundingClientRect = () => ({
    left: 1218,
    right: 1548,
    width: 330,
    top: 150,
    bottom: panelBottom,
    height: panelBottom - 150,
  });
  // A resize queues the measure on a zero-delay timer; one queued after it
  // runs once it has.
  const measure = async () => {
    globalThis.dispatchEvent(new Event('resize'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const docked = useDockedStore(pinia);
  docked.dock({
    key: 'cctv:cam1',
    kind: 'camera',
    title: 'Camera',
    identity: { layerId: 'cctv', id: 'cam1' },
  });
  t.after(() => docked.close());
  close();
  await nextTick();
  await measure();
  assert.ok(corner.querySelector('.docked-view'));
  assert.ok(corner.classList.contains('context-corner--mini-first'));
  open();
  await nextTick();
  await measure();
  assert.equal(corner.classList.contains('context-corner--mini-first'), false);
  const standing = corner.style.bottom;
  assert.equal(
    standing,
    `${globalThis.innerHeight - FOOT}px`,
    'on the column’s foot',
  );
  assert.equal(corner.style.top, 'auto');
  assert.match(
    stack.dataset.cornerReserve,
    /^\d+$/,
    'the panel gives up its height',
  );
  assert.equal(corner.classList.contains('context-corner--settling'), false);
  // The panel still running down over it (the column not yet laid out):
  // the corner stays where it is, unseen.
  panelBottom = FOOT - 10;
  await measure();
  assert.equal(
    corner.style.bottom,
    standing,
    'its place does not follow the panel',
  );
  assert.ok(
    corner.classList.contains('context-corner--settling'),
    'unseen meanwhile',
  );
  // The panel has made room: seen, still in the same place.
  panelBottom = FOOT - HEIGHT - 8;
  await measure();
  assert.equal(corner.style.bottom, standing);
  assert.equal(corner.classList.contains('context-corner--settling'), false);
});

// The mini player's slider opens in the top layer, placed from the speaker:
// above it where the window has room, else to its left, never off screen;
// it closes on Escape and on a click elsewhere.
test('the mini player’s volume slider opens over Context, above the speaker or beside it, and closes on Escape or a click elsewhere', async (t) => {
  const { $ } = await radioOnWithList(t);
  const box = $('.radio-mini .radio-volume');
  const speaker = $('.radio-mini .radio-volume__mute');
  const popup = $('.radio-mini .radio-volume__slider');
  assert.equal(popup.getAttribute('popover'), 'manual', 'a top-layer popover');
  const rect = (left, top, width, height) => () => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  popup.getBoundingClientRect = rect(0, 0, 144, 40);
  // Room above: it opens above, its right edge on the speaker's.
  speaker.getBoundingClientRect = rect(700, 700, 28, 28);
  speaker.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  await nextTick();
  assert.ok(box.classList.contains('is-open'), 'focus opens it');
  assert.equal(popup.dataset.side, 'above');
  assert.equal(popup.style.top, `${700 - 40 - 6}px`);
  assert.equal(popup.style.left, `${728 - 144}px`);
  speaker.getBoundingClientRect = rect(420, 20, 28, 28);
  globalThis.dispatchEvent(new Event('resize'));
  await nextTick();
  assert.equal(popup.dataset.side, 'left');
  assert.equal(popup.style.left, `${420 - 144 - 6}px`);
  escKey(box);
  await nextTick();
  assert.equal(box.classList.contains('is-open'), false, 'Escape closes it');
  // No room above: to the left, centred on the speaker, inside the window.
  speaker.getBoundingClientRect = rect(700, 20, 28, 28);
  speaker.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  await nextTick();
  assert.equal(popup.dataset.side, 'left');
  assert.equal(popup.style.left, `${700 - 144 - 6}px`);
  assert.equal(popup.style.top, `${20 + 14 - 20}px`, 'centred on the speaker');
  speaker.getBoundingClientRect = rect(700, 2, 28, 8);
  escKey(box);
  speaker.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  await nextTick();
  assert.equal(popup.style.top, '8px', 'kept inside the window');
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  await nextTick();
  assert.equal(
    box.classList.contains('is-open'),
    false,
    'a click elsewhere closes it',
  );
});

test('the compact Radio slider stays open on pointer exit while it has keyboard focus', async (t) => {
  const { $ } = await radioOnWithList(t);
  const box = $('.radio-mini .radio-volume');
  const slider = box.querySelector('.radio-volume__range');
  box.dispatchEvent(new MouseEvent('mouseenter'));
  await nextTick();
  slider.focus();
  assert.ok(document.activeElement === slider);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  box.dispatchEvent(new MouseEvent('mouseleave'));
  t.mock.timers.tick(201);
  await nextTick();
  assert.equal(box.classList.contains('is-open'), true);
  slider.blur();
  await nextTick();
  assert.equal(box.classList.contains('is-open'), false);
});

// Expanded, the mini player is inside Context: an Esc that closes its open
// slider is the slider's alone.
test('while expanded, Esc in the mini player’s open volume slider closes only the slider', async (t) => {
  const { $ } = await radioOnWithList(t);
  expandButton().click();
  await nextTick();
  contextSearchOpen.value = true;
  await nextTick();
  const box = $('#context-mini-foot .radio-volume');
  const speaker = box.querySelector('.radio-volume__mute');
  speaker.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  await nextTick();
  assert.ok(box.classList.contains('is-open'), 'the slider is open');
  assert.equal(box.hasAttribute('data-owns-escape'), true);
  await nextMillisecond();
  escKey(box.querySelector('.radio-volume__range'));
  await nextTick();
  assert.equal(box.classList.contains('is-open'), false, 'the slider closes');
  assert.equal(contextSearchOpen.value, true, 'the search stays open');
  assert.equal(
    box.hasAttribute('data-owns-escape'),
    false,
    'closed, Esc is Context’s again',
  );
  assert.equal(escKey(speaker), true);
  assert.equal(
    contextSearchOpen.value,
    false,
    'the next Esc closes the search',
  );
});

// The panel's own Esc (PanelChrome binds it on the way up) must not also
// collapse Context for the Esc that closed the slider.
test('while expanded, Esc in the mini player’s open volume slider leaves Context open', async (t) => {
  const { $, close } = await radioOnWithList(t);
  expandButton().click();
  await nextTick();
  const panel = $('#global-context-panel');
  let collapses = 0;
  const disclosure = bindPanelDisclosure({
    panel,
    onEscape: (event) =>
      collapsePanelOnEscape(event, {
        panel,
        onChange: (collapsed) => {
          if (collapsed) collapses += 1;
          close();
        },
      }),
  });
  t.after(() => disclosure.destroy());
  assert.equal(panel.classList.contains('collapsed'), false, 'Context is open');
  const box = $('#context-mini-foot .radio-volume');
  const speaker = box.querySelector('.radio-volume__mute');
  speaker.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  await nextTick();
  assert.ok(box.classList.contains('is-open'), 'the slider is open');
  await nextMillisecond();
  escKey(box.querySelector('.radio-volume__range'));
  await nextTick();
  assert.equal(box.classList.contains('is-open'), false, 'the slider closes');
  assert.equal(collapses, 0, 'the panel’s Esc does not run');
  assert.equal(
    panel.classList.contains('collapsed'),
    false,
    'Context stays open',
  );
  assert.equal(
    expandButton()?.getAttribute('aria-pressed'),
    'true',
    'and expanded',
  );
  // With the slider closed, the next Esc is the panel's.
  escKey(speaker);
  await nextTick();
  assert.equal(collapses, 1, 'the next Esc collapses Context');
});

test('on touch, the first tap on the mini player’s speaker opens its slider and keeps it open; the next tap closes it', async (t) => {
  const realMatch = globalThis.matchMedia;
  globalThis.matchMedia = (query) => ({
    matches: query === '(hover: none)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  });
  t.after(() => (globalThis.matchMedia = realMatch));
  const { $ } = await radioOnWithList(t);
  const box = $('.radio-mini .radio-volume');
  const speaker = $('.radio-mini .radio-volume__mute');
  // A tap: press, the focus it gives, then its click.
  speaker.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  speaker.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  speaker.click();
  await nextTick();
  assert.ok(box.classList.contains('is-open'), 'the first tap leaves it open');
  // The speaker already has focus: the next tap is a press and a click.
  speaker.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  speaker.click();
  await nextTick();
  assert.equal(
    box.classList.contains('is-open'),
    false,
    'a second tap closes it',
  );
  // Focus from the keyboard still opens it.
  speaker.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  speaker.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  await nextTick();
  assert.ok(box.classList.contains('is-open'), 'keyboard focus opens it');
});

test('a station’s category shows as a chip coloured as its marker; its tag moves to the meta line; no tags, no chip', async (t) => {
  // The layer's own classifier, labels and colours.
  const layer = createRadioLayer({
    source: {},
    services: {
      ground: {},
      picking: { unregisterPickOwner() {} },
      globe: {},
      render: { governorRequestRender() {} },
      overlays: {
        clearOverlaySource() {},
        setOverlaySourceVisible() {},
        setOverlayEntries() {},
      },
    },
  });
  t.after(() => layer.destroy());
  const radio = radioLayer({ playing: 'kutx' });
  radio.stations[1].tags = ['chiptune', 'music'];
  radio.radioStationCategoryId = layer.radioStationCategoryId;
  radio.radioCategoryColor = layer.radioCategoryColor;
  radio.emit({
    selected: radio.stations[1],
    categories: layer.buildRadioCategories(radio.stations),
  });
  const { $, cards } = fixture(t, [
    { id: 'radio', name: 'Radio', enabled: true, records: [] },
  ]);
  const dm = cards.layerModule;
  cards.layerModule = (id) => (id === 'radio' ? radio : dm(id));
  cards.setView(localView());
  await nextTick();
  await turn();
  await nextTick();
  assert.equal(
    $('.radio-stations__now-head strong').textContent,
    'KUTX 98.9',
    'the title is the name alone',
  );
  const chip = $('.radio-stations__meta .radio-category');
  assert.equal(chip.textContent, 'Music');
  assert.equal(
    chip.style.getPropertyValue('--radio-category'),
    layer.radioCategoryColor('music'),
  );
  assert.match(
    $('.radio-stations__meta-text').textContent,
    /^chiptune\b/,
    'the tag after the category',
  );
  // The distance is its own part of the line, kept whole while the details
  // before it give way with an ellipsis.
  assert.match($('.radio-stations__meta-distance').textContent, /\d\s*km$/);
  assert.equal(
    $('.radio-stations__meta-text').title,
    $('.radio-stations__meta-text').textContent,
    'the whole line on hover',
  );
  const dots = ['kut', 'kutx'].map((id) =>
    $(
      `[data-list-card=radio] [data-list-key=${id}] .radio-category-dot`,
    ).getAttribute('aria-label'),
  );
  assert.deepEqual(dots, ['News', 'Music'], 'each row says its category');
  assert.equal(
    $('.radio-mini__icon').style.color !== '',
    true,
    'the mini player’s glyph takes the colour',
  );
  // No tags: no chip, never "Other".
  radio.stations[1].tags = [];
  radio.emit({ selected: { ...radio.stations[1] } });
  await nextTick();
  assert.equal($('.radio-stations__meta .radio-category'), null);
  assert.doesNotMatch($('.radio-stations__meta').textContent, /Other/);
});

test('on a phone, Esc in Context is left to the sheet, which closes first', async (t) => {
  const { $, cards } = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  document.body.classList.add('mobile-shell');
  t.after(() => document.body.classList.remove('mobile-shell'));
  assert.equal(escKey($('.entity-card__action--pin')), false);
  assert.ok(cards.card, 'the pick stays for the sheet to close first');
});

test('on a phone, Esc in the search field closes the search', async (t) => {
  const { $ } = fixture(t, [flightsOn([])]);
  contextSearchOpen.value = true;
  await nextTick();
  document.body.classList.add('mobile-shell');
  t.after(() => document.body.classList.remove('mobile-shell'));
  await nextMillisecond();
  escKey($('.context-search__input'));
  assert.equal(contextSearchOpen.value, false);
});

const settleTicks = async () => {
  for (let i = 0; i < 4; i += 1) await nextTick();
};

test('the Lists tab going while it has focus hands focus to the tab that shows', async (t) => {
  const { $, pinia } = fixture(t, [flightsOn([])]);
  t.after(resetContextLists);
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'flights:x',
    kind: 'item',
    title: 'X',
    icon: 'flight',
    identity: { layerId: 'flights', id: 'x' },
  });
  t.after(() => pinned.unpin('flights:x'));
  setContextListPresence('weather', { count: 2 });
  showContextList('weather');
  await settleTicks();
  $('#context-tab-lists').focus();
  setContextListPresence('weather', null);
  await settleTicks();
  assert.equal($('#context-tab-lists'), null);
  assert.equal(document.activeElement?.id, `context-tab-${pinned.tab}`);
});

for (const [scenario, trigger, target] of [
  [
    'clearing a camera with Escape from the last Inspect tab',
    '#context-tab-inspect',
    '#global-context-panel [data-rail-scroller][tabindex="-1"]',
  ],
  [
    'removing the focused Camera settings tab',
    '#context-tab-camera',
    '#global-context-panel [data-rail-scroller][tabindex="-1"]',
  ],
  [
    'removing Camera settings with a focused tool',
    '#cctv-tools-slot #cctv-projection-btn',
    '#context-tab-inspect',
  ],
]) {
  test(`${scenario} keeps focus in Context`, async (t) => {
    const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
    const cams = {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
      },
    };
    const { $, cards, pinia, notifyLayers } = fixture(t, [cams]);
    useCctvStore(pinia).publish(
      presentCctvPanel({ enabled: true, activeCameraId: 'cam1' }, true),
    );
    cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
    await settleTicks();
    if (trigger.startsWith('#cctv-tools-slot')) {
      t.after(resetContextLists);
      setContextListPresence('weather', { count: 1 });
      $('#context-tab-camera').click();
      await settleTicks();
    }
    const control = $(trigger);
    control.focus();
    assert.ok(document.activeElement === control);
    if (trigger === '#context-tab-inspect') {
      assert.equal(escKey(control), true);
    } else {
      cams.enabled = false;
      notifyLayers();
    }
    await settleTicks();
    assert.equal($('#context-tab-camera'), null);
    assert.ok($(target) && document.activeElement === $(target));
  });
}

test('Undo from the keyboard focuses the pin put back, or the Pinned tab', async (t) => {
  const { $, pinia } = fixture(t, [flightsOn([])]);
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'flights:x',
    kind: 'item',
    title: 'X',
    icon: 'flight',
    identity: { layerId: 'flights', id: 'x' },
  });
  t.after(() => pinned.isPinned('flights:x') && pinned.unpin('flights:x'));
  pinned.show('pinned');
  await settleTicks();
  $('.pinned-grid__unpin').dispatchEvent(
    new MouseEvent('click', { bubbles: true, detail: 0 }),
  );
  await settleTicks();
  const undo = $('.pin-undo-notice button');
  assert.equal(document.activeElement, undo);
  undo.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  await settleTicks();
  assert.ok(pinned.isPinned('flights:x'));
  // The last unpin left Pinned for Inspect, so its tab takes focus.
  assert.equal(document.activeElement, $('#context-tab-pinned'));
  // With Pinned still showing, the tile put back takes it.
  pinned.pin({
    key: 'flights:y',
    kind: 'item',
    title: 'Y',
    icon: 'flight',
    identity: { layerId: 'flights', id: 'y' },
  });
  t.after(() => pinned.isPinned('flights:y') && pinned.unpin('flights:y'));
  pinned.show('pinned');
  await settleTicks();
  pinned.unpin('flights:x');
  await settleTicks();
  $('.pin-undo-notice button').focus();
  $('.pin-undo-notice button').dispatchEvent(
    new MouseEvent('click', { bubbles: true, detail: 0 }),
  );
  await settleTicks();
  assert.equal(
    document.activeElement?.closest('.pinned-grid__tile')?.dataset.pinKey,
    'flights:x',
  );
});

test('turning News on from Data Layers shows its list in Context', async (t) => {
  const { $, cards, pinia, notifyLayers } = fixture(t, [flightsOn([])]);
  t.after(resetContextLists);
  const chrome = usePanelChromeStore(pinia);
  const owner = chrome.connect({});
  t.after(() => chrome.detach(owner));
  chrome.publish(owner, 'global-context-panel', { collapsed: false });
  chrome.publish(owner, 'data-panel', { collapsed: false });
  await settleTicks();
  cards.allLayers();
  await settleTicks();
  notifyLayers({
    type: 'visibility',
    layerId: 'news',
    enabled: true,
    origin: 'user',
  });
  assert.equal(cards.lastDirectOn?.layerId, 'news');
  setContextListPresence('news', { count: 2 });
  await settleTicks();
  assert.equal($('#context-tab-lists').getAttribute('aria-selected'), 'true');
  assert.notEqual($('#context-lists').style.display, 'none');
  assert.notEqual($('#context-list-news').style.display, 'none');
  assert.equal(chrome.panels['data-panel'].collapsed, false);
});

test('each Lists sub-tab controls a tab panel that names it', async (t) => {
  const { $, pinia } = fixture(t, [flightsOn([])]);
  t.after(resetContextLists);
  useSpaceMissionsStore(pinia).setEnabled(true);
  setContextListPresence('weather', { count: 2 });
  setContextListPresence('news', { count: 3 });
  showContextList('weather');
  await settleTicks();
  const tabs = [
    ...document.querySelectorAll('.context-list-tabs [role="tab"]'),
  ];
  assert.deepEqual(
    tabs.map((tab) => tab.id),
    ['context-list-tab-weather', 'context-list-tab-news'],
  );
  for (const tab of tabs) {
    const pane = document.getElementById(tab.getAttribute('aria-controls'));
    assert.ok(pane, `${tab.id} controls a pane in the page`);
    assert.equal(pane.getAttribute('role'), 'tabpanel');
    assert.equal(pane.getAttribute('aria-labelledby'), tab.id);
  }
  assert.ok($('#context-lists'));
});

test('turning Radio on brings Inspect forward and keeps the pick; a station picked on the globe takes its place', async (t) => {
  const { $, cards, pinia, letGone } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'flights:x',
    kind: 'item',
    title: 'X',
    icon: 'flight',
    identity: { layerId: 'flights', id: 'x' },
  });
  t.after(() => pinned.unpin('flights:x'));
  pinned.show('pinned');
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  pinned.show('pinned');
  document.dispatchEvent(new CustomEvent('gev:radio-show-stations'));
  await nextTick();
  assert.equal(pinned.tab, 'inspect');
  assert.equal(
    cards.card?.identity.id,
    'test01',
    'the pick (and any follow) stays',
  );
  pinned.show('pinned');
  await nextTick();
  const cockpit = useCockpitStore(pinia);
  cockpit.publishPresence({ active: true });
  document.dispatchEvent(
    new CustomEvent('gev:radio-selected', { detail: { stationId: 'kut' } }),
  );
  await nextTick();
  assert.equal(
    cards.card?.identity.id,
    'test01',
    'Cockpit retains its passenger flight',
  );
  assert.equal(pinned.tab, 'pinned');
  assert.deepEqual(
    letGone,
    [],
    'the ambient pick does not release the aircraft',
  );
  cockpit.publishPresence({ active: false });
  document.dispatchEvent(
    new CustomEvent('gev:radio-selected', { detail: { stationId: 'kut' } }),
  );
  await nextTick();
  assert.equal(
    cards.card,
    null,
    'a station picked on the globe is the new pick',
  );
  assert.equal($('#context-tab-inspect').getAttribute('aria-selected'), 'true');
});

test('every card: three buttons at most and an Ask icon; Follow for what moves, Fly to for what does not', async (t) => {
  const { $, cards, asked } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [
        { id: 'q1', usgsId: 'q1', magnitude: 4.2, lat: 30.2, lon: -97.6 },
      ],
    },
  ]);
  const labels = () =>
    [
      ...document.querySelectorAll('#entity-card .entity-card__actions button'),
    ].map(
      (button) =>
        button.textContent.trim() || button.getAttribute('aria-label'),
    );
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  assert.deepEqual(labels().slice(0, 2), ['navigationFollow', 'keepPin']);
  assert.match(labels()[2], /^Ask GEV about TEST01$/);
  assert.equal(labels().length, 3, 'no Fly to, no TR-3B, no long Ask button');
  $('.entity-card__action--ask-icon').click();
  assert.deepEqual(
    asked,
    [{ key: cards.card.key, title: 'TEST01' }],
    'the Ask icon opens Chat with this item',
  );
  cards.select({ layerId: 'earthquakes', id: 'q1' }, { fly: false });
  await nextTick();
  assert.deepEqual(labels().slice(0, 2), ['my_locationFly to', 'keepPin']);
  assert.ok(
    $('.entity-card__action-row .ui-button--primary'),
    'Fly to leads when nothing else does',
  );
});

// The source line's age is a number in the locale's own form.
test('a card’s source line words its age with the locale’s number format', async (t) => {
  // Ages are read against a clock held still, not the live one.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 30, 17, 30) });
  const observedMs = Date.now() - 1500 * 86_400_000;
  const { $, cards } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [
        { id: 'q1', title: 'M4 quake', lat: 30.3, lon: -97.7, observedMs },
      ],
    },
  ]);
  cards.select({ layerId: 'earthquakes', id: 'q1' }, { fly: false });
  await nextTick();
  assert.match(
    $('.entity-card__head .entity-card__source-line')?.textContent || '',
    /1,500 d ago/,
  );
});

test('a card has one source line under its name, its key numbers, then its actions, a folded More details and Nearby', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn(
      [
        {
          ...flight('test01', 30.3, -97.7),
          speedMps: 200,
          heading: 71,
          verticalRateMps: 0,
        },
        flight('next01', 30.31, -97.71),
        flight('far01', 31.8, -97.7),
      ],
      { source: 'OpenSky' },
    ),
  ]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  const line = $('.entity-card__head .entity-card__source-line');
  assert.ok(line, 'one small source line in the header');
  assert.match(line.textContent, /OpenSky/);
  const tiles = [
    ...document.querySelectorAll('#entity-card .entity-card__tile span'),
  ].map((span) => span.textContent);
  assert.deepEqual(
    tiles,
    ['Altitude', 'Speed', 'Heading'],
    'altitude, speed and heading, live; the climb rate stays a fact',
  );
  const nearby = $('#entity-card .spot-conditions__near');
  const more = $('#entity-card .entity-card__more');
  assert.ok(nearby && more);
  assert.match(
    $('#entity-card .nearby-lists__title').textContent,
    /^Near TEST01$/,
  );
  // More details sits folded right under the actions, above Nearby.
  assert.ok(
    more.compareDocumentPosition(nearby) & Node.DOCUMENT_POSITION_FOLLOWING,
    'More details, then Nearby',
  );
  assert.equal(more.open, false, 'More details starts folded');
  assert.equal($('#entity-card .spot-conditions__weather'), null);
  const slider = $('#entity-card .spot-conditions__radius input');
  assert.equal(slider.getAttribute('aria-valuetext'), '250 km');
  assert.ok(
    slider.closest('.spot-conditions__radius').nextElementSibling === nearby,
    'the radius sits right above Nearby',
  );
  assert.ok(nearby.querySelector('[data-row-key="flights:far01"]'));
  slider.value = '2';
  slider.dispatchEvent(new window.Event('input', { bubbles: true }));
  await nextTick();
  assert.equal(slider.getAttribute('aria-valuetext'), '100 km');
  const flights = nearby.querySelector('[data-spatial-layer="flights"]');
  assert.match(
    flights.querySelector('.layer-card__scope').textContent,
    /^Within 100 km of TEST01$/,
  );
  assert.ok(nearby.querySelector('[data-row-key="flights:next01"]'));
  // Past the radius now: listed after its divider, not dropped.
  assert.equal(
    flights.querySelector('.layer-card__divider').textContent,
    'Beyond 100 km',
  );
  assert.ok(
    flights
      .querySelector('.layer-card__divider')
      .compareDocumentPosition(
        nearby.querySelector('[data-row-key="flights:far01"]'),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  assert.match(more.textContent, /Data source.*OpenSky/s);
});

test("Nearby on a card lists the picked item's own layer first", async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([flight('plane01', 30.28, -97.75)]),
    {
      id: 'ais-live-vessels',
      name: 'Live Vessels',
      enabled: true,
      records: [
        { id: 'b1', mmsi: 'b1', name: 'PICKED', lat: 30.27, lon: -97.74 },
        { id: 'b2', mmsi: 'b2', name: 'OTHER BOAT', lat: 30.4, lon: -97.9 },
      ],
    },
  ]);
  cards.select({ layerId: 'ais-live-vessels', id: 'b1' }, { fly: false });
  await nextTick();
  const order = [
    ...document.querySelectorAll('#entity-card .nearby-lists__layer'),
  ].map((list) => list.dataset.layer);
  assert.deepEqual(order, ['ais-live-vessels', 'flights']);
});

test('nothing picked: the time reads local and UTC, and there is only counts and one Nearby section', async (t) => {
  const { $, cards } = fixture(t, [flightsOn([flight('far01', 35, -90)])]);
  cards.setView(localView());
  await nextTick();
  assert.match($('.view-context__region').textContent, /\d\d:\d\d UTC/);
  assert.equal(Boolean($('.view-context__towns')), false, 'no towns chips');
  assert.equal(
    Boolean($('.view-context .entity-card__action--ask')),
    false,
    'no Ask button',
  );
  assert.doesNotMatch(
    $('.view-context').textContent,
    /Nothing from the layers/,
    'never "nothing nearby"',
  );
});

test('a vessel drawn with a model shows it on top, the map beside it; with no model, the map alone', async (t) => {
  await withFleet(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const active = [];
  const { $, cards } = fixture(
    t,
    [
      {
        id: 'ais-live-vessels',
        name: 'Live Vessels',
        enabled: true,
        records: [
          {
            id: 'boat01',
            mmsi: '366000001',
            name: 'BOAT',
            shipType: 'Cargo',
            lat: 30.28,
            lon: -97.74,
          },
        ],
      },
    ],
    {
      previews: {
        ...STUB_PREVIEWS,
        model: (_host, _spec, { onReady }) => {
          onReady();
          return {
            setActive: (value) => active.push(value),
            update() {},
            destroy() {},
          };
        },
      },
    },
  );
  cards.select({ layerId: 'ais-live-vessels', id: 'boat01' }, { fly: false });
  await nextTick();
  await turn();
  await nextTick();
  assert.equal($('.entity-hero').dataset.hero, 'model');
  assert.ok($('.entity-hero .aircraft-hero'), 'the model draws while paused');
  assert.equal(
    Boolean($('.entity-hero .close-up-map')),
    false,
    'the map is made only once it is picked',
  );
  const switches = [
    ...document.querySelectorAll(
      '#entity-card .entity-card__preview-switch button',
    ),
  ];
  assert.deepEqual(
    switches.map((button) => button.title),
    ['3D model', 'Map', 'Play preview'],
  );
  assert.equal(
    switches[2].getAttribute('aria-label'),
    'Play preview',
    'the card starts paused',
  );
  assert.equal(active.at(-1), false, 'the model does not rotate');
  t.mock.timers.tick(HERO_AUTOPLAY_MS * 2);
  await nextTick();
  assert.equal(
    switches[0].getAttribute('aria-pressed'),
    'true',
    'the first view stays until Play',
  );
  switches[2].click();
  await nextTick();
  assert.equal(active.at(-1), true, 'Play starts model rotation');
  switches[2].click();
  await nextTick();
  assert.equal(active.at(-1), false, 'Pause stops model rotation');
  switches[2].click();
  await nextTick();
  t.mock.timers.tick(HERO_AUTOPLAY_MS - 1);
  await nextTick();
  assert.equal(
    switches[0].getAttribute('aria-pressed'),
    'true',
    'Play starts a fresh view timer',
  );
  t.mock.timers.tick(1);
  await nextTick();
  assert.equal(
    switches[1].getAttribute('aria-pressed'),
    'true',
    'the next view follows the timer',
  );
  assert.equal(active.at(-1), false, 'the hidden model stops');
  switches[1].click();
  await nextTick();
  assert.equal(
    switches[1].getAttribute('aria-pressed'),
    'true',
    'the map, picked',
  );
  cards.card = { ...cards.card, lat: null, lon: null };
  await nextTick();
  assert.equal(
    $('button[aria-label="Map"]'),
    null,
    'without a position only the model remains',
  );
  const play = $('.entity-card__preview-play');
  assert.ok(play, 'a lone model still offers Play');
  play.click();
  await nextTick();
  assert.equal(
    active.at(-1),
    true,
    'Play rotates the lone model without a view timer',
  );
  resetFleetModelSet();
  cards.clear();
  await nextTick();
  cards.select({ layerId: 'ais-live-vessels', id: 'boat01' }, { fly: false });
  await nextTick();
  assert.equal(
    $('.entity-hero').dataset.hero,
    'map',
    'no model set loaded: the close-up map',
  );
});

test('an aircraft without a photo, route or model shows a close-up map, never its icon', async (t) => {
  const { $, cards } = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  await turn();
  await nextTick();
  assert.equal($('.entity-hero').dataset.hero, 'map');
  assert.equal(Boolean($('.entity-hero__placeholder')), false);
});

test('Camera settings follows only the camera that owns the selected card', async (t) => {
  const camera = { id: 'wanted', name: 'Saved camera', ...HERE };
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: { selectCamera: () => false },
    },
  ]);
  const state = useCctvStore(pinia);
  const active = (id) =>
    state.publish(
      presentCctvPanel({ enabled: true, activeCameraId: id }, true),
    );
  active('other');
  cards.select({ layerId: 'cctv', id: camera.id }, { fly: false });
  await settleTicks();
  $('#context-tab-camera').click();
  await settleTicks();
  assert.equal(
    Boolean($('#cctv-tools-slot')),
    false,
    'selection failed and the other camera stays active',
  );
  active(camera.id);
  $('#context-tab-camera').click();
  await settleTicks();
  assert.ok($('#cctv-tools-slot'));
  assert.equal(state.settingsCameraId, camera.id);
  active('other');
  await settleTicks();
  assert.equal(
    Boolean($('#cctv-tools-slot')),
    false,
    'a quiet selection change closes the tools',
  );
  assert.equal(state.settingsCameraId, null);
});

test('Camera settings fills its tab, and empties it, while another root renders in the same flush', async (t) => {
  const camera = { id: 'cam-tools', name: 'Tools camera', ...HERE };
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: { selectCamera: () => true },
    },
  ]);
  const state = useCctvStore(pinia);
  state.publish(
    presentCctvPanel({ enabled: true, activeCameraId: camera.id }, true),
  );
  // CctvControls repaints the Québec overlay, a root of its own, from a
  // watcher outside any component when the settings camera changes.
  // render() on a mounted root runs the pending post watchers at once,
  // before Context has rendered the tab.
  const host = document.createElement('div');
  renderVue(h('span'), host);
  const stop = watch(
    () => [state.settingsCameraId, state.settingsVisible],
    () => renderVue(h('span', String(state.settingsCameraId)), host),
  );
  t.after(() => {
    stop();
    renderVue(null, host);
  });
  cards.select({ layerId: 'cctv', id: camera.id }, { fly: false });
  await settleTicks();
  $('#context-tab-camera').click();
  await settleTicks();
  assert.equal($('#context-tab-camera').getAttribute('aria-selected'), 'true');
  assert.ok(
    $('#context-tab-panel #cctv-tools-slot #cctv-tools'),
    'the tools are in the tab',
  );
  $('#context-tab-inspect').click();
  await settleTicks();
  assert.equal($('#cctv-tools-slot'), null);
  assert.ok($('.cctv-tools-home #cctv-tools'), 'the tools are home, not lost');
  $('#context-tab-camera').click();
  await settleTicks();
  assert.ok(
    $('#context-tab-panel #cctv-tools-slot #cctv-tools'),
    'and in the tab again',
  );
});

test('the Camera settings guide reveals the phone Context sheet before targeting its tab', async (t) => {
  const camera = { id: 'cam1', name: 'Street camera', ...HERE };
  const { $, cards, pinia } = fixture(
    t,
    [{ id: 'cctv', name: 'Cameras', enabled: true, records: [camera] }],
    { startOpen: false },
  );
  const chrome = usePanelChromeStore(pinia);
  const display = useDisplayStore(pinia);
  const calls = [];
  const token = chrome.connect({
    reveal: (id) => {
      calls.push(['reveal', id]);
      display.publishPhoneShell({ enabled: true, sheet: 'context' });
      chrome.publish(token, id, { collapsed: false });
    },
    toggle: (id) => calls.push(['toggle', id]),
  });
  t.after(() => chrome.detach(token));
  chrome.publish(token, 'global-context-panel', { collapsed: true });
  display.publishPhoneShell({ enabled: true, sheet: 'layers' });
  const step = layerSettingsGuide({ id: 'cctv', shown: 'Cameras' }).at(-1);

  await step.prepare();
  assert.deepEqual(calls, [], 'without a camera the guide leaves Layers open');
  assert.equal(step.skip(), true);

  useCctvStore(pinia).publish(
    presentCctvPanel({ enabled: true, activeCameraId: camera.id }, true),
  );
  cards.select({ layerId: 'cctv', id: camera.id }, { fly: false });
  await nextTick();
  assert.equal($('#context-tab-camera'), null);

  await step.prepare();
  assert.deepEqual(calls, [['reveal', 'global-context-panel']]);
  assert.equal(display.phoneShell.sheet, 'context');
  assert.equal(step.skip(), false);
  assert.deepEqual(step.targets(), [$('#context-tab-camera')]);
  assert.equal($('#context-tab-camera').getAttribute('aria-selected'), 'true');
  assert.equal(cards.card?.identity.id, camera.id);
  const state = useCctvStore(pinia);
  const publishAdjust = (calibrationMode) =>
    state.publish(
      presentCctvPanel(
        {
          enabled: true,
          activeCameraId: camera.id,
          activeCamera: camera,
          calibrationMode,
        },
        true,
      ),
    );
  publishAdjust(true);
  await nextTick();
  const adjust = $('#cctv-tools-slot #cctv-adjust-btn');
  assert.equal(adjust.getAttribute('aria-pressed'), 'true');
  adjust.addEventListener('click', () => publishAdjust(false), { once: true });
  const sheetButton = document.body.appendChild(
    document.createElement('button'),
  );
  t.after(() => sheetButton.remove());
  sheetButton.focus();
  display.publishPhoneShell({ enabled: true, sheet: 'layers' });
  await nextTick();
  assert.equal(
    Boolean($('#cctv-tools-slot')),
    false,
    'expanded Context is off screen',
  );
  assert.equal($('.cctv-tools-home #cctv-adjust-btn') === adjust, true);
  assert.equal(adjust.getAttribute('aria-pressed'), 'false');
  assert.equal(document.activeElement === sheetButton, true);
  display.publishPhoneShell({ enabled: true, sheet: 'context' });
  await nextTick();
  assert.equal($('#cctv-tools-slot #cctv-adjust-btn') === adjust, true);
  assert.equal(adjust.getAttribute('aria-pressed'), 'false');
});

test('a camera card: Fly to, Pin and Dock in the row; its tools are a Camera settings tab; docking never pins', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
        cameraDetails: () => ({
          name: camera.name,
          city: 'Austin',
          provider: 'TxDOT',
          credit: 'City of Austin',
          feedType: 'image',
          headingDeg: 0,
          fovDeg: 40,
          rangeM: 120,
          refreshMs: 10_000,
        }),
      },
    },
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  // The camera is the active one (CctvControls publishes this).
  useCctvStore(pinia).publish(
    presentCctvPanel({ enabled: true, activeCameraId: 'cam1' }, true),
  );
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  await nextTick();
  const tiles = [
    ...document.querySelectorAll('#entity-card .entity-card__tile'),
  ].map((tile) => [
    tile.querySelector('span').textContent,
    tile.querySelector('strong').textContent,
  ]);
  assert.deepEqual(tiles, [
    ['City', 'Austin'],
    ['Field of view', '40°'],
    ['Range', '120 m'],
  ]);
  // The provider is named plainly as the source; the feed is its own fact;
  // facing and refresh, not in the row, are here too.
  const more = $('#entity-card .entity-card__more').textContent;
  assert.match(more, /Feed\s*Image/);
  assert.match(more, /Data source\s*TxDOT/);
  assert.match(more, /Facing\s*N/);
  assert.match(more, /Refresh\s*10 s/);
  assert.doesNotMatch(
    more,
    /City|Field of view|Range/,
    'nothing in the row again under More details',
  );
  // The source line names the provider and the frame's age, not its refresh.
  assert.doesNotMatch(
    $('#entity-card .entity-card__source-line')?.textContent || '',
    /10 s/,
  );
  assert.match(
    $('#entity-card .entity-card__subtitle').textContent,
    /^Austin · 30\.27, -97\.73$/,
  );
  // Three buttons and the Ask icon; the dock is one of the buttons, not an
  // icon on the image.
  const row = [
    ...document.querySelectorAll(
      '#entity-card .entity-card__action-row button',
    ),
  ];
  assert.deepEqual(
    row.map((button) => button.textContent.trim() || 'ask'),
    ['my_locationFly to', 'keepPin', 'picture_in_picture_altDock', 'ask'],
  );
  assert.equal($('.entity-hero__dock'), null, 'no dock icon on a camera image');
  // The camera's tools are a Camera settings tab beside Inspect, not part of
  // the card.
  assert.equal($('#entity-card #cctv-tools'), null, 'no tools on the card');
  assert.equal(
    $('#entity-card .cctv-tools__summary'),
    null,
    'no Camera tools fold',
  );
  const tabNames = () =>
    [
      ...document.querySelectorAll(
        '#context-body > .context-pin-tabs [role="tab"]',
      ),
    ].map((tab) => tab.textContent.trim());
  assert.deepEqual(tabNames(), ['Inspect', 'Camera settings']);
  $('#context-tab-camera').click();
  await nextTick();
  await nextTick();
  assert.equal($('#context-tab-camera').getAttribute('aria-selected'), 'true');
  assert.ok(
    !$('#context-tab-view #entity-card'),
    'the card gives way to the tab',
  );
  assert.ok(
    $('#context-tab-panel #cctv-tools-slot #cctv-tools'),
    'the tools are in the tab',
  );
  // A search puts the tools away; clearing it brings them back.
  contextSearchOpen.value = true;
  contextSearchText.value = 'zzz';
  await nextTick();
  await nextTick();
  assert.ok($('.cctv-tools-home #cctv-tools'), 'home while searching');
  contextSearchText.value = '';
  closeContextSearch();
  await nextTick();
  await nextTick();
  assert.ok(
    $('#context-tab-panel #cctv-tools-slot #cctv-tools'),
    'back in the tab',
  );
  // Inspect again: the tools go home and the card is back.
  $('#context-tab-inspect').click();
  await nextTick();
  await nextTick();
  assert.ok($('.cctv-tools-home #cctv-tools'), 'home on Inspect');
  assert.ok($('#entity-card'), 'the card is back');
  // Voice or search asking for camera settings shows the tab.
  document.dispatchEvent(new CustomEvent(CAMERA_SETTINGS_EVENT));
  await nextTick();
  await nextTick();
  await nextTick();
  assert.equal($('#context-tab-camera').getAttribute('aria-selected'), 'true');
  $('#context-tab-inspect').click();
  await nextTick();
  // Dock: pressed while docked, and pressing again undocks.
  const dock = () => $('.entity-card__action--dock');
  dock().click();
  await nextTick();
  assert.equal(dock().getAttribute('aria-pressed'), 'true');
  assert.match(dock().textContent, /Docked/);
  const docked = $('.context-corner .docked-view');
  assert.ok(docked, 'docked bottom right');
  assert.match(docked.textContent, /I-35 @ 12th/);
  assert.equal(
    docked.querySelector('img').getAttribute('src'),
    '/frame/cam1.jpg',
  );
  // Credited under its picture as its card's source line names it; the dock
  // keeps who it is from, for when Cameras goes off.
  assert.equal(
    docked.querySelector('.docked-view__credit')?.textContent,
    'TxDOT · City of Austin',
  );
  assert.deepEqual(useDockedStore(pinia).view.source, {
    provider: 'TxDOT',
    credit: 'City of Austin',
  });
  assert.equal(usePinnedStore(pinia).pins.length, 0, 'docking never pins');
  dock().click();
  await nextTick();
  assert.equal($('.docked-view'), null, 'pressing Docked undocks');
  dock().click();
  await nextTick();
  // Inspect stays free: another pick keeps the dock, and the tools go home.
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  await nextTick();
  assert.ok($('.docked-view'), 'the camera stays docked');
  assert.ok($('.cctv-tools-home #cctv-tools'), 'the tools stay home');
  assert.equal(
    $('#context-tab-camera'),
    null,
    'no Camera settings tab off a camera',
  );
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  assert.ok($('#context-tab-camera'), 'the tab is back with the camera card');
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  $('.docked-view').querySelector('button').click();
  await nextTick();
  assert.equal(cards.card.identity.id, 'cam1', 'back in Context');
  assert.equal(useDockedStore(pinia).view, null, 'and no longer docked');
  // Its pin keeps who the feed is from, to credit its still.
  $('.entity-card__action--pin').click();
  await nextTick();
  assert.deepEqual(usePinnedStore(pinia).pins[0]?.source, {
    provider: 'TxDOT',
    credit: 'City of Austin',
  });
});

test('a camera opened in the view shows the view’s weather under its actions, above More details', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
      },
    },
  ]);
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  await nextTick();
  const card = $('#entity-card');
  const weather = card.querySelector(
    '[data-card-weather] .view-context__weather',
  );
  assert.ok(weather, 'the weather is in the card');
  assertSameNode(
    $('section.view-context > .view-context__weather'),
    null,
    'and not at the top of the view',
  );
  const actions = card.querySelector('.entity-card__actions');
  assert.ok(
    actions.compareDocumentPosition(weather) & Node.DOCUMENT_POSITION_FOLLOWING,
    'under the actions',
  );
  const more = card.querySelector('details.entity-card__more');
  if (more)
    assert.ok(
      weather.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING,
      'above More details',
    );
});

for (const overMission of [false, true]) {
  test(`Inspect’s overview over a camera card lists the view, not the camera${overMission ? ' under a mission' : ''}`, async (t) => {
    const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
    const { $, cards, pinia } = fixture(t, [
      { id: 'cctv', name: 'Cameras', enabled: true, records: [camera] },
    ]);
    cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
    await nextTick();
    await nextTick();
    assert.ok($('.camera-list--detail'));
    if (overMission) {
      showPadMission(pinia, HERE);
      await nextTick();
      assert.equal(cards.panelSurface, 'mission');
    }
    globalThis.dispatchEvent(
      new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
        detail: { inspect: true, overview: true },
      }),
    );
    await nextTick();
    await nextTick();
    assert.equal(cards.panelSurface, 'view');
    assert.ok(!$('.camera-list--detail'));
  });
}

test('a docked camera is not shown twice: its own card has a Docked bar, and Show here undocks it', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
      },
    },
  ]);
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  assert.ok($('#entity-card .cctv-preview'), 'the feed shows on the card');
  $('.entity-card__action--dock').click();
  await nextTick();
  assert.equal(
    $('#entity-card .cctv-preview'),
    null,
    'not a second time on the card',
  );
  assert.ok($('.docked-view img'), 'the dock shows it');
  // The bar says what the dock says: loading until its frame loads, then live.
  assert.match(
    $('#entity-card .entity-hero--docked').textContent,
    /Docked · loading/,
  );
  assert.equal(
    $('#entity-card .entity-hero--docked .feed-dot').dataset.state,
    'loading',
  );
  $('.docked-view img').dispatchEvent(new Event('load'));
  await nextTick();
  assert.match(
    $('#entity-card .entity-hero--docked').textContent,
    /Docked · bottom right/,
  );
  assert.equal(
    $('#entity-card .entity-hero--docked .feed-dot').dataset.state,
    'live',
  );
  $('.entity-hero__docked-show').click();
  await nextTick();
  assert.equal(useDockedStore(pinia).view, null, 'Show here undocks');
  assert.ok(
    $('#entity-card .cctv-preview'),
    'and the feed is back on the card',
  );
});

// A camera's enlarged view takes its own Esc. With the panel's Esc (as
// PanelChrome binds it) and the map's (entityContextBridge) both bound, one
// Esc closes the view and does nothing else, with focus on the page (Safari
// and Firefox leave a clicked button unfocused) or on the button that
// opened it (Chrome focuses it).
test('Esc with a camera’s enlarged view open closes only the view, from the page or from its button', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards, pinia, close, dataManager } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
        cameraDetails: () => ({
          name: camera.name,
          city: 'Austin',
          provider: 'TxDOT',
          feedType: 'image',
          refreshMs: 10_000,
        }),
      },
    },
  ]);
  const viewer = { scene: { pick: () => null, drillPick: () => [] } };
  const input = fakeInput(viewer);
  const disconnect = installEntityContext({
    viewer,
    getDataManager: dataManager,
    pinia,
  });
  t.after(() => {
    disconnect();
    input.destroy();
  });
  const panel = $('#global-context-panel');
  let collapses = 0;
  const disclosure = bindPanelDisclosure({
    panel,
    onEscape: (event) =>
      collapsePanelOnEscape(event, {
        panel,
        onChange: (collapsed) => {
          if (!collapsed) return;
          collapses += 1;
          close();
        },
      }),
  });
  t.after(() => disclosure.destroy());
  const cctv = useCctvStore(pinia);
  cctv.publish(
    presentCctvPanel({ enabled: true, activeCameraId: 'cam1' }, true),
  );
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  cctv.setFrame({ cameraId: 'cam1', src: '/frame/cam1.jpg' });
  await nextTick();
  await nextTick();
  const expand = () => $('#entity-card .cctv-preview__expand');
  const popup = () => document.querySelector('.cctv-popup');
  const effects = () => ({
    popup: Boolean(popup()),
    card: cards.card?.identity.id ?? null,
    collapses,
  });

  expand().click();
  await nextTick();
  assert.ok(popup(), 'the view is open');
  assert.equal(
    popup().hasAttribute('data-owns-escape'),
    true,
    'and owns its Esc',
  );
  assert.equal(escKey(document.body), true);
  await nextTick();
  assert.deepEqual(
    effects(),
    { popup: false, card: 'cam1', collapses: 0 },
    'from the page: the view closes, the card stays',
  );

  expand().click();
  await nextTick();
  assert.ok(popup());
  assert.equal(escKey(expand()), true);
  await nextTick();
  assert.deepEqual(
    effects(),
    { popup: false, card: 'cam1', collapses: 0 },
    'from its button: the view closes, Context stays open',
  );
  assert.equal(panel.contains(expand()), true);

  // With the view closed, the next Esc is Context's again: the pick clears.
  assert.equal(escKey(expand()), true);
  await nextTick();
  assert.deepEqual(effects(), { popup: false, card: null, collapses: 0 });
});

test('a camera card refreshes in place: nothing remounts, and the scrollbar thumb waits for the pointer', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };

  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        cameraDetails: () => ({
          name: camera.name,
          city: 'Austin',
          feedType: 'image',
          headingDeg: 0,
          fovDeg: 40,
          rangeM: 120,
          refreshMs: 1000,
        }),
      },
    },
  ]);
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  const cctv = useCctvStore(pinia);
  cctv.publish(
    presentCctvPanel({ enabled: true, activeCameraId: 'cam1' }, true),
  );
  const refresh = (n) =>
    cctv.setFrame({
      cameraId: 'cam1',
      src: '/frame/cam1.jpg?n=' + n,
      hasFrame: true,
    });
  refresh(1);
  await nextTick();
  const card = $('#entity-card');
  const frame = $('.cctv-preview__frame');
  const scroller = $('.global-context-panel-inner');
  assert.ok(scroller);
  scroller.scrollTop = 140;
  assert.equal(
    frame.querySelector('img').getAttribute('src'),
    '/frame/cam1.jpg?n=1',
  );
  refresh(2);
  await nextTick();
  assert.equal($('#entity-card'), card, 'the card is the same element');
  assert.equal(
    $('.cctv-preview__frame'),
    frame,
    'so is its picture box, which keeps its 16:9 height',
  );
  assert.equal(
    frame.querySelector('img').getAttribute('src'),
    '/frame/cam1.jpg?n=2',
  );
  assert.equal(
    scroller.scrollTop,
    140,
    'the scroll position survives the frame update',
  );
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(
    new URL('./styles/layers.css', import.meta.url),
    'utf8',
  );
  assert.match(
    css,
    /\.global-context-panel-inner:not\(:hover\):not\(:focus-within\) \{\s*scrollbar-color: transparent transparent;/,
  );
});

test('the tab row is one line: Inspect holds its start, the other tabs scroll beside it, and arrows move across both', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
      },
    },
  ]);
  usePinnedStore(pinia).pin({
    key: 'place:a',
    kind: 'place',
    title: 'Zilker Park',
    icon: 'location_on',
    identity: { layerId: 'place', id: 'a' },
  });
  useCctvStore(pinia).publish(
    presentCctvPanel({ enabled: true, activeCameraId: camera.id }, true),
  );
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  await nextTick();
  const row = $('#context-body > .context-pin-tabs--main');
  assert.equal(row.getAttribute('role'), 'tablist');
  assert.equal(
    row.firstElementChild.id,
    'context-tab-inspect',
    'Inspect leads, outside the strip',
  );
  const strip = row.querySelector('.context-pin-tabs__strip');
  assert.deepEqual(
    [...strip.querySelectorAll('[role="tab"]')].map((tab) => tab.id),
    ['context-tab-camera', 'context-tab-pinned'],
  );
  Object.defineProperties(strip, {
    clientWidth: { value: 271, configurable: true },
    scrollWidth: { value: 313, configurable: true },
  });
  for (const left of [0, 40, 42, -40, -41, -42]) {
    strip.scrollLeft = left;
    strip.dispatchEvent(new Event('scroll'));
    await nextTick();
    assert.equal(strip.classList.contains('is-clipped'), Math.abs(left) < 41);
  }
  // Arrows go from Inspect into the strip and on.
  const inspect = $('#context-tab-inspect');
  inspect.focus();
  inspect.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
  );
  await nextTick();
  await nextTick();
  assert.equal($('#context-tab-camera').getAttribute('aria-selected'), 'true');
  assert.equal(document.activeElement?.id, 'context-tab-camera');
});

test('the live dot is a dot wherever it is: never stretched by the row it sits in', (t) => {
  const css = styleFixture(
    t,
    ['entity-card'],
    '<div class="entity-hero--docked"><span class="feed-dot"></span><span class="label">Camera</span></div>',
  );
  const dot = css('.feed-dot');
  assert.equal(dot.flex, '0 0 auto');
  assert.ok(parseFloat(dot.width) > 0);
  assert.equal(dot.height, dot.width);
  assert.equal(dot.minWidth, dot.width);
  assert.equal(dot.maxWidth, dot.width);
  assert.equal(css('.label').flexGrow, '1');
});

test('the dock sits in the column under Context, which gives up that room, and takes it back when the dock closes', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
      },
    },
  ]);
  // The test DOM lays nothing out: the panel and the dock report their boxes.
  const panel = document.getElementById('global-context-panel');
  const stack = document.getElementById('right-context-rail');
  const corner = document.querySelector('.context-corner');
  panel.getBoundingClientRect = () => ({
    left: 1218,
    right: 1548,
    top: 100,
    bottom: 520,
    width: 330,
    height: 420,
  });
  stack.style.rowGap = '8px';
  Object.defineProperty(corner, 'offsetHeight', {
    configurable: true,
    get: () => (corner.querySelector('.docked-view') ? 186 : 0),
  });
  // Docking measures after the render, on a zero-delay timer; one queued
  // after it runs once it has.
  const settle = async () => {
    await nextTick();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const windowResize = t.mock.fn();
  globalThis.addEventListener('resize', windowResize);
  t.after(() => globalThis.removeEventListener('resize', windowResize));
  const docked = useDockedStore(pinia);
  docked.dock({
    key: 'cctv:cam1',
    kind: 'camera',
    title: camera.name,
    identity: { layerId: 'cctv', id: 'cam1' },
  });
  await settle();
  assert.ok(corner.classList.contains('context-corner--column'));
  assert.equal(corner.style.top, '528px', 'one gap under the panel');
  assert.equal(corner.style.width, '330px', 'as wide as the panel');
  assert.equal(
    stack.dataset.cornerReserve,
    '194',
    'the column keeps room for it',
  );
  docked.close();
  await settle();
  assert.equal(
    stack.dataset.cornerReserve,
    undefined,
    'Context takes its height back',
  );
  assert.equal(
    windowResize.mock.callCount(),
    0,
    'only the right rail needs to relayout',
  );
});

// These fixture URLs always serve their registered camera image; carry that
// response's source alongside the frame, as the production reader does.
function cameraFrameFixture(url) {
  return {
    url,
    refreshMs: 10_000,
    readImage: async () => ({
      url,
      sourceKind: 'upstream-image',
      release() {},
    }),
  };
}

test('a docked camera stays live with Cameras off, and so does its pin; other pins pause, and closing the dock pauses it', async (t) => {
  const cams = [
    { id: 'cam1', name: 'LP 410 at Culebra', lat: 29.47, lon: -98.6 },
    { id: 'cam2', name: 'I-10 at Wurzbach', lat: 29.53, lon: -98.56 },
  ];
  const cctv = {
    id: 'cctv',
    name: 'Cameras',
    enabled: true,
    records: cams,
    module: {
      frameUrlForCamera: (id) => cameraFrameFixture(`/frame/${id}.jpg`),
    },
  };
  const { $, cards, pinia, notifyLayers } = fixture(t, [
    cctv,
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  // The test DOM cannot draw images: each frame the dock shows is kept as this.
  _setFrameStillCaptureForTest(async () => 'data:image/jpeg;base64,DOCKED');
  t.after(() => _setFrameStillCaptureForTest(null));
  const docked = useDockedStore(pinia);
  const pinned = usePinnedStore(pinia);
  const tile = (key) =>
    $(`.pinned-grid__tile[data-kind="camera"]:nth-child(${key})`);
  for (const camera of cams) {
    cards.select({ layerId: 'cctv', id: camera.id }, { fly: false });
    await nextTick();
    pinned.pin({
      key: `cctv:${camera.id}`,
      kind: 'camera',
      title: camera.name,
      icon: 'videocam',
      identity: {
        layerId: 'cctv',
        id: camera.id,
        label: camera.name,
        lat: camera.lat,
        lon: camera.lon,
      },
      still: `data:image/jpeg;base64,PIN-${camera.id}`,
    });
  }
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  $('.entity-card__action--dock').click();
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  $('.docked-view img').dispatchEvent(new Event('load'));
  await turn();
  // Cameras off in Data Layers: the dock keeps its one feed.
  cctv.enabled = false;
  notifyLayers();
  await nextTick();
  assert.match($('.docked-view__tag').textContent, /Docked · live/);
  assert.equal($('.docked-view .feed-dot').dataset.state, 'live');
  assert.equal(
    $('.docked-view img').getAttribute('src'),
    '/frame/cam1.jpg',
    'still reading its feed',
  );
  assert.equal(cctv.enabled, false, 'never turned back on');
  // Its pin mirrors the dock; the other pin pauses on its last frame.
  pinned.show('pinned');
  await nextTick();
  assert.equal(tile(1).querySelector('.feed-dot').dataset.state, 'live');
  assert.equal(tile(1).querySelector('.paused-chip'), null);
  assert.equal(
    pinned.stillOf('cctv:cam1'),
    'data:image/jpeg;base64,DOCKED',
    "the dock's latest frame",
  );
  assert.match(tile(2).querySelector('.paused-chip').textContent, /Paused/);
  assert.equal(
    tile(2).querySelector('.paused-chip').getAttribute('title'),
    'Cameras off · last frame',
  );
  assert.equal(pinned.stillOf('cctv:cam2'), 'data:image/jpeg;base64,PIN-cam2');
  // Closing the dock pauses its pin, on the last frame the dock showed.
  $('.docked-view button[title="Close"]').click();
  await nextTick();
  assert.match(tile(1).querySelector('.paused-chip').textContent, /Paused/);
  assert.equal(pinned.stillOf('cctv:cam1'), 'data:image/jpeg;base64,DOCKED');
});

test('a docked camera whose feed fails says so on its pin and its card, as the dock does, never live', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
      },
    },
  ]);
  _setFrameStillCaptureForTest(async () => 'data:image/jpeg;base64,DOCKED');
  t.after(() => _setFrameStillCaptureForTest(null));
  const pinned = usePinnedStore(pinia);
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  pinned.pin({
    key: 'cctv:cam1',
    kind: 'camera',
    title: camera.name,
    icon: 'videocam',
    identity: { layerId: 'cctv', id: 'cam1' },
  });
  $('.entity-card__action--dock').click();
  await nextTick();
  const dockDot = () => $('.docked-view .feed-dot');
  const cardDot = () => $('#entity-card .entity-hero--docked .feed-dot');
  const cardBar = () => $('#entity-card .entity-hero--docked').textContent;
  const pinDot = () => $('.pinned-grid__tile[data-kind="camera"] .feed-dot');
  // The pin is on the Pinned tab and the card on Inspect: each is read in turn.
  const pinSays = async () => {
    pinned.show('pinned');
    await nextTick();
    const dot = pinDot();
    const said = {
      state: dot?.dataset.state,
      label: dot?.getAttribute('aria-label'),
      chip: Boolean($('.pinned-grid .paused-chip')),
    };
    pinned.show('inspect');
    await nextTick();
    return said;
  };
  $('.docked-view img').dispatchEvent(new Event('load'));
  await nextTick();
  assert.equal(dockDot().dataset.state, 'live');
  assert.equal(cardDot().dataset.state, 'live');
  assert.deepEqual(await pinSays(), {
    state: 'live',
    label: 'Docked · live',
    chip: false,
  });

  // The frame fails: the dock, the card and the pin all say it is unavailable.
  $('.docked-view img').dispatchEvent(new Event('error'));
  await nextTick();
  assert.equal(
    $('.docked-view__tag').textContent,
    'Docked · frame unavailable',
  );
  assert.equal(dockDot().dataset.state, 'lost');
  assert.equal(cardDot().dataset.state, 'lost');
  assert.equal(
    cardDot().getAttribute('aria-label'),
    'Docked · frame unavailable',
  );
  assert.match(cardBar(), /Docked · frame unavailable/);
  assert.doesNotMatch(cardBar(), /bottom right/);
  assert.deepEqual(await pinSays(), {
    state: 'lost',
    label: 'Docked · frame unavailable',
    chip: false,
  });
});

test('a docked camera whose stream stalls shows the dock’s stalled state on its pin and card', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
      },
    },
  ]);
  const pinned = usePinnedStore(pinia);
  const docked = useDockedStore(pinia);
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  pinned.pin({
    key: 'cctv:cam1',
    kind: 'camera',
    title: camera.name,
    icon: 'videocam',
    identity: { layerId: 'cctv', id: 'cam1' },
  });
  $('.entity-card__action--dock').click();
  await nextTick();
  // What the dock publishes when its stream stalls (dockedCamera.test.mjs
  // drives the stream itself).
  docked.setFeed('cctv:cam1', 'paused', 'Docked · stalled');
  await nextTick();
  const bar = $('#entity-card .entity-hero--docked');
  assert.equal(bar.querySelector('.feed-dot').dataset.state, 'paused');
  assert.match(bar.textContent, /Docked · stalled/);
  pinned.show('pinned');
  await nextTick();
  const dot = $('.pinned-grid__tile[data-kind="camera"] .feed-dot');
  assert.equal(dot.dataset.state, 'paused');
  assert.equal(dot.getAttribute('title'), 'Docked · stalled');
});

test('unpinning from the keyboard moves focus to the next pin, then the previous, then Undo; a pointer unpin leaves it be', async (t) => {
  const { $, pinia } = fixture(t, [flightsOn([])]);
  const pinned = usePinnedStore(pinia);
  for (const [id, title] of [
    ['a', 'Zilker Park'],
    ['b', 'Barton Springs'],
    ['c', 'Mount Bonnell'],
  ])
    pinned.pin({
      key: `place:${id}`,
      kind: 'place',
      title,
      icon: 'location_on',
      identity: { layerId: 'place', id },
    });
  pinned.show('pinned');
  await nextTick();
  const unpin = (title) =>
    $(`.pinned-grid__unpin[aria-label="Unpin ${title}"]`);
  const byKeyboard = (button) =>
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  const settle = async () => {
    await nextTick();
    await nextTick();
  };
  // The first: focus moves to the next pin's unpin button.
  unpin('Zilker Park').focus();
  byKeyboard(unpin('Zilker Park'));
  await settle();
  assert.equal(document.activeElement, unpin('Barton Springs'));
  // The last in the list: to the one before it.
  unpin('Mount Bonnell').focus();
  byKeyboard(unpin('Mount Bonnell'));
  await settle();
  assert.equal(document.activeElement, unpin('Barton Springs'));
  // A pointer unpin leaves focus where the pointer left it.
  pinned.pin({
    key: 'place:d',
    kind: 'place',
    title: 'Deep Eddy',
    icon: 'location_on',
    identity: { layerId: 'place', id: 'd' },
  });
  await nextTick();
  const before = document.activeElement;
  unpin('Deep Eddy').dispatchEvent(
    new MouseEvent('click', { bubbles: true, detail: 1 }),
  );
  await settle();
  assert.equal(document.activeElement, before, 'a pointer unpin moves nothing');
  // The very last pin: the Pinned tab goes, and focus lands on Undo, which
  // the notice then holds while focus is on it.
  byKeyboard(unpin('Barton Springs'));
  await settle();
  assert.equal($('#context-tab-pinned'), null);
  const undo = $('.pin-undo-notice button');
  assert.equal(document.activeElement, undo);
  assert.match($('.pin-undo-notice').textContent, /Unpinned Barton Springs/);
  undo.click();
  await nextTick();
  assert.deepEqual(
    pinned.pins.map((pin) => pin.key),
    ['place:b'],
  );
  t.after(() =>
    pinned.pins.map((pin) => pin.key).forEach((key) => pinned.unpin(key)),
  );
});

test('Clear all from the keyboard moves focus to Undo', async (t) => {
  const { $, pinia } = fixture(t, [flightsOn([])]);
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'place:a',
    kind: 'place',
    title: 'Zilker Park',
    icon: 'location_on',
    identity: { layerId: 'place', id: 'a' },
  });
  pinned.pin({
    key: 'place:b',
    kind: 'place',
    title: 'Barton Springs',
    icon: 'location_on',
    identity: { layerId: 'place', id: 'b' },
  });
  pinned.show('pinned');
  await nextTick();
  const clear = $('.pinned-grid__clear');
  clear.focus();
  clear.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  await nextTick();
  await nextTick();
  assert.equal(pinned.pins.length, 0);
  assert.equal(document.activeElement, $('.pin-undo-notice button'));
  assert.match($('.pin-undo-notice').textContent, /Unpinned 2 items/);
  t.after(() => pinned.clearNotice());
});

test('when its card cannot open, ⤢ keeps the dock and says so', async (t) => {
  applicationI18n();
  t.after(() => setLocale('en'));
  const { $, cards, pinia } = fixture(t, [flightsOn([])]);
  const docked = useDockedStore(pinia);
  docked.dock({
    key: 'cctv:gone1',
    kind: 'camera',
    title: 'GONE1',
    identity: { layerId: 'cctv', id: 'gone1' },
  });
  cards.open = () => {};
  await nextTick();
  $('.docked-view button').click();
  await nextTick();
  await nextTick();
  assert.ok(docked.view, 'the dock stays');
  const notice = $('.docked-view__notice');
  assert.equal(notice.textContent, 'Could not open this in Context');
  setLocale('es');
  await nextTick();
  assert.equal(notice.textContent, 'No se pudo abrir en Contexto');
});

test('a dock transfer on a phone keeps the dock until Context is shown', async (t) => {
  const body = document.body;
  body.classList.add('mobile-shell');
  t.after(() => {
    body.classList.remove('mobile-shell');
    delete body.dataset.mobileSheet;
  });
  let revealAllowed = false;
  const { $, pinia } = fixture(
    t,
    [
      {
        id: 'cctv',
        name: 'Cameras',
        enabled: true,
        records: [{ id: 'cam1', name: 'Test camera', lat: 30.3, lon: -97.7 }],
      },
    ],
    {
      openPanel: () => {
        if (revealAllowed) body.dataset.mobileSheet = 'context';
      },
    },
  );
  const docked = useDockedStore(pinia);
  docked.dock({
    key: 'cctv:cam1',
    kind: 'camera',
    title: 'Test camera',
    identity: { layerId: 'cctv', id: 'cam1' },
  });
  await nextTick();
  $('.docked-view button[title="Open in Context"]').click();
  await turn();
  assert.ok(docked.view, 'a hidden destination leaves the dock in place');
  revealAllowed = true;
  $('.docked-view button[title="Open in Context"]').click();
  await turn();
  assert.equal(body.dataset.mobileSheet, 'context');
  assert.ok($('#entity-card'));
  assert.equal(docked.view, null);
});

test("a camera's row of figures fills a missing city, field of view or range from facing, refresh, then provider, and More details never repeats it", async (t) => {
  const camera = { id: 'cam1', name: 'US-183', lat: 30.27, lon: -97.73 };
  let details = {};
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        findByQuery: (id) => (id === camera.id ? camera : null),
        cameraDetails: () => ({
          name: camera.name,
          city: null,
          provider: null,
          feedType: null,
          headingDeg: null,
          fovDeg: null,
          rangeM: null,
          refreshMs: 6_000,
          ...details,
        }),
      },
    },
  ]);
  const show = async (next) => {
    details = next;
    cards.clear();
    await nextTick();
    cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
    await nextTick();
    await nextTick();
    return {
      tiles: [
        ...document.querySelectorAll('#entity-card .entity-card__tile span'),
      ].map((span) => span.textContent),
      more: $('#entity-card .entity-card__more')?.textContent || '',
    };
  };
  // No field of view or range: facing and refresh take their places.
  const east = { city: 'Austin', provider: 'TxDOT', headingDeg: 90 };
  let shown = await show({ ...east, headingEstimated: false });
  const facingValue = () =>
    [...document.querySelectorAll('#entity-card .entity-card__tile')]
      .find((tile) => tile.querySelector('span').textContent === 'Facing')
      ?.querySelector('strong').textContent;
  assert.equal(facingValue(), 'E');
  const cameraStore = useCctvStore(pinia);
  cameraStore.setFrame({
    cameraId: 'cam1',
    currentSrc: 'pending.jpg',
    hasFrame: false,
  });
  await nextTick();
  const line = $('.entity-card__source-line');
  assert.equal(line.textContent, 'TxDOT');
  const settled = {
    cameraId: 'cam1',
    src: '/api/cctv/frame/cam1?ts=1',
    hasFrame: true,
  };
  cameraStore.setFrame(settled);
  await nextTick();
  assert.equal(line.textContent, 'TxDOT');
  // A failed upstream refresh can deliver the same snapshot with a new decode time.
  cameraStore.setFrame({
    ...settled,
    src: '/api/cctv/frame/cam1?ts=2',
  });
  await nextTick();
  assert.equal(line.textContent, 'TxDOT');
  assert.equal(
    line.classList.contains('entity-card__source-line--live'),
    false,
  );
  assert.deepEqual(shown.tiles, ['City', 'Facing', 'Refresh']);
  assert.match(shown.more, /Data source\s*TxDOT/);
  assert.doesNotMatch(shown.more, /City|Facing|Refresh/);
  await show({ ...east, headingEstimated: true });
  assert.equal(facingValue(), '~E');
  // Only a city: refresh, then the provider, stand in; the provider leaves
  // More details for the row.
  shown = await show({ city: 'Austin', provider: 'TxDOT' });
  assert.deepEqual(shown.tiles, ['City', 'Refresh', 'Provider']);
  assert.doesNotMatch(shown.more, /Data source|TxDOT|City|Refresh/);
  const provider = 'Servei Català de Trànsit';
  await show({ city: 'Austin', provider, credit: 'Ajuntament de Barcelona' });
  cameraStore.setFrame(settled);
  await nextTick();
  assert.match(
    $('.entity-card__source-line').textContent,
    /Servei Català de Trànsit · Ajuntament de Barcelona/,
  );
  await show({ city: 'Austin', provider, credit: provider });
  assert.equal(
    $('.entity-card__source-line').textContent.split(provider).length - 1,
    1,
  );
  // One figure is no row: it goes under More details.
  shown = await show({});
  assert.deepEqual(shown.tiles, []);
  assert.equal($('#entity-card .entity-card__tiles'), null);
  assert.match(shown.more, /Refresh\s*6 s/);
});

for (const [layerId, id, details, needle] of [
  [
    'satellites',
    '25544',
    { describeSatellite: () => ({ cosparId: '1998-067A' }) },
    '1998-067A',
  ],
  [
    'cctv',
    'cam1',
    { cameraDetails: () => ({ feedType: 'Snapshot feed' }) },
    'Snapshot feed',
  ],
]) {
  test('Context search finds displayed ' + layerId + ' details', async (t) => {
    const record = { id, name: id, latitude: 30, longitude: -97 };
    const { cards, $ } = fixture(t, [
      {
        id: layerId,
        enabled: true,
        records: [record],
        module: { findByQuery: () => record, ...details },
      },
    ]);
    cards.select({ layerId, id }, { fly: false });
    await nextTick();
    assert.ok($('.entity-card__facts')?.textContent.includes(needle));
    contextSearchOpen.value = true;
    contextSearchText.value = needle;
    await nextTick();
    assert.equal($('.entity-card__more[open] dd')?.textContent, needle);
    assert.equal($('.entity-card__no-match'), null);
  });
}

test('a fire card search for Sensor finds its Satellite row, and the export lists that row', async (t) => {
  const record = {
    id: 'f1',
    name: 'Fire',
    lat: 30,
    lon: -97,
    satellite: 'Terra',
    sensor: 'MODIS',
    frp: 12.5,
  };
  const { cards, $ } = fixture(t, [
    {
      id: 'local-firms',
      enabled: true,
      records: [record],
      module: { findByQuery: () => record },
    },
  ]);
  cards.select({ layerId: 'local-firms', id: 'f1' }, { fly: false });
  await nextTick();
  contextSearchOpen.value = true;
  contextSearchText.value = 'Sensor';
  t.after(() => {
    contextSearchOpen.value = false;
    contextSearchText.value = '';
  });
  await nextTick();
  assert.equal($('.entity-card__no-match'), null);
  assert.equal($('.entity-card__more[open] dt')?.textContent, 'Satellite');
  assert.equal(
    $('.entity-card__more[open] dd')?.textContent.trim(),
    'Terra · MODIS',
  );
  const panel = await readPanelContext(cards, {
    query: 'sensor',
    hazards: async () => ({ rows: [], failed: [] }),
    waitMs: 50,
  });
  assert.deepEqual(panel.item.facts, [
    { label: 'Satellite', value: 'Terra · MODIS' },
  ]);
});

test('a camera card labels an image feed in the current language and preserves stream acronyms', async (t) => {
  setLocale('ja');
  t.after(() => setLocale('en'));
  const feedTypes = [
    ['image', '画像'],
    ['hls', 'HLS'],
    ['mjpeg', 'MJPEG'],
  ];
  const records = feedTypes.map(([id]) => ({
    id,
    name: id,
    lat: 30,
    lon: -97,
  }));
  const { $, cards } = fixture(t, [
    {
      id: 'cctv',
      enabled: true,
      records,
      module: { cameraDetails: (id) => ({ feedType: id }) },
    },
  ]);
  for (const [id, value] of feedTypes) {
    cards.select({ layerId: 'cctv', id }, { fly: false });
    await nextTick();
    assert.equal($('.entity-card__facts dd')?.textContent, value);
  }
});

test('the Street Level source line distinguishes an upload date from a capture date', async (t) => {
  const photos = ['added', 'captured'].map((capturedAtSource) => ({
    id: `kartaview:${capturedAtSource}`,
    name: 'Street photo',
    lat: 30,
    lon: -97,
    provider: 'KartaView',
    capturedAt: Date.UTC(2024, 4, 1),
    capturedAtSource,
  }));
  const { $, cards } = fixture(t, [
    {
      id: 'street-level',
      enabled: true,
      records: photos,
      module: { photo: (id) => photos.find((photo) => photo.id === id) },
    },
  ]);
  const line = async (photo) => {
    cards.select({ layerId: 'street-level', id: photo.id }, { fly: false });
    await nextTick();
    return $('.entity-card__source-line')?.textContent;
  };
  assert.equal(await line(photos[1]), 'KartaView · May 1, 2024');
  assert.equal(await line(photos[0]), 'KartaView · Added: May 1, 2024');
});

test("a partner-supplied camera's card names its owner beside the provider", async (t) => {
  const camera = {
    id: 'cam1',
    name: 'Hwy 1 @ Willingdon',
    lat: 49.26,
    lon: -123.0,
  };
  let details = {};
  const { $, cards } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
        cameraDetails: () => ({
          name: camera.name,
          refreshMs: 10_000,
          ...details,
        }),
      },
    },
  ]);
  const sourceLine = async (next) => {
    details = next;
    cards.clear();
    await nextTick();
    cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
    await nextTick();
    await nextTick();
    return $('#entity-card .entity-card__source-line')?.textContent || '';
  };
  assert.match(
    await sourceLine({ provider: 'DriveBC', credit: 'TransLink' }),
    /^DriveBC · TransLink/,
  );
  // A feed with no partner names only its provider.
  const plain = await sourceLine({ provider: 'DriveBC' });
  assert.match(plain, /^DriveBC/);
  assert.doesNotMatch(plain, /TransLink/);
});

test('a camera opened from its pin stays while Cameras is off, with its last frame', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const layer = {
    id: 'cctv',
    name: 'Cameras',
    enabled: true,
    records: [camera],
    module: {
      frameUrlForCamera: (id) =>
        layer.enabled ? cameraFrameFixture(`/frame/${id}.jpg`) : null,
      cameraDetails: () => ({
        name: camera.name,
        city: 'Austin',
        feedType: 'image',
        headingDeg: 0,
        fovDeg: 40,
        rangeM: 120,
        refreshMs: 10_000,
      }),
    },
  };
  const flights = flightsOn([flight('test01', 30.3, -97.7)]);
  const { $, cards, pinia, notifyLayers } = fixture(t, [layer, flights]);
  const pinned = usePinnedStore(pinia);
  // The saved frame (the test DOM cannot draw one): data, never the URL.
  _setFrameStillCaptureForTest(
    async ({ url }) => `data:image/jpeg;base64,${btoa(url)}`,
  );
  t.after(() => _setFrameStillCaptureForTest(null));
  const saved = `data:image/jpeg;base64,${btoa('/frame/cam1.jpg')}`;
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  $('.entity-card__action--pin').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  pinned.show('pinned');
  await nextTick();
  assert.equal(
    pinned.stillOf('cctv:cam1') || pinned.stillOf(cards.card.key),
    saved,
    'the pin keeps the frame it saved',
  );
  // Cameras turned off: an ordinary pick closes, but the pin stays.
  cards.clear();
  layer.enabled = false;
  layer.records = [];
  notifyLayers();
  await nextTick();
  $('.pinned-grid__open').click();
  await nextTick();
  assert.equal(cards.card?.identity.id, 'cam1', 'the pin opens its card');
  assert.equal(
    $('#context-tab-camera'),
    null,
    'Camera settings are hidden while Cameras is off',
  );
  const selection = cards.selectionGeneration();
  document.dispatchEvent(new CustomEvent(CAMERA_SETTINGS_EVENT));
  await nextTick();
  assert.equal(
    cards.selectionGeneration(),
    selection,
    'a settings request leaves the saved selection alone',
  );
  assert.equal(cards.fromPin, true, 'the card keeps its pin origin');
  assert.equal(cards.card?.identity.id, 'cam1', 'still there');
  assert.equal(
    $('.entity-hero img')?.getAttribute('src'),
    saved,
    'the same saved still',
  );
  assert.match($('.entity-hero .paused-chip').textContent, /Paused/);
  assert.equal(
    $('.entity-hero .paused-chip').getAttribute('title'),
    'Cameras off · last frame',
  );
  assert.deepEqual(
    [...document.querySelectorAll('#entity-card .entity-card__tile span')].map(
      (span) => span.textContent,
    ),
    ['City', 'Field of view', 'Range'],
    'the paused chip, not a status figure, says why',
  );
  assert.equal(layer.enabled, false, 'the layer is not turned back on');
  const cctv = useCctvStore(pinia);
  const picked = [];
  layer.module.selectCamera = (id) => {
    picked.push(id);
    cctv.publish(presentCctvPanel({ enabled: true, activeCameraId: id }, true));
    return true;
  };
  const enable = Promise.withResolvers();
  const omnibar = useOmnibarStore(pinia);
  omnibar.connect({
    layers: () => [layer],
    setLayer() {
      layer.enabled = true;
      layer.records = [camera];
      cctv.publish(
        presentCctvPanel({ enabled: true, activeCameraId: 'cam2' }, true),
      );
      cctv.setFrame({ cameraId: 'cam2', src: '/other.jpg', hasFrame: true });
      notifyLayers();
      return enable.promise;
    },
  });
  t.after(() => omnibar.connect(null));
  await nextTick();
  assert.equal(Boolean($('[data-enable-pinned-layer]')), false);
  // Cameras turned on in Data Layers, and this camera picked in its list.
  void omnibar.controls.setLayer('cctv', true);
  layer.module.selectCamera('cam1');
  await nextTick();
  assert.equal(
    $('.entity-hero img')?.getAttribute('src'),
    saved,
    'keep the pin while another camera is active',
  );
  enable.resolve(true);
  await turn();
  assert.deepEqual(picked, ['cam1']);
  cctv.setFrame({ cameraId: 'cam1', currentSrc: '/first.jpg', loading: true });
  await nextTick();
  assert.equal($('.entity-hero img')?.getAttribute('src'), saved);
  cctv.setFrame({ cameraId: 'cam1', currentSrc: '/first.jpg', error: true });
  await nextTick();
  assert.equal($('.entity-hero img')?.getAttribute('src'), saved);
  cctv.setFrame({ cameraId: 'cam1', src: '/frame/cam1.jpg', hasFrame: true });
  await nextTick();
  assert.equal($('.entity-hero img')?.getAttribute('src'), '/frame/cam1.jpg');
  assert.equal($('.entity-hero .paused-chip'), null);
  // Camera settings can now open without losing the pin.
  $('#context-tab-camera').click();
  await nextTick();
  await nextTick();
  assert.equal($('#context-tab-camera').getAttribute('aria-selected'), 'true');
  assert.equal(cards.fromPin, true);
  layer.enabled = false;
  layer.records = [];
  notifyLayers();
  await nextTick();
  assert.equal($('#context-tab-camera'), null);
  assert.equal($('#context-tab-inspect').getAttribute('aria-selected'), 'true');
  assert.equal($('.entity-hero img')?.getAttribute('src'), saved);
  layer.enabled = true;
  notifyLayers();
  await nextTick();
  assert.equal(
    $('#context-tab-camera').getAttribute('aria-selected'),
    'false',
    'turning Cameras back on stays on Inspect',
  );
  // A card picked the ordinary way still closes with its layer.
  assert.equal(
    cards.select(
      {
        layerId: 'flights',
        id: 'test01',
        label: 'TEST01',
        lat: 30.3,
        lon: -97.7,
      },
      { follow: false },
    ),
    true,
  );
  assert.equal(cards.fromPin, false);
  flights.enabled = false;
  notifyLayers();
  cards.refresh();
  await nextTick();
  assert.equal(cards.card, null, 'an ordinary pick goes with its layer');
});

test('a stream camera pinned while its video connects keeps its first drawn frame, never a blank one', async (t) => {
  const camera = { id: 'cam9', name: 'US 113 @ US 9', lat: 38.68, lon: -75.4 };
  const snapshot = t.mock.fn(async () => ({
    sourceKind: 'upstream-image',
    url: 'blob:snapshot',
    release() {},
  }));
  const layer = {
    id: 'cctv',
    name: 'Cameras',
    enabled: true,
    records: [camera],
    module: {
      frameUrlForCamera: (id) => ({
        url: `/frame/${id}.svg`,
        readImage: snapshot,
        refreshMs: 10_000,
      }),
      cameraDetails: () => ({
        name: camera.name,
        feedType: 'hls',
        refreshMs: 10_000,
      }),
    },
  };
  const { $, cards, pinia } = fixture(t, [layer]);
  const cctv = useCctvStore(pinia);
  const active = { ...camera, isVideo: true };
  cctv.publish(
    presentCctvPanel(
      {
        enabled: true,
        count: 1,
        cameraIndex: [active],
        activeCameraId: 'cam9',
        activeCamera: active,
      },
      true,
    ),
  );
  await nextTick();
  // The live video's canvas, at home in the camera tools until a card shows it.
  if (!$('#cctv-video')) {
    const home = document.body.appendChild(document.createElement('div'));
    home.id = 'cctv-frame-wrap';
    home.appendChild(document.createElement('canvas')).id = 'cctv-video';
  }
  cctv.setLive(true);
  cctv.setLiveState('waiting');
  const saved = [];
  _setFrameStillCaptureForTest(async ({ shown, url }) => {
    saved.push({ shown: shown?.tagName || null, url });
    return 'data:image/jpeg;base64,DRAWN';
  });
  t.after(() => _setFrameStillCaptureForTest(null));
  cards.select({ layerId: 'cctv', id: 'cam9' }, { fly: false });
  await nextTick();
  await nextTick();
  assert.equal(
    $('#entity-card .cctv-preview__video canvas')?.id,
    'cctv-video',
    'the card shows the live canvas',
  );
  assert.equal(
    $('#entity-card .cctv-preview__wait')?.textContent,
    'Acquiring frame…',
  );
  $('.entity-card__action--pin').click();
  await turn();
  await nextTick();
  assert.deepEqual(
    saved,
    [],
    'nothing saved from a canvas that has drawn nothing',
  );
  $('.entity-card__action--pin').click();
  await nextTick();
  cctv.setLiveState('');
  await turn();
  assert.equal(
    snapshot.mock.callCount(),
    0,
    'unpinning cancels the pending first frame',
  );
  assert.deepEqual(saved, []);
  cctv.setLiveState('waiting');
  $('.entity-card__action--pin').click();
  await nextTick();
  cctv.setLiveState('playing');
  await turn();
  await nextTick();
  assert.deepEqual(
    saved.map((entry) => entry.shown),
    ['CANVAS'],
    'the drawn frame is saved',
  );
  assert.equal(
    usePinnedStore(pinia).stillOf(cards.card.key),
    'data:image/jpeg;base64,DRAWN',
  );
});

test('the card uses a host ride label only for the matching provider item', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'ground-transit',
      name: 'Transit',
      enabled: true,
      records: [{ id: 'bus-1', name: 'Route 8', ...HERE }],
    },
  ]);
  cards.canCockpit = () => true;
  cards.select({ layerId: 'ground-transit', id: 'bus-1' }, { fly: false });
  const cockpit = useCockpitStore(pinia);
  const pose = {
    entryAvailable: true,
    entryLayerId: 'ground-transit',
    entryId: 'bus-1',
    entryFace: { icon: 'directions_bus', label: 'Busfahreransicht' },
  };
  cockpit.publishPresence(pose);
  await nextTick();
  const lead = $('[data-entity-cockpit-entry]');
  assert.match(lead.textContent, /Busfahreransicht/);
  for (const other of [
    { entryId: 'bus-2' },
    { entryId: null },
    { entryLayerId: 'another-layer' },
  ]) {
    cockpit.publishPresence({ ...pose, ...other });
    await nextTick();
    assert.doesNotMatch(lead.textContent, /Busfahreransicht/);
  }
});

test('an open card words its entry button anew when the language changes', async (t) => {
  applicationI18n();
  t.after(() => setLocale('en'));
  const { $, cards } = fixture(t, [
    flightsOn([flight('ride01', HERE.lat, HERE.lon)]),
  ]);
  cards.canCockpit = () => true;
  cards.select({ layerId: 'flights', id: 'ride01' }, { fly: false });
  await nextTick();
  const lead = $('[data-entity-cockpit-entry]');
  assert.match(lead.textContent, /Enter Cockpit/);
  await setLocale('sv');
  await nextTick();
  assert.equal($('[data-entity-cockpit-entry]'), lead);
  assert.match(lead.textContent, /Öppna cockpit/);
});

test('a camera pinned while its video connects never saves another camera picked meanwhile', async (t) => {
  const first = { id: 'cam9', name: 'US 113 @ US 9', lat: 38.68, lon: -75.4 };
  const second = { id: 'cam10', name: 'US 13 @ SR 1', lat: 38.7, lon: -75.5 };
  const layer = {
    id: 'cctv',
    name: 'Cameras',
    enabled: true,
    records: [first, second],
    module: {
      frameUrlForCamera: (id) => cameraFrameFixture(`/frame/${id}.svg`),
      cameraDetails: (id) => ({ name: id, feedType: 'hls', refreshMs: 10_000 }),
    },
  };
  const { $, cards, pinia } = fixture(t, [layer]);
  const cctv = useCctvStore(pinia);
  const activate = (camera) => {
    const active = { ...camera, isVideo: true };
    cctv.publish(
      presentCctvPanel(
        {
          enabled: true,
          count: 2,
          cameraIndex: [active],
          activeCameraId: camera.id,
          activeCamera: active,
        },
        true,
      ),
    );
  };
  activate(first);
  await nextTick();
  if (!$('#cctv-video')) {
    const home = document.body.appendChild(document.createElement('div'));
    home.id = 'cctv-frame-wrap';
    home.appendChild(document.createElement('canvas')).id = 'cctv-video';
  }
  cctv.setLive(true);
  cctv.setLiveState('waiting');
  const saved = [];
  _setFrameStillCaptureForTest(async ({ shown, url }) => {
    saved.push({ shown: shown?.tagName || null, url });
    return shown
      ? 'data:image/jpeg;base64,DRAWN'
      : `data:image/jpeg;base64,${btoa(url)}`;
  });
  t.after(() => _setFrameStillCaptureForTest(null));
  cards.select({ layerId: 'cctv', id: 'cam9' }, { fly: false });
  await nextTick();
  await nextTick();
  const pinKey = cards.card.key;
  $('.entity-card__action--pin').click();
  await turn();
  await nextTick();
  assert.deepEqual(saved, [], 'waiting for the first camera to draw');
  // The second camera is picked and draws before the first one did.
  activate(second);
  cards.select({ layerId: 'cctv', id: 'cam10' }, { fly: false });
  await nextTick();
  await nextTick();
  cctv.setLiveState('playing');
  await turn();
  await nextTick();
  assert.deepEqual(
    saved,
    [{ shown: null, url: '/frame/cam9.svg' }],
    'the first camera’s own frame is read instead',
  );
  assert.equal(
    usePinnedStore(pinia).stillOf(pinKey),
    `data:image/jpeg;base64,${btoa('/frame/cam9.svg')}`,
  );
});

test('a delayed camera capture cannot overwrite a replacement pin', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [{ id: 'cam1', name: 'I-35', ...HERE }],
      module: {
        frameUrlForCamera: () => cameraFrameFixture('/frame/cam1.jpg'),
      },
    },
  ]);
  const pinned = usePinnedStore(pinia);
  const first = Promise.withResolvers();
  let reads = 0;
  _setFrameStillCaptureForTest(() =>
    ++reads === 1 ? first.promise : Promise.resolve('new still'),
  );
  t.after(() => _setFrameStillCaptureForTest(null));
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  const button = () => $('.entity-card__action--pin').click();
  button();
  await turn();
  assert.equal(reads, 1);
  button();
  await nextTick();
  button();
  await turn();
  assert.equal(pinned.stillOf(cards.card.key), 'new still');
  first.resolve('old still');
  await turn();
  assert.equal(pinned.stillOf(cards.card.key), 'new still');
});

test('a pinned camera is a still: its tile keeps the frame it had when pinned and nothing re-reads it', async (t) => {
  let frame = '/frame/cam1-a.jpg';
  const reads = [];
  const layer = {
    id: 'cctv',
    name: 'Cameras',
    enabled: true,
    records: [{ id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 }],
    module: {
      frameUrlForCamera: (id) => {
        reads.push(id);
        return cameraFrameFixture(frame);
      },
    },
  };
  const { $, cards, pinia } = fixture(t, [layer]);
  const pinned = usePinnedStore(pinia);
  _setFrameStillCaptureForTest(
    async ({ url }) => `data:image/jpeg;base64,${btoa(url)}`,
  );
  t.after(() => _setFrameStillCaptureForTest(null));
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  $('.entity-card__action--pin').click();
  t.after(() => pinned.unpin('cctv:cam1'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  cards.clear();
  frame = '/frame/cam1-b.jpg';
  pinned.show('pinned');
  await nextTick();
  reads.length = 0;
  const still = $('.pinned-grid__frame').getAttribute('src');
  assert.equal(
    still,
    `data:image/jpeg;base64,${btoa('/frame/cam1-a.jpg')}`,
    'the frame it had when pinned, saved',
  );
  assert.doesNotMatch(
    still,
    /^\/frame\//,
    'never a URL that would fetch a newer frame',
  );
  assert.equal(Boolean($('.pinned-grid__live')), false, 'no live dot');
  await nextTick();
  assert.deepEqual(reads, [], 'the grid asks for no frame');
});

test('Clear all unpins everything at once, and Undo puts every pin back with its still', async (t) => {
  const { $, pinia } = fixture(t, [flightsOn([])]);
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'place:a',
    kind: 'place',
    title: 'Zilker Park',
    icon: 'location_on',
    identity: { layerId: 'place', id: 'a' },
    still: '/still/a.png',
  });
  pinned.pin({
    key: 'place:b',
    kind: 'place',
    title: 'Barton Springs',
    icon: 'location_on',
    identity: { layerId: 'place', id: 'b' },
    still: '/still/b.png',
  });
  pinned.show('pinned');
  await nextTick();
  assert.match($('.pinned-grid__head').textContent, /Pinned · 2\s*Clear all/);
  $('.pinned-grid__clear').click();
  await nextTick();
  assert.equal(pinned.pins.length, 0);
  assert.equal(
    $('#context-tab-pinned'),
    null,
    'the Pinned tab goes with the last pin',
  );
  assert.match($('.pin-undo-notice').textContent, /Unpinned 2 items/);
  $('.pin-undo-notice button').click();
  await nextTick();
  assert.deepEqual(
    pinned.pins.map((pin) => pin.key),
    ['place:a', 'place:b'],
    'back, in order',
  );
  assert.equal(pinned.stillOf('place:b'), '/still/b.png');
});

/**
 * Context with Radio off and its station KUT pinned on the Pinned tab. The
 * omnibar's setLayer records any attempt to turn a layer on; none is made
 * (`listed: false` leaves the station out of the catalogue).
 */
async function radioOffWithPinnedStation(t, { listed = true } = {}) {
  _resetPinnedStationForTest();
  t.after(() => _resetPinnedStationForTest());
  const radio = radioLayer();
  radio.emit({ enabled: false, presentationActive: false, selected: null });
  if (!listed) {
    const play = radio.playStation;
    radio.playStation = (id) =>
      id === 'kut' ? (radio.calls.push(['play', id]), false) : play(id);
  }
  const row = { id: 'radio', name: 'Radio', enabled: false, records: [] };
  const fixed = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)]), row]);
  const { cards, pinia } = fixed;
  const dm = cards.layerModule;
  cards.layerModule = (id) => (id === 'radio' ? radio : dm(id));
  cards.setView({ center: HERE, heightM: 40_000 });
  const turnedOn = [];
  useOmnibarStore(pinia).connect({
    layers: () => [],
    setLayer: async (...args) => turnedOn.push(args),
  });
  t.after(() => useOmnibarStore(pinia).connect(null));
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'radio:kut',
    kind: 'station',
    title: 'KUT 90.5',
    icon: 'radio',
    identity: { layerId: 'radio', id: 'kut' },
  });
  t.after(() => pinned.unpin('radio:kut'));
  pinned.show('pinned');
  // Context finds the Radio layer on its next look.
  await nextTick();
  await turn();
  await nextTick();
  return { ...fixed, radio, row, pinned, turnedOn };
}

const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await turn();
    await nextTick();
  }
};

test('with Radio off, tapping a pinned station plays it and leaves Radio off; its tile and the mini player go live', async (t) => {
  const { $, radio, row, pinned, turnedOn } =
    await radioOffWithPinnedStation(t);
  assert.equal(
    $('.pinned-grid .paused-chip').getAttribute('title'),
    'Radio off',
  );
  const tile = $('.pinned-grid__open');
  assert.equal(tile.getAttribute('title'), 'Play KUT 90.5');
  assert.match(
    $('.pinned-grid').textContent,
    /broadcasters, who see your IP address/,
  );
  assert.match($('.pinned-grid').textContent, /Tap a station to play it/);
  tile.click();
  await settle();
  assert.deepEqual(
    radio.calls.at(-1),
    ['play', 'kut'],
    'played from the catalogue',
  );
  assert.deepEqual(turnedOn, [], 'nothing turned on');
  assert.equal(row.enabled, false);
  assert.equal(radio.state().enabled, false);
  assert.equal(pinned.tab, 'pinned', 'Pinned stays: there is no station list');
  radio.emit({ audioState: 'playing' });
  await nextTick();
  assert.equal($('.pinned-grid .feed-dot').dataset.state, 'live');
  assert.equal($('.radio-mini .feed-dot').dataset.state, 'live');
});

test('a pinned station whose stream fails shows the error in the mini player and its tile', async (t) => {
  const { $, radio } = await radioOffWithPinnedStation(t);
  $('.pinned-grid__open').click();
  await settle();
  radio.emit({
    audioState: 'error',
    audioError: 'Broadcaster stream is unavailable or blocked by the browser.',
  });
  await nextTick();
  assert.match(
    $('.pinned-grid .paused-chip').getAttribute('title'),
    /unavailable or blocked/,
  );
  assert.match(
    $('.radio-mini').textContent,
    /KUT 90\.5/,
    'the player stays to say so',
  );
  assert.equal($('.radio-mini .feed-dot').dataset.state, 'lost');
  assert.match(
    $('.radio-mini__name').getAttribute('title'),
    /unavailable or blocked/,
  );
});

test('with only a pin and Radio off, the mini player is ready to play the pinned station in one tap, Radio left off', async (t) => {
  const { $, radio, turnedOn, close } = await radioOffWithPinnedStation(t);
  close();
  await nextTick();
  const mini = $('.radio-mini');
  assert.ok(mini, 'the pinned station keeps the player');
  assert.match(mini.textContent, /KUT 90\.5/);
  assert.equal(mini.getAttribute('aria-label'), 'Radio station');
  assert.equal(mini.querySelector('.feed-dot'), null, 'ready, not paused');
  assert.deepEqual(
    miniControls($),
    MINI_CONTROLS.map(() => true),
    'every control is there',
  );
  assert.equal($('.radio-mini__pin').getAttribute('aria-pressed'), 'true');
  $('.radio-mini__play').click();
  await settle();
  assert.deepEqual(radio.calls.at(-1), ['play', 'kut']);
  assert.deepEqual(turnedOn, []);
  assert.equal(radio.state().enabled, false);
  radio.emit({ audioState: 'playing' });
  await nextTick();
  assert.equal($('.radio-mini .feed-dot').dataset.state, 'live');
});

test('with Local receiver chosen the mini player offers no pinned station; back on the internet stations it does', async (t) => {
  const { $, radio, close } = await radioOffWithPinnedStation(t);
  close();
  await nextTick();
  assert.ok($('.radio-mini'), 'ready to play the pin');
  radio.emit({ source: 'local', localReceiver: true });
  await nextTick();
  assert.equal($('.radio-mini'), null, 'only the local receiver');
  radio.emit({ source: 'internet', localReceiver: false });
  await nextTick();
  assert.match($('.radio-mini').textContent, /KUT 90\.5/);
});

test('with Radio off, Previous and Next step without turning Radio on, and are disabled with nothing to step through', async (t) => {
  const { $, radio, turnedOn, close } = await radioOffWithPinnedStation(t);
  close();
  await nextTick();
  $('[aria-label="Next filtered station"]').click();
  $('[aria-label="Previous filtered station"]').click();
  assert.deepEqual(radio.calls.slice(-2), [
    ['step', 1],
    ['step', -1],
  ]);
  assert.deepEqual(turnedOn, []);
  radio.emit({ filteredCount: 0 });
  await nextTick();
  const next = $('.radio-mini [aria-label="Next filtered station"]');
  const previous = $('.radio-mini [aria-label="Previous filtered station"]');
  assert.ok(next && previous, 'still there');
  assert.equal(next.disabled, true);
  assert.equal(previous.disabled, true);
});

test('with Radio off, Next on a paused pinned station shows the station stepped to, ready to play, and Play plays it', async (t) => {
  const { $, radio, close } = await radioOffWithPinnedStation(t);
  close();
  await nextTick();
  // As the layer steps with Radio off: a paused stream of the station left
  // behind is let go, and the selection moves on.
  radio.stepStationWhileOff = (direction) => {
    radio.calls.push(['step', direction]);
    radio.emit({
      audioState: 'stopped',
      playingStationId: null,
      selected: radio.stations[1],
    });
    return true;
  };
  $('.radio-mini__play').click();
  await settle();
  radio.emit({ audioState: 'playing' });
  await nextTick();
  $('.radio-mini__play').click();
  await nextTick();
  assert.equal(
    $('.radio-mini').getAttribute('aria-label'),
    'Radio playback: Paused',
  );
  assert.match($('.radio-mini').textContent, /KUT 90\.5/);
  $('[aria-label="Next filtered station"]').click();
  await nextTick();
  assert.match(
    $('.radio-mini').textContent,
    /KUTX 98\.9/,
    'the station stepped to',
  );
  assert.doesNotMatch($('.radio-mini').textContent, /KUT 90\.5/);
  assert.equal(
    $('.radio-mini').getAttribute('aria-label'),
    'Radio station',
    'ready to play',
  );
  $('.radio-mini__play').click();
  await nextTick();
  assert.deepEqual(
    radio.calls.at(-1),
    ['play', 'kutx'],
    'Play plays it, not the pin',
  );
});

test('the mini player’s name says what it is doing: playing, loading, paused or unavailable', async (t) => {
  const { $, radio } = await radioOnWithList(t);
  const label = () => $('.radio-mini').getAttribute('aria-label');
  const heading = () =>
    $('[data-list-card=radio] .view-context__block-name').textContent;
  assert.equal(label(), 'Radio playing');
  assert.equal(heading(), 'Radio · now playing');
  radio.emit({ audioState: 'loading' });
  await nextTick();
  assert.equal(label(), 'Radio playback: Loading');
  assert.equal(heading(), 'Radio');
  radio.emit({ audioState: 'paused' });
  await nextTick();
  assert.equal(label(), 'Radio playback: Paused');
  assert.equal(heading(), 'Radio');
  radio.emit({ audioState: 'error' });
  await nextTick();
  assert.equal(label(), 'Radio playback: Broadcaster stream unavailable');
  assert.equal(heading(), 'Radio');
  radio.emit({ audioState: 'stopped', playingStationId: null });
  await nextTick();
  assert.equal(label(), 'Radio station');
  assert.equal(heading(), 'Radio');
});

test('a pinned station plays on (or stays paused) through Radio off, Clear all, Context closing, tabs, another pick and camera moves', async (t) => {
  const { $, radio, cards, pinned, close } = await radioOffWithPinnedStation(t);
  radio.emit({ enabled: true, presentationActive: true });
  radio.playStation('kut');
  radio.emit({ audioState: 'playing' });
  await nextTick();
  const before = radio.calls.length;
  const live = () => {
    assert.equal(radio.state().audioState, 'playing');
    assert.equal($('.radio-mini .feed-dot').dataset.state, 'live');
  };
  radio.turnOff(); // Radio off, or Clear all
  await settle();
  live();
  pinned.show('inspect');
  await nextTick();
  pinned.show('pinned');
  await nextTick();
  live();
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  live();
  cards.setView({ center: { lat: 31, lon: -98 }, heightM: 90_000 });
  await settle();
  live();
  close();
  await nextTick();
  live();
  assert.deepEqual(radio.calls.slice(before), [], 'no pause, stop or replay');
  // Paused, it stays paused through Radio off.
  radio.pause();
  radio.turnOff();
  await settle();
  assert.equal(radio.state().audioState, 'paused');
  assert.equal($('.radio-mini .feed-dot').dataset.state, 'paused');
});

test('a pinned station the catalogue does not hold says so on its tile', async (t) => {
  const { $, radio, close } = await radioOffWithPinnedStation(t, {
    listed: false,
  });
  $('.pinned-grid__open').click();
  await settle();
  assert.deepEqual(radio.calls.at(-1), ['play', 'kut']);
  assert.match(
    $('.pinned-grid .paused-chip').getAttribute('title'),
    /KUT 90\.5 is not in the station directory right now/,
  );
  close();
  await nextTick();
  $('.radio-mini__play').click();
  await nextTick();
  assert.match(
    $('.radio-mini [role="status"]')?.textContent || '',
    /KUT 90\.5 is not in the station directory right now/,
  );
  radio.emit({ selected: radio.stations[1] });
  await nextTick();
  assert.equal($('.radio-mini [role="status"]'), null);
});

test('with Radio on, tapping a pinned station plays it on Inspect without touching the layer', async (t) => {
  _resetPinnedStationForTest();
  t.after(() => _resetPinnedStationForTest());
  const radio = radioLayer();
  const { cards, pinia } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
    { id: 'radio', name: 'Radio', enabled: true, records: [] },
  ]);
  const dm = cards.layerModule;
  cards.layerModule = (id) => (id === 'radio' ? radio : dm(id));
  const turnedOn = [];
  useOmnibarStore(pinia).connect({
    layers: () => [],
    setLayer: async (...args) => turnedOn.push(args),
  });
  t.after(() => useOmnibarStore(pinia).connect(null));
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'radio:kutx',
    kind: 'station',
    title: 'KUTX 98.9',
    icon: 'radio',
    identity: { layerId: 'radio', id: 'kutx' },
  });
  t.after(() => pinned.unpin('radio:kutx'));
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  await turn();
  pinned.show('pinned');
  await nextTick();
  radio.emit({ source: 'local' });
  await nextTick();
  const tile = document.querySelector('.pinned-grid__open');
  tile.focus();
  tile.click();
  await settle();
  assert.equal(pinned.tab, 'pinned');
  assert.equal(cards.card?.identity.id, 'test01');
  assert.equal(document.activeElement === tile, true);
  assert.match(
    document.querySelector('.pinned-grid [role="status"]')?.textContent || '',
    /Internet stations/,
  );
  assert.equal(
    radio.calls.some(([action]) => action === 'play'),
    false,
  );
  radio.emit({ source: 'internet' });
  await nextTick();
  document.querySelector('.pinned-grid__open').click();
  await settle();
  assert.deepEqual(turnedOn, []);
  assert.equal(pinned.tab, 'inspect');
  assert.equal(cards.card, null, 'the pick is let go for the station list');
  assert.deepEqual(radio.calls.at(-1), ['play', 'kutx']);
});

test('with nothing on, display-only tiles show what free layers would show, worldwide and last known', async (t) => {
  // Ages are read against a clock held still, not the live one.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 30, 17, 30) });
  const satellites = {
    id: 'satellites',
    name: 'Satellites',
    enabled: false,
    records: [],
    stats: {},
  };
  const asked = [];
  const flights = {
    ...flightsOn([]),
    enabled: false,
    stats: { sourceUnavailable: true },
  };
  const fetchImpl = async (url) => {
    asked.push(String(url));
    if (String(url).includes('/api/layer-counts'))
      return new Response(
        JSON.stringify({
          now: Date.now(),
          counts: [
            {
              layerId: 'satellites',
              count: 1272,
              at: Date.now() - 2 * 3600_000,
            },
            { layerId: 'cctv', count: 7350, at: Date.now() - 60_000 },
            { layerId: 'flights', count: 600, at: Date.now() - 60_000 },
            { layerId: 'traffic', count: 99, at: Date.now() },
            { layerId: 'local-firms', count: 38, at: null },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    return new Response('', { status: 503 });
  };
  const { $, cards, notifyLayers } = fixture(
    t,
    [satellites, flights, { id: 'local-firms', enabled: false, records: [] }],
    { fetchImpl },
  );
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  await turn();
  await nextTick();
  const tiles = () => [
    ...document.querySelectorAll(
      '.view-context__tiles--counts .view-context__tile',
    ),
  ];
  assert.deepEqual(
    tiles().map((tile) => tile.dataset.countLayer),
    ['satellites', 'local-firms'],
    'registered free layers only',
  );
  assert.match(tiles()[0].textContent, /1,272/);
  assert.match(tiles()[1].textContent, /Fire detections/);
  assert.match(tiles()[1].title, /last 24 h/);
  assert.doesNotMatch(
    tiles()[0].textContent,
    /≈/,
    'an old count is marked by its age, not a sign',
  );
  assert.match(tiles()[0].textContent, /2 h(?! ago)/);
  t.after(() => worldClock.goLive());
  worldClock.pause();
  worldClock.seek(Date.now() - 3_600_000);
  await nextTick();
  assert.match(
    tiles()[0].querySelector('.view-context__tile-age').textContent,
    /\bLive · 2 h\b/,
  );
  assert.equal(tiles()[1].querySelector('strong').textContent, '38');
  assert.match(
    tiles()[1].textContent,
    /\bLive\b/,
    'an undated worldwide count says Live too',
  );
  worldClock.goLive();
  await nextTick();
  assert.doesNotMatch(tiles()[0].textContent, /Live/);
  assert.doesNotMatch(tiles()[1].textContent, /Live/);
  // These layers are off: each says Off.
  assert.match(tiles()[0].textContent, /\bOff\b/);
  assert.equal(
    document.querySelector('.view-context__tiles--counts button'),
    null,
    'display only',
  );
  assert.match($('.view-context__label').textContent, /Worldwide, last known/);
  assert.doesNotMatch($('.view-context').textContent, /No live requests/);
  assert.match($('.view-context__camera').textContent, /Camera height/);
  assert.equal(
    [
      ...document.querySelectorAll(
        '.view-context__tiles--facts .view-context__tile-name',
      ),
    ].some((node) => /^Camera$/.test(node.textContent)),
    false,
    'not a squeezed tile',
  );
  assert.ok($('.view-context__pointer'), 'the link to Data Layers stays');
  assert.equal(
    asked.filter((url) => url.includes('/api/layer-counts')).length,
    1,
  );
  satellites.enabled = true;
  satellites.stats = {
    count: 1300,
    lastUpdate: Date.now(),
  };
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(
    $('.view-context__block[data-layer="satellites"] strong').textContent,
    '0',
    'the enabled satellite layer has no loaded records in this fixture',
  );
  satellites.enabled = false;
  notifyLayers();
  await settleInspectorIndex();
  // Its kept load stays, marked Loaded, as in Data Layers.
  assert.match(tiles()[0].textContent, /1,300 Loaded/);
  assert.equal(
    asked.filter((url) => url.includes('/api/layer-counts')).length,
    1,
    'no second ask',
  );
});

test('a count placeholder beside a remembered count never says Live in replay', async (t) => {
  t.after(() => worldClock.goLive());
  const { $, cards, notifyLayers, pinia } = fixture(
    t,
    [
      { id: 'flights', name: 'Flights', enabled: false },
      { id: 'military', name: 'Military Flights', enabled: false },
    ],
    { useInspector: true, getCounts: async () => ({ counts: [] }) },
  );
  const now = Date.now();
  lastLoadedCounts.set('military', { count: 265, at: now, seenAt: now });
  notifyLayers();
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  worldClock.pause();
  worldClock.seek(now - 3_600_000);
  await nextTick();
  assert.match($('[data-count-layer="military"]').textContent, /265.*Loaded/);
  assert.doesNotMatch(
    $('[data-count-layer="military"]').textContent,
    /\bLive\b/,
  );
  const flights = () => $('[data-count-layer="flights"]');
  assert.equal(flights().querySelector('strong').textContent, '—');
  assert.doesNotMatch(flights().textContent, /\bLive\b/);

  const counts = useLayerCountsStore(pinia);
  counts.publish({
    ...counts.state,
    counts: { flights: { count: 950, at: now } },
  });
  await nextTick();
  assert.match(flights().textContent, /\bLive\b/);
  assert.doesNotMatch(
    $('[data-count-layer="military"]').textContent,
    /\bLive\b/,
  );

  worldClock.goLive();
  await nextTick();
  assert.doesNotMatch(flights().textContent, /\bLive\b/);
});

test('a Satellites layer that is on gets no worldwide summary tile', async (t) => {
  const satellites = {
    id: 'satellites',
    enabled: true,
    name: 'Satellites',
    records: [
      { id: '1', name: 'One', ...HERE },
      { id: '2', name: 'Two', ...HERE },
    ],
  };
  const fetchImpl = async (url) =>
    String(url).includes('/api/layer-counts')
      ? Response.json({
          now: Date.now(),
          counts: [{ layerId: 'satellites', count: 1272, at: Date.now() }],
        })
      : new Response('', { status: 503 });
  const { $, cards, notifyLayers } = fixture(t, [satellites], { fetchImpl });
  cards.setView(localView());
  await settleInspectorIndex();
  await turn();
  await nextTick();
  const tile = () =>
    $('.view-context__tiles--counts [data-count-layer="satellites"]');
  assert.ok(!tile(), 'the enabled Satellites layer has no worldwide tile');
  assert.ok($('.layer-card[data-layer="satellites"]'));
  satellites.enabled = false;
  notifyLayers();
  await settleInspectorIndex();
  assert.match(tile().textContent, /1,272/);
});

test('opening the Vessels tile shows the same capped poll total on the globe card', async (t) => {
  const id = 'ais-live-vessels';
  const now = Date.now();
  const vessels = {
    id,
    name: 'Vessels',
    enabled: true,
    records: [{ id: 'boat01', mmsi: 'boat01', name: 'BOAT', ...HERE }],
    stats: {},
  };
  const { $, cards, pinia, notifyLayers } = fixture(t, [vessels]);
  const counts = useLayerCountsStore(pinia);
  counts.publish({
    ...counts.state,
    counts: { [id]: { count: 11900, at: now - 1000 } },
  });
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex({ fold: true });
  vessels.stats = {
    count: 12000,
    capped: true,
    totalCount: 14500,
    totalCountWorldwide: true,
    lastUpdate: now,
  };
  notifyLayers();
  await settleInspectorIndex({ fold: true });
  const tile = $('[data-count-layer="ais-live-vessels"]');
  assert.equal(tile.querySelector('strong').textContent, '14,500');
  tile.click();
  await nextTick();
  const card = $('.layer-card[data-layer="ais-live-vessels"]');
  assert.equal(
    card.querySelector('[aria-expanded]').getAttribute('aria-expanded'),
    'true',
  );
  assert.equal(card.querySelector('strong').textContent, '14,500');
  assert.match(card.getAttribute('aria-label'), /Total.*14,500/);
});

test('a capped Vessels layer tile shows the worldwide total and how many are shown', async (t) => {
  const now = Date.now();
  const vessels = {
    id: 'ais-live-vessels',
    enabled: true,
    name: 'Vessels',
    stats: {
      count: 12000,
      lastUpdate: now,
      capped: true,
      totalCount: 215047,
      totalCountWorldwide: true,
    },
  };
  const worldwide = 200000;
  const radio = { id: 'radio', name: 'Radio', enabled: false, stats: {} };
  const { $, cards, notifyLayers, notifyLayerActivity } = fixture(
    t,
    [vessels, radio],
    {
      fetchImpl: async (url) =>
        String(url).includes('/api/layer-counts')
          ? Response.json({
              now,
              counts: [
                { layerId: 'ais-live-vessels', count: worldwide, at: now },
              ],
            })
          : new Response('', { status: 503 }),
    },
  );
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  await turn();
  await nextTick();
  const tile = () =>
    $('.view-context__tiles--counts [data-count-layer="ais-live-vessels"]');
  assert.match(tile().querySelector('strong').textContent, /^215,047$/);
  assert.match(
    tile().querySelector('.view-context__tile-age').textContent,
    /^Worldwide · 12K shown( · |$)/,
  );
  lastLoadedCounts.set('radio', { count: 750, at: now, seenAt: now });
  notifyLayers();
  await settleInspectorIndex();
  await nextTick();
  assert.match($('[data-count-layer="radio"]').textContent, /Loaded/);
  assert.match(
    tile().querySelector('.view-context__tile-age').textContent,
    /Worldwide · 12K shown/,
  );
  // The first panel event after the filter refill window still updates Context.
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  notifyLayers({ type: 'params', layerId: vessels.id });
  await settleInspectorIndex();
  await nextTick();
  clock += 11000;
  vessels.stats = { ...vessels.stats, cappedShownCount: 9000 };
  notifyLayerActivity({ type: 'panel', layerId: vessels.id });
  await nextTick();
  assert.match(tile().textContent, /9K shown/);

  vessels.stats = {
    ...vessels.stats,
    cappedShownCount: 11995,
    totalCount: 11998,
  };
  notifyLayerActivity({ type: 'panel', layerId: vessels.id });
  await nextTick();
  assert.equal(tile().querySelector('strong').textContent, '11,998');
  assert.match(tile().textContent, /11,995 shown/);

  vessels.stats = { ...vessels.stats, cappedShownCount: 0 };
  notifyLayerActivity({ type: 'panel', layerId: vessels.id });
  await nextTick();
  assert.match(tile().textContent, /Worldwide · 0 shown/);

  // A cut without its own total keeps the summary as a last-known total.
  vessels.stats = {
    count: 12000,
    lastUpdate: now,
    capped: true,
    totalCountWorldwide: true,
  };
  notifyLayers();
  await settleInspectorIndex();
  await nextTick();
  assert.match(tile().querySelector('strong').textContent, /^200,000$/);
  assert.doesNotMatch(tile().textContent, /shown/);

  vessels.stats = { count: 12000, lastUpdate: now };
  notifyLayers();
  await settleInspectorIndex();
  await nextTick();
  assert.match(tile().querySelector('strong').textContent, /^200,000$/);
  assert.doesNotMatch(tile().textContent, /shown/);
});

function isolateLoadedCounts(t) {
  const key = 'gevLastLoadedCounts';
  for (const name of [key, `${key}.v2`]) {
    const saved = localStorage.getItem(name);
    localStorage.removeItem(name);
    t.after(() => {
      if (saved === null) localStorage.removeItem(name);
      else localStorage.setItem(name, saved);
    });
  }
  return key;
}

test('an open Satellites tile follows another tab’s load and confirmed zero', async (t) => {
  const key = isolateLoadedCounts(t);
  const id = 'satellites';
  const now = Date.now();
  const { $, cards, pinia } = fixture(t, [
    { id, name: 'Satellites', enabled: false },
  ]);
  const core = {
    count: 1300,
    at: now - 6 * 60_000,
    seenAt: now - 6 * 60_000,
    complete: true,
  };
  lastLoadedCounts.set(id, core);
  const counts = useLayerCountsStore(pinia);
  counts.publish({
    ...counts.state,
    counts: { [id]: { count: 1272, at: now } },
  });
  cards.setView(localView());
  await nextTick();
  const tile = () => $('[data-count-layer="satellites"]').textContent;
  assert.match(tile(), /1,300 Loaded/);

  // Only the receiving tab listens for these writes.
  const listen = t.mock.method(globalThis, 'addEventListener', () => {});
  const { lastLoadedCounts: other } = await import('./contextLists.js?writer');
  listen.mock.restore();
  const receive = async (newValue) => {
    dispatchEvent(new StorageEvent('storage', { key, newValue }));
    await nextTick();
  };
  const dense = { ...core, count: 3200, seenAt: now - 5 * 60_000 - 1200 };
  other.set(id, dense);
  const load = localStorage.getItem(key);
  await receive(load);
  assert.match(tile(), /3,200 Loaded/);
  assert.deepEqual(lastLoadedCounts.recent(id), dense);
  // Older tabs saved degraded positive reads without a completeness flag.
  const legacy = JSON.stringify({
    [id]: { count: 610, at: now - 1200, seenAt: now - 1200 },
  });
  localStorage.setItem(key, legacy);
  await receive(legacy);
  assert.match(tile(), /3,200 Loaded/);
  assert.deepEqual(JSON.parse(localStorage.getItem(key))[id], dense);
  const zero = JSON.stringify({
    [id]: { count: 0, at: now - 1000, seenAt: now },
  });
  localStorage.setItem(key, zero);
  await receive(zero);
  assert.match(tile(), /1,272/);
  assert.doesNotMatch(tile(), /Loaded/);
  await receive(load);
  assert.equal(lastLoadedCounts.recent(id), null);
});

test('an unusable core group keeps the last complete Satellites count after Starlink loads', async (t) => {
  isolateLoadedCounts(t);
  const viewer = { scene: {} };
  const manager = new LayerLifecycle(viewer);
  const ids = new Map();
  let invalid = false;
  const layer = createApplicationSatellites({
    source: {
      async readGroup(group) {
        if (!ids.has(group)) ids.set(group, 25545 + ids.size);
        const bad = invalid && group === 'visual';
        return {
          ok: true,
          stale: false,
          text: satelliteTle(ids.get(group), bad),
        };
      },
    },
  });
  manager.register(layer);
  t.after(() => manager.destroyAll());
  const { $, cards, replaceManager } = fixture(t, [], {
    useInspector: true,
    viewer,
    draw: fakeDrawPort(),
    frame: fakeSceneFrame(viewer),
  });
  replaceManager(manager);
  cards.setView(localView());
  await manager.setEnabled('satellites', true);
  manager.setLayerParams('satellites', { catalog: 'dense' });
  await t.waitFor(() =>
    assert.equal(lastLoadedCounts.recent('satellites')?.count, 13),
  );
  invalid = true;
  await manager.refreshLayer('satellites');
  await t.waitFor(() => assert.equal(layer.getStats().count, 12));
  assert.equal(layer.getStats().status, 'nominal');
  await manager.setEnabled('satellites', false, { origin: 'user' });
  await settleInspectorIndex();
  assert.match($('[data-count-layer="satellites"]').textContent, /13 Loaded/);
});

test('Satellites turned off after loading while Inspect is hidden keep their load over a newer summary', async (t) => {
  const key = isolateLoadedCounts(t);
  const now = Date.now();
  const coreAt = now - 40 * 60_000;
  const viewer = { scene: {} };
  const manager = new LayerLifecycle(viewer);
  const layer = createApplicationSatellites({
    source: {
      async readGroup(group) {
        // All core groups share one satellite. Starlink adds a second.
        const id = group === 'starlink' ? 25546 : 25545;
        return { ok: true, text: satelliteTle(id) };
      },
    },
  });
  manager.register(layer);
  t.after(() => manager.destroyAll());
  const fetchImpl = async (url) =>
    String(url).includes('/api/layer-counts')
      ? Response.json({
          now,
          counts: [
            { layerId: 'satellites', count: 1303, at: now - 15 * 60_000 },
          ],
        })
      : new Response('', { status: 503 });
  const { $, cards, pinia, replaceManager } = fixture(t, [], {
    fetchImpl,
    viewer,
    draw: fakeDrawPort(),
    frame: fakeSceneFrame(viewer),
  });
  replaceManager(manager);
  cards.setView(localView());
  await settleInspectorIndex();
  const pinned = usePinnedStore(pinia);
  const pin = placePin(placeIdentity(HERE), 'Austin');
  pinned.pin(pin);
  t.after(() => pinned.unpin(pin.key));
  pinned.show('pinned');
  await nextTick();
  assert.equal($('#context-tab-pinned').getAttribute('aria-selected'), 'true');

  const clock = t.mock.method(Date, 'now', () => coreAt);
  assert.equal(await manager.setEnabled('satellites', true), true);
  assert.equal(lastLoadedCounts.recent('satellites')?.count, 1);
  // Another tab finishes its core poll before this tab loads Starlink.
  const oldValue = localStorage.getItem(key);
  const otherAt = coreAt + 60_000;
  clock.mock.mockImplementation(() => otherAt);
  const listen = t.mock.method(globalThis, 'addEventListener', () => {});
  const other = await import('./contextLists.js?otherCore');
  listen.mock.restore();
  other.recordLoadedCounts(
    [
      {
        id: 'satellites',
        enabled: true,
        stats: { count: 1, lastUpdate: otherAt },
      },
    ],
    () => true,
  );
  const newValue = localStorage.getItem(key);
  dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }));
  assert.equal(lastLoadedCounts.recent('satellites').at, otherAt);
  assert.equal(
    manager.setLayerParams('satellites', { catalog: 'dense' }),
    true,
  );
  // Finish outside the filter refill window, while Inspect is still hidden.
  clock.mock.restore();
  await t.waitFor(() => assert.equal(layer.getStats().count, 2));
  assert.equal(lastLoadedCounts.recent('satellites')?.count, 2);
  assert.equal(JSON.parse(localStorage.getItem(key)).satellites.count, 2);
  assert.equal(
    await manager.setEnabled('satellites', false, { origin: 'user' }),
    true,
  );
  pinned.show('inspect');
  await settleInspectorIndex();
  await turn();
  await nextTick();
  assert.equal(
    manager.getAll().find(({ id }) => id === 'satellites').enabled,
    false,
  );
  const tile = $(
    '.view-context__tiles--counts [data-count-layer="satellites"]',
  );
  assert.equal(
    tile.querySelector('.view-context__tile-on').textContent.trim(),
    'Off',
  );
  assert.equal(useLayerCountsStore(pinia).state.counts.satellites?.count, 1303);
  assert.match(tile.textContent, /2 Loaded/);
  assert.match(tile.textContent, /40 min/);
  const panel = await readPanelContext(cards, {
    ...panelReadOptions(),
    counts: useLayerCountsStore(pinia),
    lastLoaded: lastLoadedCounts,
  });
  const exported = panel.view?.countTiles?.find(
    (entry) => entry.layerId === 'satellites',
  );
  assert.equal(exported?.count, 2);
  assert.equal(exported?.scope, 'loaded');
  assert.ok(Math.abs(exported.ageMs - 40 * 60_000) < 60_000);
});

test('count tiles keep the On/Off badge on its own line and name the layer in the title', async (t) => {
  const { cards } = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])]);
  t.after(() => setLocale('en'));
  setLocale('ru');
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  await nextTick();
  const tiles = document.querySelectorAll(
    '.view-context__tiles--counts [data-count-layer]',
  );
  assert.ok(tiles.length);
  for (const tile of tiles) {
    const name = tile.querySelector('.view-context__tile-name');
    const label = name.querySelector('.view-context__tile-label');
    assert.ok(label?.textContent.trim());
    assert.ok(
      tile.querySelector('.view-context__tile-on').parentElement === tile,
    );
    assert.ok(name.lastElementChild === label);
    assert.ok(tile.title.startsWith(label.textContent));
  }
});

test('empty Context puts Flights, Satellites and Cameras first, then cached counts in row order, four tiles a page', async (t) => {
  const now = Date.now();
  const cached = (id, name, count, age = 0) => ({
    id,
    name,
    enabled: false,
    stats: { count, lastUpdate: now - age },
  });
  const radio = cached('radio', 'Radio', 750);
  const rows = [
    cached('lib-older', 'Older source', 12, 5_000),
    radio,
    cached('military', 'Military Flights', 265, 1_000),
    cached('cctv', 'Cameras', 7350, 60_000),
    cached('lib-newer', 'Newer source', 7, 3_000),
    cached('flights', 'Live Flights', 900, 60_000),
    cached('satellites', 'Satellites', 3200, 24 * 60 * 60_000),
    cached('local-firms', 'Active Fires', 0),
    {
      ...cached('lib-hidden', 'Hidden source', 99),
      showInTogglePanel: false,
    },
  ];
  const { $, cards, notifyLayers } = fixture(t, rows, {
    fetchImpl: async (url) =>
      String(url).includes('/api/layer-counts')
        ? Response.json({
            now,
            counts: [
              { layerId: 'flights', count: 8000, at: now },
              { layerId: 'satellites', count: 1303, at: now },
              { layerId: 'cctv', count: 7350, at: now },
            ],
          })
        : new Response('', { status: 503 }),
  });
  for (const { id, stats } of rows) {
    if (stats.count > 0)
      lastLoadedCounts.set(id, {
        count: stats.count,
        at: stats.lastUpdate,
        seenAt: stats.lastUpdate,
      });
  }
  notifyLayers();
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  await turn();
  await nextTick();
  const selector = '.view-context__tiles--counts [data-count-layer]';
  // Four tiles a page; page dots show the rest.
  const ids = async () => {
    const seen = [];
    const dots = [
      ...document.querySelectorAll(
        '.view-context__tile-pages .view-context__tile-page',
      ),
    ];
    for (const dot of dots.length ? dots : [null]) {
      dot?.click();
      await nextTick();
      seen.push(
        ...[...document.querySelectorAll(selector)].map(
          (tile) => tile.dataset.countLayer,
        ),
      );
    }
    dots[0]?.click();
    await nextTick();
    return seen;
  };
  assert.deepEqual(await ids(), [
    'flights',
    'satellites',
    'cctv',
    'lib-older',
    'radio',
    'military',
    'lib-newer',
  ]);
  assert.equal(
    document.querySelectorAll(selector).length,
    4,
    'four tiles a page',
  );
  assert.match(
    $(
      selector.replace('[data-count-layer]', '') +
        '[data-count-layer="flights"]',
    ).textContent,
    /8,000.*Worldwide/,
  );
  // Yesterday's Satellites count predates the complete flag.
  assert.match(
    $('.view-context__tiles--counts [data-count-layer="satellites"]')
      .textContent,
    /1,303.*Worldwide/,
  );
  document
    .querySelectorAll('.view-context__tile-pages .view-context__tile-page')[1]
    .click();
  await nextTick();
  assert.match(
    $(selector.replace('[data-count-layer]', '') + '[data-count-layer="radio"]')
      .textContent,
    /750.*Loaded/,
  );
  assert.match(
    $(
      selector.replace('[data-count-layer]', '') +
        '[data-count-layer="military"]',
    ).textContent,
    /265.*Loaded/,
  );

  lastLoadedCounts.forget('radio', now + 1, Date.now());
  notifyLayers();
  await settleInspectorIndex();
  assert.deepEqual(await ids(), [
    'flights',
    'satellites',
    'cctv',
    'lib-older',
    'military',
    'lib-newer',
  ]);
});

test("turning layers off keeps each layer's last loaded count, marked Loaded, apart from the worldwide count", async (t) => {
  const flights = flightsOn([flight('near01', 30.28, -97.74)], {
    coverage: '250nm regional fallback',
  });
  const military = {
    id: 'military',
    name: 'Military Flights',
    enabled: true,
    records: [flight('mil01', 30.29, -97.74)],
    stats: { count: 17, lastUpdate: Date.now() },
  };
  const library = {
    id: 'lib-review',
    name: 'Custom source',
    enabled: true,
    records: [flight('lib01', 30.29, -97.74)],
    stats: { count: 1, lastUpdate: Date.now() },
  };
  let asks = 0;
  const { $, cards, notifyLayers, pinia, dataManager, replaceManager } =
    fixture(t, [flights, military, library], {
      fetchImpl: async (url) => {
        if (String(url).includes('/api/layer-counts')) asks++;
        return new Response('', { status: 503 });
      },
    });
  const manager = dataManager();
  const activityListeners = new Set();
  replaceManager({
    ...manager,
    getAll: () => manager.getAll().filter(({ id }) => manager.layers.has(id)),
    subscribeActivity(listener) {
      activityListeners.add(listener);
      return () => activityListeners.delete(listener);
    },
  });
  cards.syncDataManager();
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  assert.ok($('.view-context__block[data-layer="flights"]'));
  assert.equal(asks, 1, 'the globe requests the worldwide count');

  for (const layer of [flights, military, library]) {
    layer.enabled = false;
    layer.stats = { count: 0, lastUpdate: null };
  }
  notifyLayers();
  await nextTick();
  const cachedTile = (id) =>
    $(`.view-context__tiles--counts [data-count-layer="${id}"]`);
  // A layer with no world count keeps what it last loaded, marked Loaded.
  assert.equal(
    cachedTile('military').querySelector('strong').textContent,
    '17',
  );
  assert.match(cachedTile('military').textContent, /Loaded/);
  assert.equal(
    cachedTile('lib-review').querySelector('strong').textContent,
    '1',
  );
  assert.equal(cachedTile('flights').querySelector('strong').textContent, '1');
  assert.match(cachedTile('flights').textContent, /Loaded/);
  assert.doesNotMatch($('.view-context').textContent, /Last loaded counts/);
  assert.equal(asks, 1);

  const counts = useLayerCountsStore(pinia);
  counts.publish({
    ...counts.state,
    counts: { flights: { count: 8000, at: Date.now() } },
  });
  await nextTick();
  assert.equal(
    cachedTile('flights').querySelector('strong').textContent,
    '8,000',
  );
  const head = $('.view-context__counts-head');
  assert.equal(
    head.querySelector('.view-context__label').textContent,
    // Loaded counts sit beside the worldwide one: the heading names both.
    'Layer counts',
  );
  assert.equal(asks, 1, 'the server update does not ask again');
  // The tiles fold under their heading, and stay folded in this browser.
  const toggle = head.querySelector('[data-counts-toggle]');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(toggle.getAttribute('aria-label'), 'Collapse Layer counts');
  toggle.click();
  await nextTick();
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.getAttribute('aria-label'), 'Expand Layer counts');
  assert.equal($('#view-context-counts').style.display, 'none');
  assert.equal(globalThis.localStorage.getItem('gevLayerCountsFolded'), '1');
  toggle.click();
  await nextTick();
  assert.notEqual($('#view-context-counts').style.display, 'none');
  assert.equal(globalThis.localStorage.getItem('gevLayerCountsFolded'), '0');
});

test('pinning the Inspector view preserves its camera pose and centre', async (t) => {
  const { $, cards, pinia } = fixture(t, [flightsOn([])]);
  const pose = {
    lat: 30.5,
    lon: -97.4,
    height: 800,
    heading: 35,
    pitch: -25,
    roll: 0,
  };
  cards.setView({ center: HERE, heightM: pose.height, pose });
  await nextTick();
  const pin = $('.view-context__pin');
  assert.ok(pin);
  pin.click();
  await nextTick();
  const store = usePinnedStore(pinia);
  assert.equal(store.pins.length, 1);
  assert.deepEqual(store.pins[0].pose, pose);
  assert.equal(store.pins[0].identity.lat, HERE.lat);
  assert.equal(store.pins[0].identity.lon, HERE.lon);
  assert.equal(pin.getAttribute('aria-pressed'), 'true');

  const context = useContextStore(pinia);
  store.show('pinned');
  assert.equal(context.inspectorTab, 'pinned');
  globalThis.dispatchEvent(new CustomEvent('gev:context-show-view'));
  assert.equal(context.inspectorTab, 'pinned');
  globalThis.dispatchEvent(
    new CustomEvent('gev:context-show-view', { detail: { inspect: true } }),
  );
  assert.equal(context.inspectorTab, 'inspect');
  await nextTick();
  pin.click();
  await nextTick();
  assert.equal(store.pins.length, 0);
});

test('when the last visible flight leaves, keyboard focus stays in the view', async (t) => {
  const flights = flightsOn([flight('near01', 30.31, -97.74)]);
  const { $, cards } = fixture(t, [flights]);
  cards.setView(localView());
  await settleInspectorIndex();
  const nearby = '.view-context .nearby-lists';
  const row = $(`${nearby} [data-row-key]`);
  assert.ok(row, 'one Nearby row');
  row.focus();
  assert.ok(document.activeElement === row);
  // The aircraft leaves; the next read of the view finds nothing nearby.
  flights.records = [];
  flights.stats = {
    ...flights.stats,
    count: 0,
    lastUpdate: flights.stats.lastUpdate + 1,
  };
  cards.setView(localView({ ...HERE }));
  await nextTick();
  assert.ok(
    $(`${nearby} [data-row-key]`) === row && document.activeElement === row,
    'the pending replacement keeps both the old row and its focus',
  );
  await settleInspectorIndex();
  assert.ok(!$(nearby), 'the settled empty Inspector section is gone');
  assert.ok($('.view-context').contains(document.activeElement));

  cards.setView({ center: HERE, heightM: 6_000_000 });
  await settleInspectorIndex();
  assert.ok($('.view-context').contains(document.activeElement));
});

test('a focused globe row that drops out hands the focus to the row now in its place', async (t) => {
  const flights = flightsOn([flight('near01', 1, 1), flight('mid01', 10, 10)]);
  const { $, cards } = fixture(t, [flights]);
  const GLOBE = { center: { lat: 0, lon: 0 }, heightM: 20_000_000 };
  cards.setView({ ...GLOBE });
  await settleInspectorIndex();
  const first = $('.view-context__block[data-layer="flights"] [data-row-key]');
  first.focus();
  assert.ok(document.activeElement === first);
  // The nearest aircraft leaves with the next snapshot.
  flights.records = [flight('mid01', 10, 10)];
  flights.stats = {
    ...flights.stats,
    count: 1,
    lastUpdate: flights.stats.lastUpdate + 1,
  };
  cards.setView({ ...GLOBE });
  await settleInspectorIndex();
  await nextTick();
  const row = $('.view-context__block[data-layer="flights"] [data-row-key]');
  assert.match(row.textContent, /MID01/);
  assert.ok(document.activeElement === row, 'the row now in its place');
});

test('switching zoom modes preserves the focused item or moves focus to the view', async (t) => {
  const flights = flightsOn([flight('near01', 30.31, -97.74)]);
  const { $, cards, notifyLayers, replaceManager } = fixture(t, [flights], {
    useInspector: true,
  });
  const nearby = '.nearby-lists [data-row-key]';
  const atGlobe = '.view-context__blocks [data-row-key]';
  cards.setView(localView());
  await settleInspectorIndex();
  $(nearby).focus();
  assert.ok(document.activeElement === $(nearby));

  cards.setView({ center: HERE, heightM: 6_000_000 });
  await settleInspectorIndex();
  assert.ok(
    document.activeElement === $(atGlobe),
    'the same item owns focus in the globe view',
  );
  cards.setView(localView());
  await settleInspectorIndex();
  assert.ok(
    document.activeElement === $(nearby),
    'the same item owns focus again in Nearby',
  );

  const globe = { center: HERE, heightM: 6_000_000 };
  cards.setView(globe);
  await settleInspectorIndex();
  assert.ok(document.activeElement === $(atGlobe));
  flights.enabled = false;
  notifyLayers();
  cards.setView({ ...globe });
  await settleInspectorIndex();
  assert.ok(
    document.activeElement === $('.view-context'),
    'the view owns focus when the last layer closes',
  );

  flights.enabled = true;
  notifyLayers();
  await settleInspectorIndex();
  $(atGlobe).focus();
  replaceManager({ layers: new Map(), getAll: () => [] });
  cards.pulseInspector();
  await nextTick();
  assert.ok(
    document.activeElement === $('.view-context'),
    'a silent manager replacement recovers focus on the next pulse',
  );
});

test('globe search keeps focus in Context when the last matching row leaves', async (t) => {
  const flights = flightsOn([flight('near01', 1, 1), flight('mid01', 10, 10)]);
  const { $, cards } = fixture(t, [flights]);
  const globe = { center: { lat: 0, lon: 0 }, heightM: 20_000_000 };
  cards.setView(globe);
  contextSearchOpen.value = true;
  contextSearchText.value = 'near01';
  await nextTick();
  const row = $('.view-context__block [data-row-key]');
  assert.match(row.textContent, /NEAR01/);
  row.focus();
  assert.equal(document.activeElement, row);

  flights.records = [flight('mid01', 10, 10)];
  flights.stats = {
    ...flights.stats,
    count: 1,
    lastUpdate: flights.stats.lastUpdate + 1,
  };
  cards.setView({ ...globe });
  await nextTick();
  await nextTick();
  assert.ok(
    document.activeElement === $('.view-context__blocks'),
    'focus moves to the globe results when the last matching row leaves',
  );
  assert.ok(
    !$('.view-context__blocks .view-context__block'),
    'the unmatched globe group is gone',
  );
  assert.match(
    $('.view-context__blocks [role="status"]')?.textContent ?? '',
    /\b0\b/,
  );
});

test('Flights and vessels show their server counts and ages after their layers are turned off', async (t) => {
  // Ages are read against a clock held still, not the live one.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 30, 17, 30) });
  const vessels = {
    id: 'ais-live-vessels',
    name: 'Live Vessels',
    enabled: false,
    records: [],
    stats: {},
  };
  const flights = {
    id: 'flights',
    name: 'Live Flights',
    enabled: false,
    records: [],
    stats: {},
  };
  const fetchImpl = async (url) =>
    String(url).includes('/api/layer-counts')
      ? new Response(
          JSON.stringify({
            now: Date.now(),
            counts: [
              { layerId: 'flights', count: 9100, at: Date.now() - 10 * 60_000 },
              {
                layerId: 'ais-live-vessels',
                count: 41000,
                at: Date.now() - 10 * 60_000,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      : new Response('', { status: 503 });
  const { cards, notifyLayers } = fixture(t, [flights, vessels], { fetchImpl });
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await nextTick();
  await turn();
  await nextTick();
  const tile = (id) =>
    document.querySelector(
      `.view-context__tiles--counts :is(.view-context__tile, .layer-card)[data-count-layer="${id}"]`,
    );
  assert.match(tile('ais-live-vessels').textContent, /41,000/);
  // Host metadata can describe a current feed and still differ from the cache.
  vessels.enabled = true;
  vessels.stats = { count: 120, lastUpdate: Date.now() };
  flights.enabled = true;
  // A host can still supply the former worldwide metadata shape.
  flights.stats = {
    count: 9300,
    lastUpdate: Date.now(),
    scope: 'worldwide',
    scopeCount: 9400,
  };
  notifyLayers();
  await nextTick();
  vessels.enabled = false;
  flights.enabled = false;
  notifyLayers();
  await nextTick();
  assert.match(
    tile('ais-live-vessels').textContent,
    /41,000/,
    'the area count is not kept',
  );
  assert.match(tile('flights').textContent, /9,100/);
  assert.match(tile('flights').textContent, /10 min(?! ago)/);
});

test('a same-view index refresh keeps settled rows up until the replacement publishes', async (t) => {
  const earthquakes = {
    id: 'earthquakes',
    name: 'Earthquakes',
    enabled: true,
    records: [{ id: 'one', name: 'Initial quake', ...HERE }],
    stats: { count: 1, recordsRevision: 1 },
  };
  const { $, cards, notifyLayers } = fixture(t, [earthquakes]);
  cards.setView(localView());
  await settleInspectorIndex();
  const row = () => $('[data-row-layer="earthquakes"]');
  const initial = row();
  assert.match(initial.textContent, /Initial quake/);

  earthquakes.records = [{ id: 'two', name: 'Updated quake', ...HERE }];
  earthquakes.stats = { ...earthquakes.stats, recordsRevision: 2 };
  notifyLayers({ type: 'refresh', layerId: 'earthquakes' });
  await nextTick();
  assert.equal(row(), initial, 'pending index keeps the previous visible row');
  await settleInspectorIndex();
  assert.match(row().textContent, /Updated quake/);

  earthquakes.stats = { ...earthquakes.stats, recordsRevision: 3 };
  notifyLayers({ type: 'refresh', layerId: 'earthquakes' });
  cards.setView({ ...localView(), heightM: 40_500 });
  await nextTick();
  assert.equal(
    Boolean(row()),
    false,
    'a changed view cannot reuse a pending answer',
  );
});

test('at a local view, another layer refreshing never reads a moving layer again', async (t) => {
  let reads = 0;
  const satellites = {
    id: 'satellites',
    name: 'Satellites',
    enabled: true,
    stats: { count: 1, lastUpdate: Date.now() },
    module: {
      getAnalystRecords: () => {
        reads++;
        return [
          { noradId: '1', name: 'SAT', lat: HERE.lat + 0.1, lon: HERE.lon },
        ];
      },
    },
  };
  const flights = flightsOn([flight('near01', HERE.lat + 0.05, HERE.lon)]);
  const { $, cards, notifyLayers } = fixture(t, [satellites, flights]);
  cards.setView(localView());
  await nextTick();
  assert.match($('.nearby-lists').textContent, /SAT/);
  const before = reads;
  // Flights refresh ten times; the data manager announces each one.
  for (let n = 1; n <= 10; n++) {
    flights.stats = {
      ...flights.stats,
      count: 1,
      lastUpdate: flights.stats.lastUpdate + n,
    };
    notifyLayers();
    await nextTick();
  }
  assert.equal(reads, before, `${reads - before} extra satellite reads`);
  assert.match($('.nearby-lists').textContent, /SAT/, 'still listed');
});

test('a departed satellite moves past the Overhead divider within ten seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 2_000_000_000_000;
  let monotonic = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(performance, 'now', () => monotonic);
  let position = HERE;
  const { $, cards } = fixture(t, [
    {
      id: 'satellites',
      enabled: true,
      stats: { count: 1, lastUpdate: 1 },
      module: {
        getAnalystRecords() {
          monotonic += 300;
          return [{ noradId: '1', name: 'SAT', ...position }];
        },
      },
    },
  ]);
  const advance = async (ms) => {
    now += ms;
    t.mock.timers.tick(ms);
    await nextTick();
  };
  // A settled pan can cause the first read between panel pulses.
  await advance(2_100);
  cards.setView(localView());
  await nextTick();
  const group = () => $('.nearby-lists__layer[data-layer="satellites"]');
  assert.match(group()?.textContent ?? '', /SAT/);

  position = { ...HERE, lat: HERE.lat + 20 };
  // The feed revision stays unchanged while the satellite moves away.
  await advance(1_900);
  assert.ok(group(), 'the early pulse reuses the cached rows');
  await advance(4_000);
  await advance(4_000);
  await openLayerCards();
  const card = $('.layer-card[data-layer="satellites"]');
  // None in range: the head counts the one listed past it.
  assert.match(card.querySelector('strong').textContent, /^1$/);
  // Still listed, now past the range.
  assert.match(
    card.querySelector('.layer-card__divider').textContent,
    /^Beyond \d+ km$/,
  );
  assert.match(group()?.textContent ?? '', /SAT/);
});

test('the globe wildlife count tracks inspectable sightings independently of grid density', async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now });
  const state = {
    enabled: true,
    rows: new Map(),
    renderedRows: [],
    gridAvailable: true,
    gridTotal: 250,
    lastUpdate: now,
    loading: true,
  };
  const { methods } = createWildlifeControls({
    state,
    services: { now: Date.now },
    parts: {},
  });
  const wildlife = {
    id: 'wildlife-sightings',
    name: 'Wildlife Sightings',
    enabled: true,
    stats: methods.getStats(),
    module: methods,
  };
  const { $, cards, notifyLayers } = fixture(t, [wildlife]);
  const block = () =>
    $('.view-context__block[data-layer="wildlife-sightings"]');
  const total = () => block().querySelector('strong').textContent;
  const publish = async () => {
    wildlife.stats = methods.getStats();
    notifyLayers();
    await settleInspectorIndex();
  };

  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  assert.equal(total(), '0', 'only grid density has loaded');
  assert.equal(block().querySelectorAll('[data-row-key]').length, 0);

  state.loading = false;
  state.error = 'iNaturalist HTTP 503';
  await publish();
  assert.equal(total(), 'Degraded', 'the observation request failed');
  assert.equal(
    methods.getStats().count,
    250,
    'Data Layers still counts the grid',
  );

  state.error = null;
  t.mock.timers.tick(4_000);
  state.lastUpdate = Date.now();
  state.rows.set('inat:1', {
    ...HERE,
    stableId: 'inat:1',
    commonName: 'Barred Owl',
    observedAt: now,
  });
  state.rows.set('inat:2', {
    ...HERE,
    stableId: 'inat:2',
    observedAt: now - 3 * 86_400_000,
  });
  await publish();
  assert.equal(total(), '1', 'an expired observation is not inspectable');
  assert.match(
    block().querySelector('[data-row-key]').textContent,
    /Barred Owl/,
  );
  assert.equal(methods.getStats().count, 250);

  state.selectedId = 'inat:2';
  state.selectedRow = state.rows.get(state.selectedId);
  t.mock.timers.tick(4_000);
  await publish();
  assert.equal(
    total(),
    '2',
    'the selected observation survives its age window',
  );
  assert.equal(block().querySelectorAll('[data-row-key]').length, 2);

  state.rows.delete(state.selectedId);
  assert.deepEqual(
    methods.getAnalystRecords().map((row) => row.id),
    ['inat:1', 'inat:2'],
  );
  state.selectedId = null;
  state.selectedRow = null;
  t.mock.timers.tick(4_000);
  await publish();
  assert.equal(total(), '1');
  assert.equal(block().querySelectorAll('[data-row-key]').length, 1);
});

test('selecting a Nearby sighting keeps its record until the card closes', async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now });
  const owl = {
    ...HERE,
    stableId: 'inat:1',
    commonName: 'Barred Owl',
    obscured: true,
    observedAt: now - 2 * 86_400_000 + 1_000,
  };
  const state = {
    enabled: true,
    rows: new Map([[owl.stableId, owl]]),
    renderedRows: [],
    lastUpdate: now,
  };
  const { methods } = createWildlifeControls({
    state,
    services: { now: Date.now },
    parts: {},
  });
  const wildlife = {
    id: 'wildlife-sightings',
    name: 'Wildlife Sightings',
    enabled: true,
    stats: methods.getStats(),
    module: methods,
  };
  const { $, cards, flown, replaceManager } = fixture(t, [wildlife]);
  cards.setView(localView());
  await settleInspectorIndex();
  const row = $(
    '.nearby-lists__layer[data-layer="wildlife-sightings"] [data-row-key]',
  );
  row.click();
  await nextTick();
  assert.equal(cards.card.title, 'Barred Owl');
  assert.deepEqual(flown, [cards.card.key]);

  const newState = { ...state, rows: new Map(state.rows), contextRecord: null };
  const replacement = createWildlifeControls({
    state: newState,
    services: { now: Date.now },
    parts: {},
  }).methods;
  const newRow = { ...wildlife, module: replacement };
  replaceManager({
    layers: new Map([[wildlife.id, newRow]]),
    getAll: () => [newRow],
  });
  cards.syncDataManager();
  assert.equal(state.contextRecord, null);
  t.mock.timers.tick(2_000);
  await nextTick();
  assert.equal(cards.lost, false);
  assert.equal(replacement.getAnalystRecords().length, 1);
  newState.rows.clear();
  cards.refresh();
  assert.equal(cards.lost, false);
  assert.equal(replacement.getAnalystRecords().length, 1);
  const identity = cards.card.identity;
  assert.equal(cards.select(identity), true);
  assert.equal(
    replacement.getAnalystRecords().length,
    1,
    'reselecting preserves the record',
  );
  assert.equal(
    state.selectedId,
    undefined,
    'row selection does not pick a marker',
  );
  cards.clear();
  assert.equal(replacement.getAnalystRecords().length, 0);
});

test('the globe count stays through a refresh and clears for a new enable', async (t) => {
  const flights = flightsOn([flight('visible01', HERE.lat, HERE.lon)], {
    count: 123,
  });
  const { $, cards, notifyLayers } = fixture(t, [flights]);
  const total = () =>
    $('.view-context__block[data-layer="flights"] strong')?.textContent;
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  assert.equal(total(), '1');

  flights.stats = { ...flights.stats, count: 0, loading: true };
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(total(), '1');

  flights.enabled = false;
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(total(), undefined);
  flights.enabled = true;
  flights.records = [];
  flights.stats = { count: 0, lastUpdate: null, loading: true };
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(total(), 'Loading');
});

test('globe sampling fills its first page from more than the innermost window', async (t) => {
  const records = [0.01, 0.02, 0.03, 0.13, 0.16, 0.19].map((lon, index) => ({
    id: `event-${index + 1}`,
    name: `Event ${index + 1}`,
    lat: 0,
    lon,
  }));
  const { $, cards } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records,
      stats: { count: records.length, lastUpdate: Date.now() },
    },
  ]);
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();

  const block = $('.layer-card[data-layer="earthquakes"]');
  assert.equal(
    block.querySelector('.view-context__block-head strong').textContent,
    '6',
  );
  assert.deepEqual(
    [...block.querySelectorAll('[data-row-key]')].map(
      (row) => row.dataset.rowKey,
    ),
    records.slice(0, 5).map(({ id }) => `earthquakes:${id}`),
  );
});

test('the globe Satellites card pages through its visible sample', async (t) => {
  const satellites = [0.01, 0.02, 0.03, 0.04, 0.05, 0.15, 0.16, 180].map(
    (lon, index) => ({
      noradId: String(index + 1),
      name: `Orbit ${index + 1}`,
      lat: 0,
      lon,
      altitudeKm: 500,
    }),
  );
  const { $, cards } = fixture(t, [
    {
      id: 'satellites',
      name: 'Satellites',
      enabled: true,
      records: satellites,
      stats: { count: satellites.length, lastUpdate: Date.now() },
    },
  ]);
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  const block = () => $('.layer-card[data-layer="satellites"]');
  const rows = () =>
    [...block().querySelectorAll('.nearby-lists__name')].map(
      (row) => row.textContent,
    );
  const range = () => block().querySelector('[data-list-range]')?.textContent;
  assert.deepEqual(rows(), [
    'Orbit 1',
    'Orbit 2',
    'Orbit 3',
    'Orbit 4',
    'Orbit 5',
  ]);
  assert.equal(range(), '1–5 of 7');
  block().querySelector('[data-list-next]').click();
  await nextTick();
  assert.equal(range(), '6–7 of 7');
  assert.deepEqual(rows(), ['Orbit 6', 'Orbit 7']);
});

test('globe view: each block lists a page of its items nearest the centre, on the visible side, and a row opens the card', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([
      flight('near01', 1, 1),
      flight('mid01', 10, 10),
      flight('far01', 40, 40),
      flight('far02', 50, 50),
      flight('back01', 0, 180),
    ]),
  ]);
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  const rows = [
    ...document.querySelectorAll(
      '.view-context__block[data-layer="flights"] .view-context__block-rows li',
    ),
  ];
  assert.deepEqual(
    rows.map((row) => row.querySelector('.nearby-lists__name').textContent),
    ['NEAR01', 'MID01', 'FAR01', 'FAR02'],
    'a page, nearest the centre first, the far side left out',
  );
  assert.equal(
    Boolean($('.view-context__block .nearby-lists__badge')),
    false,
    'no Nearest badge',
  );
  // The block's head wears its layer's icon, as its Data Layers row does.
  const mark = $(
    '.view-context__block[data-layer="flights"] .view-context__block-head .entity-mark',
  );
  assert.equal(mark?.textContent, 'flight');
  const block = () => $('.view-context__block[data-layer="flights"]');
  assert.equal(
    block().querySelector('strong').textContent,
    '5',
    'all five records are loaded',
  );
  const names = () =>
    [...(block()?.querySelectorAll('.nearby-lists__name') ?? [])].map(
      (row) => row.textContent,
    );
  contextSearchOpen.value = true;
  contextSearchText.value = 'nomatchxyz';
  await nextTick();
  assert.deepEqual(names(), [], 'a nonmatching query hides globe rows');
  assert.ok(!block(), 'the unmatched layer group is gone');
  contextSearchText.value = 'far02';
  await nextTick();
  assert.deepEqual(
    names(),
    ['FAR02'],
    'search finds a matching item outside the first three',
  );
  assert.equal(
    block().querySelector('strong').textContent,
    '1',
    'only FAR02 matches in view',
  );
  contextSearchText.value = '';
  await nextTick();
  assert.equal(
    block().querySelector('strong').textContent,
    '5',
    'clearing search restores the loaded count',
  );
  block().querySelectorAll('.view-context__block-rows li button')[1].click();
  await nextTick();
  assert.equal(cards.card?.identity.id, 'mid01');
});

test('a dated air-quality reading shows the age of the observation', async (t) => {
  // Ages are read against a clock held still, not the live one.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 30, 17, 30) });
  const { $, cards } = fixture(t, [
    {
      id: 'air-quality',
      name: 'Air quality',
      enabled: true,
      stats: { count: 1, lastUpdate: Date.now() },
      module: {
        getValueAt: () => ({
          value: 'AQHI 2',
          detail: 'Park station',
          at: Date.now() - 20 * 60_000,
        }),
      },
    },
  ]);
  cards.setView(localView());
  await nextTick();
  const tile = $(
    '.view-context__tile--value[data-layer="air-quality"], .view-context__weather-layers [data-layer="air-quality"]',
  );
  assert.match(tile.textContent, /Park station/);
  assert.match(tile.textContent, /Updated 20 min ago/);
});

test('a field has a value tile, and Air Quality also offers searchable station rows', async (t) => {
  const asked = [];
  const { $, cards } = fixture(t, [
    flightsOn([flight('near01', 30.28, -97.74)]),
    {
      id: 'wind',
      name: 'Wind',
      enabled: true,
      stats: { count: 1, lastUpdate: Date.now() },
      module: {
        getAnalystRecords: undefined,
        getValueAt(lat, lon) {
          asked.push([lat, lon]);
          return { value: '36 km/h from N', detail: 'GFS · 12:00 UTC' };
        },
      },
    },
    {
      id: 'gnss-integrity',
      name: 'GNSS integrity',
      enabled: true,
      stats: { count: 0, lastUpdate: Date.now() },
      module: { getAnalystRecords: undefined, getValueAt: () => null },
    },
    {
      id: 'air-quality',
      name: 'Air quality',
      enabled: true,
      records: [
        { id: 'north', name: 'North station', lat: 30.97, lon: -97.74 },
        { id: 'south', name: 'South station', lat: 29.57, lon: -97.74 },
      ],
      stats: { count: 2, lastUpdate: Date.now() },
      module: {
        // Outside its coverage, as the layer says at this centre.
        getValueAt: () => ({
          value: null,
          reason: 'No station within 50 km',
          outsideCoverage: true,
        }),
      },
    },
  ]);
  cards.setView(localView());
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  const wind = $(
    '.view-context__tile--value[data-layer="wind"], .view-context__weather-layers [data-layer="wind"]',
  );
  assert.ok(wind, 'a value tile for the field layer');
  // A weather layer's reading is a row in the weather card.
  assert.ok(wind.closest('.view-context__weather'));
  assert.match(wind.querySelector('strong').textContent, /36 km\/h from N/);
  assert.match(wind.textContent, /GFS/);
  assert.deepEqual(
    asked.at(-1),
    [HERE.lat, HERE.lon],
    'read at the centre of the view',
  );
  assert.match(
    $('.view-context__tile--value[data-layer="gnss-integrity"] strong')
      .textContent,
    /—/,
  );
  // A coverage limit says so, rather than "No value".
  const air = $(
    '.view-context__tile--value[data-layer="air-quality"], .view-context__weather-layers [data-layer="air-quality"]',
  );
  assert.match(air.querySelector('strong').textContent, /—/);
  assert.match(air.textContent, /No station within 50 km/);
  assert.doesNotMatch(air.textContent, /No value/);
  assert.equal(
    $('.view-context__tile:not(.view-context__tile--value)[data-layer="wind"]'),
    null,
    'no count tile for a field',
  );
  // Every card's list: rows keep a fixed order (Flights first), not by count.
  const nearby = [...document.querySelectorAll('.nearby-lists')]
    .map((list) => list.textContent)
    .join(' ');
  assert.doesNotMatch(nearby, /Wind|Radar/, 'fields have no Nearby group');
  assert.match($('[data-row-layer="flights"]').textContent, /NEAR01/);
  assert.match(nearby, /North station/);
  assert.match(nearby, /South station/);
  contextSearchOpen.value = true;
  contextSearchText.value = 'North station';
  await nextTick();
  const station = $('.nearby-lists [data-row-layer="air-quality"]');
  assert.match(station.textContent, /North station/);
  assert.doesNotMatch(
    [...document.querySelectorAll('.nearby-lists')]
      .map((list) => list.textContent)
      .join(' '),
    /South station/,
  );
  station.click();
  await nextTick();
  assert.equal(cards.card?.identity.id, 'north');
});

// A selected flight away from the centre of the view, with field layers.
const AIRCRAFT = { lat: 30.4, lon: -97.5 };
const fieldLayer = (id, name, getValueAt, extra = {}) => ({
  id,
  name,
  enabled: true,
  stats: { count: 0, lastUpdate: Date.now() },
  ...extra,
  module: { getAnalystRecords: undefined, getValueAt },
});
async function selectedFlightWith(t, fields) {
  const context = fixture(t, [
    flightsOn([
      flight('near01', AIRCRAFT.lat, AIRCRAFT.lon),
      // Farther from the view centre, near the aircraft: its Nearby row.
      flight('near02', AIRCRAFT.lat + 0.05, AIRCRAFT.lon + 0.05),
    ]),
    ...fields,
  ]);
  context.cards.setView(localView());
  await settleInspectorIndex();
  context.$(NEAREST).click();
  await nextTick();
  assert.equal(context.cards.card?.identity.id, 'near01');
  return context;
}
const conditionRow = (layerId) =>
  document.querySelector(`.spot-conditions__fields [data-layer="${layerId}"]`);

for (const [label, reading] of [
  ['no reading', () => ({ value: null, reason: 'No station within 50 km' })],
  [
    'with a reading',
    () => ({ value: 'US AQI 40 · Good', detail: 'Station one · 1 km' }),
  ],
]) {
  test(`an Air Quality reading keeps its stations in Nearby (${label})`, async (t) => {
    await selectedFlightWith(t, [
      {
        id: 'air-quality',
        name: 'Air quality',
        enabled: true,
        records: [
          {
            id: 'st1',
            name: 'Station one',
            lat: AIRCRAFT.lat + 0.01,
            lon: AIRCRAFT.lon,
          },
          {
            id: 'st2',
            name: 'Station two',
            lat: AIRCRAFT.lat + 0.02,
            lon: AIRCRAFT.lon,
          },
        ],
        stats: { count: 2, lastUpdate: Date.now() },
        module: { getValueAt: reading },
      },
    ]);
    const near = () =>
      document.querySelector('.spot-conditions__near')?.textContent || '';
    await until(async () => {
      await settleInspectorIndex();
      await nextTick();
      return (
        /Station one/.test(near()) &&
        /Station two/.test(near()) &&
        (label !== 'with a reading' ||
          /US AQI 40/.test(conditionRow('air-quality')?.textContent ?? ''))
      );
    });
    if (label === 'with a reading')
      assert.match(conditionRow('air-quality').textContent, /US AQI 40/);
    assert.match(near(), /Station one/, 'station row listed in Nearby');
    assert.match(near(), /Station two/, 'second station row listed in Nearby');
  });
}

test('storms far away fill the Cyclone advisories list, nearest first', async (t) => {
  await selectedFlightWith(t, [
    {
      id: 'weather-cyclones',
      name: 'Cyclone advisories',
      enabled: true,
      stats: { count: 2, lastUpdate: Date.now() },
      records: [],
      module: {
        getSeenRecords: () => [
          {
            id: 'cyclone:far',
            name: 'Storm Far',
            lat: AIRCRAFT.lat + 20,
            lon: AIRCRAFT.lon,
          },
          {
            id: 'cyclone:near',
            name: 'Storm Near',
            lat: AIRCRAFT.lat + 8,
            lon: AIRCRAFT.lon,
          },
        ],
      },
    },
  ]);
  await nextTick();
  const card = document.querySelector(
    '.spot-conditions__near .layer-card[data-layer="weather-cyclones"]',
  );
  assert.ok(card, 'the storms list shows with none inside the radius');
  const text = card.textContent;
  assert.ok(
    text.indexOf('Storm Near') >= 0 &&
      text.indexOf('Storm Near') < text.indexOf('Storm Far'),
    'nearest first',
  );
});

test('a selected flight shows Conditions here: GNSS integrity read at the aircraft, not the view centre', async (t) => {
  // Ages are read against a clock held still, not the live one.
  t.mock.timers.enable({
    apis: ['Date'],
    now: Date.UTC(2026, 10, 30, 17, 30),
  });
  const asked = [];
  const { $ } = await selectedFlightWith(t, [
    fieldLayer('gnss-integrity', 'GNSS integrity', (lat, lon) => {
      asked.push([lat, lon]);
      return lat === AIRCRAFT.lat && lon === AIRCRAFT.lon
        ? {
            value: 'Low interference',
            detail: 'Flight reports',
            at: Date.now() - 20 * 60_000,
          }
        : { value: 'View centre reading' };
    }),
  ]);
  const group = $('.spot-conditions__fields');
  assert.ok(group, 'a Conditions here group on the card');
  assert.match(group.querySelector('h4')?.textContent ?? '', /Conditions here/);
  assert.ok(group.querySelector('ul > li'), 'its rows are a list');
  const row = conditionRow('gnss-integrity');
  assert.match(
    row.querySelector('.spot-conditions__field-name').textContent,
    /GNSS integrity/i,
  );
  assert.equal(
    row.querySelector('.spot-conditions__field-value').textContent.trim(),
    'Low interference',
  );
  assert.equal(
    row.querySelector('.spot-conditions__field-detail').textContent,
    'Flight reports',
  );
  assert.equal(
    row.querySelector('.spot-conditions__field-age').textContent,
    'Updated 20 min ago',
  );
  assert.ok(row.querySelector('.material-symbols-outlined'), 'its layer icon');
  // No legend band in this reading: no colour, and not shown as empty.
  assert.equal(row.dataset.level, undefined);
  assert.equal(row.querySelector('.spot-conditions__field-swatch'), null);
  assert.ok(!row.classList.contains('spot-conditions__field--empty'));
  assert.doesNotMatch(row.textContent, /View centre reading/);
  assert.deepEqual(asked.at(-1), [AIRCRAFT.lat, AIRCRAFT.lon]);
  // It sits just above the Nearby lists.
  const nearby = $('.spot-conditions .nearby-lists');
  assert.ok(nearby);
  assert.ok(
    group.compareDocumentPosition(nearby) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  contextSearchOpen.value = true;
  contextSearchText.value = 'near02';
  await nextTick();
  assert.ok(!conditionRow('gnss-integrity'));
  contextSearchText.value = 'flight reports';
  await nextTick();
  assert.ok(conditionRow('gnss-integrity'));
});

test('the selected broadcaster does not use one of four nearby alert slots', async (t) => {
  const { cards } = fixture(t, [
    flightsOn(
      Array.from({ length: 5 }, (_, i) => ({
        ...flight('alert0' + i, AIRCRAFT.lat + i * 0.02, AIRCRAFT.lon),
        warning: 'Fixture advisory',
      })),
    ),
  ]);
  cards.select({ layerId: 'flights', id: 'alert00' }, { follow: false });
  await nextTick();
  const alerts = [
    ...document.querySelectorAll(
      '#entity-card .spot-conditions__hazard--alert .spot-conditions__row-title',
    ),
  ];
  assert.deepEqual(
    alerts.map((row) => row.textContent.toLowerCase()),
    ['alert01', 'alert02', 'alert03', 'alert04'],
  );
});

test('a cached field retains its band and says it is cached', async (t) => {
  await selectedFlightWith(t, [
    fieldLayer(
      'air-quality',
      'Air Quality',
      () => ({
        value: 'AQHI 7',
        level: 'high',
        color: '#ffaa55',
      }),
      { stats: { count: 2, stale: true } },
    ),
  ]);
  const row = conditionRow('air-quality');
  assert.equal(row.dataset.level, 'high');
  assert.match(row.textContent, /Cached/);
  assert.match(row.textContent, /AQHI 7/);
});

test('Conditions here says No reading here for an empty reading, and the feed state for a failed read', async (t) => {
  await selectedFlightWith(t, [
    fieldLayer('gnss-integrity', 'GNSS integrity', () => null),
    fieldLayer('wind', 'Wind', () => ({ readFailed: true }), {
      stats: { count: 0, lastUpdate: Date.now(), stale: true },
    }),
  ]);
  const gnss = conditionRow('gnss-integrity');
  assert.match(gnss.textContent, /No reading here/);
  assert.doesNotMatch(gnss.textContent, /—/);
  assert.ok(gnss.classList.contains('spot-conditions__field--empty'));
  assert.equal(gnss.dataset.level, undefined);
  assert.equal(gnss.querySelector('.spot-conditions__field-swatch'), null);
  const wind = conditionRow('wind');
  assert.match(wind.textContent, /Updated \d+ s ago/);
  assert.doesNotMatch(wind.textContent, /No reading here|—/);
  assert.ok(wind.classList.contains('spot-conditions__field--failed'));
  // The feed state's dot, as the Inspector shows it, beside its words.
  const dot = wind.querySelector('.view-context__dot');
  assert.ok(dot.classList.contains('view-context__dot--stale'));
  assert.equal(dot.getAttribute('aria-hidden'), 'true');
});

test('Conditions here shows a GNSS reading in its legend band: colour and the band words', async (t) => {
  const BANDS = [
    ['high', 'Low-accuracy score > 10%'],
    ['medium', 'Low-accuracy score 2–10%'],
    ['low', 'Low-accuracy score < 2%'],
  ];
  let reading = null;
  const { notifyLayers } = await selectedFlightWith(t, [
    fieldLayer('gnss-integrity', 'GNSS integrity', () => reading),
    fieldLayer('air-quality', 'Air Quality', () => ({
      value: 'AQHI 7 · High',
      detail: 'Hamilton · 3 km',
      level: 'high',
      color: airQualityColor('high'),
    })),
  ]);
  for (const [level, words] of BANDS) {
    reading = {
      value: words,
      detail: '3 of 9 aircraft reported low accuracy',
      level,
      color: GNSS_LEVEL_COLORS[level],
    };
    notifyLayers();
    await nextTick();
    const row = conditionRow('gnss-integrity');
    assert.equal(row.dataset.level, level);
    assert.equal(
      row.style.getPropertyValue('--field-band'),
      GNSS_LEVEL_COLORS[level],
    );
    // The colour is never alone: the band's words sit beside it.
    const value = row.querySelector('.spot-conditions__field-value');
    assert.equal(value.textContent.trim(), words);
    const swatch = value.querySelector('.spot-conditions__field-swatch');
    assert.equal(swatch.getAttribute('aria-hidden'), 'true');
  }
  const air = conditionRow('air-quality');
  assert.equal(air.dataset.level, 'high');
  assert.equal(
    air.style.getPropertyValue('--field-band'),
    airQualityColor('high'),
  );
  assert.match(air.textContent, /AQHI 7 · High/);
  // A colour that is not a plain hex colour is not used.
  reading = { value: 'Low-accuracy score < 2%', level: 'low', color: 'red;x' };
  notifyLayers();
  await nextTick();
  const row = conditionRow('gnss-integrity');
  assert.equal(row.dataset.level, undefined);
  assert.equal(row.querySelector('.spot-conditions__field-swatch'), null);
  assert.match(row.textContent, /Low-accuracy score < 2%/);
});

test('Conditions here leaves out a field layer that is off, and the whole group with none on', async (t) => {
  const gnss = fieldLayer('gnss-integrity', 'GNSS integrity', () => ({
    value: 'Low interference',
  }));
  const wind = fieldLayer('wind', 'Wind', () => ({ value: '20 km/h from W' }), {
    enabled: false,
  });
  const { $, notifyLayers } = await selectedFlightWith(t, [gnss, wind]);
  assert.ok(conditionRow('gnss-integrity'));
  assert.equal(conditionRow('wind'), null, 'no row for a layer that is off');
  gnss.enabled = false;
  notifyLayers();
  await nextTick();
  assert.equal(
    $('.spot-conditions__fields'),
    null,
    'no group without field layers on',
  );
  assert.ok($('.spot-conditions .nearby-lists'), 'Nearby stays');
});

test('Conditions here shows Air Quality only inside its coverage', async (t) => {
  let air = {
    value: 'AQHI 3 · Low',
    detail: 'Toronto · 2 km',
    level: 'low',
    color: airQualityColor('low'),
  };
  const { $, notifyLayers } = await selectedFlightWith(t, [
    fieldLayer('gnss-integrity', 'GNSS integrity', () => ({
      value: 'Low interference',
    })),
    fieldLayer('air-quality', 'Air Quality', () => air),
  ]);
  assert.match(conditionRow('air-quality').textContent, /AQHI 3 · Low/);
  // Inside coverage, no station near: the reason in place of a value.
  air = { value: null, reason: 'No station within 50 km' };
  notifyLayers();
  await nextTick();
  const empty = conditionRow('air-quality');
  assert.match(
    empty.querySelector('.spot-conditions__field-value').textContent,
    /—/,
  );
  assert.match(empty.textContent, /No station within 50 km/);
  // Outside coverage (Chicago): no row at all, the GNSS row stays.
  air = {
    value: null,
    reason: 'No station within 50 km',
    outsideCoverage: true,
  };
  notifyLayers();
  await nextTick();
  assert.equal(conditionRow('air-quality'), null);
  assert.ok(conditionRow('gnss-integrity'));
  assert.doesNotMatch(
    $('.spot-conditions__fields').textContent,
    /No reading here|No station/,
  );
});

test('Conditions here shows a model air-quality estimate with its linked credit, and waits for it', async (t) => {
  let air = { value: null, pending: true };
  const { notifyLayers } = await selectedFlightWith(t, [
    fieldLayer('air-quality', 'Air Quality', () => air),
  ]);
  // Still asked: a loading mark, not "No reading here".
  const waiting = conditionRow('air-quality');
  assert.equal(
    waiting.querySelector('.spot-conditions__field-value').textContent.trim(),
    '…',
  );
  assert.doesNotMatch(waiting.textContent, /No reading here/);
  assert.ok(waiting.classList.contains('spot-conditions__field--empty'));
  assertSameNode(waiting.querySelector('.spot-conditions__field-source'), null);
  air = {
    value: 'US AQI 61 · Moderate',
    level: 'Moderate',
    color: '#ffff00',
    detail: 'Model estimate · Open-Meteo (CAMS)',
    model: true,
    credit: 'open-meteo',
  };
  notifyLayers();
  await nextTick();
  const row = conditionRow('air-quality');
  assert.match(row.textContent, /US AQI 61 · Moderate/);
  // The note credits both the source and the licence.
  assert.equal(
    row.querySelector('.spot-conditions__field-detail').textContent,
    'Model estimate · Open-Meteo (CAMS) · CC BY 4.0',
  );
  assertSameNode(row.querySelector('.ui-chip'), null);
  const credit = row.querySelector('a.spot-conditions__field-source');
  assert.equal(credit.getAttribute('href'), 'https://open-meteo.com/');
  assert.equal(credit.getAttribute('rel'), 'noopener');
  assert.equal(credit.getAttribute('title'), 'CC BY 4.0');
  assert.equal(
    credit.getAttribute('aria-label'),
    'Air quality data by Open-Meteo.com',
  );
  // A station's reading carries no model credit.
  air = { value: 'US AQI 40 · Good', detail: 'Paris · 3 km' };
  notifyLayers();
  await nextTick();
  assertSameNode(
    conditionRow('air-quality').querySelector('.spot-conditions__field-source'),
    null,
  );
});

test('a model air-quality estimate is a short row in the weather card, credited, never a Layers tile', async (t) => {
  // Ages are read against a clock held still, not the live one.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 30, 17, 30) });
  let reading = null;
  const { $, cards, notifyLayers } = fixture(t, [
    {
      id: 'air-quality',
      name: 'Air quality',
      enabled: true,
      // One station, far outside the view: none in view.
      records: [aqStation('Far', HERE.lat + 5, HERE.lon, 2, 'low')],
      stats: { count: 1, lastUpdate: Date.now() },
      module: {
        getValueAt: () =>
          reading ?? {
            value: 'US AQI 116 · Unhealthy for Sensitive Groups',
            short: 'AQI 116',
            measure: 'Unhealthy for Sensitive Groups',
            level: 'Unhealthy for Sensitive Groups',
            color: '#ff7e00',
            detail: 'Model estimate · Open-Meteo (CAMS)',
            model: true,
            credit: 'open-meteo',
            at: Date.now() - 9 * 60_000,
          },
      },
    },
  ]);
  cards.setView(localView());
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  assertSameNode(
    $('.view-context__tile--value[data-layer="air-quality"]'),
    null,
  );
  const row = $('.view-context__weather-layers [data-layer="air-quality"]');
  assert.match(
    row.querySelector('.view-context__weather-layer-name').textContent,
    /Air quality/,
  );
  const value = row.querySelector('.view-context__weather-layer-value');
  assert.equal(value.textContent.trim(), 'AQI 116');
  assert.equal(
    value
      .querySelector('.view-context__weather-layer-swatch')
      .style.getPropertyValue('--field-band'),
    '#ff7e00',
  );
  assert.equal(
    row.querySelector('.view-context__weather-layer-note').textContent,
    'Unhealthy for Sensitive Groups · Model estimate · Updated 9 min ago',
  );
  assert.doesNotMatch(row.textContent, /None in view|0 stations/);
  const credit = row.querySelector('a.view-context__weather-layer-credit');
  assert.equal(credit.getAttribute('href'), 'https://open-meteo.com/');
  // The source and licence are visible, as under Conditions here.
  assert.equal(credit.textContent.trim(), 'Open-Meteo (CAMS)');
  assert.match(row.textContent, /CC BY 4\.0/);
  assert.equal(credit.getAttribute('title'), 'CC BY 4.0');
  assert.equal(
    credit.getAttribute('aria-label'),
    'Air quality data by Open-Meteo.com',
  );
  assertSameNode(row.querySelector('.ui-chip'), null, 'no chip in the row');
  // A station's reading in the row: its count is the layer's card, not the note.
  reading = {
    value: 'US AQI 40 · Good',
    short: 'AQI 40',
    measure: 'Good',
    detail: 'Paris · 3 km',
  };
  notifyLayers();
  await nextTick();
  const station = $('.view-context__weather-layers [data-layer="air-quality"]');
  assert.equal(
    station.querySelector('.view-context__weather-layer-note').textContent,
    'Good · Paris · 3 km',
  );
  assertSameNode(
    station.querySelector('.view-context__weather-layer-credit'),
    null,
  );
});

test('Conditions here has no group when every field reading is outside coverage', async (t) => {
  const { $ } = await selectedFlightWith(t, [
    fieldLayer('air-quality', 'Air Quality', () => ({
      value: null,
      reason: 'No station within 50 km',
      outsideCoverage: true,
    })),
  ]);
  assert.equal($('.spot-conditions__fields'), null);
  assert.ok($('.spot-conditions .nearby-lists'), 'Nearby stays');
});

test("Conditions here leaves out the selected item's own layer", async (t) => {
  const station = {
    id: 'eccc:Chatham',
    provider: 'eccc',
    scale: 'AQHI',
    value: 2,
    band: 'low',
    name: 'Chatham',
    lat: HERE.lat,
    lon: HERE.lon,
  };
  const { cards } = fixture(t, [
    {
      id: 'air-quality',
      name: 'Air Quality',
      enabled: true,
      records: [station],
      stats: { count: 1, lastUpdate: Date.now() },
      module: {
        getValueAt: () => ({ value: 'AQHI 2 · Low', detail: 'Chatham · 0 km' }),
      },
    },
    fieldLayer('gnss-integrity', 'GNSS integrity', () => ({
      value: 'Low interference',
    })),
  ]);
  cards.select({
    layerId: 'air-quality',
    id: station.id,
    label: 'Chatham',
    lat: station.lat,
    lon: station.lon,
    record: station,
  });
  await nextTick();
  assert.equal(conditionRow('air-quality'), null, 'not the card again');
  assert.ok(conditionRow('gnss-integrity'), 'other layers stay');
});

const airQualityColor = (band) =>
  usAqiBand({ low: 40, moderate: 60, high: 170, 'very-high': 220 }[band]).color;

// A Toronto view, zoomed in, with Air Quality and GNSS integrity on.
const aqStation = (id, lat, lon, value, band) => ({
  id: `eccc:${id}`,
  provider: 'eccc',
  scale: 'AQHI',
  value,
  band,
  name: id,
  lat,
  lon,
});
const realAirQuality = (readings = []) =>
  createAirQualityLayer({
    source: {
      definitions: [
        {
          id: 'regional',
          title: 'Regional',
          network: 'Regional',
          parameters: ['PM2.5'],
        },
      ],
      getSnapshot: async () => onAqiPeriods(readings),
    },
    overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
  });

test('Within: a weather layer with items and a reading here keeps its reading in the weather card, never as a Layers tile', async (t) => {
  const { $, cards, dataManager, notifyLayers } = fixture(t, [
    {
      id: 'air-quality',
      name: 'Air Quality',
      enabled: true,
      records: [
        aqStation('North', HERE.lat + 0.05, HERE.lon, 2, 'low'),
        aqStation('South', HERE.lat - 0.05, HERE.lon, 3, 'low'),
      ],
      stats: { count: 2, lastUpdate: Date.now() },
      module: {
        getValueAt: () => ({
          value: 'AQHI 2 · Low',
          detail: 'North · 6 km',
          stale: true,
          at: Date.now() - 3 * 3_600_000,
          level: 'low',
          color: airQualityColor('low'),
        }),
      },
    },
  ]);
  cards.setView(localView());
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  assertSameNode(
    $('.view-context__tile--value[data-layer="air-quality"]'),
    null,
    'no reading tile under Layers',
  );
  const row = () =>
    $('.view-context__weather-layers [data-layer="air-quality"]');
  assert.equal(
    row().querySelector('.view-context__dot').getAttribute('aria-label'),
    'Updated 3 h ago',
  );
  assert.equal(
    row().querySelector('.view-context__weather-layer-value').textContent,
    'AQHI 2 · Low',
  );
  assert.match(
    row().querySelector('.view-context__weather-layer-note').textContent,
    /North · 6 km/,
  );
  // The stations keep their card, with their count.
  const card = $('.layer-card[data-layer="air-quality"]');
  assert.ok(card);
  assert.match(card.textContent, /2/);
  const layer = dataManager().layers.get('air-quality');
  layer.stats = { ...layer.stats, degraded: true };
  notifyLayers();
  await nextTick();
  assert.equal(
    row().querySelector('.view-context__dot').getAttribute('aria-label'),
    'Degraded',
  );

  let status = { loading: true };
  t.mock.method(cards, 'inspectorGroups', () => [
    {
      layerId: 'air-quality',
      scope: 'none',
      count: null,
      items: [],
      ...status,
    },
  ]);
  for (const state of [{ loading: true }, { readFailed: true }]) {
    status = state;
    const view = localView();
    cards.setView({ ...view, center: { ...HERE, lat: HERE.lat + 0.01 } });
    await nextTick();
    assert.equal(
      row().querySelector('.view-context__weather-layer-value').textContent,
      'AQHI 2 · Low',
    );
    assertSameNode(
      $('.view-context__tile--value[data-layer="air-quality"]'),
      null,
    );
  }
});

test('Within: with no reading here, the count tile stays as it was', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'air-quality',
      name: 'Air Quality',
      enabled: true,
      records: [aqStation('North', HERE.lat + 0.05, HERE.lon, 2, 'low')],
      stats: { count: 1, lastUpdate: Date.now() },
      module: {
        getValueAt: () => ({ value: null, reason: 'No station within 50 km' }),
      },
    },
  ]);
  cards.setView(localView());
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  // The count is the layer's card; the reading keeps its own tile.
  const count = $('.layer-card[data-layer="air-quality"]');
  assert.equal(count.querySelector('strong').textContent, '1');
  assert.equal(count.querySelector('.view-context__tile-count'), null);
  const value = $(
    '.view-context__tile--value[data-layer="air-quality"], .view-context__weather-layers [data-layer="air-quality"]',
  );
  assert.match(value.querySelector('strong').textContent, /—/);
  assert.match(value.textContent, /No station within 50 km/);
});

test('Within: a GNSS reading is its band pill, the score name under it', async (t) => {
  const { $, cards } = fixture(t, [
    fieldLayer('gnss-integrity', 'GNSS integrity', () => ({
      value: 'Low-accuracy score < 2%',
      short: '< 2%',
      measure: 'Low-accuracy score',
      detail: '1 of 9 aircraft reported low accuracy',
      level: 'low',
      color: GNSS_LEVEL_COLORS.low,
    })),
  ]);
  cards.setView(localView());
  await nextTick();
  const tile = $('.view-context__tile--value[data-layer="gnss-integrity"]');
  const strong = tile.querySelector('strong');
  assert.ok(strong.classList.contains('field-pill'));
  assert.equal(strong.textContent.trim(), '< 2%');
  assert.doesNotMatch(strong.textContent, /Low-accuracy score/);
  assert.equal(strong.dataset.level, 'low');
  assert.ok(strong.querySelector('.spot-conditions__field-swatch'));
  const smalls = [...tile.querySelectorAll('small')].map((n) => n.textContent);
  assert.ok(smalls.includes('Low-accuracy score'));
  assert.ok(smalls.includes('1 of 9 aircraft reported low accuracy'));
});

test('local GNSS shows sampled best-band areas without a worst-area list', async (t) => {
  const cells = [
    { id: 'a', ...HERE },
    { id: 'b', ...HERE },
  ];
  const { $, cards } = fixture(t, [
    {
      ...fieldLayer('gnss-integrity', 'GNSS integrity', () => null),
      module: {
        getAnalystRecords: undefined,
        getValueAt: () => null,
        getContextPopulation: () => cells,
        getContextSummary: ({ population }) => ({
          bands: [
            {
              label: '< 2%',
              count: population.length,
              color: GNSS_LEVEL_COLORS.low,
            },
          ],
          items: [],
          note: 'Sampled around views you visited',
        }),
      },
    },
  ]);
  const view = { ...localView(), heightM: 80_000 };
  const block = () => $('.view-context__summary[data-layer="gnss-integrity"]');
  cards.setView(view);
  await settleInspectorIndex();
  assert.ok(
    block(),
    'sampled areas remain visible when none is in a worse band',
  );
  assert.match(
    block().querySelector('.view-context__block-name').textContent,
    /GNSS integrity/i,
  );
  assert.equal(
    block().querySelector('.view-context__bar').getAttribute('aria-label'),
    '< 2% 2',
  );
  assert.match(block().textContent, /Sampled around views you visited/);
  assert.equal(block().querySelector('ul'), null);

  cards.setView({
    ...view,
    center: { lat: 0, lon: 0 },
    rect: { west: -1, east: 1, north: 1, south: -1 },
  });
  await settleInspectorIndex();
  assert.equal(block(), null, 'no sample summary outside the sampled area');
});

test('globe view: GNSS integrity counts its areas by band, says it is a sample, and its worst areas open their own card', async (t) => {
  const area = {
    id: '842a107ffffffff',
    lat: 33.1,
    lon: 35.2,
    aircraft: 4,
    degraded: 3,
    percentDegraded: 50,
    level: 'high',
    observedAt: Date.now() - 60_000,
  };
  const summary = {
    headline: '214 areas',
    bands: [
      { id: 'low', label: '< 2%', color: GNSS_LEVEL_COLORS.low, count: 200 },
      {
        id: 'medium',
        label: '2–10%',
        color: GNSS_LEVEL_COLORS.medium,
        count: 10,
      },
      { id: 'high', label: '> 10%', color: GNSS_LEVEL_COLORS.high, count: 4 },
    ],
    itemsLabel: 'Least accurate sampled areas',
    items: [
      {
        key: 'gnss-integrity:cell-a',
        lead: '> 10%',
        level: 'high',
        color: GNSS_LEVEL_COLORS.high,
        text: '3 of 4 aircraft',
        lat: 33.1,
        lon: 35.2,
        record: gnssAreaRecord(area),
      },
    ],
    note: 'Sampled around views you visited',
  };
  const { $, cards, flown } = fixture(t, [
    {
      ...fieldLayer('gnss-integrity', 'GNSS integrity', () => null),
      module: {
        getAnalystRecords: undefined,
        getValueAt: () => null,
        getContextPopulation: () => summary.items,
        getContextSummary: () => summary,
      },
    },
  ]);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  const block = $('.view-context__block[data-layer="gnss-integrity"]');
  assert.equal(
    block.querySelector('.view-context__block-head strong').textContent,
    '214 areas',
  );
  assert.match(
    block.querySelector('.view-context__summary-caption').textContent,
    /Updated|Live|…/,
  );
  const parts = [...block.querySelectorAll('.view-context__bar span')];
  assert.deepEqual(
    parts.map((part) => part.style.getPropertyValue('--part-color')),
    [GNSS_LEVEL_COLORS.low, GNSS_LEVEL_COLORS.medium, GNSS_LEVEL_COLORS.high],
  );
  assert.deepEqual(
    parts.map((part) => Number(part.style.flexGrow).toFixed(3)),
    [200 / 214, 10 / 214, 4 / 214].map((n) => n.toFixed(3)),
  );
  assert.match(
    block.querySelector('.view-context__summary-note').textContent,
    /Sampled around views you visited/,
  );
  const list = block.querySelector('.view-context__summary-rows ul');
  assert.equal(list.getAttribute('aria-label'), 'Least accurate sampled areas');
  const row = list.querySelector('button');
  assert.equal(row.dataset.rowLayer, 'gnss-integrity');
  assert.match(row.textContent, /> 10%/);
  assert.match(row.textContent, /3 of 4 aircraft/);
  assert.equal(row.querySelector('.field-pill').dataset.level, 'high');
  row.click();
  await nextTick();
  assert.equal(cards.card?.layerId, 'gnss-integrity');
  assert.equal(cards.card?.kind, 'GNSS area');
  assert.equal(cards.card?.title, 'Sampled GNSS area');
  assert.deepEqual(cards.card?.headline, ['lowAccuracyPct', 'scoreBand']);
  assert.equal(
    cards.card.facts.find(({ field }) => field === 'lowAccuracyPct')?.value,
    '50%',
  );
  assert.equal(cards.card?.lat, 33.1);
  assert.deepEqual(flown, [cards.card.key], 'flown to the area');
});

test('the Air Quality summary describes only the stations in view', async (t) => {
  const stations = [
    { name: 'Toronto', lon: HERE.lon, concentration: 3 },
    { name: 'Unrated', lon: HERE.lon + 3, concentration: 12 },
    { name: 'Vancouver', lon: HERE.lon - 3, concentration: 60 },
  ].map(({ name, lon, concentration }) => ({
    id: `regional:${name}`,
    provider: 'regional',
    stationId: name,
    name,
    lat: HERE.lat,
    lon,
    parameter: 'PM2.5',
    units: 'µg/m³',
    kind: 'observation',
    averagingMinutes: 60,
    observedMs: Date.now(),
    value: concentration,
    qualityFlagged: name === 'Unrated',
  }));
  const layer = realAirQuality(stations);
  const viewer = {};
  bindFakeDraw(viewer);
  layer.init(viewer);
  t.after(() => layer.destroy());
  layer.enable();
  assert.equal(await layer.update(), true);
  const { $, cards } = fixture(t, [
    {
      id: 'air-quality',
      name: 'Air Quality',
      enabled: true,
      module: layer,
      stats: layer.getStats(),
    },
  ]);
  const view = { ...localView(), heightM: 80_000 };
  cards.setView(view);
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  const summary = () => $('.view-context__summary[data-layer="air-quality"]');
  assertSameNode(
    $('.view-context__tile--value[data-layer="air-quality"]'),
    null,
    'its reading is a weather-card row, not a Layers tile',
  );
  assert.match(summary().textContent, /Stations rated: 1 of 1/);
  const parts = summary().querySelectorAll('.view-context__bar span');
  assert.equal(parts.length, 1);
  assert.equal(
    parts[0].style.getPropertyValue('--part-color'),
    airQualityColor('low'),
  );
  const rows = summary().querySelectorAll('.view-context__summary-rows button');
  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent, /Toronto/);

  cards.setView({ ...view, rect: { ...view.rect, west: HERE.lon - 4 } });
  await nextTick();
  assert.match(summary().textContent, /Stations rated: 2 of 2/);

  const label = () => summary().querySelector('ul').getAttribute('aria-label');
  assert.equal(label(), 'Highest air-quality readings in view');
  cards.setView({ ...view, heightM: 15_000 });
  await settleInspectorIndex();
  assert.match(label(), /in view/i);
  assert.equal(
    $('button[data-scope-layer="air-quality"]'),
    null,
    'no radius switch with nothing selected',
  );
  cards.setView({
    ...localView({ lat: HERE.lat, lon: HERE.lon + 3 }),
    heightM: 80_000,
  });
  await settleInspectorIndex();
  assert.match(summary()?.textContent ?? '', /Stations rated: 0 of 1/);
  assert.equal(summary().querySelector('.view-context__bar'), null);
  assert.equal(summary().querySelector('.view-context__summary-rows'), null);

  cards.setView({
    ...localView({ lat: 41.9, lon: 12.5 }),
    heightM: 80_000,
  });
  await settleInspectorIndex();
  const empty = $(
    '.view-context__tile[data-layer="air-quality"], .layer-card[data-layer="air-quality"], .view-context__weather-layers [data-layer="air-quality"]',
  );
  assert.equal(
    empty.querySelector('.view-context__dot').getAttribute('aria-label'),
    'Live',
  );
  // In the weather card, Air quality is one row: its reading here, with
  // the empty count under it.
  assert.match(empty.textContent, /None in view/);
  assert.equal(empty.querySelector('.view-context__bar'), null);
  assert.equal(empty.querySelector('[data-row-key]'), null);
});

test('globe Air Quality search shows only matching stations and restores the mixed-rated summary when cleared', async (t) => {
  const readings = [
    ['Requested Station', 5, false],
    ['Other Rated Station', 45, false],
    ['Other Unrated Station', 12, true],
  ].map(([name, value, qualityFlagged], index) => ({
    id: `regional:${index}`,
    provider: 'regional',
    stationId: String(index),
    name,
    lat: HERE.lat + index * 0.01,
    lon: HERE.lon,
    parameter: 'PM2.5',
    units: 'µg/m³',
    kind: 'observation',
    averagingMinutes: 60,
    observedMs: Date.now(),
    value,
    qualityFlagged,
  }));
  const layer = realAirQuality(readings);
  const viewer = {};
  bindFakeDraw(viewer);
  layer.init(viewer);
  t.after(() => layer.destroy());
  layer.enable();
  assert.equal(await layer.update(), true);
  const { $, cards } = fixture(t, [
    {
      id: 'air-quality',
      name: 'Air Quality',
      enabled: true,
      module: layer,
      stats: layer.getStats(),
    },
  ]);
  cards.setView({ ...localView(), heightM: 20_000_000 });
  await settleInspectorIndex();

  const block = () => $('.view-context__block[data-layer="air-quality"]');
  assert.match(block()?.textContent ?? '', /Stations rated: 2 of 3/);
  contextSearchOpen.value = true;
  contextSearchText.value = 'Requested Station';
  await nextTick();

  assert.ok(block());
  assert.equal(
    block().querySelector('.view-context__block-head strong').textContent,
    '1',
  );
  assert.match(block().getAttribute('aria-label'), /In view · 1/);
  assert.deepEqual(
    [
      ...block().querySelectorAll(
        '.view-context__block-rows .nearby-lists__name',
      ),
    ].map((row) => row.textContent),
    ['Requested Station'],
  );
  assert.doesNotMatch(
    block().textContent,
    /Other Rated Station|Other Unrated Station|Stations rated:/,
  );
  contextSearchText.value = '';
  await nextTick();
  assert.match(block()?.textContent ?? '', /Stations rated: 2 of 3/);
});

test('local Air Quality search shows matching stations with or without a centre reading', async (t) => {
  const readings = [
    ['Requested Station', 5, false],
    ['Other Rated Station', 45, false],
    ['Other Unrated Station', 12, true],
  ].map(([name, value, qualityFlagged], index) => ({
    id: `regional:${index}`,
    provider: 'regional',
    stationId: String(index),
    name,
    lat: HERE.lat + index * 0.01,
    lon: HERE.lon,
    parameter: 'PM2.5',
    units: 'µg/m³',
    kind: 'observation',
    averagingMinutes: 60,
    observedMs: Date.now(),
    value,
    qualityFlagged,
  }));
  const layer = realAirQuality(readings);
  const viewer = {};
  bindFakeDraw(viewer);
  layer.init(viewer);
  t.after(() => layer.destroy());
  layer.enable();
  assert.equal(await layer.update(), true);
  const { $, cards } = fixture(t, [
    {
      id: 'air-quality',
      name: 'Air Quality',
      enabled: true,
      module: layer,
      stats: layer.getStats(),
    },
  ]);
  const readAt = layer.getValueAt.bind(layer);
  let centreReading = true;
  layer.getValueAt = (...point) => (centreReading ? readAt(...point) : null);
  cards.setView(localView());
  await settleInspectorIndex();

  assert.ok(
    $(
      '.view-context__tile--value[data-layer="air-quality"], .view-context__weather-layers [data-layer="air-quality"]',
    ),
  );
  const block = () => $('.view-context__block[data-layer="air-quality"]');
  for (const hasReading of [true, false]) {
    centreReading = hasReading;
    cards.setView(localView());
    contextSearchOpen.value = true;
    contextSearchText.value = 'Requested Station';
    await nextTick();

    assert.deepEqual(
      [...(block()?.querySelectorAll('.nearby-lists__name') ?? [])].map(
        (row) => row.textContent,
      ),
      ['Requested Station'],
    );
    assert.doesNotMatch(
      block().textContent,
      /Other Rated Station|Stations rated:/,
    );
    contextSearchText.value = '';
    await nextTick();
  }
});

test('Air Quality in Context lists the worst readings in view by band, and a row opens and flies to the station', async (t) => {
  const north = aqStation('North', HERE.lat + 0.05, HERE.lon, 4, 'moderate');
  const records = [
    north,
    aqStation('South', HERE.lat - 0.05, HERE.lon, 2, 'low'),
  ];
  const summary = {
    caption: '2 stations reporting',
    bands: [
      { id: 'low', label: 'Low', color: airQualityColor('low'), count: 1 },
      {
        id: 'moderate',
        label: 'Moderate',
        color: airQualityColor('moderate'),
        count: 1,
      },
      { id: 'high', label: 'High', color: airQualityColor('high'), count: 0 },
      {
        id: 'very-high',
        label: 'Very High',
        color: airQualityColor('very-high'),
        count: 0,
      },
    ],
    itemsLabel: 'Highest air-quality readings in view',
    items: [
      {
        key: north.id,
        lead: 'AQHI 4',
        level: 'moderate',
        color: airQualityColor('moderate'),
        text: 'North · Moderate',
        lat: north.lat,
        lon: north.lon,
        record: north,
      },
    ],
    note: 'Canada only · ECCC AQHI network',
  };
  const { $, cards, flown } = fixture(t, [
    {
      id: 'air-quality',
      name: 'Air Quality',
      enabled: true,
      records,
      stats: { count: 2, lastUpdate: Date.now() },
      module: {
        getValueAt: () => ({ value: null, reason: 'No station within 50 km' }),
        getContextPopulation: () => records,
        getContextSummary: () => summary,
      },
    },
  ]);
  cards.setView({ ...localView(), heightM: 300_000 });
  await nextTick();
  await settleInspectorIndex();
  const section = $('.view-context__summary[data-layer="air-quality"]');
  assert.ok(section, 'its scoped reporting list');
  assert.match(section.textContent, /2 stations reporting/);
  assert.match(section.textContent, /Canada only · ECCC AQHI network/);
  const parts = [...section.querySelectorAll('.view-context__bar span')];
  assert.equal(parts.length, 2, 'bands with stations only');
  assert.equal(
    parts[1].style.getPropertyValue('--part-color'),
    airQualityColor('moderate'),
  );
  const row = section.querySelector('.view-context__summary-rows button');
  assert.equal(
    section.querySelector('ul').getAttribute('aria-label'),
    'Highest air-quality readings in view',
  );
  assert.match(row.querySelector('.field-pill').textContent, /AQHI 4/);
  assert.match(row.textContent, /North · Moderate/);
  row.click();
  await nextTick();
  assert.equal(cards.card?.layerId, 'air-quality');
  assert.equal(cards.card?.identity.id, north.id);
  assert.deepEqual(flown, [cards.card.key], 'flown to the station');
  // At globe view the same list sits in the layer's block.
  cards.clear();
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await nextTick();
  const block = $(
    '.view-context .view-context__block[data-layer="air-quality"]',
  );
  assert.ok(block.querySelector('.view-context__summary-rows button'));
  assert.match(block.textContent, /Canada only/);
});

test('an air-quality station card leads with its reading on the computed US AQI scale', async (t) => {
  const layer = realAirQuality();
  const station = {
    id: 'aqi:Chatham',
    provider: 'regional',
    name: 'Chatham',
    parameter: 'aqi',
    scale: 'US AQI',
    value: 40,
    aqi: { index: 40 },
    lat: HERE.lat,
    lon: HERE.lon,
  };
  const { $, cards } = fixture(t, [
    {
      id: 'air-quality',
      name: 'Air Quality',
      enabled: true,
      records: [station],
      stats: { count: 1, lastUpdate: Date.now() },
      module: {
        getValueAt: () => null,
        describeReading: (record) => layer.describeReading(record),
      },
    },
  ]);
  cards.select({
    layerId: 'air-quality',
    id: station.id,
    label: 'Chatham',
    lat: station.lat,
    lon: station.lon,
    record: station,
  });
  await nextTick();
  const hero = $('#entity-card .reading-hero');
  assert.ok(hero, 'one hero reading');
  assert.equal(hero.getAttribute('aria-label'), 'US AQI 40, Good');
  assert.equal(
    hero.style.getPropertyValue('--field-band'),
    airQualityColor('low'),
  );
  assert.match(
    hero.querySelector('.reading-hero__value').textContent,
    /US AQI\s*40/,
  );
  assert.equal(hero.querySelector('.field-pill').textContent.trim(), 'Good');
  const segments = [...hero.querySelectorAll('.reading-hero__scale span')];
  assert.deepEqual(
    segments.map((segment) => segment.getAttribute('title')),
    [
      'Good',
      'Moderate',
      'Unhealthy for Sensitive Groups',
      'Unhealthy',
      'Very Unhealthy',
      'Hazardous',
    ],
  );
  assert.ok(hero.querySelector('.reading-hero__marker'));
  assert.equal($('#entity-card .entity-card__tiles'), null);
});

test('a selected card has no Conditions here group without field layers', async (t) => {
  const { $ } = await selectedFlightWith(t, []);
  assert.ok($('.spot-conditions'));
  assert.equal($('.spot-conditions__fields'), null);
});

test('an active search keeps the Data Layers action when no layers are suggested', async (t) => {
  const { $, cards, pinia } = fixture(t, [{ id: 'wind', enabled: true }]);
  const action = t.mock.method(usePanelChromeStore(pinia), 'act');
  cards.setView(localView());
  await nextTick();
  assert.equal($('.view-context__pointer'), null);
  contextSearchOpen.value = true;
  contextSearchText.value = 'wind';
  await nextTick();
  $('.view-context__pointer').click();
  assert.deepEqual(
    action.mock.calls.map(({ arguments: args }) => args),
    [
      ['reveal', 'data-panel'],
      ['toggle', 'data-panel'],
    ],
  );
});

test('a globe breakdown and count update together when visible records change', async (t) => {
  const flights = flightsOn([
    { ...flight('one', 1, 1), aircraftClass: 'airliner' },
    { ...flight('two', 2, 2), aircraftClass: 'airliner' },
    { ...flight('three', 3, 3), aircraftClass: 'fastjet' },
  ]);
  const { $, cards, notifyLayers } = fixture(t, [flights]);
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  assert.ok($('.view-context__block[data-layer="flights"] .view-context__bar'));
  flights.records = flights.records.slice(0, 1);
  flights.stats = { count: 1, lastUpdate: Date.now() };
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(
    $('.view-context__block[data-layer="flights"] strong').textContent,
    '1',
  );
  assert.match(
    $(
      '.view-context__block[data-layer="flights"] .view-context__bar',
    ).getAttribute('aria-label'),
    /Airliners 1/,
  );
});

test('clearing a Flights filter immediately recomputes the Context panel breakdown on post-refill panel invalidation and refreshLayer', async (t) => {
  const flights = flightsOn([
    { ...flight('b1', 1, 1), aircraftClass: 'bizjet' },
    { ...flight('b2', 2, 2), aircraftClass: 'bizjet' },
  ]);
  const { $, cards, notifyLayers } = fixture(t, [flights]);
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  assert.match(
    $(
      '.view-context__block[data-layer="flights"] .view-context__bar',
    ).getAttribute('aria-label'),
    /Business jets 2/,
  );

  // Simulate filter clear: params fires before refill completes, then refill
  // populates helicopters & airliners and calls refreshLayer('flights').
  notifyLayers({ type: 'params', layerId: 'flights' });
  await settleInspectorIndex();
  flights.records = [
    ...flights.records,
    { ...flight('h1', 3, 3), aircraftClass: 'helicopter' },
    { ...flight('a1', 4, 4), aircraftClass: 'airliner' },
  ];
  flights.stats = { count: 4, lastUpdate: Date.now() };
  cards.refreshLayer('flights');
  await settleInspectorIndex();
  const label = $(
    '.view-context__block[data-layer="flights"] .view-context__bar',
  ).getAttribute('aria-label');
  assert.match(label, /Business jets 2/);
  assert.match(label, /Helicopters 1/);
  assert.match(label, /Airliners 1/);
});

test('Bike Share stations use the same identity on the map and in Nearby', async (t) => {
  const stations = [
    { key: 'fixture:1', name: 'Library Dock', bikes: 7, lat: HERE.lat },
    { key: 'fixture:2', name: 'Market Dock', bikes: 3, lat: HERE.lat + 0.01 },
  ];
  const state = {
    _enabled: true,
    _stationRenderMap: new Map(
      stations.map((station, index) => [
        station.key,
        {
          key: station.key,
          stationName: station.name,
          stationId: String(index + 1),
          cityId: 'fixture',
          lat: station.lat,
          lon: HERE.lon,
          bikesAvailable: station.bikes,
          docksAvailable: 4,
        },
      ]),
    ),
    _stationInfoCache: new Map([
      [
        'fixture',
        new Map(
          stations.map((station, index) => [
            String(index + 1),
            { lat: station.lat, lon: HERE.lon },
          ]),
        ),
      ],
    ]),
  };
  const module = createBikeShareControls({ state, parts: {} }).methods;
  const { $, cards, dataManager } = fixture(t, [
    {
      id: 'bikeshare',
      name: 'Bike Share',
      enabled: true,
      module,
      stats: { count: 2 },
    },
  ]);
  registerPickOwner(
    'bikeshare',
    (id) => state._stationRenderMap.has(id) || id === 'city:fixture',
  );
  t.after(() => unregisterPickOwner('bikeshare'));
  const pick = (id, set) =>
    resolvePickedContext({ id, set }, { dataManager: dataManager() });
  cards.setView(localView());
  await settleInspectorIndex();

  const station = pick('fixture:1', 'bikeshare:1:stations');
  assert.ok(cards.select(station));
  await settleInspectorIndex();
  assert.equal(cards.card.title, 'Library Dock');
  assert.equal(cards.card.lat, HERE.lat);
  assert.match($('.entity-card__tiles').textContent, /Bikes\s*7/);
  const nearby = $('.spot-conditions [data-row-layer="bikeshare"]');
  assert.ok(nearby);
  assert.match(nearby.textContent, /Market Dock/);
  nearby.click();
  await nextTick();
  assert.equal(cards.card.identity.id, 'fixture:2');
  assert.equal(cards.card.title, 'Market Dock');
  assert.equal(pick('city:fixture', 'bikeshare:1:coverage'), null);
});

test('a layer holding nothing says why in place of its 0', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'bikeshare',
      name: 'Bikeshare',
      enabled: true,
      records: [],
      stats: {
        count: 0,
        status: 'zoom-in',
        statusMessage: 'Zoom in to see bikes',
      },
    },
    flightsOn([]),
  ]);
  cards.setView({ ...localView(), heightM: 120_000 });
  await settleInspectorIndex();
  // The reason reads under the layer's name; its count stays in the head.
  const bikes = $(
    ':is(.view-context__tile, .layer-card)[data-layer="bikeshare"]',
  );
  assert.ok(bikes);
  assert.equal(bikes.querySelector('strong').textContent, '0');
  assert.match(
    bikes.querySelector('.layer-card__scope').textContent,
    /Zoom in/,
  );
  assert.match(
    $(':is(.view-context__tile, .layer-card)[data-layer="flights"] strong')
      .textContent,
    /^0$/,
    'a plain 0 stays a 0',
  );
});

test("folded, Context's name opens it, as its ◀ button does", async (t) => {
  const { $, pinia, close } = fixture(t, [flightsOn([])]);
  const chrome = usePanelChromeStore(pinia);
  const acted = [];
  const act = chrome.act;
  chrome.act = (...args) => acted.push(args);
  t.after(() => {
    chrome.act = act;
  });
  close();
  await nextTick();
  const name = $('#global-context-panel .context-title-open');
  assert.ok(name, 'folded, the name is a button');
  assert.equal(name.tagName, 'BUTTON');
  name.click();
  assert.deepEqual(acted, [['toggle', 'global-context-panel']]);
});

test('folded, opening Context from its name by keyboard moves focus to the expanded header', async (t) => {
  const { $, pinia, close, open } = fixture(t, [flightsOn([])]);
  const chrome = usePanelChromeStore(pinia);
  const act = chrome.act;
  // As PanelChrome answers it: the panel opens.
  chrome.act = (name, id) => {
    if (name === 'toggle' && id === 'global-context-panel') open();
  };
  t.after(() => {
    chrome.act = act;
  });
  close();
  await nextTick();
  const name = $('#global-context-panel .context-title-open');
  name.focus();
  name.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  await nextTick();
  await nextTick();
  assert.equal($('#global-context-panel .context-title-open'), null);
  assert.ok(
    document.activeElement?.closest('#global-context-panel .ui-panel__head'),
    `focus is in the header, not on ${document.activeElement?.tagName}`,
  );
});

test('closing Context releases the old camera list host and reopening keeps the list', async (t) => {
  const { $, close, open } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [],
      stats: { count: 0, loading: true },
    },
  ]);
  await nextTick();
  await nextTick();

  const list = $('[data-list-card="cctv"]');
  assert.ok(list);
  const oldHost = list.parentElement;
  assert.ok(oldHost.closest('#context-body'));
  close();
  await nextTick();
  await nextTick();

  assert.equal(oldHost.isConnected, false);
  assert.equal(oldHost.childNodes.length, 0);
  assert.equal(list.isConnected, true);
  assert.ok(list.closest('[hidden]'));

  open();
  await nextTick();
  await nextTick();
  assert.equal($('[data-list-card="cctv"]'), list);
  assert.ok(list.closest('#context-body'));
});

test('a layer turned on at globe view shows its block at once, as Loading, not at the next refresh', async (t) => {
  const cameras = {
    id: 'cctv',
    name: 'CCTV',
    enabled: false,
    records: [],
    stats: { count: 0, loading: true },
  };
  const { $, cards, notifyLayers } = fixture(t, [
    flightsOn([flight('near01', 28.1, -80)]),
    cameras,
  ]);
  cards.setView({ center: { lat: 28, lon: -80 }, heightM: 18_000_000 });
  await nextTick();
  assert.equal($('[data-list-card="cctv"]'), null);
  cameras.enabled = true;
  notifyLayers();
  await nextTick();
  const block = $('[data-list-card="cctv"]');
  assert.ok(block, 'the block shows without waiting for the refresh');
  assert.match(block.textContent, /Loading/);

  cameras.records = [
    { id: 'near', name: 'Near camera', lat: 28, lon: -80 },
    { id: 'far', name: 'Far camera', lat: -28, lon: 100 },
  ];
  cameras.stats = { count: 32, lastUpdate: Date.now() };
  notifyLayers();
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  assert.equal(block.querySelector('strong').textContent, '2');
  assert.match(block.textContent, /Near camera/);
  assert.match(block.textContent, /Far camera/);
  contextSearchOpen.value = true;
  contextSearchText.value = 'Far camera';
  await settleInspectorIndex();
  assert.match(block.textContent, /Far camera/);
  assert.doesNotMatch(block.textContent, /Near camera/);
  assert.equal($('.view-context__empty'), null);
});

async function settleWeather(t) {
  await nextTick();
  t.mock.timers.tick(400);
  await turn();
  await nextTick();
}

test('while the timeline replays, the header reads its time and a weather reading says it is live', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: Date.UTC(2026, 8, 20, 16, 25),
  });
  t.after(() => worldClock.goLive());
  const brief = async () => ({
    weather: {
      temperatureC: 18,
      apparentTemperatureC: 17,
      weatherCode: 2,
      source: 'open-meteo',
      observedAt: new Date(Date.now() - 3_600_000).toISOString(),
    },
  });
  const { $, point } = fixture(t, [flightsOn([])], { brief });
  point(HERE);
  await settleWeather(t);
  const header = () => $('.view-context__region').textContent;
  const weather = () => $('.view-context__weather').textContent;
  assert.match(weather(), /18 °C/);
  assert.doesNotMatch(weather(), /Live/);
  worldClock.pause();
  worldClock.seek(Date.UTC(2026, 0, 2, 4, 8, 30));
  await nextTick();
  assert.match(header(), /04:08 UTC$/);
  const row = $('.spot-conditions__weather-now');
  assert.match(row.textContent, /Partly cloudy · feels 17°/);
  assert.doesNotMatch(row.textContent, /Live|Updated/);
  const note = row.nextElementSibling;
  assert.match(note.textContent, /Live · Updated 1 h ago/);
  const css = styleFixture(
    t,
    ['spot-conditions', 'entity-card'],
    row.parentElement.outerHTML,
  );
  const style = css('.spot-conditions__weather-now + *');
  assert.equal(style.overflowWrap, 'anywhere');
  assert.notEqual(style.whiteSpace, 'nowrap');
  assert.notEqual(style.textOverflow, 'ellipsis');
  worldClock.goLive();
  await nextTick();
  assert.doesNotMatch(weather(), /Live/);
  assert.match(weather(), /Updated 1 h ago/);
});

function daylightTile() {
  return [
    ...document.querySelectorAll(
      '.view-context__tiles--facts .view-context__tile',
    ),
  ].find((tile) => /Daylight/.test(tile.textContent));
}

function daylight() {
  return daylightTile()?.querySelector('strong').textContent;
}

test('the local clock and daylight follow the replay season and return to live', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: Date.UTC(2026, 8, 20, 16, 25, 59),
  });
  t.after(() => worldClock.goLive());
  const brief = async () => ({
    weather: { temperatureC: 18, timeZone: 'America/Chicago' },
  });
  const { $, point } = fixture(t, [], { brief });
  point({ lat: 41.88, lon: -87.63 });
  await settleWeather(t);
  const header = () => $('.view-context__region').textContent;
  const weatherTile = () => $('[data-context-section="weather"]').textContent;
  const liveDaylight = daylight();
  assert.match(header(), /11:25 local, 16:25 UTC$/);
  assert.doesNotMatch(weatherTile(), /Live/);
  worldClock.pause();
  worldClock.seek(Date.UTC(2026, 0, 15, 18));
  await nextTick();
  assert.match(header(), /12:00 local, 18:00 UTC$/);
  assert.match(daylight(), /^9h /);
  assert.match(weatherTile(), /18 °C.*Live/);
  worldClock.seek(Date.UTC(2026, 6, 25, 18));
  await nextTick();
  assert.match(header(), /13:00 local, 18:00 UTC$/);
  assert.match(daylight(), /^14h /);
  t.mock.timers.tick(1000);
  worldClock.goLive();
  await nextTick();
  assert.match(header(), /11:26 local, 16:26 UTC$/);
  assert.equal(daylight(), liveDaylight);
  assert.doesNotMatch(weatherTile(), /Live/);
});

test('replay ignores the current weather offset for the clock and daylight', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: Date.UTC(2026, 8, 20, 16, 25),
  });
  t.after(() => worldClock.goLive());
  const brief = async () => ({
    weather: { temperatureC: 18, utcOffsetSeconds: -18_000 },
  });
  const { $, point } = fixture(t, [], { brief });
  point({ lat: 41.88, lon: -87.63 });
  await settleWeather(t);
  const clock = () =>
    $('.view-context__region--clock span:last-child').textContent;
  assert.equal(clock(), '11:25 local, 16:25 UTC');
  worldClock.pause();
  worldClock.seek(Date.UTC(2026, 0, 15, 18));
  await nextTick();
  const winterClock = clock();
  // At 05:30 UTC, solar time is still on the 14th but UTC−05 is on the 15th.
  worldClock.seek(Date.UTC(2026, 0, 15, 5, 30));
  await nextTick();
  assert.deepEqual([winterClock, daylight()], ['18:00 UTC', '9h 27m']);
  worldClock.goLive();
  await nextTick();
  assert.equal(clock(), '11:25 local, 16:25 UTC');
});

async function playFor(t, ms, play) {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  play();
  elapsed = ms;
  await new Promise((resolve) => {
    t.after(worldClock.subscribe(resolve));
  });
  await nextTick();
  assert.equal(worldClock.isPlaying(), true);
}

test('replay crosses local midnight within one UTC minute on a seek and during playback', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => worldClock.goLive());
  const brief = async () => ({
    weather: { temperatureC: 18, timeZone: 'Africa/Monrovia' },
  });
  const { $, point } = fixture(t, [], { brief });
  point({ lat: 6.3, lon: -10.8 });
  await settleWeather(t);
  const clock = () =>
    $('.view-context__region--clock span:last-child').textContent;
  // Monrovia was 44 minutes and 30 seconds behind UTC.
  worldClock.seek(Date.UTC(1971, 2, 21, 0, 44, 45));
  await nextTick();
  assert.deepEqual([clock(), daylight()], ['00:00 local, 00:44 UTC', '12h 7m']);
  worldClock.seek(Date.UTC(1971, 2, 21, 0, 44, 15));
  await nextTick();
  assert.deepEqual([clock(), daylight()], ['23:59 local, 00:44 UTC', '12h 6m']);

  await playFor(t, 15_000, () => worldClock.play({ continuous: true }));
  assert.deepEqual([clock(), daylight()], ['00:00 local, 00:44 UTC', '12h 7m']);
});

test('with Satellites on, Timeline playback updates daylight at solar midnight within one UTC minute', async (t) => {
  const at = Date.UTC(2026, 2, 20, 23, 17);
  t.mock.timers.enable({ apis: ['Date'], now: at + 3_600_000 });
  t.after(() => worldClock.goLive());
  const satellites = { id: 'satellites', name: 'Satellites', enabled: true };
  const { cards, pinia, notifyLayers } = fixture(t, [satellites]);
  const span = { start: at - 3_600_000, end: at + 7_200_000 };
  t.after(worldClock.hold(satellites.id));
  t.after(
    worldClock.register({
      id: satellites.id,
      coverage: () => (satellites.enabled ? span : null),
    }),
  );
  const timeline = useWorldTimeStore(pinia);
  assert.ok(timeline.time.supported && timeline.time.span);
  cards.setView({ center: { lat: 70, lon: 10.51 }, heightM: 40_000 });
  timeline.scrub(at);
  await nextTick();
  const scrubbed = daylight();
  await playFor(t, 57_600, timeline.togglePlay);
  assert.deepEqual([scrubbed, daylight()], ['12h 19m', '12h 27m']);
  satellites.enabled = false;
  notifyLayers();
  worldClock.coverageChanged();
  await nextTick();
  assert.equal(timeline.time.span, null);
  assert.equal(daylight(), '12h 27m');
});

test('Context can return to live after Satellites goes off and only Live Flights remains', async (t) => {
  const now = Date.UTC(2026, 2, 21, 14);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  t.after(() => worldClock.goLive());
  const satellites = { id: 'satellites', name: 'Satellites', enabled: true };
  const flights = flightsOn([]);
  const { $, cards, point, pinia, notifyLayers } = fixture(
    t,
    [satellites, flights],
    {
      brief: async () => ({ weather: { temperatureC: 18 } }),
    },
  );
  point({ lat: 70, lon: 10.51 });
  await settleWeather(t);
  t.after(worldClock.hold(satellites.id));
  t.after(
    worldClock.register({
      id: satellites.id,
      coverage: () =>
        satellites.enabled ? { start: now - 2 * 86_400_000, end: now } : null,
    }),
  );
  const app = createApp(WorldTimeline).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const scrub = (at) => {
    const input = $('#world-timeline input[type=range]');
    input.value = String(at);
    input.dispatchEvent(new Event('input'));
  };
  scrub(Date.UTC(2026, 2, 20, 13, 25));
  await nextTick();
  const back = () => $('.view-context [data-return-live]');
  assert.equal(back(), null);
  satellites.enabled = false;
  notifyLayers();
  worldClock.coverageChanged();
  await nextTick();
  assert.equal($('#world-timeline'), null);
  assert.match($('.view-context__region').textContent, /13:25 UTC$/);
  assert.equal(daylight(), '12h 19m');
  assert.match($('.view-context__weather').textContent, /18 °C.*Live/);
  const section = $('.view-context');
  const focusSpy = t.mock.method(section, 'focus');
  const button = back();
  assert.ok(button);
  assert.equal(button.textContent.trim(), 'Back to live');
  button.focus();
  assertSameNode(document.activeElement, button);
  button.click();
  await nextTick();
  assert.equal(worldClock.isLive(), true);
  assert.match($('.view-context__region').textContent, /14:00 UTC$/);
  assert.equal(daylight(), undefined);
  assert.doesNotMatch($('.view-context__weather').textContent, /Live/);
  assert.equal(back(), null);
  assertSameNode(document.activeElement, section);
  assert.deepEqual(focusSpy.mock.calls.at(-1)?.arguments, [
    { preventScroll: true },
  ]);

  // At globe scale, turning off the last layer keeps the replay clock visible
  // alongside the no-layers message and restores focus on return to live.
  flights.enabled = false;
  satellites.enabled = true;
  cards.setView({ center: { lat: 70, lon: 10.51 }, heightM: 20_000_000 });
  notifyLayers();
  worldClock.coverageChanged();
  await nextTick();
  scrub(Date.UTC(2026, 2, 20, 13, 25));
  await nextTick();
  assert.match($('.view-context__region').textContent, /13:25 UTC/);
  assert.equal(back(), null);
  satellites.enabled = false;
  notifyLayers();
  worldClock.coverageChanged();
  await nextTick();
  assert.equal($('#world-timeline'), null);
  assert.match(
    $('.view-context__region').textContent,
    /13:25 UTC.*No layers on/,
  );
  const globeBack = back();
  assert.ok(globeBack);
  assert.equal(globeBack.textContent.trim(), 'Back to live');
  globeBack.focus();
  assertSameNode(document.activeElement, globeBack);
  globeBack.click();
  await nextTick();
  assert.equal(worldClock.isLive(), true);
  assert.equal($('.view-context__region').textContent, 'No layers on');
  assert.equal(back(), null);
  assertSameNode(document.activeElement, section);
  assert.deepEqual(focusSpy.mock.calls.at(-1)?.arguments, [
    { preventScroll: true },
  ]);
});

test('a hidden Context skips replay frames and catches up when shown', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: Date.UTC(2026, 8, 20, 16, 25),
  });
  const brief = async () => ({ weather: { temperatureC: 18 } });
  const { $, cards, pinia, point } = fixture(t, [flightsOn([])], { brief });
  t.after(() => {
    worldClock.setRate(1);
    worldClock.goLive();
  });
  point(HERE);
  await settleWeather(t);
  const view = $('.view-context');
  const header = () => $('.view-context__region').textContent;
  const { publishPhoneShell } = useDisplayStore(pinia);
  publishPhoneShell({ enabled: true, sheet: 'layers' });
  assert.equal(cards.inspector.shown, false);
  worldClock.seek(Date.UTC(2026, 0, 2, 4, 8, 30));
  await nextTick();
  const hiddenHeader = header();
  await playFor(t, 60, () => worldClock.play({ continuous: true, rate: 3600 }));
  assert.equal($('.view-context'), view, 'Context stays mounted while hidden');
  assert.equal(
    header(),
    hiddenHeader,
    'replay frames leave the hidden header alone',
  );

  worldClock.pause();
  publishPhoneShell({ enabled: true, sheet: 'context' });
  await nextTick();
  const utc = new Date(worldClock.now()).toISOString().slice(11, 16);
  assert.notEqual(header(), hiddenHeader);
  assert.match(header(), new RegExp(`${utc} UTC$`));
});

test('Daylight keeps the current day when panning west without a zone name or with offset-only weather', async (t) => {
  const t1 = Date.UTC(2026, 2, 20, 1, 0);
  const t2 = Date.UTC(2026, 2, 20, 22, 0);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: t1 });
  t.after(() => worldClock.goLive());
  let offset = null;
  const brief = async () =>
    offset === null
      ? null
      : { weather: { temperatureC: 18, utcOffsetSeconds: offset } };
  const { point } = fixture(t, [], { brief });
  worldClock.pause();
  worldClock.seek(t1);
  point({ lat: 70, lon: 0 });
  await settleWeather(t);
  assert.equal(daylightTile().querySelector('strong').textContent, '12h 19m');
  worldClock.seek(t2);
  await nextTick();
  point({ lat: 70, lon: -45 });
  await settleWeather(t);
  assert.equal(
    daylightTile().querySelector('strong').textContent,
    '12h 19m',
    'solar longitude day stays on March 20',
  );

  // Repeat with offset-only weather (no timeZone name).
  offset = 0;
  worldClock.seek(t1);
  point({ lat: 70, lon: 0.1 });
  await settleWeather(t);
  assert.equal(daylightTile().querySelector('strong').textContent, '12h 19m');
  worldClock.seek(t2);
  await nextTick();
  offset = -5 * 3600;
  point({ lat: 70, lon: -45.1 });
  await settleWeather(t);
  assert.equal(
    daylightTile().querySelector('strong').textContent,
    '12h 19m',
    'offset-only day stays on March 20',
  );
});

test('Context offers Back to live when the Timeline refresh finds no coverage', async (t) => {
  const now = Date.UTC(2026, 2, 21, 14);
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now });
  const host = { id: 'host-snapshots', name: 'Host snapshots', enabled: true };
  const { $, pinia } = fixture(t, [host]);
  t.after(() => worldClock.goLive());
  let coverage = { start: now - 2 * 86_400_000, end: now };
  t.after(worldClock.hold(host.id));
  t.after(worldClock.register({ id: host.id, coverage: () => coverage }));
  const app = createApp(WorldTimeline).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());

  useWorldTimeStore(pinia).scrub(Date.UTC(2026, 2, 20, 13, 25));
  await nextTick();
  const back = () => $('.view-context [data-return-live]');
  assert.ok($('#world-timeline'));
  assert.equal(back(), null);

  // Host timelines may lose coverage without notifying the clock.
  coverage = null;
  t.mock.timers.tick(1000);
  await nextTick();
  assert.equal($('#world-timeline'), null);
  assert.ok(back(), 'Context offers Back to live without another clock event');
  back().click();
  await nextTick();
  assert.equal(worldClock.isLive(), true);
});

test('Context restores focus when Timeline coverage returns while Back to live is focused', async (t) => {
  const now = Date.UTC(2026, 2, 21, 14);
  const pausedAt = Date.UTC(2026, 2, 20, 13, 25);
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now });
  const host = { id: 'host-snapshots', name: 'Host snapshots', enabled: true };
  const { $, pinia } = fixture(t, [host]);
  t.after(() => worldClock.goLive());
  let coverage = { start: now - 2 * 86_400_000, end: now };
  t.after(worldClock.hold(host.id));
  t.after(worldClock.register({ id: host.id, coverage: () => coverage }));
  const app = createApp(WorldTimeline).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());

  useWorldTimeStore(pinia).scrub(pausedAt);
  await nextTick();
  coverage = null;
  worldClock.coverageChanged();
  await nextTick();

  const section = $('.view-context');
  const focusSpy = t.mock.method(section, 'focus');
  const button = $('.view-context [data-return-live]');
  assert.ok(button);
  button.focus();
  assertSameNode(document.activeElement, button);

  coverage = { start: now - 2 * 86_400_000, end: now };
  worldClock.coverageChanged();
  await nextTick();

  assert.equal($('.view-context [data-return-live]'), null);
  assert.equal(worldClock.isLive(), false);
  assert.equal(worldClock.now(), pausedAt);
  assertSameNode(document.activeElement, section);
  assert.deepEqual(focusSpy.mock.calls.at(-1)?.arguments, [
    { preventScroll: true },
  ]);
});

test('a failed read at a new point drops the local time loading hint', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const brief = async () => ({
    weather: {
      temperatureC: reads++ === 0 ? 18 : null,
      timeZone: 'America/Chicago',
      utcOffsetSeconds: -21600,
    },
  });
  const { $, point } = fixture(t, [flightsOn([])], { brief });
  point(HERE);
  await settleWeather(t);
  assert.match($('.view-context__region').textContent, /local, \d\d:\d\d UTC/);
  point({ lat: HERE.lat + 0.2, lon: HERE.lon });
  await nextTick();
  assert.match(
    $('.view-context__region').textContent,
    /UTC · local time loading…$/,
  );
  await settleWeather(t);
  assert.match($('.view-context__region').textContent, /\d\d:\d\d UTC$/);
  assert.doesNotMatch($('.view-context__region').textContent, /local/);
});

test('a completed weather read from a different point in the same cache cell supplies weather but no local time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const brief = async () => ({
    coordinates: { latitude: HERE.lat + 0.001, longitude: HERE.lon },
    weather: {
      temperatureC: 18,
      timeZone: 'America/Chicago',
      utcOffsetSeconds: -21600,
    },
  });
  const { $, point } = fixture(t, [flightsOn([])], { brief });
  point(HERE);
  await settleWeather(t);
  await turn();
  await nextTick();
  assert.match($('.view-context__weather').textContent, /18 °C/);
  assert.match($('.view-context__region').textContent, /\d\d:\d\d UTC$/);
  assert.doesNotMatch($('.view-context__region').textContent, /local/);
});

test('with a layer on, zoomed in, the weather block shows the reading the local time came from, with no read of its own', async (t) => {
  const style = document.createElement('style');
  style.textContent = fs.readFileSync(
    new URL('./styles/spot-conditions.css', import.meta.url),
    'utf8',
  );
  document.head.append(style);
  t.after(() => style.remove());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reads = [];
  const brief = async (lat, lon) => {
    reads.push([lat, lon]);
    return {
      weather: {
        observedAt: new Date().toISOString(),
        timeZone: 'America/Chicago',
        utcOffsetSeconds: -21600,
        source: 'open-meteo',
        temperatureC: 18.4,
        apparentTemperatureC: 17.2,
        weatherCode: 3,
        windKph: 14.6,
        windDirectionDeg: 180,
        cloudCoverPct: 92,
        visibilityM: 24_000,
        precipitationMm: 0.2,
      },
    };
  };
  const fetched = [];
  const fetchImpl = async (url) => {
    if (!String(url).endsWith('/wikidata_cities/cities.json'))
      fetched.push(String(url));
    return new Response('', { status: 503 });
  };
  // Denver: a spot no other test reads, so no kept reading answers for it.
  const DENVER = { lat: 39.74, lon: -104.99 };
  const flights = flightsOn([flight('near01', DENVER.lat + 0.05, DENVER.lon)]);
  const { $, point, notifyLayers } = fixture(t, [flights], {
    brief,
    fetchImpl,
  });
  point(DENVER);
  await nextTick();
  assert.match(
    $('.view-context__weather').textContent,
    /Reading conditions here/,
    'reading until it is in',
  );
  await settleWeather(t);
  const block = $('.view-context__weather');
  assert.match(
    block.querySelector('.spot-conditions__weather-now strong').textContent,
    /18 °C/,
  );
  assert.match(block.textContent, /feels 17°/);
  const assertSourceChip = (reading) => {
    const [chip] = document.querySelectorAll(
      'a[href="https://open-meteo.com/"]',
    );
    assert.equal(
      document.querySelectorAll('a[href="https://open-meteo.com/"]').length,
      1,
    );
    assert.ok(
      reading.contains(chip),
      'the chip is next to the weather reading',
    );
    assert.equal(chip.textContent.trim(), 'Open-Meteo');
    assert.equal(
      chip.getAttribute('aria-label'),
      'Weather data by Open-Meteo.com',
    );
    assert.equal(chip.getAttribute('translate'), 'no');
  };
  assertSourceChip(block.querySelector('.spot-conditions__weather-now'));
  const factsGrid = block.querySelector('.spot-conditions__weather-facts');
  assert.equal(getComputedStyle(factsGrid).display, 'grid');
  const facts = Object.fromEntries(
    [...factsGrid.querySelectorAll('div')].map((node) => [
      node.querySelector('dt').textContent,
      node.querySelector('dd').textContent,
    ]),
  );
  assert.deepEqual(Object.keys(facts), [
    'Wind',
    'Cloud',
    'Visibility',
    'Precipitation',
  ]);
  assert.match(facts.Wind, /15 km\/h/);
  assert.equal(facts.Cloud, '92%');
  assert.equal(facts.Visibility, '24 km');
  assert.equal(facts.Precipitation, '0.2 mm');
  assert.match(
    $('.view-context__region').textContent,
    /local/,
    'the same reading gives the local time',
  );
  assert.ok(
    $('.view-context__cards').compareDocumentPosition(block) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  );
  assert.equal(reads.length, 1, 'one weather read for the time and the block');
  assert.deepEqual(
    fetched.filter((url) => /weather|regional/.test(url)),
    [],
    'no request of its own',
  );

  flights.enabled = false;
  notifyLayers();
  await nextTick();
  assert.match(
    $('.view-context__tiles--facts .view-context__tile strong').textContent,
    /18 °C/,
  );
  assertSourceChip($('.view-context__tiles--facts .view-context__tile'));
});

test('with a layer on, a spot whose weather cannot be read shows no weather', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { $, point } = fixture(t, [flightsOn([])], { brief: async () => null });
  point({ lat: 59.91, lon: 10.75 });
  await settleWeather(t);
  assert.ok(!$('.view-context__weather'));
});

test('with a weather layer on, a failed spot reading keeps the layer rows', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { $, point } = fixture(
    t,
    [{ id: 'wind', name: 'Wind', enabled: true }],
    { brief: async () => null },
  );
  point({ lat: 59.91, lon: 10.75 });
  await settleWeather(t);
  const card = $('.view-context__weather');
  assert.ok(card.classList.contains('view-context__weather--globe'));
  assert.equal(
    card.querySelector('.view-context__weather-title').textContent,
    'Weather',
  );
  assert.ok(card.querySelector('[data-layer="wind"]'));
  assert.ok(!$('.spot-conditions__weather-wait'));
});

test('Nearby names a remembered photo with no title as its card does, in the language shown', async (t) => {
  t.after(() => setLocale('en'));
  const untitled = {
    id: 'mapillary:3640240722906662',
    name: null,
    lat: HERE.lat,
    lon: HERE.lon,
    provider: 'Mapillary',
  };
  const titled = {
    ...untitled,
    id: 'mapillary:7',
    name: 'Congress Ave',
    lat: HERE.lat + 0.001,
  };
  const { $, cards } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [untitled, titled],
      stats: { count: 2 },
    },
  ]);
  const rect = { west: -98, south: 29, east: -97, north: 31 };
  cards.setView({ center: HERE, heightM: 40_000, rect });
  await settleInspectorIndex();
  const shown = () =>
    [
      ...document.querySelectorAll(
        '[data-row-layer="street-level"] .nearby-lists__name',
      ),
    ].map((name) => [name.textContent, name.getAttribute('title')]);
  const rows = shown();
  assert.ok(rows.length, 'Nearby lists the photos');
  assert.ok(
    rows.every(([words]) => !words.includes('3640240722906662')),
    JSON.stringify(rows),
  );
  assert.ok(rows.some(([words]) => words === 'Street-level photo'));
  assert.ok(rows.some(([words]) => words === 'Congress Ave'));
  for (const [words, title] of rows)
    if (title !== null)
      assert.equal(title, words, 'its tooltip reads the same');

  setLocale('de');
  cards.setView({ center: HERE, heightM: 40_001, rect });
  await settleInspectorIndex();
  const translated = shown();
  assert.ok(
    translated.some(([words]) => words === 'Foto auf Straßenebene'),
    JSON.stringify(translated),
  );
  assert.ok(translated.some(([words]) => words === 'Congress Ave'));

  cards.select({ layerId: 'street-level', id: untitled.id }, { follow: false });
  await nextTick();
  assert.equal(
    cards.card?.title,
    'Street-level photo',
    'the card is unchanged',
  );
});

test('switching Street Level cards withdraws only the previous pending request', async (t) => {
  const photo = {
    id: 'mapillary:1',
    name: 'Congress Ave',
    lat: 30.27,
    lon: -97.74,
  };
  const near = { ...photo, id: 'mapillary:2', name: 'Sixth Street' };
  const { cards, pinia } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [photo, near],
      stats: { count: 2 },
    },
  ]);
  const closed = [];
  let withdrawn = 0;
  useStreetLevelStore(pinia).attach({
    closePhoto: (id, options) =>
      closed.push({ id, pendingOnly: options?.pendingOnly }),
    withdrawPhoto: () => withdrawn++,
  });
  cards.select({ layerId: 'street-level', id: near.id }, { follow: false });
  await nextTick();
  cards.select({ layerId: 'street-level', id: photo.id }, { follow: false });
  await nextTick();
  assert.deepEqual(closed, [{ id: near.id, pendingOnly: true }]);
  assert.equal(withdrawn, 0, "another photo's card closes no photo");
});

test("Context holds the street-level viewer's home: the open photo's card takes it, and unmounting lets it go", async (t) => {
  const photo = {
    id: 'mapillary:1',
    name: 'Congress Ave',
    lat: 30.27,
    lon: -97.74,
  };
  const { $, cards, pinia, open, unmount } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [photo],
      stats: { count: 1 },
    },
  ]);
  const home = $('.sl-viewer-home');
  const wrap = $('#sl-viewer-wrap');
  assert.ok(home, 'an offscreen home beside Context');
  assert.equal(home.getAttribute('aria-hidden'), 'true');
  assert.ok(home.hasAttribute('inert'));
  assert.ok(home.contains(wrap), 'the viewer waits in its home');
  // The photo is open and its card shows in an open Context.
  useStreetLevelStore(pinia).publish({
    enabled: true,
    viewer: { open: true, photo: { id: photo.id }, renderMode: 'letterbox' },
  });
  open();
  cards.select({ layerId: 'street-level', id: photo.id }, { follow: false });
  await nextTick();
  await nextTick();
  const slot = $('#sl-viewer-slot');
  assert.ok(slot, "the photo's card has its slot");
  assert.ok(wrap.parentElement === slot, 'the viewer moves onto the card');

  usePinnedStore(pinia).pin({
    key: 'place:test',
    kind: 'place',
    title: 'Test',
    icon: 'place',
    identity: { layerId: 'place', id: 'test' },
  });
  await nextTick();
  const context = useContextStore(pinia);
  $('#context-tab-pinned').click();
  await nextTick();
  await nextTick();
  assert.equal(context.inspectorTab, 'pinned');
  assert.ok(home.contains(wrap), 'Pinned returns the viewer home');
  globalThis.dispatchEvent(
    new CustomEvent('gev:context-show-view', { detail: { inspect: true } }),
  );
  await nextTick();
  await nextTick();
  assert.equal(context.inspectorTab, 'inspect');
  assert.ok(
    wrap.parentElement?.id === slot.id,
    'Inspector restores the same viewer',
  );

  // Unmounted, Context lets its home go: the viewer goes back under it and
  // nothing moves it again.
  unmount();
  assert.ok(home.contains(wrap), 'the viewer is back in its home');
  const loose = document.body.appendChild(document.createElement('div'));
  loose.id = 'sl-viewer-slot';
  t.after(() => loose.remove());
  placeStreetLevelViewer();
  assert.equal(loose.childElementCount, 0, 'no viewer comes back to a slot');
});

test('a stowed dock refuses a pinned photo without losing the tab, card or keyboard focus', async (t) => {
  const photos = ['A', 'B'].map((name) => ({
    id: 'mapillary:' + name,
    name,
    lat: 30,
    lon: -97,
  }));
  const { $, cards, pinia } = fixture(
    t,
    [
      {
        id: 'street-level',
        name: 'Street Level',
        enabled: true,
        records: photos,
      },
    ],
    { useInspector: true },
  );
  const identity = (i) => ({ layerId: 'street-level', ...photos[i] });
  cards.select(identity(0));
  const docked = useDockedStore(pinia);
  docked.dock({
    key: cards.card.key,
    title: 'A',
    kind: 'street',
    identity: identity(0),
  });
  await settle();
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'street-level:mapillary:B',
    title: 'B',
    icon: 'streetview',
    kind: 'street',
    identity: identity(1),
  });
  pinned.show('pinned');
  await nextTick();
  docked.setStowed(true);
  const tile = $('.pinned-grid__open');
  tile.focus();
  tile.click();
  await nextTick();
  assert.equal(pinned.tab, 'pinned');
  assert.equal(cards.card?.identity.id, photos[0].id);
  assert.equal(docked.view.identity.id, photos[0].id);
  assert.equal(document.activeElement === tile, true);
  assert.match($('.pinned-grid [role="status"]')?.textContent || '', /dock/i);
});

test('a photo pinned and docked from its card keeps its credit after eviction', async (t) => {
  const photo = {
    id: 'panoramax:A',
    name: 'Street photo',
    lat: 30,
    lon: -97,
    still: '/photo.jpg',
    creator: 'Ana',
    license: 'CC BY-SA 4.0',
  };
  let remembered = photo;
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [photo],
      module: { photo: () => remembered, providerCredit: () => 'Panoramax' },
    },
  ]);
  useStreetLevelStore(pinia).publish({
    enabled: true,
    viewer: { open: true, photo: { id: photo.id } },
  });
  cards.select({ layerId: 'street-level', id: photo.id });
  await nextTick();
  $('.entity-card__action--pin').click();
  $('.entity-card__action--dock').click();
  remembered = null;
  const docked = useDockedStore(pinia);
  assert.equal(docked.view?.streetImage?.license, photo.license);
  // Re-pinning after eviction recovers the retained image and its credit together.
  $('.entity-card__action--pin').click();
  $('.entity-card__action--pin').click();
  usePinnedStore(pinia).show('pinned');
  await nextTick();
  assert.equal($('.pinned-grid__frame')?.getAttribute('src'), photo.still);
  assert.equal(
    $('.pinned-grid__photo-credit')?.textContent,
    'Panoramax · Image by Ana · CC BY-SA 4.0',
  );
});

test('another pick protects dock ownership and a settled pin, but withdraws a pin-only pending load', async (t) => {
  const photo = {
    id: 'mapillary:1',
    name: 'Congress Ave',
    lat: 30.27,
    lon: -97.74,
  };
  let loading = false;
  const { cards, pinia } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [photo],
      stats: { count: 1 },
      module: { getUIState: () => ({ street: { loading } }) },
    },
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  const identity = { layerId: 'street-level', id: photo.id };
  const key = `street-level:${photo.id}`;
  const street = useStreetLevelStore(pinia);
  street.publish({
    enabled: true,
    viewer: { open: true, photo: { id: photo.id } },
  });
  let withdrawals = 0;
  let pauses = 0;
  street.attach({
    withdrawPhoto: () => withdrawals++,
    stopPlayback: () => pauses++,
  });
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key,
    kind: 'street',
    title: photo.name,
    identity,
    still: 'https://example.invalid/saved.jpg',
  });
  const pickFlight = () =>
    cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  const pickPhoto = () => cards.select(identity, { follow: false });

  pickPhoto();
  await nextTick();
  pickFlight();
  assert.equal(
    withdrawals,
    0,
    'the settled pinned photo keeps its live viewer',
  );
  assert.equal(pauses, 1, 'the hidden sequence stops with its pin intact');
  pickPhoto();
  street.setExpanded(true);
  pickFlight();
  assert.equal(pauses, 1, 'the expanded viewer is still visible');
  street.setExpanded(false);
  assert.equal(pauses, 2, 'leaving the expanded viewer hides the sequence');
  pickPhoto();
  await nextTick();
  loading = true;
  pickFlight();
  assert.equal(withdrawals, 1, 'a pin alone cannot retain another live load');
  assert.equal(pinned.stillOf(key), 'https://example.invalid/saved.jpg');

  pickPhoto();
  await nextTick();
  const docked = useDockedStore(pinia);
  docked.dock({ key, kind: 'street', title: photo.name, identity });
  docked.setStowed(true);
  const dockPauses = pauses;
  pickFlight();
  assert.equal(pauses, dockPauses, 'the dock still owns playback');
  assert.equal(withdrawals, 1, 'the Street Level dock owns the pending load');
  assert.equal(docked.view?.key, key);
  assert.equal(cards.card?.layerId, 'flights');
});

test('picking something else closes a shown photo and shows the new card; open ground keeps it', async (t) => {
  const photo = {
    id: 'mapillary:1',
    name: 'Congress Ave',
    lat: 30.27,
    lon: -97.74,
  };
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [photo],
      stats: { count: 1 },
    },
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  const closed = [];
  let withdrawn = 0;
  useStreetLevelStore(pinia).attach({
    closePhoto: (id, options) =>
      closed.push({ id, pendingOnly: options?.pendingOnly }),
    withdrawPhoto: () => withdrawn++,
  });
  // A flight picked over the photo's card closes the photo, and the
  // flight's card takes Context.
  cards.select({ layerId: 'street-level', id: photo.id }, { follow: false });
  await nextTick();
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  assert.equal(withdrawn, 1);
  assert.equal(cards.card?.layerId, 'flights');
  assert.ok($('#entity-card'), "the flight's card shows");
  // A click on open ground selects nothing new: only a pending load is
  // cancelled, and a photo already showing stays open.
  cards.select({ layerId: 'street-level', id: photo.id }, { follow: false });
  await nextTick();
  cards.clear();
  await nextTick();
  // The photo card's close button closes the photo.
  cards.select({ layerId: 'street-level', id: photo.id }, { follow: false });
  await nextTick();
  $('#entity-card .entity-card__close').click();
  await nextTick();
  assert.equal(cards.card, null);
  assert.deepEqual(closed, [
    { id: photo.id, pendingOnly: true },
    { id: photo.id, pendingOnly: false },
  ]);

  const docked = useDockedStore(pinia);
  const identity = { layerId: 'street-level', id: photo.id };
  cards.select(identity, { follow: false });
  await nextTick();
  docked.dock({
    key: cards.card.key,
    kind: 'street',
    title: photo.name,
    identity,
  });
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  assert.equal(docked.view?.identity.id, photo.id);
  assert.equal(closed.length, 2, 'another pick leaves the docked photo alone');

  cards.select(identity, { follow: false });
  await nextTick();
  $('#entity-card .entity-card__close').click();
  await nextTick();
  await nextTick();
  assert.equal(
    docked.view,
    null,
    'the photo card’s Close also dismisses its dock',
  );
  assert.deepEqual(closed.slice(2), [{ id: photo.id, pendingOnly: undefined }]);
  assert.equal(withdrawn, 1, 'only the flight closed the photo');
});

test('Escape or open ground keeps an ordinary photo open but stops its sequence', async (t) => {
  const photo = {
    id: 'mapillary:1',
    name: 'Congress Ave',
    lat: 30.27,
    lon: -97.74,
  };
  const { cards, pinia } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [photo],
      stats: { count: 1 },
    },
  ]);
  const identity = { layerId: 'street-level', id: photo.id };
  const actions = [];
  useStreetLevelStore(pinia).attach({
    closePhoto: (id, options) =>
      actions.push(['closePhoto', id, options?.pendingOnly === true]),
    stopPlayback: () => actions.push(['stopPlayback']),
  });
  cards.select(identity, { follow: false });
  await nextTick();
  cards.clear();
  await nextTick();
  assert.deepEqual(actions, [['closePhoto', photo.id, true], ['stopPlayback']]);

  actions.length = 0;
  cards.select(identity, { follow: false });
  await nextTick();
  cards.clear({ dismiss: true });
  await nextTick();
  assert.deepEqual(
    actions,
    [['closePhoto', photo.id, false]],
    '× closes it; nothing is left to stop',
  );

  actions.length = 0;
  useDockedStore(pinia).dock({
    key: `street-level:${photo.id}`,
    kind: 'street',
    title: photo.name,
    identity,
  });
  cards.select(identity, { follow: false });
  await nextTick();
  cards.clear();
  await nextTick();
  assert.deepEqual(actions, [], 'the dock keeps showing and playing its photo');
});

test('on a phone a new pick closes the photo and shows its card in the Context sheet, without reopening the photo', async (t) => {
  const photo = {
    id: 'mapillary:1',
    name: 'Congress Ave',
    lat: 30.27,
    lon: -97.74,
  };
  const body = document.body;
  t.after(() => {
    body.classList.remove('mobile-shell');
    body.removeAttribute('data-mobile-sheet');
  });
  const { $, cards, pinia, open } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [photo],
      stats: { count: 1 },
    },
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  body.classList.add('mobile-shell');
  body.setAttribute('data-mobile-sheet', 'context');
  const streetLevel = useStreetLevelStore(pinia);
  const show = (shown) =>
    streetLevel.publish({
      enabled: true,
      viewer: {
        open: shown,
        photo: shown ? { id: photo.id } : null,
        renderMode: 'letterbox',
      },
    });
  const closed = [];
  let withdrawn = 0;
  const reopened = [];
  streetLevel.attach({
    closePhoto: (id, options) => {
      closed.push({ id, pendingOnly: options?.pendingOnly });
      if (!options?.pendingOnly) show(false);
    },
    withdrawPhoto: () => {
      withdrawn++;
      show(false);
    },
    openPhoto: (id) => reopened.push(id),
  });
  show(true);
  open();
  cards.select({ layerId: 'street-level', id: photo.id }, { follow: false });
  await nextTick();
  await nextTick();
  assert.equal($('#sl-viewer-wrap').parentElement, $('#sl-viewer-slot'));
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  await nextTick();
  assert.equal(withdrawn, 1);
  assert.deepEqual(closed, []);
  assert.equal(cards.card?.layerId, 'flights', "the flight's card shows");
  assert.equal(body.getAttribute('data-mobile-sheet'), 'context');
  assert.equal($('#sl-viewer-slot'), null, 'no photo slot on the new card');
  assert.ok(
    $('.sl-viewer-home').contains($('#sl-viewer-wrap')),
    'the closed viewer waits in its home',
  );
  assert.equal($('#sl-viewer-wrap').hidden, true, 'and stays closed');
  assert.deepEqual(reopened, [], 'nothing opens the photo again');
});

// A real Street Level layer and its controls behind Context, over a fake
// source whose viewer poses each image it opens, once `hold` lets it. Its
// photos are listed under the street-level row Context reads.
async function liveStreetLevel(t, pinia, { hold = null } = {}) {
  const provider = posingStreetLevelProvider('mapillary', {
    nearestImage: async () => 'A',
    beforePose: hold,
    positionOf: () => HERE,
  });
  const viewer = fakeCesiumViewer();
  viewer.canvas = viewer.scene.canvas;
  const layer = createStreetLevelLayer({ providers: [provider] });
  layer.init(viewer);
  layer.enable(viewer);
  const announced = [];
  const reopened = [];
  const openPhoto = layer.openPhoto;
  layer.openPhoto = (id, options) => {
    reopened.push(id);
    return openPhoto(id, options);
  };
  const controls = new StreetLevelControls({
    root: document.getElementById('sl-viewer-root'),
    layer,
    store: useStreetLevelStore(pinia),
    actions: {
      isEnabled: () => true,
      setEnabled() {},
      setParams() {},
      showToast() {},
      showPhoto: (photo) => announced.push(photo.id),
    },
  });
  controls.connect();
  t.after(() => {
    controls.destroy();
    layer.destroy();
  });
  await turn();
  return { layer, viewer, announced, reopened };
}

test('leaving Data Layers during the Google SDK load withdraws the paid location lookup', async (t) => {
  const pinia = applicationPinia();
  const { $ } = fixture(t, [], { startOpen: false, pinia });
  const display = useDisplayStore(pinia);
  const body = document.body;
  const selectSheet = (sheet) => {
    body.setAttribute('data-mobile-sheet', sheet);
    display.publishPhoneShell({ enabled: true, sheet });
  };
  body.classList.add('mobile-shell');
  selectSheet('layers');
  t.after(() => {
    body.classList.remove('mobile-shell');
    body.removeAttribute('data-mobile-sheet');
    display.publishPhoneShell({ enabled: false, sheet: null });
  });
  const started = Promise.withResolvers();
  const sdk = Promise.withResolvers();
  const lookups = [];
  const library = {
    StreetViewService: class {
      getPanorama({ location }) {
        lookups.push(location);
        return Promise.resolve({ data: null });
      }
    },
    StreetViewSource: { GOOGLE: 'GOOGLE', OUTDOOR: 'OUTDOOR' },
    StreetViewPreference: { NEAREST: 'NEAREST' },
  };
  t.after(() => sdk.resolve(library));
  const google = createGoogleProvider({
    getApiKey: () => 'fixture',
    loader: {
      authFailed: () => false,
      onAuthFailure: () => () => {},
      importLibrary() {
        started.resolve();
        return sdk.promise;
      },
    },
  });
  const viewer = fakeCesiumViewer({ view: true });
  const layer = createStreetLevelLayer({ providers: [google] });
  layer.attachMapStackController({
    getActiveId: () => google.requiresMapStack,
  });
  layer.init(viewer);
  layer.enable(viewer);
  const shell = {
    services: { streetLevelLayer: layer },
    _streetLevelViewer: $('#sl-viewer-root'),
  };
  StyleManager.prototype._initStreetLevelControls.call(shell);
  t.after(() => {
    shell._streetLevelControls.destroy();
    shell._streetLevelPhotoUnsubscribe?.();
    layer.destroy();
  });
  await turn();
  layer.setProviderEnabled('google', true);
  await turn();
  const open = () => {
    const chip = layer
      .getRowControls()
      .chips.find(({ id }) => id === 'sl-open-nearest');
    assert.equal(chip?.disabled, false);
    return chip.onClick();
  };
  const opening = open();
  await started.promise;
  selectSheet('context');
  sdk.resolve(library);
  await opening;
  await turn();
  assert.equal(lookups.length, 0, 'an abandoned OPEN sends no location');
  selectSheet('layers');
  await open();
  assert.equal(
    lookups.length,
    1,
    'a subsequent OPEN on the same sheet reaches the adapter',
  );
});

test('paid Street Level loads in a visible Inspector and is retired if the phone sheet changes before mount', async (t) => {
  const body = document.body;
  const { $, open } = fixture(t, [], {
    startOpen: false,
    pinia: applicationPinia(),
  });
  body.classList.add('mobile-shell', 'ui-clean-view');
  body.setAttribute('data-mobile-sheet', 'layers');
  t.after(() => {
    body.classList.remove('mobile-shell', 'ui-embed', 'ui-clean-view');
    body.removeAttribute('data-mobile-sheet');
  });

  const started = Promise.withResolvers();
  const sdk = Promise.withResolvers();
  t.after(sdk.resolve);
  const provider = posingStreetLevelProvider('google', {
    nearestImage: async () => 'A',
    positionOf: () => HERE,
  });
  provider.billedPerImage = true;
  const create = provider.create;
  let constructions = 0;
  provider.create = (context) => {
    const instance = create(context);
    instance.viewer.mount = async (_target, { isVisible }) => {
      started.resolve(isVisible);
      await sdk.promise;
      if (!isVisible()) throw new Error('Context is hidden');
      constructions++;
    };
    return instance;
  };

  const viewer = fakeCesiumViewer();
  viewer.canvas = viewer.scene.canvas;
  const layer = createStreetLevelLayer({ providers: [provider] });
  layer.init(viewer);
  layer.enable(viewer);
  const shell = {
    services: { streetLevelLayer: layer },
    _streetLevelViewer: $('#sl-viewer-root'),
    setPanelCollapsed: (_id, collapsed) => {
      if (!collapsed) open();
    },
    _revealContextInspector: StyleManager.prototype._revealContextInspector,
    revealPanel: () => body.setAttribute('data-mobile-sheet', 'context'),
    setCleanView: StyleManager.prototype.setCleanView,
    toggleCleanView: StyleManager.prototype.toggleCleanView,
    exitContextSelectionView: StyleManager.prototype.exitContextSelectionView,
    contextSelectionCover: StyleManager.prototype.contextSelectionCover,
    _scheduleLeftPanelLayout() {},
  };
  StyleManager.prototype._initStreetLevelControls.call(shell);
  t.after(() => {
    shell._streetLevelControls.destroy();
    shell._streetLevelPhotoUnsubscribe?.();
    layer.destroy();
  });
  await turn();
  layer.setProviderEnabled('google', true);
  // Happy DOM has no layout. Give the visible phone rail and its viewer
  // overlapping boxes so the real paid-mount visibility guard can run.
  const wrap = $('#sl-viewer-wrap');
  t.mock.method(
    wrap,
    'getBoundingClientRect',
    () => new DOMRect(10, 100, 320, 200),
  );
  t.mock.method(
    $('#right-context-rail'),
    'getBoundingClientRect',
    () => new DOMRect(0, 80, 360, 500),
  );
  const opening = layer.openNearest(HERE, { frame: false });
  const isVisible = await Promise.race([
    started.promise,
    opening.then(() => null),
  ]);
  assert.equal(
    typeof isVisible,
    'function',
    'the provider must enter its visible mount',
  );
  assert.equal(wrap.parentElement?.id, 'sl-viewer-loading-slot');
  assert.equal(isVisible(), true);
  assert.equal(body.classList.contains('ui-clean-view'), false);
  body.setAttribute('data-mobile-sheet', 'layers');
  sdk.resolve();
  assert.equal(await opening, false);
  assert.equal(constructions, 0);
  assert.equal(layer.settledPhotoId(), null);
  assert.equal(body.getAttribute('data-mobile-sheet'), 'layers');

  assert.equal(await layer.openNearest(HERE, { frame: false }), true);
  assert.equal(constructions, 1);
  assert.equal(layer.settledPhotoId(), 'google:A');

  layer.closeViewer();
  body.classList.remove('mobile-shell');
  body.classList.add('ui-embed', 'ui-clean-view');
  assert.equal(await layer.openNearest(HERE, { frame: false }), true);
  assert.equal(wrap.classList.contains('sl-viewer-wrap-embed'), true);
  assert.equal(wrap.parentElement?.tagName, 'BODY');
});

const liveStreetRow = (live) => ({
  id: 'street-level',
  name: 'Street Level',
  enabled: true,
  stats: { count: 1 },
  module: { getAnalystRecords: () => live.layer?.getAnalystRecords() ?? [] },
});

test('show_street_level shows a new photo card over a standalone mission', async (t) => {
  const pinia = applicationPinia();
  const street = { id: 'street-level', name: 'Street Level', enabled: true };
  const { $, cards, dataManager } = fixture(t, [street], {
    pinia,
    useInspector: true,
  });
  const { layer, viewer } = await liveStreetLevel(t, pinia);
  street.module = layer;
  const missions = useSpaceMissionsStore(pinia);
  showPadMission(pinia, HERE);
  missions.connect({ deselectMission: () => missions.publish(null) });
  t.after(() => {
    missions.publish(null);
    missions.setEnabled(false);
    missions.connect(null);
    cards.clear();
  });
  await nextTick();
  assert.equal(cards.card, null);
  assert.equal(cards.panelSurface, 'mission');

  const result = await showStreetLevel(
    {
      provider: 'mapillary',
      latitude: HERE.lat,
      longitude: HERE.lon,
      fly: false,
    },
    { viewer, dataManager: dataManager() },
  );
  assert.equal(result.ok, true, result.error);
  assert.equal(missions.mission, null);
  assert.equal(cards.card?.key, 'street-level:mapillary:A');
  assert.equal(cards.panelSurface, 'item');
  assert.ok($('#entity-card'));
});

test('set_panel_open for Street Level shows the accepted photo’s card over a standalone mission', async (t) => {
  const pinia = applicationPinia();
  const street = { id: 'street-level', name: 'Street Level', enabled: true };
  const { cards, dataManager } = fixture(t, [street], {
    pinia,
    useInspector: true,
  });
  const { layer, viewer } = await liveStreetLevel(t, pinia);
  street.module = layer;
  const missions = useSpaceMissionsStore(pinia);
  t.after(() => {
    missions.publish(null);
    missions.setEnabled(false);
    missions.connect(null);
    cards.clear();
  });
  const opened = await showStreetLevel(
    {
      provider: 'mapillary',
      latitude: HERE.lat,
      longitude: HERE.lon,
      fly: false,
    },
    { viewer, dataManager: dataManager() },
  );
  assert.equal(opened.ok, true, opened.error);
  cards.clear();
  showPadMission(pinia, HERE);
  missions.connect({ deselectMission: () => missions.publish(null) });
  await nextTick();
  assert.equal(cards.panelSurface, 'mission');
  const runner = createGevActionRunner({
    viewer,
    dataManager: dataManager(),
    styleManager: { setPanelCollapsed: () => true, revealPanel() {} },
  });
  t.after(() => runner.dispose());
  const result = await runner('set_panel_open', {
    panelId: 'street-level-panel',
    open: true,
  });
  assert.equal(result.ok, true, result.say);
  assert.equal(missions.mission, null);
  assert.equal(cards.card?.key, 'street-level:mapillary:A');
  assert.equal(cards.panelSurface, 'item');
});

for (const phone of [false, true]) {
  test(`${phone ? 'on a phone, ' : ''}picking a flight closes a photo opened with Context closed, which has no card, and shows the flight's card`, async (t) => {
    const body = document.body;
    t.after(() => {
      body.classList.remove('mobile-shell');
      body.removeAttribute('data-mobile-sheet');
    });
    const fx = fixture(t, [flightsOn([flight('test01', 30.3, -97.7)])], {
      startOpen: false,
      // As the app reveals Context for a pick: on a phone, its sheet.
      openPanel: () => {
        if (phone) body.setAttribute('data-mobile-sheet', 'context');
        fx.open();
      },
    });
    if (phone) {
      body.classList.add('mobile-shell');
      body.setAttribute('data-mobile-sheet', 'layers');
    }
    const { layer, reopened } = await liveStreetLevel(t, fx.pinia);
    // A click on a street-level line: the photo opens, and no card shows it.
    assert.equal(await layer.openNearest(HERE, { frame: false }), true);
    await turn();
    assert.equal(layer.settledPhotoId(), 'mapillary:A');
    assert.equal(fx.cards.card, null);
    fx.cards.select({ layerId: 'flights', id: 'test01' }, { explicit: true });
    await nextTick();
    await turn();
    assert.equal(layer.settledPhotoId(), null, 'the photo is closed');
    assert.equal(layer.getUIState().street.open, false);
    assert.equal(fx.cards.card?.layerId, 'flights');
    assert.ok(fx.$('#entity-card'), "the flight's card shows");
    assert.equal(fx.$('#sl-viewer-slot'), null, 'no photo slot on it');
    assert.equal(fx.$('#sl-viewer-wrap').hidden, true, 'the viewer is closed');
    assert.deepEqual(reopened, [], 'nothing opens the photo again');
    if (phone)
      assert.equal(
        body.getAttribute('data-mobile-sheet'),
        'context',
        'the Context sheet shows, not Cameras',
      );
  });
}

for (const phone of [false, true])
  for (const priorCard of [false, true])
    test(`${phone ? 'on a phone, ' : ''}a photo still loading when a flight is picked never opens after it (${priorCard ? 'a photo card shown before' : 'no Street Level card'})`, async (t) => {
      const body = document.body;
      t.after(() => {
        body.classList.remove('mobile-shell');
        body.removeAttribute('data-mobile-sheet');
      });
      const live = {};
      const fx = fixture(
        t,
        [liveStreetRow(live), flightsOn([flight('test01', 30.3, -97.7)])],
        {
          startOpen: priorCard,
          openPanel: () => {
            if (phone) body.setAttribute('data-mobile-sheet', 'context');
            fx.open();
          },
        },
      );
      if (phone) {
        body.classList.add('mobile-shell');
        body.setAttribute(
          'data-mobile-sheet',
          priorCard ? 'context' : 'layers',
        );
      }
      const held = Promise.withResolvers();
      const started = Promise.withResolvers();
      t.after(held.resolve);
      Object.assign(
        live,
        await liveStreetLevel(t, fx.pinia, {
          hold: async (imageId) => {
            if (imageId !== 'B') return;
            started.resolve();
            await held.promise;
          },
        }),
      );
      const { layer, announced } = live;
      if (priorCard) {
        // Photo A shows on its card in Context.
        assert.equal(
          await layer.openImage('mapillary', 'A', { frame: false }),
          true,
        );
        fx.cards.select(
          { layerId: 'street-level', id: 'mapillary:A' },
          { follow: false },
        );
        await nextTick();
        await turn();
        assert.equal(fx.cards.card?.layerId, 'street-level');
      }
      // A click on another line: photo B starts loading.
      const opening = layer.openImage('mapillary', 'B', { frame: false });
      await started.promise;
      assert.equal(layer.photoOpening(), true);
      fx.cards.select({ layerId: 'flights', id: 'test01' }, { explicit: true });
      await nextTick();
      held.resolve();
      assert.equal(await opening, false, 'the load is withdrawn');
      await turn();
      assert.equal(layer.settledPhotoId(), null, 'no photo settles');
      assert.equal(layer.getUIState().street.open, false);
      assert.ok(!announced.includes('mapillary:B'), 'nor is it announced');
      assert.ok(
        !layer.getAnalystRecords().some((photo) => photo.id === 'mapillary:B'),
        'nor listed',
      );
      assert.equal(
        fx.cards.card?.layerId,
        'flights',
        "the flight's card stays",
      );
      if (phone)
        assert.equal(body.getAttribute('data-mobile-sheet'), 'context');
    });

test('a click on open ground, map Escape and a refresh of the same card keep a photo; another flight closes it', async (t) => {
  const live = {};
  const fx = fixture(
    t,
    [
      liveStreetRow(live),
      flightsOn([
        flight('test01', 30.3, -97.7),
        flight('test02', 30.31, -97.71),
      ]),
    ],
    { useInspector: true },
  );
  Object.assign(live, await liveStreetLevel(t, fx.pinia));
  const { layer } = live;
  // A photo on its card; open ground (and map Escape, which clears the
  // same way) lets go of the card and keeps the photo.
  assert.equal(await layer.openImage('mapillary', 'A', { frame: false }), true);
  for (const clear of [fx.clickGround, () => escKey(document.body)]) {
    fx.cards.select(
      { layerId: 'street-level', id: 'mapillary:A' },
      { follow: false },
    );
    await nextTick();
    assert.ok(fx.cards.card);
    clear();
    await nextTick();
    await turn();
    assert.equal(fx.cards.card, null);
    assert.equal(layer.settledPhotoId(), 'mapillary:A');
  }
  // A flight's card, then a photo opened under it: the card refreshing, or
  // the same flight picked again, keeps the photo.
  fx.cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  assert.equal(await layer.openImage('mapillary', 'B', { frame: false }), true);
  fx.cards.refresh();
  fx.cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  await turn();
  assert.equal(layer.settledPhotoId(), 'mapillary:B');
  // Another flight is a new pick: the photo closes.
  fx.cards.select({ layerId: 'flights', id: 'test02' }, { follow: false });
  await nextTick();
  await turn();
  assert.equal(layer.settledPhotoId(), null);
});

test("a street-level photo's card moving on to the next image keeps Context's tab; a new pick shows its card", async (t) => {
  const photo = {
    id: 'mapillary:1',
    name: 'Congress Ave',
    lat: 30.27,
    lon: -97.74,
  };
  const next = { ...photo, id: 'mapillary:2', name: 'Sixth Street' };
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [photo, next],
      stats: { count: 2 },
    },
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  cards.select({ layerId: 'street-level', id: photo.id }, { follow: false });
  await nextTick();
  usePinnedStore(pinia).pin({
    key: cards.card.key,
    identity: cards.card.identity,
    title: photo.name,
    icon: 'streetview',
  });
  await nextTick();
  $('#context-tab-pinned').click();
  cards.advance({ layerId: 'street-level', id: next.id });
  await nextTick();
  assert.equal(
    $('#context-tab-pinned').getAttribute('aria-selected'),
    'true',
    'the walk keeps the tab',
  );
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  assert.equal(
    $('#context-tab-inspect').getAttribute('aria-selected'),
    'true',
    'a new pick shows its card',
  );
});

test(
  'nothing on: up to three suggested layers, and Open shows Data Layers without switching any on',
  { skip: 'Suggested layers are deferred' },
  async (t) => {
    const off = (id, name) => ({
      id,
      name,
      enabled: false,
      records: [],
      stats: {},
    });
    const layers = [
      off('satellites', 'Satellites'),
      off('flights', 'Live Flights'),
      {
        ...off('ais-live-vessels', 'Live AIS Vessels'),
        stats: { lastUpdate: Date.now() },
      },
      off('cctv', 'CCTV'),
      off('recent-imagery', 'Recent Imagery'),
    ];
    const providerRequests = [];
    const { $, cards, pinia } = fixture(t, layers, {
      useInspector: false,
      fetchImpl: async (url) => {
        if (!String(url).includes('/wikidata_cities/'))
          providerRequests.push(String(url));
        return new Response('', { status: 503 });
      },
    });
    const chrome = usePanelChromeStore(pinia);
    const finder = useLayerFinderStore(pinia);
    const acted = [];
    const act = chrome.act;
    chrome.act = (...args) => acted.push(args);
    t.after(() => {
      chrome.act = act;
    });
    cards.setView({ center: { lat: 28, lon: -80 }, heightM: 18_000_000 });
    await nextTick();
    const suggestionIds = () =>
      [...document.querySelectorAll('.view-context__suggest-item')].map(
        (node) => node.dataset.layer,
      );
    const named = suggestionIds();
    assert.deepEqual(named, ['satellites', 'flights', 'ais-live-vessels']);
    assert.match(
      $(
        '.view-context__suggest-item[data-layer="ais-live-vessels"]',
      ).textContent.trim(),
      /Live Vessels$/,
    );
    $('.view-context__suggest-open').click();
    assert.deepEqual(finder.inputs().picked, named);
    assert.deepEqual(acted, [
      ['reveal', 'data-panel'],
      ['toggle', 'data-panel'],
    ]);
    assert.ok(
      layers.every((layer) => !layer.enabled),
      'nothing is switched on',
    );
    const junctionCity = {
      center: { lat: 38.7048, lon: -96.5982 },
      heightM: 57_991,
      groundFootprint: true,
    };
    cards.setView(junctionCity);
    await nextTick();
    const nearbySuggestions = ['flights', 'satellites', 'recent-imagery'];
    assert.deepEqual(suggestionIds(), nearbySuggestions);
    assert.equal(
      $('.view-context__pointer:not(.view-context__suggest-open)'),
      null,
    );
    assert.deepEqual(
      finder.inputs().picked,
      named,
      'zoom does not change the Finder',
    );
    $('.view-context__suggest-open').click();
    assert.deepEqual(finder.inputs().picked, nearbySuggestions);
    assert.ok(layers.every((layer) => !layer.enabled));

    contextSearchOpen.value = true;
    contextSearchText.value = 'station';
    await nextTick();
    assert.deepEqual(suggestionIds(), []);
    assert.ok($('.view-context__pointer'));
    closeContextSearch();

    cards.setView({ ...junctionCity, groundFootprint: false });
    await nextTick();
    assert.equal($('.view-context__suggest-open'), null);
    acted.length = 0;
    $('.view-context__pointer').click();
    assert.deepEqual(finder.inputs().picked, []);
    assert.equal(finder.narrowed, false);
    assert.deepEqual(acted, [
      ['reveal', 'data-panel'],
      ['toggle', 'data-panel'],
    ]);
    assert.deepEqual(
      providerRequests,
      [],
      'suggesting and opening layers never ask their providers',
    );
  },
);

test('nothing on: the Data Layers pointer opens the panel without a filter or provider requests', async (t) => {
  const off = (id, name) => ({
    id,
    name,
    enabled: false,
    records: [],
    stats: {},
  });
  const layers = [
    off('satellites', 'Satellites'),
    off('flights', 'Live Flights'),
    {
      ...off('ais-live-vessels', 'Live AIS Vessels'),
      stats: { lastUpdate: Date.now() },
    },
    off('cctv', 'CCTV'),
    off('recent-imagery', 'Recent Imagery'),
  ];
  const providerRequests = [];
  const { $, cards, pinia } = fixture(t, layers, {
    useInspector: false,
    fetchImpl: async (url) => {
      if (!String(url).includes('/wikidata_cities/'))
        providerRequests.push(String(url));
      return new Response('', { status: 503 });
    },
  });
  const chrome = usePanelChromeStore(pinia);
  const finder = useLayerFinderStore(pinia);
  const acted = [];
  const act = chrome.act;
  chrome.act = (...args) => acted.push(args);
  t.after(() => {
    chrome.act = act;
  });
  cards.setView({ center: { lat: 28, lon: -80 }, heightM: 18_000_000 });
  await nextTick();
  $('.view-context__pointer').click();
  assert.deepEqual(finder.inputs().picked, []);
  assert.equal(finder.narrowed, false);
  assert.deepEqual(acted, [
    ['reveal', 'data-panel'],
    ['toggle', 'data-panel'],
  ]);
  assert.ok(layers.every((layer) => !layer.enabled));
  assert.deepEqual(providerRequests, []);
});

test('a custom Data Layers panel opens without applying a filter it cannot clear', async (t) => {
  const { $, cards, pinia } = fixture(
    t,
    [
      { id: 'satellites', name: 'Satellites', enabled: false },
      { id: 'weather-radar', name: 'Radar', enabled: false },
    ],
    { finderControls: false },
  );
  const chrome = usePanelChromeStore(pinia);
  const action = t.mock.method(chrome, 'act');
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await nextTick();
  assert.equal($('.view-context__suggest-open'), null);
  $('.view-context__pointer').click();
  assert.deepEqual(
    action.mock.calls.map(({ arguments: args }) => args),
    [
      ['reveal', 'data-panel'],
      ['toggle', 'data-panel'],
    ],
  );
  assert.equal(useLayerFinderStore(pinia).narrowed, false);
});

test(
  'opening Suggested keeps its filter when the phone closes Context',
  { skip: 'Suggested layers are deferred' },
  async (t) => {
    const { $, cards, close, pinia } = fixture(
      t,
      [{ id: 'satellites', name: 'Satellites', enabled: false }],
      { useInspector: true },
    );
    cards.setView({ center: HERE, heightM: 20_000_000 });
    await nextTick();
    assert.equal($('.view-context__suggest-item')?.dataset.layer, 'satellites');

    const chrome = usePanelChromeStore(pinia);
    const act = chrome.act;
    t.mock.method(chrome, 'act', (name, panelId) => {
      if (name === 'reveal' && panelId === 'data-panel') close();
      return act(name, panelId);
    });
    $('.view-context__suggest-open').click();

    assert.equal(cards.inspector.shown, false);
    assert.deepEqual(useLayerFinderStore(pinia).selection.picked, [
      'satellites',
    ]);
  },
);

test('the globe breakdown follows a replacement manager with the same layer', async (t) => {
  const original = flightsOn([
    { ...flight('near01', 30.28, -97.74), aircraftClass: 'airliner' },
    { ...flight('near02', 30.28, -97.75), aircraftClass: 'helicopter' },
  ]);
  const { $, cards, replaceManager, point } = fixture(t, [original], {
    useInspector: true,
  });
  point(HERE, 20_000_000);
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  const breakdown = () => $('.view-context__bar-key')?.textContent ?? '';
  assert.match(breakdown(), /Airliner/);

  const replacement = flightsOn([
    { ...flight('near03', 30.28, -97.74), aircraftClass: 'cargo' },
    { ...flight('near04', 30.28, -97.75), aircraftClass: 'glider' },
  ]);
  replaceManager({
    layers: new Map([
      ['flights', { module: { getAnalystRecords: () => replacement.records } }],
    ]),
    getAll: () => [replacement],
  });
  cards.pulseInspector();
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();

  assert.match(breakdown(), /Cargo/);
  assert.doesNotMatch(breakdown(), /Airliner/);
});

test(
  'the visible Inspector samples and publishes metadata once for rows, suggestions and counts',
  { skip: 'Suggested layers are deferred' },
  async (t) => {
    let asks = 0;
    const flights = flightsOn([flight('near01', 30.28, -97.74)]);
    const { $, cards, pinia, close, open, replaceManager, notifyLayers } =
      fixture(t, [flights], {
        startOpen: false,
        fetchImpl: async (url) => {
          if (String(url).includes('/api/layer-counts')) asks++;
          return new Response('', { status: 503 });
        },
      });
    const readRows = t.mock.method(cards, 'allLayers');
    const publishRows = t.mock.method(cards, 'publishInspectorRows');
    const assertSamples = (published, reads = published, message) => {
      assert.equal(readRows.mock.callCount(), reads, message);
      assert.equal(publishRows.mock.callCount(), published, message);
    };
    const setHeight = (heightM) => cards.setView({ center: HERE, heightM });
    setHeight(40_000);
    await turn();
    open();
    await nextTick();
    assertSamples(1);
    assert.ok($('.view-context [data-layer="flights"]'));
    const counts = useLayerCountsStore(pinia);
    assert.deepEqual(counts.state.counts, {});

    setHeight(50_000);
    await nextTick();
    assertSamples(1, 1, 'local camera movement does not resample metadata');
    cards.pulseInspector();
    await nextTick();
    assertSamples(2);
    assert.deepEqual(counts.state.counts, {});

    close();
    await nextTick();
    notifyLayers();
    cards.pulseInspector();
    await nextTick();
    assertSamples(
      2,
      3,
      'a hidden refresh records counts without publishing Inspector rows',
    );
    open();
    await nextTick();
    assertSamples(3, 4);

    const rows = [{ id: 'satellites', name: 'Satellites', enabled: false }];
    replaceManager({ layers: new Map(), getAll: () => rows });
    setHeight(20_000_000);
    await turn();
    assertSamples(4, 5);
    assert.equal($('.view-context__suggest-item')?.dataset.layer, 'satellites');
    assert.equal($('.view-context__suggest-item[data-layer="flights"]'), null);
    assert.equal(asks, 1, 'settling at globe height requests counts once');
    const layerHost = document.body.appendChild(document.createElement('div'));
    const layersApp = createApp(LayerPanelsView).use(pinia);
    layersApp.mount(layerHost);
    t.after(() => layersApp.unmount());
    const list = layerHost.querySelector('#data-toggles');
    const layerPanel = new LayerPanel({
      finder: createLayerFinder(),
      getLayers: () =>
        ['flights', 'satellites'].map((id) => ({
          id,
          name: id,
          enabled: false,
          showInTogglePanel: true,
          stats: {},
        })),
      getRowControls: () => null,
      hasRowControls: () => false,
    });
    layerPanel.mount(list);
    t.after(() => layerPanel.destroy());
    $('.view-context__suggest-open').click();
    await nextTick();
    assert.deepEqual(
      [...list.querySelectorAll('.data-toggle-row:not(.is-filtered)')].map(
        (row) => row.dataset.layerId,
      ),
      ['satellites'],
      'Open applies the suggestions from the replacement manager',
    );
    const chip = layerHost.querySelector('[title="Show all layers"]');
    assert.ok(chip);
    chip.click();
    assert.deepEqual(layerPanel.finder.inputs().picked, []);

    cards.pulseInspector();
    await nextTick();
    assert.equal(
      asks,
      1,
      'the following pulse shares the globe request cooldown',
    );
  },
);

test('the visible Inspector samples metadata once per visible change and shares the reopened count request', async (t) => {
  let asks = 0;
  const flights = flightsOn([flight('near01', 30.28, -97.74)]);
  const { $, cards, pinia, close, open, replaceManager, notifyLayers } =
    fixture(t, [flights], {
      startOpen: false,
      fetchImpl: async (url) => {
        if (String(url).includes('/api/layer-counts')) asks++;
        return new Response('', { status: 503 });
      },
    });
  const readRows = t.mock.method(cards, 'allLayers');
  const publishRows = t.mock.method(cards, 'publishInspectorRows');
  const assertSamples = (published, reads = published, message) => {
    assert.equal(readRows.mock.callCount(), reads, message);
    assert.equal(publishRows.mock.callCount(), published, message);
  };
  const setHeight = (heightM) => cards.setView({ center: HERE, heightM });
  setHeight(40_000);
  await turn();
  open();
  await nextTick();
  assertSamples(1);
  assert.ok($('.view-context [data-layer="flights"]'));
  const counts = useLayerCountsStore(pinia);
  assert.deepEqual(counts.state.counts, {});

  setHeight(50_000);
  await nextTick();
  assertSamples(1, 1, 'local camera movement does not resample metadata');
  cards.pulseInspector();
  await nextTick();
  assertSamples(2);
  assert.deepEqual(counts.state.counts, {});

  close();
  await nextTick();
  notifyLayers();
  cards.pulseInspector();
  await nextTick();
  assertSamples(
    2,
    3,
    'a hidden refresh records counts without publishing Inspector rows',
  );
  assert.equal(asks, 1, 'only the first showing asked for counts');
  open();
  await nextTick();
  assertSamples(3, 4);

  const rows = [{ id: 'satellites', name: 'Satellites', enabled: false }];
  replaceManager({ layers: new Map(), getAll: () => rows });
  setHeight(20_000_000);
  await turn();
  assertSamples(4, 5);
  assert.equal(asks, 2, 'the globe view shares the request from reopening');
});

test('Inspector rows and count admission update when a manager reuses its array', async (t) => {
  const flightRow = {
    id: 'flights',
    name: 'Live Flights',
    enabled: true,
    stats: { count: 1 },
  };
  const rows = [flightRow];
  let asks = 0;
  const { $, cards, open, replaceManager } = fixture(t, [], {
    startOpen: false,
    fetchImpl: async (url) => {
      if (String(url) === '/api/layer-counts') asks++;
      return new Response('', { status: 503 });
    },
  });
  replaceManager({ layers: new Map(), getAll: () => rows });
  cards.setView({ center: HERE, heightM: 20_000_000 });
  open();
  await nextTick();
  assert.ok($('.view-context__block[data-layer="flights"]'));
  assert.equal(asks, 1, 'an enabled worldwide layer admits the globe count');

  flightRow.enabled = false;
  cards.pulseInspector();
  await nextTick();
  assert.ok(!$('.view-context__block[data-layer="flights"]'));
  assert.match($('.view-context__region').textContent, /No layers on/);
  assert.equal(asks, 1);
});

test('phone and Cockpit hide the mounted Inspector while field reads resume once per visible pulse', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let reads = 0;
  const { $, cards, pinia } = fixture(
    t,
    [
      {
        id: 'wind',
        enabled: true,
        module: { getValueAt: () => ({ value: String(++reads) }) },
      },
    ],
    { useInspector: true },
  );
  cards.setView(localView());
  await nextTick();
  const view = $('.view-context');
  const { publishPresence } = useCockpitStore(pinia);
  const { publishPhoneShell } = useDisplayStore(pinia);
  const pulse = cards.inspectorPulse;

  publishPhoneShell({ enabled: true, sheet: 'layers' });
  assert.equal(cards.inspector.shown, false);
  await nextTick();
  const phoneReads = reads;
  cards.setView({
    center: { ...HERE, lat: HERE.lat + 0.3 },
    heightM: 40_000,
  });
  t.mock.timers.tick(4000);
  await nextTick();
  assert.equal(cards.inspectorPulse, pulse);
  assert.equal(reads, phoneReads);
  assert.equal($('.view-context'), view);

  publishPhoneShell({ enabled: true, sheet: 'context' });
  assert.equal(cards.inspector.shown, true);
  publishPresence({ active: true });
  assert.equal(cards.inspector.shown, false);
  await nextTick();
  const cockpitReads = reads;
  t.mock.timers.tick(4000);
  await nextTick();
  assert.equal(cards.inspectorPulse, pulse);
  assert.equal(reads, cockpitReads);
  assert.equal($('.view-context'), view);

  publishPresence({ active: false });
  await nextTick();
  const before = reads;
  t.mock.timers.tick(4000);
  await nextTick();
  assert.equal(cards.inspectorPulse, pulse + 1);
  assert.equal(
    reads - before,
    1,
    'presentation and metadata share the same render',
  );
});

test('unmounting the Context host cancels its count request while the bridge is still connected', async (t) => {
  const reply = Promise.withResolvers();
  let signal;
  const { cards, pinia, unmount } = fixture(t, [], {
    fetchImpl: async (url, options) => {
      if (!String(url).includes('/api/layer-counts'))
        return new Response('', { status: 503 });
      signal = options.signal;
      return reply.promise;
    },
  });
  await nextTick();
  assert.equal(cards.inspector.shown, true);
  assert.equal(signal?.aborted, false);
  unmount();
  assert.deepEqual(cards.inspector, { shown: false, mountId: null });
  await nextTick();
  assert.equal(signal.aborted, true);
  reply.resolve(Response.json({ counts: [{ layerId: 'flights', count: 31 }] }));
  await turn();
  assert.deepEqual(useLayerCountsStore(pinia).state, {
    counts: {},
    settled: {},
    lastAttemptAt: null,
  });
});

test('Inspector replies respect Clean View before its visibility observer runs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const weather = Promise.withResolvers();
  const counts = Promise.withResolvers();
  let weatherSignal;
  let countsSignal;
  const { cards, pinia, point } = fixture(t, [], {
    brief: (_lat, _lon, { signal }) => {
      weatherSignal = signal;
      return weather.promise;
    },
    getCounts: ({ signal }) => {
      countsSignal = signal;
      return counts.promise;
    },
  });
  t.after(() => document.body.classList.remove('ui-clean-view'));
  point(HERE);
  await nextTick();
  t.mock.timers.tick(400);
  assert.equal(weatherSignal?.aborted, false);
  assert.equal(countsSignal?.aborted, false);

  weather.resolve({ weather: { temperatureC: 31 } });
  // Let the store's promise wrapper queue the weather owner's continuation.
  await Promise.resolve();
  await Promise.resolve();
  counts.resolve({ counts: [{ layerId: 'flights', count: 31 }] });
  document.body.classList.add('ui-clean-view');
  assert.equal(cards.inspector.shown, true, 'the observer has yet to run');
  await turn();

  assert.deepEqual([weatherSignal.aborted, countsSignal.aborted], [true, true]);
  assert.equal(cards.viewWeather.reading, null);
  assert.deepEqual(useLayerCountsStore(pinia).state, {
    counts: {},
    settled: {},
    lastAttemptAt: null,
  });
});

test('resuming the Inspector refreshes its cached count age before the next pulse', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let now = Date.parse('2026-11-21T12:00:00Z');
  t.mock.method(Date, 'now', () => now);
  let visible = true;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (visible ? 'visible' : 'hidden'),
  });
  t.after(() => delete document.visibilityState);
  const { $, cards, pinia } = fixture(t, [
    { ...flightsOn([]), enabled: false },
  ]);
  cards.setView({ center: { lat: 47.61, lon: -122.31 }, heightM: 20_000_000 });
  const counts = useLayerCountsStore(pinia);
  counts.publish({
    ...counts.state,
    counts: { flights: { count: 17, at: now - 60_000 } },
  });
  const tile = () =>
    $('.view-context__tiles--counts [data-count-layer="flights"]').textContent;
  await nextTick();
  assert.match(tile(), /1 min(?! ago)/);

  visible = false;
  document.dispatchEvent(new Event('visibilitychange'));
  now += 2 * 60 * 60_000;
  visible = true;
  document.dispatchEvent(new Event('visibilitychange'));
  await nextTick();
  assert.match(tile(), /2 h(?! ago)/);
  assert.match(tile(), /17/);

  const display = useDisplayStore(pinia);
  display.publishPhoneShell({ enabled: true, sheet: 'layers' });
  await nextTick();
  now += 60 * 60_000;
  display.publishPhoneShell({ enabled: true, sheet: 'context' });
  await nextTick();
  assert.match(tile(), /3 h(?! ago)/);
  assert.match(tile(), /17/);
});

test('hiding or replacing the mounted Inspector cancels its weather and count requests', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(resetContextLists);
  const countRequests = [];
  const weatherRequests = [];
  const pending = (requests, signal) => {
    const { promise, resolve } = Promise.withResolvers();
    requests.push({ signal, resolve });
    return promise;
  };
  const { $, cards, pinia, point, close, open } = fixture(
    t,
    [{ id: 'directions', enabled: true }],
    {
      brief: (_lat, _lon, { signal }) => pending(weatherRequests, signal),
      fetchImpl: (url, { signal } = {}) =>
        String(url) === '/api/layer-counts'
          ? pending(countRequests, signal)
          : Promise.resolve(new Response('', { status: 503 })),
    },
  );
  const display = useDisplayStore(pinia);
  const cockpit = useCockpitStore(pinia);
  const bhote = useBhoteKoshiPanelStore(pinia);
  let pageVisible = true;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (pageVisible ? 'visible' : 'hidden'),
  });
  const showPage = (visible) => {
    pageVisible = visible;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const bhoteRefs = Object.fromEntries(
    [
      'observedStatus',
      'imagerySection',
      'splitReadout',
      'splitInput',
      'timelineLabel',
      'time',
      'progressInput',
      'previousButton',
      'beatIndex',
      'beatTitle',
      'beatMeta',
      'nextButton',
      'playButton',
      'playSceneButton',
      'cinematicButton',
      'storyReplayButton',
      'openSourceButton',
      'corridorButton',
      'caveat',
      'imageryCloudNote',
    ].map((name) => [name, { value: 0, attributes: {} }]),
  );
  const body = document.body;
  const hiddenModes = [
    'ui-clean-view',
    'recording-mode',
    'stories-mode',
    'ui-embed',
  ];
  t.after(() => {
    body.classList.remove(...hiddenModes);
    delete document.visibilityState;
  });
  const counts = useLayerCountsStore(pinia);
  t.after(resetContextLists);
  setContextListPresence('weather', { count: 1 });
  const transitions = [
    [
      () => $('#context-tab-lists').click(),
      () => $('#context-tab-inspect').click(),
      true,
    ],
    [
      () => display.publishPhoneShell({ enabled: true, sheet: 'layers' }),
      () => display.publishPhoneShell({ enabled: true, sheet: 'context' }),
    ],
    [
      () => cockpit.publishPresence({ active: true }),
      () => cockpit.publishPresence({ active: false }),
    ],
    [() => showPage(false), () => showPage(true)],
    ...hiddenModes.map((className) => [
      () => body.classList.add(className),
      () => body.classList.remove(className),
    ]),
    [
      () => {
        contextSearchStyles(t);
        const style = document.createElement('style');
        style.textContent = fs.readFileSync(
          new URL('./styles/bhote-koshi.css', import.meta.url),
          'utf8',
        );
        document.head.append(style);
        t.after(() => {
          style.remove();
          body.classList.remove('context-docked');
        });
        body.classList.add('context-docked');
        bhote.publish({
          refs: bhoteRefs,
          beforeDate: {},
          afterDate: {},
          reports: [],
        });
      },
      () => {
        const panel = $('#bhote-koshi-event-panel');
        assert.ok(panel.querySelector('[data-action="close"]'));
        assert.notEqual(getComputedStyle(panel).display, 'none');
        assert.equal(
          getComputedStyle($('#global-context-panel')).display,
          'none',
        );
        bhote.publish(null);
      },
    ],
    [
      () =>
        assert.ok(
          cards.select({
            layerId: 'local-datacenters',
            id: 'fixture',
            label: 'Fixture site',
          }),
        ),
      () => cards.clear(),
      true,
    ],
    [close, open, true],
  ];
  point(HERE);
  await nextTick();
  for (const [index, [hide, show, unmounts]] of transitions.entries()) {
    t.mock.timers.tick(400);
    await turn();
    assert.equal(countRequests.length, index + 1);
    assert.equal(weatherRequests.length, index + 1);

    const mounted = $('.view-context');
    assert.ok(mounted);
    hide();
    await turn();
    assert.equal(cards.inspector.shown, false);
    assert.equal($('.view-context'), unmounts ? null : mounted);
    const count = countRequests[index];
    const weather = weatherRequests[index];
    assert.equal(count.signal.aborted, true);
    assert.equal(weather.signal.aborted, true);
    count.resolve(
      Response.json({ counts: [{ layerId: 'flights', count: 99 }] }),
    );
    weather.resolve({ weather: { temperatureC: 44 } });
    await turn();
    assert.deepEqual(counts.state.counts, {});
    assert.equal(cards.viewWeather?.reading ?? null, null);
    point({ ...HERE, lat: HERE.lat + (index + 1) * 0.25 });
    t.mock.timers.tick(400);
    await turn();
    assert.equal(countRequests.length, index + 1);
    assert.equal(weatherRequests.length, index + 1);

    show();
    await turn();
  }
  t.mock.timers.tick(400);
  await turn();
  assert.equal(countRequests.length, transitions.length + 1);
  assert.equal(weatherRequests.length, transitions.length + 1);
});

test('an overlay at a past time says how old its frame was then, not how old it is now', async (t) => {
  const at = Date.now() - 365 * 86_400_000;
  const { $, cards } = fixture(t, [
    {
      id: 'weather-radar',
      name: 'Rain radar',
      enabled: true,
      stats: { lastUpdate: at - 4 * 60_000, atMs: at },
      module: { getAnalystRecords: undefined },
    },
  ]);
  cards.setView(localView());
  await nextTick();
  assert.match(
    $(
      '.view-context__tile--value[data-layer="weather-radar"], .view-context__weather-layers [data-layer="weather-radar"] strong',
    ).textContent,
    /Updated 4 min ago/,
  );
});

test('a map overlay gets a tile with its state and how fresh it is, at a city and at the globe; Directions, a tool, gets none', async (t) => {
  // Ages are read against a clock held still, not the live one.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 30, 17, 30) });
  const { $, cards } = fixture(t, [
    flightsOn([flight('near01', 30.28, -97.74)]),
    {
      id: 'sea-marks',
      name: 'Sea marks',
      enabled: true,
      stats: {},
      module: {
        getAnalystRecords: undefined,
        what: OSM_OVERLAYS[0].what,
        zoomHint: OSM_OVERLAYS[0].zoomHint,
        zoomHintAboveM: 60_000,
      },
    },
    {
      id: 'weather-radar',
      name: 'Rain radar',
      enabled: true,
      stats: { lastUpdate: Date.now() - 4 * 60_000 },
      module: { getAnalystRecords: undefined },
    },
    {
      id: 'news',
      name: 'News',
      enabled: true,
      stats: { count: 8, lastUpdate: Date.now() - 4 * 60_000 },
      module: {
        supportsAnalystRecords: false,
        getAnalystRecords: () => [],
      },
    },
    {
      id: 'directions',
      name: 'Directions',
      enabled: true,
      stats: {},
      module: { getAnalystRecords: undefined },
    },
  ]);
  cards.setView(localView());
  await nextTick();
  const marks = $('.layer-card[data-layer="sea-marks"]');
  assert.ok(marks, 'the overlay has a bar');
  assert.match(
    marks.textContent,
    /Buoys, beacons, lights and harbour marks/,
    'the bar says what the overlay holds',
  );
  assert.notEqual(
    marks.parentElement.previousElementSibling?.textContent,
    'At the centre of the view',
    'overlays have no point-reading heading',
  );
  assert.match(marks.textContent, /On the map/);
  const news = document.querySelectorAll(
    ':is(.view-context__tile, .layer-card)[data-layer="news"]',
  );
  assert.equal(news.length, 1);
  assert.match(news[0].textContent, /On the map/);
  assert.match(
    $(
      '.view-context__tile--value[data-layer="weather-radar"], .view-context__weather-layers [data-layer="weather-radar"] strong',
    ).textContent,
    /Updated 4 min ago/,
  );
  assert.equal($('[data-layer="directions"]'), null, 'no Directions tile');
  cards.setView({ center: HERE, heightM: 18_000_000 });
  await nextTick();
  assert.equal(
    $('.view-context__block[data-layer="directions"]'),
    null,
    'no Directions block at globe view',
  );
  assert.ok($('.view-context__block[data-layer="flights"]'));
  // At the globe an overlay says its state, never a count.
  assert.match(
    $('.view-context__weather-layers [data-layer="weather-radar"] strong')
      .textContent,
    /Updated 4 min ago/,
  );
  assert.match(
    $('.view-context__block[data-layer="sea-marks"] strong').textContent,
    /Live/,
  );
  assert.match(
    $('.view-context__block[data-layer="news"] strong').textContent,
    /Updated 4 min ago/,
  );
});

test('a radar with no frame at the chosen time does not read Live', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'weather-radar',
      name: 'Rain radar',
      enabled: true,
      stats: { count: 0, lastUpdate: null },
      module: {
        getAnalystRecords: undefined,
        getRowControls: () => ({
          summary: {
            shownTime: null,
            status: 'No frame within 30 min of 09-15 20:00 UTC',
          },
        }),
      },
    },
  ]);
  const row = () =>
    $('.view-context__weather-layers [data-layer="weather-radar"]');
  cards.setView(localView());
  await nextTick();
  assert.equal(row().querySelector('strong').textContent.trim(), 'No imagery');
  assert.doesNotMatch(row().textContent, /Live/);
  assert.match(row().textContent, /No frame within 30 min/);
  assert.ok(
    row()
      .querySelector('.view-context__dot')
      .classList.contains('view-context__dot--attention'),
  );
  cards.setView({ center: HERE, heightM: 18_000_000 });
  await nextTick();
  assert.equal(row().querySelector('strong').textContent.trim(), 'No imagery');
});

test('every layer that is on has a tile at every zoom, a reason in place of a 0, and the Missions count heads its list', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    flightsOn([flight('far01', 40.7, -74.0)]),
    {
      id: 'bikeshare',
      name: 'Bike Share',
      enabled: true,
      records: [],
      stats: {
        count: 0,
        status: 'zoom-in',
        statusMessage: 'Zoom in to see bikes',
      },
    },
    // The Space Missions layer's own row, on with its roster.
    {
      id: 'rocket-launches',
      name: 'Space Missions',
      enabled: true,
      records: [{ id: 'm1', name: 'Mission', lat: 30.3, lon: -97.7 }],
      stats: { count: 1, lastUpdate: Date.now() },
    },
  ]);
  const missions = useSpaceMissionsStore(pinia);
  missions.setEnabled(true);
  missions.publish({
    roster: {
      entries: Array.from({ length: 23 }, (_, index) => ({
        id: String(index),
        index,
        label: `Mission ${index}`,
      })),
    },
    mission: null,
  });
  cards.setView(localView());
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  const missionTiles = (selector) =>
    [...document.querySelectorAll(selector)].filter((el) =>
      ['rocket-launches', 'space-missions'].includes(el.dataset.layer),
    );
  assert.equal(
    missionTiles('.view-context__tile').length,
    0,
    'its list replaces the tile',
  );
  assert.equal(
    Boolean($('.nearby-lists__layer[data-layer="rocket-launches"]')),
    false,
    'no second Nearby group',
  );
  // The flight is out of view but stays listed, past the view's divider.
  assert.match(
    $(
      ':is(.view-context__tile, .layer-card)[data-layer="flights"]',
    ).getAttribute('aria-label'),
    /None in view · 1$/,
  );
  assert.ok($('.layer-card[data-layer="flights"] .layer-card__divider'));
  assert.match(
    $('.layer-card[data-layer="bikeshare"] .layer-card__scope').textContent,
    /Zoom in to see bikes/,
  );
  assert.equal($('.nearby-missions h4 strong').textContent, '23');
  cards.setView({ center: HERE, heightM: 18_000_000 });
  await nextTick();
  assert.match(
    $('.view-context__block[data-layer="bikeshare"] .layer-card__scope')
      .textContent,
    /Zoom in to see bikes/,
    'the same rule at the globe',
  );
  assert.equal($('.nearby-missions h4 strong').textContent, '23');
  assert.equal(
    missionTiles('.view-context__block').length,
    0,
    'its list replaces the block',
  );
});

test('Space Missions alone is a layer that is on, and its roster carries the mission index feed state', async (t) => {
  const index = {
    id: 'rocket-launches',
    name: 'Space Missions (30d)',
    enabled: true,
    records: [],
    stats: { count: 0, error: 'HTTP 503', lastError: 'HTTP 503' },
  };
  const { $, cards, pinia } = fixture(t, [index]);
  const missions = useSpaceMissionsStore(pinia);
  missions.setEnabled(true);
  // The roster's failure shape: no entries.
  missions.publish({ roster: { count: '—', entries: [] }, mission: null });
  cards.setView(localView());
  await nextTick();
  assert.equal(
    Boolean($('.view-context__tiles--counts')),
    false,
    'not the nothing-on view',
  );
  assert.doesNotMatch($('.view-context').textContent, /No layers on/);
  const heading = $('.nearby-missions h4');
  assert.ok(heading, 'its roster heading');
  assert.doesNotMatch(
    heading.textContent,
    /\b0\b/,
    'never a bare 0 for a failed index',
  );
  assert.notEqual(
    heading.querySelector('.view-context__dot').getAttribute('aria-label'),
    'Live',
  );
  assert.match(
    [...document.querySelectorAll('.view-context__problem')]
      .map((line) => line.textContent)
      .join('\n'),
    /Space Missions \(30d\).*HTTP 503/,
    'the trouble line stays',
  );
  cards.setView({ center: HERE, heightM: 18_000_000 });
  await nextTick();
  assert.doesNotMatch(
    $('.view-context__region').textContent,
    /No layers on/,
    'nor at the globe',
  );
});

test('a stale mission index shows the age of the roster, keeping its count', async (t) => {
  const index = {
    id: 'rocket-launches',
    name: 'Space Missions (30d)',
    enabled: true,
    records: [],
    stats: { count: 23, stale: true, lastUpdate: Date.now() - 3 * 3600_000 },
  };
  const { $, cards, pinia } = fixture(t, [index]);
  const missions = useSpaceMissionsStore(pinia);
  missions.setEnabled(true);
  missions.publish({
    roster: {
      entries: Array.from({ length: 23 }, (_, index) => ({
        id: String(index),
        index,
        label: `Mission ${index}`,
      })),
    },
    mission: null,
  });
  cards.setView(localView());
  await nextTick();
  const heading = $('.nearby-missions h4');
  assert.equal(heading.querySelector('strong').textContent, '23');
  assert.equal(
    heading.querySelector('.view-context__dot').getAttribute('aria-label'),
    'Updated 3 h ago',
  );
  assert.ok(
    document.querySelector('.view-context__problem'),
    'its stale line shows',
  );
});

test('turning off Missions restores focus from its Inspect roster', async (t) => {
  const { $, pinia } = fixture(t, [flightsOn([])]);
  const missions = useSpaceMissionsStore(pinia);
  const outside = document.body.appendChild(document.createElement('button'));
  t.after(() => outside.remove());
  const pinned = usePinnedStore(pinia);
  t.after(() => pinned.unpin('flights:x'));
  for (const hasTabs of [false, true]) {
    if (hasTabs)
      pinned.pin({
        key: 'flights:x',
        kind: 'item',
        title: 'X',
        icon: 'flight',
      });
    for (const focusInRoster of [true, false]) {
      missions.setEnabled(true);
      missions.publish({
        roster: { entries: [{ id: 'm1', index: 0, label: 'Mission' }] },
        mission: null,
      });
      await settleTicks();
      const target = focusInRoster
        ? $('.nearby-missions [data-list-key]')
        : outside;
      target.focus();
      assert.equal(document.activeElement === target, true);
      missions.setEnabled(false);
      await settleTicks();
      assert.equal(Boolean($('.nearby-missions')), false);
      const fallback =
        $('#context-tab-inspect') ??
        $('#global-context-panel .cyber-panel-body');
      assert.ok(
        document.activeElement === (focusInRoster ? fallback : outside),
      );
    }
  }
});

test('field tiles distinguish failed, pending and empty readings', async (t) => {
  const catalog = fakeCatalog();
  const thumbnails = fakeThumbnails();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails,
    host: () => ({ collection: {}, kind: 'globe' }),
  });
  layer.setSources({ s2: false, hls: true, viirs: false });
  const manager = new LayerLifecycle({ scene: {} });
  manager.register(layer);
  layer.attachDataManager(manager);
  manager.register({
    id: 'wind',
    name: 'Wind',
    init() {},
    enable() {},
    update() {},
    disable() {},
    getStats: () => ({ count: 1 }),
    getValueAt() {
      throw new Error('wind read failed');
    },
  });
  t.after(() => manager.destroyAll());

  const { $, cards, replaceManager, point } = fixture(t, [], {
    useInspector: true,
  });
  replaceManager(manager);
  assert.equal(await manager.setEnabled(layer.id, true), true);
  assert.equal(await manager.setEnabled('wind', true), true);
  point(HERE);
  await turn();

  const tile = () =>
    $('.view-context__tile--value[data-layer="recent-imagery"]');
  assert.match(tile().textContent, /No area chosen/);

  assert.equal(layer.setBox(BOX), true);
  await nextTick();
  assert.equal(tile().querySelector('strong').textContent, '…');
  assert.doesNotMatch(tile().textContent, /No value/);

  catalog.searches.at(-1).reject(new Error('CMR down'));
  await turn();
  cards.pulseInspector();
  await nextTick();
  const wind = $(
    '.view-context__tile--value[data-layer="wind"], .view-context__weather-layers [data-layer="wind"]',
  );
  for (const failed of [tile(), wind]) {
    assert.equal(failed.querySelector('strong').textContent, 'Unavailable');
    assert.equal(
      failed.querySelector('.view-context__dot').getAttribute('aria-label'),
      'Unavailable',
    );
    assert.doesNotMatch(failed.textContent, /No value/);
  }

  const update = async () => {
    await turn();
    cards.pulseInspector();
    await nextTick();
  };
  const tone = () =>
    tile().querySelector('.view-context__dot').getAttribute('aria-label');
  const reading = () => tile().querySelector('strong').textContent;

  assert.equal(layer.setBox(BOX), true);
  const outcome = await searchHls({
    box: BOX,
    days: 1,
    now: '2026-09-21T15:00:00Z',
    fetchImpl: async () => {
      throw new Error('CMR down');
    },
  });
  catalog.searches.at(-1).resolve(outcome);
  await update();
  assert.equal(tone(), 'Unavailable');
  assert.equal(reading(), 'Unavailable');
  assert.doesNotMatch(tile().textContent, /No value/);

  layer.setSources({ viirs: true });
  await update();
  assert.equal(
    tone(),
    'Unavailable',
    'no VIIRS overview has confirmed pixels yet',
  );

  thumbnails.probe('VIIRS:2026-09-21', 'present');
  await update();
  assert.equal(tone(), 'Degraded');
  assert.match(tile().textContent, /Area imagery · point coverage unknown/);

  layer.setSources({ hls: false });
  await update();
  assert.equal(tone(), 'Live', 'the failed HLS source is off');
  assert.match(tile().textContent, /Area imagery · point coverage unknown/);
  layer.setSources({ hls: true, viirs: false });

  const wider = { ...BOX, west: BOX.west - 0.01 };
  assert.equal(layer.setBox(wider), true);
  await update();
  assert.equal(reading(), '…', 'a new search replaces the previous outage');
  const errors = outcome.errors.filter((error) => error.product === 'S30');
  catalog.searches.at(-1).resolve({ candidates: [], errors });
  await update();
  assert.equal(tone(), 'Degraded');
  assert.equal(reading(), 'Degraded');
  assert.doesNotMatch(tile().textContent, /No value/);

  const landsat = candidate('L30', '2026-09-20');
  landsat.granules[0].footprint = [
    [BOX.west, BOX.south],
    [BOX.east, BOX.south],
    [BOX.east, BOX.north],
    [BOX.west, BOX.north],
  ];
  assert.equal(layer.setBox(BOX), true);
  catalog.searches.at(-1).resolve({ candidates: [landsat], errors });
  await update();
  assert.equal(tone(), 'Degraded');
  assert.equal(reading(), 'Sep 20, 2026');
  assert.match(tile().textContent, /Landsat/);

  assert.equal(layer.setBox(wider), true);
  catalog.resolveLast([]);
  await update();
  assert.equal(tone(), 'Live');
  assert.match(tile().textContent, /No value at the centre of the view/);
});

test('switching phone sheets pauses the mounted Inspector retry clock', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  let reads = 0;
  const { $, pinia, point } = fixture(
    t,
    [flightsOn([flight('a1', 30.3, -97.7)])],
    {
      brief: async () => {
        reads++;
        return null;
      },
    },
  );
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await nextTick();
    await turn();
  };
  point(HERE);
  await nextTick();
  await advance(400);
  assert.equal(reads, 1, 'weather is read once the view settles');
  await advance(20_000);
  const mounted = $('.view-context');
  const display = useDisplayStore(pinia);
  display.publishPhoneShell({ enabled: true, sheet: 'layers' });
  await nextTick();
  await advance(60_000);
  assert.equal(
    $('.view-context'),
    mounted,
    'the phone sheet keeps Inspector mounted',
  );
  assert.equal(
    reads,
    1,
    'time on another sheet does not count toward the retry',
  );

  display.publishPhoneShell({ enabled: true, sheet: 'context' });
  await nextTick();
  await advance(4000);
  await advance(400);
  assert.equal(reads, 2, 'the next visible pulse starts the overdue retry');
});

test('the local country heading follows the locale without moving the camera', async (t) => {
  applicationI18n();
  setLocale('en');
  const originalLang = document.documentElement.lang;
  document.documentElement.lang = 'en';
  t.after(() => {
    document.documentElement.lang = originalLang;
    setLocale('en');
  });
  let cityReads = 0;
  const { $, cards } = fixture(t, [], {
    useInspector: false,
    fetchImpl: async (url) => {
      if (!String(url).endsWith('/wikidata_cities/cities.json'))
        return new Response('', { status: 503 });
      cityReads++;
      return Response.json({
        rows: [['Badajoz', 38.878, -6.971, 150209, 'ES']],
      });
    },
  });
  cards.setView({ center: { lat: 38.87, lon: -7.09 }, heightM: 40_000 });
  await turn();
  assert.match($('.view-context__title').textContent, /Near Badajoz, Spain/);
  assert.match($('.view-context').textContent, /38.870°N\s+7.090°W/);

  document.documentElement.lang = 'fr';
  setLocale('fr');
  await nextTick();
  assert.match($('.view-context__title').textContent, /Badajoz, Espagne/);
  document.documentElement.lang = 'en';
  setLocale('en');
  cards.setView({ center: { lat: 38.878, lon: -6.971 }, heightM: 40_000 });
  await turn();
  assert.equal(
    $('.view-context__title').textContent.trim(),
    'Near Badajoz, Spain',
  );
  cards.setView({ center: { lat: 38.879, lon: -6.971 }, heightM: 40_000 });
  await nextTick();
  assert.match($('.view-context__title').textContent, /Near Badajoz, Spain/);
  assert.equal(cityReads, 1);
});

test('the view stops its refresh ticks while Context shows another tab', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  let reads = 0;
  const { $, pinia, point } = fixture(
    t,
    [flightsOn([flight('a1', 30.3, -97.7)])],
    {
      brief: async () => {
        reads++;
        return null;
      },
    },
  );
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await nextTick();
    await turn();
  };
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'flights:a1',
    kind: 'item',
    title: 'A1',
    identity: { layerId: 'flights', id: 'a1' },
  });
  point(HERE);
  await nextTick();
  await advance(400);
  assert.equal(reads, 1, 'the spot weather is read once the view settles');

  $('#context-tab-pinned').click();
  await nextTick();
  assert.equal($('.view-context'), null, 'Pinned unmounts Inspector');
  await advance(16 * 4000);
  await advance(400);
  assert.equal(reads, 1, 'no retry while another tab is shown');

  $('#context-tab-inspect').click();
  await nextTick();
  assert.ok($('.view-context'), 'Inspect remounts Inspector');
  await advance(16 * 4000);
  await advance(400);
  assert.equal(reads, 2, 'the read comes once the view is shown again');
});

test('Radio on with no station picked shows the place before Radio and no Data Layers pointer', async (t) => {
  const radio = radioLayer();
  radio.emit({ selected: null });
  const { $, cards } = fixture(t, [
    { id: 'radio', name: 'Radio', enabled: true, records: [] },
  ]);
  const dm = cards.layerModule;
  cards.layerModule = (id) => (id === 'radio' ? radio : dm(id));
  cards.setView({ center: HERE, heightM: 40_000 });
  await nextTick();
  await turn();
  await nextTick();
  const view = $('.view-context');
  const title = view.querySelector('.view-context__title');
  const stations = view.querySelector('.radio-stations');
  assert.ok(title && stations, 'the place and Radio are one view');
  assert.ok(
    title.compareDocumentPosition(stations) & Node.DOCUMENT_POSITION_FOLLOWING,
    'the place first',
  );
  assert.match(
    $('.radio-stations__idle').textContent,
    /No station selected · pick one to play/,
  );
  assert.equal(
    $('.view-context__tiles--counts'),
    null,
    'this fixture has no worldwide count to show',
  );
  assert.doesNotMatch(
    view.textContent,
    /Turn on layers/,
    'no pointer to Data Layers',
  );
  assert.doesNotMatch(view.textContent, /No layers on/);
  // The privacy note is a line under the list, not in the tuner fold.
  assert.equal(
    Boolean(stations.querySelector(':scope > .radio-stations__privacy')),
    true,
  );
  assert.equal(Boolean($('#radio-panel .radio-stations__privacy')), false);
});

test('Radio lists the loaded catalog with tag controls and leaves Nearby radius alone', async (t) => {
  const radio = radioLayer();
  radio.emit({
    selected: null,
    categories: [
      { id: 'all', label: 'All' },
      ...[
        'news',
        'talk',
        'weather',
        'music',
        'sport',
        'jazz',
        'rock',
        'pop',
      ].map((id) => ({ id, label: id })),
    ],
  });
  const { $, cards } = fixture(t, [
    { id: 'radio', name: 'Radio', enabled: true, records: [] },
  ]);
  const dm = cards.layerModule;
  cards.layerModule = (id) => (id === 'radio' ? radio : dm(id));
  setContextRadiusKm(250);
  cards.setView({
    center: HERE,
    heightM: 80_000,
    groundFootprint: true,
    rect: { west: -99, east: -96, south: 29, north: 32 },
  });
  await nextTick();
  await turn();
  await nextTick();
  assert.equal(
    $('.radio-stations .context-list-card__head strong').textContent,
    '3',
  );
  assert.match(
    $('.radio-stations .nearby-lists__layer ul').textContent,
    /FAR FM/,
  );
  assert.equal($('.radio-stations__widen'), null);
  assert.equal(contextRadiusKm.value, 250);
  const chips = [
    ...document.querySelectorAll('.radio-stations .city-filter__strip button'),
  ];
  assert.deepEqual(
    chips.map((button) => button.textContent.trim()),
    ['All', 'news', 'talk', 'weather', 'music', 'sport', 'jazz', 'rock', 'pop'],
  );
  assert.ok($('.radio-stations .city-filter__toggle'), 'one expansion control');
});

test('Pinned and Lists hide station controls and release the Inspect live player', async (t) => {
  const station = { id: '42424', name: 'Test Station', ...HERE };
  const { $, cards, pinia } = fixture(t, [
    { id: 'satellites', enabled: true, records: [station] },
  ]);
  t.after(resetContextLists);
  const pinned = usePinnedStore(pinia);
  pinned.pin({
    key: 'saved-place',
    kind: 'place',
    title: 'Saved place',
    icon: 'location_on',
  });
  setContextListPresence('weather', { count: 1 });

  const liveStore = useLiveStore(pinia);
  const events = new EventTarget();
  const players = [];
  const live = new LiveControls({
    store: liveStore,
    actions: { getLayer: () => null },
    globalRef: events,
    refreshMs: 0,
    streams: [
      {
        id: 'test-feed',
        videoId: 'AAAAAAAAAAA',
        title: 'Test Station feed',
        owner: 'Test provider',
        subjects: ['satellites:42424'],
      },
    ],
    createPlayer({ onChange }) {
      const player = {
        onChange,
        removed: false,
        destroy() {
          this.removed = true;
        },
      };
      players.push(player);
      return player;
    },
  });
  t.after(() => live.destroy());
  cards.select({ layerId: 'satellites', id: station.id }, { fly: false });
  useStationStore(pinia).publish({
    title: station.name,
    subject: station.name,
    mode: 'automatic',
    zoom: { offered: false },
  });
  events.dispatchEvent(
    new CustomEvent('gev:awareness-subject-selected', {
      detail: { layerId: 'satellites', id: station.id, label: station.name },
    }),
  );
  const chrome = usePanelChromeStore(pinia);
  const token = chrome.connect({});
  t.after(() => chrome.detach(token));
  for (const id of ['global-context-panel', 'station-panel', 'live-panel'])
    chrome.publish(token, id, { collapsed: false });
  await nextTick();

  for (const tab of ['pinned', 'lists']) {
    assert.equal($('#station-panel').hidden, false);
    assert.equal($('#live-panel').hidden, false);
    $('#live-play-btn').click();
    players.at(-1).onChange({ state: 'playing' });
    await nextTick();
    assert.equal(liveStore.view.state, 'playing');
    $(`#context-tab-${tab}`).click();
    await nextTick();
    assert.equal($('#station-panel').hidden, true);
    assert.equal($('#live-panel').hidden, true);
    assert.equal(players.at(-1).removed, true);
    assert.equal(liveStore.view.state, 'idle');
    assert.equal(cards.card?.identity.id, station.id);
    $('#context-tab-inspect').click();
    await nextTick();
    assert.equal(liveStore.view.state, 'idle', 'returning never auto-plays');
    assert.equal(cards.card?.identity.id, station.id);
  }
  assert.equal(players.length, 2, 'each player came from one explicit Play');
});

test('with Context closed, the collapsible sections are already in the page for PanelChrome', async (t) => {
  // PanelChrome finds collapsible panels once, at startup, by their collapse
  // buttons; Context starts closed, so a section that mounts only while it
  // is open would never be registered and its +/- would do nothing.
  const { $, close } = fixture(t, []);
  close();
  await nextTick();
  assert.equal(
    $('#global-context-panel').classList.contains('collapsed'),
    true,
  );
  const targets = [
    ...document.querySelectorAll('.panel-collapse-btn[data-collapse-target]'),
  ].map((button) => button.dataset.collapseTarget);
  // Radio has no collapsible section of its own here: its stations are in
  // Context and its tuner is a fold that moves under the station list.
  for (const id of ['station-panel', 'live-panel']) {
    assert.ok(targets.includes(id), `${id} is there to be registered`);
    // The space station's STATION and LIVE sections follow the lists.
    assert.equal(
      $('#context-lists').compareDocumentPosition(document.getElementById(id)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      Node.DOCUMENT_POSITION_FOLLOWING,
      `${id} comes after the lists`,
    );
  }
});

test('a pinned aircraft whose layer is off opens flown to where it was, not followed, and Context never turns its layer on', async (t) => {
  const flights = flightsOn([flight('test01', 30.3, -97.7)]);
  const { $, cards, followed, flown, pinia, notifyLayers } = fixture(t, [
    flights,
  ]);
  const requested = [];
  let outcome = false;
  const publishVisibility = (enabled) => {
    flights.enabled = enabled;
    notifyLayers({ type: 'visibility', layerId: 'flights', enabled });
  };
  const omnibar = useOmnibarStore(pinia);
  omnibar.connect({
    layers: () => [flights],
    async setLayer(id, enabled) {
      requested.push([id, enabled]);
      const result = await outcome;
      if (result) publishVisibility(enabled);
      return result;
    },
  });
  t.after(() => omnibar.connect(null));
  flights.enabled = false;
  assert.equal(
    cards.open(
      {
        layerId: 'flights',
        id: 'test01',
        label: 'TEST01',
        lat: 30.3,
        lon: -97.7,
      },
      { fromPin: true },
    ),
    true,
  );
  await nextTick();
  assert.deepEqual(followed, [], 'nothing to follow with the layer off');
  assert.deepEqual(flown, ['flights:test01'], 'flown to its last position');
  assert.equal(
    $('[data-pinned-layer-hint]').textContent.trim(),
    'Turn on Live Flights for more context.',
  );
  const offered = [
    ...document.querySelectorAll('#entity-card .view-context__suggest-item'),
  ];
  // Suggested layers are deferred: no chip is offered.
  assert.deepEqual(
    offered.map((layer) => layer.dataset.layer),
    [],
  );
  assert.deepEqual(requested, [], 'opening a pin did not turn anything on');
  // Context never turns the layer on: Open shows it picked out in Data
  // Layers instead.
  assert.equal(Boolean($('[data-enable-pinned-layer]')), false);
  $('[data-pinned-layer-open]').click();
  await nextTick();
  assert.deepEqual(useLayerFinderStore(pinia).selection.picked, ['flights']);
  assert.deepEqual(requested, [], 'still nothing turned on');
  assert.equal(flights.enabled, false);
  // Turned on in Data Layers, the hint goes.
  publishVisibility(true);
  await nextTick();
  assert.equal(cards.card.key, 'flights:test01');
  assert.equal($('[data-pinned-layer-hint]'), null);
  // With the layer on, a new selection can be followed.
  cards.clear();
  flights.enabled = true;
  cards.open({
    layerId: 'flights',
    id: 'test01',
    label: 'TEST01',
    lat: 30.3,
    lon: -97.7,
  });
  await nextTick();
  assert.deepEqual(followed, ['flights:test01']);
});

test('a pin from a removed layer still opens its saved card without an enable action', async (t) => {
  const { $, cards } = fixture(t, []);
  assert.equal(
    cards.open(
      {
        layerId: 'lib-retired-layer',
        id: 'saved1',
        label: 'Saved observatory',
        lat: HERE.lat,
        lon: HERE.lon,
      },
      { fromPin: true },
    ),
    true,
  );
  await nextTick();
  assert.match(
    $('#entity-card .entity-card__title').textContent,
    /Saved observatory/,
  );
  assert.match(
    $('[data-pinned-layer-hint]').textContent,
    /unavailable.*saved item/,
  );
  assert.equal($('#entity-card .view-context__suggest'), null);
  assert.equal($('[data-enable-pinned-layer]'), null);
});

test('the empty Cameras host takes no grid space between layer cards', async (t) => {
  const style = document.createElement('style');
  style.textContent = fs.readFileSync(
    new URL('./styles/entity-card.css', import.meta.url),
    'utf8',
  );
  document.head.append(style);
  t.after(() => style.remove());
  const cameras = { id: 'cctv', name: 'Cameras', enabled: true, records: [] };
  const { $, cards, notifyLayers } = fixture(t, [flightsOn([]), cameras]);
  cards.setView(localView());
  await settleInspectorIndex();
  const host = $('.view-context__cards [data-list-card="cctv"]').parentElement;
  assert.notEqual(getComputedStyle(host).display, 'none');
  cameras.enabled = false;
  notifyLayers();
  await settleInspectorIndex();
  assert.ok(host.isConnected);
  assert.equal(host.childElementCount, 0);
  assert.equal(host.textContent, '');
  assert.equal(getComputedStyle(host).display, 'none');
});

test('whether a layer is off is read again when a layer changes, in views that stay open', async (t) => {
  const cameras = { id: 'cctv', name: 'Cameras', enabled: false, records: [] };
  const { cards, notifyLayers } = fixture(t, [cameras]);
  const off = computed(() => cards.layerOff('cctv'));
  assert.equal(off.value, true);
  cameras.enabled = true;
  notifyLayers();
  assert.equal(
    off.value,
    false,
    'a preview kept open sees Cameras come back on',
  );
});

test('a street photo card keeps Retry and cannot dock until the viewer accepts its own photo', async (t) => {
  const id = 'near:mapillary:30.27,-97.74';
  const photo = { id, name: 'Congress Ave', lat: 30.27, lon: -97.74 };
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [photo],
    },
  ]);
  const street = useStreetLevelStore(pinia);
  const answer = Promise.withResolvers();
  street.attach({ openPhoto: () => answer.promise });
  street.publish({
    enabled: true,
    viewer: { open: true, photo: { id: 'mapillary:other' } },
  });
  cards.select({ layerId: 'street-level', id }, { follow: false });
  await nextTick();
  assert.equal(Boolean($('.entity-card__action--dock')), false);
  answer.resolve(false);
  await settle();
  assert.ok($('.sl-hero__retry'));
  assert.equal(Boolean($('.entity-card__action--dock')), false);
  assert.equal(useDockedStore(pinia).view, null);
});

test('the accepted docked street photo keeps its still and credit after another pick and layer shutdown', async (t) => {
  const photo = {
    id: 'mapillary:A',
    name: 'Congress Ave',
    lat: 30.27,
    lon: -97.74,
    still: 'data:image/png;base64,AA==',
    creator: 'Alex',
    license: 'CC BY-SA 4.0',
  };
  const layer = {
    id: 'street-level',
    name: 'Street Level',
    enabled: true,
    records: [photo],
    module: {
      photo: (id) => (layer.enabled && id === photo.id ? photo : null),
      providerCredit: () => 'Mapillary',
    },
  };
  const { $, cards, pinia, notifyLayers } = fixture(t, [
    layer,
    flightsOn([flight('near01', 30.28, -97.74)]),
  ]);
  const street = useStreetLevelStore(pinia);
  street.publish({
    enabled: true,
    viewer: { open: true, photo: { id: photo.id } },
  });
  const identity = { layerId: 'street-level', id: photo.id };
  cards.select(identity, { follow: false });
  await nextTick();
  $('.entity-card__action--dock').click();
  await nextTick();
  const dock = useDockedStore(pinia);
  assert.ok($('#sl-docked-slot'));
  dock.setStowed(true);
  await nextTick();
  assert.equal(Boolean($('.docked-view__frame img')), false);
  cards.select({ layerId: 'flights', id: 'near01' }, { follow: false });
  layer.enabled = false;
  notifyLayers({ type: 'visibility', layerId: layer.id, enabled: false });
  street.publish({ enabled: false, viewer: { open: false, photo: null } });
  await nextTick();
  assert.equal(Boolean($('.docked-view__frame img')), false);
  assert.equal(dock.view.streetImage.url, photo.still);
  dock.setStowed(false);
  await nextTick();
  assert.equal($('.docked-view__frame img')?.getAttribute('src'), photo.still);
  assert.equal(
    $('.docked-view__credit')?.textContent,
    'Mapillary · Image by Alex · CC BY-SA 4.0',
  );
  assert.equal(useDockedStore(pinia).view.identity.id, photo.id);
  $('.docked-view__frame img').dispatchEvent(new Event('error'));
  await nextTick();
  assert.equal(Boolean($('.docked-view__frame img')), false);
  assert.equal(Boolean($('.docked-view__credit')), false);
  assert.equal(
    $('.docked-view .paused-chip').getAttribute('aria-label'),
    'Paused: Layer off',
  );
  assert.equal(
    cards.select(useDockedStore(pinia).view.identity, {
      fromPin: true,
      follow: false,
    }),
    true,
  );
  await nextTick();
  const undock = $('.entity-card__action--dock');
  assert.equal(undock?.getAttribute('aria-pressed'), 'true');
  undock.click();
  assert.equal(useDockedStore(pinia).view, null);
});

test('a pin opened with Street Level off shows its saved credit and date, and asks for no remote still', async (t) => {
  const photo = {
    id: 'panoramax:A',
    name: 'Rue du Dôme',
    lat: 48.58,
    lon: 7.75,
    providerId: 'panoramax',
    provider: 'Panoramax',
    capturedAt: Date.UTC(2023, 5, 6),
    capturedAtPrecision: 'day',
    still: 'https://panoramax.invalid/A.jpg',
    creator: 'Ana',
    license: 'Licence Ouverte 2.0',
  };
  const layer = {
    id: 'street-level',
    name: 'Street Level',
    enabled: true,
    records: [photo],
    module: {
      photo: (id) => (layer.enabled && id === photo.id ? photo : null),
      providerCredit: () => 'Panoramax',
    },
  };
  const { $, cards, pinia, notifyLayers } = fixture(t, [layer]);
  const street = useStreetLevelStore(pinia);
  street.publish({ enabled: true, viewer: { open: false, photo: null } });
  cards.select({ layerId: 'street-level', id: photo.id }, { follow: false });
  await nextTick();
  $('.entity-card__action--pin').click();
  cards.clear();
  layer.enabled = false;
  notifyLayers({ type: 'visibility', layerId: layer.id, enabled: false });
  street.publish({ enabled: false, viewer: { open: false, photo: null } });
  usePinnedStore(pinia).show('pinned');
  await nextTick();
  assert.equal($('.pinned-grid__frame'), null, 'the tile asks nothing');
  $('.pinned-grid__open').click();
  await nextTick();
  assert.equal($('.sl-hero__still img'), null, 'nor does the card');
  assert.match(
    $('.sl-hero .paused-chip')?.getAttribute('aria-label') ?? '',
    /Street Level off/,
  );
  assert.equal(
    $('.sl-hero__credit')?.textContent,
    'Panoramax · Image by Ana · Licence Ouverte 2.0',
  );
  assert.equal(
    $('.entity-card__source-line').textContent.trim(),
    'Panoramax · Jun 6, 2023',
  );
});

test('a docked street-level photo that another item replaces closes, unless its card shows it', async (t) => {
  const { cards, pinia } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [
        { id: 'mapillary:1', name: 'Congress Ave', lat: 30.27, lon: -97.74 },
      ],
      stats: { count: 1 },
    },
    flightsOn([flight('near01', 30.28, -97.74)]),
  ]);
  const streetLevel = useStreetLevelStore(pinia);
  const closed = [];
  const act = streetLevel.act;
  streetLevel.act = (name, ...args) =>
    name === 'closePhoto' ? closed.push(args[0]) : act(name, ...args);
  t.after(() => {
    streetLevel.act = act;
  });
  const docked = useDockedStore(pinia);
  const photo = {
    key: 'street-level:mapillary:1',
    kind: 'street',
    title: 'Congress Ave',
    identity: { layerId: 'street-level', id: 'mapillary:1' },
  };
  // Its card showing: replacing the dock leaves the photo open.
  cards.select(
    { layerId: 'street-level', id: 'mapillary:1' },
    { follow: false },
  );
  await nextTick();
  docked.dock({ ...photo, key: cards.card.key });
  await nextTick();
  docked.dock({
    key: 'cctv:cam1',
    kind: 'camera',
    title: 'Cam',
    identity: { layerId: 'cctv', id: 'cam1' },
  });
  await nextTick();
  assert.deepEqual(closed, []);
  // Its card gone: the replaced photo closes with the dock.
  cards.select({ layerId: 'flights', id: 'near01' }, { follow: false });
  await nextTick();
  closed.length = 0;
  docked.dock({ ...photo, key: 'street-level:mapillary:1' });
  await nextTick();
  docked.dock({
    key: 'cctv:cam1',
    kind: 'camera',
    title: 'Cam',
    identity: { layerId: 'cctv', id: 'cam1' },
  });
  await nextTick();
  assert.deepEqual(closed, ['mapillary:1']);
});

test('a dock replacement keeps the original card, dock slot, and one busy announcement', async (t) => {
  const a = {
    id: 'mapillary:A',
    name: 'Congress Ave',
    lat: HERE.lat,
    lon: HERE.lon,
  };
  const { $, cards, pinia } = fixture(t, [
    { id: 'street-level', name: 'Street Level', enabled: true, records: [a] },
  ]);
  const streetLevel = useStreetLevelStore(pinia);
  const docked = useDockedStore(pinia);
  const publish = (loading) =>
    streetLevel.publish({
      enabled: true,
      dockPhotoLoading: loading,
      viewer: { open: true, photo: { id: a.id }, renderMode: 'letterbox' },
    });
  let cancelled = false;
  streetLevel.attach({
    cancelDockedPhoto: () => {
      cancelled = true;
      publish(false);
    },
  });
  cards.select({ layerId: 'street-level', id: a.id }, { follow: false });
  docked.dock({
    key: 'street-level:mapillary:A',
    kind: 'street',
    title: a.name,
    identity: { layerId: 'street-level', id: a.id },
  });
  publish(false);
  await nextTick();
  await nextTick();
  const frame = $('.docked-view__frame');
  const holder = $('#sl-docked-slot');
  publish(true);
  await nextTick();
  assert.equal(cards.card.identity.id, a.id);
  assert.equal(frame.getAttribute('aria-busy'), 'true');
  assert.match($('.docked-view__status').textContent, /Loading photo/);
  assert.equal(
    $('#sl-docked-slot'),
    holder,
    'the host holds its existing place in the dock',
  );
  assert.equal($('#sl-viewer-wrap').parentElement, holder);
  $('.docked-view__cancel-photo').click();
  await nextTick();
  assert.equal(cancelled, true);
  assert.equal(cards.card.identity.id, a.id);
  assert.equal(frame.hasAttribute('aria-busy'), false);
  assert.equal($('.docked-view__status').textContent, '');
  assert.equal($('#sl-docked-slot'), holder);
});

test('the dock says when a replacement photo did not load or a pick waits on the restore', async (t) => {
  const a = {
    id: 'mapillary:A',
    name: 'Congress Ave',
    lat: HERE.lat,
    lon: HERE.lon,
  };
  const { $, cards, pinia } = fixture(t, [
    { id: 'street-level', name: 'Street Level', enabled: true, records: [a] },
  ]);
  const streetLevel = useStreetLevelStore(pinia);
  const docked = useDockedStore(pinia);
  const publish = (state) =>
    streetLevel.publish({
      enabled: true,
      dockPhotoLoading: false,
      dockPhotoNotice: null,
      viewer: { open: true, photo: { id: a.id }, renderMode: 'letterbox' },
      ...state,
    });
  cards.select({ layerId: 'street-level', id: a.id }, { follow: false });
  docked.dock({
    key: 'street-level:mapillary:A',
    kind: 'street',
    title: a.name,
    identity: { layerId: 'street-level', id: a.id },
  });
  publish();
  await nextTick();
  const status = $('.docked-view__status');
  assert.equal(status.getAttribute('role'), 'status');
  assert.equal(status.textContent, '');
  // On a phone with the Context sheet hidden, Open in Context fails.
  document.body.classList.add('mobile-shell');
  t.after(() => document.body.classList.remove('mobile-shell'));
  $('.docked-view button[title="Open in Context"]').click();
  await turn();
  assert.equal(
    $('.docked-view__notice').textContent,
    'Could not open this in Context',
  );
  publish({ dockPhotoLoading: true, dockPhotoNotice: 'restoring' });
  await nextTick();
  assert.equal(status.textContent, 'Still restoring the photo');
  publish({ dockPhotoNotice: 'failed' });
  await nextTick();
  assert.equal(status.textContent, 'Could not load that photo');
  const notice = $('.docked-view__notice');
  assert.equal(notice.textContent, status.textContent);
  assert.equal(notice.getAttribute('aria-hidden'), 'true');
  publish();
  await nextTick();
  assert.equal(status.textContent, '', 'the word goes when the layer drops it');
  assert.equal(
    $('.docked-view__notice').textContent,
    'Could not open this in Context',
  );
});

for (const still of [null, 'https://example.org/original-photo.jpg']) {
  const fallback = still ? 'with a still that cannot load' : 'without a still';
  test(`the dock reports an unavailable original photo ${fallback}`, async (t) => {
    const id = 'mapillary:A';
    const point = { lat: HERE.lat, lon: HERE.lon };
    const a = { id, name: 'Congress Ave', ...point };
    const identity = { layerId: 'street-level', id, ...point };
    const { $, cards, pinia, flown } = fixture(t, [
      {
        id: 'street-level',
        name: 'Street Level',
        enabled: true,
        records: [a],
        module: { photo: () => ({ ...a, still }) },
      },
    ]);
    const streetLevel = useStreetLevelStore(pinia);
    const docked = useDockedStore(pinia);
    const publish = (state = {}) =>
      streetLevel.publish({
        enabled: true,
        viewer: { open: true, photo: { id }, renderMode: 'letterbox' },
        ...state,
      });
    cards.select(identity, { follow: false });
    docked.dock({
      key: cards.card.key,
      kind: 'street',
      title: a.name,
      identity,
    });
    const sourceCard = cards.card;
    const dock = docked.view;
    const alert = () => $('.docked-view__frame [role="alert"]:not([hidden])');
    publish({ dockPhotoLoading: true, dockPhotoRestoring: true });
    await nextTick();
    assert.equal($('.docked-view__frame').getAttribute('aria-busy'), 'true');
    assert.equal(
      $('.docked-view__status').textContent,
      'Still restoring the photo',
    );
    assert.ok(!alert());

    publish({ dockPhotoUnavailable: true, dockPhotoNotice: 'failed' });
    await nextTick();
    const frame = $('.docked-view__frame');
    assert.equal(frame.hasAttribute('aria-busy'), false);
    assert.equal($('.docked-view__loading'), null);
    if (still) {
      const image = frame.querySelector('img');
      assert.equal(
        image.getAttribute('src'),
        still,
        'the original still is tried',
      );
      assert.ok(!alert(), 'a retained still can serve as the fallback');
      assert.equal(
        $('.docked-view__notice').textContent,
        'Could not load that photo',
      );
      image.dispatchEvent(new Event('error'));
      await nextTick();
      assert.equal(Boolean(frame.querySelector('img')), false);
    }

    assert.equal(alert()?.textContent, 'Image could not be opened');
    assert.equal(frame.querySelectorAll('[role="alert"]').length, 1);
    assert.equal(
      $('.docked-view__status').textContent,
      '',
      'no duplicate live status',
    );
    assert.equal(docked.view, dock);
    assert.equal(cards.card, sourceCard);
    assert.deepEqual(flown, []);

    publish({ dockPhotoUnavailable: true });
    await nextTick();
    assert.equal(
      alert()?.textContent,
      'Image could not be opened',
      'the error survives the transient notice',
    );

    publish();
    await nextTick();
    assert.ok(!alert(), 'the alert clears when the original becomes available');
    assert.ok($('#sl-docked-slot'));
  });
}

test('focus on Open or Close moves to Cancel while a docked photo loads, then back to Close', async (t) => {
  const a = {
    id: 'mapillary:A',
    name: 'Congress Ave',
    lat: HERE.lat,
    lon: HERE.lon,
  };
  const { $, cards, pinia } = fixture(t, [
    { id: 'street-level', name: 'Street Level', enabled: true, records: [a] },
  ]);
  const streetLevel = useStreetLevelStore(pinia);
  const docked = useDockedStore(pinia);
  const publish = (loading) =>
    streetLevel.publish({
      enabled: true,
      dockPhotoLoading: loading,
      viewer: { open: true, photo: { id: a.id }, renderMode: 'letterbox' },
    });
  cards.select({ layerId: 'street-level', id: a.id }, { follow: false });
  docked.dock({
    key: 'street-level:mapillary:A',
    kind: 'street',
    title: a.name,
    identity: { layerId: 'street-level', id: a.id },
  });
  publish(false);
  await nextTick();
  const [open, close] = document.querySelectorAll('.docked-view__head button');
  open.focus();
  publish(true);
  await nextTick();
  await nextTick();
  assert.ok(
    document.activeElement === $('.docked-view__cancel-photo'),
    'Open was disabled: Cancel takes focus',
  );
  publish(false);
  await nextTick();
  await nextTick();
  assert.ok(document.activeElement === close, 'Cancel went: Close takes focus');
  close.focus();
  publish(true);
  await nextTick();
  await nextTick();
  assert.ok(document.activeElement === $('.docked-view__cancel-photo'));
  // Focus elsewhere is left where it is.
  const elsewhere = document.body.appendChild(document.createElement('button'));
  t.after(() => elsewhere.remove());
  elsewhere.focus();
  publish(false);
  await nextTick();
  await nextTick();
  assert.ok(document.activeElement === elsewhere);
});

test('while the docked photo restores, Cancel goes, the dock says so, and focus waits on the frame', async (t) => {
  const a = {
    id: 'mapillary:A',
    name: 'Congress Ave',
    lat: HERE.lat,
    lon: HERE.lon,
  };
  const { $, cards, pinia } = fixture(t, [
    { id: 'street-level', name: 'Street Level', enabled: true, records: [a] },
  ]);
  const streetLevel = useStreetLevelStore(pinia);
  const docked = useDockedStore(pinia);
  const publish = (state = {}) =>
    streetLevel.publish({
      enabled: true,
      dockPhotoLoading: false,
      dockPhotoRestoring: false,
      viewer: { open: true, photo: { id: a.id }, renderMode: 'letterbox' },
      ...state,
    });
  cards.select({ layerId: 'street-level', id: a.id }, { follow: false });
  docked.dock({
    key: 'street-level:mapillary:A',
    kind: 'street',
    title: a.name,
    identity: { layerId: 'street-level', id: a.id },
  });
  publish();
  await nextTick();
  const [, close] = document.querySelectorAll('.docked-view__head button');
  const frame = $('.docked-view__frame');
  const slot = $('#sl-docked-slot');
  const step = slot.appendChild(document.createElement('button'));
  step.focus();
  assert.equal(slot.hasAttribute('inert'), false);
  publish({ dockPhotoLoading: true });
  await nextTick();
  await nextTick();
  assert.equal(slot.hasAttribute('inert'), true);
  assert.ok(document.activeElement === $('.docked-view__cancel-photo'));
  $('.docked-view__cancel-photo').focus();
  publish({ dockPhotoLoading: true, dockPhotoRestoring: true });
  await nextTick();
  await nextTick();
  assert.ok(!$('.docked-view__cancel-photo'), 'nothing left to cancel');
  assert.equal(
    $('.docked-view__status').textContent,
    'Still restoring the photo',
  );
  assert.match(
    $('.docked-view__loading').textContent,
    /Still restoring the photo/,
  );
  assert.equal(close.disabled, true);
  assert.equal(frame.getAttribute('aria-busy'), 'true');
  assert.ok(
    document.activeElement === frame,
    'focus is not stranded on a removed button',
  );
  publish();
  await nextTick();
  await nextTick();
  assert.ok(document.activeElement === close, 'restored: Close takes focus');
  assert.equal(slot.hasAttribute('inert'), false);
  assert.equal(frame.hasAttribute('tabindex'), false);
  // Focus on Close as a restore begins also waits on the frame.
  publish({ dockPhotoLoading: true, dockPhotoRestoring: true });
  await nextTick();
  await nextTick();
  assert.ok(document.activeElement === frame);
});

test('Fly to held by Tracking or Cockpit says so on the card for a few seconds', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [
        { id: 'q1', usgsId: 'q1', magnitude: 4.2, lat: 30.2, lon: -97.6 },
      ],
    },
  ]);
  cards.select({ layerId: 'earthquakes', id: 'q1' }, { fly: false });
  await nextTick();
  const note = () => $('#entity-card .entity-card__fly-note');
  const flyButton = () =>
    [
      ...document.querySelectorAll(
        '#entity-card .entity-card__action-row button',
      ),
    ].find((button) => /Fly to/.test(button.textContent));
  assert.equal(note().getAttribute('role'), 'status');
  assert.equal(note().textContent, '');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answer = 'tracking-holds-view';
  cards.flyTo = () => answer;
  flyButton().click();
  await nextTick();
  assert.equal(note().textContent, 'Tracking holds the view');
  answer = 'cockpit-active';
  flyButton().click();
  await nextTick();
  assert.equal(note().textContent, 'Cockpit is active');
  t.mock.timers.tick(4000);
  await nextTick();
  assert.equal(note().textContent, '', 'it goes by itself');
  flyButton().click();
  await nextTick();
  answer = true;
  flyButton().click();
  await nextTick();
  assert.equal(note().textContent, '', 'a flight that goes clears it');
});

test('a focused Nearby row that drops out hands focus to the row in its place', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const flights = flightsOn([
    flight('near01', 30.28, -97.74),
    flight('near02', 30.29, -97.74),
    flight('near03', 30.3, -97.74),
  ]);
  const { $, cards } = fixture(t, [flights]);
  cards.setView(localView());
  await settleInspectorIndex();
  const first = '.view-context .nearby-lists [data-row-key="flights:near01"]';
  const row = $(first);
  assert.ok(row, 'the nearest row shows');
  row.focus();
  assert.equal(document.activeElement?.dataset.rowKey, 'flights:near01');
  flights.records = flights.records.slice(1);
  flights.stats = {
    ...flights.stats,
    count: flights.records.length,
    lastUpdate: flights.stats.lastUpdate + 1,
  };
  t.mock.timers.tick(4000);
  await settleInspectorIndex();
  await nextTick();
  assert.equal(Boolean($(first)), false, 'the row went');
  assert.equal(
    document.activeElement?.dataset.rowKey,
    'flights:near02',
    'focus moved to the row now first',
  );
});

test('a visible flight remains in the In view list as the camera moves closer', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([flight('visible01', 35, -95), flight('outside01', 45, -80)]),
  ]);
  const previousRadius = contextRadiusKm.value;
  t.after(() => setContextRadiusKm(previousRadius));
  setContextRadiusKm(250);
  const rect = { west: -100, east: -90, south: 28, north: 38 };
  cards.setView({ center: HERE, rect, heightM: 2_000_000 });
  await settleInspectorIndex();
  const visible = () => $('.layer-card .nearby-lists');
  assert.equal(
    $(':is(.view-context__tile, .layer-card)[data-layer="flights"] strong')
      .textContent,
    '1',
  );
  assert.match(visible().textContent, /VISIBLE01/);
  assert.doesNotMatch(visible().textContent, /OUTSIDE01/);
  cards.setView({ center: { lat: 35, lon: -95 }, rect, heightM: 2_000_000 });
  await settleInspectorIndex();
  assert.ok(visible(), 'the same viewport scope applies close to the flight');
  assert.match(visible().textContent, /VISIBLE01/);
});

test('the city view separates overhead aircraft from ground rows without duplicates', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([
      {
        ...flight('high01', HERE.lat, HERE.lon),
        onGround: false,
        altitudeM: 9000,
      },
      { ...flight('edge01', HERE.lat + 0.5, HERE.lon), onGround: true },
    ]),
    {
      id: 'ais-live-vessels',
      name: 'Live Vessels',
      enabled: true,
      records: [
        { id: 'b1', mmsi: 'b1', name: 'HERE BOAT', ...HERE },
        {
          id: 'b2',
          mmsi: 'b2',
          name: 'EDGE BOAT',
          lat: HERE.lat + 0.5,
          lon: HERE.lon,
        },
      ],
    },
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [
        { id: 'q1', title: 'Here quake', ...HERE },
        { id: 'q2', title: 'Edge quake', lat: HERE.lat + 0.5, lon: HERE.lon },
      ],
    },
  ]);
  // The parked flight and the ground layers use the footprint. The
  // airborne flight is counted separately even with the card radius set low.
  setContextRadiusKm(25);
  cards.setView({ ...localView(), heightM: 60_000 });
  await settleInspectorIndex();
  for (const id of ['ais-live-vessels', 'earthquakes']) {
    const tile = $(`:is(.view-context__tile, .layer-card)[data-layer="${id}"]`);
    assert.match(tile.getAttribute('aria-label'), /In view · 2$/, id);
  }
  await openLayerCards();
  const flightsCard = $('.layer-card[data-layer="flights"]');
  assert.match(
    flightsCard.getAttribute('aria-label'),
    /In view · Overhead within 250 km · 2$/,
  );
  const row = (id) =>
    flightsCard.querySelectorAll(`[data-row-key="flights:${id}"]`);
  assert.equal(row('high01').length, 1);
  assert.equal(row('edge01').length, 1);
  assert.match(
    row('high01')[0].closest('.nearby-lists').getAttribute('aria-label'),
    /Overhead within/,
  );
  assert.doesNotMatch(
    row('edge01')[0].closest('.nearby-lists').getAttribute('aria-label'),
    /Overhead/,
  );
  assert.equal($('.view-context__radius-label').textContent, 'Overhead range');
});

test('the selected card draws one radius ring and updates it only for a changed centre or range', async (t) => {
  const draw = fakeDrawPort();
  const first = flight('ring01', 30, 179);
  const second = flight('ring02', 31, 170);
  const beforeVisible = contextRadiusVisible.value;
  const key = 'gev.contextRadiusVisible';
  const saved = localStorage.getItem(key);
  t.after(() => {
    contextRadiusVisible.value = beforeVisible;
    if (saved == null) localStorage.removeItem(key);
    else localStorage.setItem(key, saved);
  });
  const { $, cards, close } = fixture(t, [flightsOn([first, second])], {
    useInspector: true,
    draw,
  });
  contextRadiusVisible.value = true;
  setContextRadiusKm(250);
  cards.select(
    { layerId: 'flights', id: first.id },
    { fly: false, follow: false },
  );
  await nextTick();

  const set = () => draw.set('context-radius-ring');
  const ring = set();
  assert.equal(ring.spec.pickable, false);
  assert.equal(ring.items.size, 1);
  assert.equal(ring.items.get('radius').style.kind, 'dash');
  assert.equal(ring.items.get('radius').style.color, '#ffb020');
  const radiusAt = (centre) =>
    greatCircleKm(centre, toLonLatH(ring.items.get('radius').positions[24]));
  assert.ok(Math.abs(radiusAt(first) - 250) < 0.01);
  const positions = ring.items.get('radius').positions;
  assert.deepEqual(
    positions[0],
    positions.at(-1),
    'closed even across the dateline',
  );
  cards.refresh();
  await nextTick();
  assert.equal(ring.writes, 1, 'stationary refreshes do not request a redraw');

  first.lon = 178;
  setContextRadiusKm(500);
  cards.refresh();
  await nextTick();
  assert.equal(set(), ring, 'moving and resizing reuse the one ring');
  assert.equal(ring.writes, 2);
  assert.ok(Math.abs(radiusAt(first) - 500) < 0.01);

  const toggle = () => $('[aria-label="Show range on map"]');
  toggle().click();
  await nextTick();
  assert.equal(set(), undefined);
  assert.equal(localStorage.getItem(key), 'false');
  toggle().click();
  await nextTick();
  assert.equal(set().items.size, 1);
  // Collapsing Context keeps the ring on the item without redrawing it.
  const parked = set().writes;
  close();
  await nextTick();
  assert.equal(set().items.size, 1, 'kept while Context is collapsed');
  cards.refresh();
  await nextTick();
  assert.equal(set().writes, parked, 'a parked item is not redrawn');
  assert.equal(set()?.items.size, 1, "the first item's ring is still drawn");
  // A new pick while collapsed: nothing has drawn its ring, so the old one goes.
  cards.select(
    { layerId: 'flights', id: second.id },
    { fly: false, follow: false, reveal: false },
  );
  await nextTick();
  assert.equal(set(), undefined, 'the old item keeps no ring');
  cards.clear();
  await nextTick();
  assert.equal(set(), undefined);
});

test('entering the Cockpit with Context collapsed takes the ring away', async (t) => {
  const draw = fakeDrawPort();
  const first = flight('ring01', 30, 179);
  const { cards, close, pinia } = fixture(t, [flightsOn([first])], {
    useInspector: true,
    draw,
  });
  contextRadiusVisible.value = true;
  cards.select(
    { layerId: 'flights', id: first.id },
    { fly: false, follow: false },
  );
  await nextTick();
  close();
  await nextTick();
  assert.equal(draw.set('context-radius-ring')?.items.size, 1);
  const cockpit = useCockpitStore(pinia);
  cockpit.publishPresence({ active: true });
  await nextTick();
  assert.equal(draw.set('context-radius-ring'), undefined);
  cockpit.publishPresence({ active: false });
});

test('unselected layers share In view scope and selecting a card keeps Nearby local', async (t) => {
  const { $, cards, clickGround } = fixture(
    t,
    [
      flightsOn([flight('visible01', 35, -95)]),
      {
        id: 'earthquakes',
        name: 'Earthquakes',
        enabled: true,
        records: [{ id: 'q1', title: 'Local quake', ...HERE }],
      },
    ],
    { useInspector: true },
  );
  cards.setView({
    center: HERE,
    heightM: 2_000_000,
    rect: { west: -100, east: -90, south: 28, north: 38 },
  });
  await settleInspectorIndex();
  assert.ok($('.layer-card .nearby-lists [data-row-layer="earthquakes"]'));
  assert.ok($('.layer-card .nearby-lists [data-row-layer="flights"]'));
  cards.select({ layerId: 'earthquakes', id: 'q1' }, { fly: false });
  await nextTick();
  assert.ok($('.entity-card__head'));
  assert.equal(
    $(
      '.entity-card .spot-conditions > .nearby-lists [data-row-layer="flights"]',
    ),
    null,
    'not listed as within the radius',
  );
  // None within the radius: the head counts the nearest listed past its divider.
  const flightsNear = $('.entity-card [data-spatial-layer="flights"]');
  assert.match(flightsNear.textContent, /None nearby/);
  assert.equal(flightsNear.querySelector('strong').textContent, '1');
  assert.equal(
    flightsNear.querySelector('.layer-card__divider').textContent,
    'Beyond 250 km',
  );
  // The bridge clears the card when a clean click lands on open ground.
  clickGround();
  await nextTick();
  assert.ok($('.layer-card .nearby-lists [data-row-layer="earthquakes"]'));
});

test('a selected card answers Flights from the item: the nearest past the radius, with distance, then why there are none', async (t) => {
  const row = flightsOn([flight('far01', HERE.lat + 1, HERE.lon)]);
  const { $, cards, notifyLayers } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [{ id: 'q1', title: 'Local quake', ...HERE }],
    },
    row,
  ]);
  setContextRadiusKm(25);
  cards.setView(localView());
  cards.select({ layerId: 'earthquakes', id: 'q1' }, { fly: false });
  await settleInspectorIndex();
  const block = () => $('#entity-card [data-spatial-layer="flights"]');
  // Nothing within the radius: the head counts the nearest listed past it.
  assert.equal(block().querySelector('strong').textContent, '1');
  assert.match(block().textContent, /None nearby/);
  assert.ok(block().querySelector('.layer-card__divider'));
  assert.match(
    block().querySelector('[data-row-key="flights:far01"] .nearby-lists__meta')
      .textContent,
    /^111 km/,
  );

  const next = async (stats, records = []) => {
    row.records = records;
    row.stats = stats;
    notifyLayers();
    await settleInspectorIndex();
  };
  await next({ count: 0, lastUpdate: Date.now() + 1 });
  assert.match(block().textContent, /Live Flights · No nearby aircraft/);
  await next({ count: 0, loading: true });
  assert.match(block().textContent, /Live Flights · Loading/);
  await next({ count: 0 });
  assert.match(
    block().textContent,
    /Live Flights · Loading/,
    'before the first update',
  );
  await next({ count: 0, status: 'unavailable' });
  assert.match(block().textContent, /Live Flights · Unavailable/);
  await next({ count: 1, lastUpdate: Date.now() + 2 }, [
    flight('near01', HERE.lat + 0.05, HERE.lon),
  ]);
  // An aircraft within the radius: its card counts it and lists it.
  assert.equal(block().querySelector('strong').textContent, '1');
  assert.ok(block().querySelector('[data-row-key="flights:near01"]'));
});

test('moving the Gulf viewport updates earthquake and vessel rows beyond the radius', async (t) => {
  const point = { lat: 28, lon: -95.72 };
  const previousRadius = contextRadiusKm.value;
  t.after(() => setContextRadiusKm(previousRadius));
  setContextRadiusKm(250);
  const { $, cards } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [{ ...point, id: 'gulf-quake', magnitude: 4.4 }],
    },
    {
      id: 'ais-live-vessels',
      name: 'Live Vessels',
      enabled: true,
      records: [
        { ...point, id: 'boat01', mmsi: 'boat01', name: 'Gulf vessel' },
      ],
    },
  ]);
  const center = { lat: 24.84, lon: -95.72 };
  const rect = { west: -100, east: -90, south: 20, north: 30 };
  cards.setView({ center, rect, heightM: 1_000_000 });
  await settleInspectorIndex();
  for (const layer of ['earthquakes', 'ais-live-vessels']) {
    assert.equal(
      $(`:is(.view-context__tile, .layer-card)[data-layer="${layer}"] strong`)
        .textContent,
      '1',
    );
    assert.ok($(`.layer-card .nearby-lists [data-row-layer="${layer}"]`));
  }
  cards.setView({ center, rect: { ...rect, north: 26 }, heightM: 500_000 });
  await settleInspectorIndex();
  // Out of view: 0 in view, and the quake listed past the divider.
  const quake = $(
    ':is(.view-context__tile, .layer-card)[data-layer="earthquakes"]',
  );
  assert.equal(quake.querySelector('strong').textContent, '1');
  assert.match(quake.getAttribute('aria-label'), /None in view · 1/);
  assert.ok(quake.querySelector('.layer-card__divider'));
  assert.ok($('.nearby-lists [data-row-layer="earthquakes"]'));
  const vessels = $(
    ':is(.view-context__tile, .layer-card)[data-layer="ais-live-vessels"]',
  );
  assert.equal(vessels.querySelector('strong').textContent, '0');
  assert.match(vessels.getAttribute('aria-label'), /None in view/);
  assert.equal($('.nearby-lists [data-row-layer="ais-live-vessels"]'), null);
});

test('sending an attached public event reads its revised display title only while selected', async (t) => {
  const events = {
    id: 'earthquakes',
    name: 'Earthquakes',
    enabled: true,
    records: [{ id: 'event-a', place: 'Example Park', ...HERE }],
  };
  const { cards, pinia } = fixture(t, [events], { useInspector: true });
  const voice = useVoiceStore(pinia);
  let attachment;
  voice.connect({
    emit(event, detail) {
      if (event === 'chat-item') attachment = detail;
    },
  });
  t.after(() => voice.connect(null));
  cards.select({ layerId: 'earthquakes', id: 'event-a' }, { fly: false });
  cards.ask();
  assert.equal(attachment.name, 'Example Park');
  events.records = [{ ...events.records[0], place: 'Example Park Meadow' }];
  assert.equal(attachment.resolveLocation().name, 'Example Park Meadow');
  events.records = [{ ...events.records[0], place: 'event-a' }];
  assert.equal(attachment.resolveLocation().name, undefined);
  cards.clear();
  assert.equal(attachment.resolveLocation(), null);
});

test('the globe shows the loaded flight count while the regional fallback is active', async (t) => {
  const flights = flightsOn(
    [
      flight('regional01', HERE.lat, HERE.lon),
      flight('regional02', HERE.lat, HERE.lon + 0.01),
    ],
    {
      source: 'adsb.lol',
      coverage: '250nm regional fallback',
    },
  );
  const { $, cards, pinia, notifyLayers } = fixture(t, [flights]);
  const counts = useLayerCountsStore(pinia);
  counts.publish({ ...counts.state, counts: { flights: { count: 5897 } } });
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();

  const card = () => $('.layer-card[data-layer="flights"]');
  assert.equal(card().querySelector('strong').textContent, '2');
  assert.match(card().getAttribute('aria-label'), /Loaded.*2/);
  assert.doesNotMatch(card().textContent, /5,897/);

  flights.stats = {
    ...flights.stats,
    source: 'OpenSky Network',
    coverage: 'worldwide upstream snapshot',
  };
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(card().querySelector('strong').textContent, '5,897');
  assert.match(card().getAttribute('aria-label'), /Total.*5,897/);
});

test('the globe counts all loaded flights and samples visible aircraft', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([
      flight('visible01', HERE.lat, HERE.lon),
      flight('offscreen03', HERE.lat, HERE.lon + 15),
      flight('hidden02', -HERE.lat, HERE.lon + 180),
    ]),
  ]);
  cards.setView({ center: HERE, heightM: 20_000_000, rect: localView().rect });
  await settleInspectorIndex();
  const block = $('.view-context__block[data-layer="flights"]');
  assert.equal(
    [...document.querySelectorAll('.view-context__label')].at(-1).textContent,
    'Layers',
  );
  assert.equal($('.view-context').getAttribute('aria-label'), 'Globe view');
  assert.equal(block.querySelector('strong').textContent, '3');
  assert.match(block.getAttribute('aria-label'), /Loaded/);
  assert.match(block.textContent, /VISIBLE01/);
  assert.doesNotMatch(block.textContent, /HIDDEN02|OFFSCREEN03/);
});

test('an unmeasured local viewport does not show worldwide flight counts', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([
      flight('visible01', HERE.lat, HERE.lon),
      flight('hidden02', -HERE.lat, HERE.lon + 180),
    ]),
  ]);
  const view = { center: HERE, heightM: 40_000, rect: WHOLE_GLOBE };
  const tile = () =>
    $(':is(.view-context__tile, .layer-card)[data-layer="flights"] strong');
  cards.setView(view);
  await settleInspectorIndex();
  assert.equal(
    tile().textContent,
    '1',
    'whole-world bounds retain the horizon',
  );
  cards.setView({ ...view, groundFootprint: false });
  await settleInspectorIndex();
  assert.equal(
    tile().textContent,
    '0',
    'a sky-only view has no ground in view',
  );
  assert.equal($('.nearby-lists [data-row-layer="flights"]'), null);
  cards.setView({ ...view, rect: localView().rect });
  await settleInspectorIndex();
  assert.equal(tile().textContent, '1');
});

test('with Space Missions on, a nearby launch adds no radius Rocket Launches group', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'satellites',
      name: 'Satellites',
      enabled: true,
      records: [{ noradId: '1', name: 'Overhead satellite', ...HERE }],
    },
    {
      id: 'rocket-launches',
      name: 'Rocket Launches',
      enabled: true,
      records: [{ id: 'launch', name: 'Local launch', ...HERE }],
    },
  ]);
  const missions = useSpaceMissionsStore(pinia);
  missions.setEnabled(true);
  missions.publish({ roster: { entries: [{}] }, mission: null });
  cards.setView(localView());
  await settleInspectorIndex();
  assert.equal($('.nearby-missions h4 strong').textContent, '1');
  assert.match(
    $('[data-row-layer="satellites"]').textContent,
    /Overhead satellite/,
  );
  assert.ok(!$('[data-row-layer="rocket-launches"]'));
  assert.ok(
    !$(':is(.view-context__tile, .layer-card)[data-layer="rocket-launches"]'),
  );
});

test('the shared overhead range measures the actual footprint and globe ignores it', async (t) => {
  const flights = flightsOn([
    { ...flight('shared', HERE.lat, HERE.lon), onGround: false },
  ]);
  flights.enabled = false;
  const earthquakes = {
    id: 'earthquakes',
    name: 'Earthquakes',
    enabled: false,
    records: [{ id: 'quake', lat: HERE.lat - 0.25, lon: HERE.lon }],
  };
  const satellites = [
    {
      noradId: '1',
      name: 'Near satellite',
      lat: HERE.lat - 0.5,
      lon: HERE.lon,
    },
    {
      noradId: '2',
      name: 'Far satellite',
      lat: HERE.lat + 3,
      lon: HERE.lon,
    },
  ];
  const overheadRecords = t.mock.fn(() => satellites);
  const viewRecords = t.mock.fn(() => satellites);
  const { $, cards, notifyLayers } = fixture(t, [
    flights,
    earthquakes,
    {
      id: 'satellites',
      name: 'Satellites',
      enabled: true,
      stats: { count: satellites.length, lastUpdate: Date.now() },
      module: {
        getAnalystRecords: overheadRecords,
        getViewRecords: viewRecords,
      },
    },
  ]);
  setContextRadiusKm(100);
  setOverheadRangeKm(250);
  const rect = {
    west: -99,
    east: -96,
    south: HERE.lat - 0.1,
    north: HERE.lat + 4,
  };
  const rows = () => document.querySelectorAll('[data-row-layer="satellites"]');
  cards.setView({ center: HERE, rect, heightM: 40_000 });
  await settleInspectorIndex();
  const radius = () => $('.view-context__radius-label');
  assert.ok(
    overheadRecords.mock.callCount() > 0,
    'browsing reads the overhead catalog',
  );
  assert.equal(
    viewRecords.mock.callCount(),
    0,
    'browsing skips the viewport reader',
  );
  assert.equal(radius().textContent, 'Overhead range');
  assert.match(
    $(
      ':is(.view-context__tile, .layer-card)[data-layer="satellites"]',
    ).getAttribute('aria-label'),
    /Overhead within 250 km · 2$/,
  );
  // The point far from the centre is inside the footprint and leads the list.
  assert.equal(rows().length, 2);
  assert.match(rows()[0].textContent, /Far satellite/i);
  assert.equal(
    $('.layer-card[data-layer="satellites"] .layer-card__divider'),
    null,
  );
  assert.equal($('.view-context__label').textContent, 'Layer counts');
  contextSearchOpen.value = true;
  contextSearchText.value = 'Near satellite';
  await settleInspectorIndex();
  assert.equal(
    rows().length,
    0,
    'a satellite outside the viewport does not match its overhead row',
  );
  assert.ok(
    viewRecords.mock.callCount() > 0,
    'a viewport search reads drawn positions',
  );
  assert.match($('.view-context__empty').textContent, /Nothing matches/);
  contextSearchText.value = '';
  closeContextSearch();
  await nextTick();
  assert.match(rows()[0].textContent, /Far satellite/i);

  setOverheadRangeKm(500);
  await nextTick();
  assert.equal(
    document.querySelectorAll('[data-row-layer="satellites"]').length,
    2,
  );
  flights.enabled = true;
  earthquakes.enabled = true;
  notifyLayers();
  await settleInspectorIndex();
  const tile = (id) =>
    $(`:is(.view-context__tile, .layer-card)[data-layer="${id}"]`).getAttribute(
      'aria-label',
    );
  // One overhead slider covers both sky layers. Earthquakes use the view.
  assert.equal(radius().textContent, 'Overhead range');
  assert.equal($('.view-context__radius-toggle'), null);
  const slider = () => $('.view-context__radius input');
  assert.equal(slider().getAttribute('aria-valuetext'), '500 km');
  assert.match(tile('earthquakes'), /None in view · 1$/);
  // Its one aircraft is overhead: the head counts it there.
  assert.match(tile('flights'), /Overhead within 500 km · 1$/);
  await openLayerCards();
  assert.equal(
    document.querySelectorAll('[data-row-key="flights:shared"]').length,
    1,
  );
  slider().value = '0';
  slider().dispatchEvent(new window.Event('input', { bubbles: true }));
  await nextTick();
  // An item inside the footprint remains overhead at the smallest range.
  assert.match(tile('satellites'), /Overhead within \d+ km · 1$/);
  assert.equal(rows().length, 2);
  assert.ok($('.layer-card[data-layer="satellites"] .layer-card__divider'));
  assert.match(
    tile('earthquakes'),
    /None in view · 1$/,
    'the slider leaves other layers alone',
  );
  assert.match(tile('flights'), /Overhead within \d+ km · 1$/);
  setOverheadRangeKm(500);
  await nextTick();
  assert.match(tile('satellites'), /Overhead within 500 km/);
  cards.setView({ center: HERE, rect: WHOLE_GLOBE, heightM: 20_000_000 });
  await settleInspectorIndex();
  setContextRadiusKm(250);
  await nextTick();
  assert.ok(radius().closest('.view-context__radius--idle[inert]'));
  assert.equal(rows().length, 2);
  // The rows' heading says what they are, not the count's scope again.
  assert.equal(
    rows()[0].closest('.view-context__block-rows').querySelector('p')
      .textContent,
    'Nearest to the view centre',
  );
});

test('backgrounding pauses docked street playback', async (t) => {
  const priorHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
  const setHidden = (hidden) => {
    Object.defineProperty(document, 'hidden', {
      value: hidden,
      configurable: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  setHidden(false);
  t.after(() => {
    if (priorHidden) Object.defineProperty(document, 'hidden', priorHidden);
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [
        { id: 'mapillary:1', name: 'Congress Ave', lat: 30.27, lon: -97.74 },
      ],
      stats: { count: 1 },
    },
  ]);
  const streetLevel = useStreetLevelStore(pinia);
  const actions = [];
  streetLevel.act = (name) => actions.push(name);
  const docked = useDockedStore(pinia);
  cards.select(
    { layerId: 'street-level', id: 'mapillary:1' },
    { follow: false },
  );
  await nextTick();
  docked.dock({
    key: cards.card.key,
    kind: 'street',
    title: 'Congress Ave',
    identity: cards.card.identity,
  });
  await nextTick();
  assert.ok(
    $('.entity-hero--docked'),
    'the selected card hands its photo to the dock',
  );
  docked.setStowed(true);
  await nextTick();
  assert.ok(
    actions.includes('stopPlayback'),
    'the stowed sequence stops even with its own card selected',
  );
  docked.setStowed(false);
  await nextTick();
  actions.length = 0;
  setHidden(true);
  await nextTick();
  assert.ok(actions.includes('stopPlayback'), 'a hidden street sequence stops');
});

test('the card store hears layer changes from a data manager that arrives after it connects, and Radio attaches', async (t) => {
  // The app connects the store before its data manager exists.
  const pinia = createPinia();
  const cards = useEntityCardStore(pinia);
  let manager = null;
  cards.connect({ dataManager: () => manager });
  const host = document.body.appendChild(document.createElement('div'));
  let app = createApp({
    setup() {
      const { ui } = useRadioLayer();
      return () =>
        h('p', { id: 'radio-probe' }, ui.value?.enabled ? 'on' : 'off');
    },
  }).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
    cards.connect(null);
    // The hook is kept for the whole run, and it closes over the app; pinia
    // holds it in `_a` and its devtools plugin in __VUE_DEVTOOLS_PLUGINS__.
    // `_a` is private, set again by the next `createApp(...).use(pinia)`.
    app = null;
    pinia._a = null;
    globalThis.__VUE_DEVTOOLS_PLUGINS__?.splice(0);
  });
  assert.equal(document.querySelector('#radio-probe').textContent, 'off');
  const listeners = new Set();
  const radio = {
    id: 'radio',
    name: 'Radio',
    enabled: true,
    module: { subscribe: (fn) => (fn({ enabled: true }), () => {}) },
  };
  manager = {
    layers: new Map([['radio', radio]]),
    isEnabled: () => true,
    getAll: () => [radio],
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  // Context reads the layers on its own tick; that read starts the listening.
  cards.allLayers();
  await Promise.resolve();
  await nextTick();
  assert.equal(listeners.size, 1, 'listening once the manager is there');
  assert.equal(
    document.querySelector('#radio-probe').textContent,
    'on',
    'Radio attaches without a layer change',
  );
  const before = cards.layerRevision;
  listeners.forEach((listener) =>
    listener({
      type: 'visibility',
      layerId: 'news',
      enabled: true,
      origin: 'user',
    }),
  );
  assert.ok(cards.layerRevision > before, 'a layer change is heard');
  assert.equal(cards.lastDirectOn?.layerId, 'news');
  cards.allLayers();
  assert.equal(listeners.size, 1, 'listened to once');
});

test('aircraft and satellite cards use bundled flags with a named fallback', async (t) => {
  // An earlier test's vessel card may have started the load.
  _resetOwnerFlagsForTest();
  const { $, cards } = fixture(t, [
    flightsOn([
      flight('a00001', 30, -97),
      { ...flight('f00001', 31, -97), originCountry: 'Jersey' },
    ]),
    {
      id: 'satellites',
      enabled: true,
      records: [{ ...HERE, noradId: '42', name: 'Example' }],
      module: {
        describeSatellite: () => ({ owner: 'France', ownerCountryCode: 'FR' }),
      },
    },
  ]);
  const pick = async (layerId, id) => {
    cards.select({ layerId, id }, { follow: false });
    await nextTick();
  };
  const registration = () => $('.entity-card__subtitle [role="img"]');
  await pick('flights', 'f00001');
  assert.equal(registration()?.textContent, 'JE');
  assert.equal(registration().getAttribute('aria-label'), 'Jersey');
  const failedSheet = {};
  preloadOwnerFlags({ createImage: () => failedSheet });
  await pick('flights', 'a00001');
  failedSheet.onerror();
  await turn();
  assert.equal(registration()?.textContent, 'US');
  assert.equal(registration().getAttribute('aria-label'), 'United States');
  const sheet = {};
  preloadOwnerFlags({ createImage: () => sheet });
  await pick('satellites', '42');
  sheet.onload();
  await turn();
  contextSearchOpen.value = true;
  contextSearchText.value = 'France';
  await nextTick();
  const owner = $('.entity-card__more[open] dd');
  assert.equal(owner?.textContent, 'France');
  assert.equal(
    owner.querySelector('[aria-hidden="true"]')?.style.backgroundPosition,
    ownerFlagStyle('FR').backgroundPosition,
  );
  contextSearchText.value = '🇫🇷';
  await nextTick();
  assert.equal($('.entity-card__more[open] dd')?.textContent, 'France');
  await pick('flights', 'a00001');
  assert.equal(
    registration()?.style.backgroundPosition,
    ownerFlagStyle('US').backgroundPosition,
  );
  assert.equal(registration().getAttribute('aria-label'), 'United States');
});

test('a sky-only viewport search reports no matches and retains a real feed outage', async (t) => {
  const flights = flightsOn([flight('near01', HERE.lat, HERE.lon)]);
  const { $, cards, notifyLayers } = fixture(t, [flights]);
  cards.setView({ ...localView(), groundFootprint: false });
  await settleInspectorIndex();
  assert.equal($(NEAREST), null, 'a sky-only view has no ground in view');
  contextSearchOpen.value = true;
  contextSearchText.value = 'near01';
  await nextTick();
  const status = () => $('.view-context__empty[role="status"]').textContent;
  assert.equal(status(), '0 results');
  flights.stats = { count: 0, status: 'unavailable', error: 'offline' };
  notifyLayers();
  await nextTick();
  assert.match(status(), /Unavailable layers: .*Flights/);
});

test('globe search names a layer whose feed is unavailable with no records', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'satellites',
      name: 'Satellites',
      enabled: true,
      records: [],
      stats: {
        count: 0,
        status: 'unavailable',
        error: 'CelesTrak unreachable',
        lastUpdate: null,
      },
    },
    {
      id: 'local-dams',
      name: 'Dams',
      enabled: true,
      stats: { count: 1 },
      records: [{ id: 'dam', name: 'Test dam', ...HERE }],
    },
  ]);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await nextTick();
  const status = () =>
    $('.view-context__blocks [role="status"]')?.textContent.trim();
  contextSearchOpen.value = true;
  contextSearchText.value = 'ISS';
  await nextTick();
  assert.match(status() ?? '', /Unavailable layers: .*Satellites/);
  contextSearchText.value = 'est dam';
  await nextTick();
  assert.match(status() ?? '', /Unavailable layers: .*Satellites/);
});

test('the passive Data Layers pointer is absent when layers are on without suggestions', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'local-datacenters',
      name: 'Data Centers',
      enabled: true,
      stats: { count: 1, lastUpdate: Date.now() },
      records: [{ id: 'dc', name: 'DC one', ...HERE }],
    },
  ]);
  for (const heightM of [120_000, 20_000_000]) {
    cards.setView({ center: HERE, heightM });
    await nextTick();
    assert.equal($('.view-context__pointer'), null, `at ${heightM} m`);
  }
});

test('a quake layer reads In view with nothing selected and only around the selected quake', async (t) => {
  const records = [
    { id: 'visible', title: 'Visible quake', ...HERE, magnitude: 2 },
    {
      id: 'outer',
      title: 'Outer quake',
      lat: HERE.lat,
      lon: HERE.lon + 1.5,
      magnitude: 4,
    },
    {
      id: 'anchor',
      title: 'Anchor quake',
      lat: HERE.lat,
      lon: HERE.lon + 8,
      magnitude: 3,
    },
    {
      id: 'adjacent',
      title: 'Adjacent quake',
      lat: HERE.lat,
      lon: HERE.lon + 8.4,
      magnitude: 3,
    },
  ];
  const { $, cards } = fixture(t, [
    { id: 'earthquakes', name: 'Earthquakes', enabled: true, records },
  ]);
  setContextRadiusKm(250);
  const view = { ...localView(), heightM: 200000 };
  cards.setView(view);
  await settleInspectorIndex();
  const tile = () =>
    $(':is(.view-context__tile, .layer-card)[data-layer="earthquakes"]');
  assert.match(tile().getAttribute('aria-label'), /In view · 1/);

  cards.select({ layerId: 'earthquakes', id: 'anchor' }, { fly: false });
  await settleInspectorIndex();
  const selected = () => $('[data-spatial-layer="earthquakes"]');
  assert.match(selected().textContent, /Within 250 km of Anchor quake/);
  assert.ok(selected().querySelector('[data-row-key="earthquakes:adjacent"]'));
  assert.equal(
    selected().querySelector('[data-row-key="earthquakes:anchor"]'),
    null,
  );
  setContextRadiusKm(25);
  await settleInspectorIndex();
  // None within 25 km: the head counts the adjacent quake past the divider.
  assert.match(selected().textContent, /None nearby/);
  assert.equal(selected().querySelector('strong').textContent, '1');
  assert.ok(selected().querySelector('[data-row-key="earthquakes:adjacent"]'));
  assert.equal(
    selected().querySelector('[data-row-key="earthquakes:visible"]'),
    null,
    'never the view-centred quake',
  );
  cards.setView(localView({ lat: 0, lon: 0 }));
  await settleInspectorIndex();
  // The view moving away leaves the card's list measured from the quake.
  assert.match(selected().textContent, /None nearby/);
  assert.ok(selected().querySelector('[data-row-key="earthquakes:adjacent"]'));
});

test('a scoped quake layer separates a real empty result, loading and failed reads', async (t) => {
  const layer = {
    id: 'earthquakes',
    name: 'Earthquakes',
    enabled: true,
    stats: { recordsRevision: 1 },
    records: [],
  };
  const { $, cards, notifyLayers } = fixture(t, [layer]);
  cards.setView(localView());
  await settleInspectorIndex();
  const tile = () =>
    $(':is(.view-context__tile, .layer-card)[data-layer="earthquakes"]');
  assert.match(tile().getAttribute('aria-label'), /None in view · 0/);
  layer.stats = { loading: true, recordsRevision: 2 };
  notifyLayers();
  await settleInspectorIndex();
  assert.doesNotMatch(tile().getAttribute('aria-label'), /None in view| · 0/);
  layer.stats = { status: 'unavailable', recordsRevision: 3 };
  notifyLayers();
  await settleInspectorIndex();
  assert.match(tile().getAttribute('aria-label'), /Unavailable/);
  cards.select(placeIdentity({ ...HERE, name: 'Austin', from: 'spot' }), {
    fly: false,
  });
  await settleInspectorIndex();
  const selected = () => $('[data-spatial-layer="earthquakes"]');
  assert.match(selected().textContent, /Unavailable/);
  layer.stats = { count: 0, recordsRevision: 4 };
  notifyLayers();
  await settleInspectorIndex();
  assert.match(selected().textContent, /None nearby/);
});

test('an inline Austin camera owns the single nearby flight count', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [{ id: 'austin', name: 'Austin camera', ...HERE }],
    },
    flightsOn([flight('near01', HERE.lat + 0.1, HERE.lon)]),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  assert.ok($(':is(.view-context__tile, .layer-card)[data-layer="flights"]'));
  useCctvStore(pinia).publish(
    presentCctvPanel({ enabled: true, activeCameraId: 'austin' }, true),
  );
  cards.select({ layerId: 'cctv', id: 'austin' }, { fly: false });
  await settleInspectorIndex();
  assert.equal(
    Boolean($('.view-context__blocks > .layer-card[data-layer="flights"]')),
    false,
    'Inspect holds no second Flights count',
  );
  const group = $('#entity-card .layer-card[data-layer="flights"]');
  assert.ok(group);
  assert.equal(group.querySelector('strong').textContent, '1');
  assert.ok(group.querySelector('[data-row-key="flights:near01"]'));
});

test('an inline camera lists Satellites once, around the camera, under one slider', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [{ id: 'austin', name: 'Austin camera', ...HERE }],
    },
    {
      id: 'satellites',
      name: 'Satellites',
      enabled: true,
      records: [
        {
          noradId: '1',
          name: 'Near satellite',
          lat: HERE.lat + 0.1,
          lon: HERE.lon,
        },
      ],
    },
    {
      id: 'ais-live-vessels',
      name: 'Live Vessels',
      enabled: true,
      records: [
        {
          id: 'b1',
          mmsi: 'b1',
          name: 'FAR BOAT',
          lat: HERE.lat + 0.9,
          lon: HERE.lon,
        },
      ],
    },
  ]);
  setContextRadiusKm(25);
  cards.setView(localView());
  await settleInspectorIndex();
  assert.ok(
    $(':is(.view-context__tile, .layer-card)[data-layer="satellites"]'),
  );
  useCctvStore(pinia).publish(
    presentCctvPanel({ enabled: true, activeCameraId: 'austin' }, true),
  );
  cards.select({ layerId: 'cctv', id: 'austin' }, { fly: false });
  await settleInspectorIndex();
  const inspect = (id) =>
    Boolean(
      $(`.view-context__blocks > .layer-card[data-layer="${id}"]`) ||
      $(`.view-context__tile[data-layer="${id}"]`),
    );
  assert.equal(inspect('satellites'), false);
  assert.equal(
    document.querySelectorAll('[data-row-layer="satellites"]').length,
    1,
    'Satellites once',
  );
  assert.ok($('#entity-card .nearby-lists__layer[data-layer="satellites"]'));
  // The vessel is not brought back as a view-centred card in Inspect.
  assert.equal(inspect('ais-live-vessels'), false);
  assert.equal(
    document.querySelectorAll('.view-context__radius').length,
    1,
    'one slider: the card’s',
  );
  assert.ok($('#entity-card .spot-conditions__radius'));
});

test('wrecks, incident evidence and place results read In view with source-specific closest coverage', async (t) => {
  const points = [
    { id: 'first', name: 'First', ...HERE },
    { id: 'second', name: 'Second', lat: HERE.lat, lon: HERE.lon + 1.5 },
  ];
  const { $, cards } = fixture(t, [
    {
      id: 'bhote-koshi-2026',
      name: 'Bhote Koshi event',
      enabled: true,
      records: points,
    },
    {
      id: 'bhote-koshi-locator',
      name: 'Bhote Koshi locator',
      enabled: true,
      records: points,
    },
    { id: 'shipwrecks', name: 'Shipwrecks', enabled: true, records: points },
    { id: 'osm-places', name: 'OSM Places', enabled: true, records: points },
  ]);
  const view = { ...localView(), heightM: 200000 };
  cards.setView(view);
  setContextRadiusKm(250);
  await settleInspectorIndex();
  const tile = (id) =>
    $(':is(.view-context__tile, .layer-card)[data-layer="' + id + '"]');
  for (const id of [
    'shipwrecks',
    'osm-places',
    'bhote-koshi-2026',
    'bhote-koshi-locator',
  ]) {
    assert.match(tile(id).getAttribute('aria-label'), /In view · 1/);
  }
  setContextRadiusKm(25);
  cards.setView({
    ...view,
    center: { lat: HERE.lat + 3, lon: HERE.lon },
    rect: { ...view.rect, south: HERE.lat + 2, north: HERE.lat + 4 },
  });
  await settleInspectorIndex();
  // None in view: the wrecks are listed past the view's divider. A feed
  // that loads only the view has nothing past it.
  assert.match(
    tile('shipwrecks').getAttribute('aria-label'),
    /None in view · 2/,
  );
  assert.equal(
    tile('shipwrecks').querySelectorAll('[data-row-layer="shipwrecks"]').length,
    2,
  );
  assert.ok(tile('shipwrecks').querySelector('.layer-card__divider'));
  assert.match(
    tile('osm-places').getAttribute('aria-label'),
    /None in view · 0/,
  );
  assert.equal(
    Boolean(tile('osm-places').querySelector('.layer-card__divider')),
    false,
  );
});

for (const phone of [false, true]) {
  test(`an inline camera stays in reach when Radio and Missions are on (${phone ? 'phone' : 'desktop'})`, async (t) => {
    const camera = { id: 'austin', name: 'Austin camera', ...HERE };
    const { $, cards, pinia } = fixture(t, [
      { id: 'cctv', name: 'Cameras', enabled: true, records: [camera] },
      { id: 'radio', name: 'Radio', enabled: true, module: radioLayer() },
      {
        id: 'rocket-launches',
        name: 'Space Missions',
        enabled: true,
        records: [],
      },
    ]);
    if (phone)
      useDisplayStore(pinia).publishPhoneShell({
        enabled: true,
        sheet: 'context',
      });
    const missions = useSpaceMissionsStore(pinia);
    missions.setEnabled(true);
    missions.publish({ roster: { count: '0', entries: [] }, mission: null });
    cards.setView(localView());
    await settleInspectorIndex();

    const cameraList = () => $('[data-list-card="cctv"]');
    const radioList = () => $('[data-list-card="radio"]');
    const missionList = () => $('[data-list-card="space-missions"]');
    assert.ok(radioList()?.querySelector('[data-list-key="kut"]'));
    assert.ok(missionList());
    assert.ok(cameraList()?.querySelector('[data-list-key="austin"]'));

    cards.select({ layerId: 'cctv', id: camera.id }, { fly: false });
    await settleInspectorIndex();

    $('[aria-label="Search in Context"]').click();
    await nextTick();
    assert.equal(
      $('.context-search__input').placeholder,
      'Search Austin camera and nearby',
    );
    assert.ok(cameraList()?.querySelector('#entity-card'));
    assert.ok(!radioList(), 'the Radio roster is hidden during camera detail');
    assert.ok(
      !missionList(),
      'the Missions roster is hidden during camera detail',
    );
    cameraList().querySelector('button[aria-label="Close card"]').click();
    await settleInspectorIndex();

    assert.ok(cameraList()?.querySelector('[data-list-key="austin"]'));
    assert.ok(radioList()?.querySelector('[data-list-key="kut"]'));
    assert.ok(missionList());
  });
}

test('an inline camera answers Flights from the camera when none are inside its radius', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [{ id: 'austin', name: 'Austin camera', ...HERE }],
    },
    flightsOn([flight('inview', HERE.lat + 5, HERE.lon)]),
  ]);
  setContextRadiusKm(25);
  cards.setView({
    ...localView({ lat: HERE.lat + 5, lon: HERE.lon }),
    heightM: 200000,
  });
  await settleInspectorIndex();
  useCctvStore(pinia).publish(
    presentCctvPanel({ enabled: true, activeCameraId: 'austin' }, true),
  );
  cards.select({ layerId: 'cctv', id: 'austin' }, { fly: false });
  await settleInspectorIndex();
  assert.ok($('#entity-card'));
  assert.equal(
    Boolean($('.view-context__blocks > .layer-card[data-layer="flights"]')),
    false,
    'no view-centred Flights card',
  );
  // None within the radius: the head counts the nearest listed past its divider.
  const block = $('#entity-card [data-spatial-layer="flights"]');
  assert.match(block.textContent, /None nearby/);
  assert.equal(block.querySelector('strong').textContent, '1');
  const row = block.querySelector('[data-row-key="flights:inview"]');
  assert.match(
    row.querySelector('.nearby-lists__meta').textContent,
    /^55\d km$/,
  );
});

test('opening a News report reveals Lists on the phone and leaving the sheet hides its media', async (t) => {
  const { $, pinia } = fixture(t, [], { startOpen: false });
  setContextListPresence('news', { count: 1 });
  t.after(() => setContextListPresence('news', null));
  const display = useDisplayStore(pinia);
  const chrome = usePanelChromeStore(pinia);
  const calls = [];
  const token = chrome.connect({
    toggle: (id) => {
      calls.push(['toggle', id]);
      chrome.publish(token, id, { collapsed: false });
    },
    reveal: (id) => {
      calls.push(['reveal', id]);
      display.publishPhoneShell({ enabled: true, sheet: 'context' });
    },
  });
  t.after(() => chrome.detach(token));
  chrome.publish(token, 'global-context-panel', { collapsed: true });
  display.publishPhoneShell({ enabled: true, sheet: 'layers' });
  await nextTick();
  const host = $('#news-panel-body');
  assert.ok(host.hasAttribute('data-news-hidden'));
  globalThis.dispatchEvent(
    new CustomEvent('gev:context-show-view', { detail: { list: 'news' } }),
  );
  await nextTick();
  assert.deepEqual(calls, [
    ['toggle', 'global-context-panel'],
    ['reveal', 'global-context-panel'],
  ]);
  assert.equal($('#context-tab-lists').getAttribute('aria-selected'), 'true');
  assert.equal(host.hasAttribute('data-news-hidden'), false);
  display.publishPhoneShell({ enabled: true, sheet: 'layers' });
  await nextTick();
  assert.ok(host.hasAttribute('data-news-hidden'));
});

test('Draw’s request opens a folded Context; a plain Inspect request leaves it folded', async (t) => {
  const { pinia } = fixture(t, [], { startOpen: false });
  const chrome = usePanelChromeStore(pinia);
  const calls = [];
  const token = chrome.connect({
    toggle: (id) => {
      calls.push(['toggle', id]);
      chrome.publish(token, id, { collapsed: false });
    },
    reveal: (id) => calls.push(['reveal', id]),
  });
  t.after(() => chrome.detach(token));
  chrome.publish(token, 'global-context-panel', { collapsed: true });
  await nextTick();
  globalThis.dispatchEvent(
    new CustomEvent('gev:context-show-view', { detail: { inspect: true } }),
  );
  await nextTick();
  assert.deepEqual(calls, []);
  globalThis.dispatchEvent(
    new CustomEvent('gev:context-show-view', {
      detail: { inspect: true, overview: true, reveal: true, section: 'drawn' },
    }),
  );
  await nextTick();
  assert.deepEqual(calls, [
    ['toggle', 'global-context-panel'],
    ['reveal', 'global-context-panel'],
  ]);
});

for (const sourceUnavailable of [true, false]) {
  test(`a saved card offers no toggle when ${sourceUnavailable ? 'its provider is unavailable' : 'the host cannot enable its layer'}`, async (t) => {
    const layer = flightsOn([], { sourceUnavailable });
    layer.enabled = false;
    const { $, cards, pinia } = fixture(t, [layer]);
    const controls = useOmnibarStore(pinia);
    controls.connect({
      layers: () => [layer],
      ...(sourceUnavailable && {
        setLayer: () => assert.fail('unexpected enable'),
      }),
    });
    t.after(() => controls.connect(null));
    assert.ok(
      cards.open(
        { layerId: 'flights', id: 'civil1', label: 'Training flight', ...HERE },
        { fromPin: true },
      ),
    );
    await nextTick();
    assert.ok($('[data-pinned-layer-hint]'));
    // Never a toggle; an available layer is offered in Data Layers instead.
    assert.equal(Boolean($('[data-enable-pinned-layer]')), false);
    // Suggested layers are deferred: no Open either way.
    assert.equal(Boolean($('#entity-card .view-context__suggest-open')), false);
  });
}

test('a satellite card charts its own altitude and speed samples in orbital units', async (t) => {
  const { $, cards } = fixture(t, []);
  const item = {
    layerId: 'satellites',
    kind: 'satellite',
    icon: 'satellite_alt',
    key: 'synthetic-orbit-a',
    title: 'Synthetic weather satellite',
    fields: [],
    altitudeM: 400000,
    speedMps: 7600,
  };
  cards.card = item;
  await nextTick();
  cards.card = { ...item, altitudeM: 402000, speedMps: 7500 };
  cards.tick++;
  await nextTick();
  const graph = (trend) =>
    $(`#entity-card .altitude-graph[data-trend="${trend}"]`);
  assert.equal(graph('up')?.querySelector('strong').textContent, '402 km');
  assert.equal(graph('down')?.querySelector('strong').textContent, '7.50 km/s');
  cards.card = { ...item, key: 'synthetic-orbit-b', speedMps: null };
  await nextTick();
  assert.equal(graph('level')?.querySelector('strong').textContent, '400 km');
  assert.equal($('#entity-card').querySelectorAll('.altitude-graph').length, 1);
});

test('a satellite out of the feed keeps its last altitude and speed in the strip', async (t) => {
  const { $, cards } = fixture(t, []);
  cards.card = {
    layerId: 'satellites',
    kind: 'satellite',
    icon: 'satellite_alt',
    key: 'satellites:lost-orbit',
    title: 'Lost orbit',
    fields: [],
    headline: ['altitudeM', 'speedMps'],
    facts: [
      { field: 'altitudeM', label: 'Altitude', value: '400 km' },
      { field: 'speedMps', label: 'Speed', value: '7.6 km/s' },
    ],
    altitudeM: 400000,
    speedMps: 7600,
  };
  await nextTick();
  const strip = () =>
    $('#entity-card .entity-card__tiles--strip')?.textContent ?? '';
  assert.doesNotMatch(strip(), /400 km/);
  cards.lost = true;
  await nextTick();
  assert.match(strip(), /400 km/);
  assert.match(strip(), /7\.6 km\/s/);
});

for (const kind of ['aircraft', 'vessel']) {
  test(`card search preserves the ${kind} trace until selection changes`, async (t) => {
    const { $, cards } = fixture(t, []);
    const item = {
      layerId: kind === 'aircraft' ? 'flights' : 'vessels',
      kind,
      icon: 'navigation',
      moving: true,
      key: 'training-a',
      title: 'Training A',
      fields: [],
      altitudeM: 800,
      speedMps: 8,
    };
    cards.card = item;
    await nextTick();
    cards.card = { ...item, altitudeM: 1000, speedMps: 12 };
    cards.tick++;
    await nextTick();
    const trace = () =>
      $(
        kind === 'aircraft'
          ? '#entity-card .altitude-graph__line'
          : '#entity-card .item-charts__row polyline',
      );
    assert.ok(trace());
    const shape = () =>
      trace()?.getAttribute(kind === 'aircraft' ? 'd' : 'points');
    const before = shape();
    contextSearchOpen.value = true;
    contextSearchText.value = 'port';
    await nextTick();
    cards.tick++;
    await nextTick();
    contextSearchText.value = '';
    await nextTick();
    assert.equal(shape(), before);
    cards.card = { ...item, key: 'training-b', title: 'Training B' };
    await nextTick();
    assert.equal(Boolean(trace()), false);
  });
}

test('a camera pin credits its operator only when the saved bytes came from that camera', async (t) => {
  const layer = {
    id: 'cctv',
    name: 'Cameras',
    enabled: true,
    records: ['historical', 'live'].map((id) => ({ id, name: id, ...HERE })),
    module: {
      cameraDetails: () => ({
        provider: 'Test City',
        credit: 'City camera operator',
      }),
      frameUrlForCamera: (id) => ({
        url: '/fixture/' + id,
        refreshMs: 10000,
        readImage: async () => ({
          url: 'blob:fixture-' + id,
          release() {},
          sourceKind: id === 'historical' ? 'streetview' : 'upstream-image',
        }),
      }),
    },
  };
  const { $, cards, pinia } = fixture(t, [layer]);
  const pinned = usePinnedStore(pinia);
  _setFrameStillCaptureForTest(async () => 'data:image/jpeg;base64,QQ==');
  t.after(() => _setFrameStillCaptureForTest(null));
  for (const id of ['historical', 'live']) {
    cards.select({ layerId: 'cctv', id }, { fly: false });
    await nextTick();
    $('.entity-card__action--pin').click();
    await turn();
  }
  cards.clear();
  pinned.show('pinned');
  await nextTick();
  const tile = (id) => $(`[data-pin-key="cctv:${id}"]`);
  assert.ok(tile('historical'));
  assert.equal(
    Boolean(tile('historical').querySelector('img,.pinned-grid__photo-credit')),
    false,
  );
  assert.ok(tile('live').querySelector('img'));
  assert.equal(
    tile('live').querySelector('.pinned-grid__photo-credit')?.textContent,
    'Test City · City camera operator',
  );
});

test('a docked Google panorama suppresses card and pin maps until it leaves view', async (t) => {
  const { cards, $, pinia } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [{ id: 'q1', name: 'Training quake', magnitude: 3, ...HERE }],
    },
  ]);
  const street = useStreetLevelStore(pinia);
  const dock = useDockedStore(pinia);
  const pins = usePinnedStore(pinia);
  function open(provider) {
    const id = provider + ':a';
    street.publish({
      enabled: true,
      viewer: { open: true, photo: { id, providerId: provider } },
    });
    dock.dock({
      key: 'street-level:' + id,
      kind: 'street',
      title: 'Street photo',
      identity: { layerId: 'street-level', id },
    });
  }
  open('mapillary');
  cards.select({ layerId: 'earthquakes', id: 'q1' }, { fly: false });
  await nextTick();
  assert.equal($('#entity-card .entity-hero').dataset.hero, 'map');
  open('google');
  await nextTick();
  assert.ok($('#sl-docked-slot'));
  assert.ok($('#entity-card .entity-hero__placeholder'));
  assert.equal($('#entity-card .close-up-map'), null);
  $('.entity-card__action--pin').click();
  pins.show('pinned');
  await nextTick();
  const tile = () => $('.pinned-grid__tile');
  assert.ok(tile().querySelector('button'));
  assert.equal(tile().querySelector('canvas.card-map'), null);
  assert.equal($('.pinned-grid__credits'), null);
  dock.setStowed(true);
  await nextTick();
  assert.ok(tile().querySelector('canvas.card-map'));
  dock.setStowed(false);
  await nextTick();
  assert.equal(tile().querySelector('canvas.card-map'), null);
  open('panoramax');
  await nextTick();
  assert.ok(tile().querySelector('canvas.card-map'));
});

for (const mode of ['moves into the radius', 'leaves the feed']) {
  test(`focus on a closest aircraft row survives when it ${mode}`, async (t) => {
    const row = flightsOn([flight('far01', HERE.lat + 1, HERE.lon)]);
    const { $, cards, notifyLayers } = fixture(t, [
      {
        id: 'earthquakes',
        name: 'Earthquakes',
        enabled: true,
        records: [{ id: 'q1', title: 'Local quake', ...HERE }],
      },
      row,
    ]);
    setContextRadiusKm(25);
    cards.setView(localView());
    cards.select({ layerId: 'earthquakes', id: 'q1' }, { fly: false });
    await settleInspectorIndex();
    const button =
      $(
        '#entity-card [data-spatial-layer="flights"] [data-row-key="flights:far01"] button',
      ) || $('#entity-card [data-spatial-layer="flights"] button');
    button.focus();
    assert.equal(document.activeElement, button);
    if (mode === 'moves into the radius') {
      row.records = [flight('far01', HERE.lat + 0.05, HERE.lon)];
      row.stats = { count: 1, lastUpdate: Date.now() + 5 };
    } else {
      row.records = [];
      row.stats = { count: 0, lastUpdate: Date.now() + 5 };
    }
    notifyLayers();
    await settleInspectorIndex();
    await nextTick();
    assert.notEqual(
      document.activeElement,
      document.body,
      'focus is not dropped to the page',
    );
    assert.ok(
      $('#entity-card').contains(document.activeElement),
      'focus stays in the card',
    );
  });
}

test('Context search matches a card description', async (t) => {
  const record = {
    id: 'pier1',
    name: 'Pier One',
    latitude: 30,
    longitude: -97,
    description: 'Old ferry pier, rebuilt 1990',
  };
  const { cards, $ } = fixture(t, [
    {
      id: 'cables',
      enabled: true,
      records: [record],
      module: { findByQuery: () => record },
    },
  ]);
  cards.select({ layerId: 'cables', id: 'pier1' }, { fly: false });
  await nextTick();
  assert.equal(
    $('.entity-card__description')?.textContent,
    'Old ferry pier, rebuilt 1990',
  );
  contextSearchOpen.value = true;
  contextSearchText.value = 'rebuilt 1990';
  await nextTick();
  assert.equal(
    $('.entity-card__description')?.textContent,
    'Old ferry pier, rebuilt 1990',
    'a matching description stays',
  );
  assert.equal($('.entity-card__no-match'), null, 'and no empty state');
  contextSearchText.value = 'absent phrase xyz';
  await nextTick();
  assert.ok(
    $('.entity-card__no-match'),
    'an unrelated phrase still shows the empty state',
  );
});

// One layer card at every zoom: the count of what is in view, then its items
// nearest first, five a page with caret arrows, carrying on past a "Beyond
// the view" divider so the last page is never an empty range.
test('a layer card pages its items five at a time, in view first, then past the view', async (t) => {
  const quake = (id, lat) => ({ id, title: id, lat, lon: HERE.lon });
  const inView = Array.from({ length: 7 }, (_, i) =>
    quake(`in${i}`, HERE.lat + i * 0.1),
  );
  const outside = Array.from({ length: 8 }, (_, i) =>
    quake(`out${i}`, HERE.lat + 1.5 + i * 0.1),
  );
  const { $, cards } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [...outside, ...inView],
    },
  ]);
  cards.setView({ ...localView(), heightM: 300_000 });
  await settleInspectorIndex();
  const card = () => $('.layer-card[data-layer="earthquakes"]');
  const names = () =>
    [...card().querySelectorAll('.nearby-lists__name')].map(
      (node) => node.textContent,
    );
  assert.equal(card().querySelector('strong').textContent, '7');
  assert.equal(
    card().querySelector('.layer-card__scope').textContent,
    'In view',
  );
  assert.deepEqual(names(), ['in0', 'in1', 'in2', 'in3', 'in4']);
  assert.equal(Boolean(card().querySelector('.layer-card__divider')), false);
  assert.equal(
    Boolean(card().querySelector('select')),
    false,
    'no page-size menu',
  );
  const next = card().querySelector('[data-list-next]');
  assert.equal(next.getAttribute('aria-label'), 'Next');
  assert.equal(next.textContent.trim(), 'chevron_right', 'a caret, no words');
  next.click();
  await nextTick();
  assert.deepEqual(names(), ['in5', 'in6', 'out0', 'out1', 'out2']);
  const divider = card().querySelector('.layer-card__divider');
  assert.equal(divider.textContent, 'Beyond the view');
  // The divider sits between the last item in view and the first past it.
  assert.ok(
    divider.compareDocumentPosition(
      card().querySelector('[data-row-key="earthquakes:out0"]'),
    ) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  next.click();
  await nextTick();
  assert.deepEqual(names(), ['out3', 'out4', 'out5', 'out6', 'out7']);
  assert.equal(
    card().querySelector('.layer-card__divider')?.textContent,
    'Beyond the view',
  );
  assert.equal(next.getAttribute('aria-disabled'), 'true');
  assert.equal(card().querySelector('.nearby-lists__badge'), null);
  const moved = {
    ...localView({ lat: HERE.lat + 0.3, lon: HERE.lon }),
    heightM: 300_000,
  };
  // While the camera moves (following included) the open page stays.
  cards.setView(moved, { settled: false });
  await settleInspectorIndex();
  assert.equal(
    card().querySelector('[data-list-range]').textContent,
    '11–15 of 15',
  );
  // A view that settles somewhere new keeps it too.
  cards.setView(moved);
  await settleInspectorIndex();
  assert.equal(
    card().querySelector('[data-list-range]').textContent,
    '11–15 of 15',
  );
});

test('layer-card search begins on page one and shrinking a list moves focus inside the card', async (t) => {
  const quakes = {
    id: 'earthquakes',
    name: 'Earthquakes',
    enabled: true,
    records: Array.from({ length: 7 }, (_, i) => ({
      id: `q${i}`,
      title: `Match ${i}`,
      lat: HERE.lat + i * 0.005,
      lon: HERE.lon,
    })),
    stats: { count: 7, lastUpdate: Date.now() },
  };
  const { $, cards, notifyLayers } = fixture(t, [quakes]);
  cards.setView({ ...localView(), heightM: 300_000 });
  await settleInspectorIndex();
  const card = () => $('.layer-card[data-layer="earthquakes"]');
  const range = () => card().querySelector('[data-list-range]')?.textContent;
  const next = () => card().querySelector('[data-list-next]');

  next().click();
  await nextTick();
  assert.equal(range(), '6–7 of 7');
  contextSearchOpen.value = true;
  contextSearchText.value = 'Match';
  await nextTick();
  assert.equal(range(), '1–5 of 7');
  contextSearchText.value = '';
  await nextTick();

  next().click();
  await nextTick();
  card().querySelector('[data-row-key="earthquakes:q5"]').focus();
  quakes.records = quakes.records.filter(({ id }) => id !== 'q5');
  quakes.records.push({
    id: 'q7',
    title: 'Match 7',
    lat: HERE.lat + 0.035,
    lon: HERE.lon,
  });
  quakes.stats = { count: 7, lastUpdate: Date.now() + 5 };
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(document.activeElement.dataset.rowKey, 'earthquakes:q6');

  const control = next();
  control.focus();
  assert.equal(document.activeElement, control);
  quakes.records = quakes.records.slice(0, 5);
  quakes.stats = { count: 5, lastUpdate: Date.now() + 10 };
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(next(), null);
  assert.equal(
    document.activeElement,
    card().querySelector('.layer-card__toggle'),
  );
});

test('with three or more layers on, the cards start folded to their head; a tap opens one', async (t) => {
  const quake = { id: 'q1', title: 'Local quake', ...HERE };
  const wrecks = {
    id: 'shipwrecks',
    name: 'Shipwrecks',
    enabled: false,
    records: [{ id: 'w1', name: 'Wreck', ...HERE }],
  };
  const { $, cards, notifyLayers } = fixture(t, [
    { id: 'earthquakes', name: 'Earthquakes', enabled: true, records: [quake] },
    flightsOn([flight('near01', HERE.lat + 0.1, HERE.lon)]),
    wrecks,
  ]);
  cards.setView({ ...localView(), heightM: 300_000 });
  await settleInspectorIndex({ fold: true });
  // Two layers: open.
  assert.ok($('.layer-card[data-layer="earthquakes"] .layer-card__rows'));
  // A third comes on: every card folds, those already shown included.
  wrecks.enabled = true;
  notifyLayers();
  await settleInspectorIndex({ fold: true });
  const card = () => $('.layer-card[data-layer="earthquakes"]');
  assert.equal(document.querySelectorAll('.layer-card').length, 3);
  // Head and count only: one layer card per layer, no separate rows block.
  assert.equal(card().querySelector('strong').textContent, '1');
  assert.equal(Boolean(card().querySelector('.layer-card__rows')), false);
  assertSameNode(
    $(
      '.view-context__tiles:not(.view-context__tiles--facts):not(.view-context__tiles--counts)',
    ),
    null,
  );
  const toggle = card().querySelector('.layer-card__toggle');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.match(toggle.getAttribute('aria-label'), /^Show Earthquakes.* rows$/);
  toggle.click();
  await nextTick();
  assert.ok(card().querySelector('[data-row-key="earthquakes:q1"]'));
  assert.equal(
    Boolean($('.layer-card[data-layer="shipwrecks"] .layer-card__rows')),
    false,
    'the others stay folded',
  );
});

// The card's Position fact, under More details.
const positionFact = ($) =>
  [...$('#entity-card').querySelectorAll('.entity-card__fact')]
    .find((fact) => fact.querySelector('dt')?.textContent === 'Position')
    ?.querySelector('dd').textContent ?? '';

test('a selected flight whose position is in doubt says so where it is', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([
      { ...flight('doubt1', HERE.lat, HERE.lon), positionUnconfirmed: true },
    ]),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  $(NEAREST).click();
  await nextTick();
  assert.match(positionFact($), /\d°[NS].*\(position unconfirmed\)/);
});

test('a selected flight with a confirmed position does not', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([flight('fine01', HERE.lat, HERE.lon)]),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  $(NEAREST).click();
  await nextTick();
  assert.doesNotMatch(positionFact($), /unconfirmed/);
});

test('a selected military aircraft whose position is in doubt says so where it is', async (t) => {
  const { $, cards } = fixture(t, [
    {
      id: 'military',
      name: 'Military Flights',
      enabled: true,
      records: [
        {
          ...flight('mil001', HERE.lat, HERE.lon),
          military: true,
          positionUnconfirmed: true,
        },
      ],
      stats: { count: 1, lastUpdate: Date.now() },
    },
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  $(NEAREST).click();
  await nextTick();
  assert.equal(cards.card?.layerId, 'military');
  assert.match(positionFact($), /\(position unconfirmed\)/);
});

test('a controls cue highlights the card’s controls once, also when the card mounts after it', async (t) => {
  const flights = flightsOn([flight('near01', 30.28, -97.74)]);
  const { $, cards, open } = fixture(t, [flights], { startOpen: false });
  cards.setView({ center: HERE, heightM: 40_000 });
  assert.ok(cards.select({ layerId: 'flights', id: 'near01' }));
  cards.cueControls();
  await nextTick();
  assert.equal($('.entity-card__actions'), null, 'Context is closed');
  open();
  for (let i = 0; i < 4; i++) await nextTick();
  assert.ok(
    $('.entity-card__actions')?.classList.contains(
      'entity-card__actions--cued',
    ),
    'cued once the card is in the page',
  );
  assert.equal(cards.takeControlsCue(), false, 'played once');
});

test('a cue left for one card does not play on the next', (t) => {
  const flights = flightsOn([
    flight('near01', 30.28, -97.74),
    flight('near02', 30.29, -97.75),
  ]);
  const { cards } = fixture(t, [flights], { startOpen: false });
  cards.setView({ center: HERE, heightM: 40_000 });
  assert.ok(cards.select({ layerId: 'flights', id: 'near01' }));
  cards.cueControls();
  assert.ok(cards.select({ layerId: 'flights', id: 'near02' }));
  assert.equal(cards.takeControlsCue(), false);
});

test('a sky-only view keeps satellites around the centre and shows the overhead range only while it is read', async (t) => {
  const flights = flightsOn([
    { ...flight('sky', HERE.lat, HERE.lon), onGround: false },
  ]);
  const satellitesRow = {
    id: 'satellites',
    name: 'Satellites',
    enabled: true,
    module: {
      getAnalystRecords: () => [
        {
          noradId: '1',
          name: 'Centre satellite',
          lat: HERE.lat - 0.5,
          lon: HERE.lon,
        },
      ],
    },
  };
  const { $, cards, notifyLayers } = fixture(t, [flights, satellitesRow]);
  setOverheadRangeKm(250);
  const sky = {
    center: HERE,
    eye: HERE,
    rect: { west: -99, east: -96, south: HERE.lat - 1, north: HERE.lat + 1 },
    heightM: 2_000,
    groundFootprint: false,
  };
  cards.setView(sky);
  await settleInspectorIndex();
  assert.match(
    $(
      ':is(.view-context__tile, .layer-card)[data-layer="satellites"]',
    ).getAttribute('aria-label'),
    /· 1$/,
    'satellites are read around the view centre',
  );
  assert.equal($('.view-context__radius-label')?.textContent, 'Overhead range');

  satellitesRow.enabled = false;
  notifyLayers();
  await settleInspectorIndex();
  assert.equal(
    $('.view-context__radius').getAttribute('aria-hidden'),
    'true',
    'Flights keeps the range inactive in a sky-only view',
  );
});

test('a selected card reads Flights as Loading while its index builds, not No nearby aircraft', async (t) => {
  const row = flightsOn([flight('far01', HERE.lat + 1, HERE.lon)]);
  const { $, cards } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [{ id: 'q1', title: 'Local quake', ...HERE }],
    },
    row,
  ]);
  setContextRadiusKm(25);
  cards.setView(localView());
  cards.select({ layerId: 'earthquakes', id: 'q1' }, { fly: false });
  await nextTick();
  const block = $('#entity-card [data-spatial-layer="flights"]');
  assert.ok(block, 'the Flights block shows while the index builds');
  assert.doesNotMatch(block.textContent, /No nearby aircraft/);
  assert.match(block.textContent, /Loading/);
});

test('a folded Flights card with only overhead aircraft counts them under Overhead', async (t) => {
  const row = flightsOn([
    {
      ...flight('above', HERE.lat + 0.3, HERE.lon),
      altitudeM: 9000,
      onGround: false,
    },
  ]);
  const { $, cards } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [{ id: 'q1', title: 'Local quake', ...HERE }],
    },
    row,
  ]);
  setContextRadiusKm(25);
  setOverheadRangeKm(50);
  cards.setView(localView());
  cards.select({ layerId: 'earthquakes', id: 'q1' }, { fly: false });
  await settleInspectorIndex({ fold: true });
  const block = $('#entity-card [data-spatial-layer="flights"]');
  assert.ok(block);
  assert.equal(block.querySelector('strong').textContent, '1');
  assert.match(block.getAttribute('aria-label'), /Overhead within 50 km · 1$/);
  assert.doesNotMatch(block.getAttribute('aria-label'), /None nearby/);
  const nearby = cards.countNear('flights');
  assert.equal(nearby.radius, 25);
  assert.equal(nearby.value, 0);
});

function worldwideCounts() {
  return async (url) => {
    if (String(url).includes('/api/layer-counts'))
      return new Response(
        JSON.stringify({
          now: Date.now(),
          counts: [
            {
              layerId: 'satellites',
              count: 1261,
              at: Date.now() - 3 * 3600_000,
            },
            { layerId: 'flights', count: 11603, at: Date.now() - 37_000 },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    return new Response('', { status: 503 });
  };
}

const offSatellites = () => ({
  id: 'satellites',
  name: 'Satellites',
  enabled: false,
  records: [],
  stats: {},
});

test('the worldwide summary shows at the globe and zoomed in with nothing selected, layers on or off', async (t) => {
  const { $, cards } = fixture(
    t,
    [offSatellites(), flightsOn([flight('near01', 30.3, -97.74)])],
    { fetchImpl: worldwideCounts() },
  );
  for (const view of [
    { center: { lat: 0, lon: 0 }, heightM: 20_000_000 },
    localView(),
    { center: HERE, heightM: 400 },
  ]) {
    cards.setView(view);
    await settleInspectorIndex();
    await turn();
    await nextTick();
    assert.match(
      $('.view-context__tiles--counts [data-count-layer="satellites"]')
        ?.textContent ?? '',
      /1,261/,
      `summary at ${view.heightM} m`,
    );
  }
});

test('with a layer on, the layer cards follow the worldwide summary', async (t) => {
  const { $, cards } = fixture(
    t,
    [offSatellites(), flightsOn([flight('near01', 30.3, -97.74)])],
    { fetchImpl: worldwideCounts() },
  );
  cards.setView(localView());
  await settleInspectorIndex();
  await turn();
  await nextTick();
  const summary = $('.view-context__tiles--counts');
  const card = $('.layer-card[data-layer="flights"]');
  assert.ok(summary, 'the summary stays');
  assert.ok(card, 'the layer card');
  assert.match(summary.textContent, /11,603/, 'a provider total');
  assert.ok(
    summary.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
    'cards below the summary',
  );
});

test('with a selection, no worldwide summary', async (t) => {
  const sighting = { ...HERE, id: 'inat:1', name: 'Barred Owl' };
  const layerId = 'wildlife-sightings';
  const { $, cards, pinia } = fixture(t, [
    offSatellites(),
    {
      id: layerId,
      name: 'Wildlife Sightings',
      enabled: true,
      records: [sighting],
    },
  ]);
  const counts = useLayerCountsStore(pinia);
  counts.publish({
    ...counts.state,
    counts: { satellites: { count: 1261, at: Date.now() - 60_000 } },
  });
  assert.equal(
    cards.open({ layerId, id: sighting.id }, { fromPin: true, follow: false }),
    true,
  );
  cards.setView(localView());
  await settleInspectorIndex();
  await turn();
  await nextTick();
  assert.ok(cards.card, 'selected');
  assert.equal($('.view-context__tiles--counts'), null, 'no summary');
  cards.clear();
  await turn();
  await nextTick();
  assert.ok($('.view-context__tiles--counts'), 'back once let go');
});

test('the view changes with zoom, first with no layers and then with Flights on', async (t) => {
  const flights = flightsOn([flight('test01', HERE.lat, HERE.lon)]);
  flights.enabled = false;
  const { $, cards, notifyLayers } = fixture(t, [flights]);
  const zoom = async (heightM) => {
    cards.setView({ ...localView(), heightM });
    await settleInspectorIndex();
  };
  const fact = '.view-context__tiles--facts .view-context__tile-name';
  const pointer = '.view-context__pointer:not([data-imagery-row])';

  await zoom(20_000_000);
  assert.equal($('.view-context__title').textContent, 'Globe view');
  assert.equal($('.view-context__region').textContent, 'No layers on');
  assert.ok(!$(fact));
  assert.ok($('.view-context__camera'));
  assert.match($(pointer).textContent, /see the world now/);

  for (const heightM of [1_500_000, 40_000]) {
    await zoom(heightM);
    assert.equal(
      $('.view-context__eyebrow').textContent,
      'In view · Nothing selected',
    );
    const facts = [...document.querySelectorAll(fact)].map(
      (n) => n.textContent,
    );
    assert.ok(facts.includes('Weather'));
    assert.ok(facts.includes('Daylight'));
    assert.ok($('.view-context__camera'));
    assert.match($(pointer).textContent, /what is around/);
  }

  flights.enabled = true;
  notifyLayers();
  await zoom(20_000_000);
  assert.match($('.view-context__region').textContent, /UTC · camera/);
  assert.ok($('.view-context__hint'));
  assert.ok(!$('.view-context__camera'));
  assert.ok(!$(pointer));

  await zoom(1_500_000);
  assert.ok(!$('[data-context-section="weather"]'));
  assert.ok(!$(fact));
  assert.ok(!$('.view-context__camera'));

  await zoom(40_000);
  assert.ok($('.view-context__weather'));
});

test('picking a flight and closing it with × returns to the view with the search intact', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    offSatellites(),
    flightsOn([flight('test01', HERE.lat, HERE.lon)]),
  ]);
  const counts = useLayerCountsStore(pinia);
  counts.publish({
    ...counts.state,
    counts: { satellites: { count: 1261, at: Date.now() - 60_000 } },
  });
  cards.setView(localView());
  await settleInspectorIndex();
  assert.equal(cards.panelSurface, 'view');
  assert.ok($('.view-context__tiles--counts'));
  cards.leadLayer = 'flights';

  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  assert.equal(cards.panelSurface, 'item');
  assert.ok(!$('.view-context__tiles--counts'));
  const key = cards.card.key;
  contextSearchOpen.value = true;
  contextSearchText.value = 'test';
  await nextTick();
  $('.entity-card__close').click();
  await turn();
  await nextTick();

  assert.equal(cards.panelSurface, 'view');
  assert.equal(cards.card, null);
  assert.ok(cards.wasDismissed(key));
  assert.equal(cards.leadLayer, 'flights');
  assert.ok($('.view-context__tiles--counts'));
  assert.equal(
    $('.view-context__eyebrow').textContent,
    'In view · Nothing selected',
  );
  assert.equal(contextSearchOpen.value, true);
  assert.equal(contextSearchText.value, 'test');
});

test('an overview over a kept flight or mission omits Nothing selected', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    flightsOn([flight('test01', HERE.lat, HERE.lon)]),
  ]);
  const eyebrow = () => $('.view-context__eyebrow').textContent;
  cards.setView(localView());
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  requestOverview();
  await nextTick();
  assert.ok(cards.card);
  assert.equal(eyebrow(), 'In view', 'overview over a flight');
  cards.clear();
  await nextTick();

  showPadMission(pinia, HERE);
  const missions = useSpaceMissionsStore(pinia);
  missions.connect({ deselectMission: () => missions.publish(null) });
  await nextTick();
  requestOverview();
  await nextTick();
  assert.ok(missions.mission);
  assert.equal(eyebrow(), 'In view', 'overview over a mission');

  escKey($('.view-context'));
  await nextTick();
  assert.equal(cards.panelSurface, 'mission');
  escKey($('#space-mission-panel'));
  await nextTick();
  assert.equal(eyebrow(), 'In view · Nothing selected');
});

test('Satellites show the Overhead range slider only from Regional down', async (t) => {
  const { $, cards } = fixture(t, [
    {
      ...offSatellites(),
      enabled: true,
      records: [{ noradId: '1', name: 'Near satellite', ...HERE }],
    },
  ]);
  setOverheadRangeKm(250);
  cards.setView({ ...localView(), heightM: 1_500_000 });
  await settleInspectorIndex();
  const range = $('.view-context__radius');
  assert.ok(range.hasAttribute('inert'));
  assert.match(
    $('.layer-card[data-layer="satellites"]').getAttribute('aria-label'),
    /Overhead within 250 km/,
  );

  cards.setView({ ...localView(), heightM: 500_000 });
  await settleInspectorIndex();
  assertSameNode($('.view-context__radius'), range);
  assert.ok(!range.hasAttribute('inert'));
  assert.ok(range.querySelector('input'));
});

test('a folded Flights card in the view counts aircraft that moved to Overhead', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([
      {
        ...flight('above', HERE.lat, HERE.lon),
        altitudeM: 9000,
        onGround: false,
      },
    ]),
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [{ id: 'q1', title: 'Local quake', ...HERE }],
    },
    {
      id: 'volcanoes',
      name: 'Volcanoes',
      enabled: true,
      records: [{ id: 'v1', title: 'Local volcano', ...HERE }],
    },
  ]);
  setOverheadRangeKm(50);
  cards.setView({ ...localView(), heightM: 2_000 });
  await settleInspectorIndex({ fold: true });
  const card = $('.layer-card[data-layer="flights"]');
  assert.ok(card);
  assert.equal(card.querySelector('strong').textContent, '1');
  assert.match(card.getAttribute('aria-label'), /Overhead within 50 km · 1$/);
});

test('a folded Flights card counts aircraft in view and overhead together', async (t) => {
  const { $, cards } = fixture(t, [
    flightsOn([
      {
        ...flight('above', HERE.lat, HERE.lon),
        altitudeM: 9000,
        onGround: false,
      },
      {
        ...flight('parked', HERE.lat + 0.001, HERE.lon),
        altitudeM: 0,
        onGround: true,
      },
    ]),
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [{ id: 'q1', title: 'Local quake', ...HERE }],
    },
    {
      id: 'volcanoes',
      name: 'Volcanoes',
      enabled: true,
      records: [{ id: 'v1', title: 'Local volcano', ...HERE }],
    },
  ]);
  setOverheadRangeKm(50);
  cards.setView({ ...localView(), heightM: 2_000 });
  await settleInspectorIndex({ fold: true });
  const card = $('.layer-card[data-layer="flights"]');
  assert.ok(card);
  assert.equal(card.querySelector('strong').textContent, '2');
  assert.match(card.getAttribute('aria-label'), /In view/);
  assert.match(card.getAttribute('aria-label'), /Overhead within 50 km/);
});

test('a selected item keeps its own layer first in the place card', async (t) => {
  const { cards } = fixture(t, [
    flightsOn([flight('near01', HERE.lat + 0.01, HERE.lon)]),
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [
        { id: 'q1', title: 'Local quake', ...HERE },
        {
          id: 'q2',
          title: 'Second quake',
          lat: HERE.lat + 0.02,
          lon: HERE.lon,
        },
      ],
    },
  ]);
  setContextRadiusKm(25);
  cards.setView(localView());
  cards.select({ layerId: 'earthquakes', id: 'q1' }, { fly: false });
  await settleInspectorIndex();
  const layers = [
    ...document.querySelectorAll('#entity-card [data-spatial-layer]'),
  ].map((block) => block.dataset.spatialLayer);
  assert.equal(layers[0], 'earthquakes');
  assert.ok(layers.includes('flights'));
});

test('Overhead aircraft past its listed rows are counted, not dropped', async (t) => {
  const above = Array.from({ length: LIST_ROWS + 5 }, (_, i) => ({
    ...flight(`a${String(i).padStart(4, '0')}`, HERE.lat + i * 0.001, HERE.lon),
    altitudeM: 9000,
    onGround: false,
  }));
  const { $, cards } = fixture(t, [
    flightsOn([...above, flight('far01', HERE.lat + 0.6, HERE.lon)]),
  ]);
  setOverheadRangeKm(50);
  cards.setView({ ...localView(), heightM: 2_000 });
  await settleInspectorIndex();
  const card = $('.layer-card[data-layer="flights"]');
  assert.match(
    card.textContent,
    new RegExp(`Overhead within 50 km · ${LIST_ROWS + 5}`),
  );
  for (let page = 0; page < LIST_ROWS; page++) {
    const next = [...card.querySelectorAll('button')].findLast((button) =>
      /chevron_right/.test(button.textContent),
    );
    if (!next || next.disabled) break;
    next.click();
    await nextTick();
  }
  assert.match(card.textContent, /5 more in range, farther out/);
});

test('a place card counts Overhead aircraft past its listed rows', async (t) => {
  const above = Array.from({ length: LIST_ROWS + 5 }, (_, i) => ({
    ...flight(
      `a${String(i).padStart(4, '0')}`,
      HERE.lat + 0.2 + i * 0.0001,
      HERE.lon,
    ),
    altitudeM: 9000,
    onGround: false,
  }));
  const { $, cards } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      records: [{ id: 'q1', title: 'Local quake', ...HERE }],
    },
    flightsOn(above),
  ]);
  setContextRadiusKm(10);
  setOverheadRangeKm(50);
  cards.setView(localView());
  cards.select({ layerId: 'earthquakes', id: 'q1' }, { fly: false });
  await settleInspectorIndex();
  const block = $('#entity-card [data-spatial-layer="flights"]');
  assert.match(
    block.getAttribute('aria-label'),
    new RegExp(`Overhead within 50 km · ${LIST_ROWS + 5}$`),
  );
  for (let page = 0; page < LIST_ROWS; page++) {
    const next = [...block.querySelectorAll('button')].findLast((button) =>
      /chevron_right/.test(button.textContent),
    );
    if (!next || next.disabled) break;
    next.click();
    await nextTick();
  }
  assert.match(block.textContent, /5 more in range, farther out/);
});

test('in the Cockpit with Radio off, the mini player steps through stations as it does in Context', async (t) => {
  const { $, radio, pinia, close } = await radioOffWithPinnedStation(t);
  close();
  for (const id of ['cockpit-radio-mini', 'cockpit-radio-stations']) {
    const host = document.body.appendChild(document.createElement('div'));
    host.id = id;
    t.after(() => host.remove());
  }
  const cockpit = useCockpitStore(pinia);
  cockpit.publishPresence({ active: true });
  useRadioStore(pinia).publishUtility({ display: false, radio: true });
  t.after(() => {
    useRadioStore(pinia).publishUtility({ display: false, radio: false });
    cockpit.publishPresence({ active: false });
  });
  await settle();
  const next = $('.radio-mini [aria-label="Next filtered station"]');
  assert.ok(next, 'the mini player shows in the Cockpit');
  assert.equal(next.disabled, false);
  next.click();
  assert.deepEqual(radio.calls.at(-1), ['step', 1]);
});

test('a collapsed Context ring follows a landing aircraft down to the ground', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const draw = fakeDrawPort();
  const plane = { ...flight('hgt01', 30, 10), altitudeM: 9000 };
  let live = { icao24: 'hgt01', latitude: 30, longitude: 10, altitudeM: 9000 };
  const { cards, close } = fixture(
    t,
    [{ ...flightsOn([plane]), module: { getTrackedInfo: () => live } }],
    { useInspector: true, draw },
  );
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'flights', id: plane.id },
    { fly: false, follow: false },
  );
  await nextTick();
  const ring = () => draw.set('context-radius-ring').items.get('radius');
  close();
  await nextTick();
  live = { icao24: 'hgt01', latitude: 30, longitude: 11, altitudeM: 0 };
  t.mock.timers.tick(4000);
  await nextTick();
  const vertex = toLonLatH(ring().positions[0]);
  assert.ok(Math.abs(vertex.lon - 11) < 1e-6, 'moved');
  assert.ok(vertex.height < 1, `ring height ${vertex.height}`);
  assert.equal(ring().mode, 'draped');
});

test('an airborne radius ring stays at its level, drawn over the surface and kept dashed', async (t) => {
  const draw = fakeDrawPort();
  const plane = { ...flight('hgt02', 30, 10), altitudeM: 9000 };
  const { cards } = fixture(t, [flightsOn([plane])], {
    useInspector: true,
    draw,
  });
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'flights', id: plane.id },
    { fly: false, follow: false },
  );
  await nextTick();
  const ring = draw.set('context-radius-ring').items.get('radius');
  // Over the surface: never cut by mountains or 3D tiles, and hidden past
  // the horizon by the renderer, so nothing shows through the far side.
  assert.equal(ring.mode, 'draped');
  assert.equal(ring.clampTo, 'overlay');
  assert.equal(ring.preserveDashOnDepthFail, true);
  assert.equal(ring.style.kind, 'dash');
  assert.equal(ring.widthPx, 1.75);
  assert.equal(ring.depthFail, undefined, 'the renderer styles what is hidden');
  const vertex = toLonLatH(ring.positions[0]);
  assert.ok(Math.abs(vertex.height - 9000) < 1, 'at the aircraft level');
  assert.equal(draw.set('context-sensor-volume'), undefined, 'no volume');
});

test('a ground or vessel ring is drawn over the surface and kept dashed', async (t) => {
  const draw = fakeDrawPort();
  const records = [
    { id: 'v2', mmsi: '244000002', name: 'SHIP', lat: 10, lon: 20 },
  ];
  const { cards } = fixture(
    t,
    [{ id: 'ais-live-vessels', name: 'Vessels', enabled: true, records }],
    { useInspector: true, draw },
  );
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'ais-live-vessels', id: 'v2' },
    { fly: false, follow: false },
  );
  await nextTick();
  const ring = draw.set('context-radius-ring').items.get('radius');
  assert.equal(ring.mode, 'draped');
  assert.equal(ring.clampTo, 'overlay');
  assert.equal(ring.preserveDashOnDepthFail, true);
  assert.ok(Math.abs(toLonLatH(ring.positions[0]).height) < 1, 'on the ground');
});

/** A satellites layer tracking one satellite, `live` read as it moves. */
function trackedSatellite(live, extra = {}) {
  return {
    id: 'satellites',
    name: 'Satellites',
    enabled: true,
    records: [
      {
        id: String(live().noradId),
        noradId: live().noradId,
        name: live().name,
        lat: live().latitude,
        lon: live().longitude,
        altitudeM: live().altitudeM,
      },
    ],
    module: { getTrackedInfo: () => live(), ...extra },
  };
}

test('a tracked satellite draws one sensor volume, not a ring, and it follows the satellite', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const draw = fakeDrawPort();
  let live = {
    noradId: 49260,
    name: 'SAT',
    latitude: 10,
    longitude: 20,
    altitudeM: 500_000,
  };
  const { cards, close } = fixture(t, [trackedSatellite(() => live)], {
    useInspector: true,
    draw,
  });
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'satellites', id: '49260' },
    { fly: false, follow: false },
  );
  await nextTick();
  const lines = () => draw.set('context-radius-ring');
  const walls = () => draw.set('context-sensor-volume');
  assert.equal(lines().items.get('radius'), undefined, 'no flat ring');
  const footprint = () => lines().items.get('footprint');
  assert.equal(footprint().mode, 'draped');
  assert.equal(footprint().clampTo, 'overlay');
  assert.equal(footprint().preserveDashOnDepthFail, true);
  assert.equal(footprint().widthPx, 1.5);
  assert.equal(footprint().style.kind, 'dash');
  assert.equal(footprint().style.length, 10);
  const radiusAt = (centre) =>
    greatCircleKm(centre, toLonLatH(footprint().positions[24]));
  assert.ok(Math.abs(radiusAt({ lat: 10, lon: 20 }) - 100) < 1, 'nadir cone');
  // Four gossamer rays from the satellite down to the footprint.
  const rays = [...lines().items.values()].filter((item) =>
    item.id.startsWith('ray-'),
  );
  assert.equal(rays.length, 4);
  for (const ray of rays) {
    assert.equal(ray.mode, '3d');
    assert.equal(ray.widthPx, 1);
    assert.deepEqual(ray.style, {
      kind: 'solid',
      color: [1, 176 / 255, 32 / 255, 0.72],
    });
    assert.equal(ray.positions.length, 2);
    const [top, foot] = ray.positions.map((p) => toLonLatH(p));
    assert.ok(Math.abs(top.height - 500_000) < 1, 'from the satellite');
    assert.ok(Math.abs(foot.height) < 1, 'to the ground');
  }
  // Its airy walls: one flat translucent mesh.
  const mesh = walls().items.get('walls');
  assert.equal(walls().spec.pickable, false);
  assert.equal(mesh.flat, true);
  assert.ok(mesh.color[3] >= 0.12 && mesh.color[3] <= 0.18);
  assert.equal(mesh.indices.length, 96 * 3, 'a fan round the footprint');

  // The Radius slider sizes the cone.
  setContextRadiusKm(250);
  await nextTick();
  assert.ok(Math.abs(radiusAt({ lat: 10, lon: 20 }) - 250) < 1);
  assert.notEqual(walls().items.get('walls'), mesh, 'the walls rebuilt');

  close();
  await nextTick();
  live = { ...live, longitude: 25 };
  t.mock.timers.tick(4000);
  await nextTick();
  assert.ok(
    Math.abs(radiusAt({ lat: 10, lon: 25 }) - 250) < 1,
    'footprint centred on the new position',
  );
  assert.equal(lines().items.get('radius'), undefined, 'still no ring');

  cards.clear();
  await nextTick();
  assert.equal(lines(), undefined, 'deselected: the lines go');
  assert.equal(walls(), undefined, 'and the walls');
});

test('each moving frame updates the frustum apex exactly, and a held frame costs no draw writes', async (t) => {
  const draw = fakeDrawPort();
  const listeners = new Set();
  const frame = {
    on(phase, cb) {
      if (phase === 'preRender') listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  const live = {
    noradId: 25544,
    name: 'ISS',
    latitude: 0,
    longitude: 0,
    altitudeM: 410000,
  };
  const position = { x: 6788137, y: 0, z: 0 };
  const layer = trackedSatellite(() => live, {
    getCockpitPosition(out, { drawnFor, ground }) {
      assert.equal(Number(drawnFor), live.noradId);
      Object.assign(ground, {
        lat: 0,
        lon: 0,
        altitudeM: live.altitudeM,
        headingDeg: 90,
      });
      return Object.assign(out, position);
    },
  });
  const { cards } = fixture(t, [layer], { useInspector: true, draw, frame });
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'satellites', id: '25544' },
    { fly: false, follow: false },
  );
  await nextTick();
  const lines = draw.set('context-radius-ring');
  const walls = draw.set('context-sensor-volume');
  const tick = () => {
    for (const listener of listeners) listener({});
  };
  for (let i = 1; i <= 6; i++) {
    position.y += 0.125;
    tick();
    for (let ray = 0; ray < 4; ray++)
      assert.deepEqual(lines.items.get('ray-' + ray).positions[0], position);
    assert.equal(walls.items.get('walls').positions[0], position.y);
  }
  const writes = [lines.writes, walls.writes];
  tick();
  assert.deepEqual([lines.writes, walls.writes], writes);
  cards.clear();
  await nextTick();
  assert.equal(draw.set('context-radius-ring'), undefined);
});

test("a tracked satellite's known sensor stands its volume on its swath, square to its track", async (t) => {
  const draw = fakeDrawPort();
  const { patterns } = indexImagingSensors(imagingSensorsPack);
  const sensor = patterns.find(({ pattern }) =>
    pattern.test('RESURS-P 4'),
  )?.sensor;
  assert.ok(sensor, 'the pack knows RESURS-P 4');
  const live = {
    noradId: 59371,
    name: 'RESURS-P 4',
    latitude: 10,
    longitude: 20,
    altitudeM: 475_000,
    groundTrackDeg: 90,
  };
  const { cards, pinia } = fixture(
    t,
    [
      trackedSatellite(() => live, {
        describeSatellite: () => ({
          sensor: { label: sensor.sensor, swathKm: 38, imaging: sensor },
        }),
      }),
    ],
    { useInspector: true, draw },
  );
  contextRadiusVisible.value = true;
  setContextRadiusKm(400);
  cards.select(
    { layerId: 'satellites', id: '59371' },
    { fly: false, follow: false },
  );
  await nextTick();
  const lines = () => draw.set('context-radius-ring');
  const footprint = lines().items.get('footprint');
  const ground = footprint.positions.map((p) => toLonLatH(p));
  const centre = { lat: 10, lon: 20 };
  const across = Math.max(...ground.map((p) => greatCircleKm(centre, p)));
  // A 38 km scene: corners √2 × 19 km from the centre, never the 400 km radius.
  assert.ok(Math.abs(across - Math.hypot(19, 19)) < 0.5, `corner at ${across}`);
  // Heading east: the swath runs north-south across the track.
  const lats = ground.map((p) => p.lat);
  const span = (Math.max(...lats) - Math.min(...lats)) * 111.2;
  assert.ok(Math.abs(span - 38) < 0.5, `swath ${span} km`);

  // The Cockpit's orbital view draws its own swath: the volume goes.
  const cockpit = useCockpitStore(pinia);
  cockpit.publishPresence({ active: true });
  await nextTick();
  assert.equal(lines(), undefined);
  assert.equal(draw.set('context-sensor-volume'), undefined);
  cockpit.publishPresence({ active: false });
});

test('a satellite with no ground-track bearing turns its swath to the way it moved', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const draw = fakeDrawPort();
  const { patterns } = indexImagingSensors(imagingSensorsPack);
  const sensor = patterns.find(({ pattern }) =>
    pattern.test('RESURS-P 4'),
  )?.sensor;
  let live = {
    noradId: 59371,
    name: 'RESURS-P 4',
    latitude: 10,
    longitude: 20,
    altitudeM: 475_000,
  };
  const { cards } = fixture(
    t,
    [
      trackedSatellite(() => live, {
        describeSatellite: () => ({
          sensor: { label: sensor.sensor, swathKm: 38, imaging: sensor },
        }),
      }),
    ],
    { useInspector: true, draw },
  );
  contextRadiusVisible.value = true;
  setContextRadiusKm(200);
  cards.select(
    { layerId: 'satellites', id: '59371' },
    { fly: false, follow: false },
  );
  await nextTick();
  const farthest = (lat, lon) =>
    Math.max(
      ...draw
        .set('context-radius-ring')
        .items.get('footprint')
        .positions.map((p) => greatCircleKm({ lat, lon }, toLonLatH(p))),
    );
  // No bearing yet: a nadir cone, as wide as its swath (Context's radius
  // for a satellite with one).
  assert.ok(Math.abs(farthest(10, 20) - 19) < 0.5);
  // Moved north: the swath, square to that way.
  live = { ...live, latitude: 10.5 };
  t.mock.timers.tick(4000);
  await nextTick();
  assert.ok(Math.abs(farthest(10.5, 20) - Math.hypot(19, 19)) < 0.5);
});

test('a collapsed Context ring follows a moving vessel', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const draw = fakeDrawPort();
  const records = [
    {
      id: 'v1',
      mmsi: '244000001',
      name: 'SHIP',
      lat: 10,
      lon: 20,
      speedKts: 12,
    },
  ];
  const { cards, close, notifyLayers } = fixture(
    t,
    [{ id: 'ais-live-vessels', name: 'Vessels', enabled: true, records }],
    { useInspector: true, draw },
  );
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'ais-live-vessels', id: 'v1' },
    { fly: false, follow: false },
  );
  await nextTick();
  assert.equal(cards.card.moving, true);
  close();
  await nextTick();
  records[0].lon = 25;
  notifyLayers();
  t.mock.timers.tick(4000);
  await nextTick();
  const ring = draw.set('context-radius-ring').items.get('radius');
  const vertex = toLonLatH(ring.positions[24]);
  assert.ok(Math.abs(greatCircleKm({ lat: 10, lon: 25 }, vertex) - 100) < 1);
});

test("an airport's radius ring stays on the ground at field elevation", async (t) => {
  const draw = fakeDrawPort();
  // A layer on gives the radius something to scope.
  const { cards } = fixture(t, [flightsOn([])], { useInspector: true, draw });
  const airport = {
    ident: 'TEST',
    name: 'Test Airport',
    elevationFt: 5000,
    ...HERE,
  };
  contextRadiusVisible.value = true;
  cards.select(placeIdentity({ airport }), { fly: false, follow: false });
  await nextTick();
  assert.ok(cards.card.groundAltitudeM > 0);
  assert.equal(
    draw.set('context-radius-ring').items.get('radius').mode,
    'draped',
  );
});

test('with no layer on and no hazard near, a place shows no radius and draws no ring', async (t) => {
  const draw = fakeDrawPort();
  const { $, cards } = fixture(t, [], { useInspector: true, draw });
  contextRadiusVisible.value = true;
  cards.select(
    placeIdentity({ name: 'Strait of Hormuz', lat: 26.45, lon: 56.2 }),
    {
      fly: false,
      follow: false,
    },
  );
  await nextTick();
  await nextTick();
  assertSameNode($('.spot-conditions__radius'), null, 'no slider');
  assert.ok(!draw.set('context-radius-ring')?.items.size, 'no ring');
});

test('Clean View hides the selected ring until the Context rail is visible again', async (t) => {
  const draw = fakeDrawPort();
  const plane = flight('ring01', 30, 179);
  const { cards } = fixture(t, [flightsOn([plane])], {
    useInspector: true,
    draw,
  });
  contextRadiusVisible.value = true;
  cards.select(
    { layerId: 'flights', id: plane.id },
    { fly: false, follow: false },
  );
  await nextTick();
  const ring = () => draw.set('context-radius-ring');
  assert.equal(ring()?.items.size, 1);
  t.after(() => document.body.classList.remove('ui-clean-view'));
  document.body.classList.add('ui-clean-view');
  await turn();
  await nextTick();
  assert.equal(ring(), undefined);
  document.body.classList.remove('ui-clean-view');
  await turn();
  await nextTick();
  assert.equal(ring()?.items.size, 1);
});

test('a collapsed Context ring drapes when the tracked aircraft lands with a retained positive altitude', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const draw = fakeDrawPort();
  const plane = { ...flight('hgt02', 30, 10), altitudeM: 9000 };
  let live = {
    icao24: 'hgt02',
    latitude: 30,
    longitude: 10,
    altitudeM: 9000,
    onGround: false,
  };
  const { cards, close } = fixture(
    t,
    [{ ...flightsOn([plane]), module: { getTrackedInfo: () => live } }],
    { useInspector: true, draw },
  );
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'flights', id: plane.id },
    { fly: false, follow: false },
  );
  await nextTick();
  const ring = () => draw.set('context-radius-ring').items.get('radius');
  close();
  await nextTick();
  // The layer keeps the approach altitude (stickyNumber) once OpenSky stops sending baro_altitude.
  live = {
    icao24: 'hgt02',
    latitude: 30,
    longitude: 11,
    altitudeM: 1500,
    onGround: true,
  };
  t.mock.timers.tick(4000);
  await nextTick();
  assert.ok(Math.abs(toLonLatH(ring().positions[0]).lon - 11) < 1e-6, 'moved');
  assert.equal(ring().mode, 'draped');
});

test('an open card drapes the ring of a tracked aircraft parked at an elevated field', async (t) => {
  const draw = fakeDrawPort();
  const plane = { ...flight('hgt03', 30, 10), altitudeM: 1500, onGround: true };
  const live = {
    icao24: 'hgt03',
    latitude: 30,
    longitude: 10,
    altitudeM: 1500,
    onGround: true,
  };
  const { cards } = fixture(
    t,
    [{ ...flightsOn([plane]), module: { getTrackedInfo: () => live } }],
    { useInspector: true, draw },
  );
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'flights', id: plane.id },
    { fly: false, follow: false },
  );
  await nextTick();
  assert.equal(
    draw.set('context-radius-ring').items.get('radius').mode,
    'draped',
  );
});

test('reopening Context keeps a moving vessel ring at its current position', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const draw = fakeDrawPort();
  const records = [
    {
      id: 'v9',
      mmsi: '244000009',
      name: 'SHIP',
      lat: 10,
      lon: 20,
      speedKts: 12,
    },
  ];
  const { cards, close, open, notifyLayers } = fixture(
    t,
    [{ id: 'ais-live-vessels', name: 'Vessels', enabled: true, records }],
    { useInspector: true, draw },
  );
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'ais-live-vessels', id: 'v9' },
    { fly: false, follow: false },
  );
  await nextTick();
  const record = draw.set('context-radius-ring');
  const eastLon = [];
  const set = record.items.set.bind(record.items);
  record.items.set = (k, v) => {
    eastLon.push(toLonLatH(v.positions[24]).lon);
    return set(k, v);
  };
  close();
  await nextTick();
  records[0].lon = 25;
  notifyLayers();
  t.mock.timers.tick(4000);
  await nextTick();
  assert.ok(eastLon.at(-1) > 25, 'the collapsed ring followed the vessel');
  const before = eastLon.length;
  open();
  await nextTick();
  await nextTick();
  const back = eastLon.slice(before).filter((lon) => lon < 22);
  assert.deepEqual(
    back,
    [],
    'no ring write lands back at the stale card position',
  );
});

test('with nothing on and nothing counted yet, the first four worldwide tiles stand with a dash', async (t) => {
  const layer = (id, name) => ({
    id,
    name,
    enabled: false,
    records: [],
    stats: {},
  });
  const { $, cards } = fixture(
    t,
    [
      layer('flights', 'Flights'),
      layer('satellites', 'Satellites'),
      layer('cctv', 'Cameras'),
      layer('ais-live-vessels', 'Vessels'),
      layer('local-firms', 'Active fires'),
    ],
    { fetchImpl: async () => new Response('', { status: 503 }) },
  );
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  await turn();
  await nextTick();
  const tiles = [
    ...document.querySelectorAll(
      '.view-context__tiles--counts .view-context__tile',
    ),
  ];
  assert.deepEqual(
    tiles.map((tile) => tile.dataset.countLayer),
    ['flights', 'satellites', 'cctv', 'ais-live-vessels'],
  );
  for (const tile of tiles) {
    assert.equal(tile.querySelector('strong').textContent, '—');
    assert.ok(tile.classList.contains('view-context__tile--pending'));
  }
  assert.match($('.view-context__label').textContent, /Worldwide, last known/);
});

test('a tile whose layer is on is marked On and opens that layer card at the top, folding the rest', async (t) => {
  const on = (id, name, lat) => ({
    id,
    name,
    enabled: true,
    records: [{ id: `${id}-1`, name: `${name} one`, lat, lon: 0 }],
    stats: { count: 1, lastUpdate: Date.now() },
  });
  const layers = [
    on('flights', 'Flights', 1),
    on('satellites', 'Satellites', 2),
    on('ais-live-vessels', 'Vessels', 3),
  ];
  const fetchImpl = async (url) =>
    String(url).includes('/api/layer-counts')
      ? new Response(
          JSON.stringify({
            now: Date.now(),
            counts: layers.map(({ id }) => ({
              layerId: id,
              count: 100,
              at: Date.now(),
            })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      : new Response('', { status: 503 });
  const { cards } = fixture(t, layers, { fetchImpl });
  cards.setView({ center: { lat: 0, lon: 0 }, heightM: 20_000_000 });
  await settleInspectorIndex();
  await turn();
  await nextTick();
  const tile = (id) =>
    document.querySelector(
      `.view-context__tiles--counts [data-count-layer="${id}"]`,
    );
  const expanded = () =>
    [...document.querySelectorAll('.view-context__blocks .layer-card')].map(
      (card) => [
        card.dataset.layer,
        card.querySelector('[aria-expanded]')?.getAttribute('aria-expanded'),
      ],
    );
  assert.equal(tile('satellites').tagName, 'BUTTON');
  assert.match(tile('satellites').textContent, /\bOn\b/);
  assert.equal(
    tile('satellites').classList.contains('view-context__tile--on'),
    true,
  );
  const order = expanded().map(([id]) => id);
  const scrolled = [];
  const scrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (options) {
    scrolled.push([this, options]);
  };
  t.after(() => {
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
  });
  tile('satellites').click();
  await nextTick();
  await nextTick();
  const focused = document.activeElement;
  assert.ok(
    focused.closest('.view-context__blocks [data-layer="satellites"]'),
    'focus is on the Satellites card',
  );
  const call = scrolled.find(([element]) => element === focused);
  assert.ok(call, 'the focused card is scrolled into view');
  assert.deepEqual(call[1], { block: 'nearest', inline: 'nearest' });
  assert.deepEqual(
    expanded().map(([id]) => id),
    ['satellites', ...order.filter((id) => id !== 'satellites')],
    'the clicked layer leads the list',
  );
  for (const [id, open] of expanded())
    assert.equal(open, String(id === 'satellites'), id);
});
test('Context search does not append remembered rows that miss the query', async (t) => {
  const quake = (id, title, dLon) => ({
    id,
    title,
    name: title,
    place: title,
    lat: HERE.lat,
    lon: HERE.lon + dLon,
    magnitude: 3,
    timeMs: Date.now() - 3600e3,
  });
  const current = [quake('alder', 'Alder quake', 0.1)];
  const seen = [
    quake('birch', 'Birch quake', 3),
    quake('cedar', 'Cedar quake', 4),
  ];
  const { cards } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      module: {
        getAnalystRecords: () => current,
        getSeenRecords: () => [...current, ...seen],
      },
    },
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const ids = () =>
    [...document.querySelectorAll('[data-row-key]')]
      .map((el) => el.getAttribute('data-row-key'))
      .sort();
  contextSearchOpen.value = true;
  contextSearchText.value = 'alder';
  await settleInspectorIndex();
  const alder = ids().filter((key) => /alder|birch|cedar/.test(key));
  contextSearchText.value = 'nomatchxyz';
  await settleInspectorIndex();
  const zero = ids().filter((key) => /birch|cedar|alder/.test(key));
  assert.deepEqual(
    alder,
    ['earthquakes:alder'],
    'a search for Alder lists the Alder row only',
  );
  assert.deepEqual(
    zero,
    [],
    'a search that matches nothing lists no quake rows',
  );
});

test('an On Space Missions tile opens the mission list at the top, and a folded weather layer’s tile is not a button', async (t) => {
  const stats = (count) => ({ count, lastUpdate: Date.now() });
  const { $, cards, pinia } = fixture(
    t,
    [
      flightsOn([flight('near01', HERE.lat, HERE.lon)]),
      { id: 'radio', name: 'Radio', enabled: true, module: radioLayer() },
      {
        id: 'rocket-launches',
        name: 'Space Missions',
        enabled: true,
        records: [],
        stats: stats(3),
      },
      {
        id: 'air-quality',
        name: 'Air Quality',
        enabled: true,
        records: [],
        stats: stats(4),
      },
    ],
    {
      fetchImpl: async (url) =>
        String(url).includes('/api/layer-counts')
          ? Response.json({
              now: Date.now(),
              counts: [{ layerId: 'flights', count: 2, at: Date.now() }],
            })
          : new Response('', { status: 503 }),
    },
  );
  const missions = useSpaceMissionsStore(pinia);
  missions.setEnabled(true);
  missions.publish({
    roster: {
      entries: [1, 2, 3].map((index) => ({
        id: String(index),
        index,
        label: `Mission ${index}`,
      })),
    },
    mission: null,
  });
  cards.setView(localView());
  await settleInspectorIndex();
  assert.equal(
    $('.view-context__blocks').firstElementChild.dataset.listCard,
    'radio',
  );
  const tile = $('[data-count-layer="rocket-launches"]');
  assert.equal(tile.tagName, 'BUTTON');
  tile.click();
  await nextTick();
  await nextTick();
  const first = $('.view-context__blocks').firstElementChild;
  assert.equal(first.dataset.listCard, 'space-missions');
  assert.ok(
    document.activeElement === first.querySelector('h4'),
    'the mission list heading receives focus',
  );
  assert.equal($('[data-count-layer="air-quality"]').tagName, 'DIV');
});

function countLayerGrid(t) {
  const now = Date.now();
  const layers = [...'abcdef'].map((letter, index) => ({
    id: 'lib-' + letter,
    name: 'Layer ' + letter,
    enabled: true,
    records: [{ id: letter, name: letter, ...HERE }],
    stats: { count: index + 1, lastUpdate: now - 1000 * (index + 1) },
  }));
  const scene = fixture(t, layers, {
    fetchImpl: async () => new Response('', { status: 503 }),
  });
  scene.cards.setView(localView());
  return { ...scene, layers, now };
}

test('a layer loaded while a card is open keeps its last loaded count', async (t) => {
  const { $, cards, layers, notifyLayers } = countLayerGrid(t);
  await settleInspectorIndex();
  cards.select({ layerId: layers[0].id, id: 'a' }, { follow: false });
  await nextTick();
  assert.ok(!$('.view-context'));
  layers[0].stats = { count: 21, lastUpdate: Date.now() };
  notifyLayers();
  await nextTick();
  assert.equal(lastLoadedCounts.get(layers[0].id)?.count, 21);
});

test('a focused count tile keeps focus when Smart Layers moves it to another page', async (t) => {
  const { $, pinia } = countLayerGrid(t);
  await settleInspectorIndex();
  $('button[data-count-layer="lib-d"]').focus();
  useSmartLayersStore(pinia).publish({
    enabled: true,
    autoActiveIds: ['lib-d'],
  });
  await settleInspectorIndex();
  assert.equal(
    $('.view-context__tile-page[aria-current="page"]').getAttribute(
      'aria-label',
    ),
    '2',
  );
  assert.equal(document.activeElement.dataset.countLayer, 'lib-d');
});

test('each count tile page dot has a 24 px target', async (t) => {
  contextSearchStyles(t);
  const { $ } = countLayerGrid(t);
  await settleInspectorIndex();
  const pager = $('.view-context__tile-pages');
  const dots = pager.querySelectorAll('.view-context__tile-page');
  assert.equal(dots.length, 2, 'one dot per tile page');
  for (const button of dots) {
    const { width, height, minWidth, minHeight } = getComputedStyle(button);
    const hitWidth = Math.max(
      parseFloat(width) || 0,
      parseFloat(minWidth) || 0,
    );
    const hitHeight = Math.max(
      parseFloat(height) || 0,
      parseFloat(minHeight) || 0,
    );
    assert.ok(
      hitWidth >= 24 && hitHeight >= 24,
      `${button.getAttribute('aria-label')} has a ${hitWidth}×${hitHeight}px target`,
    );
  }
});

test('a new width of the count grid measures it afresh; a new height alone does not', async (t) => {
  const observers = [];
  const RealResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      observers.push(this);
    }
    observe(el) {
      this.targets.add(el);
    }
    unobserve(el) {
      this.targets.delete(el);
    }
    disconnect() {
      this.targets.clear();
    }
  };
  t.after(() => (globalThis.ResizeObserver = RealResizeObserver));
  const { $ } = countLayerGrid(t);
  await settleInspectorIndex();
  const grid = $('.view-context__tiles--counts');
  const resize = (width, height) => {
    for (const observer of observers)
      if (observer.targets.has(grid))
        observer.callback([{ target: grid, contentRect: { width, height } }]);
  };
  resize(360, 400);
  let height = 400;
  Object.defineProperty(grid, 'offsetHeight', {
    configurable: true,
    get: () => height,
  });
  $('[data-tile-step="next"]').click();
  await nextTick();
  await nextTick();
  assert.equal(grid.style.minHeight, '400px');
  height = 200;
  resize(360, 200);
  await nextTick();
  await nextTick();
  assert.equal(
    grid.style.minHeight,
    '400px',
    'the same width keeps the height',
  );
  resize(300, 200);
  await nextTick();
  await nextTick();
  assert.equal(grid.style.minHeight, '200px');
});

test('an unavailable layer’s head shows the state in a language with a long word for it', async (t) => {
  setLocale('de');
  t.after(() => setLocale('en'));
  const { $, cards } = fixture(t, [
    {
      id: 'military-installations',
      name: 'Mapped Installations',
      enabled: true,
      records: [],
      stats: {
        count: 0,
        status: 'unavailable',
        error: 'Temporarily unavailable',
      },
    },
  ]);
  cards.setView({ ...localView(), heightM: 300_000 });
  await settleInspectorIndex();
  assert.equal(
    $('.layer-card[data-layer="military-installations"] strong').textContent,
    'Nicht verfügbar',
  );
});

test("a search hides the count tiles' pager and fold toggle", async (t) => {
  contextSearchStyles(t);
  const { $ } = countLayerGrid(t);
  await settleInspectorIndex();
  contextSearchOpen.value = true;
  contextSearchText.value = 'zzz';
  await nextTick();
  assert.equal(
    getComputedStyle($('.view-context__tile-pages')).display,
    'none',
  );
  assert.equal(
    getComputedStyle($('[data-counts-toggle]').parentElement).display,
    'none',
  );
});

function showPadMission(pinia, pad) {
  const missions = useSpaceMissionsStore(pinia);
  missions.connect({ deselectMission() {} });
  missions.setEnabled(true);
  missions.publish({
    roster: null,
    mission: {
      id: 'one',
      title: 'Mission',
      ...pad,
      scrollRequest: 1,
      replay: { available: false, active: false },
      payloads: [],
      stages: [],
    },
  });
}

test('a mission card over a moving aircraft keeps its ring and overhead anchor on the pad', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const draw = fakeDrawPort();
  const plane = { ...flight('hgt01', 30, 10), altitudeM: 9000 };
  let live = { icao24: 'hgt01', latitude: 30, longitude: 10, altitudeM: 9000 };
  const pad = { lat: 30.2, lon: 10.4 };
  const { cards, pinia } = fixture(
    t,
    [{ ...flightsOn([plane]), module: { getTrackedInfo: () => live } }],
    { useInspector: true, draw },
  );
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'flights', id: plane.id },
    { fly: false, follow: false },
  );
  await nextTick();
  cards.setView(localView(pad));
  const anchors = [];
  const read = cards.inspectorGroup;
  cards.inspectorGroup = (...args) => {
    if (args[2]?.anchor) anchors.push(args[2].anchor);
    return read(...args);
  };
  showPadMission(pinia, pad);
  await nextTick();
  assert.ok(
    anchors.some(
      (anchor) =>
        anchor.lat === pad.lat &&
        anchor.lon === pad.lon &&
        anchor.altitudeM === 0,
    ),
  );
  const checkRing = () => {
    const ring = draw.set('context-radius-ring').items.get('radius');
    assert.equal(ring.mode, 'draped');
    assert.ok(
      Math.abs(greatCircleKm(pad, toLonLatH(ring.positions[24])) - 100) < 1,
    );
  };
  checkRing();
  live = { ...live, longitude: 11 };
  t.mock.timers.tick(4000);
  await nextTick();
  checkRing();
});

test('a selected mission keeps its range ring while Context is collapsed, and loses it once closed', async (t) => {
  const draw = fakeDrawPort();
  const { pinia, close } = fixture(t, [flightsOn([])], {
    useInspector: true,
    draw,
  });
  const radiusWas = contextRadiusVisible.value;
  contextRadiusVisible.value = true;
  const missions = useSpaceMissionsStore(pinia);
  t.after(() => {
    missions.publish({ roster: null, mission: null });
    missions.setEnabled(false);
    missions.connect(null);
    contextRadiusVisible.value = radiusWas;
  });
  showPadMission(pinia, { lat: 30.2, lon: 10.4 });
  await nextTick();
  assert.equal(draw.set('context-radius-ring')?.items.size, 1);
  close();
  await nextTick();
  assert.equal(draw.set('context-radius-ring')?.items.size, 1);
  missions.publish({ roster: null, mission: null });
  await nextTick();
  assert.equal(draw.set('context-radius-ring')?.items.size ?? 0, 0);
});

test('a mission card that covers a street-level photo stops its sequence', async (t) => {
  const { cards, pinia } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [{ id: 'mapillary:1', name: 'Congress Ave', ...HERE }],
      stats: { count: 1 },
    },
  ]);
  const actions = [];
  useStreetLevelStore(pinia).act = (name) => actions.push(name);
  cards.select(
    { layerId: 'street-level', id: 'mapillary:1' },
    { follow: false },
  );
  await nextTick();
  actions.length = 0;
  showPadMission(pinia, HERE);
  await nextTick();
  assert.ok(actions.includes('stopPlayback'));
});

function rememberedSites(id, seen, records = []) {
  return {
    id,
    name: id,
    enabled: true,
    records,
    module: { getSeenRecords: () => seen },
  };
}
const siteNorth = (id, degrees) => ({
  id,
  name: id,
  lat: AIRCRAFT.lat + degrees,
  lon: AIRCRAFT.lon,
});

test('Nearby lists a layer whose one remembered item is not the selected one', async (t) => {
  const { $ } = await selectedFlightWith(t, [
    rememberedSites('weather-cyclones', [siteNorth('One storm', 5)]),
    rememberedSites('local-dams', [{ ...AIRCRAFT, name: 'No id' }]),
  ]);
  assert.match(
    $('.spot-conditions__near [data-layer="weather-cyclones"]').textContent,
    /One storm/,
  );
  assert.ok(!$('.spot-conditions__near [data-layer="local-dams"]'));
});

test('a live row far past the radius does not hide nearer remembered ones', async (t) => {
  const { $ } = await selectedFlightWith(t, [
    rememberedSites(
      'weather-cyclones',
      [siteNorth('Three', 3), siteNorth('Four', 4)],
      [siteNorth('LiveFar', 4.5)],
    ),
  ]);
  const card = $('.spot-conditions__near [data-layer="weather-cyclones"]');
  assert.deepEqual(
    [...card.querySelectorAll('.nearby-lists__name')].map(
      (row) => row.textContent,
    ),
    ['Three', 'Four', 'LiveFar'],
  );
});

test('a remembered item inside the radius is listed in range', async (t) => {
  const { $ } = await selectedFlightWith(t, [
    rememberedSites('weather-cyclones', [siteNorth('Nearby storm', 0.1)]),
  ]);
  const card = $('.spot-conditions__near [data-layer="weather-cyclones"]');
  assert.match(card.textContent, /Nearby storm/);
  assert.equal(card.querySelector('strong').textContent, '1');
  assert.doesNotMatch(card.textContent, /None nearby|Beyond/);
});

test('a remembered item inside the view is listed in view', async (t) => {
  const { $, cards } = fixture(t, [
    rememberedSites('shipwrecks', [
      { id: 'wreck', name: 'Shipwreck', ...HERE },
    ]),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const card = $('.view-context__blocks [data-layer="shipwrecks"]');
  assert.match(card.textContent, /Shipwreck/);
  assert.doesNotMatch(card.textContent, /None in view|Beyond the view/);
});

test("a request for Inspect's overview covers a standalone mission, and Back returns to the mission", async (t) => {
  const { $, pinia } = fixture(t, [flightsOn([])]);
  showPadMission(pinia, HERE);
  await nextTick();
  assert.ok($('#space-mission-panel'));
  const detail = { inspect: true, overview: true };
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, { detail }),
  );
  await nextTick();
  assert.equal(detail.shown, true);
  assert.ok($('.view-context'));
  assertSameNode($('#space-mission-panel'), null);
  assert.equal(useSpaceMissionsStore(pinia).mission.id, 'one');
  $('[data-missions-back]').click();
  await nextTick();
  assert.ok($('#space-mission-panel'));
});

test("Inspect's weather or imagery over a street-level photo stops its sequence", async (t) => {
  const { cards, pinia } = fixture(t, [
    {
      id: 'street-level',
      name: 'Street Level',
      enabled: true,
      records: [{ id: 'mapillary:1', name: 'Congress Ave', ...HERE }],
      stats: { count: 1 },
    },
  ]);
  const actions = [];
  useStreetLevelStore(pinia).act = (name) => actions.push(name);
  cards.select(
    { layerId: 'street-level', id: 'mapillary:1' },
    { follow: false },
  );
  await nextTick();
  actions.length = 0;
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, overview: true },
    }),
  );
  await nextTick();
  assertSameNode(document.querySelector('#entity-card'), null);
  assert.ok(actions.includes('stopPlayback'));
});

for (const [label, inView] of [
  ['one city in view', true],
  ['no city in view', false],
]) {
  test(`Street Level offers the nearest city beyond the view (${label})`, async (t) => {
    const cities = [
      {
        id: 'sl:city:Q1',
        name: 'Nearcity',
        lat: HERE.lat + 1.5,
        lon: HERE.lon,
        images: 10,
      },
      {
        id: 'sl:city:Q2',
        name: 'Farcity',
        lat: HERE.lat + 3,
        lon: HERE.lon,
        images: 5,
      },
      ...(inView
        ? [
            {
              id: 'sl:city:Q3',
              name: 'Incity',
              lat: HERE.lat + 0.2,
              lon: HERE.lon,
              images: 3,
            },
          ]
        : []),
    ];
    const { $, cards } = await fixture(t, [
      {
        id: 'street-level',
        name: 'Street Level',
        enabled: true,
        stats: { count: cities.length, countNoun: 'Cities' },
        module: {
          getAnalystRecords: () => [],
          getRecordsNear: () => [],
          getViewRecords: () => cities,
          getCities: () => cities,
          isCity: (id) => cities.some((city) => city.id === id),
        },
      },
    ]);
    cards.setView(localView());
    for (let i = 0; i < 3; i += 1) {
      await settleInspectorIndex();
      await nextTick();
    }
    const text =
      $('.view-context__block[data-layer="street-level"]')?.textContent || '';
    assert.match(text, /Nearcity/, `card text: ${text}`);
  });
}

test('a remembered item just past the view edge sorts by its distance from the edge', async (t) => {
  const { $, cards } = fixture(t, [
    rememberedSites(
      'shipwrecks',
      [{ id: 'edge', name: 'Edge wreck', lat: HERE.lat + 1.2, lon: HERE.lon }],
      [{ id: 'far', name: 'Far wreck', lat: HERE.lat - 1.5, lon: HERE.lon }],
    ),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const names = $(
    '.view-context__blocks [data-layer="shipwrecks"]',
  ).querySelectorAll('.nearby-lists__name');
  assert.deepEqual(
    [...names].map((el) => el.textContent),
    ['Edge wreck', 'Far wreck'],
  );
});

test('at globe height a point-reading weather layer shows its status', async (t) => {
  const { $, cards } = fixture(t, [
    fieldLayer('wind', 'Wind', () => ({ value: '10 kn' }), {
      stats: { count: 0, lastUpdate: Date.now() },
    }),
  ]);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  const row = $('.view-context__weather-layers [data-layer="wind"]');
  assert.notEqual(
    row.querySelector('.view-context__weather-layer-value').textContent,
    '…',
  );
  assert.match(row.textContent, /Updated/);
  assert.equal(
    row.closest('.view-context__weather').querySelector('h4').textContent,
    'Weather',
  );
  assert.equal(row.querySelector('button, [role="button"]'), null);
  assert.equal($('.view-context__blocks [data-layer="wind"]'), null);
  assert.equal(pointWeatherBlock(), null);
});

test('Inspect shows the active Wind pressure and temperature scales', async (t) => {
  const wind = fieldLayer('wind', 'Wind', () => ({ value: '10 kn' }));
  let overlay = 'pressure';
  wind.module.getParams = () => ({ overlay });
  wind.module.getRowControls = () => {
    const pressure = overlay === 'pressure';
    return {
      legend: [
        { color: '#3577a0', label: pressure ? '980' : '-20' },
        { color: '#ddaa55', label: pressure ? '1040' : '40' },
      ],
      summary: { units: pressure ? 'hPa' : '°C' },
    };
  };
  const { $, cards } = fixture(t, [wind]);
  cards.setView(localView());
  await settleInspectorIndex();
  const scale = () =>
    $(
      '.view-context__weather-layers [data-layer="wind"] .view-context__weather-scale',
    );
  assert.match(scale()?.textContent ?? '', /980 — 1040\shPa/);
  overlay = 'temperature';
  cards.setView(localView({ ...HERE, lat: HERE.lat + 0.1 }));
  await settleInspectorIndex();
  assert.match(scale()?.textContent ?? '', /-20 — 40\s°C/);
});

test('the Inspect weather scale shows units in the active language unless the source supplies them verbatim', async (t) => {
  setLocale('ru');
  t.after(() => setLocale('en'));
  let verbatim = false;
  const wind = fieldLayer('wind', 'Wind', () => ({ value: '10 kn' }));
  wind.module.getRowControls = () => ({
    legend: [
      { color: '#000000', label: '1' },
      { color: '#ffffff', label: '2' },
    ],
    summary: { units: 'km/h', unitsVerbatim: verbatim },
  });
  const { $, cards } = fixture(t, [wind]);
  cards.setView(localView());
  await settleInspectorIndex();
  const scale = () =>
    $(
      '.view-context__weather-layers [data-layer="wind"] .view-context__weather-scale',
    )?.textContent ?? '';
  assert.match(scale(), /км\/ч/);
  verbatim = true;
  cards.setView(localView({ ...HERE, lat: HERE.lat + 0.1 }));
  await settleInspectorIndex();
  assert.match(scale(), /km\/h/);
  assert.doesNotMatch(scale(), /км/);
});

test('a handed-off ring goes when the last layer is turned off from another tab', async (t) => {
  const draw = fakeDrawPort();
  const layer = flightsOn([flight('ring01', 30, 179)]);
  const { $, cards, notifyLayers, pinia } = fixture(t, [layer], {
    useInspector: true,
    draw,
  });
  const beforeVisible = contextRadiusVisible.value;
  const pinned = usePinnedStore(pinia);
  t.after(() => {
    contextRadiusVisible.value = beforeVisible;
    pinned.unpin('flights:ring01');
    pinned.clearNotice();
  });
  contextRadiusVisible.value = true;
  cards.select(
    { layerId: 'flights', id: 'ring01' },
    { fly: false, follow: false },
  );
  await nextTick();
  $('.entity-card__action--pin').click();
  await nextTick();
  $('#context-tab-pinned').click();
  await nextTick();
  assert.equal(draw.set('context-radius-ring')?.items.size, 1);
  layer.enabled = false;
  notifyLayers({ type: 'visibility', layerId: 'flights', enabled: false });
  await nextTick();
  assert.equal(draw.set('context-radius-ring'), undefined);
});

test('Inspect reads point values at the settled view while the camera moves', async (t) => {
  const points = [];
  const { cards } = fixture(t, [
    fieldLayer('wind', 'Wind', (lat, lon) => {
      points.push([lat, lon]);
      return { value: '10 kn' };
    }),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  points.length = 0;
  const moved = {
    ...localView(),
    center: { lat: HERE.lat + 1, lon: HERE.lon + 1 },
  };
  cards.setView(moved, { settled: false });
  await nextTick();
  assert.ok(points.every(([lat]) => lat !== moved.center.lat));
  cards.setView(moved);
  await settleInspectorIndex();
  assert.ok(
    points.some(
      ([lat, lon]) => lat === moved.center.lat && lon === moved.center.lon,
    ),
  );
});

test('a model US AQI under a pollutant view shows no concentration scale', async (t) => {
  let offLegend = false;
  const air = fieldLayer('air-quality', 'Air quality', () => ({
    value: 'US AQI 80',
    model: true,
    offLegend,
  }));
  air.module.getRowControls = () => ({
    legend: [
      { color: '#111111', label: '0' },
      { color: '#ffffff', label: '100' },
    ],
    summary: { units: 'µg/m³' },
  });
  const { $, cards, notifyLayers } = fixture(t, [air]);
  cards.setView(localView());
  await settleInspectorIndex();
  const row = () =>
    $('.view-context__weather-layers [data-layer="air-quality"]');
  assert.ok(row().querySelector('.view-context__weather-scale i'));
  offLegend = true;
  notifyLayers();
  await nextTick();
  assertSameNode(row().querySelector('.view-context__weather-scale i'), null);
  assert.doesNotMatch(row().textContent, /µg\/m³/);
});

const panelReadOptions = () => ({
  hazards: async () => ({ rows: [], failed: [] }),
  waitMs: 50,
  lastLoaded: { recent: () => null },
});

test('the assistant export reports a card hidden by the Pinned tab as hidden', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7), flight('test02', 30.4, -97.7)]),
  ]);
  const pinned = usePinnedStore(pinia);
  t.after(() => {
    for (const p of [...pinned.pins]) pinned.unpin(p.key);
  });
  cards.setView(localView());
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  $('.entity-card__action--pin').click();
  await nextTick();
  $('#context-tab-pinned').click();
  await nextTick();
  assert.equal(Boolean($('#entity-card')), false, 'card hidden on Pinned');
  const panel = await readPanelContext(cards, panelReadOptions());
  assert.equal(panel.shows, 'hidden');
});

test('the assistant export reports a folded Context as hidden', async (t) => {
  const { $, cards, close } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  cards.setView(localView());
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  close();
  await nextTick();
  const panel = await readPanelContext(cards, panelReadOptions());
  assert.equal(panel.shows, 'hidden');
});

test('search text hidden by another tab is not exported', async (t) => {
  const { $, cards, pinia } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  const pinned = usePinnedStore(pinia);
  t.after(() => {
    for (const p of [...pinned.pins]) pinned.unpin(p.key);
  });
  cards.setView(localView());
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  $('.entity-card__action--pin').click();
  await nextTick();
  cards.clear();
  await nextTick();
  contextSearchOpen.value = true;
  contextSearchText.value = '12 Private Lane';
  await nextTick();
  assert.ok($('.context-search'), 'search field shows on Inspect');
  $('#context-tab-pinned').click();
  await nextTick();
  const panel = await readPanelContext(cards, panelReadOptions());
  assert.equal(panel.shows, 'hidden');
  assert.ok(!JSON.stringify(panel).includes('Private Lane'));
});

test('the view export reads satellites over the overhead range in a sky-only view', async (t) => {
  const satellitesRow = {
    id: 'satellites',
    name: 'Satellites',
    enabled: true,
    stats: { count: 1, lastUpdate: Date.now() },
    module: {
      getAnalystRecords: () => [
        {
          noradId: '1',
          name: 'Centre satellite',
          lat: HERE.lat - 0.5,
          lon: HERE.lon,
        },
      ],
    },
  };
  const { $, cards } = fixture(t, [satellitesRow]);
  setOverheadRangeKm(250);
  cards.setView({
    center: HERE,
    eye: HERE,
    rect: { west: -99, east: -96, south: HERE.lat - 1, north: HERE.lat + 1 },
    heightM: 2_000,
    groundFootprint: false,
  });
  await settleInspectorIndex();
  const panel = await readPanelContext(cards, panelReadOptions());
  const sat = panel.view.layers.find((g) => g.layerId === 'satellites');
  assert.ok(
    sat && (sat.count >= 1 || sat.items.length >= 1 || sat.beyond.length >= 1),
    'export omits the satellite Inspect lists',
  );
});

test('an open search is exported as searchActive, without its text', async (t) => {
  const { cards } = fixture(t, [flightsOn([])]);
  cards.setView(localView());
  contextSearchOpen.value = true;
  contextSearchText.value = '12 Private Lane';
  await nextTick();
  const panel = await readPanelContext(cards, panelReadOptions());
  assert.equal(panel.searchActive, true);
  assert.ok(!JSON.stringify(panel).toLowerCase().includes('private lane'));
});

const requestOverview = () =>
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, overview: true },
    }),
  );

test('an explicit card request under a mission and the overview shows the mission', async (t) => {
  const { imageryInInspect } = await import('./contextLists.js');
  imageryInInspect.value = true;
  t.after(() => {
    imageryInInspect.value = false;
  });
  const { cards, pinia } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  showPadMission(pinia, HERE);
  const missions = useSpaceMissionsStore(pinia);
  missions.connect({ deselectMission: () => missions.publish(null) });
  await nextTick();
  assert.equal(cards.panelSurface, 'mission');
  requestOverview();
  await nextTick();
  assert.equal(cards.panelSurface, 'view');
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, card: true },
    }),
  );
  await nextTick();
  assert.equal(cards.panelSurface, 'mission');
});

test('a globe pick of the same mission brings it back from the overview', async (t) => {
  const { imageryInInspect } = await import('./contextLists.js');
  imageryInInspect.value = true;
  t.after(() => {
    imageryInInspect.value = false;
  });
  const { $, cards, pinia } = fixture(t, [flightsOn([])]);
  showPadMission(pinia, HERE);
  await nextTick();
  assert.equal(cards.panelSurface, 'mission');
  requestOverview();
  await nextTick();
  assert.equal(cards.panelSurface, 'view');
  document.dispatchEvent(
    new CustomEvent(CONTEXT_MISSIONS_EVENT, { detail: { keepFollow: false } }),
  );
  await nextTick();
  await nextTick();
  assert.equal(
    cards.panelSurface,
    'mission',
    'globe pick of the mission left the overview in front',
  );
  assert.ok($('#space-mission-panel'));
});

test('a same-camera reveal brings the camera card back from the overview', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards } = fixture(t, [
    { id: 'cctv', name: 'Cameras', enabled: true, records: [camera] },
  ]);
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  await nextTick();
  assert.ok($('.camera-list--detail'));
  requestOverview();
  await nextTick();
  await nextTick();
  assert.ok(!$('.camera-list--detail'));
  globalThis.dispatchEvent(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, card: true },
    }),
  );
  await nextTick();
  await nextTick();
  assert.ok($('.camera-list--detail'), 'the camera detail is back');
});

test('the overview over a focused mission control moves focus to its Back', async (t) => {
  const { imageryInInspect } = await import('./contextLists.js');
  imageryInInspect.value = true;
  t.after(() => {
    imageryInInspect.value = false;
  });
  const { $, cards, pinia } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
  ]);
  cards.select({ layerId: 'flights', id: 'test01' }, { follow: false });
  await nextTick();
  showPadMission(pinia, HERE);
  await nextTick();
  const back = $('#space-mission-panel [data-missions-back]');
  assert.ok(back, 'mission back button');
  back.focus();
  assertSameNode(document.activeElement, back);
  requestOverview();
  await nextTick();
  await nextTick();
  await turn();
  assert.equal(back.isConnected, false, 'mission detail unmounted');
  const active = document.activeElement;
  assert.ok(
    active &&
      active !== document.body &&
      active.isConnected &&
      active.closest('#global-context-panel'),
    'focus fell out of Context',
  );
  assert.ok(active.matches('#context-tab-view > [data-missions-back]'));
});

test('the overview over a selected mission shows the Space Missions roster', async (t) => {
  const { imageryInInspect } = await import('./contextLists.js');
  imageryInInspect.value = true;
  t.after(() => {
    imageryInInspect.value = false;
  });
  const { $, cards, pinia } = fixture(t, [flightsOn([])]);
  const missions = useSpaceMissionsStore(pinia);
  missions.connect({
    deselectMission() {},
    selectMissionAt() {},
    rosterReset() {},
  });
  missions.setEnabled(true);
  missions.publish({
    roster: {
      entries: [
        { id: 'one', index: 0, label: 'Mission One', date: '2026-12-01' },
        { id: 'two', index: 1, label: 'Mission Two', date: '2026-12-02' },
      ],
    },
    mission: {
      id: 'one',
      title: 'Mission One',
      ...HERE,
      scrollRequest: 1,
      replay: { available: false, active: false },
      payloads: [],
      stages: [],
    },
  });
  await nextTick();
  assert.equal(cards.panelSurface, 'mission');
  requestOverview();
  await nextTick();
  await nextTick();
  assert.equal(cards.panelSurface, 'view');
  const roster = $('#space-missions') || $('.nearby-missions');
  assert.ok(roster, 'roster card rendered');
  assert.ok(!roster.querySelector('.context-list-card__detail'));
  assert.equal(roster.querySelectorAll('[data-list-key]').length, 2);
  roster.querySelector('[data-list-key="one"]').click();
  await nextTick();
  assert.equal(cards.panelSurface, 'mission');
});

test('the enlarged camera view stays open under the Inspect overview and after Back', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards, pinia } = fixture(t, [
    { id: 'cctv', name: 'Cameras', enabled: true, records: [camera] },
  ]);
  const cctv = useCctvStore(pinia);
  cctv.publish(
    presentCctvPanel({ enabled: true, activeCameraId: 'cam1' }, true),
  );
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  cctv.setFrame({ cameraId: 'cam1', src: '/frame/cam1.jpg' });
  await nextTick();
  await nextTick();
  $('.cctv-preview__expand').click();
  await nextTick();
  const popup = document.querySelector('.cctv-popup');
  assert.ok(popup);
  requestOverview();
  await nextTick();
  assertSameNode($('.camera-list--detail'), null);
  assert.ok(popup.isConnected);
  $('#context-tab-view > [data-missions-back]').click();
  await nextTick();
  assert.ok($('.camera-list--detail'));
  assertSameNode(document.querySelector('.cctv-popup'), popup);
});

const pointWeatherBlock = () =>
  document.querySelector(
    '.view-context__weather:not(.view-context__weather--globe)',
  );

test('at Country band the view shows no point weather until a camera opens in it', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards } = fixture(t, [
    flightsOn([flight('a1', HERE.lat, HERE.lon)]),
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
      },
    },
  ]);
  cards.setView({ ...localView(), heightM: 1_000_000 });
  await settleInspectorIndex();
  assert.equal(cards.scopeTier.band, 2, 'a Country band view');
  assert.equal(Boolean(pointWeatherBlock()), false, 'no point weather');
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  await nextTick();
  assert.ok(
    $('#entity-card [data-card-weather] .view-context__weather'),
    'the camera card names a place: its weather shows',
  );
  assert.ok(pointWeatherBlock());
});

test('a camera card opened at globe view shows no point weather', async (t) => {
  const camera = { id: 'cam1', name: 'I-35 @ 12th', lat: 30.27, lon: -97.73 };
  const { $, cards } = fixture(t, [
    {
      id: 'cctv',
      name: 'Cameras',
      enabled: true,
      records: [camera],
      module: {
        frameUrlForCamera: (id) => ({
          url: `/frame/${id}.jpg`,
          refreshMs: 10_000,
        }),
      },
    },
  ]);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  assert.equal(cards.scopeTier.globe, true, 'a globe view');
  cards.select({ layerId: 'cctv', id: 'cam1' }, { fly: false });
  await nextTick();
  await nextTick();
  assert.ok($('#entity-card'), 'the camera card is open');
  assert.equal(
    Boolean(
      $(
        '#entity-card .spot-conditions__weather-now, #entity-card .spot-conditions__weather-wait',
      ),
    ),
    false,
    'no point reading in a camera card at globe view',
  );
  assert.equal(Boolean(pointWeatherBlock()), false);
});

test('from Regional band down the view shows point weather', async (t) => {
  const { cards } = fixture(t, [flightsOn([flight('a1', HERE.lat, HERE.lon)])]);
  for (const heightM of [300_000, 40_000]) {
    cards.setView({ ...localView(), heightM });
    await settleInspectorIndex();
    assert.ok(cards.scopeTier.band >= 3, 'Regional band or nearer');
    assert.ok(pointWeatherBlock(), `point weather at ${heightM} m`);
  }
});

test('Globe Inspect opens cyclone advisories under Layers even when both storms are out of view', async (t) => {
  const storms = [
    { id: 'cyclone:first', name: 'Storm One', lat: -15, lon: 120 },
    { id: 'cyclone:second', name: 'Storm Two', lat: -25, lon: 112 },
  ];
  const { $, cards, picked } = fixture(t, [
    {
      id: 'weather-cyclones',
      name: 'Cyclone advisories',
      enabled: true,
      stats: { count: 2, lastUpdate: Date.now() },
      records: storms,
      module: { getSeenRecords: () => storms, pickById: () => true },
    },
    flightsOn([flight('f1', HERE.lat, HERE.lon)]),
    { id: 'satellites', name: 'Satellites', enabled: true, records: [] },
  ]);
  cards.setView({ center: HERE, heightM: 18_000_000 });
  await settleInspectorIndex({ fold: true });
  assert.ok(cards.scopeTier.globe);
  assert.equal(
    $('.view-context__weather-layers [data-layer="weather-cyclones"]'),
    null,
  );
  const stormCard = $('.view-context__blocks [data-layer="weather-cyclones"]');
  assert.match(
    stormCard.getAttribute('aria-label'),
    /Cyclone advisories · Loaded · 2/,
  );
  const toggle = stormCard.querySelector('.layer-card__toggle');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.click();
  await nextTick();

  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  const rows = [...stormCard.querySelectorAll('.nearby-lists [data-row-key]')];
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /Storm One/);
  assert.match(rows[1].textContent, /Storm Two/);
  rows[0].click();
  await nextTick();
  assert.equal(cards.card?.identity.id, 'cyclone:first');
  assert.deepEqual(picked, ['weather-cyclones:cyclone:first']);
  assert.ok($('#entity-card'));
});

test('layer cards keep the priority layers first, then panel order, whatever their counts', async (t) => {
  const near = (id, i) => ({
    id: `${id}${i}`,
    lat: HERE.lat + i * 0.01,
    lon: HERE.lon,
  });
  const { cards } = fixture(t, [
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      enabled: true,
      stats: { count: 2 },
      records: [0, 1].map((i) => near('q', i)),
    },
    {
      id: 'dams',
      name: 'Dams',
      enabled: true,
      stats: { count: 6 },
      records: [0, 1, 2, 3, 4, 5].map((i) => near('d', i)),
    },
    flightsOn([flight('a1', HERE.lat, HERE.lon)]),
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const order = [
    ...document.querySelectorAll('.view-context .layer-card[data-layer]'),
  ].map((card) => card.dataset.layer);
  assert.deepEqual(
    order.filter((id) => ['flights', 'earthquakes', 'dams'].includes(id)),
    ['flights', 'earthquakes', 'dams'],
  );
});

test('Inspect and the assistant keep overhead-only, empty and remembered-only cards in layer order', async (t) => {
  const { $, cards } = fixture(t, [
    { id: 'volcanoes', name: 'Volcanoes', enabled: true, records: [] },
    rememberedSites('earthquakes', [siteNorth('q1', 2)]),
    {
      id: 'dams',
      name: 'Dams',
      enabled: true,
      records: [{ id: 'd1', name: 'Local dam', ...HERE }],
    },
    flightsOn([
      {
        ...flight('above', HERE.lat, HERE.lon),
        altitudeM: 9000,
        onGround: false,
      },
    ]),
  ]);
  cards.setView({ ...localView(), heightM: 60_000 });
  await settleInspectorIndex();

  const [flights, quakes] = cards.inspectorGroups(['flights', 'earthquakes'], {
    list: true,
    overheadRadius: overheadRangeKm.value,
  });
  assert.equal(flights.items.length, 0);
  assert.equal(flights.beyond.length, 0);
  assert.equal(flights.overhead.count, 1);
  assert.equal(quakes.items.length, 0);
  assert.equal(quakes.beyond.length, 0);
  const card = $('.layer-card[data-layer="earthquakes"]');
  assert.equal(
    card.querySelector('.layer-card__divider').textContent,
    'Beyond the view',
  );
  assert.ok(card.querySelector('[data-row-key="earthquakes:q1"]'));
  assert.ok($('.layer-card--empty[data-layer="volcanoes"]'));

  const { view } = await readPanelContext(cards, panelReadOptions());
  const list = (id) => view.layers.find((layer) => layer.layerId === id);
  assert.equal(list('flights').scope, 'overhead');
  assert.equal(list('earthquakes').beyond.length, 1);
  assert.equal(list('dams').scope, 'view');
  assert.equal(list('dams').items.length, 1);
  const expected = ['flights', 'volcanoes', 'earthquakes', 'dams'];
  const order = [
    ...document.querySelectorAll('.view-context .layer-card[data-layer]'),
  ].map((card) => card.dataset.layer);
  assert.deepEqual(order, expected, 'Inspect');
  assert.deepEqual(
    view.layers.map((layer) => layer.layerId),
    expected,
    'assistant',
  );
});

test('worldwide versus loaded: the headline keeps its Total label beside a Loaded breakdown', async (t) => {
  const ten = Array.from({ length: 10 }, (_, i) =>
    flight(`f${i}`, HERE.lat + i * 0.01, HERE.lon),
  );
  const { $, cards, pinia } = fixture(t, [flightsOn(ten)]);
  const counts = useLayerCountsStore(pinia);
  counts.publish({ ...counts.state, counts: { flights: { count: 1000 } } });
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  const block = $('.view-context__block[data-layer="flights"]');
  assert.equal(block.querySelector('strong').textContent, '1,000');
  assert.ok(
    block.querySelector('.view-context__bar'),
    'a breakdown of the loaded sample shows',
  );
  assert.equal(
    block.querySelector('.view-context__count-unit')?.textContent,
    'Loaded',
  );
  assert.equal(
    block.querySelector('.layer-card__scope')?.textContent,
    'Total',
    'the 1,000 is labelled as the worldwide total',
  );
});

test('Inspect shows no Recent Imagery card while its readout is in its run', async (t) => {
  const { imageryInInspect } = await import('./contextLists.js');
  imageryInInspect.value = true;
  t.after(() => {
    imageryInInspect.value = false;
  });
  const { cards } = fixture(t, [
    {
      id: 'recent-imagery',
      name: 'Recent Imagery',
      enabled: true,
      stats: { lastUpdate: Date.now() },
      module: { supportsAnalystRecords: false, getValueAt: () => null },
    },
  ]);
  cards.setView({ center: HERE, heightM: 20_000_000 });
  await settleInspectorIndex();
  await nextTick();
  const inInspect = document.querySelectorAll(
    '.view-context .view-context__imagery, [data-layer-id="recent-imagery"], .view-context__block[data-layer="recent-imagery"]',
  ).length;
  assert.equal(inInspect, 0, 'its readout is its run’s, not a card in Inspect');
});

test('a search with Recent Imagery in Inspect adds no Recent Imagery item card', async (t) => {
  const { imageryInInspect } = await import('./contextLists.js');
  imageryInInspect.value = true;
  t.after(() => {
    imageryInInspect.value = false;
  });
  const imagery = {
    id: 'recent-imagery',
    name: 'Recent Imagery',
    enabled: true,
    records: [],
    stats: { lastUpdate: Date.now() },
  };
  const { $, cards } = fixture(t, [
    flightsOn([flight('test01', 30.3, -97.7)]),
    imagery,
  ]);
  cards.setView(localView());
  await settleInspectorIndex();
  const ids = () =>
    [...document.querySelectorAll('.layer-card[data-layer]')].map(
      (el) => el.dataset.layer,
    );
  const browse = ids();
  contextSearchOpen.value = true;
  contextSearchText.value = 'test';
  await settleInspectorIndex();
  const search = ids();
  assert.equal(search.includes('recent-imagery'), false);
});

test('countNear reports settled zero, loading, unavailable and uncovered feeds separately', async (t) => {
  const flights = flightsOn([], { lastUpdate: null });
  const ships = {
    id: 'ais-live-vessels',
    name: 'Live Vessels',
    enabled: true,
    stats: {
      count: 0,
      lastUpdate: Date.now(),
      loadedCountArea: { lat: 1.29, lon: 103.85, radiusKm: 100 },
    },
  };
  const { cards, notifyLayers } = fixture(t, [flights, ships]);
  setContextRadiusKm(25);
  assert.ok(cards.select(placeIdentity({ name: 'Austin', ...HERE })));
  const count = () => cards.countNear('flights');
  assert.equal(count().state, 'loading');
  flights.stats = { count: 0, status: 503 };
  notifyLayers();
  assert.equal(count().state, 'unavailable');
  flights.enabled = false;
  flights.stats = { count: 0, lastUpdate: Date.now() };
  notifyLayers();
  assert.equal(count().state, 'unavailable');
  flights.enabled = true;
  notifyLayers();
  assert.deepEqual(count(), {
    state: 'count',
    value: 0,
    radius: 25,
    label: 'Austin',
  });
  // The vessels' loaded area is at Singapore, not around Austin.
  assert.equal(cards.countNear(ships.id).state, 'not-loaded');
  ships.stats.keyRequired = true;
  assert.equal(cards.countNear(ships.id).state, 'unavailable');
  ships.stats.keyRequired = false;
  ships.stats.loadedCountArea = { ...HERE, radiusKm: 10 };
  assert.equal(
    cards.countNear(ships.id).state,
    'unavailable',
    'moving cannot make the loaded radius larger than the requested radius',
  );
  ships.stats.loadedCountArea = { ...HERE, lat: HERE.lat + 0.2, radiusKm: 30 };
  assert.equal(
    cards.countNear(ships.id).state,
    'not-loaded',
    'the whole circle must be covered',
  );
  ships.stats.loadedCountArea = { ...HERE, radiusKm: 30 };
  assert.equal(cards.countNear(ships.id).value, 0);
  ships.stats.loadedCountArea = undefined;
  assert.equal(cards.countNear(ships.id).state, 'unavailable');
  ships.stats.loadedCountArea = { ...HERE, radiusKm: 30 };
  ships.stats.partial = true;
  assert.equal(cards.countNear(ships.id).state, 'unavailable');
  flights.stats = {
    ...flights.stats,
    source: 'adsb.lol',
    loadedCountArea: { lat: 40, lon: -70, radiusKm: 463 },
  };
  assert.equal(
    count().state,
    'not-loaded',
    'panning does not change the applied fallback area',
  );
  flights.stats = {
    ...flights.stats,
    stale: true,
    loadedCountArea: { ...HERE, radiusKm: 463 },
  };
  assert.equal(
    count().state,
    'unavailable',
    'a stale fallback cannot certify zero',
  );
  flights.stats = {
    ...flights.stats,
    stale: false,
    source: 'OpenSky',
    loadedCountArea: undefined,
  };
  cards.setView(localView());
  await settleInspectorIndex();
  assert.equal(cards.countNear('flights').value, 0);
});

test('a strict FIRMS count checks raw confidence and excludes the FRP boundary and unknown readings', (t) => {
  const fires = {
    id: 'local-firms',
    name: 'Active Fires',
    enabled: true,
    stats: { count: 5, lastUpdate: Date.now() },
    records: [
      { frp: 20, confidence: 0.9 },
      { frp: 20.1, confidence: 0.9 },
      { frp: 90, confidence: 0.3 },
      { frp: 90, confidence: null },
      { frp: null, confidence: 0.9 },
    ].map((record, index) => ({ ...HERE, id: String(index), ...record })),
  };
  const { cards } = fixture(t, [fires]);
  assert.ok(cards.select(placeIdentity({ name: 'Austin', ...HERE })));
  const layer = cards.layerModule(fires.id);
  layer.getParams = () => ({ confidence: 'high', minFrp: 20 });
  layer.getNearbyContextPoints = () => ({
    points: fires.records,
    recordForPoint: (point) => ({ ...point, confidence: 'Display label' }),
  });
  setContextRadiusKm(25);
  const report = cards.countNear(fires.id, { minFrpExclusive: 20 });
  assert.equal(report.state, 'count');
  assert.equal(report.value, 1);
  assert.equal(report.items[0].identity.record.frp, 20.1);
  assert.equal(report.items[0].identity.record.confidence, 'Display label');
  delete layer.getNearbyContextPoints;
  layer.getAnalystRecords = () => {
    throw new Error('read failed');
  };
  assert.equal(
    cards.countNear(fires.id, { minFrpExclusive: 20 }).state,
    'unavailable',
  );
});

test('countNear uses a selected entity as the center and leaves it out of its own layer', async (t) => {
  const flights = flightsOn([
    flight('alpha', HERE.lat, HERE.lon),
    flight('bravo', HERE.lat + 0.1, HERE.lon),
  ]);
  const { cards } = fixture(t, [flights]);
  setContextRadiusKm(25);
  assert.ok(cards.select({ layerId: 'flights', id: 'alpha' }));
  assert.equal(cards.countNear('flights').value, 1);
  assert.equal(cards.card.identity.id, 'alpha');
});

test('the phone Omnibar selects Austin without giving up focus, then shows the same Nearby count as Context', async (t) => {
  document.body.classList.add('mobile-shell');
  t.after(() => document.body.classList.remove('mobile-shell'));
  const flights = flightsOn(
    [
      { ...flight('alpha', HERE.lat, HERE.lon), onGround: false },
      flight('bravo', HERE.lat + 0.1, HERE.lon),
      flight('far', HERE.lat + 10, HERE.lon),
    ],
    { count: 3 },
  );
  flights.enabled = false;
  const asks = [];
  let photonAsked;
  const asked = new Promise((resolve) => {
    photonAsked = resolve;
  });
  const { $, cards, pinia, flown, notifyLayers } = fixture(t, [flights], {
    useInspector: false,
    openPanel({ reveal }) {
      if (reveal) document.getElementById('gev-omnibar-input')?.blur();
    },
    fetchImpl: async (url) => {
      const q = new URL(String(url), 'http://localhost').searchParams.get('q');
      if (!q) return new Response('', { status: 503 });
      asks.push(q);
      photonAsked();
      return Response.json({
        features: [
          {
            geometry: { type: 'Point', coordinates: [HERE.lon, HERE.lat] },
            properties: {
              name: 'Austin',
              country: 'United States',
              countrycode: 'us',
              osm_key: 'place',
              osm_value: 'city',
            },
          },
        ],
      });
    },
  });
  setContextRadiusKm(25);
  setOverheadRangeKm(25);
  cards.setView(localView({ lat: 47, lon: 2 }));
  const switches = [];
  const navigate = t.mock.fn(async () => ({ ok: true }));
  const omnibar = useOmnibarStore(pinia);
  omnibar.connect({
    layers: () => [flights],
    setLayer(id, enabled) {
      switches.push([id, enabled]);
      flights.enabled = enabled;
      flights.stats = { count: 0, loading: true };
      notifyLayers();
      return true;
    },
  });
  omnibar.connectRunner(navigate);
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(Omnibar).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const input = $('#gev-omnibar-input');
  input.focus();
  input.value = 'how many flights near Austin?';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  );
  // The count row; Ask GEV leads while the answer only offers a layer.
  const row = () =>
    [...document.querySelectorAll('#gev-omnibar-list .omnibar-item')].find(
      (item) => !item.classList.contains('omnibar-item--ask'),
    );
  await asked;
  await until(() => cards.card);
  assert.equal(cards.card?.title, 'Austin');
  assert.equal(document.activeElement, input);
  assert.deepEqual(asks, ['Austin']);
  assert.deepEqual(flown, []);
  assert.equal(navigate.mock.callCount(), 0);
  assert.deepEqual(switches, []);
  assert.match(row().textContent, /Turn on Live Flights to count/);
  row().click();
  await nextTick();
  assert.deepEqual(switches, [['flights', true]]);
  assert.match(row().textContent, /Loading/);
  flights.stats = {
    count: 3,
    lastUpdate: Date.now(),
    source: 'adsb.lol',
    loadedCountArea: { lat: 47, lon: 2, radiusKm: 463 },
  };
  notifyLayers();
  await settleInspectorIndex();
  assert.match(row().textContent, /Open Austin to count/);
  row().click();
  await nextTick();
  assert.equal(navigate.mock.callCount(), 1);
  assert.equal(
    input.value,
    'how many flights near Austin?',
    'keep the answer open while coverage catches up',
  );
  flights.stats.loadedCountArea = { ...HERE, radiusKm: 463 };
  notifyLayers();
  await settleInspectorIndex();
  const tile = $('.spot-conditions .layer-card[data-layer="flights"] strong');
  assert.equal(tile?.textContent, '2');
  assert.match(
    row().textContent,
    new RegExp(
      `Live Flights: ${tile.textContent} items within 25 km of Austin`,
    ),
  );
  assert.equal(navigate.mock.callCount(), 1);
  row().click();
  await nextTick();
  assert.deepEqual(navigate.mock.calls[1].arguments.slice(0, 1), [
    'fly_to_location',
  ]);
  assert.equal(navigate.mock.calls[1].arguments[1].latitude, HERE.lat);
  assert.equal(navigate.mock.calls[1].arguments[1].longitude, HERE.lon);
  // Framed as the city it is, at its own scale.
  const types = photonResultTypes({ osm_key: 'place', osm_value: 'city' });
  assert.ok(types.length);
  assert.deepEqual(navigate.mock.calls[1].arguments[1].placeTypes, types);
});

/**
 * Photon's answer for Austin, as the Omnibar's place lookup reads it;
 * `asked` settles once the lookup was sent.
 */
function austinPhoton() {
  let sent;
  const asked = new Promise((resolve) => {
    sent = resolve;
  });
  const fetchImpl = async (url) => {
    const q = new URL(String(url), 'http://localhost').searchParams.get('q');
    if (!q) return new Response('', { status: 503 });
    sent();
    return Response.json({
      features: [
        {
          geometry: { type: 'Point', coordinates: [HERE.lon, HERE.lat] },
          properties: {
            name: 'Austin',
            country: 'United States',
            countrycode: 'us',
            osm_key: 'place',
            osm_value: 'city',
          },
        },
      ],
    });
  };
  return { fetchImpl, asked };
}

/** The Omnibar mounted over a Context fixture; `type` enters a line. */
function mountOmnibar(t, { $, pinia }, controls) {
  resetPlaceSuggestions();
  const omnibar = useOmnibarStore(pinia);
  omnibar.connect(controls);
  omnibar.connectRunner(async () => ({ ok: true }));
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(Omnibar).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const input = $('#gev-omnibar-input');
  return async (line) => {
    input.focus();
    input.value = line;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
  };
}

/** Event-loop turns, each with a Vue flush, until `done()` holds. */
async function ticksUntil(done) {
  while (!done()) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  }
}

test('the Omnibar shows Loading while Cameras turn on, then opens the camera list near Austin', async (t) => {
  const cameras = {
    id: 'cctv',
    name: 'Cameras',
    enabled: false,
    records: [{ id: 'cam1', name: 'I-35 @ 12th', ...HERE }],
  };
  const photon = austinPhoton();
  const context = fixture(t, [cameras], {
    useInspector: false,
    fetchImpl: photon.fetchImpl,
  });
  const shown = [];
  const listen = (event) => {
    if (event.detail?.camerasNear) shown.push(event.detail.camerasNear);
  };
  globalThis.addEventListener(CONTEXT_SHOW_VIEW_EVENT, listen);
  t.after(() =>
    globalThis.removeEventListener(CONTEXT_SHOW_VIEW_EVENT, listen),
  );
  const switches = [];
  let finish;
  const type = mountOmnibar(t, context, {
    layers: () => [cameras],
    setLayer(id, enabled) {
      switches.push([id, enabled]);
      return new Promise((resolve) => {
        finish = () => {
          cameras.enabled = enabled;
          context.notifyLayers();
          resolve(true);
        };
      });
    },
  });
  await type('Open the public camera list near Austin');
  await photon.asked;
  await ticksUntil(() => switches.length);
  await nextTick();
  assert.deepEqual(switches, [['cctv', true]]);
  assert.deepEqual(shown, []);
  assert.match(
    document.querySelector('#gev-omnibar-list .omnibar-item--count-near-select')
      ?.textContent ?? '',
    /Loading/,
  );
  finish();
  await ticksUntil(() => shown.length);
  assert.equal(cameras.enabled, true);
  assert.deepEqual(shown, [{ name: 'Austin', lat: HERE.lat, lon: HERE.lon }]);
});

test('a refused Cameras switch opens no camera list', async (t) => {
  const cameras = {
    id: 'cctv',
    name: 'Cameras',
    enabled: false,
    records: [{ id: 'cam1', name: 'I-35 @ 12th', ...HERE }],
  };
  const photon = austinPhoton();
  const context = fixture(t, [cameras], {
    useInspector: false,
    fetchImpl: photon.fetchImpl,
  });
  const shown = [];
  const listen = (event) => {
    if (event.detail?.camerasNear) shown.push(event.detail.camerasNear);
  };
  globalThis.addEventListener(CONTEXT_SHOW_VIEW_EVENT, listen);
  t.after(() =>
    globalThis.removeEventListener(CONTEXT_SHOW_VIEW_EVENT, listen),
  );
  const type = mountOmnibar(t, context, {
    layers: () => [cameras],
    setLayer: () => false,
  });
  await type('Open the public camera list near Austin');
  await photon.asked;
  const error = () => document.getElementById('omnibar-error')?.textContent;
  await ticksUntil(() => error());
  assert.deepEqual(shown, []);
  assert.equal(error(), 'Unable to complete this action. Please try again.');
});

test('the Omnibar filters high-confidence fire detections above 20 MW near Austin and lists them', async (t) => {
  const params = {};
  const fires = {
    id: 'local-firms',
    name: 'Active Fires',
    enabled: false,
    records: [],
    stats: { count: 0, lastUpdate: null },
    module: {
      getParams: () => ({ ...params }),
      setParams: (next) => Object.assign(params, next),
    },
  };
  const photon = austinPhoton();
  const context = fixture(t, [fires], {
    useInspector: false,
    fetchImpl: photon.fetchImpl,
  });
  setContextRadiusKm(25);
  const type = mountOmnibar(t, context, {
    layers: () => [fires],
    setLayer(id, enabled) {
      fires.enabled = enabled;
      context.notifyLayers();
      return true;
    },
  });
  await type(
    'Show only high-confidence fire detections above 20 MW near Austin',
  );
  await photon.asked;
  await ticksUntil(() => params.minFrp !== undefined);
  assert.equal(fires.enabled, true);
  assert.deepEqual(params, { confidence: 'high', minFrp: 20 });
  fires.records = [
    { id: 'hot', ...HERE, frp: 42, confidence: 0.9 },
    { id: 'weak', ...HERE, frp: 12, confidence: 0.9 },
  ];
  fires.stats = { count: 2, lastUpdate: Date.now() };
  context.notifyLayers();
  const rows = () =>
    [...document.querySelectorAll('#gev-omnibar-list .omnibar-item')].map(
      (row) => row.textContent,
    );
  await ticksUntil(() => rows().some((text) => /items? within/.test(text)));
  assert.match(rows()[0], /Active Fires: 1 item within 25 km of Austin/);
  assert.equal(
    rows().filter((text) => /42 MW/.test(text)).length,
    1,
    'one fire-near row for the detection above 20 MW',
  );
});

test('a camerasNear request scopes the camera list until a reset ends it', async (t) => {
  const near = { name: 'Austin', lat: HERE.lat, lon: HERE.lon };
  const cameras = {
    id: 'cctv',
    name: 'Cameras',
    enabled: true,
    records: [
      { id: 'cam1', name: 'I-35 @ 12th', lat: HERE.lat, lon: HERE.lon + 0.01 },
      { id: 'cam2', name: 'Far away', lat: HERE.lat + 5, lon: HERE.lon },
    ],
  };
  const flights = flightsOn([flight('alpha', HERE.lat, HERE.lon)]);
  const { cards, close, open, notifyLayers } = fixture(t, [cameras, flights]);
  setContextRadiusKm(25);
  cards.setView(localView());
  const settle = async () => {
    for (let i = 0; i < 4; i++) await nextTick();
  };
  const scope = () => cards.inspectorLists.cameras?.scope;
  const scopeTo = async (detail = near) => {
    globalThis.dispatchEvent(
      new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
        detail: { camerasNear: detail },
      }),
    );
    await settle();
  };
  await scopeTo();
  assert.equal(scope(), 'near');
  assert.deepEqual(
    { ...cards.inspectorLists.cameras.near, radiusKm: 25 },
    { ...near, radiusKm: 25 },
  );
  assert.deepEqual(
    cards.inspectorLists.cameras.items.map(({ id }) => id),
    ['cam1'],
  );
  const resets = [
    [
      'manual camera input',
      () => cards.setView({ ...localView(), manualInputCount: 1 }),
    ],
    ['a navigation', () => cards.noteViewCommand()],
    [
      'a non-camera card',
      () => cards.select({ layerId: 'flights', id: 'alpha' }, { fly: false }),
    ],
    [
      'an explicit card request',
      () =>
        globalThis.dispatchEvent(
          new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
            detail: { inspect: true, card: true },
          }),
        ),
    ],
    ['Context closing', () => close()],
    [
      'Cameras turning off',
      () => {
        cameras.enabled = false;
        notifyLayers();
      },
    ],
  ];
  for (const [what, reset] of resets) {
    cards.clear?.();
    cameras.enabled = true;
    notifyLayers();
    open();
    await settle();
    await scopeTo();
    assert.equal(scope(), 'near', `scoped before ${what}`);
    reset();
    await settle();
    cameras.enabled = true;
    notifyLayers();
    open();
    await settle();
    assert.notEqual(scope(), 'near', `${what} ends the scope`);
  }
  // A malformed request scopes nothing.
  await scopeTo({ name: 1, lat: 'x' });
  assert.notEqual(scope(), 'near');
});

test('an airborne aircraft with no reported altitude keeps its ring at the height it is drawn at', async (t) => {
  const draw = fakeDrawPort();
  const plane = {
    ...flight('gps01', 30, 10),
    altitudeM: null,
    renderAltitudeM: 3000,
    onGround: false,
  };
  const live = {
    icao24: 'gps01',
    latitude: 30,
    longitude: 10,
    altitudeM: null,
    renderAltitudeM: 3000,
    onGround: false,
  };
  const { cards } = fixture(
    t,
    [{ ...flightsOn([plane]), module: { getTrackedInfo: () => live } }],
    { useInspector: true, draw },
  );
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'flights', id: plane.id },
    { fly: false, follow: false },
  );
  await nextTick();
  const ring = draw.set('context-radius-ring').items.get('radius');
  assert.equal(ring.mode, 'draped');
  assert.ok(Math.abs(toLonLatH(ring.positions[0]).height - 3000) < 1);
});

test('a count question with a time qualifier is not counted around an unrelated place', async (t) => {
  const POI = { lat: 50.0409525, lon: 18.6981318 };
  const flights = flightsOn(
    [{ ...flight('pl1', POI.lat, POI.lon), onGround: false }],
    { count: 1 },
  );
  const asks = [];
  const context = fixture(t, [flights], {
    useInspector: false,
    fetchImpl: async (url) => {
      const q = new URL(String(url), 'http://localhost').searchParams.get('q');
      if (!q) return new Response('', { status: 503 });
      asks.push(q);
      const city = q.trim().toLowerCase() === 'austin';
      return Response.json({
        features: [
          city
            ? {
                geometry: { type: 'Point', coordinates: [HERE.lon, HERE.lat] },
                properties: {
                  name: 'Austin',
                  country: 'United States',
                  countrycode: 'us',
                  osm_key: 'place',
                  osm_value: 'city',
                },
              }
            : {
                geometry: { type: 'Point', coordinates: [POI.lon, POI.lat] },
                properties: {
                  name: 'Right NOW',
                  country: 'Polska',
                  countrycode: 'pl',
                  osm_key: 'amenity',
                  osm_value: 'language_school',
                },
              },
        ],
      });
    },
  });
  setContextRadiusKm(25);
  const type = mountOmnibar(t, context, {
    layers: () => [flights],
    setLayer: () => true,
  });
  await type('how many flights near Austin right now?');
  const rows = () =>
    [...document.querySelectorAll('#gev-omnibar-list .omnibar-item')].map(
      (row) => row.textContent,
    );
  await until(async () => {
    await nextTick();
    return rows().some((text) => /items? within/.test(text));
  });
  const card = context.cards.card;
  assert.ok(
    !rows().some((text) => /within 25 km of Austin right now/.test(text)),
    `counted around the Polish POI: ${rows()[0]}`,
  );
  assert.ok(
    !(card && Math.abs(card.lat - POI.lat) < 0.01),
    'the Polish POI was selected in Context',
  );
});

/** Types a count line whose place lookup returns one non-settlement `properties` result at a POI with one flight; waits for the count or "Place not found". */
async function countNearOneResult(t, line, properties) {
  const POI = { lat: 50.0409525, lon: 18.6981318 };
  const flights = flightsOn(
    [{ ...flight('pl1', POI.lat, POI.lon), onGround: false }],
    { count: 1 },
  );
  const context = fixture(t, [flights], {
    useInspector: false,
    fetchImpl: async (url) => {
      const q = new URL(String(url), 'http://localhost').searchParams.get('q');
      if (!q) return new Response('', { status: 503 });
      return Response.json({
        features: [
          {
            geometry: { type: 'Point', coordinates: [POI.lon, POI.lat] },
            properties,
          },
        ],
      });
    },
  });
  setContextRadiusKm(25);
  const type = mountOmnibar(t, context, {
    layers: () => [flights],
    setLayer: () => true,
  });
  await type(line);
  const rows = () =>
    [...document.querySelectorAll('#gev-omnibar-list .omnibar-item')].map(
      (row) => row.textContent,
    );
  await until(async () => {
    await nextTick();
    return rows().some(
      (text) => /Place not found/.test(text) || /items? within/.test(text),
    );
  });
  return { rows: rows(), card: context.cards.card, POI };
}

test('a count place is not matched by a result that shares only a joining word', async (t) => {
  const { rows, card, POI } = await countNearOneResult(
    t,
    'how many flights near Isle of Wight?',
    {
      name: 'Garden of Eden',
      country: 'Polska',
      countrycode: 'pl',
      osm_key: 'tourism',
      osm_value: 'artwork',
    },
  );
  assert.ok(
    !rows.some((text) => /within 25 km of Isle of Wight/.test(text)),
    `counted around the artwork: ${rows[0]}`,
  );
  assert.ok(
    !(card && Math.abs(card.lat - POI.lat) < 0.01),
    'the artwork was selected in Context',
  );
  assert.ok(
    rows.some((text) => text.includes('Place not found')),
    `no Place not found row: ${rows.join(' | ')}`,
  );
});

test('a count place is not matched by a result that shares only a word of its tail', async (t) => {
  const { rows, card, POI } = await countNearOneResult(
    t,
    'how many flights near Austin at rush hour?',
    {
      name: 'Rush Hour',
      country: 'Österreich',
      countrycode: 'at',
      osm_key: 'amenity',
      osm_value: 'restaurant',
    },
  );
  assert.ok(
    !rows.some((text) => /within 25 km of Austin at rush hour/.test(text)),
    `counted around the restaurant: ${rows[0]}`,
  );
  assert.ok(
    !(card && Math.abs(card.lat - POI.lat) < 0.01),
    'the restaurant was selected in Context',
  );
  assert.ok(
    rows.some((text) => text.includes('Place not found')),
    `no Place not found row: ${rows.join(' | ')}`,
  );
});

test('a count place typed with its city still matches the landmark', async (t) => {
  const { rows } = await countNearOneResult(
    t,
    'how many flights near Central Park NYC?',
    {
      name: 'Central Park',
      country: 'United States',
      countrycode: 'us',
      osm_key: 'leisure',
      osm_value: 'park',
    },
  );
  assert.ok(
    rows.some((text) => /1 item within 25 km of Central Park NYC/.test(text)),
    `Central Park was not counted: ${rows.join(' | ')}`,
  );
});

test('a count place typed with a short form still matches the landmark', async (t) => {
  const { rows } = await countNearOneResult(
    t,
    'how many flights near Mt Everest?',
    {
      name: 'Mount Everest',
      country: 'Nepal',
      countrycode: 'np',
      osm_key: 'natural',
      osm_value: 'peak',
    },
  );
  assert.ok(
    rows.some((text) => /1 item within 25 km of Mt Everest/.test(text)),
    `Mount Everest was not counted: ${rows.join(' | ')}`,
  );
});

test('a count place typed with a leading foreign article still matches the landmark', async (t) => {
  const { rows } = await countNearOneResult(
    t,
    'how many flights near La Sagrada Familia?',
    {
      name: 'Sagrada Família',
      country: 'España',
      countrycode: 'es',
      osm_key: 'amenity',
      osm_value: 'place_of_worship',
    },
  );
  assert.ok(
    rows.some((text) => /1 item within 25 km of La Sagrada Familia/.test(text)),
    `Sagrada Família was not counted: ${rows.join(' | ')}`,
  );
});

/** A voice connection that records Ask GEV questions in `asked`. */
function askGevStub(t, { pinia }) {
  const asked = [];
  const voice = useVoiceStore(pinia);
  voice.connect({
    emit(event, text, done) {
      if (event === 'chat-ask') {
        asked.push(text);
        done?.(true);
      }
    },
  });
  t.after(() => voice.connect(null));
  return asked;
}

test('the Hormuz question on a news server without the hotspot keeps Ask GEV', async (t) => {
  const calls = [];
  const news = {
    id: 'news',
    name: 'News',
    enabled: true,
    records: [],
    stats: { count: 0, lastUpdate: null },
    module: {
      openHotspot(id) {
        calls.push(id);
        return false;
      },
      hasHotspot: () => false,
    },
  };
  const context = fixture(t, [news], { useInspector: false });
  const asked = askGevStub(t, context);
  const type = mountOmnibar(t, context, {
    layers: () => [news],
    setLayer: () => true,
  });
  const question = 'What are the latest developments on the Strait of Hormuz?';
  await type(question);
  await ticksUntil(
    () =>
      calls.length ||
      asked.length ||
      document.getElementById('omnibar-error')?.textContent,
  );
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
  const error = document.getElementById('omnibar-error');
  assert.ok(
    !/Unable to complete this action/.test(error?.textContent || ''),
    `generic retry error after openHotspot(${JSON.stringify(calls)}) returned false`,
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(asked, [question]);
});

test('choosing Iran–Hormuz opens the News list on the hotspot', async (t) => {
  const calls = [];
  const news = {
    id: 'news',
    name: 'News',
    enabled: true,
    records: [],
    stats: { count: 0, lastUpdate: null },
    module: {
      openHotspot: (id) => (calls.push(id), true),
      hasHotspot: () => true,
    },
  };
  const context = fixture(t, [news], { useInspector: false });
  askGevStub(t, context);
  const lists = [];
  const listen = (event) => {
    if (event.detail?.list) lists.push(event.detail.list);
  };
  globalThis.addEventListener(CONTEXT_SHOW_VIEW_EVENT, listen);
  t.after(() =>
    globalThis.removeEventListener(CONTEXT_SHOW_VIEW_EVENT, listen),
  );
  const type = mountOmnibar(t, context, {
    layers: () => [news],
    setLayer: () => true,
  });
  await type('What are the latest developments on the Strait of Hormuz?');
  await ticksUntil(() => lists.length);
  assert.deepEqual(calls, ['iran-hormuz']);
  assert.deepEqual(lists, ['news']);
});

test('Iran–Hormuz on a news server without it turns News off again', async (t) => {
  const news = {
    id: 'news',
    name: 'News',
    enabled: false,
    records: [],
    stats: { count: 0, lastUpdate: null },
    module: { openHotspot: () => false, hasHotspot: () => null },
  };
  const context = fixture(t, [news], { useInspector: false });
  askGevStub(t, context);
  const lists = [];
  const listen = (event) => {
    if (event.detail?.list) lists.push(event.detail.list);
  };
  globalThis.addEventListener(CONTEXT_SHOW_VIEW_EVENT, listen);
  t.after(() =>
    globalThis.removeEventListener(CONTEXT_SHOW_VIEW_EVENT, listen),
  );
  const switches = [];
  mountOmnibar(t, context, {
    layers: () => [news],
    setLayer(id, enabled) {
      switches.push([id, enabled]);
      news.enabled = enabled;
      context.notifyLayers();
      return true;
    },
  });
  // Typed without Enter, which would ask GEV (Ask GEV leads with News off).
  const input = document.getElementById('gev-omnibar-input');
  input.focus();
  input.value = 'What are the latest developments on the Strait of Hormuz?';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const row = () => document.querySelector('.omnibar-item--news-hormuz');
  await ticksUntil(() => row());
  assert.ok(
    document
      .querySelector('#gev-omnibar-list .omnibar-item')
      .classList.contains('omnibar-item--ask'),
    'Ask GEV leads with News off',
  );
  await ticksUntil(() => row());
  row().click();
  const error = () => document.getElementById('omnibar-error')?.textContent;
  await ticksUntil(() => error());
  assert.deepEqual(switches, [
    ['news', true],
    ['news', false],
  ]);
  assert.equal(error(), 'Iran–Hormuz · Unavailable');
  assert.deepEqual(lists, []);
});

test('aircraft radius ring stays frame-locked on scrub with zero held writes', async (t) => {
  t.after(() => worldClock.goLive());
  const draw = fakeDrawPort();
  const listeners = new Set();
  const frame = {
    on(phase, cb) {
      if (phase === 'preRender') listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  const baseMs = 1_800_000_000_000;
  worldClock.pause();
  worldClock.seek(baseMs);
  const plane = { ...flight('scr01', 30, 10), altitudeM: 9000 };
  let onGround = false;
  // Deterministic aircraft trajectory driven directly by worldClock.now().
  const aircraftAtClock = () => {
    const minutes = (worldClock.now() - baseMs) / 60_000;
    const lat = 30 + minutes * 0.25;
    const lon = 10 + minutes * 0.5;
    const altM = onGround ? 0 : 9000 + minutes * 200;
    return { lat, lon, altM };
  };
  const layer = {
    ...flightsOn([plane]),
    module: {
      getTrackedInfo() {
        const { lat, lon, altM } = aircraftAtClock();
        return {
          icao24: 'scr01',
          latitude: lat,
          longitude: lon,
          altitudeM: altM,
          onGround,
        };
      },
      getTrackedDrawnPosition(out, drawn) {
        if (drawn?.drawnFor !== undefined && drawn.drawnFor !== 'scr01')
          return null;
        const { lat, lon, altM } = aircraftAtClock();
        const ecef = fromDegrees(lon, lat, altM);
        if (drawn) drawn.onGround = onGround;
        return Object.assign(out ?? {}, ecef);
      },
    },
  };
  const { cards, close } = fixture(t, [layer], {
    useInspector: true,
    draw,
    frame,
  });
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'flights', id: plane.id },
    { fly: false, follow: false },
  );
  await nextTick();
  const lines = draw.set('context-radius-ring');
  const firstRing = lines.items.get('radius');
  assert.ok(firstRing, 'radius ring created');
  assert.equal(draw.set('context-sensor-volume'), undefined, 'no 3D cone');
  const initialPositions = firstRing.positions;
  const tick = () => {
    for (const listener of listeners) listener({});
  };

  // Scrub forward and backward across multiple frames: every single frame
  // must match the exact aircraft centre and altitude with zero lag and reuse
  // the pre-allocated ring array in place.
  for (const offsetMin of [1, 2, 3, 1.5, 4]) {
    worldClock.seek(baseMs + offsetMin * 60_000);
    const writesBefore = lines.writes;
    tick();
    assert.equal(lines.writes, writesBefore + 1, 'updated on this frame');
    const ring = lines.items.get('radius');
    assert.equal(ring.positions, initialPositions, 'reused in-place array');
    assert.equal(ring.mode, 'draped');
    assert.equal(ring.clampTo, 'overlay');
    assert.equal(ring.preserveDashOnDepthFail, true);
    const expected = aircraftAtClock();
    for (const vertex of [
      ring.positions[0],
      ring.positions[24],
      ring.positions[48],
      ring.positions[72],
    ]) {
      const geo = toLonLatH(vertex);
      assert.ok(
        Math.abs(greatCircleKm(expected, geo) - 100) < 0.2,
        `ring radius at offset ${offsetMin} min`,
      );
      assert.ok(
        Math.abs(geo.height - expected.altM) < 1,
        `ring height ${geo.height} vs ${expected.altM}`,
      );
    }
  }

  // A held frame (no timeline movement) performs zero draw writes.
  const heldWrites = lines.writes;
  tick();
  assert.equal(lines.writes, heldWrites, 'held frame costs no draw writes');

  // Collapsing Context keeps per-frame lockstep active, and landing drops
  // the ring cleanly to ground height 0.
  close();
  await nextTick();
  onGround = true;
  worldClock.seek(baseMs + 5 * 60_000);
  tick();
  const landed = aircraftAtClock();
  const landedGeo = toLonLatH(lines.items.get('radius').positions[0]);
  assert.ok(Math.abs(greatCircleKm(landed, landedGeo) - 100) < 0.2);
  assert.ok(landedGeo.height < 1, 'landed ring sits on ground');

  cards.clear();
  await nextTick();
  assert.equal(listeners.size, 0, 'preRender listener cleaned up');
  assert.equal(draw.set('context-radius-ring'), undefined);
});

test('an aircraft ring is drawn again only once it would move half a pixel or more', async (t) => {
  t.after(() => worldClock.goLive());
  const draw = fakeDrawPort();
  const listeners = new Set();
  const frame = {
    on(phase, cb) {
      if (phase === 'preRender') listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  const baseMs = 1_800_000_000_000;
  worldClock.pause();
  worldClock.seek(baseMs);
  const plane = { ...flight('px01', 30, 10), altitudeM: 9000 };
  // 0.25 degrees of latitude a minute: about 460 m a second.
  const at = () => ({
    lat: 30 + (worldClock.now() - baseMs) / 240_000,
    lon: 10,
  });
  const layer = {
    ...flightsOn([plane]),
    module: {
      getTrackedInfo: () => ({
        icao24: 'px01',
        latitude: at().lat,
        longitude: 10,
        altitudeM: 9000,
      }),
      getTrackedDrawnPosition(out, drawn) {
        if (drawn?.drawnFor !== undefined && drawn.drawnFor !== 'px01')
          return null;
        if (drawn) drawn.onGround = false;
        return Object.assign(out ?? {}, fromDegrees(10, at().lat, 9000));
      },
    },
  };
  // From 2,009 km up, 1,000 rows over 60 degrees: about 2.3 km a pixel at
  // the ring's height.
  const eye = { heightM: 2_009_000, fovy: Math.PI / 3, rows: 1000 };
  const { cards } = fixture(t, [layer], {
    useInspector: true,
    draw,
    frame,
    eye,
  });
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'flights', id: plane.id },
    { fly: false, follow: false },
  );
  await nextTick();
  const lines = draw.set('context-radius-ring');
  const tick = () => {
    for (const listener of listeners) listener({});
  };
  const centreLat = () => {
    const ring = lines.items.get('radius').positions;
    return (toLonLatH(ring[0]).lat + toLonLatH(ring[48]).lat) / 2;
  };
  // Ten seconds on, about two pixels: drawn where the plane is.
  worldClock.seek(baseMs + 10_000);
  tick();
  const drawnLat = centreLat();
  assert.ok(Math.abs(drawnLat - at().lat) < 1e-6, 'drawn where the plane is');
  const writes = lines.writes;
  // A second on, about a fifth of a pixel: left as drawn.
  worldClock.seek(baseMs + 11_000);
  tick();
  assert.equal(lines.writes, writes, 'no write for a fifth of a pixel');
  assert.equal(centreLat(), drawnLat);
  // Ten seconds on: drawn again where the plane is.
  worldClock.seek(baseMs + 20_000);
  tick();
  assert.equal(lines.writes, writes + 1, 'two pixels: drawn');
  assert.ok(Math.abs(centreLat() - at().lat) < 1e-6);
  // Seen from as low as the plane, every move is drawn.
  eye.heightM = 9_000;
  worldClock.seek(baseMs + 20_100);
  tick();
  assert.equal(lines.writes, writes + 2, 'seen from low: drawn');
  cards.clear();
  await nextTick();
});

test('military aircraft radius ring stays frame-locked on timeline scrub', async (t) => {
  t.after(() => worldClock.goLive());
  const draw = fakeDrawPort();
  const listeners = new Set();
  const frame = {
    on(phase, cb) {
      if (phase === 'preRender') listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  const baseMs = 1_800_000_000_000;
  worldClock.pause();
  worldClock.seek(baseMs);
  const milPlane = {
    id: 'ae1234',
    icao24: 'ae1234',
    callsign: 'RCH01',
    lat: 35,
    lon: -100,
    altitudeM: 8000,
  };
  const posAtClock = () => {
    const step = (worldClock.now() - baseMs) / 60_000;
    return { lat: 35 + step * 0.2, lon: -100 + step * 0.4, altM: 8000 };
  };
  const militaryLayer = {
    id: 'military',
    name: 'Military',
    enabled: true,
    records: [milPlane],
    module: {
      getTrackedDrawnPosition(out, drawn) {
        if (drawn?.drawnFor !== 'ae1234') return null;
        const { lat, lon, altM } = posAtClock();
        if (drawn) drawn.onGround = false;
        return Object.assign(out ?? {}, fromDegrees(lon, lat, altM));
      },
    },
  };
  const { cards } = fixture(t, [militaryLayer], {
    useInspector: true,
    draw,
    frame,
  });
  contextRadiusVisible.value = true;
  setContextRadiusKm(50);
  cards.select(
    { layerId: 'military', id: 'ae1234' },
    { fly: false, follow: false },
  );
  await nextTick();
  const lines = draw.set('context-radius-ring');
  worldClock.seek(baseMs + 120_000);
  for (const listener of listeners) listener({});
  const expected = posAtClock();
  const geo = toLonLatH(lines.items.get('radius').positions[0]);
  assert.ok(Math.abs(greatCircleKm(expected, geo) - 50) < 0.2);
  assert.ok(Math.abs(geo.height - 8000) < 1);
  assert.equal(draw.set('context-sensor-volume'), undefined, 'no 3D cone');
});

test('aircraft radius ring emits zero scene.requestRender calls on scrub', async (t) => {
  t.after(() => worldClock.goLive());
  let sceneRenderRequests = 0;
  const added = [];
  const cesiumScene = {
    added,
    preRender: new Cesium.Event(),
    postRender: new Cesium.Event(),
    camera: { positionWC: Cesium.Cartesian3.fromDegrees(10, 30, 500_000) },
    frameState: { mode: Cesium.SceneMode.SCENE3D },
    primitives: {
      add: (p) => (added.push(p), p),
      remove: (p) => {
        const idx = added.indexOf(p);
        if (idx >= 0) added.splice(idx, 1);
        return idx >= 0;
      },
      length: 0,
    },
    destroyed: false,
    isDestroyed: () => false,
    requestRender() {
      sceneRenderRequests += 1;
    },
  };
  const cesiumDraw = createCesiumDraw({
    scene: cesiumScene,
    report: (err) => assert.fail(err),
  });
  t.after(() => cesiumDraw.dispose());
  const listeners = new Set();
  const frame = {
    on(phase, cb) {
      if (phase === 'preRender') listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  const baseMs = 1_800_000_000_000;
  worldClock.pause();
  worldClock.seek(baseMs);
  const plane = { ...flight('req01', 30, 10), altitudeM: 9000 };
  const aircraftAtClock = () => {
    const minutes = (worldClock.now() - baseMs) / 60_000;
    return { lat: 30 + minutes * 0.25, lon: 10 + minutes * 0.5, altM: 9000 };
  };
  const layer = {
    ...flightsOn([plane]),
    module: {
      getTrackedDrawnPosition(out, drawn) {
        if (drawn?.drawnFor !== undefined && drawn.drawnFor !== 'req01')
          return null;
        const { lat, lon, altM } = aircraftAtClock();
        if (drawn) drawn.onGround = false;
        return Object.assign(out ?? {}, fromDegrees(lon, lat, altM));
      },
    },
  };
  const { cards } = fixture(t, [layer], {
    useInspector: true,
    draw: cesiumDraw.port,
    frame,
  });
  contextRadiusVisible.value = true;
  setContextRadiusKm(100);
  cards.select(
    { layerId: 'flights', id: plane.id },
    { fly: false, follow: false },
  );
  await nextTick();
  const requestsAfterInit = sceneRenderRequests;

  // Moving scrub frame inside preRender: ring moves, 0 scene.requestRender calls.
  worldClock.seek(baseMs + 60_000);
  for (const listener of listeners) listener({});
  assert.equal(
    sceneRenderRequests,
    requestsAfterInit,
    'moving scrub frame emits zero scene.requestRender calls',
  );
  const movedRing = cesiumDraw.sets
    .get('context-radius-ring')
    .items.get('radius');
  const movedGeo = toLonLatH(movedRing.positions[0]);
  assert.ok(Math.abs(greatCircleKm(aircraftAtClock(), movedGeo) - 100) < 0.2);

  // Following held frame: 0 scene.requestRender calls.
  for (const listener of listeners) listener({});
  assert.equal(
    sceneRenderRequests,
    requestsAfterInit,
    'held frame emits zero scene.requestRender calls',
  );

  cards.clear();
  await nextTick();
});

test('aircraft crossing 30,000 m keeps radius ring height across refreshes', async (t) => {
  t.after(() => worldClock.goLive());
  const draw = fakeDrawPort();
  const listeners = new Set();
  const frame = {
    on(phase, cb) {
      if (phase === 'preRender') listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  const baseMs = 1_800_000_000_000;
  worldClock.pause();
  worldClock.seek(baseMs);
  let state = { lat: 36, lon: -115, altM: 28_000, onGround: false };
  const plane = { ...flight('hi01', state.lat, state.lon), altitudeM: 28_000 };
  const layer = {
    ...flightsOn([plane]),
    module: {
      getTrackedInfo() {
        return {
          icao24: 'hi01',
          latitude: state.lat,
          longitude: state.lon,
          altitudeM: state.altM,
          onGround: state.onGround,
        };
      },
      getTrackedDrawnPosition(out, drawn) {
        if (drawn?.drawnFor !== undefined && drawn.drawnFor !== 'hi01')
          return null;
        if (drawn) drawn.onGround = state.onGround;
        return Object.assign(
          out ?? {},
          fromDegrees(state.lon, state.lat, state.altM),
        );
      },
    },
  };
  const { cards } = fixture(t, [layer], {
    useInspector: true,
    draw,
    frame,
  });
  contextRadiusVisible.value = true;
  setContextRadiusKm(75);
  cards.select(
    { layerId: 'flights', id: plane.id },
    { fly: false, follow: false },
  );
  await nextTick();
  const tick = () => {
    for (const listener of listeners) listener({});
  };
  const ringHeight = () =>
    toLonLatH(draw.set('context-radius-ring').items.get('radius').positions[0])
      .height;

  assert.ok(Math.abs(ringHeight() - 28_000) < 1);
  assert.equal(draw.set('context-sensor-volume'), undefined);

  // Climb past 30,000 m on a scrub frame: height stays at 32,500 m (not 0).
  state = { lat: 36.2, lon: -114.8, altM: 32_500, onGround: false };
  tick();
  assert.ok(
    Math.abs(ringHeight() - 32_500) < 1,
    'scrubbing above 30,000 m retains airborne height',
  );
  assert.equal(
    draw.set('context-sensor-volume'),
    undefined,
    'still no 3D cone',
  );

  // Full refresh while above 30,000 m: stays a radius ring at 32,500 m (no sensor cone).
  cards.setRadiusRing(
    {
      lat: state.lat,
      lon: state.lon,
      altitudeM: state.altM,
      onGround: false,
      key: cards.card.key,
    },
    75,
    { owned: true },
  );
  assert.ok(
    draw.set('context-radius-ring').items.has('radius'),
    'full refresh above 30,000 m keeps radius ring',
  );
  assert.ok(Math.abs(ringHeight() - 32_500) < 1);
  assert.equal(
    draw.set('context-sensor-volume'),
    undefined,
    'full refresh above 30,000 m never creates a 3D sensor cone',
  );

  // Descend back below 30,000 m on a scrub frame: height tracks back to 27,000 m.
  state = { lat: 36.4, lon: -114.6, altM: 27_000, onGround: false };
  tick();
  assert.ok(
    Math.abs(ringHeight() - 27_000) < 1,
    'scrubbing back below 30,000 m tracks drawn height',
  );
  assert.equal(draw.set('context-sensor-volume'), undefined);

  // Landing drops the ring to ground height 0.
  state = { lat: 36.5, lon: -114.5, altM: 200, onGround: true };
  tick();
  assert.ok(ringHeight() < 1, 'landing drops ring to ground height 0');

  cards.clear();
  await nextTick();
});
