import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptFirmsRecords } from '../../data/firmsAdapt.js';
import {
  DetectionRowReader,
  FLAG_SKIP_LABEL,
  FLAG_TRACKED,
  NUM_FRP,
  NUM_SALIENCE,
} from '../../data/detectionSource.js';
import { worldClock } from '../../time/worldClock.js';
import { createModel } from './model.js';
import { createQueries } from './queries.js';

/**
 * A FIRMS layer's queries over `count` fires, with anchors that count their
 * reads and pins: heights from `heights` (by fire index), changing when
 * `revision.value` does.
 */
function firmsLayer(count, { maxCameraM = 1_500_000 } = {}) {
  const camera = { heightM: maxCameraM };
  const fires = adaptFirmsRecords(
    Array.from({ length: count }, (_, i) => ({
      lat: 10 + i * 0.01,
      lon: 20 + i * 0.01,
      frp: 5 + ((i * 37) % 1500),
      acqDate: '2026-12-01',
      acqTime: '0800',
    })),
  ).sort((a, b) => b.frp - a.frp);
  const counts = { reads: 0, pinned: new Map() };
  const revision = { value: 1 };
  const height = { value: 100 };
  const anchors = {
    fireAnchorHeight: () => height.value,
    fireAnchorPoint: (lat, lon) => ({ lat, lon }),
    fireAnchorHeightAt: (_point, out) => {
      counts.reads++;
      out[0] = height.value;
    },
    fireAnchorRevision: () => revision.value,
    pinFireAnchor: (point) => {
      counts.pinned.set(point, (counts.pinned.get(point) ?? 0) + 1);
      return true;
    },
    unpinFireAnchor: (point) => {
      const n = counts.pinned.get(point);
      if (n === 1) counts.pinned.delete(point);
      else counts.pinned.set(point, n - 1);
    },
  };
  const layerState = {
    _enabled: true,
    _firesByFrp: fires,
    _selectedFire: null,
    _fireByCardId: new Map(),
    _labelCandidates: [],
    _standIn: null,
    _viewer: { canvas: { clientWidth: 1280, clientHeight: 720 } },
  };
  const model = createModel({ layerState, services: { anchors } });
  const { methods, resetCaches } = createQueries({
    layerState,
    services: { anchors },
    components: {
      model,
      viewport: { cameraHeight: () => camera.heightM },
      rendering: { scenePorts: () => ({}) },
    },
    config: {},
  });
  return {
    methods,
    resetCaches,
    layerState,
    fires,
    counts,
    revision,
    height,
    setCameraHeight: (m) => {
      camera.heightM = m;
    },
  };
}

/** The source's rows as detection reads them, in its order. */
function rows(source) {
  const reader = new DetectionRowReader();
  const xyz = new Float64Array(3);
  const out = [];
  for (let i = 0; i < source.count; i++) {
    const slot = source.order[i];
    reader.position(source, slot, xyz);
    out.push({
      sourceId: source.ids[slot],
      position: [...xyz],
      type: source.types[source.type[slot]],
      tier: source.tiers[source.tier[slot]],
      id: source.stringAt(source.label[slot]),
      metric: source.stringAt(source.metric[slot]),
      frp: source.num[slot * 6 + NUM_FRP],
      salience: source.num[slot * 6 + NUM_SALIENCE],
      cardSourceId: source.stringAt(source.cardSource[slot]),
      cardEntryId: source.stringAt(source.cardEntry[slot]),
      skipLabel: (source.flags[slot] & FLAG_SKIP_LABEL) !== 0,
      tracked: (source.flags[slot] & FLAG_TRACKED) !== 0,
    });
  }
  return out;
}

/** The objects `getDetectableObjects` hands, as `rows` reads a source. */
function objects(list) {
  return list.map((o) => ({
    sourceId: o.sourceId,
    position: [o.position.x, o.position.y, o.position.z],
    type: o.type,
    tier: o.tier,
    id: o.id,
    metric: o.metric || undefined,
    frp: o.frp,
    salience: o.salience,
    cardSourceId: o.cardSourceId,
    cardEntryId: o.cardEntryId,
    skipLabel: o.skipLabel === true,
    tracked: o.skipLabel === true && o.tracked !== false,
  }));
}

const QUERY = { mode: 'DENSE', maxCount: 300, seed: 0 };

test('the walk as a source lists the fires its objects list, in their order', () => {
  const layer = firmsLayer(500);
  layer.layerState._selectedFire = layer.fires[420];
  const source = layer.methods.getDetectionSource(QUERY);
  assert.ok(source);
  const expected = objects(layer.methods.getDetectableObjects(QUERY));
  assert.equal(expected.length, 300);
  assert.deepEqual(rows(source), expected);
});

test('the walk is made again only when the fires, the selection, the cap or the anchors change', () => {
  const layer = firmsLayer(200);
  layer.methods.getDetectionSource(QUERY);
  const reads = layer.counts.reads;
  assert.equal(reads, 200);
  // Paints with nothing changed read no anchor.
  for (let i = 0; i < 5; i++) layer.methods.getDetectionSource(QUERY);
  assert.equal(layer.counts.reads, reads);
  // The anchors change: every fire is read again, at its new height.
  layer.revision.value++;
  layer.height.value = 250;
  const source = layer.methods.getDetectionSource(QUERY);
  assert.equal(layer.counts.reads, reads + 200);
  assert.deepEqual(
    rows(source),
    objects(layer.methods.getDetectableObjects(QUERY)),
  );
  // A selection, and a cap.
  layer.layerState._selectedFire = layer.fires[150];
  assert.deepEqual(
    rows(layer.methods.getDetectionSource({ ...QUERY, maxCount: 50 })),
    objects(layer.methods.getDetectableObjects({ ...QUERY, maxCount: 50 })),
  );
});

