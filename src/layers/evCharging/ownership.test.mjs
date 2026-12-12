import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvChargingLayer, EV_POLL_MS } from './index.js';
import { layerFeedState } from '../../data/feedState.js';
import * as context from '../../data/contextStore.js';
import { readEntityRecord } from '../../data/entityRecords.js';
import { fromDegrees, toLonLatH } from '../../geo/index.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import { tileToBBox } from '../../data/tomtomTiles.js';
import { encodePoiTile } from './poiTileFixture.mjs';
import { createChargingSource } from './source.js';
import { createOpenChargeMapClient } from './openChargeMap.js';

const BUILD_TIME = Date.UTC(2026, 9, 18, 8, 0, 1);
const POI_TEMPLATE =
  'https://tiles.openfreemap.org/planet/20261018_080001_pt/{z}/{x}/{y}.pbf';
const EYE_M = 2000;
const station = (id, latitude = 59.91, longitude = 10.75, name = id) => ({
  id: `ev-charging:${id}`,
  name,
  latitude,
  longitude,
});
const snapshot = (records, extra = {}) => ({
  records,
  zoomIn: false,
  partial: false,
  saturated: false,
  observedAt: BUILD_TIME,
  ...extra,
});

/**
 * The real layer over renderer fakes: a draw port that keeps its sets, a
 * camera port 2 km over Oslo, a query port that picks the ground under the
 * view centre, a credits port, and the globe's clicks. The shared context
 * store is the real one, on a window of its own.
 */
function harness(getStations, { ground = true } = {}) {
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
  };
  let cockpit = false;
  globalThis.window = new EventTarget();
  globalThis.document = {
    body: { classList: { contains: () => cockpit } },
    addEventListener() {},
    removeEventListener() {},
  };
  const owners = new Map();
  const credits = [];
  const dynamicCredits = [];
  const flights = [];
  const clicks = new Set();
  const invalidations = [];
  let destroyed = 0;
  let underCard = false;
  const camera = fakeCameraPort({
    pose: {
      lon: 10.75,
      lat: 59.91,
      height: EYE_M,
      heading: 0.5,
      position: fromDegrees(10.75, 59.91, EYE_M),
    },
    viewRectangle: { west: 10.73, south: 59.9, east: 10.77, north: 59.92 },
  });
  let followed = null;
  camera.port.flyToBounds = (sphere, options) =>
    flights.push({ sphere, options });
  Object.defineProperty(camera.port, 'followed', { get: () => followed });
  const viewer = {};
  const { draw } = bindFakeDraw(viewer, {
    camera: camera.port,
    canvas: { clientWidth: 800, clientHeight: 600 },
    query: {
      pickEllipsoid: () => (ground ? fromDegrees(10.75, 59.91, 0) : null),
    },
    credits: {
      addStatic(credit) {
        credits.push(credit);
        return () => credits.splice(credits.indexOf(credit), 1);
      },
      list: () => [...credits],
      on: () => () => {},
    },
  });
  const layer = createEvChargingLayer({
    source: {
      getStations,
      destroy: () => destroyed++,
      label: 'OpenStreetMap · community mapped',
      attribution: {
        description: '© OpenStreetMap contributors, ODbL',
        text: '© OpenStreetMap contributors, ODbL',
        href: 'https://www.openstreetmap.org/copyright',
      },
    },
    services: {
      render: { governorRequestRender() {} },
      picking: {
        registerPickOwner: (id, owns) => owners.set(id, owns),
        unregisterPickOwner: (id) => owners.delete(id),
        isUnderOtherCard: () => underCard,
      },
      context,
      credits: {
        registerDynamicCredit: (_viewer, credit) => dynamicCredits.push(credit),
        openChargeMapCredit: (provider) => ({ key: `ocm-${provider.id}` }),
      },
      groundFloor: { cachedGroundFloor: () => 12 },
    },
    input: () => ({
      onClick(handler) {
        clicks.add(handler);
        return () => clicks.delete(handler);
      },
    }),
  });
  layer.init(viewer, { panel: { invalidate: () => invalidations.push(1) } });
  layer.enable();
  /** The live draw set `name` (`stations` or `selected`) of this layer. */
  const set = (name) =>
    [...draw.sets.values()].find(
      (record) => !record.disposed && record.spec.id.endsWith(`:${name}`),
    );
  return {
    layer,
    viewer,
    owners,
    credits,
    dynamicCredits,
    flights,
    clicks,
    invalidations,
    camera,
    get destroyed() {
      return destroyed;
    },
    stations: () => set('stations'),
    selected: () => set('selected'),
    /** The station dots drawn, by id. */
    dots: () => [...(set('stations')?.items.values() ?? [])],
    selection: () => context.getSelectedEntityContext(),
    /** The context record the layer registered for station `id`. */
    contextOf: (id) => context.getContextStore().entities.get(id),
    labelOf: (id) =>
      readEntityRecord(context.getContextStore().entities.get(id)?.entity)
        ?.labelModel,
    follow(target) {
      followed = target;
    },
    holdCockpit(value) {
      cockpit = value;
    },
    coverCard(value) {
      underCard = value;
    },
    /** A left click on the globe: on a drawn station, or on nothing. */
    click(id, setName = 'stations') {
      const hit = id
        ? { set: set(setName).spec.id, id, surface: false }
        : { set: '', id: '', surface: true };
      for (const handler of [...clicks])
        handler({ drawHit: id ? hit : null, topHit: hit });
    },
    restore() {
      for (const name of ['window', 'document']) {
        if (originals[name] === undefined) delete globalThis[name];
        else globalThis[name] = originals[name];
      }
    },
  };
}

