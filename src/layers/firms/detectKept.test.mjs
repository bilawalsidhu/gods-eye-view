import test from 'node:test';
import * as Cesium from 'cesium';
import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { createModel } from './model.js';
import { createQueries } from './queries.js';

/** Twelve fires by power, a counting anchor height and its revision. */
function fixture() {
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
    _standIn: null,
  };
  const floor = { revision: 0, height: 0, reads: 0 };
  const anchors = {
    fireAnchorHeight: () => {
      floor.reads++;
      return floor.height;
    },
    fireAnchorRevision: () => floor.revision,
  };
  const model = createModel({ layerState, services: { anchors } });
  const { methods, resetCaches } = createQueries({
    layerState,
    services: { anchors },
    components: {
      model,
      viewport: { cameraHeight: () => 800_000 },
      rendering: {
        visitDrawnGlows: (visit) => {
          if (fires[3]) visit(fires[3]);
        },
      },
    },
    config: { id: 'firms' },
  });
  return { fires, layerState, floor, methods, resetCaches };
}

/** What a list says of each fire: enough to tell one walk from another. */
const shape = (list) =>
  list.map((entry) => ({
    key: entry.sourceId,
    frp: entry.frp,
    skipLabel: entry.skipLabel,
    card: entry.cardEntryId,
    at: { ...entry.position },
  }));

test('the walk is kept while nothing it is made from changes, and is the same as one made again', () => {
  const f = fixture();
  const first = f.methods.getDetectableObjects({ maxCount: 8 });
  const made = shape(first);
  const reads = f.floor.reads;
  assert.ok(reads > 0);
  for (let i = 0; i < 3; i++) {
    const again = f.methods.getDetectableObjects({ maxCount: 8 });
    assert.equal(again, first);
    assert.deepEqual(shape(again), made);
  }
  // Each fire's floor read once a call, as a walk reads it, and no more.
  assert.equal(f.floor.reads, reads * 4, 'the floor read as a walk reads it');

  // Each change makes it again, as a walk would.
  f.floor.height = 40;
  f.floor.revision++;
  const lifted = shape(f.methods.getDetectableObjects({ maxCount: 8 }));
  assert.ok(f.floor.reads > reads);
  assert.ok(lifted.every((row, i) => row.at.z !== made[i].at.z));
  f.layerState._selectedFire = f.fires[10];
  const selected = shape(f.methods.getDetectableObjects({ maxCount: 8 }));
  assert.equal(selected[0].frp, 290);
  assert.equal(selected[0].skipLabel, true);
  assert.equal(selected.length, 8);
  assert.equal(f.methods.getDetectableObjects({ maxCount: 3 }).length, 3);
  f.layerState._firesByFrp = f.fires.slice(2);
  assert.equal(f.methods.getDetectableObjects({ maxCount: 3 })[1].frp, 298);
});

test('a drawn-only call refills the records, so the walk after it is made again', () => {
  const f = fixture();
  const first = shape(f.methods.getDetectableObjects({ maxCount: 6 }));
  assert.deepEqual(
    shape(f.methods.getDetectableObjects({ drawnOnly: true })).map(
      (r) => r.frp,
    ),
    [297],
  );
  assert.deepEqual(
    shape(f.methods.getDetectableObjects({ maxCount: 6 })),
    first,
  );
  // Switched off, nothing; on again, the walk is made again.
  f.layerState._enabled = false;
  assert.equal(f.methods.getDetectableObjects({ maxCount: 6 }).length, 0);
  f.layerState._enabled = true;
  assert.deepEqual(
    shape(f.methods.getDetectableObjects({ maxCount: 6 })),
    first,
  );
});

test('anchors that keep no revision make the walk every call', () => {
  const f = fixture();
  f.floor.revision = null;
  f.methods.getDetectableObjects({ maxCount: 4 });
  const reads = f.floor.reads;
  f.methods.getDetectableObjects({ maxCount: 4 });
  assert.ok(f.floor.reads > reads);
});

