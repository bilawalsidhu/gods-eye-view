/**
 * Two layers registered under one id, both on, are each judged by their own
 * module: detection letting go of layers switched off or replaced
 * (`_dropOffLayers`, run here by a registration that changes nothing) keeps
 * the second's rows, and paints what it paints with no such call.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runScene } from '../testSupport/detectionGolden.mjs';
import { fromDegreesInto } from '../geo/ellipsoid.js';
import { Vec3 } from '../geo/vector.js';
import { DetectionSource } from './detectionSource.js';

/**
 * A layer module `id` giving `count` aircraft from longitude `lon` as its
 * source (a layer's own columns: objects two layers of one id hand would
 * share the id's packed columns).
 */
function twin(id, prefix, lon, count = 15) {
  const source = new DetectionSource();
  const order = [];
  for (let i = 0; i < count; i++) {
    const slot = source.slotFor(`${prefix}${i}`);
    source.setPoint(
      slot,
      fromDegreesInto(
        lon + (i % 5) * 0.2,
        48.2 + Math.floor(i / 5) * 0.2,
        9_000,
        new Vec3(),
      ),
    );
    source.setType(slot, 'AIR');
    source.setLabel(slot, `${prefix.toUpperCase()}${i}`);
    order.push(slot);
  }
  source.setOrder(order, order.length);
  return {
    id,
    getDetectableObjects: () => [],
    getDetectionSource() {
      source.beginFrame();
      return source;
    },
  };
}

const FRAMES = 30;
const CALL_AT = 8;

/** One run; `call` registers no change at CALL_AT, between paints. */
async function run(call) {
  const { frames } = await runScene(`detectionTwinLayers:${call}`, {
    scene: {
      camera: { lon: 7, lat: 48.5, height: 900_000 },
      posed: true,
      density: 100,
      mode: 'DENSE',
      frames: FRAMES,
      dtMs: 50,
      build: () => [],
      step(f, world) {
        if (call && f === CALL_AT)
          world.core.detection.registerDetectionLayers(new Map());
      },
    },
    variant: {
      afterInit({ core, viewer }) {
        const { detection } = core;
        // Both as the page hands its layers to detection at start.
        detection.initDetection(
          viewer,
          [twin('twin', 'a', 6.2), twin('twin', 'b', 7.4)],
          () => {},
        );
        detection.setDetectionTuning({ densityPct: 100 });
        detection.setMode('DENSE');
      },
    },
  });
  return frames;
}

test("two layers on under one id: letting go of layers switched off keeps the second's rows, and nothing drawn changes", async () => {
  const quiet = await run(false);
  const called = await run(true);
  assert.ok(
    quiet.some((f) => (f.diagnostics?.contactCount ?? 0) === 30),
    'both layers seen',
  );
  for (let f = 0; f < FRAMES; f++) {
    assert.equal(
      called[f].diagnostics?.contactCount,
      quiet[f].diagnostics?.contactCount,
      `frame ${f}: contacts`,
    );
    assert.deepEqual(called[f].draw, quiet[f].draw, `frame ${f}: paint`);
  }
});