/** Run `body` over a harness and let go of the layer and the globals. */
async function withLayer(getStations, body, options) {
  const h = harness(getStations, options);
  try {
    await body(h);
  } finally {
    h.layer.destroy();
    h.restore();
  }
}

test('the layer requires a station source', () => {
  assert.throws(() => createEvChargingLayer(), /station source/);
});

test('a read renders one dot per station and reports the tile build time', async () => {
  await withLayer(
    async () => snapshot([station('a'), station('b', 59.915, 10.76)]),
    async (h) => {
      await h.layer.update();
      assert.deepEqual(
        h.dots().map((dot) => dot.id),
        ['ev-charging:a', 'ev-charging:b'],
      );
      const [dot] = h.dots();
      assert.deepEqual(dot.pos, { lon: 10.75, lat: 59.91 });
      assert.equal(dot.height, 'clampGround');
      assert.equal(dot.pixelSize, 9);
      assert.equal(dot.show, true);
      assert.equal(h.stations().show, true);
      const stats = h.layer.getStats();
      assert.equal(stats.count, 2);
      assert.equal(stats.status, 'ready');
      assert.equal(stats.observedAt, BUILD_TIME);
      assert.equal(stats.stale, false);
      assert.equal(stats.error, null);
      assert.equal(layerFeedState(stats), 'nominal');
      assert.equal(h.credits.length, 1, 'OSM credit while stations show');
      assert.equal(
        h.credits[0].href,
        'https://www.openstreetmap.org/copyright',
      );
      assert.equal(h.owners.get('ev-charging')('ev-charging:a'), true);
      assert.deepEqual([...context.getContextStore().entities.keys()].sort(), [
        'ev-charging:a',
        'ev-charging:b',
      ]);
    },
  );
});

test('the dots are drawn only while the layer is on', async () => {
  await withLayer(
    async () => snapshot([station('a')]),
    async (h) => {
      await h.layer.update();
      h.layer.disable();
      assert.equal(h.stations().show, false);
      assert.equal(h.selected().show, false);
      assert.equal(h.dots().length, 0, 'switching off clears the markers');
      h.layer.enable();
      assert.equal(h.stations().show, true);
    },
  );
});

test('the box read is the ground under the view centre, sized by the camera range', async () => {
  const boxes = [];
  await withLayer(
    async (box) => (boxes.push(box), snapshot([station('a')])),
    async (h) => {
      await h.layer.update();
      const span = EYE_M / 111_320;
      const [box] = boxes;
      assert.ok(Math.abs(box.south - (59.91 - span)) < 1e-9);
      assert.ok(Math.abs(box.north - (59.91 + span)) < 1e-9);
      const lonSpan = span / Math.cos((59.91 * Math.PI) / 180);
      assert.ok(Math.abs(box.west - (10.75 - lonSpan)) < 1e-9);
      assert.ok(Math.abs(box.east - (10.75 + lonSpan)) < 1e-9);
      // A camera nearer than 500 m reads the 500 m box, not a point.
      h.camera.setPose({ position: fromDegrees(10.75, 59.91, 100) });
      await h.layer.update();
      assert.ok(
        Math.abs(boxes[1].north - boxes[1].south - 2 * (500 / 111_320)) < 1e-9,
      );
    },
  );
});

