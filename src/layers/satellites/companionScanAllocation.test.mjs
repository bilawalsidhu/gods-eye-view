/**
 * A station's scan for docked objects (`_scanCompanions`, stationModel.js)
 * goes through the catalog's ids by index and its own sets through
 * `forEach`: no iterator makes a result for each id, which the first scans
 * of a page (run before they are optimized) made for every satellite. What
 * it finds docked, and gives back, is as before. The allocation test runs
 * in a predictable V8 of its own (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { twoline2satrec } from 'satellite.js';
import { createStationModel } from './stationModel.js';
import { predictableTests } from '../../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../../testSupport/allocationSampler.mjs';

const LINE1 =
  '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927';
const ISS = twoline2satrec(
  LINE1,
  '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537',
);
// The station's elements, its mean anomaly moved on: hundreds of km away.
const AHEAD = twoline2satrec(
  LINE1,
  '2 25544  51.6416 247.4627 0006703 130.5360 327.0288 15.72125391563537',
);
const AT_MS = Date.UTC(2008, 8, 20, 12, 30, 0);
const STATION = 1;

/** A station model over a catalog of `ids`, its dots all near it. */
function stationOver(ids, { core = true } = {}) {
  const points = new Map();
  const catalog = new Map();
  const ranges = [];
  const state = {
    now: () => AT_MS,
    _enabled: true,
    _params: { showPoints: true },
    _points: points,
    _catalog: catalog,
    _coreIds: [],
    _trackedNorad: null,
    _dockedCompanions: new Set(),
    _viewer: {},
  };
  const place = (id, satrec, group = 'core') => {
    catalog.set(id, { satrec, group });
    points.set(id, { pos: { x: 6.7e6 + id, y: 0.5, z: 1000.5 } });
  };
  place(STATION, ISS);
  for (const [id, satrec, group] of ids) place(id, satrec, group);
  if (core) state._coreIds = [STATION, ...ids.map(([id]) => id)];
  const model = createStationModel(
    {
      key: 'test',
      label: 'TEST',
      norad: STATION,
      modelUrl: '/models/test.glb',
      scale: 1,
      minPx: 64,
      maxDistanceM: 1e6,
      orbitHideM: 5e4,
      cardClearM: 60,
      companionRadiusM: 5_000,
      companionCoarseM: 200_000,
      companionScanMs: 0,
      localAxes: ['x', 'y', 'z'],
      isModule: () => true,
      createArticulation: () => ({ update() {}, reset() {} }),
    },
    {
      state,
      parts: {
        rendering: {
          _pointPosition: (id) => points.get(id)?.pos ?? null,
          _setPointDisplayRange: (id, range) => ranges.push([id, range]),
          _setPointAlphaFactor() {},
        },
        controls: { _classVisible: () => true },
      },
      resolveAsset: (url) => url,
    },
  );
  return { model, state, points, ranges };
}

for (const core of [true, false])
  test(`objects on the station’s orbit are docked and the rest are not, and gone dots are forgotten (${core ? 'core ids' : 'every dot'})`, () => {
    const { model, state, points, ranges } = stationOver(
      [
        [2, ISS],
        [3, AHEAD],
        [4, ISS, 'dense'],
        [5, ISS],
      ],
      { core },
    );
    model._reconcileCompanions();
    const suppressed = (id) => model._suppressesCompanion(id);
    assert.deepEqual([2, 3, 4, 5].map(suppressed), [true, false, false, true]);
    assert.deepEqual(
      ranges.map(([id]) => id),
      [2, 5],
    );
    const revision = model._companionRevision();
    // A docked dot gone: given back, and the set changed once.
    points.delete(5);
    if (core) state._coreIds = [STATION, 2, 3, 4];
    model._reconcileCompanions();
    assert.equal(suppressed(5), false);
    assert.equal(suppressed(2), true);
    assert.equal(model._companionRevision(), revision + 1);
    assert.equal(model._trackedOnStation(), false);
  });

const allocationTest = predictableTests(
  import.meta.url,
  'companion scan: the allocation tests pass in a predictable V8',
);

allocationTest(
  'the first scans of a long catalog make no iterator result an id',
  async () => {
    const ids = [];
    for (let i = 0; i < 5_000; i++)
      ids.push([10 + i, i % 50 === 0 ? ISS : AHEAD]);
    const { model, points } = stationOver(ids);
    // Most dots far off, so the scan reads every id but propagates few.
    for (const [id] of ids) if (id % 50 !== 10) points.get(id).pos.x = -6.7e6;
    const { found } = await sampleAllocations(
      () => {
        for (let k = 0; k < 3; k++) model._reconcileCompanions();
      },
      { under: '_scanCompanions' },
    );
    const iterating = found.filter((entry) => /^(next|values):/.test(entry));
    assert.deepEqual(iterating, []);
  },
);
