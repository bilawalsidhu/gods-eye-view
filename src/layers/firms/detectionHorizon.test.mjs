/**
 * The fires far past the horizon are left out of what detection goes through
 * on each paint, and nothing painted changes for it: not where the camera
 * brings fires over the horizon between two collections either.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptFirmsRecords } from '../../data/firmsAdapt.js';
import {
  PARAM_HORIZON_CULLS,
  PARAM_HORIZON_LIFT_M,
} from '../../data/detectionSource.js';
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

/** A flight north at `height`, `degrees` of latitude a paint. */
async function fly({ height, degrees, pitch }, alter) {
  const { total, module } = firesLayer(height, alter);
  const { frames } = await runScene(`firesPastHorizon:${height}`, {
    scene: {
      camera: { lon: 6, lat: 40, height, pitch },
      posed: true,
      density: 100,
      mode: 'DENSE',
      frames: 60,
      dtMs: 16,
      build: () => [],
      step: (f, world) =>
        world.aim({ lon: 6, lat: 40 + f * degrees, height, pitch }),
    },
    variant: {
      afterInit({ core, viewer }) {
        core.detection.initDetection(viewer, [module], () => {});
        core.detection.setDetectionTuning({ densityPct: 100 });
        core.detection.setMode('DENSE');
      },
    },
  });
  return { frames, total };
}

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
