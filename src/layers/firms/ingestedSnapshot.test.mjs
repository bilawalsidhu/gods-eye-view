import test from 'node:test';
import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';
import * as Cesium from 'cesium';
import { createFirmsHeatmapLayer } from '../../testSupport/firmsLayer.mjs';
import { applySpotlight, clearSpotlight } from '../../data/spotlight.js';
import { collectShownAges, MINUTE_MS } from '../../ui/ageTick.js';
import { layerSnapshot } from '../../data/layerSnapshot.js';
import { worldClock } from '../../time/worldClock.js';
import { fireDetectionKey } from '../../data/firmsLabels.js';
import { setLocale } from '../../i18n/index.js';
import { fakeInput } from '../../input/testDoubles.mjs';
import { bindFakeCesiumScene } from '../../testSupport/fakeCesiumScene.mjs';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';

// Selection and Spotlight dispatch window events: stub `window` under Node.
globalThis.window ??= new EventTarget();
globalThis.CustomEvent ??= class extends Event {
  constructor(type, options) {
    super(type);
    this.detail = options?.detail;
  }
};

// The memory tests run gc() to check the layer lets go of old fires.
v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');

const fire = (lat, frp) => ({
  lat,
  lon: -97,
  frp,
  confidence: 'high',
  instrument: 'VIIRS',
  acqDate: '2026-11-04',
  acqTime: '1200',
});
const snapshot = (fires, extra = {}) => ({
  fetchedAt: 12_345,
  fires,
  ...extra,
});
const flush = () => new Promise((resolve) => setImmediate(resolve));
const collect = async () => {
  await flush();
  gc();
  await flush();
  gc();
};

/** A layer on `feed`, with every announcement counted. */
function layerOn(t, feed) {
  const layer = createFirmsHeatmapLayer({ id: 'local-firms', feed });
  const heard = { count: 0 };
  const off = layer.subscribeFires(() => heard.count++);
  t.after(() => {
    off();
    layer.destroy(null);
    clearSpotlight();
  });
  return { layer, heard, off };
}

const frps = (fires) => fires.map((each) => each.frp);

test('the snapshot ingested and the fires shown are read from the layer, and each change is heard once', async (t) => {
  const first = snapshot([fire(30, 75), fire(31, 4), fire(32, 1)]);
  let answer = first;
  const { layer, heard, off } = layerOn(t, { getSnapshot: async () => answer });
  assert.equal(layer.ingestedSnapshot(), null);
  assert.deepEqual(layer.getShownFires(), []);
  await layer.enable(null);
  assert.equal(layer.ingestedSnapshot(), first);
  assert.deepEqual(frps(layer.getShownFires()), [75, 4, 1]);
  assert.equal(heard.count, 1);
  // The same list until the shown set changes.
  assert.equal(layer.getShownFires(), layer.getShownFires());

  // The filter, a fire held past it and Spotlight each change the shown set.
  layer.setParams({ minFrp: 10 });
  assert.deepEqual(frps(layer.getShownFires()), [75]);
  assert.equal(heard.count, 2);
  const [{ key }] = layer.getFilteredOutNearest(31, -97).rows;
  assert.ok(layer.revealFire(key));
  assert.deepEqual(frps(layer.getShownFires()), [75, 4]);
  assert.equal(heard.count, 3);
  applySpotlight({
    layers: [layer.id],
    mode: 'exclude',
    filters: [{ field: 'frp', op: 'eq', value: 4 }],
  });
  assert.deepEqual(frps(layer.getShownFires()), [75]);
  assert.equal(heard.count, 4);
  // The layer's own count still holds the revealed fire: Spotlight only hides it.
  assert.equal(layer.getStats().count, 2);
  clearSpotlight();
  assert.deepEqual(frps(layer.getShownFires()), [75, 4]);
  assert.equal(heard.count, 5);

  // Selected, the held fire stays through the next snapshot, heard once.
  assert.ok(layer.pickById(key));
  layer.revealFire(null);
  const before = heard.count;
  answer = snapshot([fire(30, 75), fire(31, 4)], { fetchedAt: 23_456 });
  const seen = [];
  const offSeen = layer.subscribeFires(() =>
    seen.push({
      snapshot: layer.ingestedSnapshot(),
      shown: frps(layer.getShownFires()),
      selected: layer.getSelectedInfo()?.id ?? null,
    }),
  );
  await layer.update();
  assert.deepEqual(seen, [{ snapshot: answer, shown: [75, 4], selected: key }]);
  offSeen();
  assert.equal(layer.ingestedSnapshot(), answer);
  assert.deepEqual(frps(layer.getShownFires()), [75, 4]);
  assert.equal(heard.count, before + 1);

  // Off, nothing is shown; released, nothing is held.
  let count = heard.count;
  layer.disable();
  assert.equal(heard.count, ++count);
  assert.deepEqual(layer.getShownFires(), []);
  assert.equal(layer.ingestedSnapshot(), answer);
  assert.equal(layer.releaseMemory(), true);
  assert.equal(heard.count, ++count);
  assert.equal(layer.ingestedSnapshot(), null);
  off();
  await layer.enable(null);
  assert.equal(heard.count, count);
});

