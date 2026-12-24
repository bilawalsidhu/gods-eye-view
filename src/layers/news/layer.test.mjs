import test from 'node:test';
import assert from 'node:assert/strict';
import { KEY_SETUP_KEYS } from '../../keySetupCore.mjs';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import { NEWS_KEY_PROVIDERS, createNewsLayer } from './index.js';
import {
  findPickOwner,
  registerPickOwner,
  setClickCardHitTest,
  unregisterPickOwner,
} from '../../data/pickRegistry.js';
// Registers the shared `gev-trail:` no-op owner, as the app does.
import '../../data/trailRenderer.js';
import { getSelectedEntityContext } from '../../data/contextStore.js';
import { formatFact, layerRecords } from '../../data/entityContext.js';
import {
  MISSION_LABEL,
  fakeInputUnderLabel,
} from '../../input/testDoubles.mjs';
import {
  NEWS_FEED_MAX,
  NEWS_OVERLAY_SOURCE_ID,
  reportMarkerPosition,
} from './model.js';
import { createGroundFloor } from '../../services/groundFloor.js';
import { createTerrainHeights } from '../../services/terrainHeights.js';

const NOW = Date.parse('2026-10-28T10:00:00Z');
const hotspotsPayload = {
  hotspots: [
    {
      id: 'ua-ru-war',
      name: 'Russia–Ukraine war',
      bbox: [22, 44, 42, 56],
      focus: { lat: 48.6, lon: 35.5 },
      last24h: 3,
      parties: ['UA', 'RU'],
    },
  ],
  categories: [],
  lastRunAt: null,
};
const report = (id, extra = {}) => ({
  id,
  title: `Report ${id}`,
  url: `https://example.com/${id}`,
  publishedAt: '2026-10-28T09:00:00.000Z',
  publisher: 'Example',
  side: 'UA',
  category: 'strike',
  hotspotId: 'ua-ru-war',
  hotspotIds: ['ua-ru-war'],
  severity: 2,
  geo: { lat: 50, lon: 36, place: 'Kharkiv', mappable: true },
  pins: [{ lat: 50, lon: 36, place: 'Kharkiv', mappable: true }],
  event: null,
  media: [],
  ...extra,
});

