import test from 'node:test';
import assert from 'node:assert/strict';
import { createModel } from './model.js';
import { createQueries } from './queries.js';
import { createCards } from './cards.js';
import { applySpotlight, clearSpotlight } from '../../data/spotlight.js';

test('FIRMS suppresses ambient fire text labels and cards above 3,000 km while keeping selected fire cards', () => {
  let heightM = 20_000_000;
  const fireA = { lat: 31.2, lon: 10.4, frp: 343, acqDate: '2026-12-01', acqTime: '0800' };
  const fireB = { lat: 32.1, lon: 14.8, frp: 315, acqDate: '2026-12-01', acqTime: '0800' };
  const layerState = {
    _enabled: true,
    _firesByFrp: [fireA, fireB],
    _selectedFire: null,
    _fireByCardId: new Map(),
    _labelCandidates: [
      { fire: fireA, position: { x: 1, y: 2, z: 3 } },
      { fire: fireB, position: { x: 4, y: 5, z: 6 } },
    ],
    _labelLodDistance: 20_000_000,
    _standIn: null,
    _viewer: { canvas: { clientWidth: 1280, clientHeight: 720 } },
  };
  const model = createModel({
    layerState,
    services: { anchors: { fireAnchorHeight: () => 0 } },
  });
  const viewport = { cameraHeight: () => heightM };
  const rendering = {
    scenePorts: () => ({
      query: {
        project: () => ({ x: 400, y: 300 }),
        isOccluded: () => false,
      },
    }),
  };
  let published = [];
  const overlayHost = {
    setEntries(_id, entries) {
      published = entries;
    },
  };

  const { methods } = createQueries({
    layerState,
    components: { model, viewport, rendering },
    config: { overlayHost },
  });
  const cards = createCards({
    layerState,
    components: { model, viewport, rendering },
    config: { overlayHost },
  });

  // Above 3,000 km (Globe): ambient fire brackets, text labels, and cards stay quiet.
  const orbitalObjs = methods.getDetectableObjects();
  assert.equal(orbitalObjs.length, 0);
  cards.rebuildAmbientLabels();
  assert.equal(published.length, 0);

  // Selected fire detail card and protected detectable still show at orbital scale.
  layerState._selectedFire = fireA;
  assert.equal(methods.getDetectableObjects().length, 1);
  cards.rebuildAmbientLabels();
  assert.equal(published.length, 1);

  // Descending into hysteresis band (3,000 km > 2,850 km exit) holds orbital quiet.
  layerState._selectedFire = null;
  heightM = 3_000_000;
  assert.equal(methods.getDetectableObjects().length, 0);

  // Below 2,850 km exit threshold (Continental/Regional): ambient fire labels return.
  heightM = 1_500_000;
  const regionalObjs = methods.getDetectableObjects();
  assert.equal(regionalObjs.length, 2);
  assert.equal(regionalObjs[0].skipLabel, false);
  assert.equal(regionalObjs[1].skipLabel, false);
});

test('FIRMS admits bounded Spotlight-matched fires during orbital quiet without admitting ambient or exclude-mode fires', (t) => {
  t.after(() => clearSpotlight());
  const fires = Array.from({ length: 40 }, (_, i) => ({
    index: i,
    lat: 35 + i * 0.1,
    lon: -120 + i * 0.1,
    frp: i < 30 ? 250 - i : 20,
    acqDate: '2026-12-06',
    acqTime: '1900',
  }));
  const layerState = {
    _enabled: true,
    _firesByFrp: fires,
    _selectedFire: null,
    _fireByCardId: new Map(),
    _labelCandidates: [],
    _labelLodDistance: 20_000_000,
    _standIn: null,
    _viewer: { canvas: { clientWidth: 1280, clientHeight: 720 } },
  };
  const model = createModel({
    layerState,
    services: { anchors: { fireAnchorHeight: () => 0 } },
  });
  const { methods } = createQueries({
    layerState,
    components: {
      model,
      viewport: { cameraHeight: () => 3_600_000 },
      rendering: {},
    },
    config: { id: 'local-firms' },
  });

  // Spotlight >100 MW: only matched fires surface during orbital quiet, capped at 24.
  applySpotlight({
    layers: ['local-firms'],
    mode: 'spotlight',
    filters: [{ field: 'frp', op: 'gt', value: 100 }],
    label: 'Fires >100 MW',
  });
  const highlighted = methods.getDetectableObjects();
  assert.equal(highlighted.length, 24);
  assert.equal(highlighted.every((entry) => entry.frp > 100 && entry.skipLabel === false), true);

  // Exclude mode must not flood orbital view with non-excluded fires.
  applySpotlight({
    layers: ['local-firms'],
    mode: 'exclude',
    filters: [{ field: 'frp', op: 'lt', value: 50 }],
    label: 'Fires <50 MW',
  });
  assert.equal(methods.getDetectableObjects().length, 0);
});

