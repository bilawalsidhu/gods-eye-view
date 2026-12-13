// src/annotations/undoBatch.test.mjs — Shift+Escape (clear) and Undo batch
// renderer mutations into a single board projection/publish pass and keep
// terrain height sampling budgeted (HAL-1941 P1-2).
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createPinia } from 'pinia';
import { useScreenAnnotationsStore } from '../ui/stores/screenAnnotations.js';
import { createAnnotationEngine } from './annotationEngine.js';
import { createScreenAnnotationRenderer } from './screenAnnotationRenderer.js';
import { bindFakeCesiumScene } from '../testSupport/fakeCesiumScene.mjs';

test('clear() and undoClear() batch N marks into O(1) board publishes and cap sampleHeight', async (t) => {
  const originalProject = Cesium.SceneTransforms.worldToWindowCoordinates;
  Cesium.SceneTransforms.worldToWindowCoordinates = () => ({ x: 240, y: 180 });
  const originalRaf = globalThis.requestAnimationFrame;
  const queuedRaf = [];
  globalThis.requestAnimationFrame = (fn) => {
    queuedRaf.push(fn);
    return queuedRaf.length;
  };
  t.after(() => {
    Cesium.SceneTransforms.worldToWindowCoordinates = originalProject;
    globalThis.requestAnimationFrame = originalRaf;
  });

  const positionWC = Cesium.Cartesian3.fromDegrees(0, 0, 1000);
  const directionWC = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.negate(positionWC, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const camera = {
    positionWC,
    directionWC,
    positionCartographic: { height: 500 },
  };
  let sampleCalls = 0;
  const scene = {
    camera,
    canvas: { clientWidth: 800, clientHeight: 600, width: 800, height: 600 },
    sampleHeightSupported: true,
    sampleHeight: () => {
      sampleCalls += 1;
      return 12;
    },
    postRender: { addEventListener() {}, removeEventListener() {} },
  };
  const viewer = { scene, camera, canvas: scene.canvas, trackedEntity: null };
  bindFakeCesiumScene(viewer);

  const pinia = createPinia();
  const store = useScreenAnnotationsStore(pinia);
  let publishCalls = 0;
  const realPublish = store.publish.bind(store);
  store.publish = (board) => {
    publishCalls += 1;
    return realPublish(board);
  };

  const renderer = createScreenAnnotationRenderer(viewer, {
    store,
    activeTrackedReadoutId: () => null,
  });
  const engine = createAnnotationEngine({
    viewer,
    renderer,
    resolveTarget: async ({ target }) => {
      const idx = Number(String(target).split('-')[1] || 0);
      return {
        lon: idx * 0.001,
        lat: idx * 0.001,
        height: 0,
        source: 'test',
        label: `Mark ${idx}`,
      };
    },
  });
  t.after(() => engine.destroy());

  const COUNT = 48;
  await engine.annotate(
    Array.from({ length: COUNT }, (_, i) => ({
      type: 'highlight',
      target: `mark-${i}`,
      label: `Mark ${i}`,
      persistent: true,
    })),
    { origin: 'draw', persistent: true },
  );
  assert.equal(engine.list().length, COUNT);

  // Clear all 48 marks (Shift+Escape path): must publish in a single batched pass.
  publishCalls = 0;
  sampleCalls = 0;
  engine.clear();
  assert.equal(engine.undoCount(), COUNT);
  assert.equal(engine.list().length, 0);
  assert.ok(
    publishCalls <= 2,
    `clear() should batch board publishes (got ${publishCalls})`,
  );

  // Undo clear: restores all 48 marks in a single batched pass with height sampling
  // capped to HEIGHT_SAMPLE_BUDGET (32), never 48 or O(N²).
  publishCalls = 0;
  sampleCalls = 0;
  queuedRaf.length = 0;
  assert.ok(engine.undoClear(), 'undoClear() restores the snapshot');
  assert.equal(engine.list().length, COUNT);
  assert.ok(
    publishCalls <= 2,
    `undoClear() should batch board publishes (got ${publishCalls})`,
  );
  assert.ok(
    sampleCalls <= 32,
    `undoClear() must cap sampleHeight to HEIGHT_SAMPLE_BUDGET (got ${sampleCalls})`,
  );
  assert.ok(
    queuedRaf.length <= 1,
    `undoClear() coalesces enter animation frames (got ${queuedRaf.length})`,
  );
});