test('the floor points of the listed fires are pinned while listed, and let go after', () => {
  const layer = firmsLayer(120);
  layer.methods.getDetectionSource({ ...QUERY, maxCount: 100 });
  assert.equal(layer.counts.pinned.size, 100);
  for (const n of layer.counts.pinned.values()) assert.equal(n, 1);
  // A smaller cap lets the weakest go.
  layer.methods.getDetectionSource({ ...QUERY, maxCount: 40 });
  assert.equal(layer.counts.pinned.size, 40);
  const listed = new Set(layer.fires.slice(0, 40).map((f) => f._anchorPoint));
  for (const point of layer.counts.pinned.keys()) assert.ok(listed.has(point));
  // Emptied caches let every one go, as does a layer with no fires.
  layer.resetCaches();
  assert.equal(layer.counts.pinned.size, 0);
  layer.methods.getDetectionSource(QUERY);
  layer.layerState._firesByFrp = [];
  assert.equal(layer.methods.getDetectionSource(QUERY), null);
  assert.equal(layer.counts.pinned.size, 0);
});

test('orbital heights and drawn-only asks hand objects; an ask with no query reads the last walk', () => {
  const far = firmsLayer(20, { maxCameraM: 20_000_000 });
  assert.equal(far.methods.getDetectionSource(QUERY), null);
  const near = firmsLayer(20);
  assert.equal(
    near.methods.getDetectionSource({ ...QUERY, drawnOnly: true }),
    null,
  );
  assert.equal(near.methods.getDetectionSource(null), null);
  const source = near.methods.getDetectionSource(QUERY);
  assert.equal(near.methods.getDetectionSource(null), source);
});

test('a feed refresh with the same fires as new objects keeps every slot, and its pins move to them', () => {
  const layer = firmsLayer(3);
  layer.methods.getDetectionSource(QUERY);
  // The same detections, made again by a refresh.
  const again = adaptFirmsRecords(
    layer.fires.map((f) => ({
      lat: f.lat,
      lon: f.lon,
      frp: f.frp,
      acqDate: '2026-12-01',
      acqTime: '0800',
    })),
  ).sort((a, b) => b.frp - a.frp);
  assert.notEqual(again[0], layer.fires[0]);
  layer.layerState._firesByFrp = again;
  const source = layer.methods.getDetectionSource(QUERY);
  assert.equal(source.count, 3);
  assert.deepEqual(
    rows(source),
    objects(layer.methods.getDetectableObjects(QUERY)),
  );
  for (const row of rows(source)) assert.notEqual(row.sourceId, undefined);
  // The old objects' points are let go; the new ones' held once each.
  assert.equal(layer.counts.pinned.size, 3);
  const points = new Set(again.map((f) => f._anchorPoint));
  for (const [point, n] of layer.counts.pinned) {
    assert.ok(points.has(point));
    assert.equal(n, 1);
  }
});

test('falling back to objects (orbital heights, drawn-only asks) lets the walk and its pins go', () => {
  const layer = firmsLayer(30);
  layer.methods.getDetectionSource(QUERY);
  assert.equal(layer.counts.pinned.size, 30);
  assert.equal(
    layer.methods.getDetectionSource({ ...QUERY, drawnOnly: true }),
    null,
  );
  assert.equal(layer.counts.pinned.size, 0);
  layer.methods.getDetectionSource(QUERY);
  assert.equal(layer.counts.pinned.size, 30);
  const far = { value: 20_000_000 };
  layer.setCameraHeight(far.value);
  assert.equal(layer.methods.getDetectionSource(QUERY), null);
  assert.equal(layer.counts.pinned.size, 0);
});

test('disabling or destroying the layer lets the walk and its pins go', async () => {
  const { createLifecycle } = await import('./lifecycle.js');
  for (const end of ['disable', 'destroy']) {
    const layer = firmsLayer(25);
    layer.methods.getDetectionSource(QUERY);
    assert.equal(layer.counts.pinned.size, 25);
    const noop = () => {};
    const components = {
      queries: { methods: layer.methods, resetCaches: layer.resetCaches },
      selection: {
        clearFireSelection: noop,
        removeClickHandler: noop,
        clearContextRegistrations: noop,
      },
      viewport: { removeMoveEndWatcher: noop, removeLodWatcher: noop },
      rendering: {
        removeDetectionCollections: noop,
        announceFires: noop,
      },
    };
    const layerState = layer.layerState;
    layerState._visibility = { show: true };
    layerState._cellCacheByGrid = new Map();
    layerState._pickIndexById = new Map();
    const { methods } = createLifecycle({
      layerState,
      services: {
        picking: { registerPickOwner: noop, unregisterPickOwner: noop },
        context: { clearSelectedEntityContextForLayer: noop },
      },
      components,
      config: {
        id: 'firms',
        overlayHost: { clearSource: noop, setVisible: noop },
      },
    });
    methods[end]();
    assert.equal(layer.counts.pinned.size, 0, end);
  }
});

test('two records of one detection are listed, pinned and ordered once, and let go', () => {
  const layer = firmsLayer(6);
  // A second record of the strongest fire's detection (its key), weaker.
  const [first] = layer.fires;
  const twin = adaptFirmsRecords([
    {
      lat: first.lat,
      lon: first.lon,
      frp: first.frp - 1,
      acqDate: '2026-12-01',
      acqTime: '0800',
    },
  ])[0];
  const fires = [first, twin, ...layer.fires.slice(1)];
  layer.layerState._firesByFrp = fires;
  const source = layer.methods.getDetectionSource(QUERY);
  const order = [...source.order.subarray(0, source.count)];
  assert.equal(new Set(order).size, order.length, 'each slot once');
  assert.equal(source.count, 6);
  assert.equal(rows(source)[0].frp, first.frp, 'the first record walked');
  assert.equal(layer.counts.pinned.size, 6);
  for (const n of layer.counts.pinned.values()) assert.equal(n, 1);
  layer.resetCaches();
  assert.equal(layer.counts.pinned.size, 0, 'every pin let go');
});

