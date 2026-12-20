import test from 'node:test';
import assert from 'node:assert/strict';
import { createFirmsHeatmapLayer } from '../../testSupport/firmsLayer.mjs';
import { applySpotlight, clearSpotlight } from '../../data/spotlight.js';
import { collectShownAges } from '../../ui/ageTick.js';
import { fireDetectionKey } from '../../data/firmsLabels.js';
import { setLocale } from '../../i18n/index.js';

// Core's selection and Spotlight publish to the page.
globalThis.window ??= new EventTarget();
globalThis.CustomEvent ??= class extends Event {
  constructor(type, options) {
    super(type);
    this.detail = options?.detail;
  }
};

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
  return { layer, heard };
}

const frps = (fires) => fires.map((each) => each.frp);

test('the snapshot ingested and the fires shown are read from the layer, and each change is heard once', async (t) => {
  const first = snapshot([fire(30, 75), fire(31, 4), fire(32, 1)]);
  let answer = first;
  const { layer, heard } = layerOn(t, { getSnapshot: async () => answer });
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
  // Core's own count still holds the revealed fire: Spotlight only hides it.
  assert.equal(layer.getStats().count, 2);
  clearSpotlight();
  assert.deepEqual(frps(layer.getShownFires()), [75, 4]);
  assert.equal(heard.count, 5);

  // Selected, the held fire stays through the next snapshot, heard once.
  assert.ok(layer.pickById(key));
  layer.revealFire(null);
  const before = heard.count;
  answer = snapshot([fire(30, 75), fire(31, 4)], { fetchedAt: 23_456 });
  await layer.update();
  assert.equal(layer.ingestedSnapshot(), answer);
  assert.deepEqual(frps(layer.getShownFires()), [75, 4]);
  assert.equal(heard.count, before + 1);

  // Off, nothing is shown; released, nothing is held.
  layer.disable();
  assert.deepEqual(layer.getShownFires(), []);
  assert.equal(layer.ingestedSnapshot(), answer);
  assert.equal(layer.releaseMemory(), true);
  assert.equal(layer.ingestedSnapshot(), null);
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

test('updates during a timeline read share one follow-up and discard the superseded result', async (t) => {
  let wanted = 1;
  const reads = [];
  const feed = {
    timeline: { wanted: () => wanted },
    getSnapshot: () =>
      new Promise((resolve) =>
        reads.push({
          at: wanted,
          answer: () => resolve(snapshot([fire(30, wanted)], { at: wanted })),
        }),
      ),
  };
  const { layer, heard } = layerOn(t, feed);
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
  assert.equal(heard.count, 1);
  assert.equal(layer.ingestedSnapshot().at, 1);
  reads.shift().answer();
  await Promise.all([second, third, fourth]);
  assert.equal(reads.length, 0);
  assert.equal(layer.ingestedSnapshot().at, 3);
  assert.equal(heard.count, 2);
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
  // A read that fails for the time still wanted is.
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
  assert.match(layer.getStats().error, /PARTIAL.*NASA FIRMS/);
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
  assert.match(seen[0].error, /PARTIAL.*CONAE GOES/);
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