function fixture(
  t,
  {
    source: overrides = {},
    height = 20_000_000,
    reduced = false,
    centre = () => ({ lat: 49, lon: 36 }),
    credits = [],
    now = () => NOW,
    quality,
    canvas,
    pictureCards,
    hostFarView,
    showReportList,
    underLabel = false,
    hitTestOverlay = () => null,
    groundFloor,
  } = {},
) {
  const calls = { feed: [], hotspots: 0, outline: 0 };
  const reports = [
    report('major', {
      severity: 3,
      attribution: 'GDELT Project',
      event: {
        size: 3,
        severity: 3,
        status: 'both-sides',
        lastAt: '2026-10-28T09:30:00.000Z',
        sides: [],
        image: null,
      },
    }),
    report('minor', { severity: 1 }),
    report('old', { publishedAt: '2026-10-26T09:00:00.000Z', severity: 3 }),
    report('far', {
      severity: 2,
      pins: [{ lat: 31.5, lon: 34.4, place: 'Gaza', mappable: true }],
    }),
  ];
  const source = {
    getHotspots: async () => {
      calls.hotspots++;
      return hotspotsPayload;
    },
    getFeed: async (query) => {
      calls.feed.push(query);
      return { reports, nextBefore: null };
    },
    getOutline: async () => {
      calls.outline++;
      return { polygons: [], borders: [], disputed: [] };
    },
    ...overrides,
  };
  const entries = [];
  const overlayHost = {
    setEntries: (_id, list) => entries.push(list),
    setVisible() {},
    clearSource: () => entries.push([]),
  };
  const flights = [];
  // The renderer's camera over (36° E, 49° N) at `height`, its frame and
  // its draw sets.
  const cameraPort = fakeCameraPort({
    pose: { lon: 36, lat: 49, height, position: fromDegrees(36, 49, height) },
  });
  cameraPort.port.flyTo = (destination, options = {}) =>
    flights.push({ destination, ...options });
  const camera = {
    setHeight: (next) =>
      cameraPort.setPose({
        height: next,
        position: fromDegrees(36, 49, next),
      }),
    moveEnd: () => cameraPort.emit('moveEnd'),
  };
  // What the layer does before a frame, done by `drawFrame`.
  const preRender = new Set();
  const viewer = { canvas };
  const { draw, unbind } = bindFakeDraw(viewer, {
    camera: cameraPort.port,
    frame: {
      requestRender() {},
      on: (signal, fn) => {
        if (signal === 'preRender') preRender.add(fn);
        return () => preRender.delete(fn);
      },
    },
    ...(quality ? { quality } : {}),
  });
  // The items of the layer's draw set named `part` (`points`, `icons`, …).
  const items = (part) => [
    ...(draw.find('news:')
      ? [...draw.sets.values()]
          .filter((set) => !set.disposed && set.spec.id.endsWith(`:${part}`))
          .flatMap((set) => [...set.items.values()])
      : []),
  ];
  // The scene's click dispatcher: `click(hit)` clicks over a drawn item.
  const clickHandlers = new Set();
  const input = {
    onClick(fn) {
      clickHandlers.add(fn);
      return () => clickHandlers.delete(fn);
    },
  };
  const click = (topHit) => {
    for (const fn of [...clickHandlers])
      fn({ screenPosition: { x: 10, y: 10 }, topHit });
  };
  // Or the scene's own dispatcher, with a Space Missions label that may be
  // painted over the map (`fake.label.over`).
  let fake = null;
  if (underLabel) {
    viewer.scene = { canvas: {}, pick: () => null };
    fake = fakeInputUnderLabel(viewer);
  }
  // The card on top at a click, as the host answers the pick registry: a
  // mission label painted over the map comes first.
  setClickCardHitTest((x, y) =>
    fake?.label.over ? MISSION_LABEL : hitTestOverlay(x, y),
  );
  const layer = createNewsLayer({
    showReportList,
    source,
    overlayHost,
    inputFor: () => fake?.input ?? input,
    now,
    matchMedia: () => ({ matches: reduced }),
    getViewCentre: () => centre(),
    registerCredit: (_viewer, credit) => {
      credits.push(credit.key);
      return true;
    },
    ...(pictureCards ? { pictureCards } : {}),
    ...(hostFarView ? { hostFarView } : {}),
    ...(groundFloor ? { groundFloor } : {}),
  });
  // The context store announces selections on `window`, which Node lacks.
  const originalWindow = globalThis.window;
  globalThis.window = new EventTarget();
  layer.init(viewer);
  layer.attachShellServices({ runNavigation: (navigate) => navigate() });
  t.after(() => {
    layer.destroy();
    fake?.destroy();
    setClickCardHitTest(null);
    unbind();
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });
  return {
    layer,
    viewer,
    camera,
    calls,
    entries,
    flights,
    items,
    click,
    clickHandlers,
    fake,
    preRender,
    drawFrame: () => {
      for (const fn of [...preRender]) fn();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
const keyError = (key, extra = {}) =>
  Object.assign(new Error('News key required'), {
    keyRequired: true,
    keyRejected: false,
    keyId: key,
    retryable: true,
    ...extra,
  });
const ukraine = {
  area: { key: 'UA', name: 'Ukraine', kind: 'country', country: 'UA' },
  polygons: [
    {
      outer: [
        [35, 48],
        [37, 48],
        [37, 50.5],
        [35, 50.5],
      ],
      holes: [],
    },
  ],
  borders: [],
  disputed: [],
};
const noArea = { area: null, polygons: [], borders: [], disputed: [] };

test('the feed shows the last 24 h at significant and above, beacons when zoomed out', async (t) => {
  const { layer, calls, entries } = fixture(t);
  layer.enable();
  assert.equal(await layer.update(), true);
  await settle();
  assert.equal(calls.hotspots, 1);
  // The map read and the panel's feed read both ask for the last day only.
  assert.ok(calls.feed.every((query) => query.today === true));
  const view = layer.getRowControls().feed;
  assert.deepEqual(
    view.items.map((item) => item.id),
    ['major', 'far'],
  );
  assert.deepEqual(
    view.hotspots.map((chip) => [chip.id, chip.label, chip.active]),
    [
      ['all', 'All', true],
      ['ua-ru-war', 'Ukraine–Russia', false],
    ],
  );
  const labels = entries.at(-1);
  assert.ok(labels.some((entry) => entry.id === 'hotspot:ua-ru-war'));
  assert.equal(layer.getStats().error, null);
  // Zoomed out, the camera is too high for "In view".
  assert.equal(view.inView.active, false);
});

test('headlines stay out of the analyst records, also while reports are on the map', async (t) => {
  const { layer } = fixture(t);
  layer.enable();
  await layer.update();
  await settle();
  assert.ok(layer.getStats().count > 0, 'reports are on the map');
  const manager = { layers: new Map([['news', { module: layer }]]) };
  assert.deepEqual(
    layerRecords(manager, 'news', 1, { requirePosition: false }),
    [],
  );
});

// A news server that lists an Iran–Hormuz hotspot and filters by hotspot.
const withHormuz = () => ({
  getHotspots: async () => ({
    ...hotspotsPayload,
    hotspots: [
      ...hotspotsPayload.hotspots,
      {
        id: 'iran-hormuz',
        name: 'Iran–Hormuz',
        bbox: [48, 23, 60, 30],
        focus: { lat: 26.6, lon: 56.3 },
        last24h: 1,
        parties: ['IR'],
      },
    ],
  }),
  getFeed: async (query) => ({
    reports: [
      report('gulf', {
        severity: 3,
        hotspotId: 'iran-hormuz',
        hotspotIds: ['iran-hormuz'],
      }),
      report('front', { severity: 3 }),
    ].filter(
      (item) =>
        !query.hotspot ||
        query.hotspot === 'all' ||
        item.hotspotIds.includes(query.hotspot),
    ),
    nextBefore: null,
  }),
});

test('opening the Hormuz feed after the list is read resets the other filters without flying', async (t) => {
  const { layer, flights } = fixture(t, { source: withHormuz() });
  layer.enable();
  assert.equal(layer.openHotspot('iran-hormuz'), false);
  await layer.update();
  await settle();
  assert.equal(layer.hasHotspot('iran-hormuz'), true);
  layer.setParams({
    filters: {
      minSeverity: 3,
      category: 'strike',
      range: { from: Date.now() - 7_200_000, to: Date.now() - 3_600_000 },
    },
  });
  assert.equal(layer.openHotspot('iran-hormuz'), true);
  await settle();
  const { filters } = layer.getRowControls().feed;
  assert.equal(filters.hotspot, 'iran-hormuz');
  assert.equal(filters.range, null);
  assert.equal(filters.category, 'all');
  assert.equal(filters.minSeverity, 2);
  assert.deepEqual(flights, []);
});

test('a failed hotspot read answers that the list lacks the Hormuz hotspot until a read passes', async (t) => {
  const hormuz = withHormuz();
  let failure = Object.assign(
    new Error('News feed not configured on this server'),
    { unavailable: true },
  );
  const { layer } = fixture(t, {
    source: {
      ...hormuz,
      getHotspots: async (...args) => {
        if (failure) throw failure;
        return hormuz.getHotspots(...args);
      },
    },
  });
  layer.enable();
  assert.equal(layer.hasHotspot('iran-hormuz'), null);
  await layer.update();
  await settle();
  // No routes: no retries, so the row must not wait for a list.
  assert.equal(layer.hasHotspot('iran-hormuz'), false);
  assert.equal(layer.openHotspot('iran-hormuz'), false);
  await layer.update();
  assert.equal(layer.hasHotspot('iran-hormuz'), false);
  // Off, no list was ever read.
  layer.disable();
  assert.equal(layer.hasHotspot('iran-hormuz'), null);
  failure = new Error('Failed to fetch');
  layer.enable();
  assert.equal(layer.hasHotspot('iran-hormuz'), null);
  await layer.update();
  await settle();
  assert.equal(layer.hasHotspot('iran-hormuz'), false);
  failure = null;
  await layer.update();
  await settle();
  assert.equal(layer.hasHotspot('iran-hormuz'), true);
  assert.equal(layer.openHotspot('iran-hormuz'), true);
});

test('turned off and on again, News reads the hotspot list before the Hormuz row runs', async (t) => {
  const { layer } = fixture(t, { source: withHormuz() });
  layer.enable();
  await layer.update();
  await settle();
  assert.equal(layer.hasHotspot('iran-hormuz'), true);
  layer.disable();
  // Off: the list read this session answers.
  assert.equal(layer.hasHotspot('iran-hormuz'), true);
  layer.enable();
  assert.equal(layer.hasHotspot('iran-hormuz'), null);
  assert.equal(layer.openHotspot('iran-hormuz'), false);
  await layer.update();
  await settle();
  assert.equal(layer.hasHotspot('iran-hormuz'), true);
  assert.equal(layer.openHotspot('iran-hormuz'), true);
});

test('the News list counts what the map shows, as the layer stats do', async (t) => {
  const { layer } = fixture(t);
  layer.enable();
  await layer.update();
  await settle();
  const counts = () => [
    layer.getStats().count,
    layer.getRowControls().feed.mapCount,
  ];
  assert.deepEqual(counts(), [2, 2]);
  // The severity floor changes what the map shows, and both counts alike.
  layer.setParams({ filters: { minSeverity: 3 } });
  assert.deepEqual(counts(), [1, 1]);
  layer.setParams({ filters: { minSeverity: 0 } });
  assert.deepEqual(counts(), [3, 3]);
});

test('choosing a card selects it and flies straight down from 150 km; reduced motion jumps', async (t) => {
  const { layer, flights, entries } = fixture(t, { reduced: true });
  layer.enable();
  await layer.update();
  layer.setParams({ reportId: 'major', focus: true });
  assert.equal(flights.length, 1);
  assert.equal(flights[0].durationS, 0);
  const at = flights[0].destination;
  assert.equal(at.height, 150_000);
  assert.equal(at.lat, 50);
  const card = entries.at(-1).find((e) => e.id === 'selected-report:major');
  assert.ok(card.details.includes('Source: example.com ↗'));
  // The service the report came through is credited where it shows.
  assert.ok(card.details.includes('via GDELT Project'));
  assert.equal(layer.getRowControls().feed.selected.via, 'via GDELT Project');
  assert.equal(layer.getRowControls().feed.selected.id, 'major');
  layer.setParams({ clear: true });
  assert.equal(layer.getRowControls().feed.selected, null);
});

test('Prev and Next on the Data Layers row step through the listed reports and open each, only while News is on', async (t) => {
  const showReportList = t.mock.fn();
  const { layer, flights } = fixture(t, { reduced: true, showReportList });
  assert.deepEqual(layer.getRowControls().chips, [], 'off: no steps');
  layer.enable();
  await layer.update();
  await settle();
  const chip = (id) =>
    layer.getRowControls().chips.find((one) => one.id === id);
  assert.ok(chip('previous-report') && chip('next-report'));
  chip('next-report').onClick();
  assert.equal(
    layer.getRowControls().feed.selected.id,
    'major',
    'the first listed report',
  );
  chip('next-report').onClick();
  assert.equal(layer.getRowControls().feed.selected.id, 'far');
  chip('next-report').onClick();
  assert.equal(
    layer.getRowControls().feed.selected.id,
    'major',
    'round to the first',
  );
  chip('previous-report').onClick();
  assert.equal(layer.getRowControls().feed.selected.id, 'far');
  assert.equal(flights.length, 4, 'each step flies to its report');
  assert.equal(showReportList.mock.callCount(), 4);
});

test('stepping to an unplaced report reveals News without a flight or stale map selection', async (t) => {
  const showReportList = t.mock.fn();
  const reports = [report('placed'), report('no-pin', { geo: null, pins: [] })];
  const { layer, flights } = fixture(t, {
    showReportList,
    source: { getFeed: async () => ({ reports, nextBefore: null }) },
  });
  layer.enable();
  await layer.update();
  await settle();
  layer.setParams({ listOrder: ['placed', 'no-pin'] });
  const events = [];
  window.addEventListener('gev:entity-selected', (e) => events.push(e.detail));
  const step = () =>
    layer
      .getRowControls()
      .chips.find((chip) => chip.id === 'next-report')
      .onClick();
  step();
  assert.equal(getSelectedEntityContext().id, 'news-report:placed');
  assert.equal(events.at(-1).fromNewsList, true);
  step();
  assert.equal(layer.getRowControls().feed.selected.id, 'no-pin');
  assert.equal(getSelectedEntityContext(), null);
  assert.equal(showReportList.mock.callCount(), 2);
  assert.equal(flights.length, 1);
  layer.setParams({ reportId: 'placed' });
  assert.equal(
    events.at(-1).fromNewsList,
    undefined,
    'globe and other selections still announce the card',
  );
});

test('Prev and Next follow the order the News list card reports', async (t) => {
  const { layer } = fixture(t, { reduced: true });
  layer.enable();
  await layer.update();
  await settle();
  // Ids the list no longer shows are skipped.
  layer.setParams({ listOrder: ['far', 'gone', 'major'] });
  const chip = (id) =>
    layer.getRowControls().chips.find((one) => one.id === id);
  chip('next-report').onClick();
  assert.equal(
    layer.getRowControls().feed.selected.id,
    'far',
    'the card’s first',
  );
  chip('next-report').onClick();
  assert.equal(layer.getRowControls().feed.selected.id, 'major');
  chip('previous-report').onClick();
  assert.equal(layer.getRowControls().feed.selected.id, 'far');
});

test('Prev and Next ignore a list order reported before the feed changed', async (t) => {
  const reports = [report('A')];
  const { layer } = fixture(t, {
    reduced: true,
    source: {
      getFeed: async () => ({ reports: [...reports], nextBefore: null }),
    },
  });
  layer.enable();
  await layer.update();
  await settle();
  layer.setParams({ listOrder: ['A'] });
  // A new report arrives while the list's body is not painted, so the card
  // reports no new order.
  reports.unshift(report('B'));
  await layer.update();
  await settle();
  assert.deepEqual(
    layer.getRowControls().feed.items.map((item) => item.id),
    ['B', 'A'],
  );
  layer
    .getRowControls()
    .chips.find((one) => one.id === 'next-report')
    .onClick();
  assert.equal(
    layer.getRowControls().feed.selected.id,
    'B',
    'the first of the new list, not the old order',
  );
});

test('a selected report carries the point voice projects to find what is in view', async (t) => {
  const { layer } = fixture(t);
  layer.enable();
  await layer.update();
  layer.setParams({ reportId: 'major' });
  const record = getSelectedEntityContext();
  assert.equal(record?.id, 'news-report:major');
  assert.ok(record.targetPosition, 'a position voice can project');
  assert.equal(record.targetPosition, record.entity.__localBaseCartesian);
});

test('a selected report carries the title and severity its map card shows', async (t) => {
  const { layer } = fixture(t, {
    source: {
      getFeed: async () => ({
        reports: [
          report('translated', {
            title: 'Удар по Харкову',
            titleEn: 'Strike on Kharkiv',
            severity: 3,
          }),
        ],
        nextBefore: null,
      }),
    },
  });
  layer.enable();
  await layer.update();
  layer.setParams({ reportId: 'translated' });
  const record = getSelectedEntityContext();
  assert.equal(record?.label, 'Strike on Kharkiv');
  assert.equal(record.properties.newsSeverity, 3);
  assert.equal(formatFact('newsSeverity', 3).value, 'Major');
});

test('the severity floor changes what is shown, not what is read', async (t) => {
  const { layer, entries, calls } = fixture(t, { height: 500_000 });
  layer.enable();
  await layer.update();
  const cards = () =>
    entries.at(-1).filter((entry) => entry.id.startsWith('event-card:'));
  // No canvas in Node: cards need one, so none are painted, and nothing throws.
  assert.deepEqual(cards(), []);
  await settle();
  const reads = calls.feed.length;
  layer.setParams({ filters: { minSeverity: 0 } });
  assert.equal(calls.feed.length, reads);
  assert.deepEqual(
    layer.getRowControls().feed.items.map((item) => item.id),
    ['major', 'minor', 'far'],
  );
});

test('a host that draws the picture cards is handed one card per pictured event on the map, most severe first', async (t) => {
  const picture = (url, extra = {}) => ({
    size: 1,
    lastAt: '2026-10-28T09:00:00.000Z',
    sides: [],
    image: { url, publisher: 'Example', ...extra },
  });
  const reports = [
    report('single', {
      severity: 1,
      event: picture('https://example.com/single.jpg', {
        video: 'https://example.com/single.mp4',
      }),
    }),
    report('major', {
      severity: 3,
      event: {
        ...picture('https://example.com/major.jpg'),
        id: 'event-major',
        size: 3,
      },
    }),
    // Another report of the same event: its picture stands once.
    report('repeat', {
      severity: 2,
      event: {
        ...picture('https://example.com/major.jpg'),
        id: 'event-major',
        size: 3,
      },
    }),
    report('bare', { severity: 2 }),
  ];
  const handed = [];
  const { layer, entries } = fixture(t, {
    height: 500_000,
    source: { getFeed: async () => ({ reports, nextBefore: null }) },
    pictureCards: (cards, state) => handed.push({ cards, ...state }),
  });
  layer.enable();
  await layer.update();
  layer.setParams({ filters: { minSeverity: 0 } });
  const { cards, selectedId, detail } = handed.at(-1);
  assert.equal(selectedId, null);
  assert.equal(detail, true);
  // A single source is enough; a report without a picture has none.
  assert.deepEqual(
    cards.map((card) => card.id),
    ['major', 'single'],
  );
  assert.equal(cards[1].image, 'https://example.com/single.jpg');
  assert.equal(cards[1].video, 'https://example.com/single.mp4');
  assert.equal(cards[0].video, null);
  assert.equal(cards[0].credit, 'Example');
  assert.ok(
    Math.abs(cards[0].lat - 50) < 0.5 && Math.abs(cards[0].lon - 36) < 0.5,
  );
  // The layer paints none of its own.
  assert.ok(
    entries.flat().every((entry) => !entry.id.startsWith('event-card:')),
  );
  // The selected report is named, pictured or not.
  layer.setParams({ reportId: 'bare' });
  assert.equal(handed.at(-1).selectedId, 'bare');
  layer.disable();
  assert.deepEqual(handed.at(-1), {
    cards: [],
    selectedId: null,
    detail: false,
  });
});

test("a host's picture cards stay at every height, beacons or markers", async (t) => {
  const reports = [
    report('major', {
      severity: 3,
      event: {
        size: 1,
        lastAt: '2026-10-28T09:00:00.000Z',
        sides: [],
        image: { url: 'https://example.com/major.jpg', publisher: 'Example' },
      },
    }),
  ];
  const handed = [];
  const { layer } = fixture(t, {
    // The whole globe: the hotspot stands as one beacon, its reports unmarked.
    height: 20_000_000,
    source: { getFeed: async () => ({ reports, nextBefore: null }) },
    pictureCards: (cards) => handed.push(cards),
  });
  layer.enable();
  await layer.update();
  layer.setParams({ filters: { minSeverity: 0 } });
  assert.deepEqual(
    handed.at(-1).map((card) => card.id),
    ['major'],
  );
});

test('a host told the view draws the zoomed-out reports itself', async (t) => {
  const handed = [];
  const { layer, camera, items } = fixture(t, {
    height: 20_000_000,
    pictureCards: (cards, state) => handed.push({ cards, ...state }),
    hostFarView: true,
  });
  const drawnIds = () =>
    [...items('points'), ...items('icons'), ...items('halos')].map((item) =>
      String(item.id),
    );
  layer.enable();
  await layer.update();
  layer.setParams({ filters: { minSeverity: 0 } });
  // Zoomed out: no beacon, marker or badge; the host hears it is far.
  assert.equal(handed.at(-1).detail, false);
  assert.deepEqual(drawnIds(), []);
  // The selected report keeps its marker, and only it.
  layer.setParams({ reportId: 'far' });
  assert.ok(drawnIds().some((id) => id.startsWith('news:report:far~')));
  assert.ok(!drawnIds().some((id) => id.startsWith('news:report:major~')));
  layer.setParams({ clear: true });
  assert.deepEqual(drawnIds(), []);
  // Close up the layer draws its markers again, and says so.
  camera.setHeight(500_000);
  camera.moveEnd();
  assert.equal(handed.at(-1).detail, true);
  assert.ok(drawnIds().some((id) => id.startsWith('news:report:major~')));
  // Turned off, the host is told it is not close up either.
  layer.disable();
  assert.deepEqual(handed.at(-1), {
    cards: [],
    selectedId: null,
    detail: false,
  });
});

test('a host drawing the far view gets it whole in Local too, credits included', async (t) => {
  const credits = [];
  const handed = [];
  const { layer, items } = fixture(t, {
    // Zoomed out, but low enough for Local to read what is near.
    height: 2_750_000,
    credits,
    pictureCards: (cards, state) => handed.push({ cards, ...state }),
    hostFarView: true,
    source: {
      getFeed: async () => ({
        reports: [
          report('pictured', {
            kind: 'liveuamap',
            severity: 3,
            event: {
              size: 1,
              lastAt: '2026-10-28T09:00:00.000Z',
              sides: [],
              image: { url: 'https://example.com/p.jpg', publisher: 'Example' },
            },
          }),
          report('near', { kind: 'rss' }),
        ],
        nextBefore: null,
      }),
      getAreaOutline: async () => ukraine,
    },
  });
  const drawn = () =>
    [...items('points'), ...items('icons'), ...items('halos')].map((item) =>
      String(item.id),
    );
  layer.enable();
  await layer.update();
  await flush();
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  layer.getRowControls();
  assert.equal(handed.at(-1).detail, false);
  assert.ok(handed.at(-1).cards.some((card) => card.id === 'pictured'));
  // No Local markers or badges, and no area outline (nor its credit).
  assert.deepEqual(drawn(), []);
  assert.ok(!credits.includes('natural-earth'));
  // The card handed to the host still credits the service it came through.
  assert.ok(credits.includes('liveuamap'));
});

test('a host drawing the far view is handed every report there, pictured or not', async (t) => {
  const handed = [];
  const credits = [];
  const { layer, camera } = fixture(t, {
    height: 20_000_000,
    credits,
    pictureCards: (cards, state) => handed.push({ cards, ...state }),
    hostFarView: true,
    source: {
      getFeed: async () => ({
        reports: [
          report('pictured', {
            kind: 'liveuamap',
            severity: 3,
            event: {
              size: 1,
              lastAt: '2026-10-28T09:00:00.000Z',
              sides: [],
              image: { url: 'https://example.com/p.jpg', publisher: 'Example' },
            },
          }),
          report('plain', { kind: 'rss' }),
        ],
        nextBefore: null,
      }),
    },
  });
  layer.enable();
  await layer.update();
  await flush();
  layer.setParams({ filters: { minSeverity: 0 } });
  const far = handed.at(-1);
  assert.equal(far.detail, false);
  // Cards stay the pictured ones; the reports are all of them, ranked.
  assert.deepEqual(
    far.cards.map((card) => card.id),
    ['pictured'],
  );
  assert.deepEqual(
    far.reports.map((r) => r.id),
    ['pictured', 'plain'],
  );
  const plain = far.reports.find((r) => r.id === 'plain');
  assert.ok(Number.isFinite(plain.lat) && Number.isFinite(plain.lon));
  assert.equal(typeof plain.color, 'string');
  // The selection stays among them, marked whatever the filters.
  layer.setParams({ reportId: 'plain' });
  layer.setParams({ filters: { minSeverity: 3 } });
  assert.deepEqual(
    handed.at(-1).reports.map((r) => r.id),
    ['pictured', 'plain'],
  );
  // Close up the layer marks them itself: no reports are handed.
  camera.setHeight(500_000);
  camera.moveEnd();
  assert.equal(handed.at(-1).detail, true);
  assert.equal(handed.at(-1).reports, undefined);
});

test('without hostFarView the zoomed-out view keeps its beacons', async (t) => {
  const { layer, items } = fixture(t, {
    height: 20_000_000,
    pictureCards: () => {},
  });
  layer.enable();
  await layer.update();
  assert.ok(
    [...items('points'), ...items('icons')].some((item) =>
      String(item.id).startsWith('news:hotspot:'),
    ),
  );
});

test('picture cards must be drawn by a function', () => {
  assert.throws(
    () =>
      createNewsLayer({
        source: { getHotspots() {}, getFeed() {} },
        overlayHost: {},
        pictureCards: 'yes',
      }),
    TypeError,
  );
});

test('Local reads every report once, lists those near the view and takes the map over', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let centre = { lat: 49, lon: 36 };
  let fail = false;
  const localReads = [];
  const { layer, camera, items } = fixture(t, {
    height: 1_000_000,
    centre: () => centre,
    source: {
      getFeed: async (query) => {
        if (query.relevance === '' && query.limit === 500) {
          localReads.push(query);
          if (fail) throw new Error('boom');
          return {
            reports: [
              report('broad', { severity: 1, relevance: 'minor' }),
              report('south', {
                severity: 2,
                pins: [{ lat: 31.5, lon: 34.4, place: 'Gaza', mappable: true }],
              }),
            ],
            nextBefore: null,
          };
        }
        return {
          reports: [report('major', { severity: 3 })],
          nextBefore: null,
        };
      },
    },
  });
  const markers = () =>
    [...items('points'), ...items('icons')]
      .map((item) => String(item.id))
      .filter((id) => /~\d+$/.test(id))
      .map((id) => id.replace(/^.*:/, '').replace(/~\d+$/, ''));
  layer.enable();
  await layer.update();
  for (let i = 0; i < 4; i++) await Promise.resolve();
  // Conflicts: no read of minor news, the hotspots' news on the map.
  assert.equal(localReads.length, 0);
  assert.equal(layer.getRowControls().feed.inView.active, true);
  assert.deepEqual(markers(), ['major']);
  layer.setParams({ filters: { section: 'local' } });
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(localReads.length, 1);
  let view = layer.getRowControls().feed;
  // Every severity near the centre; Gaza is beyond 500 km; no older pages.
  assert.deepEqual(
    view.inView.items.map((item) => item.id),
    ['broad'],
  );
  assert.equal(view.hasMore, false);
  assert.deepEqual(markers(), ['broad']);
  // A pan reads nothing more and follows the camera once it settles.
  centre = { lat: 31.5, lon: 34.4 };
  camera.moveEnd();
  t.mock.timers.tick(800);
  await Promise.resolve();
  assert.equal(localReads.length, 1);
  assert.deepEqual(
    layer.getRowControls().feed.inView.items.map((item) => item.id),
    ['south'],
  );
  assert.deepEqual(markers(), ['south']);
  // Up above 3,000 km there is no "near here": the map shows conflicts again.
  camera.setHeight(5_000_000);
  camera.moveEnd();
  t.mock.timers.tick(800);
  view = layer.getRowControls().feed;
  assert.equal(view.inView.active, false);
  assert.ok(!markers().includes('south'));
  // Back to Conflicts and to Local again with the server failing: it shows.
  camera.setHeight(1_000_000);
  layer.setParams({ filters: { section: 'conflicts' } });
  fail = true;
  layer.setParams({ filters: { section: 'local' } });
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(localReads.length, 2);
  view = layer.getRowControls().feed;
  assert.equal(view.inView.error, 'News feed unavailable');
  assert.deepEqual(view.inView.items, []);
});

test('Local reads the area at the view centre, lists its reports and outlines it faintly', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let centre = { lat: 49, lon: 36 };
  const areaReads = [];
  const feedReads = [];
  const box = [
    [35, 48],
    [37, 48],
    [37, 50.5],
    [35, 50.5],
  ];
  const { layer, camera, items } = fixture(t, {
    height: 1_000_000,
    centre: () => centre,
    source: {
      getFeed: async (query) => {
        feedReads.push(query);
        return {
          reports: [
            report('inside', { severity: 1, relevance: 'minor' }),
            report('beyond', {
              severity: 2,
              pins: [{ lat: 49, lon: 39, place: 'Luhansk', mappable: true }],
            }),
          ],
          nextBefore: null,
        };
      },
      getAreaOutline: async (point) => {
        areaReads.push(point);
        return point.lat > 45
          ? {
              area: {
                key: 'UA',
                name: 'Ukraine',
                kind: 'country',
                country: 'UA',
              },
              polygons: [{ outer: box, holes: [] }],
              borders: [],
              disputed: [],
            }
          : { area: null, polygons: [], borders: [], disputed: [] };
      },
    },
  });
  const outline = () =>
    [...items('outline-fills'), ...items('outline-lines')].filter((item) =>
      String(item.id).includes('local:UA'),
    );
  layer.enable();
  await layer.update();
  await flush();
  // Conflicts reads no area.
  assert.equal(areaReads.length, 0);
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  assert.equal(areaReads.length, 1);
  // The read asks the server for the area's reports, at the point named.
  const localRead = () => feedReads.filter((q) => q.relevance === '').at(-1);
  assert.deepEqual(localRead().at, { lat: 49, lon: 36 });
  let view = layer.getRowControls().feed;
  assert.equal(view.inView.area, 'Ukraine');
  // Luhansk is within 500 km, outside the area.
  assert.deepEqual(
    view.inView.items.map((item) => item.id),
    ['inside'],
  );
  assert.ok(outline().length > 0);
  assert.ok(outline().every((item) => item.show && item.widthPx === 1.5));
  // A pan inside the area reads it again only once the centre leaves it.
  centre = { lat: 50, lon: 36.5 };
  camera.moveEnd();
  t.mock.timers.tick(800);
  await flush();
  assert.equal(areaReads.length, 1);
  // At sea: no area, the radius, and the outline hidden.
  centre = { lat: 43, lon: 34 };
  camera.moveEnd();
  t.mock.timers.tick(800);
  await flush();
  assert.equal(areaReads.length, 2);
  assert.equal(localRead().at, undefined);
  view = layer.getRowControls().feed;
  assert.equal(view.inView.area, null);
  assert.equal(view.inView.radiusKm, 500);
  assert.ok(outline().every((e) => !e.show));
  // Conflicts hides the area's outline too.
  centre = { lat: 49, lon: 36 };
  camera.moveEnd();
  t.mock.timers.tick(800);
  await flush();
  assert.ok(outline().every((e) => e.show));
  layer.setParams({ filters: { section: 'conflicts' } });
  await flush();
  assert.ok(outline().every((e) => !e.show));
});

test('a shorter window narrows the feed and reads the hotspot counts for it', async (t) => {
  const asked = [];
  const { layer } = fixture(t, {
    source: {
      getHotspots: async ({ hours } = {}) => {
        asked.push(hours);
        return {
          ...hotspotsPayload,
          windowHours: hours ?? 12,
          maxWindowHours: 12,
        };
      },
      getFeed: async () => ({
        reports: [
          report('recent', { publishedAt: '2026-10-28T09:30:00.000Z' }),
          report('earlier', { publishedAt: '2026-10-28T05:00:00.000Z' }),
        ],
        nextBefore: null,
      }),
    },
  });
  layer.enable();
  await layer.update();
  await settle();
  let view = layer.getRowControls().feed;
  assert.deepEqual(view.windowChoices, [12, 6, 3, 1]);
  assert.equal(view.windowHours, 12);
  assert.deepEqual(
    view.items.map((item) => item.id),
    ['recent', 'earlier'],
  );
  layer.setParams({ filters: { hours: 3 } });
  view = layer.getRowControls().feed;
  assert.equal(view.windowHours, 3);
  assert.deepEqual(
    view.items.map((item) => item.id),
    ['recent'],
  );
  for (let i = 0; i < 3; i++) await settle();
  assert.deepEqual(asked, [undefined, 3]);
  // The server's own window still bounds the choices.
  assert.deepEqual(layer.getRowControls().feed.windowChoices, [12, 6, 3, 1]);
  // A choice longer than the server serves shows all it serves.
  layer.setParams({ filters: { hours: 24 } });
  assert.equal(layer.getRowControls().feed.windowHours, 12);
});

test('a server without news is unavailable once and is not asked again', async (t) => {
  const failure = Object.assign(
    new Error('News feed not configured on this server'),
    {
      unavailable: true,
    },
  );
  let reads = 0;
  const { layer } = fixture(t, {
    source: {
      getHotspots: async () => {
        reads++;
        throw failure;
      },
    },
  });
  layer.enable();
  assert.equal(await layer.update(), true);
  assert.equal(await layer.update(), true);
  assert.equal(reads, 1);
  const stats = layer.getStats();
  assert.equal(stats.sourceUnavailable, true);
  assert.equal(stats.status, 'unavailable');
  assert.equal(layer.getRowControls().feed.error, failure.message);
  // Turning the layer off and on asks again.
  layer.disable();
  layer.enable();
  await layer.update();
  assert.equal(reads, 2);
});

test('a section read from a key the server lacks says which key, and the other still reads', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let liveuamap = keyError('liveuamap');
  let worldNews = keyError('worldnewsapi');
  let hotspotReads = 0;
  const { layer } = fixture(t, {
    height: 1_000_000,
    source: {
      getHotspots: async () => {
        hotspotReads++;
        if (liveuamap) throw liveuamap;
        return hotspotsPayload;
      },
      getFeed: async (query) => {
        if (query.at && worldNews) throw worldNews;
        if (!query.at && liveuamap) throw liveuamap;
        return {
          reports: [report('inside', { relevance: 'minor' })],
          nextBefore: null,
        };
      },
      getAreaOutline: async () => ukraine,
    },
  });
  layer.enable();
  assert.equal(await layer.update(), true);
  await flush();
  let view = layer.getRowControls().feed;
  assert.equal(view.key.title, 'Liveuamap key required');
  assert.match(view.key.hint, /LIVEUAMAP_API_KEY/);
  assert.equal(view.error, null, 'a missing key is no failure');
  assert.equal(layer.getStats().sourceUnavailable, undefined);

  layer.setParams({ filters: { section: 'local' } });
  await flush();
  view = layer.getRowControls().feed;
  assert.equal(view.inView.key.title, 'World News API key required');
  assert.match(view.inView.key.hint, /WORLDNEWSAPI_KEY/);
  assert.equal(view.inView.error, null);

  // A key set meanwhile is picked up by the next refresh.
  worldNews = null;
  await layer.update();
  await flush();
  view = layer.getRowControls().feed;
  assert.equal(view.inView.key, null);
  assert.deepEqual(
    view.inView.items.map((item) => item.id),
    ['inside'],
  );
  assert.equal(view.key.title, 'Liveuamap key required');

  liveuamap = keyError('liveuamap', { keyRejected: true });
  await layer.update();
  view = layer.getRowControls().feed;
  assert.equal(view.key.title, 'Liveuamap refused its key');
  assert.equal(view.key.hint, 'Check LIVEUAMAP_API_KEY in Provider Settings');

  liveuamap = null;
  await layer.update();
  await flush();
  view = layer.getRowControls().feed;
  assert.equal(view.key, null);
  assert.equal(hotspotReads, 4, 'a missing key is asked again each refresh');
});