test('a key-required answer is not ingested, and its listeners hear of it', async (t) => {
  const first = snapshot([fire(30, 75)]);
  let answer = first;
  const { layer, heard } = layerOn(t, { getSnapshot: async () => answer });
  await layer.enable(null);
  answer = { keyRequired: true };
  await layer.update();
  assert.equal(layer.getStats().keyRequired, true);
  assert.equal(layer.ingestedSnapshot(), first);
  assert.equal(heard.count, 2);
});

test('an update asked for while a load reads reads again once it ends, and waits for it', async (t) => {
  let wanted = 1;
  const reads = [];
  const feed = {
    timeline: { wanted: () => wanted },
    getSnapshot: () =>
      new Promise((resolve) => {
        const at = wanted;
        reads.push({
          at,
          answer: () => resolve(snapshot([fire(30, at)], { at })),
        });
      }),
  };
  const { layer } = layerOn(t, feed);
  const heardAt = [];
  layer.subscribeFires(() => heardAt.push(layer.ingestedSnapshot()?.at));
  const enabling = layer.enable(null);
  await flush();
  reads.shift().answer();
  await enabling;
  // The timeline moves to 2, then to 3 while 2 reads: two asks, one more read.
  wanted = 2;
  const second = layer.update();
  await flush();
  wanted = 3;
  let done = 0;
  const third = layer.update().then(() => done++);
  const fourth = layer.update().then(() => done++);
  await flush();
  assert.deepEqual(
    reads.map((read) => read.at),
    [2],
  );
  reads.shift().answer();
  await flush();
  assert.deepEqual(
    reads.map((read) => read.at),
    [3],
  );
  assert.equal(done, 0);
  reads.shift().answer();
  await Promise.all([second, third, fourth]);
  assert.equal(reads.length, 0);
  assert.equal(layer.ingestedSnapshot().at, 3);
  assert.deepEqual(heardAt, [1, 3]);
});

test('a snapshot one satellite’s feed is missing from is partial', async (t) => {
  let answer = snapshot([fire(30, 75)], {
    sources: [
      { source: 'VIIRS_NOAA20_NRT', count: 1, ok: true },
      { source: 'VIIRS_NOAA21_NRT', count: 0, ok: false },
    ],
  });
  const { layer } = layerOn(t, { getSnapshot: async () => answer });
  const feedState = () =>
    layerSnapshot({ id: 'local-firms', enabled: true, stats: layer.getStats() })
      .feedState;
  await layer.enable(null);
  assert.equal(layer.getStats().partial, true);
  assert.equal(feedState(), 'partial');
  // A feed that answered with no fires is not missing.
  answer = snapshot([fire(30, 75)], {
    sources: [{ source: 'VIIRS_NOAA20_NRT', count: 0, ok: true }],
  });
  await layer.update();
  assert.equal(layer.getStats().partial, false);
  assert.equal(feedState(), 'nominal');
});

test('a read that fails after its feed’s timeline moved on is no failure of the layer', async (t) => {
  t.mock.method(console, 'warn', () => {});
  let wanted = 1;
  let fail = null;
  const feed = {
    timeline: { wanted: () => wanted },
    async getSnapshot() {
      if (fail) {
        await fail.promise;
        throw new Error('offline');
      }
      return snapshot([fire(30, 75)], { at: wanted });
    },
  };
  const { layer } = layerOn(t, feed);
  await layer.enable(null);
  // The timeline leaves the time read before its read fails.
  fail = Promise.withResolvers();
  wanted = 2;
  const update = layer.update();
  wanted = 1;
  fail.resolve();
  await update;
  assert.equal(layer.getStats().error, null);
  // A read that fails for the time still wanted sets the error.
  fail = Promise.withResolvers();
  wanted = 3;
  const failing = layer.update();
  fail.resolve();
  await failing;
  assert.equal(layer.getStats().error, 'live feed unavailable');
  assert.equal(layer.ingestedSnapshot().at, 1);
});

