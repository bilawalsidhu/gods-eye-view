import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { describeEntity } from '../../data/entityContext.js';
import { clickCard } from '../../data/pickRegistry.js';
import { setLocale } from '../../i18n/index.js';
import { LOCALES } from '../../i18n/locale.js';
import { fakeInputUnderLabel } from '../../input/testDoubles.mjs';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { ZONE_CLASSES, buildDroneZoneCard, droneZoneRecord } from './cards.js';
import { MAX_LOAD_HEIGHT_M, createDroneZonesLayer } from './index.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 26, 12);
const square = (lon, lat, size = 0.1) => [
  [
    [lon, lat],
    [lon + size, lat],
    [lon + size, lat + size],
    [lon, lat + size],
    [lon, lat],
  ],
];
const zone = (stableId, overrides = {}) => ({
  stableId,
  name: `Zone ${stableId}`,
  zoneClass: 'prohibited',
  rule: 'The operation of unmanned aircraft is prohibited.',
  reason: 'NATURE',
  authority: 'Canton of Aargau',
  lowerAltitude: 'SFC',
  upperAltitude: '120 m AGL',
  polygons: [square(8, 47)],
  ...overrides,
});
const ALPS = { west: 7, south: 46, east: 9, north: 48 };
const OSLO = { west: 10, south: 59, east: 12, north: 61 };
const PARIS = { west: 2, south: 48, east: 3, north: 49 };
const BOTH = { west: 5, south: 45, east: 12, north: 62 };

const layers = [];
afterEach(() => {
  for (const layer of layers.splice(0)) layer.destroy();
});

/** A layer over `countries`: rows by country id, or an Error to fail with. */
function harness(countries, { view = ALPS } = {}) {
  const state = { now: NOW, view, height: 200_000, version: 1, asked: [] };
  const overlay = { entries: [] };
  const opened = [];
  let moveEnd = null;
  let hit = null;
  const viewer = { scene: { pick: () => hit } };
  const camera = {
    pose: () => ({ height: state.height }),
    viewRectangle: () => state.view,
    on(event, listener) {
      assert.equal(event, 'moveEnd');
      moveEnd = listener;
      return () => (moveEnd = null);
    },
  };
  const { draw } = bindFakeDraw(viewer, { camera });
  const input = fakeInputUnderLabel(viewer);
  const layer = createDroneZonesLayer({
    source: {
      async getSnapshot({ country }) {
        state.asked.push(country);
        const answer = countries[country];
        if (answer instanceof Error) throw answer;
        return {
          rows: answer ?? [],
          notShown: 0,
          version: String(state.version),
          stale: false,
          fetchedAt: state.now,
          ...state.overrides,
        };
      },
    },
    now: () => state.now,
    openContextCard: (pick) => opened.push(pick),
    overlayHost: {
      setEntries: (_, entries) => (overlay.entries = entries),
      setVisible() {},
      clearSource: () => (overlay.entries = []),
      hitTest: () => null,
    },
    inputFor: () => input.input,
    picking: {
      resolvePickId: (picked) => picked?.id?.id ?? null,
      isOwnedByOtherLayer: () => false,
      clickCard,
    },
  });
  layers.push(layer);
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.enable();
  const set = (country, kind) =>
    [...draw.sets.values()].find(({ spec }) =>
      spec.id.endsWith(`${country}:${kind}`),
    );
  return {
    state,
    layer,
    overlay,
    opened,
    set,
    listening: () => moveEnd !== null,
    info: () => layer.getRowControls().info,
    async moveTo(next) {
      Object.assign(state, next);
      moveEnd?.();
      await new Promise(setImmediate);
    },
    click(country, id) {
      hit = id && { id: { set: set(country, 'fills').spec.id, id } };
      input.click({ x: 10, y: 10 });
    },
  };
}

const quiet = (t) => t.mock.method(console, 'warn', () => {});

test('a country is read when the view reaches it, once, and stays drawn', async () => {
  const h = harness({ ch: [zone('ch-1')], no: [zone('no-1')] });
  assert.equal(await h.layer.update(), true);
  assert.deepEqual(h.state.asked, ['ch']);
  await h.moveTo({ view: PARIS });
  assert.deepEqual(h.state.asked, ['ch']);
  assert.match(h.info(), /^No drone zone data for this area/);
  await h.moveTo({ view: OSLO });
  await h.moveTo({ view: ALPS });
  assert.deepEqual(h.state.asked, ['ch', 'no']);
  assert.equal(h.set('ch', 'fills').items.size, 1);
  assert.equal(h.set('no', 'fills').items.size, 1);
  assert.equal(h.layer.getStats().count, 2);
  h.layer.disable();
  assert.equal(h.listening(), false);
});