test("Local says when its provider's allowance for the day is spent, until a read passes", async (t) => {
  let quota = true;
  const { layer } = fixture(t, {
    height: 1_000_000,
    source: {
      getFeed: async (query) => {
        if (query.at && quota)
          throw keyError('worldnewsapi', { keyQuota: true });
        return {
          reports: [report('inside', { relevance: 'minor' })],
          nextBefore: null,
        };
      },
      getAreaOutline: async () => ukraine,
    },
  });
  layer.enable();
  await layer.update();
  await flush();
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  let view = layer.getRowControls().feed;
  assert.deepEqual(view.inView.key, {
    title: 'World News API limit reached for today',
    hint: 'News resumes tomorrow, or with a paid plan',
  });
  assert.equal(view.inView.error, null, 'a spent allowance is no failure');
  quota = false;
  await layer.update();
  await flush();
  view = layer.getRowControls().feed;
  assert.equal(view.inView.key, null);
  assert.deepEqual(
    view.inView.items.map((item) => item.id),
    ['inside'],
  );
});

test('a Conflicts feed read that passes clears its key notice', async (t) => {
  let refuse = true;
  const { layer } = fixture(t, {
    source: {
      getFeed: async (query) => {
        // The panel's feed page, not the map's read.
        if (query.limit === 60 && refuse) throw keyError('liveuamap');
        return {
          reports: [report('major', { severity: 3 })],
          nextBefore: null,
        };
      },
    },
  });
  layer.enable();
  await layer.update();
  await settle();
  assert.equal(layer.getRowControls().feed.key.title, 'Liveuamap key required');
  refuse = false;
  layer.setParams({ filters: { category: 'strike' } });
  await settle();
  const view = layer.getRowControls().feed;
  assert.equal(view.key, null);
  assert.deepEqual(
    view.items.map((item) => item.id),
    ['major'],
  );
});