test("the row's controls note a live snapshot's age, so the row re-words it each minute", async (t) => {
  setLocale('en');
  const now = Date.UTC(2026, 10, 4, 12);
  t.mock.method(Date, 'now', () => now);
  let answer = snapshot([fire(30, 75)], { fetchedAt: now - 150_000 });
  const { layer } = layerOn(t, { getSnapshot: async () => answer });
  await layer.enable(null);
  assert.equal(layer.getStats().loadingLabel, 'LIVE · updated 2m ago');
  let row = collectShownAges(() => layer.getRowControls());
  assert.equal(row.showsAge, true);
  // 2.5 minutes old: the label reads 3m at the next whole minute.
  assert.ok(row.dueAt > now + 30_000 && row.dueAt < now + 31_000);
  // From 90 minutes it counts rounded hours: 100 minutes reads 2h until 150.
  answer = snapshot([fire(30, 75)], { fetchedAt: now - 100 * 60_000 });
  await layer.update();
  row = collectShownAges(() => layer.getRowControls());
  assert.ok(row.dueAt > now + 50 * 60_000 && row.dueAt < now + 51 * 60_000);
  // A snapshot of the 24 hours to a set time shows no age.
  answer = snapshot([fire(30, 75)], { at: now - 3_600_000 });
  await layer.update();
  assert.equal(collectShownAges(() => layer.getRowControls()).showsAge, false);
});

test('getShownFires keeps one array while the shown set stays the same, and listeners hear nothing', async (t) => {
  const { layer, heard } = layerOn(t, {
    getSnapshot: async () => snapshot([fire(30, 75), fire(31, 4)]),
  });
  // Off: the same empty list on each read.
  assert.equal(layer.getShownFires(), layer.getShownFires());
  assert.ok(Object.isFrozen(layer.getShownFires()));
  await layer.enable(null);
  layer.setParams({ minFrp: 10 });
  const shown = layer.getShownFires();
  assert.ok(Object.isFrozen(shown));
  const before = heard.count;
  // 10 -> 11 MW leaves the same 75 MW fire shown.
  layer.setParams({ minFrp: 11 });
  assert.equal(layer.getShownFires(), shown);
  assert.equal(heard.count, before);
  // A real change still changes the list and is heard once.
  layer.setParams({ minFrp: 100 });
  assert.notEqual(layer.getShownFires(), shown);
  assert.equal(heard.count, before + 1);

  // A new Spotlight that leaves the same fires keeps the array, unheard.
  layer.setParams({ minFrp: 0 });
  applySpotlight({
    layers: [layer.id],
    mode: 'exclude',
    filters: [{ field: 'frp', op: 'eq', value: 4 }],
  });
  const spotlit = layer.getShownFires();
  assert.deepEqual(frps(spotlit), [75]);
  const heardBefore = heard.count;
  applySpotlight({
    layers: [layer.id],
    mode: 'exclude',
    filters: [{ field: 'frp', op: 'lt', value: 10 }],
  });
  assert.equal(layer.getShownFires(), spotlit);
  assert.equal(heard.count, heardBefore);
  // One that changes them is heard once.
  applySpotlight({
    layers: [layer.id],
    mode: 'exclude',
    filters: [{ field: 'frp', op: 'eq', value: 75 }],
  });
  assert.deepEqual(frps(layer.getShownFires()), [4]);
  assert.equal(heard.count, heardBefore + 1);
});

test('an ageHours Isolate drops a fire that ages past it from getShownFires(), heard once, without a new snapshot', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = Date.UTC(2026, 10, 4, 12, 56);
  t.mock.method(Date, 'now', () => now);
  const { layer, heard } = layerOn(t, {
    getSnapshot: async () =>
      snapshot([fire(30, 75), { ...fire(31, 4), acqTime: '1245' }]),
  });
  await layer.enable(null);
  applySpotlight({
    layers: [layer.id],
    mode: 'isolate',
    filters: [{ field: 'ageHours', op: 'lt', value: 1 }],
  });
  assert.equal(layer.getShownFires().length, 2);
  const before = heard.count;
  // At 12:58 the 12:00 fire's age rounds to 1.0 hours.
  now = Date.UTC(2026, 10, 4, 12, 58);
  t.mock.timers.tick(60_000);
  const shown = layer.getShownFires();
  assert.equal(shown.length, 1);
  assert.equal(shown[0].acqMs, Date.UTC(2026, 10, 4, 12, 45));
  assert.equal(heard.count, before + 1);

  now = Date.UTC(2026, 10, 4, 12, 59);
  t.mock.timers.tick(60_000);
  assert.equal(layer.getShownFires(), shown);
  assert.equal(heard.count, before + 1);

  // Reading the new list before the timer fires must not silence the change.
  now = Date.UTC(2026, 10, 4, 13, 43);
  assert.equal(layer.getShownFires().length, 0);
  t.mock.timers.tick(60_000);
  assert.equal(heard.count, before + 2);
});