test('a view is not asked: the kept list is handed over whole', () => {
  const f = fixture();
  const all = f.methods.getDetectableObjects({ maxCount: 8 });
  const allShape = shape(all);
  let asked = 0;
  const view = {
    keeps: () => (asked++, false),
    keepsCandidate: () => (asked++, false),
  };
  assert.equal(f.methods.getDetectableObjects({ maxCount: 8, view }), all);
  assert.deepEqual(shape(all), allShape);
  assert.equal(asked, 0);
});

test('a kept walk reads its fires’ floor cells again, so the terrain cache lets the same cell go as a walk would', async () => {
  const { createTerrainHeights } =
    await import('../../services/terrainHeights.js');
  const { createGroundFloor } = await import('../../services/groundFloor.js');
  const { createFireAnchors } = await import('./anchors.js');
  // A cache of two cells: fire A's, and another a second reader keeps.
  const terrain = createTerrainHeights({
    maxCacheEntries: 2,
    source: {
      async getHeights(points) {
        return points.map((p) => ({ ellipsoid: 3_000 + p.lon * 1000 }));
      },
    },
  });
  const anchors = createFireAnchors(createGroundFloor({ terrain }));
  const fire = {
    index: 0,
    lat: 0,
    lon: 0.001,
    frp: 50,
    acqDate: '2026-12-12',
    acqTime: '1600',
  };
  const layerState = {
    _enabled: true,
    _firesByFrp: [fire],
    _selectedFire: null,
    _standIn: null,
  };
  const model = createModel({ layerState, services: { anchors } });
  const { methods } = createQueries({
    layerState,
    services: { anchors },
    components: {
      model,
      viewport: { cameraHeight: () => 800_000 },
      rendering: {},
    },
    config: { id: 'firms' },
  });
  await terrain.resolveEllipsoidalGround([{ lat: 0, lon: 0.001 }]);
  await terrain.resolveEllipsoidalGround([{ lat: 0, lon: 0.002 }]);
  const height = () =>
    Math.round(
      Cesium.Cartographic.fromCartesian(
        methods.getDetectableObjects({ maxCount: 10 })[0].position,
      ).height,
    );
  assert.equal(height(), 3_006, 'the walk: its floor and lift');
  // The other reader reads its cell, then the list is asked again with
  // nothing changed: kept, and its fire's cell read again after it.
  terrain.cachedEllipsoidalGround(0, 0.002);
  assert.equal(height(), 3_006);
  // A third cell comes in: the least recently read goes, the other one.
  await terrain.resolveEllipsoidalGround([{ lat: 0, lon: 0.003 }]);
  assert.equal(terrain.cachedEllipsoidalGround(0, 0.002), null);
  assert.equal(height(), 3_006, 'fire A keeps its floor');
});

/** A full collection, for proving what the list no longer keeps alive. */
function collectGarbage() {
  setFlagsFromString('--expose-gc');
  runInNewContext('gc')();
}

/**
 * Twelve fires the layer walks, held weakly: the layer's state lets them go
 * when `release` runs, so after it only the list could keep them.
 */
async function walkedThenReleased(release) {
  const f = fixture();
  const held = f.fires.map((fire) => new WeakRef(fire));
  // A walk, a kept call, and a drawn-only call between.
  f.methods.getDetectableObjects({ maxCount: 12 });
  f.methods.getDetectableObjects({ maxCount: 12 });
  f.methods.getDetectableObjects({ drawnOnly: true });
  f.methods.getDetectableObjects({ maxCount: 12 });
  release(f);
  f.fires.length = 0;
  await new Promise((resolve) => setImmediate(resolve));
  collectGarbage();
  return held.filter((ref) => ref.deref() !== undefined).length;
}

test('no fire is kept alive by the list once the layer is switched off, its caches reset or it is emptied', async () => {
  const off = await walkedThenReleased((f) => {
    f.layerState._enabled = false;
    f.layerState._firesByFrp = [];
    f.layerState._selectedFire = null;
    f.methods.getDetectableObjects({ maxCount: 12 });
  });
  assert.equal(off, 0, 'switched off');
  const reset = await walkedThenReleased((f) => {
    f.layerState._firesByFrp = [];
    f.resetCaches();
  });
  assert.equal(reset, 0, 'caches reset (releaseMemory)');
});