test('from too high nothing is read, and the row says to zoom in', async () => {
  const h = harness({ ch: [zone('ch-1')] });
  h.state.height = MAX_LOAD_HEIGHT_M + 1;
  assert.equal(await h.layer.update(), true);
  assert.deepEqual(h.state.asked, []);
  assert.match(h.info(), /^Zoom in/);
  await h.moveTo({ height: 100_000 });
  assert.deepEqual(h.state.asked, ['ch']);
});

test('the row always says what is covered and that no zone is not permission', async () => {
  const h = harness({ ch: [zone('ch-1')] });
  for (const view of [ALPS, PARIS]) {
    await h.moveTo({ view });
    assert.match(h.info(), /Covers only: .*US.*Switzerland.*Norway/);
    assert.match(h.info(), /No zone shown does not mean flying is allowed/);
    assert.match(h.info(), /Not for flight planning/);
  }
});

test('one country failing is named and leaves the others drawn', async (t) => {
  quiet(t);
  const answers = { ch: [zone('ch-1')], no: new Error('HTTP 502') };
  const h = harness(answers, { view: BOTH });
  assert.equal(await h.layer.update(), true);
  assert.match(h.info(), /Could not read: Norway/);
  assert.equal(h.set('ch', 'fills').items.size, 1);
  assert.equal(h.layer.getStats().error, null);
  // With nothing else in view the layer itself has failed.
  await h.moveTo({ view: { ...OSLO, south: 60 } });
  assert.ok(h.layer.getStats().error);
  assert.deepEqual(
    h.state.asked,
    ['ch', 'no'],
    'and waits before it asks again',
  );
  answers.no = [zone('no-1')];
  await h.moveTo({ now: NOW + 60_000 });
  assert.equal(h.state.asked.length, 3);
  assert.equal(h.layer.getStats().error, null);
  assert.doesNotMatch(h.info(), /Could not read/);
});

test('a failed country is asked again without a camera move', async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answers = { ch: new Error('HTTP 502') };
  const h = harness(answers);
  await h.layer.update();
  answers.ch = [zone('ch-1')];
  h.state.now += 60_000;
  t.mock.timers.tick(60_000);
  await new Promise(setImmediate);
  assert.deepEqual(h.state.asked, ['ch', 'ch']);
  assert.equal(h.layer.getStats().count, 1);
});

test('each class has its colour and count, and an unknown one is said', async () => {
  const h = harness({
    ch: [
      zone('ch-1'),
      zone('ch-2', { zoneClass: 'permission' }),
      zone('ch-3', { zoneClass: 'conditions' }),
    ],
  });
  await h.layer.update();
  assert.deepEqual(
    h.layer
      .getRowControls()
      .legend.map(({ label, color, count }) => [label, color, count]),
    [
      ['No drones', ZONE_CLASSES.prohibited.color, 1],
      ['Permission needed', ZONE_CLASSES.permission.color, 1],
      ['Conditions apply', ZONE_CLASSES.conditions.color, 1],
    ],
  );
  const unknown = zone('ch-4', { zoneClass: undefined });
  const other = harness({ ch: [unknown] });
  await other.layer.update();
  const last = other.layer.getRowControls().legend.at(-1);
  assert.deepEqual(
    [last.label, last.color, last.count],
    ['See the official map', ZONE_CLASSES.unknown.color, 1],
  );
  assert.ok(
    buildDroneZoneCard(unknown, NOW).details.includes('See the official map'),
  );
});

test('a zone out of its times is dashed, and changes at its own start', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({
    ch: [
      zone('ch-1', { periods: [[NOW + HOUR, NOW + 2 * HOUR]] }),
      zone('ch-2'),
    ],
  });
  const kinds = () =>
    [...h.set('ch', 'lines').items.values()].map(({ style }) => style.kind);
  await h.layer.update();
  assert.deepEqual(kinds(), ['dash', 'solid']);
  assert.match(h.info(), /1 zone not active now/);
  const pass = () => {
    h.state.now += HOUR;
    t.mock.timers.tick(HOUR);
  };
  pass();
  assert.deepEqual(kinds(), ['solid', 'solid']);
  pass();
  assert.deepEqual(kinds(), ['dash', 'solid'], 'over, but still published');
});