test('a world-clock seek past an ageHours Spotlight changes getShownFires() and is heard, within the same wall minute', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const wallNow = Date.UTC(2026, 10, 4, 12, 56);
  t.mock.method(Date, 'now', () => wallNow);
  const { layer, heard } = layerOn(t, {
    getSnapshot: async () => snapshot([fire(30, 75)]),
  });
  t.after(() => worldClock.goLive());
  await layer.enable(null);
  worldClock.seek(Date.UTC(2026, 10, 4, 12, 50));
  applySpotlight({
    layers: [layer.id],
    mode: 'isolate',
    filters: [{ field: 'ageHours', op: 'lt', value: 1 }],
    clockNow: () => worldClock.now(),
  });
  assert.equal(
    layer.getShownFires().length,
    1,
    'the 12:00 fire is 0.8 h old at 12:50',
  );
  const before = heard.count;
  worldClock.seek(Date.UTC(2026, 10, 4, 13, 10));
  assert.equal(
    layer.getShownFires().length,
    0,
    'the Isolate now hides the fire',
  );
  assert.equal(heard.count - before, 1, 'listeners hear the change once');
});

test('the Spotlight clock runs only while someone listens, the layer is on and a Spotlight on fire age hides fires', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const minuteTimers = new Set();
  const { setInterval: set, clearInterval: clear } = globalThis;
  t.mock.method(globalThis, 'setInterval', (fn, ms, ...rest) => {
    const handle = set(fn, ms, ...rest);
    if (ms === MINUTE_MS) minuteTimers.add(handle);
    return handle;
  });
  t.mock.method(globalThis, 'clearInterval', (handle) => {
    minuteTimers.delete(handle);
    return clear(handle);
  });
  let worldSubs = 0;
  const subscribe = worldClock.subscribe;
  t.mock.method(worldClock, 'subscribe', (listener) => {
    worldSubs++;
    const off = subscribe(listener);
    return () => {
      worldSubs--;
      off();
    };
  });
  const clocks = () => [minuteTimers.size, worldSubs];
  const { layer, off } = layerOn(t, {
    getSnapshot: async () => snapshot([fire(30, 75)]),
  });
  const age = {
    layers: [layer.id],
    mode: 'isolate',
    filters: [{ field: 'ageHours', op: 'lt', value: 1 }],
  };
  const frp = {
    layers: [layer.id],
    mode: 'isolate',
    filters: [{ field: 'frp', op: 'gt', value: 1 }],
  };
  await layer.enable(null);
  applySpotlight(age);
  assert.deepEqual(clocks(), [1, 1]);
  off();
  assert.deepEqual(clocks(), [0, 0]);
  const off2 = layer.subscribeFires(() => {});
  assert.deepEqual(clocks(), [1, 1]);
  applySpotlight(frp);
  assert.deepEqual(clocks(), [0, 0]);
  applySpotlight(age);
  assert.deepEqual(clocks(), [1, 1]);
  clearSpotlight();
  assert.deepEqual(clocks(), [0, 0]);
  applySpotlight(age);
  assert.deepEqual(clocks(), [1, 1]);
  layer.disable();
  assert.deepEqual(clocks(), [0, 0]);
  await layer.enable(null);
  assert.deepEqual(clocks(), [1, 1]);
  layer.destroy(null);
  assert.deepEqual(clocks(), [0, 0]);
  off2();
});

test('a subscribeFires listener reads settled stats (not loading) for each ingestion and a key-required answer', async (t) => {
  setLocale('en');
  let answer = { fetchedAt: Date.now(), fires: [fire(30, 75)] };
  const { layer } = layerOn(t, { getSnapshot: async () => answer });
  const seen = [];
  layer.subscribeFires(() => {
    const stats = layer.getStats();
    seen.push({ loading: stats.loading, label: stats.loadingLabel });
  });
  await layer.enable(null);
  answer = { fetchedAt: Date.now(), fires: [fire(30, 80)] };
  await layer.update();
  answer = { keyRequired: true };
  await layer.update();
  assert.equal(seen.length, 3);
  for (const each of seen)
    assert.equal(each.loading, false, JSON.stringify(seen));
  assert.equal(seen[2].label, 'KEY REQUIRED');
});

test('a subscribeFires listener that throws fails neither the ingestion, the filter nor the other listeners', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { layer, heard } = layerOn(t, {
    getSnapshot: async () => snapshot([fire(30, 75), fire(31, 4)]),
  });
  layer.subscribeFires(() => {
    throw new Error('host draw failed');
  });
  await layer.enable(null);
  assert.equal(layer.getStats().error, null);
  assert.equal(heard.count, 1);
  assert.doesNotThrow(() => layer.setParams({ minFrp: 10 }));
  assert.equal(heard.count, 2);
});

