import assert from 'node:assert/strict';
import test from 'node:test';
import { createRiverGaugesLayer } from './index.js';
import { layerFeedState } from '../../data/feedState.js';
import { fromDegrees } from '../../geo/index.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';

const status = (category, stage = 4.2) => ({
  stage,
  stageUnit: 'ft',
  flow: 1.3,
  flowUnit: 'kcfs',
  category,
  time: '2026-10-24T01:15:00.000Z',
});
const gauge = (lid, category, lat = 30, lon = -97) => ({
  id: `river-gauge:${lid}`,
  lid,
  name: `Gauge ${lid}`,
  lat,
  lon,
  state: 'TX',
  wfo: 'EWX',
  observed: status(category),
  forecast: null,
});
const snapshot = (gauges, extra = {}) => ({
  gauges,
  generatedAt: '2026-10-24T02:00:00.000Z',
  stale: false,
  failedRegions: 0,
  ...extra,
});
const DETAIL = {
  lid: 'MODR1',
  usgsId: '08158930',
  inService: true,
  stageUnit: 'ft',
  flowUnit: 'cfs',
  thresholds: {
    action: { stage: 10, flow: null },
    minor: { stage: 13, flow: null },
    moderate: { stage: 14, flow: null },
    major: { stage: 18, flow: null },
  },
  crests: {
    historic: [{ time: '2015-10-30T16:12:00.000Z', stage: 16.1, flow: 11293 }],
    recent: [{ time: '2019-05-04T03:10:00.000Z', stage: 14.94, flow: 8402 }],
  },
};

/**
 * The real layer over renderer fakes: a draw port that keeps its sets, a
 * camera port above Texas, the globe's clicks, and an overlay host and pick
 * registry that keep what the layer gives them.
 */
