/**
 * A station's scan for docked objects (`_scanCompanions`, stationModel.js)
 * passes over objects whose orbit's shell (orbitShell.js) stays further
 * from the station's than the docking radius and a margin: they can never
 * dock. What it finds is the same as without the shell test at every step,
 * over a realistic catalog over days and over orbits just beyond the
 * margin; GEO and GNSS are passed over a LEO station; the list is built
 * again when the elements change.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { propagate } from 'satellite.js';
import { createStationModel } from './stationModel.js';
import { orbitShellKm } from './orbitShell.js';
import {
  CISLUNAR_ID,
  ECCENTRIC_LEO_ID,
  FIXTURE_AT_MS,
  HEO_ID,
  ISS_DOCKED_IDS,
  ISS_FREE_FLYER_ID,
  ISS_ID,
  SHENZHOU_ID,
  TIANGONG_ID,
  issElements,
  orbitCatalogFixture,
  revsPerDay,
  satrecOf,
} from '../../testSupport/orbitCatalogFixture.mjs';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * A layer state over `catalog` ([id, satrec] pairs), every dot at the
 * station's: every object reaches the orbit-against-orbit check, so the
 * shell test alone decides what is passed over.
 */
function layerOver(catalog, station) {
  const state = {
    atMs: FIXTURE_AT_MS,
    now: () => state.atMs,
    _enabled: true,
    _params: { showPoints: true },
    _points: new Map(),
    _catalog: new Map(),
    _coreIds: [],
    _catalogRevision: 1,
    _trackedNorad: null,
    _dockedCompanions: new Set(),
    _viewer: {},
  };
  const at = { x: 6.7e6, y: 0, z: 0 };
  for (const [id, satrec] of catalog) {
    state._catalog.set(id, { satrec, group: 'core' });
    state._points.set(id, { pos: at });
    state._coreIds.push(id);
  }
  return { state, station };
}

/** A station model over `layer`, `spec` over the ISS's. */
function modelOver({ state, station }, spec = {}) {
  const ranges = [];
  const model = createStationModel(
    {
      key: 'test',
      label: 'TEST',
      norad: station,
      modelUrl: '/models/test.glb',
      scale: 1,
      minPx: 64,
      maxDistanceM: 1e6,
      orbitHideM: 5e4,
      cardClearM: 60,
      companionRadiusM: 5_000,
      companionCoarseM: 3_000_000,
      companionScanMs: 0,
      localAxes: ['x', 'y', 'z'],
      isModule: () => true,
      createArticulation: () => ({ update() {}, reset() {} }),
      ...spec,
    },
    {
      state,
      parts: {
        rendering: {
          _pointPosition: (id) => state._points.get(id)?.pos ?? null,
          _setPointDisplayRange: (id, range) => ranges.push([id, range]),
          _setPointAlphaFactor() {},
        },
        controls: { _classVisible: () => true },
      },
      resolveAsset: (url) => url,
    },
  );
  return { model, ranges };
}

/**
 * Scan with and without the shell test at each of `times` and require the
 * same docked objects, the same dots handed over and given back, in the
 * same order. Returns what was docked at some step and the share passed over.
 */
function sameAtEveryStep(layer, times, spec = {}) {
  const filtered = modelOver(layer, spec);
  const full = modelOver(layer, { ...spec, companionShellMarginKm: Infinity });
  const ids = layer.state._coreIds;
  const everDocked = new Set();
  let skips = 0;
  for (const atMs of times) {
    layer.state.atMs = atMs;
    filtered.model._reconcileCompanions();
    full.model._reconcileCompanions();
    skips += filtered.model._companionShellSkips();
    assert.equal(full.model._companionShellSkips(), 0);
    for (const id of ids) {
      const docked = full.model._suppressesCompanion(id);
      if (docked) everDocked.add(id);
      if (filtered.model._suppressesCompanion(id) !== docked)
        assert.fail(
          `${id} ${docked ? 'docked' : 'not docked'} without the shell test, ` +
            `not so with it, at ${new Date(atMs).toISOString()}`,
        );
    }
    assert.equal(
      filtered.model._companionRevision(),
      full.model._companionRevision(),
    );
  }
  assert.deepEqual(filtered.ranges, full.ranges);
  return { everDocked, skippedShare: skips / times.length / ids.length };
}