test('with no ground under the view centre the layer reads the camera view rectangle', async () => {
  const boxes = [];
  await withLayer(
    async (box) => (boxes.push(box), snapshot([station('a')])),
    async (h) => {
      await h.layer.update();
      assert.deepEqual(boxes[0], {
        west: 10.73,
        south: 59.9,
        east: 10.77,
        north: 59.92,
      });
      // A view across the antimeridian is never city-scale: zoom in.
      h.camera.setViewRectangle({ west: 170, south: 0, east: -170, north: 10 });
      await h.layer.update();
      assert.equal(h.layer.getStats().status, 'zoom-in');
      assert.equal(boxes.length, 1, 'no request for it');
    },
    { ground: false },
  );
});

test('update never answers false, which the layer lifecycle fails an enable on', async () => {
  // The first update after enable must not read as a rejection whatever the
  // view or the source does: the row says why instead.
  const answers = [];
  const refuse = async () => {
    throw new Error('OpenFreeMap HTTP 503');
  };
  await withLayer(refuse, async (h) => answers.push(await h.layer.update()));
  await withLayer(
    async () => snapshot([], { zoomIn: true }),
    async (h) => answers.push(await h.layer.update()),
  );
  await withLayer(
    async () => snapshot([station('a')]),
    async (h) => {
      // No ground under the view centre and no rectangle: nothing to read.
      h.camera.setViewRectangle(null);
      answers.push(await h.layer.update());
    },
    { ground: false },
  );
  await withLayer(
    (_box, { signal }) =>
      new Promise((resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      ),
    async (h) => {
      const first = h.layer.update();
      h.layer.update();
      answers.push(await first);
    },
  );
  assert.equal(answers.length, 4);
  for (const answer of answers) assert.notEqual(answer, false);
});

test('a response landing after disable cannot redraw the scene', async () => {
  let release;
  let seen;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await withLayer(
    async (_box, { signal }) => {
      seen = signal;
      await gate;
      return snapshot([station('a')]);
    },
    async (h) => {
      const pending = h.layer.update();
      h.layer.disable();
      assert.equal(seen.aborted, true, 'disable aborts the request in flight');
      release();
      await pending;
      assert.equal(h.dots().length, 0);
      assert.equal(h.layer.getStats().count, 0);
      assert.equal(h.credits.length, 0);
    },
  );
});

test('a superseded read never replaces the newer one', async () => {
  const releases = [];
  await withLayer(
    (_box, { signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
        releases.push(resolve);
      }),
    async (h) => {
      const older = h.layer.update();
      const newer = h.layer.update();
      releases[1](snapshot([station('new')]));
      releases[0](snapshot([station('old')]));
      await Promise.all([older, newer]);
      assert.deepEqual(
        h.dots().map((dot) => dot.id),
        ['ev-charging:new'],
      );
    },
  );
});

test('a second read redraws only the stations that arrived or left', async () => {
  let reply = snapshot([station('a'), station('b', 59.915, 10.76)]);
  await withLayer(
    async () => reply,
    async (h) => {
      await h.layer.update();
      const writes = h.stations().writes;
      reply = snapshot([station('a'), station('c', 59.92, 10.77)]);
      await h.layer.update();
      assert.deepEqual(
        h
          .dots()
          .map((dot) => dot.id)
          .sort(),
        ['ev-charging:a', 'ev-charging:c'],
      );
      assert.equal(h.stations().writes, writes + 2, 'one remove, one upsert');
      // The same stations again: nothing is written.
      await h.layer.update();
      assert.equal(h.stations().writes, writes + 2);
    },
  );
});

test('a view too wide for the tile cap asks to zoom in and clears the markers', async () => {
  let reply = snapshot([station('a')]);
  await withLayer(
    async () => reply,
    async (h) => {
      await h.layer.update();
      h.click('ev-charging:a');
      assert.equal(h.selection()?.id, 'ev-charging:a');
      reply = snapshot([], { zoomIn: true, observedAt: null });
      await h.layer.update();
      assert.equal(h.selection(), null, 'the card closes with its marker');
      const stats = h.layer.getStats();
      assert.equal(stats.status, 'zoom-in');
      assert.equal(stats.count, 0);
      assert.equal(stats.countLabel, '');
      assert.equal(stats.loadingLabel, 'Zoom in to load charging stations');
      assert.equal(layerFeedState(stats), 'nominal');
      assert.equal(h.dots().length, 0);
      assert.equal(h.selected().items.size, 0);
      assert.equal(h.credits.length, 0);
    },
  );
});

test('a failed refresh keeps earlier stations as stale; with none it is unavailable', async () => {
  let fail = false;
  await withLayer(
    async () => {
      if (fail) throw new Error('OpenFreeMap HTTP 503');
      return snapshot([station('a')]);
    },
    async (h) => {
      await h.layer.update();
      fail = true;
      await h.layer.update();
      let stats = h.layer.getStats();
      assert.equal(stats.stale, true);
      assert.equal(stats.status, 'stale');
      assert.equal(stats.error, 'OpenFreeMap HTTP 503');
      assert.equal(stats.count, 1, 'the markers stay');
      assert.equal(h.dots().length, 1);
      assert.equal(layerFeedState(stats), 'stale');
      assert.equal(stats.loadingLabel, 'Showing cached locations');
      // Once a good read lands the stale flag clears.
      fail = false;
      await h.layer.update();
      stats = h.layer.getStats();
      assert.equal(stats.stale, false);
      assert.equal(stats.error, null);
      assert.equal(layerFeedState(stats), 'nominal');
    },
  );
  await withLayer(
    async () => {
      throw new Error('OpenFreeMap network error');
    },
    async (h) => {
      await h.layer.update();
      const stats = h.layer.getStats();
      assert.equal(stats.stale, false);
      assert.equal(stats.status, 'unavailable');
      assert.equal(layerFeedState(stats), 'unavailable');
    },
  );
});

test('a partial or capped read says so', async () => {
  await withLayer(
    async () => snapshot([station('a')], { partial: true, saturated: true }),
    async (h) => {
      await h.layer.update();
      const stats = h.layer.getStats();
      assert.equal(layerFeedState(stats), 'partial');
      assert.equal(stats.saturated, true);
      assert.equal(stats.loadingLabel, 'Coverage limited — zoom in');
    },
  );
});

test('the row asks for a repaint when a read starts and when it settles', async () => {
  await withLayer(
    async () => snapshot([station('a')]),
    async (h) => {
      await h.layer.update();
      assert.equal(h.invalidations.length, 2, 'loading, then the answer');
    },
  );
});

test('a click selects a station and shows its card; empty map releases it', async () => {
  await withLayer(
    async () =>
      snapshot([
        station('a', 59.91, 10.75, 'Oslo Sentrum'),
        station('b', 59.915, 10.76, null),
      ]),
    async (h) => {
      await h.layer.update();
      h.click('ev-charging:a');
      assert.equal(h.selection()?.id, 'ev-charging:a');
      const label = h.labelOf('ev-charging:a');
      assert.equal(label.title, 'Oslo Sentrum');
      assert.deepEqual(label.details, [
        'EV CHARGING · OSM MAPPED',
        '59.91000°N 10.75000°E',
        '© OpenStreetMap contributors',
      ]);
      // The white 13 px dot replaces the lime one in its own set.
      const [selected] = h.selected().items.values();
      assert.equal(selected.id, 'ev-charging:a');
      assert.equal(selected.pixelSize, 13);
      assert.equal(selected.color, 'white');
      assert.equal(h.stations().items.get('ev-charging:a').show, false);
      // The card leads to the cached floor, not to sea level.
      const entity = context.getContextStore().entities.get('ev-charging:a');
      const anchor = toLonLatH(
        readEntityRecord(entity.entity).displayPosition(),
      );
      assert.ok(Math.abs(anchor.height - 12) < 1e-6);
      // A second station takes over from the first.
      h.click('ev-charging:b');
      assert.equal(h.labelOf('ev-charging:b').title, 'EV charging station');
      assert.equal(h.stations().items.get('ev-charging:a').show, true);
      assert.deepEqual([...h.selected().items.keys()], ['ev-charging:b']);
      // The selected dot is itself a click on the selected station.
      h.click('ev-charging:b', 'selected');
      assert.equal(h.selection(), null);
      assert.equal(h.selected().items.size, 0);
      assert.equal(h.stations().items.get('ev-charging:b').show, true);
      h.click('ev-charging:a');
      h.click(null);
      assert.equal(h.selection(), null);
      assert.equal(h.stations().items.get('ev-charging:a').show, true);
    },
  );
});

test('a click under another layer card, or in the cockpit, does not select', async () => {
  await withLayer(
    async () => snapshot([station('a')]),
    async (h) => {
      await h.layer.update();
      h.coverCard(true);
      h.click('ev-charging:a');
      assert.equal(h.selection(), null);
      h.coverCard(false);
      h.holdCockpit(true);
      h.click('ev-charging:a');
      assert.equal(h.selection(), null);
      h.holdCockpit(false);
      h.click('ev-charging:a');
      assert.equal(h.selection()?.id, 'ev-charging:a');
      // A card on top keeps the selection too: the click is not empty map.
      h.coverCard(true);
      h.click(null);
      assert.equal(h.selection()?.id, 'ev-charging:a');
    },
  );
});

test('a read without the selected station closes its card', async () => {
  // Flying from one city to another replaces every record; a card left on
  // the shared selection would point at a station no longer drawn.
  let reads = 0;
  await withLayer(
    async () =>
      snapshot(
        (reads += 1) === 1
          ? [station('a', 52.37, 4.89, 'Amsterdam')]
          : [station('b', 10.78, 106.7, 'Saigon')],
      ),
    async (h) => {
      await h.layer.update();
      h.click('ev-charging:a');
      assert.equal(h.selection()?.id, 'ev-charging:a');
      await h.layer.update();
      assert.equal(h.selection(), null);
      assert.equal(h.selected().items.size, 0);
      assert.equal(h.stations().items.get('ev-charging:b').pixelSize, 9);
    },
  );
});

test('a read that keeps the selected station leaves its card open', async () => {
  await withLayer(
    async () => snapshot([station('a'), station('b', 59.915, 10.76)]),
    async (h) => {
      await h.layer.update();
      h.click('ev-charging:a');
      await h.layer.update();
      assert.equal(h.selection()?.id, 'ev-charging:a');
      assert.deepEqual([...h.selected().items.keys()], ['ev-charging:a']);
      assert.equal(h.stations().items.get('ev-charging:a').show, false);
    },
  );
});

test('another layer taking the selection releases this one', async () => {
  await withLayer(
    async () => snapshot([station('a')]),
    async (h) => {
      await h.layer.update();
      h.click('ev-charging:a');
      const flight = {};
      context.registerEntityContext(flight, {
        id: 'flight:abc',
        layerId: 'flights',
      });
      context.selectEntityContext(flight);
      assert.equal(h.selected().items.size, 0);
      assert.equal(h.stations().items.get('ev-charging:a').show, true);
    },
  );
});

test('SHOW NEAREST selects the closest loaded station and flies to it', async () => {
  await withLayer(
    async () =>
      snapshot([
        station('far', 59.92, 10.77),
        station('near', 59.9101, 10.7501),
      ]),
    async (h) => {
      await h.layer.update();
      const [chip] = h.layer.getRowControls().chips;
      assert.equal(chip.label, 'SHOW NEAREST');
      assert.equal(chip.disabled, false);
      assert.equal(chip.onClick(), true);
      assert.equal(h.selection()?.id, 'ev-charging:near');
      assert.equal(h.flights.length, 1);
      const [{ sphere, options }] = h.flights;
      assert.equal(sphere.radius, 30);
      assert.ok(Math.abs(toLonLatH(sphere.center).height - 12) < 1e-6);
      assert.equal(options.durationS, 1.2);
      assert.deepEqual(options.offset, {
        heading: 0.5,
        pitch: -Math.PI / 4,
        range: 800,
      });
      h.follow({ id: 'flight:abc' });
      assert.equal(h.layer.getRowControls().chips[0].disabled, true);
      assert.equal(
        chip.onClick(),
        false,
        'no flight while a follow holds the camera',
      );
      assert.equal(h.flights.length, 1);
    },
  );
});

test('the layer retries on its own poll until disabled, so the manager ticks its row', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  // Count the intervals the layer holds; a poll left running after disable
  // only shows up here, because a disabled layer's read is a no-op.
  const live = new Set();
  const { setInterval: arm, clearInterval: disarm } = globalThis;
  globalThis.setInterval = (...args) => {
    const id = arm(...args);
    live.add(id);
    return id;
  };
  globalThis.clearInterval = (id) => {
    live.delete(id);
    return disarm(id);
  };
  let reads = 0;
  const h = harness(async () => {
    reads += 1;
    return snapshot([station('a')]);
  });
  try {
    assert.equal(live.size, 1, 'enable arms one poll');
    await h.layer.update();
    assert.equal(reads, 1);
    t.mock.timers.tick(EV_POLL_MS);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 2);
    h.layer.disable();
    t.mock.timers.tick(EV_POLL_MS * 2);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 2, 'no poll after disable');
    assert.equal(live.size, 0, 'disable releases the poll');
    // Re-enabling runs one poll, not the old one beside a new one.
    h.layer.enable();
    assert.equal(live.size, 1);
    t.mock.timers.tick(EV_POLL_MS);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 3);
    // DataLayerManager ticks a row's stats every second only for a layer
    // without an interval; with one, a camera-driven count waits for the poll.
    assert.equal(h.layer.updateInterval, 0);
  } finally {
    h.layer.destroy();
    h.restore();
    globalThis.setInterval = arm;
    globalThis.clearInterval = disarm;
  }
});