test('the key providers the layer names match the key registry', () => {
  for (const [id, { envVar }] of Object.entries(NEWS_KEY_PROVIDERS)) {
    const entry = KEY_SETUP_KEYS.find((key) => key.id === id);
    assert.ok(entry, `${id} is in the key registry`);
    assert.deepEqual([...entry.envVars], [envVar]);
  }
});

test('a slower area read for where the camera was never lands over the area it came back to', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let centre = { lat: 49, lon: 36 };
  const pending = [];
  const { layer, camera } = fixture(t, {
    height: 1_000_000,
    centre: () => centre,
    source: {
      getAreaOutline: (point) =>
        point.lat > 45
          ? Promise.resolve(ukraine)
          : new Promise((resolve) => pending.push(resolve)),
    },
  });
  const look = async (at) => {
    centre = at;
    camera.moveEnd();
    t.mock.timers.tick(800);
    await flush();
  };
  layer.enable();
  await layer.update();
  await flush();
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  assert.equal(layer.getRowControls().feed.inView.area, 'Ukraine');
  // Out to sea, where the area read is slow, and back before it answers.
  await look({ lat: 43, lon: 34 });
  assert.equal(pending.length, 1);
  assert.equal(layer.getRowControls().feed.inView.areaLoading, true);
  await look({ lat: 49.6, lon: 36.2 });
  pending[0](noArea);
  await flush();
  const view = layer.getRowControls().feed;
  assert.equal(view.inView.area, 'Ukraine');
  assert.equal(view.inView.areaLoading, false);
  assert.equal(view.inView.loading, false);
});

test('leaving Local while its area is read sends no Local read', async (t) => {
  let answer = null;
  const localReads = [];
  // The camera stays put: only the section changes.
  const here = { lat: 49, lon: 36 };
  const { layer } = fixture(t, {
    height: 1_000_000,
    centre: () => here,
    source: {
      getFeed: async (query) => {
        if (query.relevance === '') localReads.push(query);
        return { reports: [], nextBefore: null };
      },
      getAreaOutline: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    },
  });
  layer.enable();
  await layer.update();
  await flush();
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  assert.equal(layer.getRowControls().feed.inView.loading, true);
  layer.setParams({ filters: { section: 'conflicts' } });
  await flush();
  assert.equal(layer.getRowControls().feed.inView.loading, false);
  answer(ukraine);
  await flush();
  assert.equal(localReads.length, 0);
  assert.equal(layer.getRowControls().feed.inView.loading, false);
});

test('a server without the area route keeps Local to the radius and is asked once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let centre = { lat: 49, lon: 36 };
  let areaReads = 0;
  const localReads = [];
  const { layer, camera } = fixture(t, {
    height: 1_000_000,
    centre: () => centre,
    source: {
      getFeed: async (query) => {
        if (query.relevance === '') localReads.push(query);
        return { reports: [report('near')], nextBefore: null };
      },
      getAreaOutline: async () => {
        areaReads++;
        throw Object.assign(
          new Error('News feed not configured on this server'),
          { status: 404, code: 'unavailable', unavailable: true },
        );
      },
    },
  });
  layer.enable();
  await layer.update();
  await flush();
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  assert.equal(areaReads, 1);
  assert.equal(localReads.length, 1);
  assert.equal(localReads[0].at, undefined);
  let view = layer.getRowControls().feed;
  assert.equal(view.inView.area, null);
  assert.equal(view.inView.areaLoading, false);
  assert.deepEqual(
    view.inView.items.map((item) => item.id),
    ['near'],
  );
  // The settles that follow do not ask for an area again.
  centre = { lat: 47, lon: 31 };
  camera.moveEnd();
  t.mock.timers.tick(800);
  await flush();
  assert.equal(areaReads, 1);
  // Turning the layer off and on asks again.
  layer.disable();
  layer.enable();
  await layer.update();
  await flush();
  assert.equal(areaReads, 2);
  view = layer.getRowControls().feed;
  assert.equal(view.inView.error, null);
});

test('Liveuamap and Natural Earth are credited once what they credit shows', async (t) => {
  const credits = [];
  const { layer } = fixture(t, {
    height: 1_000_000,
    credits,
    source: {
      getFeed: async (query) => ({
        reports:
          query.relevance === ''
            ? [report('near', { kind: 'rss' })]
            : [report('mapped', { kind: 'liveuamap', severity: 3 })],
        nextBefore: null,
      }),
      getAreaOutline: async () => ukraine,
    },
  });
  layer.enable();
  await layer.update();
  await flush();
  layer.getRowControls();
  assert.deepEqual(credits, ['liveuamap']);
  // The Local area's outline (the built-in server's are Natural Earth's).
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  assert.deepEqual(credits, ['liveuamap', 'natural-earth']);
  // Shown again: registered once.
  layer.setParams({ filters: { section: 'conflicts' } });
  await layer.update();
  await flush();
  layer.getRowControls();
  assert.deepEqual(credits, ['liveuamap', 'natural-earth']);
});

test('without Liveuamap reports or a Local area, nothing is credited', async (t) => {
  const credits = [];
  const { layer } = fixture(t, { height: 1_000_000, credits });
  layer.enable();
  await layer.update();
  await flush();
  layer.getRowControls();
  assert.deepEqual(credits, []);
});

test('a failed Conflicts read leaves Local reading with each refresh', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const failure = () => new Error('News feed unavailable');
  let local = failure();
  const { layer } = fixture(t, {
    height: 1_000_000,
    source: {
      getHotspots: async () => {
        throw failure();
      },
      getFeed: async (query) => {
        if (!query.at) throw failure();
        if (local) throw local;
        return {
          reports: [report('inside', { relevance: 'minor' })],
          nextBefore: null,
        };
      },
      getAreaOutline: async () => ukraine,
    },
  });
  layer.enable();
  await layer.update();
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  assert.equal(
    layer.getRowControls().feed.inView.error,
    'News feed unavailable',
  );
  // The area's read lands meanwhile; Conflicts still fails.
  local = null;
  await layer.update();
  await flush();
  const view = layer.getRowControls().feed;
  assert.deepEqual(
    view.inView.items.map((item) => item.id),
    ['inside'],
  );
  assert.equal(view.error, 'News feed unavailable');
});

test("a country's own news is one badge with a count, not markers piled on its centre", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const anchor = {
    lat: 49,
    lon: 36,
    place: 'Ukraine',
    precision: 'country',
    mappable: true,
  };
  const { layer, items } = fixture(t, {
    height: 1_000_000,
    source: {
      getFeed: async () => ({
        reports: [
          report('own-1', { relevance: 'minor', pins: [anchor] }),
          report('own-2', { relevance: 'minor', pins: [anchor] }),
          report('placed', { relevance: 'minor' }),
        ],
        nextBefore: null,
      }),
    },
  });
  const ids = () =>
    [...items('points'), ...items('icons')].map((item) => String(item.id));
  layer.enable();
  await layer.update();
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  assert.deepEqual(
    ids().filter((id) => /~\d+$/.test(id)),
    ['news:report:placed~0'],
  );
  assert.deepEqual(
    ids().filter((id) => id.startsWith('news:country:')),
    ['news:country:Ukraine'],
  );
  // Both are still listed, and one picked there gets its own marker.
  assert.equal(layer.getRowControls().feed.inView.items.length, 3);
  layer.setParams({ reportId: 'own-1' });
  await flush();
  assert.ok(ids().includes('news:report:own-1~0'));
});

