import assert from 'node:assert/strict';
import test from 'node:test';
import { createSeaLevelLayer } from './index.js';
import { layerFeedState } from '../../data/feedState.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import * as picking from '../../data/pickRegistry.js';
import { resolvePickedContext } from '../../data/pickedContext.js';
import { describeEntity } from '../../data/entityContext.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';

const HOUR = 3_600_000;
const station = (code, ageMs, lat = 52, lon = 4) => ({
  id: `sea-level:${code}`,
  code,
  name: `Station ${code}`,
  country: 'Netherlands',
  lat,
  lon,
  sensor: 'flt',
  lastIso: '2026-10-24T20:20:00.000Z',
  lastValue: 0.54,
  ageMs,
});
const snapshot = (stations, extra = {}) => ({
  stations,
  generatedAt: '2026-10-24T20:40:00.000Z',
  stale: false,
  ...extra,
});
const SERIES = {
  code: 'hoek',
  sensor: 'flt',
  count: 3,
  min: 0.2,
  max: 1.8,
  latest: { iso: '2026-10-24T20:20:00.000Z', value: 1.4 },
  points: [
    [Date.parse('2026-10-22T20:20:00Z'), 0.2],
    [Date.parse('2026-10-23T20:20:00Z'), 1.8],
    [Date.parse('2026-10-24T20:15:00Z'), 1.4],
  ],
};

const SET_ID = 'sea-level-stations:points';
// Another layer's picks, as the pick registry names their owner.
picking.registerPickOwner('flights', (id) => id.startsWith('flight:'));

/** The real layer over a fake draw port, input and overlay host. */
function harness({ getSnapshot, getStation = async () => SERIES, now }) {
  const cards = new Map();
  const opened = [];
  const handlers = [];
  let cardHit = null;
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  // The card on top at a click, as the host answers the pick registry.
  picking.setClickCardHitTest(() => cardHit);
  const layer = createSeaLevelLayer({
    source: { getSnapshot, getStation, label: 'IOC / VLIZ · RAW' },
    overlayHost: {
      setEntries: (id, entries) => cards.set(id, entries),
      setVisible() {},
      clearSource: (id) => cards.delete(id),
    },
    // The globe's clicks: one listener per click handler installed.
    input: () => ({
      onClick(callback) {
        const handler = { callback, destroyed: false };
        handlers.push(handler);
        return () => {
          handler.destroyed = true;
        };
      },
    }),
    picking,
    pointer: { isPointerFree: () => true },
    openExternal: (url) => opened.push(url),
    ...(now ? { now } : {}),
  });
  layer.init(viewer);
  const live = () => handlers.filter((handler) => !handler.destroyed);
  return {
    layer,
    opened,
    handlers,
    draw,
    card: () => cards.get('sea-level-stations')?.[0] || null,
    /** The set the stations are drawn in. */
    set: () => draw.set(SET_ID),
    /** Its items in drawing order. */
    items: () => [...(draw.set(SET_ID)?.items.values() ?? [])],
    item: (code) => draw.set(SET_ID)?.items.get(`sea-level:${code}`),
    click(id, hit = null) {
      cardHit = hit;
      const click = {
        screenPosition: { x: 10, y: 10 },
        topHit: id ? { set: SET_ID, id, surface: false } : null,
      };
      for (const handler of live()) handler.callback(click);
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a snapshot draws one point per station coloured by freshness, reporting on top', async () => {
  const h = harness({
    getSnapshot: async () =>
      snapshot([
        station('hoek', 20 * 60_000),
        station('vlis', 5 * HOUR),
        station('dead', 400 * HOUR),
        station('none', null),
      ]),
  });
  h.layer.enable();
  assert.equal(await h.layer.update(), true);
  const items = h.items();
  assert.equal(items.length, 4);
  // Silent stations are drawn first, so reporting ones paint over them.
  assert.equal(items.at(-1).id, 'sea-level:hoek');
  assert.equal(h.item('hoek').color, '#38c6f4');
  assert.equal(h.item('vlis').color, '#e0a23a');
  assert.match(h.item('dead').color, /, 0\.55\)$/, 'silent is dimmed');
  assert.match(h.item('none').color, /, 0\.55\)$/, 'no reading is silent');
  assert.ok(h.item('hoek').pixelSize > h.item('dead').pixelSize);
  assert.deepEqual(h.item('hoek').pos, fromDegrees(4, 52));
  const stats = h.layer.getStats();
  assert.equal(stats.count, 4);
  assert.equal(stats.countLabel, '1 reporting · 4 stations');
  assert.deepEqual(stats.countsByFreshness, {
    reporting: 1,
    late: 1,
    silent: 2,
  });
  assert.equal(stats.observedAt, Date.parse('2026-10-24T20:20:00.000Z'));
  assert.equal(layerFeedState(stats), 'nominal');
  const legend = h.layer.getRowControls().legend;
  assert.deepEqual(
    legend.map((l) => [l.label, l.count]),
    [
      ['Reporting (within 3 h)', 1],
      ['Late (3 to 24 h)', 1],
      ['Silent (over 24 h)', 2],
    ],
  );
  assert.match(legend[0].blurb, /never the level/);
  assert.equal(picking.findPickOwner('sea-level:hoek'), 'sea-level-stations');
  assert.equal(h.layer.updateInterval, 600_000);
});