test('a camera that settles reads the new view once after a short wait', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  await withLayer(
    async () => {
      reads += 1;
      return snapshot([station('a')]);
    },
    async (h) => {
      h.camera.emit('moveEnd');
      h.camera.emit('moveEnd');
      assert.equal(reads, 0, 'the read waits for the camera to settle');
      t.mock.timers.tick(300);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(reads, 1, 'two settles in a row make one read');
      assert.equal(h.camera.listenerCount('moveEnd'), 1);
    },
  );
});

test('destroy releases the draw sets, listeners, pick owner, credit and source cache', async () => {
  const h = harness(async () => snapshot([station('a')]));
  try {
    await h.layer.update();
    h.click('ev-charging:a');
    const stations = h.stations();
    const selected = h.selected();
    assert.equal(h.camera.listenerCount('moveEnd'), 1);
    assert.equal(h.clicks.size, 1);
    h.layer.destroy();
    assert.equal(stations.disposed, true);
    assert.equal(selected.disposed, true);
    assert.equal(h.camera.listenerCount('moveEnd'), 0);
    assert.equal(h.clicks.size, 0);
    assert.equal(h.owners.size, 0);
    assert.equal(context.getContextStore().entities.size, 0);
    assert.equal(h.credits.length, 0);
    assert.equal(h.destroyed, 1);
    // A fresh init on the same layer is allowed after destroy.
    h.layer.init(h.viewer);
    assert.ok(h.stations() && h.stations() !== stations);
  } finally {
    // A failed assertion must not leave the poll timer holding the process.
    h.layer.destroy();
    h.restore();
  }
});