test('releaseMemory() frees the snapshot after the last listener unsubscribed', async (t) => {
  const layer = createFirmsHeatmapLayer({
    id: 'local-firms',
    feed: {
      getSnapshot: async () => ({
        fetchedAt: 12_345,
        fires: Array.from({ length: 50 }, (_, i) =>
          fire(30 + i * 0.01, 75 + i),
        ),
      }),
    },
  });
  t.after(() => layer.destroy(null));
  const refs = await (async () => {
    const off = layer.subscribeFires(() => {});
    await layer.enable(null);
    const kept = {
      payload: new WeakRef(layer.ingestedSnapshot()),
      fire: new WeakRef(layer.getShownFires()[0]),
    };
    off();
    layer.disable();
    assert.equal(layer.releaseMemory(), true);
    return kept;
  })();
  await collect();
  assert.equal(refs.payload.deref(), undefined, 'the raw snapshot is freed');
  assert.equal(refs.fire.deref(), undefined, 'its adapted fires are freed');
});

/** A layer whose fires an application draws, and a click that selects one. */
function layerWithStandIn(t, feed) {
  // What drawing the glows and placing the card ask of the page.
  const context = {
    createRadialGradient: () => ({ addColorStop() {} }),
    fillRect() {},
  };
  const canvas = { getContext: () => context, toDataURL: () => 'data:,' };
  const priorDocument = globalThis.document;
  globalThis.document = { createElement: () => canvas };
  t.after(() => {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  });
  t.mock.method(Cesium.SceneTransforms, 'worldToWindowCoordinates', () => ({
    x: 200,
    y: 300,
  }));
  const { layer } = layerOn(t, feed);
  const viewer = {
    scene: { pick: () => null, canvas: {} },
    dataSources: { add() {}, remove() {} },
  };
  bindFakeCesiumScene(viewer, { draw: fakeDrawPort() });
  layer.attachShellServices({ imageryHost: () => ({ kind: 'none' }) });
  const input = fakeInput(viewer);
  let drawn = null;
  layer.setMarkerStandIn({ hitTest: () => drawn });
  return {
    layer,
    viewer,
    /** Without an index, repeat the last hit even if the drawing is stale. */
    click(index) {
      if (index !== undefined) drawn = { ...layer.getShownFires()[index] };
      input.click({ x: 400, y: 300 });
      return fireDetectionKey(drawn);
    },
  };
}

const twoFires = async () => snapshot([fire(30, 75), fire(31, 4)]);

test('releaseMemory() frees the fires after one was clicked, and the next load selects by click again', async (t) => {
  const { layer, viewer, click } = layerWithStandIn(t, {
    getSnapshot: twoFires,
  });
  await layer.enable(viewer);
  const old = await (async () => {
    assert.equal(click(0), layer.getSelectedInfo().id);
    const refs = layer.getShownFires().map((each) => new WeakRef(each));
    layer.disable();
    assert.equal(layer.releaseMemory(), true);
    return refs;
  })();
  await collect();
  assert.deepEqual(
    old.map((ref) => ref.deref()?.frp),
    [undefined, undefined],
    'the fires are freed',
  );

  await layer.enable(viewer);
  assert.equal(layer.getSelectedInfo(), null);
  assert.equal(click(1), layer.getSelectedInfo().id);
  assert.equal(layer.getSelectedInfo().frp, 4);
});

test('a refresh frees the fires that left the feed after one was clicked', async (t) => {
  let answer = await twoFires();
  const { layer, viewer, click } = layerWithStandIn(t, {
    getSnapshot: async () => answer,
  });
  await layer.enable(viewer);
  click(0);
  const old = new WeakRef(layer.getShownFires()[1]);
  answer = snapshot([fire(40, 20)]);
  await layer.update();
  await collect();
  assert.equal(old.deref()?.frp, undefined);
});

test('stand-in clicks distinguish providers and respect filters across queued refreshes', async (t) => {
  // Only the provider distinguishes these two keys.
  const nasa = { ...fire(-27, 75), satellite: 'GOES-19' };
  const goes = {
    ...nasa,
    provider: 'conae-goes',
    acqMs: Date.UTC(2026, 10, 4, 12),
    instrument: 'GOES',
    frp: null,
    confidence: null,
  };
  let reads = 0;
  const { layer, viewer, click } = layerWithStandIn(t, {
    getSnapshot: async () => {
      reads++;
      return snapshot([nasa, goes]);
    },
  });
  await layer.enable(viewer);
  const nasaKey = click(0);
  assert.equal(layer.getSelectedInfo().id, nasaKey);
  const goesKey = click(1);
  assert.match(goesKey, /^conae-goes:/);
  assert.equal(goesKey.replace('conae-goes:', 'firms:'), nasaKey);
  assert.equal(layer.getSelectedInfo().id, goesKey);

  layer.setParams({ confidence: 'high' });
  await Promise.all([layer.update(), layer.update(), layer.update()]);
  assert.equal(reads, 3, 'initial load, one read and one follow-up');
  assert.equal(layer.getSelectedInfo().id, goesKey);
  assert.equal(layer.getSelectedInfo().source, 'CONAE GOES');
  assert.deepEqual(frps(layer.getShownFires()), [75, null]);
  layer.clearSelection(goesKey);
  assert.deepEqual(frps(layer.getShownFires()), [75]);
  click();
  assert.equal(layer.getSelectedInfo(), null, 'filtered CONAE hit is stale');

  assert.ok(layer.pickById(goesKey), 'Context can still hold a hidden hit');
  assert.equal(click(0), nasaKey);
  assert.equal(layer.getSelectedInfo().id, nasaKey);
  applySpotlight({
    layers: [layer.id],
    mode: 'exclude',
    filters: [{ field: 'frp', op: 'eq', value: 75 }],
  });
  assert.equal(layer.getSelectedInfo().id, nasaKey, 'the card stays selected');
  assert.deepEqual(layer.getShownFires(), []);
  layer.clearSelection(nasaKey);
  click();
  assert.equal(layer.getSelectedInfo(), null, 'Spotlight hides the marker');
});