test('zones held for more than a day are dropped, and a stale answer is said', async () => {
  const h = harness({ ch: [zone('ch-1')] });
  h.state.overrides = { stale: true, fetchedAt: NOW - HOUR };
  await h.layer.update();
  const { stale, lastUpdate } = h.layer.getStats();
  assert.deepEqual([stale, lastUpdate], [true, NOW - HOUR]);
  h.layer.disable();
  h.state.now = NOW + DAY;
  h.layer.enable();
  assert.equal(h.layer.getStats().count, 0);
});

test('a click selects the zone where it was clicked; empty ground lets go', async () => {
  const h = harness({ ch: [zone('ch-1'), zone('ch-2')] });
  await h.layer.update();
  h.click('ch', 'drone-zones:ch-1:0');
  assert.deepEqual(h.opened, [{ layerId: 'drone-zones', id: 'ch-1' }]);
  assert.equal(h.overlay.entries[0].title, 'Zone ch-1');
  h.click('ch', null);
  assert.deepEqual(h.overlay.entries, []);
  assert.equal(h.layer.selectById('ch-2'), true);
  assert.equal(h.layer.isSelected('ch-2'), true);
  assert.equal(h.layer.selectById('gone'), false);
});

test("the Context card gives the country's own text, heights, times, authority and official map", async () => {
  const h = harness({
    ch: [
      zone('ch-1', {
        periods: [[NOW - DAY, NOW + HOUR]],
        hours: '08:00–18:00 (+01:00)',
      }),
    ],
  });
  await h.layer.update();
  const [record] = h.layer.getAnalystRecords();
  const card = describeEntity(null, {
    layerId: 'drone-zones',
    id: record.id,
    record,
  });
  assert.equal(card.title, 'Zone ch-1');
  assert.equal(
    card.description,
    'The operation of unmanned aircraft is prohibited.',
  );
  const facts = Object.fromEntries(
    card.facts.map(({ field, value }) => [field, value]),
  );
  assert.equal(facts.lowerAltitude, 'SFC');
  assert.equal(facts.upperAltitude, '120 m AGL');
  assert.equal(facts.type, 'No drones');
  assert.equal(facts.status, 'In force');
  assert.equal(facts.activeHours, '08:00–18:00 (+01:00)');
  assert.equal(facts.authority, 'Canton of Aargau');
  assert.match(facts.startsAt, /Dec 25, 2026/);
  assert.match(facts.endsAt, /Dec 26, 2026/);
  assert.equal(card.links.length, 1);
  assert.match(card.links[0].href, /^https:\/\/map\.geo\.admin\.ch\//);
  assert.match(card.usageNote, /not for flight planning/i);
});

test('missing facts and unreadable times are said, not hidden', () => {
  const record = droneZoneRecord(
    {
      stableId: 'no-1',
      polygons: [square(10, 60)],
      periods: [[null, null]],
      timesUnclear: true,
    },
    NOW,
  );
  assert.deepEqual(
    [record.type, record.status, record.upperAltitude],
    ['See the official map', 'In force', 'Not given'],
  );
  assert.ok(record.name);
  assert.match(JSON.stringify(record.details), /See the official map/);
});

test('every line of the map label is text and none is cut off, in any language', (t) => {
  t.after(() => setLocale('en'));
  // The label is 220 px inside; its font is 6 px a character, 10 px for CJK.
  const width = (text) =>
    [...text.replace(/[\u2068\u2069]/g, '')].reduce(
      (sum, char) => sum + (char > '\u2e80' ? 10 : 6),
      0,
    );
  const rows = [undefined, 'prohibited', 'permission', 'conditions'].flatMap(
    (zoneClass) => [
      zone('ch-1', { zoneClass, upperAltitude: 'Unlimited' }),
      zone('ch-2', {
        zoneClass,
        lowerAltitude: undefined,
        periods: [[NOW + DAY, null]],
        hours: '08:00–18:00 (+01:00)',
      }),
      zone('ch-3', { zoneClass, periods: [[NOW - DAY, NOW - HOUR]] }),
    ],
  );
  for (const id of LOCALES) {
    setLocale(id);
    for (const row of rows)
      for (const line of buildDroneZoneCard(row, NOW).details) {
        // The label prints anything but text as [object Object].
        assert.equal(typeof line, 'string');
        assert.ok(line && width(line) <= 220, `${id}: ${line}`);
      }
  }
});