test('a change of the anchors alone moves the listed points and lists nothing again', () => {
  const layer = firmsLayer(200);
  layer.layerState._selectedFire = layer.fires[170];
  const source = layer.methods.getDetectionSource(QUERY);
  const order = [...source.order.subarray(0, source.count)];
  let slotsAsked = 0;
  const slotFor = source.slotFor;
  source.slotFor = function (id) {
    slotsAsked++;
    return slotFor.call(this, id);
  };
  const pinned = new Map(layer.counts.pinned);
  layer.revision.value++;
  layer.height.value = 900;
  const reads = layer.counts.reads;
  assert.equal(layer.methods.getDetectionSource(QUERY), source);
  assert.equal(slotsAsked, 0, 'no fire listed again');
  assert.equal(layer.counts.reads, reads + 200, 'every listed fire read');
  assert.deepEqual([...source.order.subarray(0, source.count)], order);
  assert.deepEqual(layer.counts.pinned, pinned, 'pins unchanged');
  assert.deepEqual(
    rows(source),
    objects(layer.methods.getDetectableObjects(QUERY)),
  );
  // With no revision (a floor that keeps none) every paint reads them again.
  layer.revision.value = undefined;
  layer.height.value = 40;
  assert.deepEqual(
    rows(layer.methods.getDetectionSource(QUERY)),
    objects(layer.methods.getDetectableObjects(QUERY)),
  );
  assert.equal(slotsAsked, 0);
});

/**
 * A layer over the same fires as `firmsLayer(count)` (their own objects),
 * whose cap changes are walked again from the start: its fires array is
 * copied whenever the cap changes, as a walk made anew from the fires.
 */
function freshWalker(count) {
  const layer = firmsLayer(count);
  let cap;
  return {
    ...layer,
    ask(query) {
      if (query && !query.drawnOnly && query.maxCount !== cap) {
        cap = query.maxCount;
        layer.layerState._firesByFrp = [...layer.layerState._firesByFrp];
      }
      return layer.methods.getDetectionSource(query);
    },
  };
}

/** A column's first `n` values (of `per` each) as bytes, NaN's bits kept. */
function columnBytes(column, n, per = 1) {
  const part = column.subarray(0, n * per);
  return Buffer.from(part.buffer, part.byteOffset, part.byteLength);
}

const PER_SLOT = { motion: 10, glide: 3, num: 6, size: 10 };
const SLOT_COLUMNS = [
  'kind',
  'motion',
  'course',
  'glide',
  'type',
  'tier',
  'flags',
  'num',
  'sizeKind',
  'size',
  'label',
  'metric',
  'cardSource',
  'cardEntry',
  'rev',
  'gen',
];

/** The two sources hold the same slots, order and values, and pin alike. */
function assertSameWalk(a, b, sourceA, sourceB, where) {
  assert.equal(sourceA.high, sourceB.high, `${where}: slots`);
  assert.equal(sourceA.count, sourceB.count, `${where}: count`);
  assert.ok(
    columnBytes(sourceA.order, sourceA.count).equals(
      columnBytes(sourceB.order, sourceB.count),
    ),
    `${where}: order`,
  );
  for (const name of SLOT_COLUMNS)
    assert.ok(
      columnBytes(sourceA[name], sourceA.high, PER_SLOT[name]).equals(
        columnBytes(sourceB[name], sourceB.high, PER_SLOT[name]),
      ),
      `${where}: ${name}`,
    );
  assert.deepEqual(sourceA.ids, sourceB.ids, `${where}: ids`);
  assert.deepEqual(sourceA.free, sourceB.free, `${where}: free slots`);
  assert.deepEqual(sourceA.strings, sourceB.strings, `${where}: strings`);
  assert.equal(sourceA.orderRevision, sourceB.orderRevision, where);
  assert.deepEqual(rows(sourceA), rows(sourceB), `${where}: rows`);
  const fire = (f) => (f ? `${f.lat},${f.lon},${f.frp}` : null);
  for (let slot = 0; slot < sourceA.high; slot++)
    assert.equal(
      fire(sourceA.describe(slot)),
      fire(sourceB.describe(slot)),
      `${where}: slot ${slot}'s fire`,
    );
  const pins = (layer) =>
    [...layer.counts.pinned]
      .map(([point, n]) => `${point.lat},${point.lon}×${n}`)
      .sort();
  assert.deepEqual(pins(a), pins(b), `${where}: pins`);
}

test('a cap changed alone leaves the walk as a walk made again would, whatever came before', () => {
  const caps = [1, 2, 5, 40, 150, 299, 300, 301, 302, 1e9, undefined];
  let state = 7;
  const random = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  for (let run = 0; run < 12; run++) {
    const a = firmsLayer(300);
    const b = freshWalker(300);
    // A second record of one detection (its key), in both.
    for (const layer of [a, b]) {
      const [first] = layer.fires;
      const twin = adaptFirmsRecords([
        {
          lat: first.lat,
          lon: first.lon,
          frp: first.frp,
          acqDate: '2026-12-01',
          acqTime: '0800',
        },
      ])[0];
      layer.layerState._firesByFrp = [first, twin, ...layer.fires.slice(1)];
    }
    let sourceA = null;
    let sourceB = null;
    for (let step = 0; step < 100; step++) {
      const roll = random();
      let query = {
        ...QUERY,
        maxCount: caps[Math.floor(random() * caps.length)],
      };
      if (roll < 0.06) {
        // The fires change: some dropped.
        const keep = [];
        const n = a.layerState._firesByFrp.length;
        for (let i = 0; i < n; i++) if (random() < 0.8) keep.push(i);
        for (const layer of [a, b]) {
          const fires = layer.layerState._firesByFrp;
          layer.layerState._firesByFrp = keep.map((i) => fires[i]);
        }
      } else if (roll < 0.14) {
        // Another selected fire, or none.
        const i = Math.floor(random() * 320) - 10;
        for (const layer of [a, b])
          layer.layerState._selectedFire =
            i < 0 ? null : (layer.layerState._firesByFrp[i] ?? null);
      } else if (roll < 0.22) {
        // Orbital quiet, its band's edge, or near.
        const heightM = [20_000_000, 3_100_000, 1_000_000][
          Math.floor(random() * 3)
        ];
        a.setCameraHeight(heightM);
        b.setCameraHeight(heightM);
      } else if (roll < 0.28) {
        // The anchors, with a revision or none.
        const bump = random() < 0.8;
        const revision =
          random() < 0.2 ? undefined : (a.revision.value ?? 0) + 1;
        const height = Math.floor(random() * 500);
        for (const layer of [a, b]) {
          if (bump) layer.revision.value = revision;
          layer.height.value = height;
        }
      } else if (roll < 0.32) query = { ...query, drawnOnly: true };
      else if (roll < 0.35) query = null;
      const gotA = a.methods.getDetectionSource(query);
      const gotB = b.ask(query);
      const where = `run ${run} step ${step}`;
      assert.equal(gotA === null, gotB === null, where);
      sourceA ??= gotA;
      sourceB ??= gotB;
      if (sourceA && sourceB) assertSameWalk(a, b, sourceA, sourceB, where);
    }
  }
});