test('a stand-in click resolves duplicate keys to the first shown fire like Context', async (t) => {
  const { layer, viewer, click } = layerWithStandIn(t, {
    getSnapshot: async () => snapshot([fire(30, 4), fire(30, 75)]),
  });
  await layer.enable(viewer);
  const key = click(1);
  assert.equal(layer.getSelectedInfo().frp, 4);
  layer.clearSelection(key);
  assert.ok(layer.pickById(key));
  assert.equal(layer.getSelectedInfo().frp, 4);
});

for (const unsubscribe of [false, true]) {
  const scenario = unsubscribe
    ? 'after the last unsubscribe'
    : 'without a listener';
  test(`a refresh ${scenario} frees old fires before the next getShownFires() call`, async (t) => {
    let frp = 75;
    const layer = createFirmsHeatmapLayer({
      id: 'local-firms',
      feed: {
        getSnapshot: async () => ({
          fires: [fire(30, frp)],
          fetchedAt: 12_345,
        }),
      },
    });
    t.after(() => layer.destroy(null));
    const off = unsubscribe ? layer.subscribeFires(() => {}) : null;
    await layer.enable(null);
    const old = new WeakRef(layer.getShownFires()[0]);
    off?.();
    frp = 80;
    await layer.update();
    assert.equal(layer.ingestedSnapshot().fires[0].frp, 80);
    await collect();
    assert.equal(old.deref(), undefined);
  });
}

test('queued mixed-source reads preserve partial status, attribution and unknowns', async (t) => {
  const goes = {
    ...fire(-27, null),
    provider: 'conae-goes',
    confidence: null,
    brightness: null,
    instrument: 'GOES',
    satellite: 'GOES-19',
    acqMs: Date.UTC(2026, 11, 18),
  };
  const nasa = fire(-28, 75);
  const partial = snapshot([goes], {
    sourceLabel: 'CONAE GOES',
    sources: [
      { source: 'NASA FIRMS', ok: false, count: 0 },
      { source: 'CONAE GOES', ok: true, count: 1 },
    ],
  });
  const recovered = snapshot([goes, nasa], {
    sourceLabel: 'NASA FIRMS + CONAE GOES',
    sources: [
      { source: 'NASA FIRMS', ok: true, count: 1 },
      { source: 'CONAE GOES', ok: true, count: 1 },
    ],
  });
  const reads = [];
  const { layer, heard } = layerOn(t, {
    getSnapshot: () => new Promise((resolve) => reads.push(resolve)),
  });
  const enabling = layer.enable(null);
  await flush();
  const update = layer.update();
  const coalesced = layer.update();
  assert.equal(reads.length, 1);
  reads.shift()(partial);
  await enabling;
  await flush();
  assert.equal(heard.count, 1);
  assert.equal(layer.ingestedSnapshot(), partial);
  assert.equal(layer.source, 'CONAE GOES');
  assert.deepEqual(layer.getStats().sources, partial.sources);
  assert.equal(layer.getStats().error, null);
  assert.equal(layer.getStats().partial, true);
  assert.equal(layer.getStats().loading, true);
  assert.equal(
    layerSnapshot({ id: 'local-firms', enabled: true, stats: layer.getStats() })
      .feedState,
    'loading',
  );
  assert.equal(layer.getStats().keyRequired, false);
  assert.equal(layer.getShownFires()[0].provider, 'conae-goes');
  assert.equal(layer.getShownFires()[0].frp, null);
  assert.equal(layer.getShownFires()[0].confidence, null);
  layer.setParams({ minFrp: 20, confidence: 'high' });
  assert.deepEqual(layer.getShownFires(), []);
  const before = heard.count;
  assert.equal(reads.length, 1);
  reads.shift()(recovered);
  await Promise.all([update, coalesced]);
  assert.equal(heard.count, before + 1);
  assert.equal(layer.ingestedSnapshot(), recovered);
  assert.equal(layer.source, 'NASA FIRMS + CONAE GOES');
  assert.deepEqual(layer.getStats().sources, recovered.sources);
  assert.equal(layer.getStats().error, null);
  assert.deepEqual(frps(layer.getShownFires()), [75]);
  layer.setParams({ minFrp: 0, confidence: 'all' });
  assert.deepEqual(frps(layer.getShownFires()), [null, 75]);
  assert.deepEqual(
    layer.getShownFires().map((record) => record.provider),
    ['conae-goes', 'firms'],
  );
});