/** A trimmed Open Charge Map site as the proxy returns it. */
const ocmSite = (id, latitude, longitude, extra = {}) => ({
  id,
  latitude,
  longitude,
  title: `OCM ${id}`,
  operator: 'Charge & Drive (Fortum - NO)',
  address: 'Jernbanetorget 1, Oslo',
  status: { id: 50, operational: true },
  lastStatusUpdate: Date.UTC(2026, 5, 22),
  connections: [
    { type: 'Type 2 (Socket Only)', powerKw: 22, quantity: 4, status: null },
    { type: 'CCS (Type 2)', powerKw: 150, quantity: null, status: null },
    { type: 'Type 2 (Socket Only)', powerKw: 22, quantity: 2, status: null },
    { type: 'CCS (Type 2)', powerKw: 150, quantity: null, status: null },
    { type: null, powerKw: null, quantity: null, status: null },
    { type: 'CHAdeMO', powerKw: 50, quantity: 1, status: null },
    { type: 'Tesla (Model S/X)', powerKw: 120, quantity: 1, status: null },
  ],
  numberOfPoints: 8,
  usageCost: 'NOK 4/kWh',
  provider: {
    id: 1,
    name: 'Open Charge Map Contributors',
    licence: 'CC BY 4.0',
    licenceText: 'CC BY 4.0',
    url: 'http://openchargemap.org/',
  },
  ...extra,
});
const enrichment = (extra = {}) => ({
  source: 'ocm',
  error: null,
  matched: 1,
  added: 1,
  saturated: false,
  stale: false,
  ...extra,
});

