import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { describeEntity } from '../../data/entityContext.js';
import { clickCard } from '../../data/pickRegistry.js';
import { setLocale } from '../../i18n/index.js';
import { LOCALES } from '../../i18n/locale.js';
import { fakeInputUnderLabel } from '../../input/testDoubles.mjs';
import * as Cesium from 'cesium';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { createCesiumDraw } from '../../render/cesium/draw.js';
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
  let ground = null;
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
    inputFor: () => ({
      onClick: (listener) =>
        input.input.onClick((event) =>
          listener(Object.create(event, { ground: { value: () => ground } })),
        ),
    }),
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
    click(country, id, at = null) {
      ground = at && fromDegrees(...at);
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

test('a failed country is asked again after the camera left and came back', async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answers = { ch: new Error('HTTP 502'), no: [zone('no-1')] };
  const h = harness(answers);
  await h.layer.update();
  await h.moveTo({ view: OSLO });
  await h.moveTo({ view: ALPS, now: NOW + 30_000 });
  assert.deepEqual(h.state.asked, ['ch', 'no']);
  answers.ch = [zone('ch-1')];
  h.state.now = NOW + 60_000;
  t.mock.timers.tick(30_000);
  await new Promise(setImmediate);
  assert.deepEqual(h.state.asked, ['ch', 'no', 'ch']);
});