test('a cap changed alone grows the columns once and lists only what the walk did not', () => {
  const layer = firmsLayer(3000);
  const source = layer.methods.getDetectionSource({ ...QUERY, maxCount: 40 });
  let grows = 0;
  const growSlots = source._growSlots;
  source._growSlots = function (size) {
    grows++;
    return growSlots.call(this, size);
  };
  let made = 0;
  const slotFor = source.slotFor;
  source.slotFor = function (id) {
    made++;
    return slotFor.call(this, id);
  };
  layer.methods.getDetectionSource({ ...QUERY, maxCount: 3000 });
  assert.equal(source.count, 3000);
  assert.equal(grows, 1, 'every column grown once');
  assert.equal(made, 2960, 'only the fires past the first 40 listed');
  assert.equal(layer.counts.pinned.size, 3000);
  // Back to 40: the rest let go, their pins with them; nothing listed.
  made = 0;
  layer.methods.getDetectionSource({ ...QUERY, maxCount: 40 });
  assert.equal(source.count, 40);
  assert.equal(made, 0);
  assert.equal(layer.counts.pinned.size, 40);
  assert.equal(source.slots.size, 40);
  // The same cap again: nothing done, no anchor read.
  const reads = layer.counts.reads;
  layer.methods.getDetectionSource({ ...QUERY, maxCount: 40 });
  assert.equal(layer.counts.reads, reads);
  assert.equal(grows, 1);
});

test('an orbital trip keeps the walk unpinned, and coming back lists nothing anew', () => {
  const layer = firmsLayer(400);
  layer.layerState._selectedFire = layer.fires[350];
  const source = layer.methods.getDetectionSource(QUERY);
  const order = [...source.order.subarray(0, source.count)];
  const pinned = new Map(layer.counts.pinned);
  assert.equal(pinned.size, 300);
  let made = 0;
  const slotFor = source.slotFor;
  source.slotFor = function (id) {
    made++;
    return slotFor.call(this, id);
  };
  // Out: objects instead, every pin let go, detection's records dropped.
  source.records[order[0]] = { held: true };
  layer.setCameraHeight(20_000_000);
  assert.equal(layer.methods.getDetectionSource(QUERY), null);
  assert.equal(layer.methods.getDetectionSource(null), null);
  assert.equal(layer.counts.pinned.size, 0);
  assert.equal(source.records[order[0]], undefined);
  // The floor moves while out, with no revision to tell.
  layer.height.value = 640;
  // Back: the same slots and order, every point read again and pinned.
  layer.setCameraHeight(1_500_000);
  assert.equal(layer.methods.getDetectionSource(QUERY), source);
  assert.equal(made, 0, 'no fire listed anew');
  assert.deepEqual([...source.order.subarray(0, source.count)], order);
  assert.deepEqual(layer.counts.pinned, pinned);
  assert.deepEqual(
    rows(source),
    objects(layer.methods.getDetectableObjects(QUERY)),
  );
  // Out again, then back to other fires: those still among them keep
  // their slots, and the pins are theirs.
  layer.setCameraHeight(20_000_000);
  layer.methods.getDetectionSource(QUERY);
  layer.layerState._firesByFrp = layer.fires.slice(100);
  layer.layerState._selectedFire = null;
  layer.setCameraHeight(1_500_000);
  assert.deepEqual(
    rows(layer.methods.getDetectionSource(QUERY)),
    objects(layer.methods.getDetectableObjects(QUERY)),
  );
  assert.equal(layer.counts.pinned.size, 300);
  for (const n of layer.counts.pinned.values()) assert.equal(n, 1);
  layer.resetCaches();
  assert.equal(layer.counts.pinned.size, 0);
});

/** A day's records in the order a source gives them, `count` from `first`. */
const dayRecords = Array.from({ length: 12 }, (_, i) => ({
  lat: 10 + i * 0.01,
  lon: 20 + i * 0.01,
  frp: 5 + ((i * 37) % 150),
  acqDate: '2026-12-01',
  acqTime: '0800',
}));

test('a fire whose record comes again keeps its key, texts and anchor point, and lists as one made anew', () => {
  for (const [from, to] of [
    // The window moves on, back, not at all, past every fire, and to none.
    [3, 12],
    [0, 7],
    [2, 9],
    [9, 12],
    [0, 0],
  ]) {
    const carried = firmsLayer(0);
    const anew = firmsLayer(0);
    const byFrp = (fires) => [...fires].sort((a, b) => b.frp - a.frp);
    const first = dayRecords.slice(2, 9);
    const held = adaptFirmsRecords(first);
    for (const layer of [carried, anew])
      layer.layerState._firesByFrp = byFrp(
        layer === carried ? held : adaptFirmsRecords(first),
      );
    // One of them selected, then let go as the fires change.
    for (const layer of [carried, anew]) {
      layer.layerState._selectedFire = layer.layerState._firesByFrp[1];
      layer.methods.getDetectionSource(QUERY);
      layer.layerState._selectedFire = null;
    }
    const next = dayRecords.slice(from, to);
    const again = adaptFirmsRecords(next, { records: first, fires: held });
    const plain = adaptFirmsRecords(next);
    assert.equal(again.length, plain.length);
    again.forEach((fire, i) => {
      const before = held[first.indexOf(next[i])];
      assert.notEqual(fire, before);
      assert.equal(fire._detKey, before?._detKey);
      assert.equal(fire._anchorPoint, before?._anchorPoint);
      assert.equal(fire.index, i);
      assert.equal(fire.position, null);
      assert.equal(fire.contextEntity, null);
    });
    carried.layerState._firesByFrp = byFrp(again);
    anew.layerState._firesByFrp = byFrp(plain);
    // The ground read higher since: both stand on it.
    for (const layer of [carried, anew]) layer.height.value = 300;
    const source = carried.methods.getDetectionSource(QUERY);
    const expected = anew.methods.getDetectionSource(QUERY);
    assert.deepEqual(source && rows(source), expected && rows(expected));
    // Each listed fire's point pinned once, and no other.
    assert.equal(carried.counts.pinned.size, next.length);
    const points = new Set(again.map((fire) => fire._anchorPoint));
    for (const [point, n] of carried.counts.pinned) {
      assert.equal(n, 1);
      assert.ok(points.has(point));
    }
  }
});