test('orbital FIRMS Spotlight applies the 24-fire cap after horizon culling and respects ageHours expiry', (t) => {
  t.after(() => clearSpotlight());
  const nowMs = Date.now();
  // 25 matching fires: strongest 24 on the far side (lon < 0), 25th visible (lon > 0).
  const fires = [];
  for (let i = 0; i < 25; i++) {
    const visible = i === 24;
    fires.push({
      id: `fire-${i}`,
      lat: 10,
      lon: visible ? 120 : -120,
      frp: 500 - i * 10,
      acqMs: nowMs - 30 * 60_000,
    });
  }
  const layerState = {
    _enabled: true,
    _firesByFrp: fires,
    _selectedFire: null,
    _orbitalQuiet: true,
    _ageReferenceMs: nowMs,
  };
  const model = createModel({
    layerState,
    services: { anchors: { fireAnchorHeight: () => 0 } },
  });
  // Occlude the 24 far-side fires (x < 0 for lon -120, lat 10 vs lon +120).
  const visiblePos = model.fireCullPosition(fires[24]);
  const { methods } = createQueries({
    layerState,
    components: {
      model,
      viewport: { cameraHeight: () => 3_600_000 },
      rendering: {
        scenePorts: () => ({
          query: {
            isOccluded: (pos) =>
              Math.abs(pos.x - visiblePos.x) > 1 ||
              Math.abs(pos.y - visiblePos.y) > 1 ||
              Math.abs(pos.z - visiblePos.z) > 1,
          },
        }),
      },
    },
    config: { id: 'local-firms' },
  });

  applySpotlight({
    layers: ['local-firms'],
    mode: 'spotlight',
    filters: [
      { field: 'frp', op: 'gt', value: 100 },
      { field: 'ageHours', op: 'lte', value: 1 },
    ],
    label: 'Fires >100 MW',
  });
  const firstPass = methods.getDetectableObjects();
  assert.equal(firstPass.length, 1);
  assert.equal(firstPass[0].lon, 120);
  assert.equal(firstPass[0].skipLabel, false);

  // Advance clock past the 1-hour ageHours threshold; cached matches must expire.
  const origNow = Date.now;
  Date.now = () => nowMs + 2 * 3_600_000;
  try {
    assert.equal(methods.getDetectableObjects().length, 0);
  } finally {
    Date.now = origNow;
  }
});

test('orbital FIRMS Spotlight skips near-side off-screen matches before applying the 24-fire cap', (t) => {
  t.after(() => clearSpotlight());
  const fires = [];
  for (let i = 0; i < 25; i++) {
    fires.push({
      id: `fire-vp-${i}`,
      lat: 20 + i * 0.2,
      lon: 10 + i * 0.2,
      frp: 500 - i * 10,
    });
  }
  const layerState = {
    _enabled: true,
    _viewer: { canvas: { clientWidth: 800, clientHeight: 600 } },
    _firesByFrp: fires,
    _selectedFire: null,
    _orbitalQuiet: true,
  };
  const model = createModel({
    layerState,
    services: { anchors: { fireAnchorHeight: () => 0 } },
  });
  const onScreenPos = model.firePosition(fires[24]);
  const { methods } = createQueries({
    layerState,
    components: {
      model,
      viewport: { cameraHeight: () => 3_600_000 },
      rendering: {
        scenePorts: () => ({
          query: {
            isOccluded: () => false,
            project: (pos) =>
              Math.abs(pos.x - onScreenPos.x) < 1 &&
              Math.abs(pos.y - onScreenPos.y) < 1 &&
              Math.abs(pos.z - onScreenPos.z) < 1
                ? { x: 400, y: 300 }
                : { x: -120, y: 300 },
          },
        }),
      },
    },
    config: { id: 'local-firms' },
  });

  applySpotlight({
    layers: ['local-firms'],
    mode: 'spotlight',
    filters: [{ field: 'frp', op: 'gt', value: 100 }],
    label: 'Fires >100 MW',
  });
  const admitted = methods.getDetectableObjects();
  assert.equal(admitted.length, 1);
  assert.equal(admitted[0].frp, fires[24].frp);
  assert.equal(admitted[0].skipLabel, false);
});