/** Times from `fromMs` to `toMs` every `stepMs`. */
function steps(fromMs, toMs, stepMs) {
  const out = [];
  for (let t = fromMs; t <= toMs; t += stepMs) out.push(t);
  return out;
}

const CATALOG = orbitCatalogFixture();

for (const [station, expected] of [
  [ISS_ID, [...ISS_DOCKED_IDS, ISS_FREE_FLYER_ID]],
  [TIANGONG_ID, [SHENZHOU_ID]],
])
  test(`station ${station}: the shell test changes nothing over three days of a ${CATALOG.length}-object catalog`, () => {
    const layer = layerOver(CATALOG, station);
    const { everDocked, skippedShare } = sameAtEveryStep(
      layer,
      steps(FIXTURE_AT_MS, FIXTURE_AT_MS + 3 * 24 * HOUR_MS, 6 * MINUTE_MS),
    );
    // The scan found what is there to find, and the test passed most over.
    assert.deepEqual([...everDocked].sort(), [...expected].sort());
    assert.ok(skippedShare > 0.5, `passed over ${skippedShare}`);
  });

test('the free flyer docks and undocks while the shell test stands', () => {
  const layer = layerOver(CATALOG, ISS_ID);
  const { model } = modelOver(layer);
  const docked = [];
  for (const atMs of steps(
    FIXTURE_AT_MS,
    FIXTURE_AT_MS + 3 * 24 * HOUR_MS,
    10 * MINUTE_MS,
  )) {
    layer.state.atMs = atMs;
    model._reconcileCompanions();
    docked.push(model._suppressesCompanion(ISS_FREE_FLYER_ID));
  }
  const first = docked.indexOf(true);
  assert.ok(first > 0, 'docks after the start');
  assert.ok(docked.indexOf(false, first) > first, 'and undocks');
});

/**
 * Orbits just beyond the margin. With a docking radius of 3,000 km, a
 * station in an equatorial orbit at 9,900 km and objects in polar orbits
 * about 3,000 km under it: the equatorial orbit sits a few km under its mean
 * radius and the polar ones a few km over theirs (SGP4's short-period J2
 * terms, which the shells leave to the margin), so the first two, whose
 * shells are about 1 and 3 km beyond the radius, come within it (by about 4
 * and 2 km, crossing under the station at its epoch); the others never do.
 * A test without a margin passes the first two over and misses them.
 */
test('orbits just beyond the radius: the shell test changes nothing', () => {
  const STATION_ID = 90;
  const near = [
    [91, { n: 15.15559238, argp: 90, ma: 270 }],
    [92, { n: 15.16218662, argp: 90, ma: 270 }],
    [93, { n: 15.15559238, argp: 0, ma: 0 }],
    [94, { n: 15.14241822, argp: 0, ma: 0 }],
    [95, { n: 15.15559238, argp: 90, ma: 90 }],
    [96, { n: 15.16218662, argp: 0, ma: 180 }],
  ];
  const catalog = [
    [
      STATION_ID,
      satrecOf(STATION_ID, {
        n: revsPerDay(9_900),
        e: 0.0001,
        i: 0.3,
        raan: 0,
        argp: 0,
        ma: 0,
        bstar: 0.0001,
        epochMs: FIXTURE_AT_MS,
      }),
    ],
    ...near.map(([id, elements]) => [
      id,
      satrecOf(id, {
        e: 0.0001,
        i: 90,
        raan: 0,
        bstar: 0.0001,
        epochMs: FIXTURE_AT_MS,
        ...elements,
      }),
    ]),
  ];
  const layer = layerOver(catalog, STATION_ID);
  const { everDocked } = sameAtEveryStep(
    layer,
    steps(FIXTURE_AT_MS - 6 * HOUR_MS, FIXTURE_AT_MS + 6 * HOUR_MS, 10_000),
    { companionRadiusM: 3_000_000, companionCoarseM: 1e8 },
  );
  assert.ok(everDocked.has(91) && everDocked.has(92), [...everDocked]);
});