test('the renderer hides the far side of the globe: the set culls at the horizon and ignores depth', async () => {
  const h = harness({
    getSnapshot: async () =>
      snapshot([station('near', 0), station('farr', 0, -52, -176)]),
  });
  assert.equal(h.set().spec.horizonCull, true);
  assert.equal(h.set().show, false, 'hidden until the layer is on');
  h.layer.enable();
  await h.layer.update();
  assert.equal(h.set().show, true);
  for (const item of h.items())
    assert.equal(item.disableDepthTest, Number.POSITIVE_INFINITY);
});

test('a click opens the card, loads the last 72 hours, and the card opens IOC', async () => {
  let clock = 1_000_000;
  const asked = [];
  const h = harness({
    now: () => clock,
    getSnapshot: async () => snapshot([station('hoek', 20 * 60_000)]),
    getStation: async (code) => (asked.push(code), SERIES),
  });
  h.layer.enable();
  await h.layer.update();
  clock += 10 * 60_000;
  h.click('sea-level:hoek');
  let card = h.card();
  assert.equal(card.title, 'Station hoek');
  assert.equal(card.accent, '#38c6f4');
  // As every selected card: it comes and goes with the click, and hides
  // behind the planet, hung above the station.
  assert.equal(card.stateless, true);
  assert.equal(card.horizonCull, true);
  assert.deepEqual(card.position, fromDegrees(4, 52));
  assert.equal(card.details[0], 'SEA LEVEL STATION · IOC hoek · Netherlands');
  assert.ok(card.details.includes('Reporting (within 3 h)'));
  // The reading's age moves on with the clock since the snapshot arrived.
  assert.ok(
    card.details.includes('Last reading 0.54 m · 30 minutes ago'),
    card.details.join('\n'),
  );
  assert.ok(card.details.includes('Loading the last 72 hours…'));
  assert.ok(h.item('hoek').pixelSize > 7, 'selected point grows');
  assert.equal(h.item('hoek').outlineColor, '#ffffff');
  await settle();
  card = h.card();
  assert.deepEqual(asked, ['hoek']);
  assert.ok(
    card.details.includes('Last 72 h: low 0.20 m · high 1.80 m'),
    card.details.join('\n'),
  );
  assert.ok(card.details.includes('Latest 1.40 m is at 75% of that range'));
  assert.ok(card.details.includes('Raw data, not quality controlled'));
  assert.ok(card.details.some((line) => /own datum/.test(line)));
  // A click on the card itself opens the station page and keeps the selection.
  h.click(null, { sourceId: 'sea-level-stations', entryId: card.id });
  assert.deepEqual(h.opened, [
    'https://www.ioc-sealevelmonitoring.org/station.php?code=hoek',
  ]);
  assert.ok(h.card());
  // Another layer's aircraft leaves the selection alone; empty map clears it.
  h.click('flight:abc123');
  assert.ok(h.card());
  h.click(null);
  assert.equal(h.card(), null);
  assert.equal(h.item('hoek').pixelSize, 7);
  // The series is kept for the session: reselecting asks nothing new.
  h.click('sea-level:hoek');
  await settle();
  assert.deepEqual(asked, ['hoek']);
});

test('a failed series read says so and is asked again on reselection', async () => {
  let fail = true;
  const h = harness({
    getSnapshot: async () => snapshot([station('hoek', 0)]),
    getStation: async () => {
      if (fail) throw new Error('IOC HTTP 502');
      return SERIES;
    },
  });
  h.layer.enable();
  await h.layer.update();
  h.click('sea-level:hoek');
  await settle();
  assert.ok(h.card().details.includes('Last 72 hours unavailable'));
  h.click(null);
  fail = false;
  h.click('sea-level:hoek');
  await settle();
  assert.ok(h.card().details.some((line) => line.startsWith('Last 72 h: low')));
});

