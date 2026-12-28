/**
 * The fires far past the horizon are left out of what detection goes through
 * on each paint, and nothing painted changes for it: not where the camera
 * brings fires over the horizon between two collections either.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptFirmsRecords } from '../../data/firmsAdapt.js';
import {
  PARAM_HORIZON_COUNTS,
  PARAM_HORIZON_CULLS,
  PARAM_HORIZON_LIFT_M,
} from '../../data/detectionSource.js';
import { fromDegreesInto } from '../../geo/ellipsoid.js';
import { Vec3 } from '../../geo/vector.js';
import { runScene } from '../../testSupport/detectionGolden.mjs';
import { createModel } from './model.js';
import { createQueries } from './queries.js';

/** Fires all round the world, and a close field ahead of the camera. */
function worldFires() {
  const at = [];
  for (let lat = -60; lat <= 70; lat += 5)
    for (let lon = -180; lon < 180; lon += 5) at.push([lat, lon]);
  for (let i = 0; i < 900; i++)
    at.push([44 + (i % 60) * 0.25, 4 + Math.floor(i / 60) * 0.35]);
  return adaptFirmsRecords(
    at.map(([lat, lon], i) => ({
      lat,
      lon,
      frp: 5 + ((i * 37) % 1500),
      acqDate: '2026-12-01',
      acqTime: '0800',
    })),
  ).sort((a, b) => b.frp - a.frp);
}

/**
 * The FIRMS layer's own source as detection's one layer, asked without
 * `drawnOnly` (as a host that draws the fires itself asks). `alter` changes
 * the source each time it is handed over.
 */
function firesLayer(heightM, alter) {
  // Ground anchors that hold: every fire 100 m up.
  const anchors = {
    fireAnchorHeight: () => 100,
    fireAnchorPoint: (lat, lon) => ({ lat, lon }),
    fireAnchorHeightAt: (_point, out) => {
      out[0] = 100;
    },
    fireAnchorRevision: () => 1,
  };
  const layerState = {
    _enabled: true,
    _firesByFrp: worldFires(),
    _selectedFire: null,
    _fireByCardId: new Map(),
    _labelCandidates: [],
    _standIn: null,
    _viewer: { canvas: { clientWidth: 1600, clientHeight: 900 } },
  };
  const { methods } = createQueries({
    layerState,
    services: { anchors },
    components: {
      model: createModel({ layerState, services: { anchors } }),
      viewport: { cameraHeight: () => heightM },
      rendering: { scenePorts: () => ({}) },
    },
    config: {},
  });
  return {
    total: layerState._firesByFrp.length,
    module: {
      id: 'local-firms',
      getDetectableObjects: () => [],
      getDetectionSource(query) {
        const source = methods.getDetectionSource(
          query && { ...query, drawnOnly: false },
        );
        if (source) alter?.(source);
        return source;
      },
    },
  };
}

/**
 * `frames` paints from `camera(f)`, of the fires and `others` (layer
 * modules).
 */
async function paint({ height, frames: count, camera, others = [] }, alter) {
  const { total, module } = firesLayer(height, alter);
  const { frames } = await runScene(`firesPastHorizon:${height}`, {
    scene: {
      camera: camera(0),
      posed: true,
      density: 100,
      mode: 'DENSE',
      frames: count,
      dtMs: 16,
      build: () => [],
      step: (f, world) => world.aim(camera(f)),
    },
    variant: {
      afterInit({ core, viewer }) {
        core.detection.initDetection(viewer, [module, ...others], () => {});
        core.detection.setDetectionTuning({ densityPct: 100 });
        core.detection.setMode('DENSE');
      },
    },
  });
  return { frames, total };
}

/** A flight north at `height`, `degrees` of latitude a paint. */
const fly = ({ height, degrees, pitch }, alter) =>
  paint(
    {
      height,
      frames: 60,
      camera: (f) => ({ lon: 6, lat: 40 + f * degrees, height, pitch }),
    },
    alter,
  );