test('a LEO station passes over GEO, GNSS and other LEO shells, never its own vehicles or orbits that cross it', () => {
  const layer = layerOver(CATALOG, ISS_ID);
  const { model } = modelOver(layer);
  model._reconcileCompanions();
  const skipped = (id) => model._companionShellSkipped(id);
  const shellOf = (id) => {
    const out = new Float64Array(2);
    return orbitShellKm(
      layer.state._catalog.get(id).satrec,
      FIXTURE_AT_MS,
      0,
      out,
    )
      ? out
      : null;
  };
  let geo = 0;
  let gnss = 0;
  let crossing = 0;
  let unbounded = 0;
  for (const [id] of CATALOG) {
    const shell = shellOf(id);
    // No shell (Molniya, GTO, cislunar: deep space and eccentric): never
    // passed over.
    if (!shell) {
      unbounded++;
      assert.equal(skipped(id), false, `no shell ${id}`);
      continue;
    }
    // Out at GEO, and GNSS out at 20,000 to 26,000 km.
    if (shell[0] > 40_000) {
      geo++;
      assert.equal(skipped(id), true, `GEO ${id}`);
    } else if (shell[0] > 25_000) {
      gnss++;
      assert.equal(skipped(id), true, `GNSS ${id}`);
    }
    // Orbits that pass through the station's altitude.
    if (shell[0] < 6_900 && shell[1] > 7_500) {
      crossing++;
      assert.equal(skipped(id), false, `crossing ${id}`);
    }
  }
  assert.ok(
    geo >= 100 && gnss >= 90 && unbounded >= 20 && crossing >= 1,
    JSON.stringify({ geo, gnss, unbounded, crossing }),
  );
  for (const id of [...ISS_DOCKED_IDS, ISS_FREE_FLYER_ID])
    assert.equal(skipped(id), false, `vehicle ${id}`);
  assert.equal(skipped(ISS_ID), false);
  assert.ok(model._companionShellSkips() > CATALOG.length / 2);
});

test('eccentric orbits that reach the station’s altitude are never passed over', () => {
  const layer = layerOver(CATALOG, ISS_ID);
  const { model } = modelOver(layer);
  model._reconcileCompanions();
  const stationShell = new Float64Array(2);
  orbitShellKm(
    layer.state._catalog.get(ISS_ID).satrec,
    FIXTURE_AT_MS,
    0,
    stationShell,
  );
  for (const id of [CISLUNAR_ID, HEO_ID, ECCENTRIC_LEO_ID]) {
    const satrec = layer.state._catalog.get(id).satrec;
    let lowest = Infinity;
    for (let t = 0; t <= 3 * 24 * HOUR_MS; t += 5 * MINUTE_MS) {
      const p = propagate(satrec, new Date(FIXTURE_AT_MS + t))?.position;
      if (p && typeof p !== 'boolean')
        lowest = Math.min(lowest, Math.hypot(p.x, p.y, p.z));
    }
    // It reaches within the docking radius and margin of the station's shell.
    assert.ok(lowest - stationShell[1] < 5 + 100, `${id}: ${lowest}`);
    assert.equal(model._companionShellSkipped(id), false, `${id}`);
  }
});

test('missing or odd elements are never passed over', () => {
  const out = new Float64Array(2);
  const iss = satrecOf(ISS_ID, issElements(FIXTURE_AT_MS));
  assert.equal(orbitShellKm(iss, FIXTURE_AT_MS, HOUR_MS, out), true);
  for (const odd of [
    null,
    undefined,
    { ...iss, ecco: 1 },
    { ...iss, ecco: -0.1 },
    { ...iss, ecco: Number.NaN },
    { ...iss, no: 0 },
    { ...iss, no: -0.01 },
    { ...iss, error: 1 },
    // J3 takes the eccentricity to 1.
    { ...iss, ecco: 0.9995 },
    // Deep space: too eccentric, or out beyond the GEO graveyard.
    { ...iss, method: 'd', ecco: 0.6 },
    { ...iss, method: 'd', no: 0.0005 },
  ])
    assert.equal(orbitShellKm(odd, FIXTURE_AT_MS, HOUR_MS, out), false);
  // Elements a fortnight from the scanned time give no shell either.
  assert.equal(
    orbitShellKm(iss, FIXTURE_AT_MS + 14 * 24 * HOUR_MS, HOUR_MS, out),
    false,
  );
});

