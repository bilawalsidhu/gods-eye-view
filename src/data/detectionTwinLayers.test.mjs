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

/**
 * A layer module `id` handing `count` aircraft from longitude `lon` as
 * objects, switched by `record.enabled`.
 */
function packedTwin(id, prefix, lon, record = null, count = 15) {
  const objects = Array.from({ length: count }, (_, i) => ({
    sourceId: `${prefix}${i}`,
    id: `${prefix.toUpperCase()}${i}`,
    type: 'AIR',
    position: fromDegreesInto(
      lon + (i % 5) * 0.2,
      48.2 + Math.floor(i / 5) * 0.2,
      9_000,
      new Vec3(),
    ),
  }));
  return {
    id,
    ...(record ? { _record: record } : {}),
    getDetectableObjects: () => objects,
  };
}

test('two layers handing objects under one id: the first switched off, the second is still drawn, whole, and nothing fails', async () => {
  const record = { enabled: true };
  let seen = null;
  const { frames } = await runScene('detectionTwinLayers:packed', {
    scene: {
      camera: { lon: 7, lat: 48.5, height: 900_000 },
      posed: true,
      density: 100,
      mode: 'DENSE',
      frames: FRAMES,
      dtMs: 50,
      build: () => [],
      step(f, world) {
        if (f !== CALL_AT) return;
        seen = world.core.detection.getDetectionDiagnostics()?.contactCount;
        record.enabled = false;
        // Let go of between paints by a registration that changes nothing,
        // so the next paints read the last collection again.
        world.core.detection.registerDetectionLayers(new Map());
      },
    },
    variant: {
      afterInit({ core, viewer }) {
        const { detection } = core;
        detection.initDetection(
          viewer,
          [packedTwin('twin', 'a', 6.2, record), packedTwin('twin', 'b', 7.4)],
          () => {},
        );
        detection.setDetectionTuning({ densityPct: 100 });
        detection.setMode('DENSE');
      },
    },
  });
  assert.equal(seen, 30, 'both seen while on');
  // Painted on (the paint right after reads the last collection again, and
  // counts by it), the second whole.
  for (let f = CALL_AT + 1; f < FRAMES; f++)
    assert.equal(frames[f].diagnostics?.contactCount, 15, `frame ${f}`);
});

/**
 * One run of two layers: `twin('twin', ...)`'s source and another's, the
 * first switched off at CALL_AT; `sameId` puts both under one id.
 */
async function runAir(sameId) {
  const record = { enabled: true };
  const first = { ...twin('twin', 'a', 6.2), _record: record };
  const second = twin(sameId ? 'twin' : 'other', 'b', 7.4);
  const { frames } = await runScene(`detectionTwinLayers:air:${sameId}`, {
    scene: {
      camera: { lon: 7, lat: 48.5, height: 900_000 },
      posed: true,
      density: 100,
      mode: 'DENSE',
      frames: FRAMES,
      dtMs: 50,
      probeLane: true,
      build: () => [],
      step(f, world) {
        if (f !== CALL_AT) return;
        record.enabled = false;
        world.core.detection.markDetectionSourcesChanged('twin');
      },
    },
    variant: {
      afterInit({ core, viewer }) {
        const { detection } = core;
        detection.initDetection(viewer, [first, second], () => {});
        detection.setDetectionTuning({ densityPct: 100 });
        detection.setMode('DENSE');
      },
    },
  });
  return frames;
}

test("two layers under one id, the first switched off: the second's aircraft still keep the live contacts' places, as under an id of its own", async () => {
  const own = await runAir(false);
  const shared = await runAir(true);
  // The places live aircraft hold (the paint lanes' live-contact test).
  const live = (f) => f.overlay.probe.live;
  assert.ok(
    own.slice(CALL_AT).some((f) => live(f).includes('1')),
    "the second's aircraft hold places",
  );
  for (let f = CALL_AT; f < FRAMES; f++)
    assert.equal(live(shared[f]), live(own[f]), `frame ${f}`);
});