test("where a record was skipped, or the records are others, no fire takes over another's", () => {
  const bad = { lat: 'x', lon: 1 };
  const records = [dayRecords[0], bad, dayRecords[1]];
  const fires = adaptFirmsRecords(records);
  fires.forEach((fire, i) => (fire._detKey = `held-${i}`));
  for (const next of [records, dayRecords.map((each) => ({ ...each }))])
    for (const fire of adaptFirmsRecords(next, { records, fires }))
      assert.equal(fire._detKey, undefined);
  const whole = [dayRecords[0], dayRecords[1], dayRecords[2]];
  const before = adaptFirmsRecords(whole);
  before.forEach((fire, i) => (fire._detKey = `held-${i}`));
  const skipped = adaptFirmsRecords([whole[0], bad, whole[1], whole[2]], {
    records: whole,
    fires: before,
  });
  assert.deepEqual(
    skipped.map((fire) => fire._detKey),
    ['held-0', 'held-1', 'held-2'],
  );
});

/** A refresh of `layer`: its fires as new objects, less the first `gone`, and `added` new ones. */
function refreshFires(layer, gone, added) {
  const { layerState } = layer;
  const kept = layerState._firesByFrp.slice(gone).map((fire) => ({
    lat: fire.lat,
    lon: fire.lon,
    frp: fire.frp,
    acqDate: '2026-12-01',
    acqTime: '0800',
  }));
  const fresh = Array.from({ length: added }, (_, i) => ({
    lat: -20 - i * 0.01,
    lon: 50 + i * 0.01,
    frp: 7 + ((i * 53) % 1400),
    acqDate: '2026-12-01',
    acqTime: '0900',
  }));
  const fires = adaptFirmsRecords([...kept, ...fresh]).sort(
    (a, b) => b.frp - a.frp,
  );
  layerState._allFires = fires;
  layerState._firesByFrp = fires;
  return fires;
}

const EVERY = { mode: 'DENSE', maxCount: 200_000, seed: 0 };

/** Ask until the refresh is listed; how many paints it took. */
function paintsToList(layer) {
  let paints = 1;
  while (layer.methods.getDetectionSource(EVERY).listing) {
    paints++;
    assert.ok(paints < 100, 'the refresh is listed in the end');
  }
  return paints;
}

test('a refresh of many fires is listed over several paints, the walk before read until then', () => {
  const layer = firmsLayer(7_500);
  layer.layerState._allFires = layer.fires;
  const before = rows(layer.methods.getDetectionSource(EVERY));
  refreshFires(layer, 300, 500);
  const source = layer.methods.getDetectionSource(EVERY);
  assert.equal(source.listing, true);
  assert.deepEqual(rows(source), before);
  assert.equal(paintsToList(layer), 2);
  assert.equal(source.listing, false);
  const whole = firmsLayer(1);
  whole.layerState._firesByFrp = layer.layerState._firesByFrp;
  assert.deepEqual(rows(source), rows(whole.methods.getDetectionSource(EVERY)));
  assert.equal(source.count, 7_700);
});

test('listed in parts, only the fires listed at the end stay pinned', () => {
  const layer = firmsLayer(7_500);
  layer.layerState._allFires = layer.fires;
  layer.methods.getDetectionSource(EVERY);
  refreshFires(layer, 300, 500);
  paintsToList(layer);
  assert.equal(layer.counts.pinned.size, 7_700);
  layer.resetCaches();
  assert.equal(layer.counts.pinned.size, 0);
});

test('a filter, a pick, a cap or another refresh met while listing in parts shows at once', () => {
  for (const change of ['filter', 'pick', 'cap', 'refresh']) {
    const layer = firmsLayer(7_500);
    const { layerState, methods } = layer;
    layerState._allFires = layer.fires;
    methods.getDetectionSource(EVERY);
    let fires = refreshFires(layer, 300, 500);
    assert.equal(methods.getDetectionSource(EVERY).listing, true);
    let query = EVERY;
    if (change === 'filter') {
      layerState._filter = { minFrp: 100 };
      fires = layerState._firesByFrp = fires.filter((f) => f.frp >= 100);
    } else if (change === 'pick') layerState._selectedFire = fires[40];
    else if (change === 'cap') query = { ...EVERY, maxCount: 7_000 };
    else fires = refreshFires(layer, 100, 0);
    const source = methods.getDetectionSource(query);
    assert.equal(source.listing, false, change);
    const count = change === 'cap' ? 7_000 : fires.length;
    assert.equal(source.count, count, change);
    assert.equal(layer.counts.pinned.size, count, change);
    assert.equal(source.slots.size, count, change);
  }
});

test('a filter changed alone is listed at once, as are few fires', () => {
  const layer = firmsLayer(7_500);
  const { layerState, methods } = layer;
  layerState._allFires = layer.fires;
  methods.getDetectionSource(EVERY);
  layerState._filter = { minFrp: 6 };
  layerState._firesByFrp = layer.fires.filter((f) => f.frp >= 6);
  assert.equal(
    methods.getDetectionSource(EVERY).count,
    layerState._firesByFrp.length,
  );
  const few = firmsLayer(200);
  few.layerState._allFires = few.fires;
  few.methods.getDetectionSource(EVERY);
  refreshFires(few, 10, 20);
  const source = few.methods.getDetectionSource(EVERY);
  assert.equal(source.listing, false);
  assert.equal(source.count, 210);
});

test('anchors that change while listing in parts are read for every fire', () => {
  const layer = firmsLayer(7_500);
  layer.layerState._allFires = layer.fires;
  layer.methods.getDetectionSource(EVERY);
  refreshFires(layer, 0, 500);
  layer.methods.getDetectionSource(EVERY);
  layer.height.value = 900;
  layer.revision.value++;
  paintsToList(layer);
  const whole = firmsLayer(1);
  whole.height.value = 900;
  whole.layerState._firesByFrp = layer.layerState._firesByFrp;
  assert.deepEqual(
    rows(layer.methods.getDetectionSource(EVERY)),
    rows(whole.methods.getDetectionSource(EVERY)),
  );
});