const everyFire = (source) => {
  source.params[PARAM_HORIZON_CULLS] = 0;
};
const painted = ({ draw, boxes, labels, releases }) => ({
  draw,
  boxes,
  labels,
  releases,
});
/** The first frame two flights paint differently, or -1. */
function firstDifference(a, b) {
  return a.findIndex((frame, i) => {
    try {
      assert.deepEqual(painted(frame), painted(b[i]));
      return false;
    } catch {
      return true;
    }
  });
}

const FLIGHTS = [
  { height: 3_500, degrees: 0.005, pitch: -0.1 },
  { height: 60_000, degrees: 0.05, pitch: -0.15 },
  { height: 600_000, degrees: 0.12, pitch: -0.45 },
];

for (const flight of FLIGHTS)
  test(`from ${flight.height} m, the fires past the horizon are left out and every paint is the same`, async () => {
    const all = await fly(flight, everyFire);
    const near = await fly(flight);
    const rows = (run) =>
      Math.max(...run.frames.map((f) => f.diagnostics?.observationCount ?? 0));
    assert.equal(
      rows(all),
      all.total,
      'without it, every fire is gone through',
    );
    assert.ok(
      rows(near) < all.total * 0.6,
      `${rows(near)} of ${all.total} fires gone through`,
    );
    assert.ok(
      all.frames.some((f) => f.boxes.length > 0 || f.draw.length > 4),
      'fires are drawn',
    );
    assert.equal(firstDifference(all.frames, near.frames), -1);
  });

test('a fire coming over the horizon between two collections is painted at once: leaving fires out at the horizon itself is caught', async () => {
  const flight = FLIGHTS[1];
  const all = await fly(flight, everyFire);
  const late = await fly(flight, (source) => {
    source.params[PARAM_HORIZON_CULLS] = 1;
    source.params[PARAM_HORIZON_LIFT_M] = 0;
  });
  assert.notEqual(firstDifference(all.frames, late.frames), -1);
});

test('a climb of 250 km in one paint brings no fire over the horizon late', async () => {
  // From where a climb that forces no collection moves the horizon most, at
  // each paint of a still camera's eight between two collections.
  let caught = 0;
  for (let at = 20; at < 28; at++) {
    const climb = {
      height: 167_000,
      frames: 32,
      camera: (f) => ({
        lon: 6,
        lat: 30,
        height: f < at ? 167_000 : 415_000,
        pitch: -0.3,
      }),
    };
    const all = await paint(climb, everyFire);
    const near = await paint(climb);
    assert.equal(firstDifference(all.frames, near.frames), -1, `at ${at}`);
    const small = await paint(climb, (source) => {
      source.params[PARAM_HORIZON_LIFT_M] = 10_000;
    });
    if (firstDifference(all.frames, small.frames) !== -1) caught++;
  }
  assert.ok(caught > 0, 'fires raised only 10 km are caught late');
});

test('with every fire past the horizon, the last other contact lost fades as with every fire collected', async () => {
  // Over the South Pacific, some 3,000 km from the nearest fire.
  const ocean = { lon: -140, lat: -88, height: 3_500, pitch: -0.9 };
  const lost = () => {
    let asked = 0;
    const position = fromDegreesInto(-140, -87.99, 300, new Vec3());
    const ship = {
      sourceId: 's1',
      id: 'SHIP',
      type: 'SEA',
      position,
      metric: '12 KT',
    };
    return {
      id: 'ships',
      getDetectableObjects: () => (++asked < 8 ? [ship] : []),
    };
  };
  const run = (alter) =>
    paint(
      { height: 3_500, frames: 70, camera: () => ocean, others: [lost()] },
      alter,
    );
  const all = await run(everyFire);
  const near = await run();
  assert.ok(
    near.frames.every((f) => (f.diagnostics?.observationCount ?? 0) <= 1),
    'no fire is collected',
  );
  assert.ok(
    all.frames.some((f) => f.labels.length > 0),
    'the ship is labelled',
  );
  assert.equal(firstDifference(all.frames, near.frames), -1);
  const uncounted = await run((source) => {
    source.params[PARAM_HORIZON_COUNTS] = 0;
  });
  assert.notEqual(firstDifference(all.frames, uncounted.frames), -1);
});