test('a module registered under another id leaves its first: it is under one id only, collected once, and nothing fails', async () => {
  const first = packedTwin('a', 'a', 6.2);
  const second = packedTwin('b', 'b', 7.4);
  let seen = null;
  const { frames } = await runScene('detectionTwinLayers:moved', {
    scene: {
      camera: { lon: 7, lat: 48.5, height: 900_000 },
      posed: true,
      density: 100,
      mode: 'DENSE',
      frames: FRAMES,
      dtMs: 50,
      build: () => [],
      step(f, world) {
        if (f !== CALL_AT) return;
        seen = world.core.detection.getDetectionDiagnostics()?.contactCount;
        // The second module registered in the first's place.
        world.core.detection.registerDetectionLayers([
          { id: 'a', module: second },
        ]);
      },
    },
    variant: {
      afterInit({ core }) {
        core.detection.registerDetectionLayers([
          { id: 'a', module: first },
          { id: 'b', module: second },
        ]);
      },
    },
  });
  assert.equal(seen, 30, 'both seen');
  // Painted on: the second's 15 aircraft, once each.
  for (let f = CALL_AT + 1; f < FRAMES; f++)
    assert.equal(frames[f].diagnostics?.contactCount, 15, `frame ${f}`);
});

/**
 * One run of a layer switched off and on again between two paints, its
 * record flipped; `told` tells detection as a data manager's listener does
 * (`markDetectionSourcesChanged`), else a registration that changes nothing
 * lets go of what detection kept of it in between.
 */
async function runToggled(told) {
  const record = { enabled: true };
  const layer = { ...twin('twin', 'a', 6.6, 20), _record: record };
  const { frames } = await runScene(`detectionTwinLayers:toggled:${told}`, {
    scene: {
      camera: { lon: 7, lat: 48.5, height: 900_000 },
      posed: true,
      density: 100,
      mode: 'DENSE',
      frames: FRAMES,
      dtMs: 50,
      build: () => [],
      step(f, world) {
        if (f !== CALL_AT) return;
        const { detection } = world.core;
        record.enabled = false;
        if (told) detection.markDetectionSourcesChanged('twin');
        else detection.registerDetectionLayers(new Map());
        record.enabled = true;
        if (told) detection.markDetectionSourcesChanged('twin');
      },
    },
    variant: {
      afterInit({ core, viewer }) {
        const { detection } = core;
        detection.initDetection(viewer, [layer], () => {});
        detection.setDetectionTuning({ densityPct: 100 });
        detection.setMode('DENSE');
      },
    },
  });
  return frames;
}

test('a layer switched off and on again between paints paints the same however detection let go of it', async () => {
  const told = await runToggled(true);
  const quiet = await runToggled(false);
  for (let f = 0; f < FRAMES; f++)
    assert.deepEqual(quiet[f].draw, told[f].draw, `frame ${f}: paint`);
});

test('a module registered under one id, then another, then as itself is registered once', async () => {
  const module = packedTwin('a', 'a', 6.6);
  const counts = [];
  const ids = [];
  await runScene('detectionTwinLayers:movedBack', {
    scene: {
      camera: { lon: 7, lat: 48.5, height: 900_000 },
      posed: true,
      density: 100,
      mode: 'DENSE',
      frames: FRAMES,
      dtMs: 50,
      build: () => [],
      step(f, world) {
        if (f !== CALL_AT) return;
        // Registered as itself (under its own id, `a`).
        world.core.detection.registerDetectionLayers([module]);
      },
    },
    variant: {
      afterInit({ core, viewer }) {
        const { detection } = core;
        // Handed at start under its own id, then by the manager under `b`.
        detection.initDetection(viewer, [module], () => {});
        detection.setDetectionTuning({ densityPct: 100 });
        detection.setMode('DENSE');
        detection.registerDetectionLayers(
          new Map([['b', { module, enabled: true }]]),
        );
      },
      afterFrame({ core }) {
        const diagnostics = core.detection.getDetectionDiagnostics();
        counts.push(diagnostics?.contactCount);
        // The ids it is collected under.
        ids.push(Object.keys(diagnostics?.demandByLayer ?? {}).join(','));
      },
    },
  });
  assert.equal(counts[CALL_AT - 1], 15, 'seen');
  assert.equal(ids[CALL_AT - 1], 'b', 'under b');
  for (let f = CALL_AT + 1; f < FRAMES; f++) {
    assert.equal(counts[f], 15, `frame ${f}: seen once`);
    assert.equal(ids[f], 'a', `frame ${f}: under a, its own id`);
  }
});