test('a series that lands after the selection moved on is not shown', async () => {
  const releases = new Map();
  const h = harness({
    getSnapshot: async () => snapshot([station('hoek', 0), station('vlis', 0)]),
    getStation: (code, { signal }) =>
      new Promise((resolve, reject) => {
        releases.set(code, () => resolve({ ...SERIES, code }));
        signal.addEventListener('abort', () => reject(signal.reason));
      }),
  });
  h.layer.enable();
  await h.layer.update();
  h.click('sea-level:hoek');
  h.click('sea-level:vlis');
  releases.get('hoek')();
  await settle();
  assert.equal(h.card().title, 'Station vlis');
  assert.ok(h.card().details.includes('Loading the last 72 hours…'));
});

test('a failed refresh keeps the stations up as stale with a fixed error', async () => {
  let fail = false;
  const h = harness({
    getSnapshot: async () => {
      if (fail) throw new Error('IOC HTTP 503');
      return snapshot([station('hoek', 0)]);
    },
  });
  h.layer.enable();
  await h.layer.update();
  fail = true;
  assert.equal(await h.layer.update(), false);
  const stats = h.layer.getStats();
  assert.equal(stats.count, 1);
  assert.equal(stats.stale, true);
  assert.equal(stats.error, 'IOC HTTP 503');
  assert.equal(layerFeedState(stats), 'stale');
  assert.equal(h.items().length, 1);

  const stale = harness({
    getSnapshot: async () => snapshot([station('hoek', 0)], { stale: true }),
  });
  stale.layer.enable();
  await stale.layer.update();
  assert.equal(layerFeedState(stale.layer.getStats()), 'stale');

  const empty = harness({
    getSnapshot: async () => {
      throw new Error('IOC HTTP 503');
    },
  });
  empty.layer.enable();
  await empty.layer.update();
  assert.equal(layerFeedState(empty.layer.getStats()), 'unavailable');
  assert.equal(empty.layer.getStats().stale, false);
});

test('late answers are dropped: after disable, and when a newer update superseded them', async () => {
  const pending = [];
  const h = harness({
    getSnapshot: () =>
      new Promise((resolve) => {
        pending.push((stations) => resolve(snapshot(stations)));
      }),
  });
  h.layer.enable();
  const first = h.layer.update();
  assert.equal(h.layer.getStats().loading, true);
  const second = h.layer.update();
  pending[1]([station('newr', 0)]);
  assert.equal(await second, true);
  pending[0]([station('oldr', 0)]);
  assert.equal(await first, false);
  assert.equal(h.items().length, 1);
  assert.ok(h.item('newr'));

  const third = h.layer.update();
  h.layer.disable();
  pending[2]([station('gone', 0)]);
  assert.equal(await third, false);
  assert.equal(h.items().length, 0);
  assert.equal(h.set().show, false);
  assert.equal(picking.findPickOwner('sea-level:newr'), null);
  assert.equal(
    h.handlers.every((handler) => handler.destroyed),
    true,
  );
  assert.equal(h.layer.getStats().countLabel, '');
  h.layer.destroy();
  assert.equal(h.set(), undefined, 'the set is disposed');
});

test('a clicked station is named in Context, as its own card names it', async () => {
  const h = harness({
    getSnapshot: async () =>
      snapshot([
        { ...station('dove', 20 * 60_000, 51.114, 1.322), name: 'Dover' },
      ]),
  });
  h.layer.enable();
  await h.layer.update();
  // As the app's layer manager holds it: the layer, and no name of its own.
  const dataManager = {
    layers: new Map([
      ['sea-level-stations', { module: h.layer, enabled: true }],
    ]),
    isEnabled: (id) => id === 'sea-level-stations',
  };
  // The Context panel reads the same click through the app's pick path.
  const identity = resolvePickedContext(
    { set: SET_ID, id: 'sea-level:dove', surface: false },
    { dataManager },
  );
  const card = describeEntity(dataManager, identity);
  assert.equal(card.title, 'Dover');
  assert.deepEqual([card.lat, card.lon], [51.114, 1.322]);
  assert.ok(card.facts.some((fact) => fact.value === 'Netherlands'));

  h.layer.disable();
  assert.deepEqual(h.layer.getAnalystRecords(), []);
});