test('without a key the layer, its row and its card are what they were', async () => {
  // The real source over the same injected tiles, once without an Open Charge
  // Map client and once with one whose local server has no key.
  const tileFetchImpl = async (url) => {
    if (url === 'https://tiles.openfreemap.org/planet')
      return Response.json({ tiles: [POI_TEMPLATE] });
    const [z, x, y] = url
      .match(/(\d+)\/(\d+)\/(\d+)\.pbf$/)
      .slice(1)
      .map(Number);
    const box = tileToBBox(z, x, y);
    return new Response(
      encodePoiTile({ z, x, y }, [
        {
          lon: (box.west + box.east) / 2,
          lat: (box.south + box.north) / 2,
          class: 'fuel',
          subclass: 'charging_station',
          name: `Station ${x}/${y}`,
        },
      ]),
    );
  };
  const ocmCalls = [];
  const sources = [
    createChargingSource({ tileFetchImpl }),
    createChargingSource({
      tileFetchImpl,
      ocm: createOpenChargeMapClient({
        fetchImpl: async (url) => {
          ocmCalls.push(url);
          return url === '/api/ocm/status'
            ? Response.json({ hasKey: false })
            : Response.json({ error: 'no_key' }, { status: 503 });
        },
      }),
    }),
  ];
  const views = [];
  for (const source of sources) {
    const h = harness((box, options) => source.getStations(box, options), {
      ground: false,
    });
    try {
      await h.layer.update();
      await h.layer.update();
      const [first] = h.dots();
      h.click(first.id);
      const { lastUpdate, ...stats } = h.layer.getStats();
      assert.ok(lastUpdate > 0);
      const { chips, legend } = h.layer.getRowControls();
      views.push({
        ids: h.dots().map((dot) => dot.id),
        colors: h.dots().map((dot) => dot.color),
        stats,
        legend,
        chip: chips.map(({ onClick, ...chip }) => chip),
        card: h.labelOf(first.id),
        selected: h.selection()?.id,
        source: h.contextOf(first.id).source,
        credits: h.credits.map((credit) => credit.text),
        dynamicCredits: h.dynamicCredits.length,
      });
    } finally {
      h.layer.destroy();
      h.restore();
    }
  }
  assert.ok(views[0].ids.length > 0);
  assert.deepEqual(views[1], views[0]);
  assert.equal(views[0].stats.source, undefined);
  assert.equal(views[0].legend.length, 1);
  assert.equal(views[0].card.details[0], 'EV CHARGING · OSM MAPPED');
  assert.equal(views[0].dynamicCredits, 0);
  // One status question for the session, and never a POI read.
  assert.deepEqual(ocmCalls, ['/api/ocm/status']);
});