test('leaving for orbital heights while listing in parts lets go of what was listed', () => {
  const layer = firmsLayer(7_500);
  layer.layerState._allFires = layer.fires;
  const source = layer.methods.getDetectionSource(EVERY);
  refreshFires(layer, 300, 500);
  layer.methods.getDetectionSource(EVERY);
  layer.setCameraHeight(9_000_000);
  assert.equal(layer.methods.getDetectionSource(EVERY), null);
  assert.equal(layer.counts.pinned.size, 0);
  assert.equal(source.slots.size, 7_500);
  layer.setCameraHeight(1_500_000);
  assert.equal(layer.methods.getDetectionSource(EVERY).count, 7_700);
});

test('the fires before, come back while a refresh is listed in parts, are listed as they were', () => {
  const layer = firmsLayer(7_500);
  const { layerState, methods } = layer;
  layerState._allFires = layer.fires;
  const before = rows(methods.getDetectionSource(EVERY));
  // The same detections, some at another power.
  for (const fire of refreshFires(layer, 300, 500)) fire.frp += 1;
  assert.equal(methods.getDetectionSource(EVERY).listing, true);
  layerState._allFires = layer.fires;
  layerState._firesByFrp = layer.fires;
  const source = methods.getDetectionSource(EVERY);
  assert.equal(source.listing, false);
  assert.deepEqual(rows(source), before);
  assert.equal(source.slots.size, 7_500);
  assert.equal(layer.counts.pinned.size, 7_500);
});

test('paints that read the last walk list their part too, and only an ask with a query takes it', () => {
  const layer = firmsLayer(7_500);
  const { layerState, methods } = layer;
  layerState._allFires = layer.fires;
  const before = rows(methods.getDetectionSource(EVERY));
  refreshFires(layer, 300, 500);
  const source = methods.getDetectionSource(EVERY);
  for (let i = 0; i < 6; i++) {
    assert.equal(methods.getDetectionSource(null), source);
    assert.equal(source.listing, true);
    assert.deepEqual(rows(source), before);
  }
  assert.equal(methods.getDetectionSource(EVERY).listing, false);
  assert.equal(source.count, 7_700);
});

test('refresh after refresh of new fires keeps no string of the fires gone', () => {
  const layer = firmsLayer(7_500);
  const { layerState, methods } = layer;
  layerState._allFires = layer.fires;
  const source = methods.getDetectionSource(EVERY);
  let most = 0;
  for (let k = 0; k < 40; k++) {
    const fires = adaptFirmsRecords(
      Array.from({ length: 1_000 }, (_, i) => ({
        lat: -40 + k + i * 0.0009,
        lon: -100 + i * 0.01,
        frp: 5 + (i % 50),
        acqDate: '2026-12-01',
        acqTime: '0900',
      })),
    );
    layerState._allFires = layerState._firesByFrp = fires;
    methods.getDetectionSource(EVERY);
    assert.equal(source.count, fires.length);
    most = Math.max(most, source.strings.length);
  }
  assert.ok(most < 20_000, `at most ${most} strings kept`);
  assert.deepEqual(
    rows(source).map((row) => row.cardEntryId),
    layerState._firesByFrp.map((fire) => `fire:${fire._detKey}`),
  );
});

test('a jump in time is listed at once, whether before a refresh or while one is listed in parts', () => {
  try {
    for (const listing of [false, true]) {
      const layer = firmsLayer(7_500);
      layer.layerState._allFires = layer.fires;
      layer.methods.getDetectionSource(EVERY);
      refreshFires(layer, 300, 500);
      if (listing)
        assert.equal(layer.methods.getDetectionSource(EVERY).listing, true);
      worldClock.seek(Date.UTC(2026, 11, 1, listing ? 9 : 8));
      const source = layer.methods.getDetectionSource(EVERY);
      assert.equal(source.listing, false);
      assert.equal(source.count, 7_700);
    }
  } finally {
    worldClock.goLive();
  }
});

test('fires for a time before, far on or live are listed at once, the next hour in parts', () => {
  const hour = 3_600_000;
  const at = Date.UTC(2026, 11, 1, 8);
  for (const [next, inParts] of [
    [at, true],
    [at + hour, true],
    [at + 3 * hour, false],
    [at - hour, false],
    [null, false],
  ]) {
    const layer = firmsLayer(7_500);
    layer.layerState._allFires = layer.fires;
    layer.layerState._at = at;
    layer.methods.getDetectionSource(EVERY);
    refreshFires(layer, 300, 500);
    layer.layerState._at = next;
    assert.equal(
      layer.methods.getDetectionSource(EVERY).listing,
      inParts,
      String(next),
    );
  }
});

/** A layer of 7,500 fires with its 5,000th selected, listed; and its refresh, that fire selected again. */
function refreshedWithSelected(maxCount = EVERY.maxCount) {
  const layer = firmsLayer(7_500);
  const { layerState, methods } = layer;
  layerState._allFires = layer.fires;
  const picked = (layerState._selectedFire = layer.fires[5_000]);
  const query = { ...EVERY, maxCount };
  methods.getDetectionSource(query);
  const fires = refreshFires(layer, 300, 500);
  layerState._selectedFire = fires.find(
    (fire) => fire.lat === picked.lat && fire.lon === picked.lon,
  );
  assert.notEqual(layerState._selectedFire, picked);
  return { layer, fires, query };
}

/** `layer`'s rows are those of its fires and selected fire listed at once by another. */
function assertListedAsWhole(layer, query = EVERY) {
  const whole = firmsLayer(1);
  // Fires of its own: a fire keeps its pin and anchor point.
  const { _firesByFrp, _selectedFire } = layer.layerState;
  whole.layerState._firesByFrp = _firesByFrp.map((fire) => ({
    ...fire,
    _anchorPoint: undefined,
    _pinnedPoint: undefined,
  }));
  whole.layerState._selectedFire =
    whole.layerState._firesByFrp[_firesByFrp.indexOf(_selectedFire)] ?? null;
  const source = layer.methods.getDetectionSource(query);
  assert.equal(source.listing, false);
  assert.deepEqual(rows(source), rows(whole.methods.getDetectionSource(query)));
  assert.equal(layer.counts.pinned.size, source.count);
  assert.equal(source.slots.size, source.count);
}