test("a country badge is painted at the scene's pixel ratio, not the device's", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // A canvas that paints nothing and names its size in its data URL.
  const context = new Proxy(
    {},
    { get: () => () => ({ width: 0 }), set: () => true },
  );
  const originalDocument = globalThis.document;
  const originalRatio = globalThis.devicePixelRatio;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => context,
      toDataURL() {
        return `data:image/png;test,${this.width}`;
      },
    }),
  };
  globalThis.devicePixelRatio = 3;
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalRatio === undefined) delete globalThis.devicePixelRatio;
    else globalThis.devicePixelRatio = originalRatio;
  });
  const anchor = {
    lat: 49,
    lon: 36,
    place: 'Ukraine',
    precision: 'country',
    mappable: true,
  };
  const canvas = { height: 1800, clientHeight: 900 };
  const { layer, entries, items, preRender, drawFrame } = fixture(t, {
    height: 1_000_000,
    canvas,
    quality: { get: () => ({ pixelRatio: 3 }) },
    source: {
      getFeed: async () => ({
        reports: [
          report('own-1', { relevance: 'minor', pins: [anchor] }),
          report('own-2', { relevance: 'minor', pins: [anchor] }),
        ],
        nextBefore: null,
      }),
    },
  });
  layer.enable();
  await layer.update();
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  const badge = items('icons').find(
    (item) => String(item.id) === 'news:country:Ukraine',
  );
  assert.ok(badge, 'the badge is an icon');
  // 34 CSS px at 2 drawing-buffer pixels each: a 68 px disc on an 84 px
  // canvas (64/52 of it). At the device's 3 it would be 126.
  assert.equal(badge.image, 'data:image/png;test,84');
  assert.deepEqual(badge.size, [42, 42]);

  // Drawn at less, as past the GPU's limit: painted anew before the next frame.
  canvas.height = 900;
  drawFrame();
  assert.equal(
    items('icons').find((item) => item.id === badge.id).image,
    'data:image/png;test,42',
  );
  const drawn = entries.length;
  drawFrame();
  assert.equal(entries.length, drawn, 'only when their pixels change');

  // Off, and on again before news is read: nothing old is painted.
  layer.disable();
  assert.equal(preRender.size, 0);
  const cleared = entries.length;
  canvas.height = 1800;
  layer.enable();
  drawFrame();
  assert.equal(entries.length, cleared);
});

test('Local reports are listed an hour at most while they cannot be read again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let at = NOW;
  let failing = false;
  const { layer } = fixture(t, {
    height: 1_000_000,
    now: () => at,
    source: {
      getFeed: async (query) => {
        if (query.at && failing) throw new Error('News feed unavailable');
        return {
          reports: [report('inside', { relevance: 'minor' })],
          nextBefore: null,
        };
      },
      getAreaOutline: async () => ukraine,
    },
  });
  const listed = () =>
    layer.getRowControls().feed.inView.items.map((item) => item.id);
  layer.enable();
  await layer.update();
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  assert.deepEqual(listed(), ['inside']);
  // World News API's terms: its news is kept an hour at most, here too.
  failing = true;
  at += 59 * 60_000;
  await layer.update();
  await flush();
  assert.deepEqual(listed(), ['inside']);
  at += 2 * 60_000;
  await layer.update();
  await flush();
  assert.deepEqual(listed(), []);
});

test('a failed read keeps the layer on with an error; disable clears the overlay', async (t) => {
  const { layer, entries } = fixture(t, {
    source: { getFeed: async () => Promise.reject(new Error('boom')) },
  });
  layer.enable();
  assert.equal(await layer.update(), true);
  assert.equal(layer.getStats().error, 'boom');
  assert.equal(layer.getStats().sourceUnavailable, undefined);
  layer.disable();
  assert.deepEqual(entries.at(-1), []);
  assert.deepEqual(layer.getRowControls().feed.items, []);
});

test('narrowing the window and widening it again loses no report already read', async (t) => {
  const { layer } = fixture(t, {
    source: {
      // Two pages: the head page, and an older one behind its cursor.
      getFeed: async ({ before } = {}) =>
        before
          ? {
              reports: [
                report('earlier', { publishedAt: '2026-10-28T05:00:00.000Z' }),
              ],
              nextBefore: null,
            }
          : {
              reports: [
                report('recent', { publishedAt: '2026-10-28T09:30:00.000Z' }),
              ],
              nextBefore: '2026-10-28T09:30:00.000Z',
            },
    },
  });
  const shown = () => layer.getRowControls().feed.items.map((item) => item.id);
  layer.enable();
  await layer.update();
  for (let i = 0; i < 3; i++) await settle();
  assert.deepEqual(shown(), ['recent', 'earlier']);
  layer.setParams({ filters: { hours: 1 } });
  for (let i = 0; i < 3; i++) await settle();
  assert.deepEqual(shown(), ['recent']);
  layer.setParams({ filters: { hours: 24 } });
  for (let i = 0; i < 3; i++) await settle();
  assert.deepEqual(shown(), ['recent', 'earlier']);
});

test("a slower Local read for the area just left never replaces the current area's reports", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let centre = { lat: 49, lon: 36 };
  const pending = [];
  const russia = {
    area: { key: 'RU', name: 'Russia', kind: 'country', country: 'RU' },
    polygons: [
      {
        outer: [
          [38, 48],
          [40, 48],
          [40, 50.5],
          [38, 50.5],
        ],
        holes: [],
      },
    ],
    borders: [],
    disputed: [],
  };
  const { layer, camera } = fixture(t, {
    height: 1_000_000,
    centre: () => centre,
    source: {
      getAreaOutline: async (point) => (point.lon < 37.5 ? ukraine : russia),
      getFeed: (query) => {
        if (!(query.relevance === '' && query.limit === 500))
          return Promise.resolve({ reports: [], nextBefore: null });
        if (query.at.lon < 37.5)
          return Promise.resolve({
            reports: [report('kharkiv', { severity: 1 })],
            nextBefore: null,
          });
        // Russia's read is slow.
        return new Promise((resolve) => pending.push(resolve));
      },
    },
  });
  const look = async (at) => {
    centre = at;
    camera.moveEnd();
    t.mock.timers.tick(800);
    await flush();
  };
  const shown = () =>
    layer.getRowControls().feed.inView.items.map((item) => item.id);
  layer.enable();
  await layer.update();
  await flush();
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  assert.deepEqual(shown(), ['kharkiv']);
  await look({ lat: 49, lon: 39 });
  assert.equal(pending.length, 1);
  await look({ lat: 49, lon: 36 });
  pending[0]({
    reports: [
      report('belgorod', {
        severity: 1,
        pins: [{ lat: 49, lon: 39, place: 'Rossosh', mappable: true }],
      }),
    ],
    nextBefore: null,
  });
  await flush();
  const view = layer.getRowControls().feed;
  assert.equal(view.inView.area, 'Ukraine');
  assert.equal(view.inView.loading, false);
  assert.deepEqual(shown(), ['kharkiv']);
});

test('a click on a marker selects its report, on a beacon chooses its hotspot, on the map clears', async (t) => {
  const { layer, items, click, clickHandlers, flights } = fixture(t, {
    height: 500_000,
  });
  layer.enable();
  await layer.update();
  await flush();
  const marker = [...items('points'), ...items('icons')].find((item) =>
    String(item.id).startsWith('news:report:major~'),
  );
  assert.ok(marker, 'the report has a marker');
  // Drawn over everything, clamped to the ground, at an ECEF position.
  assert.equal(marker.height, 'clampGround');
  assert.equal(marker.disableDepthTest, Number.POSITIVE_INFINITY);
  assert.ok(Number.isFinite(marker.pos.x));
  click({ set: 'news:1:points', id: marker.id, surface: false });
  assert.equal(layer.getRowControls().feed.selected.id, 'major');
  click(null);
  assert.equal(layer.getRowControls().feed.selected, null);
  click({ set: 'news:1:boxes', id: 'news:hotspot:ua-ru-war', surface: false });
  assert.equal(layer.getRowControls().feed.filters.hotspot, 'ua-ru-war');
  // Choosing the hotspot flies over its box.
  assert.deepEqual(flights.at(-1).destination, {
    rect: { west: 22, south: 44, east: 42, north: 56 },
  });
  layer.disable();
  assert.equal(clickHandlers.size, 0);
});

// A ground floor (`groundFloor`'s shape) whose cells are warm once `warm`
// holds; its floor at a place is 1,000 m plus the latitude, so each pin's
// height says where it was read. `resolveGroundFloorCells` waits for
// `release()`, then warms them, unless told to fail.
function fakeGroundFloor({ warm = true, fails = false } = {}) {
  let release = () => {};
  const floor = {
    warm,
    resolves: [],
    heightAt: (lat) => 1_000 + lat,
    cachedGroundFloor: (lat) => (floor.warm ? floor.heightAt(lat) : null),
    resolveGroundFloorCells: (points) => {
      floor.resolves.push(points);
      return new Promise((resolve) => {
        release = () => {
          if (!fails) floor.warm = true;
          resolve();
        };
      });
    },
    release: () => release(),
  };
  return floor;
}

const reportPins = (items) =>
  ['halos', 'points', 'icons'].flatMap((part) =>
    items(part)
      .filter((item) => String(item.id).startsWith('news:report:'))
      .map((item) => ({ part, item })),
  );

const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-3;

test('report pins stand on the ground floor at a height of their own, drawn over everything', async (t) => {
  const groundFloor = fakeGroundFloor();
  const { layer, items } = fixture(t, { height: 500_000, groundFloor });
  layer.enable();
  await layer.update();
  await flush();
  const pins = reportPins(items);
  // A halo rings the pressing report's marker; markers are icons or dots.
  assert.ok(
    pins.some(({ part }) => part === 'halos'),
    'a halo is drawn',
  );
  assert.ok(
    pins.some(({ part }) => part !== 'halos'),
    'a marker is drawn',
  );
  for (const { item } of pins) {
    // Clamped with its floor given: the renderer stands it there while the
    // eye is far, and clamps it only up close.
    assert.equal(item.height, 'clampGround', item.id);
    assert.ok(Number.isFinite(item.floor), item.id);
    assert.equal(item.disableDepthTest, Number.POSITIVE_INFINITY, item.id);
  }
  // Each at the floor of its own place.
  const { lat, lon } = reportMarkerPosition(report('major'), 0);
  const marker = pins.find(
    ({ part, item }) => part !== 'halos' && item.id === 'news:report:major~0',
  );
  assert.ok(marker, "the major report's marker is drawn");
  assert.ok(
    near(marker.item.pos, fromDegrees(lon, lat, groundFloor.heightAt(lat))),
    'on its floor',
  );
  assert.equal(marker.item.floor, groundFloor.heightAt(lat), 'its floor given');
  const halo = pins.find(({ item }) => item.id === 'news:report:major~0~halo');
  assert.ok(halo, 'the pressing report has a halo');
  assert.ok(near(halo.item.pos, marker.item.pos), 'the halo rings it');
  assert.equal(groundFloor.resolves.length, 0, 'warm floors are not asked');
  layer.disable();
});

// A major event with a picture: its card stands at its marker.
const picturedMajor = () => [
  report('major', {
    severity: 3,
    event: {
      size: 3,
      severity: 3,
      lastAt: '2026-10-28T09:30:00.000Z',
      sides: [],
      image: { url: 'https://example.com/major.jpg', publisher: 'Example' },
    },
  }),
];

test('a report pin and its card wait for its floor, never at sea level, and stand on it once read', async (t) => {
  const groundFloor = fakeGroundFloor({ warm: false });
  const handed = [];
  const reports = picturedMajor();
  const { layer, items } = fixture(t, {
    height: 500_000,
    groundFloor,
    source: { getFeed: async () => ({ reports, nextBefore: null }) },
    pictureCards: (cards) => handed.push(cards),
  });
  layer.enable();
  await layer.update();
  await flush();
  // Not read yet: no pin and no card, and the floors are asked for.
  assert.equal(reportPins(items).length, 0, 'no pin before its floor');
  assert.ok(handed.length > 0, 'the host is handed the cards');
  assert.ok(
    handed.every((cards) => cards.length === 0),
    'no card before its floor',
  );
  assert.ok(groundFloor.resolves.flat().length > 0, 'the floors are asked');
  // The read brings them: the pins and cards stand on their floors.
  groundFloor.release();
  await flush();
  const pins = reportPins(items);
  assert.ok(pins.length > 0, 'the pins are drawn once their floor is read');
  for (const { item } of pins) {
    assert.equal(item.height, 'clampGround', item.id);
    assert.ok(Number.isFinite(item.floor), item.id);
  }
  const cards = handed.at(-1);
  assert.ok(cards.length > 0, 'the cards come with them');
  for (const card of cards)
    assert.equal(card.height, groundFloor.heightAt(card.lat), card.id);
  layer.disable();
});