test('a CONAE selection survives a filtered refresh and has a stable Context key', async (t) => {
  const goes = {
    ...fire(-27, null),
    provider: 'conae-goes',
    confidence: null,
    instrument: 'GOES',
    satellite: 'GOES-19',
    acqMs: Date.UTC(2026, 11, 18),
  };
  const { layer } = layerOn(t, {
    getSnapshot: async () => snapshot([goes, fire(-27, 75)]),
  });
  await layer.enable(null);
  const key = fireDetectionKey(layer.getShownFires()[0]);
  assert.ok(layer.pickById(key));
  const record = layer.getContextRecord(key);
  assert.equal(record.source, 'CONAE GOES');
  assert.equal(record.confidence, null);
  assert.equal(record.frp, null);
  layer.setParams({ minFrp: 20, confidence: 'high' });
  const seen = [];
  const off = layer.subscribeFires(() => seen.push(layer.getSelectedInfo()));
  await layer.update();
  off();
  assert.deepEqual(
    seen.map((record) => record?.id),
    [key],
  );
  assert.equal(seen[0].source, 'CONAE GOES');
  assert.deepEqual(frps(layer.getShownFires()), [null, 75]);
  layer.clearSelection(key);
  assert.deepEqual(frps(layer.getShownFires()), [75]);
});

test('a broken subscriber cannot turn a partial feed into a failed read', async (t) => {
  t.mock.method(console, 'warn', () => {});
  let answer = snapshot([fire(30, 75)], {
    sourceLabel: 'NASA FIRMS',
    sources: [
      { source: 'NASA FIRMS', ok: true, count: 1 },
      { source: 'CONAE GOES', ok: false, count: 0 },
    ],
  });
  const { layer } = layerOn(t, {
    getSnapshot: async () => {
      if (!answer) throw new Error('offline');
      return answer;
    },
  });
  const seen = [];
  const broken = layer.subscribeFires(() => {
    throw new Error('listener');
  });
  const off = layer.subscribeFires(() => seen.push(layer.getStats()));
  await layer.enable(null);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].loading, false);
  assert.equal(seen[0].error, null);
  assert.equal(seen[0].partial, true);
  assert.match(seen[0].loadingLabel, /PARTIAL.*CONAE GOES/);
  assert.equal(layer.getStats().error, seen[0].error);
  assert.equal(layer.source, 'NASA FIRMS');
  answer = null;
  await layer.update();
  assert.equal(seen.length, 1);
  answer = { keyRequired: true };
  await layer.update();
  assert.equal(seen.length, 2);
  assert.equal(seen[1].loading, false);
  assert.equal(seen[1].keyRequired, true);
  broken();
  off();
});

test('shown lists are read-only and unchanged filter results are silent', async (t) => {
  const { layer, heard } = layerOn(t, {
    getSnapshot: async () => snapshot([fire(30, 75)]),
  });
  await layer.enable(null);
  const shown = layer.getShownFires();
  assert.ok(Object.isFrozen(shown));
  layer.setParams({ minFrp: 20 });
  assert.equal(layer.getShownFires(), shown);
  assert.equal(heard.count, 1);
  layer.disable();
  assert.ok(Object.isFrozen(layer.getShownFires()));
  assert.equal(layer.getShownFires(), layer.getShownFires());
});

// Paired detections have the same time, position and satellite. Only the
// provider distinguishes their keys. The GOES records have no reported FRP.
function mixedPairs() {
  return Array.from({ length: 3750 }, (_, i) => {
    const nasa = { ...fire(-27 + i / 1000, 75), satellite: 'GOES-19' };
    return [
      nasa,
      {
        ...nasa,
        provider: 'conae-goes',
        instrument: 'GOES',
        acqMs: Date.UTC(2026, 10, 4, 12),
        frp: null,
        confidence: null,
      },
    ];
  }).flat();
}