test('with nothing to read here the layer gives guidance, not endless loading', async () => {
  const h = harness({ ch: [zone('ch-1')] }, { view: PARIS });
  await h.layer.update();
  const read = () => {
    const { status, statusMessage, lastUpdate, error } = h.layer.getStats();
    return [status, statusMessage, lastUpdate, error];
  };
  const none = ['empty', 'No drone zone data for this area', NOW, null];
  assert.deepEqual(read(), none);
  h.state.now += 1000;
  assert.deepEqual(read(), none, 'and does not change on its own');
  await h.moveTo({ height: MAX_LOAD_HEIGHT_M + 1 });
  assert.deepEqual(read().slice(0, 2), [
    'zoom-in',
    'Zoom in to load drone zones',
  ]);
  await h.moveTo({ height: 100_000, view: ALPS });
  assert.deepEqual(read(), [undefined, undefined, h.state.now, null]);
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

test('a zone out of its times is faint, and changes at its own start', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({
    ch: [
      zone('ch-1', { periods: [[NOW + HOUR, NOW + 2 * HOUR]] }),
      zone('ch-2'),
    ],
  });
  const looks = () =>
    [...h.set('ch', 'lines').items.values()].map(({ style }) => {
      // A dashed ground line cannot be drawn together with the others.
      assert.equal(style.kind, 'solid');
      return style.color.at(-1) > 0.5 ? 'plain' : 'faint';
    });
  await h.layer.update();
  assert.deepEqual(looks(), ['faint', 'plain']);
  assert.match(h.info(), /1 zone not active now \(faint\)/);
  const pass = () => {
    h.state.now += HOUR;
    t.mock.timers.tick(HOUR);
  };
  pass();
  assert.deepEqual(looks(), ['plain', 'plain']);
  pass();
  assert.deepEqual(looks(), ['faint', 'plain'], 'over, but still published');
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

test('where zones overlap a click takes the strictest one in force, and counts the rest', async () => {
  const far = [[NOW + DAY, NOW + 2 * DAY]];
  const outer = [square(8, 47)];
  const h = harness({
    ch: [
      zone('ch-later', { periods: far, polygons: [square(8, 47, 0.01)] }),
      zone('ch-conditions', { zoneClass: 'conditions', polygons: outer }),
      zone('ch-permission', { zoneClass: 'permission', polygons: outer }),
      zone('ch-ban', { polygons: outer }),
      zone('ch-small-ban', { polygons: [square(8, 47, 0.05)] }),
      // The clicks below are in the hole of this one.
      zone('ch-ring', {
        polygons: [[square(7.9, 46.9, 0.01)[0], square(7.9, 46.9, 0.01)[0]]],
      }),
      zone('ch-unknown', {
        zoneClass: undefined,
        polygons: [square(8.06, 47.06, 0.01)],
      }),
    ],
  });
  await h.layer.update();
  const chosen = (hitId, at) => {
    h.click('ch', `drone-zones:${hitId}:0`, at);
    const { id } = h.opened.at(-1);
    assert.equal(h.layer.isSelected(id), true);
    return id;
  };
  assert.equal(chosen('ch-later', [8.005, 47.005]), 'ch-small-ban');
  assert.ok(h.overlay.entries[0].details.includes('4 other zones here'));
  const record = (id) =>
    h.layer.getAnalystRecords().find((entry) => entry.id === id);
  assert.deepEqual(record('ch-small-ban').details, [
    { label: 'Other zones here', value: '4' },
  ]);
  assert.deepEqual(record('ch-ban').details, []);
  assert.equal(chosen('ch-conditions', [8.065, 47.065]), 'ch-ban');
  // On an outline, just outside every zone, and with no ground to test.
  assert.equal(chosen('ch-permission', [8.2, 47.2]), 'ch-permission');
  assert.equal(chosen('ch-later', null), 'ch-later');
  assert.equal(
    h.overlay.entries[0].details.some((line) => /other zone/.test(line)),
    false,
  );
});

test('a click in the hole of a ban does not take the ban', async () => {
  const h = harness({
    ch: [
      zone('ch-ring', {
        polygons: [[square(8, 47, 0.1)[0], square(8.04, 47.04, 0.02)[0]]],
      }),
      zone('ch-soft', { zoneClass: 'conditions' }),
      zone('ch-unclear', { zoneClass: undefined }),
      zone('ch-permission', { zoneClass: 'permission' }),
    ],
  });
  await h.layer.update();
  h.click('ch', 'drone-zones:ch-soft:0', [8.05, 47.05]);
  assert.equal(h.opened.at(-1).id, 'ch-unclear');
  h.click('ch', 'drone-zones:ch-soft:0', [8.01, 47.01]);
  assert.equal(h.opened.at(-1).id, 'ch-ring');
});

test('a ban with a limit says the limit on the label and the card', () => {
  const weight = zone('ch-1', { overGrams: 250 });
  assert.deepEqual(buildDroneZoneCard(weight, NOW).details.slice(0, 2), [
    'No drones',
    'Drones over 250 g',
  ]);
  const high = zone('ch-2', {
    zoneClass: 'permission',
    overGrams: 250,
    aboveMetres: 120,
  });
  assert.deepEqual(buildDroneZoneCard(high, NOW).details.slice(0, 2), [
    'Permission needed',
    'Drones over 250 g, above 120 m',
  ]);
  assert.deepEqual(droneZoneRecord(high, NOW).details, [
    { label: 'Applies to', value: 'Drones over 250 g, above 120 m' },
  ]);
});

test('zones out of their times cost the renderer no primitive each', async (t) => {
  // Node has no WebGL context to report line-width limits.
  Cesium.ContextLimits._minimumAliasedLineWidth = 1;
  Cesium.ContextLimits._maximumAliasedLineWidth = 10;
  const names = [
    'HTMLCanvasElement',
    'HTMLImageElement',
    'ImageBitmap',
    'OffscreenCanvas',
  ];
  const real = names.map((name) => globalThis[name]);
  for (const name of names) globalThis[name] ??= class {};
  const heights = Cesium.ApproximateTerrainHeights;
  const was = heights._terrainHeights;
  heights._terrainHeights ??= {};
  t.after(() => {
    heights._terrainHeights = was;
    names.forEach((name, i) => (globalThis[name] = real[i]));
  });
  const linePrimitives = async (periods) => {
    const h = harness({
      ch: Array.from({ length: 50 }, (_, i) => zone(`ch-${i}`, { periods })),
    });
    await h.layer.update();
    const hosts = [];
    const scene = {
      postRender: new Cesium.Event(),
      preRender: new Cesium.Event(),
      camera: { positionWC: new Cesium.Cartesian3(2e7, 0, 0) },
      frameState: { mode: Cesium.SceneMode.SCENE3D },
      updateHeight: () => () => {},
      getHeight: () => undefined,
      primitives: {
        add: (host) => (hosts.push(host), host),
        remove: (host) => hosts.splice(hosts.indexOf(host), 1).length > 0,
        length: 0,
      },
      requestRender() {},
      isDestroyed: () => false,
    };
    const { spec, items } = h.set('ch', 'lines');
    createCesiumDraw({ scene })
      .port.lines(spec)
      .set([...items.values()]);
    return hosts
      .flatMap((host) =>
        Array.from({ length: host.length ?? 0 }, (_, i) => host.get(i)),
      )
      .filter((item) => item instanceof Cesium.GroundPolylinePrimitive).length;
  };
  const active = await linePrimitives();
  assert.ok(active > 0);
  assert.equal(await linePrimitives([[NOW + DAY, null]]), active);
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
      zone('ch-4', { zoneClass, overGrams: 250 }),
      zone('ch-5', { zoneClass, overGrams: 250, aboveMetres: 120 }),
      zone('ch-6', { zoneClass, aboveMetres: 120 }),
    ],
  );
  for (const id of LOCALES) {
    setLocale(id);
    for (const row of rows)
      for (const line of buildDroneZoneCard(row, NOW, 12).details) {
        // The label prints anything but text as [object Object].
        assert.equal(typeof line, 'string');
        assert.ok(line && width(line) <= 220, `${id}: ${line}`);
      }
  }
});