// The layer's own picture cards are drawn on a canvas, which Node lacks:
// the selected report's card stands for them.
test("the selected report's card waits for its marker's floor too", async (t) => {
  const groundFloor = fakeGroundFloor({ warm: false });
  const reports = picturedMajor();
  const { layer, entries } = fixture(t, {
    height: 500_000,
    groundFloor,
    source: { getFeed: async () => ({ reports, nextBefore: null }) },
  });
  layer.enable();
  await layer.update();
  await flush();
  layer.setParams({ reportId: 'major' });
  await flush();
  const cardsIn = (list) =>
    (list ?? []).filter(
      (entry) =>
        entry.id.startsWith('event-card:') ||
        entry.id.startsWith('selected-report:'),
    );
  assert.equal(cardsIn(entries.at(-1)).length, 0, 'no card at sea level');
  groundFloor.release();
  await flush();
  const cards = cardsIn(entries.at(-1));
  assert.ok(
    cards.some((entry) => entry.id === 'selected-report:major'),
    "the selected report's card",
  );
  const { lat, lon } = reportMarkerPosition(report('major'), 0);
  const floor = fromDegrees(lon, lat, groundFloor.heightAt(lat));
  // At the marker as drawn (a getter, read each frame), at its floor here.
  for (const entry of cards)
    assert.ok(near(entry.position(), floor), `${entry.id} on the floor`);
  layer.disable();
});

test("zoomed out, a host's picture card asks for no floor and stands at height 0 until one is read", async (t) => {
  const groundFloor = fakeGroundFloor({ warm: false });
  const reports = [
    report('major', {
      severity: 3,
      event: {
        size: 1,
        lastAt: '2026-10-28T09:00:00.000Z',
        sides: [],
        image: { url: 'https://example.com/major.jpg', publisher: 'Example' },
      },
    }),
  ];
  const handed = [];
  const { layer } = fixture(t, {
    height: 20_000_000,
    groundFloor,
    source: { getFeed: async () => ({ reports, nextBefore: null }) },
    pictureCards: (cards) => handed.push(cards),
  });
  layer.enable();
  await layer.update();
  layer.setParams({ filters: { minSeverity: 0 } });
  await flush();
  const cards = handed.at(-1);
  assert.deepEqual(
    cards.map((card) => [card.id, card.height]),
    [['major', 0]],
  );
  assert.equal(groundFloor.resolves.length, 0, 'no floor asked for');
  layer.disable();
});

test('a floor read that brings no floor is not asked again in a loop, and its pins clamp to the ground until one does', async (t) => {
  const groundFloor = fakeGroundFloor({ warm: false, fails: true });
  const { layer, items } = fixture(t, { height: 500_000, groundFloor });
  layer.enable();
  await layer.update();
  await flush();
  assert.equal(reportPins(items).length, 0, 'no pin before the first read');
  // Each read fails. A read asks again only for a render made while it
  // ran: once the layer is still, the reads stop.
  let reads = -1;
  for (let i = 0; i < 5 && groundFloor.resolves.length !== reads; i++) {
    reads = groundFloor.resolves.length;
    groundFloor.release();
    await flush();
    await flush();
  }
  assert.equal(groundFloor.resolves.length, reads, 'no loop of reads');
  assert.ok(reads <= 3, `${reads} reads`);
  // Drawn as without a ground floor: clamped at any distance, no floor.
  const clamped = reportPins(items);
  assert.ok(clamped.length > 0, 'the pins are drawn');
  for (const { item } of clamped) {
    assert.equal(item.height, 'clampGround', item.id);
    assert.equal(item.floor, undefined, item.id);
  }
  // A later render asks again; the pins stand on the floor that read brings.
  await layer.update();
  await flush();
  assert.equal(groundFloor.resolves.length, reads + 1, 'asked again');
  groundFloor.warm = true;
  groundFloor.release();
  await flush();
  const pins = reportPins(items);
  assert.ok(pins.length > 0, 'the pins stay drawn');
  for (const { item } of pins)
    assert.ok(Number.isFinite(item.floor), item.id);
  layer.disable();
});