test('an enriched station card adds connectors, power, status, operator and the OCM credit', async () => {
  const h = harness(async () => ({
    ...snapshot([
      {
        ...station('a', 59.91, 10.75, 'Oslo S P-hus'),
        ocm: ocmSite(68766, 59.9101, 10.7501),
      },
      {
        id: 'ev-charging:ocm:46188',
        name: 'Filmmuseet, Oslo',
        latitude: 59.90947,
        longitude: 10.74532,
        origin: 'ocm',
        ocm: ocmSite(46188, 59.90947, 10.74532, {
          operator: null,
          address: 'Dronningens gate 13, OSLO',
          status: null,
          connections: [
            {
              type: 'CEE 7/4 - Schuko - Type F',
              powerKw: 3.7,
              quantity: null,
              status: null,
            },
          ],
          numberOfPoints: 2,
          usageCost: null,
          provider: {
            id: 19,
            name: 'NOBIL',
            licence: 'CC BY 4.0',
            licenceText: 'NOBIL by Enova is licensed under CC BY 4.0',
            url: 'https://nobil.no/',
          },
        }),
      },
    ]),
    enrichment: enrichment(),
  }));
  try {
    await h.layer.update();
    h.click('ev-charging:a');
    const matched = h.labelOf('ev-charging:a');
    // The OpenStreetMap name and position stay; OCM adds the detail.
    assert.equal(matched.title, 'Oslo S P-hus');
    assert.deepEqual(matched.details, [
      'EV CHARGING · OSM MAPPED · OPEN CHARGE MAP',
      'Charge & Drive (Fortum - NO)',
      'Operational · updated 2026-06-22',
      '6× Type 2 (Socket Only) 22 kW',
      '2× CCS (Type 2) 150 kW',
      'Connector',
      '+2 more connector types',
      '8 charge points',
      'Cost: NOK 4/kWh',
      '59.91000°N 10.75000°E',
      '© OpenStreetMap contributors',
      '© Open Charge Map contributors · CC BY 4.0',
    ]);
    assert.equal(matched.accent, '#9dff5c');

    h.click('ev-charging:ocm:46188', 'stations');
    const added = h.labelOf('ev-charging:ocm:46188');
    assert.equal(added.title, 'Filmmuseet, Oslo');
    assert.deepEqual(added.details, [
      'EV CHARGING · OPEN CHARGE MAP',
      'Dronningens gate 13, OSLO',
      'CEE 7/4 - Schuko - Type F 3.7 kW',
      '2 charge points',
      '59.90947°N 10.74532°E',
      'NOBIL via Open Charge Map · CC BY 4.0',
    ]);
    // An OCM-only site is amber and names Open Charge Map as its source.
    assert.equal(added.accent, '#ffb347');
    assert.equal(
      h.contextOf('ev-charging:ocm:46188').source,
      'Open Charge Map',
    );
    assert.equal(
      h.dots().find((dot) => dot.id === 'ev-charging:a').color,
      '#9dff5c',
    );
    h.click();
    assert.equal(
      h.dots().find((dot) => dot.id === 'ev-charging:ocm:46188').color,
      '#ffb347',
    );
    // Each provider shown is credited in the attribution popover.
    assert.deepEqual(
      h.dynamicCredits.map((credit) => credit.key),
      ['ocm-1', 'ocm-19'],
    );

    const stats = h.layer.getStats();
    assert.equal(stats.source, 'OpenStreetMap + Open Charge Map');
    assert.equal(stats.error, null);
    assert.equal(layerFeedState(stats), 'nominal');
    const legend = h.layer.getRowControls().legend;
    assert.deepEqual(
      legend.map(({ label, count, color }) => [label, count, color]),
      [
        ['Charging stations', 1, '#9dff5c'],
        ['Open Charge Map only', 1, '#ffb347'],
      ],
    );
  } finally {
    h.layer.destroy();
    h.restore();
  }
});

