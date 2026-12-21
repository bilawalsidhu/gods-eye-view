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