test('with the terrain heights unreachable, a report keeps its marker and its card', async (t) => {
  let asked = 0;
  const terrain = createTerrainHeights({
    source: {
      async getHeights() {
        asked += 1;
        throw new TypeError('Failed to fetch');
      },
    },
  });
  const groundFloor = createGroundFloor({ terrain });
  const handed = [];
  const reports = picturedMajor();
  const { layer, items } = fixture(t, {
    height: 500_000,
    groundFloor,
    source: { getFeed: async () => ({ reports, nextBefore: null }) },
    pictureCards: (cards) => handed.push(cards),
  });
  layer.enable();
  await layer.update();
  // The failed read first loads the geoid model: wait for the marker, not
  // for a time.
  const deadline = Date.now() + 5_000;
  while (!reportPins(items).length && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(asked > 0, 'the heights were asked for');
  const { lat, lon } = reportMarkerPosition(report('major'), 0);
  assert.equal(groundFloor.cachedGroundFloor(lat, lon), null);
  const pins = reportPins(items);
  assert.ok(pins.length > 0, 'the report has a marker');
  for (const { item } of pins) {
    assert.equal(item.height, 'clampGround', item.id);
    assert.equal(item.floor, undefined, item.id);
  }
  assert.deepEqual(
    handed.at(-1).map((card) => [card.id, card.height, card.heightNow()]),
    [['major', 0, 0]],
  );
  layer.disable();
});

test("a click on a mission label over a report's card never opens the card, and keeps the report", async (t) => {
  let activated = 0;
  const { layer, fake } = fixture(t, {
    height: 500_000,
    underLabel: true,
    // A report's card lies under every click.
    hitTestOverlay: (_x, _y, { sourceId } = {}) =>
      !sourceId || sourceId === NEWS_OVERLAY_SOURCE_ID
        ? {
            sourceId: NEWS_OVERLAY_SOURCE_ID,
            entry: { activate: () => activated++ },
          }
        : null,
  });
  layer.enable();
  await layer.update();
  await flush();
  layer.setParams({ reportId: 'major', pin: 0 });
  assert.equal(layer.getRowControls().feed.selected.id, 'major');

  fake.label.over = true;
  fake.click();
  assert.equal(activated, 0, 'the card beneath the label is not opened');
  assert.equal(
    layer.getRowControls().feed.selected.id,
    'major',
    'the label on top is its own click: the report stays selected',
  );

  // Off the label, the same click opens the card.
  fake.label.over = false;
  fake.click();
  assert.equal(activated, 1);
});

test('a covered news card and pin yield; the top news card acts over a trail or a vessel', async (t) => {
  let hits = [];
  const { layer, items, entries, click, flights } = fixture(t, {
    height: 500_000,
    hitTestOverlay: (_x, _y, { sourceId } = {}) =>
      hits.find((hit) => !sourceId || hit.sourceId === sourceId) || null,
  });
  layer.enable();
  await layer.update();
  await flush();
  const marker = [...items('points'), ...items('icons')].find((item) =>
    String(item.id).startsWith('news:report:major~'),
  );
  click({ set: 'news:1:points', id: marker.id, surface: false });
  const card = entries.flat().find((entry) => entry.activate);
  assert.ok(card, 'an actionable news card was published');
  let activations = 0;
  const activate = card.activate;
  card.activate = () => {
    activations++;
    return activate();
  };
  hits = [
    { sourceId: 'earthquakes', entryId: 'quake:cover' },
    { sourceId: 'news', entry: card },
  ];
  const before = layer.getRowControls().feed;
  const flightCount = flights.length;
  click(null);
  assert.equal(activations, 0, 'a covered news card does not activate');
  assert.equal(layer.getRowControls().feed.selected.id, 'major');
  assert.deepEqual(layer.getRowControls().feed.filters, before.filters);
  assert.equal(flights.length, flightCount);
  // A news pin under another layer's card is that card's click too.
  layer.setParams({ clear: true });
  click({ set: 'news:1:points', id: marker.id, surface: false });
  assert.equal(layer.getRowControls().feed.selected, null, 'covered pin');
  hits = [];
  click({ set: 'news:1:points', id: marker.id, surface: false });
  assert.equal(layer.getRowControls().feed.selected.id, 'major');
  hits = [{ sourceId: 'news', entry: card }];
  click(null);
  assert.equal(activations, 1, 'the unobscured news card acts once');
  // A flight trail is registered so every layer reads a click on it as a
  // no-op (src/data/trailRenderer.js). Under the top news card it must not
  // make the card dead.
  assert.equal(findPickOwner('gev-trail:fl-a1b2c3:head'), 'trails');
  click({
    set: 'trail:1:lines',
    id: 'gev-trail:fl-a1b2c3:head',
    surface: false,
  });
  assert.equal(activations, 2, 'the news card acts over a flight trail');
  // Over a vessel (a layer that acts on its pick) the card on top acts too;
  // the vessel layer stands aside under it, so one click does one thing.
  registerPickOwner('test-vessels', (id) => id === '353136000');
  try {
    click({ set: 'vessels:1', id: '353136000', surface: false });
    assert.equal(activations, 3, 'the news card acts over a vessel');
  } finally {
    unregisterPickOwner('test-vessels');
  }
});

test('zoomed out, a hotspot is one beacon; off, nothing draws; destroyed, the sets go', async (t) => {
  const { layer, items } = fixture(t);
  assert.deepEqual(items('points'), []);
  layer.enable();
  await layer.update();
  const beacon = items('points').find(
    (item) => item.id === 'news:hotspot:ua-ru-war',
  );
  assert.ok(beacon);
  assert.equal(beacon.outlineWidth, 2);
  assert.equal(beacon.color.length, 4);
  layer.disable();
  assert.deepEqual(items('points'), []);
  layer.destroy();
  assert.deepEqual(items('points'), []);
});

const WORLDWIDE_ONLY = {
  hotspots: [
    {
      id: 'worldwide',
      name: 'Worldwide',
      bbox: [-180, -90, 180, 90],
      focus: { lat: 0, lon: 0 },
      last24h: 2,
      parties: [],
    },
  ],
  categories: [],
  lastRunAt: null,
};
// A keyed backend lists only `worldwide` and filters the feed by hotspot.
const keyedLike = (ids) => async (query) => ({
  reports: ids
    .map((id) =>
      report(id, {
        severity: 3,
        hotspotId: 'worldwide',
        hotspotIds: ['worldwide'],
      }),
    )
    .filter(
      (item) =>
        !query.hotspot ||
        query.hotspot === 'all' ||
        item.hotspotIds.includes(query.hotspot),
    ),
  nextBefore: null,
});

test('a hotspot the news server does not list leaves the feed unfiltered', async (t) => {
  const { layer } = fixture(t, {
    source: {
      getHotspots: async () => WORLDWIDE_ONLY,
      getFeed: keyedLike(['a', 'b']),
    },
  });
  layer.enable();
  await layer.update();
  await settle();
  const ids = () => layer.getRowControls().feed.items.map((item) => item.id);
  assert.deepEqual(ids(), ['a', 'b']);
  assert.equal(layer.hasHotspot('iran-hormuz'), false);
  assert.equal(layer.openHotspot('iran-hormuz'), false);
  await layer.update();
  await settle();
  assert.equal(layer.getRowControls().feed.filters.hotspot, 'all');
  assert.deepEqual(ids(), ['a', 'b']);
});

test("the selected report answers with its publication time and the card's other sides", async (t) => {
  const side = (id, extra = {}) => ({
    url: `https://example.com/${id}`,
    title: `Side ${id}`,
    publisher: `Publisher ${id}`,
    publishedAt: '2026-10-28T08:00:00.000Z',
    side: 'RU',
    ...extra,
  });
  const lead = report('lead', {
    event: {
      size: 6,
      severity: 2,
      status: 'both-sides',
      lastAt: '2026-10-28T09:30:00.000Z',
      sides: [
        side('lead', { url: 'https://example.com/lead' }),
        side('one', { url: '' }),
        side('again', { title: 'Side one', url: '' }),
        side('two'),
        side('old', { publishedAt: '2026-10-20T08:00:00.000Z' }),
      ],
      image: null,
    },
  });
  let at = NOW;
  const { layer } = fixture(t, {
    now: () => at,
    source: { getFeed: async () => ({ reports: [lead], nextBefore: null }) },
  });
  layer.enable();
  await layer.update();
  await settle();
  assert.equal(layer.getSelectedFeedCard(), null);
  layer.setParams({ reportId: 'lead' });
  const card = layer.getSelectedFeedCard();
  assert.equal(card.id, 'lead');
  assert.equal(card.publishedAt, '2026-10-28T09:00:00.000Z');
  assert.deepEqual(card.place, {
    name: 'Kharkiv',
    precision: 'city',
    lat: 50,
    lon: 36,
  });
  assert.match(card.published, /^Published .*UTC$/);
  assert.equal(card.sources, '6 sources');
  assert.deepEqual(
    card.grouped.map((entry) => entry.title),
    ['Side one', 'Side one', 'Side two'],
  );
  // The selected report has left the window.
  at = NOW + 3 * 86_400_000;
  assert.equal(layer.getSelectedFeedCard(), null);
});

test('the selected report gives no place without a whole point', async (t) => {
  const reports = [
    report('half', { geo: { place: 'Kharkiv', lat: 50 } }),
    report('origin', { geo: { place: 'Null Island', lat: 0, lon: 0 } }),
  ];
  const { layer } = fixture(t, {
    now: () => NOW,
    source: { getFeed: async () => ({ reports, nextBefore: null }) },
  });
  layer.enable();
  await layer.update();
  await settle();
  layer.setParams({ reportId: 'half' });
  assert.equal(layer.getSelectedFeedCard().place, null);
  layer.setParams({ reportId: 'origin' });
  assert.deepEqual(layer.getSelectedFeedCard().place, {
    name: 'Null Island',
    precision: 'city',
    lat: 0,
    lon: 0,
  });
});

// Reports an hour apart, the newest at 09:30 (half an hour before NOW).
const hourly = () => ({
  getFeed: async (query) => ({
    reports: ['09:30', '08:30', '07:30', '06:30', '05:30']
      .map((time, index) =>
        report(`at-${time}`, {
          severity: index === 4 ? 1 : 2,
          publishedAt: `2026-10-28T${time}:00.000Z`,
          pins: [
            { lat: 50 + index, lon: 36, place: 'Kharkiv', mappable: true },
          ],
        }),
      )
      .slice(0, query.limit),
    nextBefore: null,
  }),
});
const RANGE = {
  from: Date.parse('2026-10-28T07:00:00Z'),
  to: Date.parse('2026-10-28T09:00:00Z'),
};

test('a time range lists only the reports published in it, and Prev and Next step through those', async (t) => {
  const { layer, calls } = fixture(t, { source: hourly(), reduced: true });
  layer.enable();
  await layer.update();
  await settle();
  const listed = () => layer.getRowControls().feed.items.map((item) => item.id);
  const before = listed();
  assert.deepEqual(before, ['at-09:30', 'at-08:30', 'at-07:30', 'at-06:30']);
  const reads = calls.feed.length;
  layer.setParams({ filters: { range: RANGE } });
  // Kept by the filters and the list, read from what is already loaded.
  assert.deepEqual(layer.getRowControls().feed.filters.range, RANGE);
  assert.deepEqual(listed(), ['at-08:30', 'at-07:30']);
  assert.equal(calls.feed.length, reads, 'a range reads nothing');
  const chip = (id) =>
    layer.getRowControls().chips.find((one) => one.id === id);
  chip('next-report').onClick();
  assert.equal(layer.getRowControls().feed.selected.id, 'at-08:30');
  chip('next-report').onClick();
  assert.equal(layer.getRowControls().feed.selected.id, 'at-07:30');
  chip('next-report').onClick();
  assert.equal(layer.getRowControls().feed.selected.id, 'at-08:30');
  // The other filters still apply inside the range.
  layer.setParams({
    filters: {
      minSeverity: 0,
      range: { ...RANGE, from: Date.parse('2026-10-28T05:00:00Z') },
    },
  });
  assert.deepEqual(listed(), ['at-08:30', 'at-07:30', 'at-06:30', 'at-05:30']);
  // Cleared, the list is the whole window as before.
  layer.setParams({ filters: { minSeverity: 2, range: null } });
  assert.deepEqual(listed(), before);
});

test('the feed view gives the publication times the list holds before a range narrows it', async (t) => {
  const { layer } = fixture(t, { source: hourly() });
  layer.enable();
  await layer.update();
  await settle();
  const times = () => layer.getRowControls().feed.times;
  const all = ['09:30', '08:30', '07:30', '06:30'].map((time) =>
    Date.parse(`2026-10-28T${time}:00Z`),
  );
  assert.deepEqual(times(), all);
  // Every older page is read: the times are whole for the window.
  assert.equal(layer.getRowControls().feed.timesFrom, NOW - 24 * 3_600_000);
  layer.setParams({ filters: { range: RANGE } });
  assert.deepEqual(times(), all, 'the range does not narrow them');
  // The other filters do.
  layer.setParams({ filters: { minSeverity: 0 } });
  assert.equal(times().length, 5);
  layer.setParams({ filters: { minSeverity: 3 } });
  assert.deepEqual(times(), []);
});

test('with older pages unread, the times are whole only from the oldest report loaded', async (t) => {
  const { layer } = fixture(t, {
    source: {
      getFeed: async () => ({
        reports: [
          report('new', { publishedAt: '2026-10-28T09:30:00.000Z' }),
          report('minor', {
            severity: 0,
            publishedAt: '2026-10-28T04:00:00.000Z',
          }),
        ],
        nextBefore: '2026-10-28T04:00:00.000Z',
      }),
    },
  });
  layer.enable();
  await layer.update();
  await settle();
  const view = layer.getRowControls().feed;
  assert.equal(view.hasMore, true);
  // The oldest loaded, whether or not the filters list it.
  assert.equal(view.timesFrom, Date.parse('2026-10-28T04:00:00Z'));
});

test('a feed cut to its limit has whole times only from the oldest report kept', async (t) => {
  // One report a minute, one more than the feed keeps, and no older page.
  const minutesAgo = (minutes) => NOW - minutes * 60_000;
  const { layer } = fixture(t, {
    source: {
      getFeed: async () => ({
        reports: Array.from({ length: NEWS_FEED_MAX + 1 }, (_, index) =>
          report(`minute-${index + 1}`, {
            publishedAt: new Date(minutesAgo(index + 1)).toISOString(),
          }),
        ),
        nextBefore: null,
      }),
    },
  });
  layer.enable();
  await layer.update();
  await settle();
  let view = layer.getRowControls().feed;
  assert.equal(view.hasMore, false);
  assert.equal(view.times.length, NEWS_FEED_MAX);
  // The report dropped is older, so the window is not whole.
  assert.equal(view.timesFrom, minutesAgo(NEWS_FEED_MAX) + 1);
  // The filters do not change the bound: it comes from the whole feed.
  layer.setParams({ filters: { minSeverity: 3 } });
  await settle();
  view = layer.getRowControls().feed;
  assert.deepEqual(view.times, []);
  assert.equal(view.timesFrom, minutesAgo(NEWS_FEED_MAX) + 1);
  // A shorter window starts after the oldest report kept.
  layer.setParams({ filters: { hours: 1 } });
  await settle();
  assert.equal(layer.getRowControls().feed.timesFrom, NOW - 3_600_000);
});

test('markers published outside a time range dim, and come back when it clears', async (t) => {
  const { layer, items } = fixture(t, { source: hourly(), height: 500_000 });
  layer.enable();
  await layer.update();
  await settle();
  const alphas = () =>
    Object.fromEntries(
      [...items('points'), ...items('icons')]
        .filter((item) => /report:at-.*~0$/.test(String(item.id)))
        .map((item) => [
          String(item.id)
            .replace(/^.*report:/, '')
            .replace(/~0$/, ''),
          item.alpha ?? item.color[3],
        ]),
    );
  const before = alphas();
  assert.deepEqual(Object.keys(before).sort(), [
    'at-06:30',
    'at-07:30',
    'at-08:30',
    'at-09:30',
  ]);
  layer.setParams({ filters: { range: RANGE } });
  const ranged = alphas();
  // Inside the range as before; outside, still drawn but faint.
  assert.equal(ranged['at-08:30'], before['at-08:30']);
  assert.equal(ranged['at-07:30'], before['at-07:30']);
  for (const id of ['at-09:30', 'at-06:30']) {
    assert.ok(ranged[id] < before[id] / 2, `${id} dims`);
    assert.ok(ranged[id] > 0, `${id} still shows`);
  }
  // The map still counts every marker.
  assert.equal(layer.getStats().count, 4);
  layer.setParams({ filters: { range: null } });
  assert.deepEqual(alphas(), before);
});

test("a host's picture cards keep to a time range, and come back when it clears", async (t) => {
  const pictured = (id, time) =>
    report(id, {
      severity: 2,
      publishedAt: `2026-10-28T${time}:00.000Z`,
      event: {
        size: 1,
        lastAt: `2026-10-28T${time}:00.000Z`,
        sides: [],
        image: { url: `https://example.com/${id}.jpg`, publisher: 'Example' },
      },
    });
  const reports = [pictured('new', '09:30'), pictured('mid', '08:30')];
  const handed = [];
  const { layer } = fixture(t, {
    height: 500_000,
    source: { getFeed: async () => ({ reports, nextBefore: null }) },
    pictureCards: (cards) => handed.push(cards),
  });
  layer.enable();
  await layer.update();
  await settle();
  const ids = () => handed.at(-1).map((card) => card.id);
  assert.deepEqual(ids(), ['new', 'mid']);
  layer.setParams({ filters: { range: RANGE } });
  assert.deepEqual(ids(), ['mid'], 'a report outside the range has no card');
  layer.setParams({ filters: { range: null } });
  assert.deepEqual(ids(), ['new', 'mid']);
});

test('turning News off drops the time range', async (t) => {
  const { layer } = fixture(t, { source: hourly() });
  layer.enable();
  await layer.update();
  await settle();
  layer.setParams({ filters: { range: RANGE } });
  assert.deepEqual(layer.getRowControls().feed.filters.range, RANGE);
  layer.disable();
  layer.enable();
  await layer.update();
  await settle();
  assert.equal(layer.getRowControls().feed.filters.range, null);
  assert.equal(layer.getRowControls().feed.items.length, 4);
});

test('a country badge dims when none of its reports is in the time range', async (t) => {
  const anchor = {
    lat: 49,
    lon: 36,
    place: 'Ukraine',
    precision: 'country',
    mappable: true,
  };
  const { layer, items } = fixture(t, {
    height: 1_000_000,
    source: {
      getFeed: async () => ({
        reports: ['09:30', '09:15'].map((time) =>
          report(`own-${time}`, {
            relevance: 'minor',
            publishedAt: `2026-10-28T${time}:00.000Z`,
            pins: [anchor],
          }),
        ),
        nextBefore: null,
      }),
    },
  });
  layer.enable();
  await layer.update();
  layer.setParams({ filters: { section: 'local' } });
  await flush();
  const badge = () =>
    [...items('icons'), ...items('points')].find(
      (item) => String(item.id) === 'news:country:Ukraine',
    );
  const alpha = (item) => item.alpha ?? item.color[3];
  const before = alpha(badge());
  layer.setParams({ filters: { range: RANGE } });
  assert.ok(alpha(badge()) < before / 2, 'out of range: faint');
  assert.ok(alpha(badge()) > 0, 'still there to click');
  layer.setParams({
    filters: {
      range: {
        from: Date.parse('2026-10-28T09:00:00Z'),
        to: Date.parse('2026-10-28T10:00:00Z'),
      },
    },
  });
  assert.equal(alpha(badge()), before, 'one report in range: full');
});

test('the selected report keeps its full marker outside a time range', async (t) => {
  const { layer, items } = fixture(t, { source: hourly(), height: 500_000 });
  layer.enable();
  await layer.update();
  await settle();
  layer.setParams({ reportId: 'at-09:30' });
  layer.setParams({ filters: { range: RANGE } });
  const marker = [...items('points'), ...items('icons')].find((item) =>
    String(item.id).endsWith('report:at-09:30~0'),
  );
  assert.equal(marker.alpha ?? marker.color[3], 1);
});

test('its area records are the reports the map shows, newest first, kept to a time range', async (t) => {
  const { layer } = fixture(t, { source: hourly(), reduced: true });
  assert.deepEqual(layer.getAreaRecords(), [], 'off: none');
  layer.enable();
  await layer.update();
  await settle();
  const records = layer.getAreaRecords();
  // The minor report is filtered out, as on the map.
  assert.deepEqual(
    records.map((record) => record.id),
    ['at-09:30', 'at-08:30', 'at-07:30', 'at-06:30'].map(
      (id) => `news-report:${id}`,
    ),
  );
  assert.deepEqual(
    { ...records[0], title: undefined },
    {
      id: 'news-report:at-09:30',
      lat: 50,
      lon: 36,
      title: undefined,
      place: 'Kharkiv',
      category: records[0].category,
      categoryLabel: records[0].categoryLabel,
      newsSeverity: 2,
      severityLabel: 'Significant',
      color: '#ffb800',
      age: records[0].age,
      reportId: 'at-09:30',
      publisher: records[0].publisher,
      publishedAt: '2026-10-28T09:30:00.000Z',
      positions: [{ lat: 50, lon: 36 }],
    },
  );
  assert.ok(records[0].title);
  assert.ok(records[0].categoryLabel);
  layer.setParams({ filters: { range: RANGE } });
  assert.deepEqual(
    layer.getAreaRecords().map((record) => record.id),
    ['news-report:at-08:30', 'news-report:at-07:30'],
  );
});

test('a report picked inside an area opens as the News list opens it', async (t) => {
  const { layer } = fixture(t, { source: hourly(), reduced: true });
  layer.enable();
  await layer.update();
  await settle();
  const [record] = layer.getAreaRecords();
  assert.equal(layer.openAreaRecord(record, 0), true);
  assert.equal(
    layer.getSelectedFeedCard()?.id,
    'at-09:30',
    'selected on the map',
  );
  assert.equal(
    layer.openAreaRecord({ ...record, reportId: 'gone' }),
    false,
    'left the feed',
  );
  layer.disable();
  assert.equal(layer.openAreaRecord(record), false, 'off');
});

test('a report pinned at several places gives every place with its record', async (t) => {
  const source = {
    getFeed: async () => ({
      reports: [
        report('roundup', {
          pins: [
            { lat: 50, lon: 30.5, place: 'Kyiv', mappable: true },
            { lat: 46.5, lon: 30.7, place: 'Odesa', mappable: true },
          ],
        }),
      ],
      nextBefore: null,
    }),
  };
  const { layer } = fixture(t, { source, reduced: true });
  layer.enable();
  await layer.update();
  await settle();
  const [record] = layer.getAreaRecords();
  assert.equal(record.place, 'Kyiv');
  assert.deepEqual(record.positions, [
    { lat: 50, lon: 30.5 },
    { lat: 46.5, lon: 30.7 },
  ]);
});

test('a cap that splits reports of one time does not mark that time whole', async (t) => {
  const tied = '2026-10-28T04:00:00.000Z';
  const reports = [
    ...Array.from({ length: NEWS_FEED_MAX - 1 }, (_, index) =>
      report(`newer-${index}`, {
        publishedAt: new Date(NOW - (index + 1) * 30_000).toISOString(),
      }),
    ),
    // A GDELT export's reports share its quarter hour.
    report('tied-a', { publishedAt: tied }),
    report('tied-b', { publishedAt: tied }),
  ];
  const { layer } = fixture(t, {
    source: { getFeed: async () => ({ reports, nextBefore: null }) },
  });
  layer.enable();
  await layer.update();
  await settle();
  const view = layer.getRowControls().feed;
  assert.equal(view.hasMore, false);
  assert.equal(view.times.length, NEWS_FEED_MAX);
  assert.equal(view.times.filter((ms) => ms === Date.parse(tied)).length, 1);
  // One 04:00 report was dropped, so 04:00 itself is not whole.
  assert.ok(view.timesFrom > Date.parse(tied));
});

test('a time with no news clears the map and the feed and says why', async (t) => {
  let noNews = false;
  const { layer } = fixture(t, {
    source: {
      getHotspots: async () => {
        if (noNews)
          throw Object.assign(new Error('No news before 1 Jan'), {
            noNews: true,
            retryable: false,
          });
        return hotspotsPayload;
      },
    },
  });
  layer.enable();
  await layer.update();
  await settle();
  assert.equal(layer.getStats().count, 2);
  assert.ok(layer.getRowControls().feed.items.length > 0);
  noNews = true;
  await layer.update();
  await settle();
  const feed = layer.getRowControls().feed;
  assert.equal(layer.getStats().count, 0);
  assert.deepEqual(feed.items, []);
  assert.equal(feed.error, 'No news before 1 Jan');
});

test('Local keeps no reports read at a later time once the clock moves back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let at = NOW;
  let fail = false;
  const { layer } = fixture(t, {
    height: 1_000_000,
    now: () => at,
    source: {
      getFeed: async (query) => {
        if (query.relevance === '' && query.limit === 500) {
          if (fail) throw new Error('boom');
          return {
            reports: [
              report('broad', {
                severity: 1,
                relevance: 'minor',
                publishedAt: new Date(NOW - 3 * 3_600_000).toISOString(),
              }),
            ],
            nextBefore: null,
          };
        }
        return { reports: [], nextBefore: null };
      },
    },
  });
  layer.enable();
  layer.setParams({ filters: { section: 'local' } });
  await layer.update();
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.deepEqual(
    layer.getRowControls().feed.inView.items.map((item) => item.id),
    ['broad'],
  );
  // Two hours back, the read fails: what was read later is not kept, though
  // it was published before then.
  at = NOW - 2 * 3_600_000;
  fail = true;
  await layer.update();
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.deepEqual(layer.getRowControls().feed.inView.items, []);
});