test('with a fire selected, a refresh that has it again is listed in parts, it first and at once', () => {
  for (const maxCount of [EVERY.maxCount, 6_500]) {
    const { layer, query } = refreshedWithSelected(maxCount);
    const { layerState, methods } = layer;
    const source = methods.getDetectionSource(query);
    assert.equal(source.listing, true);
    // The walk before is read, its selected fire the one selected now.
    assert.equal(source.describe(source.order[0]), layerState._selectedFire);
    assert.equal(source.flags[source.order[0]], FLAG_SKIP_LABEL | FLAG_TRACKED);
    let paints = 1;
    while (methods.getDetectionSource(query).listing)
      assert.ok(++paints < 100, 'the refresh is listed in the end');
    assertListedAsWhole(layer, query);
    // A cap changed after goes on from this walk as from one made at once.
    assertListedAsWhole(layer, { ...EVERY, maxCount: 6_200 });
    assertListedAsWhole(layer, { ...EVERY, maxCount: 7_600 });
  }
});

test('another fire picked, or none, while a refresh is listed in parts shows at once', () => {
  for (const next of [40, null]) {
    const { layer, fires } = refreshedWithSelected();
    assert.equal(layer.methods.getDetectionSource(EVERY).listing, true);
    layer.methods.getDetectionSource(null);
    layer.layerState._selectedFire = next === null ? null : fires[next];
    assertListedAsWhole(layer);
  }
});

test('a refresh without the selected fire, or with another picked, is listed at once', () => {
  for (const next of [40, null]) {
    const { layer, fires } = refreshedWithSelected();
    layer.layerState._selectedFire = next === null ? null : fires[next];
    assertListedAsWhole(layer);
  }
});

const FEW = { ...EVERY, maxCount: 300 };
/** The few, every fire listed meanwhile. */
const AHEAD = { ...FEW, ahead: EVERY.maxCount };

/** The rows a layer made anew lists for `layer`'s fires and selection. */
function rowsAnew(layer, query) {
  const whole = firmsLayer(1);
  whole.height.value = layer.height.value;
  // Copies, with nothing a layer keeps on its fires: `layer`'s keep theirs.
  const copies = new Map();
  for (const fire of layer.layerState._firesByFrp) {
    const copy = { ...fire };
    for (const name of Object.keys(copy))
      if (/^_|osition/.test(name)) delete copy[name];
    copies.set(fire, copy);
  }
  whole.layerState._firesByFrp = [...copies.values()];
  whole.layerState._selectedFire =
    copies.get(layer.layerState._selectedFire) ?? null;
  return rows(whole.methods.getDetectionSource(query));
}

test('the many fires a bigger cap adds are listed over several paints, the walk before read until then', () => {
  const layer = firmsLayer(7_500);
  const source = layer.methods.getDetectionSource(FEW);
  const before = rows(source);
  let grows = 0;
  const growSlots = source._growSlots;
  source._growSlots = function (size) {
    grows++;
    return growSlots.call(this, size);
  };
  const reads = layer.counts.reads;
  for (const listed of [3_300, 6_300]) {
    assert.equal(layer.methods.getDetectionSource(EVERY), source);
    assert.equal(source.listing, true);
    assert.deepEqual(rows(source), before);
    assert.equal(source.slots.size, listed);
  }
  layer.methods.getDetectionSource(EVERY);
  assert.equal(source.listing, false);
  assert.equal(source.count, 7_500);
  assert.equal(grows, 1, 'every column grown once');
  assert.equal(
    layer.counts.reads - reads,
    7_200,
    'no fire listed before is read again',
  );
  assert.equal(layer.counts.pinned.size, 7_500);
  assert.deepEqual(rows(source), rowsAnew(layer, EVERY));
});

test('paints that read the last walk list on too, and only an ask with a query takes it', () => {
  const layer = firmsLayer(7_500);
  const source = layer.methods.getDetectionSource(FEW);
  const before = rows(source);
  layer.methods.getDetectionSource(EVERY);
  for (let i = 0; i < 5; i++) layer.methods.getDetectionSource(null);
  assert.equal(source.listing, true);
  assert.equal(source.slots.size, 7_500);
  assert.deepEqual(rows(source), before);
  layer.methods.getDetectionSource(EVERY);
  assert.equal(source.listing, false);
  assert.deepEqual(rows(source), rowsAnew(layer, EVERY));
});

test('the cap before, a pick or a refresh met while listing on shows at once', () => {
  for (const change of ['cap', 'reached', 'pick', 'refresh', 'both']) {
    const layer = firmsLayer(7_500);
    const { layerState, methods } = layer;
    layerState._allFires = layer.fires;
    const source = methods.getDetectionSource(FEW);
    methods.getDetectionSource(EVERY);
    let query = EVERY;
    if (change === 'cap') query = FEW;
    // The cap the walk has just reached.
    else if (change === 'reached') query = { ...EVERY, maxCount: 3_300 };
    else if (change === 'pick') layerState._selectedFire = layer.fires[7_000];
    else refreshFires(layer, 300, 500);
    // A refresh, asked for with the cap the walk has just reached.
    if (change === 'both') query = { ...EVERY, maxCount: 3_300 };
    methods.getDetectionSource(query);
    methods.getDetectionSource(null);
    assert.equal(source.listing, false, change);
    assert.deepEqual(rows(source), rowsAnew(layer, query), change);
    assert.equal(layer.counts.pinned.size, source.count, change);
    assert.equal(source.slots.size, source.count, change);
  }
});