test('the shell holds the propagated radius for the elements’ week', () => {
  const out = new Float64Array(2);
  for (const [id, satrec] of CATALOG) {
    if (!orbitShellKm(satrec, FIXTURE_AT_MS, 3 * 24 * HOUR_MS, out)) continue;
    for (let t = 0; t <= 3 * 24 * HOUR_MS; t += 37 * MINUTE_MS) {
      const p = propagate(satrec, new Date(FIXTURE_AT_MS + t))?.position;
      if (!p || typeof p === 'boolean') continue;
      const r = Math.hypot(p.x, p.y, p.z);
      // Within the shell but for the margin's short-period share.
      assert.ok(r > out[0] - 25 && r < out[1] + 25, `${id}: ${r} ${out}`);
    }
  }
});

test('changed elements build the list again', () => {
  const geo = satrecOf(80_001, {
    n: 1.0027,
    e: 0.0002,
    i: 0.1,
    raan: 0,
    argp: 0,
    ma: 0,
    epochMs: FIXTURE_AT_MS,
  });
  const iss = satrecOf(ISS_ID, issElements(FIXTURE_AT_MS));
  const layer = layerOver(
    [
      [ISS_ID, iss],
      [80_001, geo],
    ],
    ISS_ID,
  );
  const { model } = modelOver(layer);
  model._reconcileCompanions();
  assert.equal(model._companionShellSkipped(80_001), true);
  // The object's elements now put it at the station: a new catalog revision.
  layer.state._catalog.set(80_001, {
    satrec: satrecOf(80_001, { ...issElements(FIXTURE_AT_MS), ma: 0.01 }),
    group: 'core',
  });
  layer.state._catalogRevision++;
  model._reconcileCompanions();
  assert.equal(model._companionShellSkipped(80_001), false);
  assert.equal(model._suppressesCompanion(80_001), true);
  // Back out at GEO, and then the station's own elements change (a new
  // record, the revision as it was): built again each time.
  layer.state._catalog.set(80_001, { satrec: geo, group: 'core' });
  layer.state._catalogRevision++;
  model._reconcileCompanions();
  assert.equal(model._companionShellSkipped(80_001), true);
  assert.equal(model._suppressesCompanion(80_001), false);
  layer.state._catalog.set(ISS_ID, {
    satrec: satrecOf(ISS_ID, { ...issElements(FIXTURE_AT_MS), n: 1.003 }),
    group: 'core',
  });
  model._reconcileCompanions();
  assert.equal(model._companionShellSkipped(80_001), false);
});

test('an entry that gives its own shell is asked for it; only objects it does not pass over have their satrec read', () => {
  const reference = modelOver(layerOver(CATALOG, ISS_ID)).model;
  reference._reconcileCompanions();
  const layer = layerOver(CATALOG, ISS_ID);
  const read = new Set();
  let asked = 0;
  for (const [id, entry] of layer.state._catalog) {
    if (id === ISS_ID) continue;
    const satrec = entry.satrec;
    layer.state._catalog.set(id, {
      group: entry.group,
      get satrec() {
        read.add(id);
        return satrec;
      },
      orbitShellKm(atMs, horizonMs, out) {
        asked++;
        return orbitShellKm(satrec, atMs, horizonMs, out);
      },
    });
  }
  const { model } = modelOver(layer);
  model._reconcileCompanions();
  assert.equal(asked, CATALOG.length - 1);
  let skipped = 0;
  for (const [id] of CATALOG) {
    const passedOver = model._companionShellSkipped(id);
    assert.equal(passedOver, reference._companionShellSkipped(id), `${id}`);
    if (passedOver) {
      skipped++;
      assert.equal(read.has(id), false, `satrec of ${id} read`);
    }
  }
  assert.ok(skipped > CATALOG.length / 2, `skipped ${skipped}`);
  for (const id of ISS_DOCKED_IDS)
    assert.equal(
      model._suppressesCompanion(id),
      reference._suppressesCompanion(id),
    );
});