test('a failed Open Charge Map read keeps the stations and reports the fixed form', async () => {
  const h = harness(async () => ({
    ...snapshot([station('a'), station('b', 59.915, 10.76)]),
    enrichment: enrichment({
      error: 'Open Charge Map HTTP 403',
      matched: 0,
      added: 0,
    }),
  }));
  try {
    await h.layer.update();
    assert.equal(h.dots().length, 2);
    const stats = h.layer.getStats();
    assert.equal(stats.status, 'ready');
    assert.equal(stats.stale, false);
    assert.equal(stats.error, 'Open Charge Map HTTP 403');
    // Stations are shown, the enrichment is missing: degraded, not down.
    assert.equal(layerFeedState(stats), 'degraded');
    h.click('ev-charging:a');
    assert.equal(
      h.labelOf('ev-charging:a').details[0],
      'EV CHARGING · OSM MAPPED',
    );
  } finally {
    h.layer.destroy();
    h.restore();
  }
});

test('only Open Charge Map sites in view keep the OpenStreetMap credit off', async () => {
  const h = harness(async () => ({
    ...snapshot([
      {
        id: 'ev-charging:ocm:1',
        name: 'OCM 1',
        latitude: 59.91,
        longitude: 10.75,
        origin: 'ocm',
        ocm: ocmSite(1, 59.91, 10.75),
      },
    ]),
    enrichment: enrichment({ matched: 0 }),
  }));
  try {
    await h.layer.update();
    assert.equal(h.credits.length, 0);
    assert.equal(h.layer.getStats().count, 1);
  } finally {
    h.layer.destroy();
    h.restore();
  }
});