test('whatever comes while listing on, the walk read is the one before or one made anew', () => {
  let state = 11;
  const random = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const layer = firmsLayer(7_000);
  const { layerState, methods } = layer;
  let listing = 0;
  let past = 0;
  let before = null;
  let query = FEW;
  for (let step = 0; step < 200; step++) {
    const roll = random();
    let asked = query;
    if (roll < 0.25)
      asked = query = [FEW, EVERY, AHEAD].filter((q) => q !== query)[
        Math.floor(random() * 2)
      ];
    else if (roll < 0.3)
      layerState._selectedFire =
        random() < 0.3 ? null : layer.fires[Math.floor(random() * 7_000)];
    else if (roll < 0.35)
      layerState._firesByFrp = layer.fires.filter(() => random() < 0.95);
    else if (roll < 0.45) {
      layer.height.value = Math.floor(random() * 500);
      layer.revision.value++;
      before = null;
    } else if (roll < 0.5)
      layer.setCameraHeight(random() < 0.5 ? 20_000_000 : 1_000_000);
    else if (roll < 0.52) asked = { ...query, drawnOnly: true };
    else if (roll < 0.65) asked = null;
    const source = methods.getDetectionSource(asked);
    if (source === null) {
      layer.setCameraHeight(1_000_000);
      before = null;
      continue;
    }
    if (source.listing) {
      listing++;
      if (before && asked) assert.deepEqual(rows(source), before);
    } else if (asked) {
      before = rows(source);
      assert.deepEqual(before, rowsAnew(layer, query), `step ${step}`);
      if (query === AHEAD) {
        if (source.slots.size > source.count) past++;
        assert.ok(layer.counts.pinned.size >= source.count, `step ${step}`);
        continue;
      }
      assert.equal(source.slots.size, source.count, `step ${step}`);
      assert.equal(layer.counts.pinned.size, source.count, `step ${step}`);
    }
  }
  assert.ok(past > 10, `${past} asks had more listed than asked for`);
  assert.ok(listing > 10, `${listing} asks met it listing`);
});

test('fires asked for ahead are listed past the order given, there when asked for and kept after', () => {
  const layer = firmsLayer(7_500);
  const { methods } = layer;
  const source = methods.getDetectionSource(AHEAD);
  const few = rows(source);
  assert.equal(source.slots.size, 300);
  for (const listed of [3_300, 6_300, 7_500, 7_500]) {
    methods.getDetectionSource(AHEAD);
    assert.equal(source.listing, false, 'nothing asked for is missing');
    assert.equal(source.slots.size, listed);
    assert.deepEqual(rows(source), few);
  }
  // Every fire: at once, none read again.
  const { reads } = layer.counts;
  methods.getDetectionSource(EVERY);
  assert.equal(source.listing, false);
  assert.equal(layer.counts.reads, reads);
  assert.deepEqual(rows(source), rowsAnew(layer, EVERY));
  // The few again: the rest stay listed.
  methods.getDetectionSource(AHEAD);
  assert.deepEqual(rows(source), few);
  assert.equal(source.slots.size, 7_500);
  // The ground moved: the few at once, the rest when they are asked for.
  layer.height.value = 900;
  layer.revision.value++;
  methods.getDetectionSource(AHEAD);
  assert.equal(layer.counts.reads - reads, 300);
  assert.deepEqual(rows(source), rowsAnew(layer, FEW));
  methods.getDetectionSource(EVERY);
  assert.deepEqual(rows(source), rowsAnew(layer, EVERY));
  // No longer asked for ahead: let go.
  methods.getDetectionSource(FEW);
  assert.equal(source.slots.size, 300);
  assert.equal(layer.counts.pinned.size, 300);
});

test('every fire asked for while they are listed ahead waits only for the rest', () => {
  const layer = firmsLayer(7_500);
  const { methods } = layer;
  const source = methods.getDetectionSource(AHEAD);
  const few = rows(source);
  methods.getDetectionSource(AHEAD);
  methods.getDetectionSource(EVERY);
  assert.equal(source.listing, true);
  assert.deepEqual(rows(source), few);
  methods.getDetectionSource(EVERY);
  assert.equal(source.listing, false);
  assert.deepEqual(rows(source), rowsAnew(layer, EVERY));
});

test('fires listed ahead come back from orbital heights, and a layer let go mid-way says it lists no more', () => {
  const layer = firmsLayer(7_500);
  const { methods, counts } = layer;
  const source = methods.getDetectionSource(AHEAD);
  for (let i = 0; i < 4; i++) methods.getDetectionSource(AHEAD);
  layer.setCameraHeight(9_000_000);
  assert.equal(methods.getDetectionSource(AHEAD), null);
  assert.equal(counts.pinned.size, 0);
  layer.setCameraHeight(1_500_000);
  methods.getDetectionSource(AHEAD);
  assert.equal(counts.pinned.size, 300, 'only those shown are read again');
  methods.getDetectionSource(EVERY);
  assert.equal(counts.pinned.size, 7_500);
  assert.deepEqual(rows(source), rowsAnew(layer, EVERY));

  methods.getDetectionSource(FEW);
  methods.getDetectionSource(EVERY);
  for (let i = 0; i < 4; i++) methods.getDetectionSource(null);
  assert.equal(source.listing, true);
  layer.resetCaches();
  assert.equal(source.listing, false);
  assert.equal(counts.pinned.size, 0);
  assert.equal(source.slots.size, 0);
});

test('few fires are listed ahead too, and a refresh that comes meanwhile keeps to what is asked for', () => {
  const few = firmsLayer(900);
  const source = few.methods.getDetectionSource(AHEAD);
  few.methods.getDetectionSource(AHEAD);
  assert.equal(source.slots.size, 900);
  assert.equal(source.count, 300);

  const layer = firmsLayer(7_500);
  layer.layerState._allFires = layer.fires;
  const many = layer.methods.getDetectionSource(AHEAD);
  for (let i = 0; i < 4; i++) layer.methods.getDetectionSource(AHEAD);
  refreshFires(layer, 300, 500);
  layer.methods.getDetectionSource(AHEAD);
  assert.equal(many.listing, true);
  assert.equal(many.count, 300);
  for (let i = 0; i < 10 && many.listing; i++)
    layer.methods.getDetectionSource(AHEAD);
  assert.equal(many.listing, false);
  assert.deepEqual(rows(many), rowsAnew(layer, FEW));
  // Every fire asked for while another refresh is listed, the ground moved.
  refreshFires(layer, 100, 50);
  layer.methods.getDetectionSource(AHEAD);
  layer.height.value = 900;
  layer.revision.value++;
  layer.methods.getDetectionSource(EVERY);
  paintsToList(layer);
  assert.deepEqual(rows(many), rowsAnew(layer, EVERY));
  assert.equal(many.slots.size, many.count);
  assert.equal(layer.counts.pinned.size, many.count);
});