function harness({ getSnapshot, getGauge = async () => DETAIL }) {
  const cards = new Map();
  const opened = [];
  const owners = new Map();
  const flights = [];
  const clicks = new Set();
  let followed = null;
  let cardHit = null;
  const camera = fakeCameraPort({
    pose: {
      lon: -97,
      lat: 30,
      height: 3_000_000,
      heading: 0,
      position: fromDegrees(-97, 30, 3_000_000),
    },
  });
  camera.port.flyToBounds = (sphere, options) =>
    flights.push({ sphere, options });
  Object.defineProperty(camera.port, 'followed', { get: () => followed });
  const viewer = {};
  const { draw } = bindFakeDraw(viewer, { camera: camera.port });
  const layer = createRiverGaugesLayer({
    source: { getSnapshot, getGauge, label: 'NOAA NWPS · OBSERVED' },
    overlayHost: {
      setEntries: (id, entries) => cards.set(id, entries),
      setVisible() {},
      clearSource: (id) => cards.delete(id),
    },
    picking: {
      resolvePickId: (hit) => (typeof hit?.id === 'string' ? hit.id : null),
      isOwnedByOtherLayer: (layerId, id) => id.startsWith('flight:'),
      registerPickOwner: (id, owns) => owners.set(id, owns),
      unregisterPickOwner: (id) => owners.delete(id),
      clickCard: () => cardHit,
    },
    pointer: { isPointerFree: () => true },
    openExternal: (url) => opened.push(url),
    input: () => ({
      onClick(handler) {
        clicks.add(handler);
        return () => clicks.delete(handler);
      },
    }),
  });
  layer.init(viewer);
  const set = () =>
    [...draw.sets.values()].find(
      (record) =>
        !record.disposed && record.spec.id.startsWith('river-gauges:'),
    );
  return {
    layer,
    viewer,
    flights,
    opened,
    owners,
    clicks,
    draw,
    set,
    card: () => cards.get('river-gauges')?.[0] || null,
    /** The points drawn, in the order they were given, by id. */
    points: () => [...(set()?.items.values() ?? [])],
    pointFor: (lid) => set()?.items.get(`river-gauge:${lid}`) ?? null,
    follow(target) {
      followed = target;
    },
    /** A left click on the globe: on a drawn gauge (or other id), or on nothing. */
    click(id, hit = null) {
      cardHit = hit;
      const topHit = id
        ? { set: set()?.spec.id ?? 'other', id, surface: false }
        : { set: '', id: '', surface: true };
      for (const handler of [...clicks]) handler({ topHit });
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a snapshot draws one point per gauge, floods on top and larger', async () => {
  const h = harness({
    getSnapshot: async () =>
      snapshot([
        gauge('MODR1', 'moderate'),
        gauge('CALM1', 'no_flooding'),
        gauge('GONE1', 'out_of_service'),
        gauge('ACTN1', 'action'),
      ]),
  });
  h.layer.enable();
  assert.equal(await h.layer.update(), true);
  const points = h.points();
  assert.equal(points.length, 4);
  // Drawn least severe first, so floods paint over quiet gauges.
  assert.equal(points.at(-1).id, 'river-gauge:MODR1');
  assert.equal(points[0].id, 'river-gauge:GONE1');
  assert.ok(h.pointFor('MODR1').pixelSize > h.pointFor('CALM1').pixelSize);
  assert.equal(h.pointFor('GONE1').color[3], 0.55, 'out of service is dimmed');
  assert.equal(h.pointFor('MODR1').color[3], 1);
  assert.deepEqual(h.pointFor('MODR1').color.slice(0, 3), [
    1,
    32 / 255,
    32 / 255,
  ]);
  assert.deepEqual(h.pointFor('MODR1').pos, { lon: -97, lat: 30 });
  assert.equal(h.pointFor('MODR1').disableDepthTest, Number.POSITIVE_INFINITY);
  assert.ok(h.pointFor('MODR1').scaleByDistance.nearValue > 1);
  assert.ok(
    h.pointFor('MODR1').scaleByDistance.farValue <
      h.pointFor('MODR1').scaleByDistance.nearValue,
  );
  assert.equal(h.set().show, true);
  const stats = h.layer.getStats();
  assert.equal(stats.count, 4);
  assert.equal(stats.countLabel, '4 gauges · 1 moderate · 1 at action');
  assert.equal(stats.countsByCategory.moderate, 1);
  assert.equal(stats.observedAt, Date.parse('2026-10-24T01:15:00.000Z'));
  assert.equal(layerFeedState(stats), 'nominal');
  const legend = h.layer.getRowControls().legend;
  assert.equal(legend.find((l) => l.label === 'Moderate flooding').count, 1);
  assert.ok(h.owners.get('river-gauges')('river-gauge:MODR1'));
});

test('the points set hides gauges beyond the horizon', async () => {
  const h = harness({
    getSnapshot: async () => snapshot([gauge('NEAR1', 'minor')]),
  });
  // Points skip the depth test, so the renderer culls the far side itself.
  assert.equal(h.set().spec.horizonCull, true);
  assert.equal(h.set().show, false);
  assert.match(h.set().spec.id, /^river-gauges:\d+:points$/);
});

test('a click opens the card, loads flood stages, and the card opens NWPS', async () => {
  const asked = [];
  const h = harness({
    getSnapshot: async () => snapshot([gauge('MODR1', 'moderate')]),
    getGauge: async (lid) => (asked.push(lid), DETAIL),
  });
  h.layer.enable();
  await h.layer.update();
  h.click('river-gauge:MODR1');
  let card = h.card();
  assert.equal(card.title, 'Gauge MODR1');
  assert.equal(card.accent, '#ff2020');
  assert.ok(card.details.includes('Moderate flooding'));
  assert.ok(card.details.includes('Loading flood stages…'));
  assert.ok(h.pointFor('MODR1').pixelSize > 13, 'selected point grows');
  await settle();
  card = h.card();
  assert.deepEqual(asked, ['MODR1']);
  assert.ok(
    card.details.includes(
      'Flood stages (ft): action 10 · minor 13 · moderate 14 · major 18',
    ),
    card.details.join('\n'),
  );
  assert.ok(card.details.includes('Recent crest 14.94\u00a0ft on May 4, 2019'));
  assert.ok(
    card.details.includes('Highest crest 16.1\u00a0ft on Oct 30, 2015'),
  );
  assert.ok(card.details.includes('USGS site 08158930'));
  // A click on the card itself opens the gauge page and keeps the selection.
  h.click(null, { sourceId: 'river-gauges', entryId: card.id });
  assert.deepEqual(h.opened, ['https://water.noaa.gov/gauges/MODR1']);
  assert.ok(h.card());
  // Another layer's card painted over a gauge is that layer's click: nothing
  // here opens or changes.
  h.click('river-gauge:MODR1', { sourceId: 'flights', entryId: 'x' });
  assert.deepEqual(h.opened, ['https://water.noaa.gov/gauges/MODR1']);
  assert.ok(h.card());
  // Another layer's aircraft leaves the selection alone; empty map clears it.
  h.click('flight:abc123');
  assert.ok(h.card());
  h.click(null);
  assert.equal(h.card(), null);
  assert.equal(h.pointFor('MODR1').pixelSize, 13);
  // Detail is kept for the session: reselecting asks NWPS nothing new.
  h.click('river-gauge:MODR1');
  await settle();
  assert.deepEqual(asked, ['MODR1']);
});

test('a failed detail read says so and is asked again on reselection', async () => {
  let fail = true;
  const h = harness({
    getSnapshot: async () => snapshot([gauge('MODR1', 'moderate')]),
    getGauge: async () => {
      if (fail) throw new Error('NWPS HTTP 502');
      return DETAIL;
    },
  });
  h.layer.enable();
  await h.layer.update();
  h.click('river-gauge:MODR1');
  await settle();
  assert.ok(h.card().details.includes('Flood stages unavailable'));
  h.click(null);
  fail = false;
  h.click('river-gauge:MODR1');
  await settle();
  assert.ok(
    h.card().details.some((line) => line.startsWith('Flood stages (ft)')),
  );
});

test('SHOW MOST SEVERE selects the worst flood and flies there', async () => {
  const h = harness({
    getSnapshot: async () =>
      snapshot([
        gauge('MINR1', 'minor', 30, -97),
        gauge('MAJR1', 'major', 40, -90),
        gauge('CALM1', 'no_flooding'),
      ]),
  });
  h.layer.enable();
  await h.layer.update();
  const chip = h.layer.getRowControls().chips[0];
  assert.equal(chip.disabled, false);
  assert.equal(chip.onClick(), true);
  assert.equal(h.card().title, 'Gauge MAJR1');
  assert.equal(h.flights.length, 1);
  const flight = h.flights[0];
  assert.deepEqual(flight.sphere.center, fromDegrees(-90, 40));
  assert.equal(flight.options.offset.range, 60_000);
});

test('a failed refresh keeps the gauges up as stale with a fixed error', async () => {
  let fail = false;
  const h = harness({
    getSnapshot: async () => {
      if (fail) throw new Error('NWPS HTTP 503');
      return snapshot([gauge('MODR1', 'moderate')]);
    },
  });
  h.layer.enable();
  await h.layer.update();
  fail = true;
  assert.equal(await h.layer.update(), false);
  const stats = h.layer.getStats();
  assert.equal(stats.count, 1);
  assert.equal(stats.stale, true);
  assert.equal(stats.error, 'NWPS HTTP 503');
  assert.equal(layerFeedState(stats), 'stale');
  assert.equal(h.points().length, 1);
});

test('a server snapshot with failed regions reads stale; none yet reads unavailable', async () => {
  const h = harness({
    getSnapshot: async () =>
      snapshot([gauge('MODR1', 'moderate')], { stale: true, failedRegions: 1 }),
  });
  h.layer.enable();
  await h.layer.update();
  assert.equal(h.layer.getStats().stale, true);
  assert.equal(h.layer.getStats().loadingLabel, 'Some regions not refreshed');

  const empty = harness({
    getSnapshot: async () => {
      throw new Error('NWPS HTTP 503');
    },
  });
  empty.layer.enable();
  await empty.layer.update();
  assert.equal(layerFeedState(empty.layer.getStats()), 'unavailable');
  assert.equal(empty.layer.getStats().stale, false);
});

test('a response landing after disable draws nothing; destroy releases the scene', async () => {
  let release;
  const h = harness({
    getSnapshot: () =>
      new Promise((resolve) => {
        release = () => resolve(snapshot([gauge('MODR1', 'moderate')]));
      }),
  });
  h.layer.enable();
  const pending = h.layer.update();
  assert.equal(h.layer.getStats().loading, true);
  h.layer.disable();
  release();
  assert.equal(await pending, false);
  assert.equal(h.points().length, 0);
  assert.equal(h.set().show, false);
  assert.equal(h.owners.size, 0);
  assert.equal(h.clicks.size, 0);
  assert.deepEqual(h.layer.getAnalystRecords(), []);
  const id = h.set().spec.id;
  h.layer.destroy();
  assert.equal(h.draw.set(id), undefined);
});

test('SHOW MOST SEVERE does nothing while the camera follows something', async () => {
  const h = harness({
    getSnapshot: async () => snapshot([gauge('MAJR1', 'major', 40, -90)]),
  });
  h.layer.enable();
  await h.layer.update();
  h.follow({ key: 'flights:abc123' });
  const chip = h.layer.getRowControls().chips[0];
  assert.equal(chip.disabled, true);
  assert.match(chip.title, /Stop following/);
  assert.equal(chip.onClick(), false);
  assert.equal(h.card(), null);
  assert.equal(h.flights.length, 0);
  h.follow(null);
  assert.equal(h.layer.getRowControls().chips[0].disabled, false);
});

test('a click on a gauge toggles it; another gauge moves the selection', async () => {
  const h = harness({
    getSnapshot: async () =>
      snapshot([gauge('MODR1', 'moderate'), gauge('MINR1', 'minor', 31, -96)]),
  });
  h.layer.enable();
  await h.layer.update();
  h.click('river-gauge:MODR1');
  assert.equal(h.pointFor('MODR1').pixelSize, 18);
  assert.deepEqual(h.pointFor('MODR1').outlineColor, [1, 1, 1, 1]);
  h.click('river-gauge:MINR1');
  assert.equal(h.card().title, 'Gauge MINR1');
  assert.equal(h.pointFor('MODR1').pixelSize, 13, 'the earlier gauge shrinks');
  h.click('river-gauge:MINR1');
  assert.equal(h.card(), null);
  assert.equal(h.pointFor('MINR1').pixelSize, 11);
});

test('a refresh keeps the selected gauge highlighted and its card up', async () => {
  let version = 0;
  const h = harness({
    getSnapshot: async () =>
      snapshot([gauge('MODR1', 'moderate')], {
        generatedAt: `2026-10-24T02:0${++version}:00.000Z`,
      }),
  });
  h.layer.enable();
  await h.layer.update();
  h.click('river-gauge:MODR1');
  await settle();
  await h.layer.update();
  assert.equal(h.pointFor('MODR1').pixelSize, 18);
  assert.equal(h.card().title, 'Gauge MODR1');
});

test('a layer on a viewer with no input takes no clicks and still draws', async () => {
  const viewer = {};
  const camera = fakeCameraPort({});
  bindFakeDraw(viewer, { camera: camera.port });
  const layer = createRiverGaugesLayer({
    source: {
      getSnapshot: async () => snapshot([gauge('MODR1', 'moderate')]),
      getGauge: async () => DETAIL,
    },
    input: () => {
      throw new Error('no input bound');
    },
  });
  layer.init(viewer);
  layer.enable();
  assert.equal(await layer.update(), true);
  assert.equal(layer.getStats().count, 1);
  layer.destroy();
});