test('mixed walk keeps a selected GOES slot through queued reads and switches providers immediately', async (t) => {
  const records = mixedPairs();
  let reads = 0;
  const { layer, viewer, click } = layerWithStandIn(t, {
    getSnapshot: async () => {
      reads++;
      return snapshot([...records]);
    },
  });
  viewer.camera = { positionCartographic: { height: 1_500_000 } };
  await layer.enable(viewer);
  const nasa = fireDetectionKey(layer.getShownFires()[0]);
  const goes = click(1);
  assert.equal(goes.replace('conae-goes:', 'firms:'), nasa);
  const query = { mode: 'DENSE', maxCount: 7500 };
  const source = layer.getDetectionSource(query);
  const slot = source.order[0];
  assert.equal(source.ids[slot], goes);
  assert.notEqual(source.slotOf(nasa), slot);
  const before = source.describe(slot);
  await Promise.all([layer.update(), layer.update(), layer.update()]);
  assert.equal(reads, 3);
  assert.equal(layer.getDetectionSource(query).listing, true);
  assert.equal(source.order[0], slot);
  assert.notEqual(source.describe(slot), before);
  assert.equal(source.describe(slot), layer.getShownFires()[1]);
  assert.equal(layer.getSelectedInfo().frp, null);
  layer.getDetectionSource(null);
  assert.equal(click(0), nasa);
  assert.equal(layer.getDetectionSource(query).listing, false);
  assert.equal(source.ids[source.order[0]], nasa);
  assert.equal(source.count, 7500);
  assert.equal(click(1), goes);
  layer.setParams({ confidence: 'high' });
  assert.equal(layer.getDetectionSource(query).count, 3751);
  assert.equal(source.ids[source.order[0]], goes);
  layer.clearSelection(goes);
  assert.equal(layer.getDetectionSource(query).count, 3750);
  assert.equal(source.slots.has(goes), false);
  assert.ok(source.slots.has(nasa));
});

test('mixed walk releases both providers after a completed refresh and during zoom', async (t) => {
  let records = mixedPairs();
  const { layer, viewer, click } = layerWithStandIn(t, {
    getSnapshot: async () => snapshot([...records]),
  });
  viewer.camera = { positionCartographic: { height: 1_500_000 } };
  await layer.enable(viewer);
  const goes = click(1);
  const all = { mode: 'DENSE', maxCount: 7500 };
  const source = layer.getDetectionSource(all);
  const gone = layer
    .getShownFires()
    .slice(-2)
    .map((f) => new WeakRef(f));
  records = records.slice(0, -2);
  await layer.update();
  assert.equal(layer.getDetectionSource(all).listing, true);
  layer.getDetectionSource(null);
  assert.equal(layer.getDetectionSource(all).listing, false);
  assert.equal(source.count, 7498);
  assert.equal(source.slots.size, 7498);
  assert.equal(source.ids[source.order[0]], goes);
  await collect();
  assert.deepEqual(
    gone.map((ref) => ref.deref()?.provider),
    [undefined, undefined],
  );

  const few = { ...all, maxCount: 300 };
  layer.getDetectionSource(few);
  const current = layer
    .getShownFires()
    .slice(0, 2)
    .map((f) => new WeakRef(f));
  assert.equal(layer.getDetectionSource(all).listing, true);
  assert.equal(source.count, 300);
  assert.equal(source.slots.size, 3300);
  layer.disable();
  assert.equal(layer.releaseMemory(), true);
  assert.equal(source.listing, false);
  assert.equal(source.slots.size, 0);
  await collect();
  assert.deepEqual(
    current.map((ref) => ref.deref()?.provider),
    [undefined, undefined],
  );
});

test('mixed walk prelists zoom in batches without exposing the tail or losing a held GOES fire', async (t) => {
  const { layer, viewer, click } = layerWithStandIn(t, {
    getSnapshot: async () => snapshot(mixedPairs()),
  });
  viewer.camera = { positionCartographic: { height: 3_000_000 } };
  await layer.enable(viewer);
  const goes = click(7499);
  const ahead = { mode: 'DENSE', maxCount: 300, ahead: 7500 };
  const all = { mode: 'DENSE', maxCount: 7500 };
  const source = layer.getDetectionSource(ahead);
  const keys = () =>
    Array.from(source.order.slice(0, source.count), (s) => source.ids[s]);
  const first = keys();
  assert.equal(first.length, 300);
  assert.equal(first[0], goes);
  for (const size of [3300, 6300, 7500]) {
    layer.getDetectionSource(ahead);
    assert.equal(source.slots.size, size);
    assert.deepEqual(keys(), first);
  }
  viewer.camera.positionCartographic.height = 1_500_000;
  assert.equal(layer.getDetectionSource(all).listing, false);
  const expected = [...layer.getShownFires()]
    .sort((a, b) => b.frp - a.frp)
    .map(fireDetectionKey);
  assert.equal(expected.pop(), goes);
  assert.deepEqual(keys(), [goes, ...expected]);

  layer.getDetectionSource({ ...all, maxCount: 300 });
  assert.equal(layer.getDetectionSource(all).listing, true);
  layer.setParams({ minFrp: 20 });
  assert.equal(layer.getDetectionSource(all).listing, false);
  assert.equal(source.slots.size, 3751);
  assert.deepEqual(keys(), [goes, ...expected.slice(0, 3750)]);
});