// Around the reports at 51° and 52° north (at-08:30 and at-07:30).
const AREA = {
  name: 'Area 1',
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [35, 50.5],
        [37, 50.5],
        [37, 52.5],
        [35, 52.5],
        [35, 50.5],
      ],
    ],
  },
};

test('an area keeps the list to the reports pinned inside it, and dims the markers outside', async (t) => {
  const { layer, items } = fixture(t, { source: hourly(), height: 500_000 });
  layer.enable();
  await layer.update();
  await settle();
  const listed = () => layer.getRowControls().feed.items.map((item) => item.id);
  layer.setParams({ filters: { area: AREA } });
  assert.equal(layer.getRowControls().feed.filters.area.name, 'Area 1');
  assert.deepEqual(listed(), ['at-08:30', 'at-07:30']);
  const alpha = (id) => {
    const item = items('points').find((one) =>
      String(one.id).endsWith(`report:${id}~0`),
    );
    return item.alpha ?? item.color[3];
  };
  assert.ok(alpha('at-09:30') < alpha('at-08:30') / 2, 'outside dims');
  // With a time range too, both apply.
  layer.setParams({ filters: { range: RANGE } });
  assert.deepEqual(listed(), ['at-08:30', 'at-07:30']);
  layer.setParams({
    filters: {
      range: {
        from: Date.parse('2026-10-28T08:00:00Z'),
        to: Date.parse('2026-10-28T10:00:00Z'),
      },
    },
  });
  assert.deepEqual(listed(), ['at-08:30']);
  layer.setParams({ filters: { area: null, range: null } });
  assert.deepEqual(listed(), ['at-09:30', 'at-08:30', 'at-07:30', 'at-06:30']);
});

test('a roundup counts in an area when any of its places is inside', async (t) => {
  const source = {
    getFeed: async () => ({
      reports: [
        report('roundup', {
          pins: [
            { lat: 46.5, lon: 30.7, place: 'Odesa', mappable: true },
            { lat: 51.5, lon: 36, place: 'Kharkiv', mappable: true },
          ],
        }),
        report('away', {
          pins: [{ lat: 46.5, lon: 30.7, place: 'Odesa', mappable: true }],
        }),
      ],
      nextBefore: null,
    }),
  };
  const { layer } = fixture(t, { source, reduced: true });
  layer.enable();
  await layer.update();
  await settle();
  layer.setParams({ filters: { area: AREA } });
  assert.deepEqual(
    layer.getRowControls().feed.items.map((item) => item.id),
    ['roundup'],
  );
});

test('turning News off or picking a hotspot drops the area; a shape that is no outline is ignored', async (t) => {
  const { layer } = fixture(t, { source: hourly() });
  layer.enable();
  await layer.update();
  await settle();
  layer.setParams({
    filters: {
      area: { name: 'Line', geometry: { type: 'LineString', coordinates: [] } },
    },
  });
  assert.equal(layer.getRowControls().feed.filters.area, null);
  layer.setParams({ filters: { area: AREA } });
  layer.disable();
  layer.enable();
  await layer.update();
  await settle();
  assert.equal(layer.getRowControls().feed.filters.area, null);
  layer.setParams({ filters: { area: AREA } });
  assert.equal(layer.openHotspot('ua-ru-war'), true);
  assert.equal(layer.getRowControls().feed.filters.area, null);
});

test('picking another hotspot or a country badge drops the area; the same hotspot keeps it', async (t) => {
  const anchor = {
    lat: 49,
    lon: 31,
    place: 'Ukraine',
    precision: 'country',
    mappable: true,
  };
  const { layer, click } = fixture(t, {
    height: 1_000_000,
    source: {
      getFeed: async () => ({
        reports: [
          report('national', { relevance: 'minor', pins: [anchor] }),
          report('placed', { relevance: 'minor' }),
        ],
        nextBefore: null,
      }),
    },
  });
  const area = () => layer.getRowControls().feed.filters.area;
  layer.enable();
  await layer.update();
  await settle();
  layer.setParams({ filters: { hotspot: 'ua-ru-war', area: AREA } });
  assert.equal(area().name, 'Area 1');
  layer.setParams({ filters: { hotspot: 'ua-ru-war' } });
  assert.equal(area().name, 'Area 1', 'the same hotspot keeps it');
  layer.setParams({ filters: { hotspot: 'all' } });
  assert.equal(area(), null, 'another hotspot drops it');
  layer.setParams({ filters: { section: 'local' } });
  await settle();
  layer.setParams({ filters: { area: AREA } });
  click({ set: 'news:1:icons', id: 'news:country:Ukraine', surface: false });
  assert.equal(area(), null, 'a country badge drops it');
  assert.equal(layer.getRowControls().feed.filters.section, 'local');
});

test('a report placed only at a country is not inside an area, in the list or its records', async (t) => {
  const country = {
    lat: 50.9,
    lon: 36,
    place: 'Ukraine',
    precision: 'country',
    mappable: true,
  };
  const source = {
    getFeed: async () => ({
      reports: [
        report('national', { pins: [country] }),
        report('city', {
          pins: [{ lat: 51, lon: 36, place: 'Sumy', mappable: true }],
        }),
        report('both', {
          pins: [
            country,
            { lat: 51.5, lon: 36.2, place: 'Kharkiv', mappable: true },
          ],
        }),
      ],
      nextBefore: null,
    }),
  };
  const { layer } = fixture(t, { source, reduced: true });
  layer.enable();
  await layer.update();
  await settle();
  layer.setParams({ filters: { area: AREA } });
  assert.deepEqual(
    layer.getRowControls().feed.items.map((item) => item.id),
    ['city', 'both'],
  );
  const records = layer.getAreaRecords();
  assert.deepEqual(records.map((record) => record.reportId).sort(), [
    'both',
    'city',
  ]);
  assert.deepEqual(
    records.find((record) => record.reportId === 'both').positions,
    [{ lat: 51.5, lon: 36.2 }],
  );
});

test('an area with no match on the pages read reads older pages for one', async (t) => {
  const pages = [];
  const source = {
    getFeed: async (query) => {
      pages.push(query.before ?? null);
      if (query.before)
        return {
          reports: [
            report('inside', {
              publishedAt: '2026-10-28T01:00:00.000Z',
              pins: [{ lat: 51, lon: 36, place: 'Sumy', mappable: true }],
            }),
          ],
          nextBefore: null,
        };
      return {
        reports: Array.from({ length: 30 }, (_, index) =>
          report(`away-${index}`, {
            publishedAt: new Date(NOW - (index + 1) * 60_000).toISOString(),
            pins: [{ lat: 46.5, lon: 30.7, place: 'Odesa', mappable: true }],
          }),
        ),
        nextBefore: '2026-10-28T02:00:00.000Z',
      };
    },
  };
  const { layer } = fixture(t, { source, reduced: true });
  layer.enable();
  await layer.update();
  await settle();
  const feedReads = () => pages.length;
  const before = feedReads();
  layer.setParams({ filters: { area: AREA } });
  await settle();
  assert.ok(feedReads() > before, 'an older page is read');
  assert.deepEqual(
    layer.getRowControls().feed.items.map((item) => item.id),
    ['inside'],
  );
});