test('the detectable list is refilled in place: it shrinks and grows with each ask and keeps no stale fire', () => {
  const fires = Array.from({ length: 12 }, (_, i) => ({
    index: i,
    lat: 35 + i * 0.1,
    lon: -120 + i * 0.1,
    frp: 300 - i,
    acqDate: '2026-12-12',
    acqTime: '1600',
  }));
  const layerState = {
    _enabled: true,
    _firesByFrp: fires,
    _selectedFire: null,
    _fireByCardId: new Map(),
    _labelCandidates: [],
    _labelLodDistance: 20_000_000,
    _standIn: null,
  };
  const model = createModel({
    layerState,
    services: { anchors: { fireAnchorHeight: () => 0 } },
  });
  const { methods } = createQueries({
    layerState,
    components: {
      model,
      viewport: { cameraHeight: () => 800_000 },
      rendering: {},
    },
    config: { id: 'local-firms' },
  });
  const frps = (list) => list.map((entry) => entry.frp);
  const first = methods.getDetectableObjects({ maxCount: 10 });
  assert.deepEqual(
    frps(first),
    fires.slice(0, 10).map((f) => f.frp),
  );
  const sameArray = methods.getDetectableObjects({ maxCount: 3 });
  assert.equal(sameArray, first, 'the same list is handed back');
  assert.deepEqual(frps(sameArray), [300, 299, 298]);
  // The selected fire takes slot 0, the strongest follow without it.
  layerState._selectedFire = fires[7];
  const withSelected = methods.getDetectableObjects({ maxCount: 5 });
  assert.deepEqual(frps(withSelected), [293, 300, 299, 298, 297]);
  assert.equal(withSelected[0].skipLabel, true);
  assert.equal(withSelected[1].skipLabel, false);
  layerState._selectedFire = null;
  assert.deepEqual(
    frps(methods.getDetectableObjects()),
    fires.map((f) => f.frp),
    'all twelve after a short list',
  );
  layerState._enabled = false;
  assert.equal(methods.getDetectableObjects().length, 0);
});

test('the drawn-only detectable list holds exactly the glows drawn this time', () => {
  const fires = Array.from({ length: 6 }, (_, i) => ({
    index: i,
    lat: 35 + i * 0.1,
    lon: -120 + i * 0.1,
    frp: 200 - i,
    acqDate: '2026-12-12',
    acqTime: '1600',
  }));
  let drawn = fires;
  const layerState = {
    _enabled: true,
    _firesByFrp: fires,
    _selectedFire: null,
    _fireByCardId: new Map(),
    _labelCandidates: [],
    _labelLodDistance: 20_000_000,
    _standIn: null,
  };
  const model = createModel({
    layerState,
    services: { anchors: { fireAnchorHeight: () => 0 } },
  });
  const { methods } = createQueries({
    layerState,
    components: {
      model,
      viewport: { cameraHeight: () => 800_000 },
      rendering: {
        visitDrawnGlows(visit) {
          for (const fire of drawn) visit(fire, model.firePosition(fire), 4);
        },
      },
    },
    config: { id: 'local-firms' },
  });
  const ask = () =>
    methods.getDetectableObjects({ drawnOnly: true }).map((e) => e.frp);
  assert.deepEqual(ask(), [200, 199, 198, 197, 196, 195]);
  drawn = [fires[4], fires[1]];
  assert.deepEqual(ask(), [196, 199], 'no fire left over from the longer list');
  drawn = [];
  assert.deepEqual(ask(), []);
  // A visitor that throws part way: the kept list holds what it gave first.
  const kept = methods.getDetectableObjects({ drawnOnly: true });
  drawn = fires;
  ask();
  drawn = {
    *[Symbol.iterator]() {
      yield fires[2];
      throw new Error('glows gone');
    },
  };
  assert.throws(ask, /glows gone/);
  assert.deepEqual(
    kept.map((e) => e.frp),
    [198],
  );
});
