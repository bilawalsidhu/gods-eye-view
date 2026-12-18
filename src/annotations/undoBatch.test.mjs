// src/annotations/undoBatch.test.mjs — Clear (Shift+Escape) and Undo change
// every mark at once inside one renderer batch: the board is projected and
// published once, not once per mark, and what the view is handed is the same
// board, frame for frame, as adding and removing the marks one at a time.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createPinia } from 'pinia';
import { useScreenAnnotationsStore } from '../ui/stores/screenAnnotations.js';
import { createAnnotationEngine } from './annotationEngine.js';
import { createScreenAnnotationRenderer } from './screenAnnotationRenderer.js';
import { createHybridAnnotationRenderer } from './hybridAnnotationRenderer.js';
import { bindFakeCesiumScene } from '../testSupport/fakeCesiumScene.mjs';
import { rendererOf } from '../render/rendererOf.js';

const COUNT = 48;
const lonOf = (i) => i * 0.001;

/**
 * Frames, timers and projection under the test's hand: requestAnimationFrame
 * and window.setTimeout queue their callbacks, and `throwAt` makes the
 * projection of one mark's spot fail as a lost WebGL context does.
 */
function stage(t) {
  const frames = [];
  const timeouts = [];
  const projectStub = { throwAt: null, calls: 0 };
  const originalProject = Cesium.SceneTransforms.worldToWindowCoordinates;
  Cesium.SceneTransforms.worldToWindowCoordinates = (_scene, world) => {
    projectStub.calls += 1;
    if (projectStub.throwAt) {
      const spot = Cesium.Cartographic.fromCartesian(world);
      if (
        Math.abs(Cesium.Math.toDegrees(spot.longitude) - projectStub.throwAt) <
        1e-7
      )
        throw new Error('context lost');
    }
    return { x: 240, y: 180 };
  };
  // One instant throughout: fades read the clock, and two boards compared
  // must read the same one.
  t.mock.method(performance, 'now', () => 50_000);
  t.mock.method(Date, 'now', () => 1_700_000_000_000);
  const originalRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => frames.push(fn);
  const originalTimeout = window.setTimeout;
  window.setTimeout = (fn, ms) => timeouts.push({ fn, ms });
  t.after(() => {
    Cesium.SceneTransforms.worldToWindowCoordinates = originalProject;
    globalThis.requestAnimationFrame = originalRaf;
    window.setTimeout = originalTimeout;
  });
  const runFrames = () => {
    for (const fn of frames.splice(0)) fn(0);
  };
  const runTimeouts = () => {
    for (const { fn } of timeouts.splice(0)) fn();
  };
  return { frames, timeouts, projectStub, runFrames, runTimeouts };
}

/** An engine over a screen renderer; `batched: false` hides its batch(). */
function board({ batched = true, hybrid = false } = {}) {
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
  const counts = { samples: 0, publishes: 0, renders: 0, changes: 0 };
  const scene = {
    camera,
    canvas: { clientWidth: 800, clientHeight: 600, width: 800, height: 600 },
    sampleHeightSupported: true,
    sampleHeight: () => {
      counts.samples += 1;
      return 12;
    },
    postRender: { addEventListener() {}, removeEventListener() {} },
  };
  const viewer = { scene, camera, canvas: scene.canvas, trackedEntity: null };
  bindFakeCesiumScene(viewer);
  const frame = rendererOf(viewer).frame;
  const requestRender = frame.requestRender;
  frame.requestRender = (reason) => {
    counts.renders += 1;
    return requestRender?.call(frame, reason);
  };

  const store = useScreenAnnotationsStore(createPinia());
  const publish = store.publish.bind(store);
  store.publish = (next) => {
    counts.publishes += 1;
    return publish(next);
  };
  const options = { store, activeTrackedReadoutId: () => null };
  const made = hybrid
    ? createHybridAnnotationRenderer(viewer, { screen: options })
    : createScreenAnnotationRenderer(viewer, options);
  const renderer = batched
    ? made
    : {
        add: made.add,
        update: made.update,
        remove: made.remove,
        sync: made.sync,
        destroy: made.destroy,
      };
  const engine = createAnnotationEngine({
    viewer,
    renderer,
    resolveTarget: async ({ target }) => {
      const i = Number(String(target).split('-')[1] || 0);
      return {
        lon: lonOf(i),
        lat: lonOf(i),
        height: 0,
        source: 'test',
        label: `Mark ${i}`,
      };
    },
  });
  engine.onChange(() => {
    counts.changes += 1;
  });
  return { engine, store, counts };
}

/** The board as the view gets it, with mark keys read as their order. */
function shown(store) {
  const current = store.board;
  if (!current) return null;
  const keys = current.marks.map((mark) => mark.key).sort((a, b) => a - b);
  const { owner: _owner, ...rest } = current;
  return JSON.parse(
    JSON.stringify({
      ...rest,
      marks: current.marks.map((mark) => ({
        ...mark,
        key: keys.indexOf(mark.key),
      })),
    }),
  );
}

async function placeMarks(engine) {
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
}

test('Clear and Undo publish the board once and sample heights within one pass budget', async (t) => {
  const { runFrames, frames, timeouts } = stage(t);
  const { engine, counts } = board();
  t.after(() => engine.destroy());
  await placeMarks(engine);
  runFrames();

  counts.publishes = 0;
  counts.changes = 0;
  engine.clear();
  assert.equal(engine.list().length, 0);
  assert.equal(engine.undoCount(), COUNT);
  assert.equal(counts.publishes, 1, 'one board for every mark cleared');
  assert.equal(counts.changes, 1, 'the change is reported once');
  assert.equal(timeouts.length, 1, 'one timer takes the faded marks off');

  counts.publishes = 0;
  counts.samples = 0;
  counts.changes = 0;
  assert.equal(engine.undoClear(), true);
  assert.equal(engine.list().length, COUNT);
  assert.equal(counts.publishes, 1, 'one board for every mark restored');
  assert.ok(counts.samples <= 32, `heights sampled: ${counts.samples}`);
  // The engine's own tick, and one frame that starts every draw-on (one per
  // mark before).
  assert.ok(frames.length <= 2, `frames asked for: ${frames.length}`);
  assert.equal(counts.changes, 1, 'the change is reported once');
});

test('the batched board matches the one-mark-at-a-time board at every step', async (t) => {
  const { runFrames, runTimeouts } = stage(t);
  const batched = board();
  const single = board({ batched: false });
  t.after(() => {
    batched.engine.destroy();
    single.engine.destroy();
  });
  await placeMarks(batched.engine);
  await placeMarks(single.engine);
  runFrames();
  assert.deepEqual(shown(batched.store), shown(single.store));

  // Clear: every mark fades out where it was, then leaves the board.
  batched.engine.clear();
  single.engine.clear();
  assert.deepEqual(shown(batched.store), shown(single.store), 'fading');
  runTimeouts();
  assert.deepEqual(shown(batched.store), shown(single.store), 'gone');

  // Undo: the marks come back, then draw on in the next frame.
  batched.engine.undoClear();
  single.engine.undoClear();
  assert.deepEqual(shown(batched.store), shown(single.store), 'restored');
  runFrames();
  assert.deepEqual(shown(batched.store), shown(single.store), 'drawn on');
  assert.equal(shown(batched.store).marks.length, COUNT);

  // A clear that keeps some marks: only the others fade.
  const keep = (anno) => Number(anno.label?.split(' ')[1]) % 3 === 0;
  batched.engine.clear({ keep });
  single.engine.clear({ keep });
  assert.deepEqual(shown(batched.store), shown(single.store), 'kept some');
  runTimeouts();
  assert.deepEqual(
    shown(batched.store),
    shown(single.store),
    'kept some, gone',
  );
});

test('a mark Undo cannot project is rolled back alone, and the change is still reported', async (t) => {
  const { runFrames, projectStub } = stage(t);
  const batched = board();
  const single = board({ batched: false });
  t.after(() => {
    batched.engine.destroy();
    single.engine.destroy();
  });
  await placeMarks(batched.engine);
  await placeMarks(single.engine);
  runFrames();
  batched.engine.clear();
  single.engine.clear();

  projectStub.throwAt = lonOf(7);
  batched.counts.changes = 0;
  const restoredBatched = batched.engine.undoClear();
  const restoredSingle = single.engine.undoClear();
  projectStub.throwAt = null;

  assert.equal(restoredBatched, restoredSingle);
  const ids = (engine) => engine.list().map((anno) => anno.label);
  assert.deepEqual(ids(batched.engine), ids(single.engine));
  assert.equal(batched.engine.list().length, COUNT - 1, 'only mark 7 is gone');
  assert.ok(!ids(batched.engine).includes('Mark 7'));
  assert.equal(batched.counts.changes, 1, 'the change is reported');
  assert.deepEqual(shown(batched.store), shown(single.store));
  runFrames();
  assert.deepEqual(shown(batched.store), shown(single.store), 'drawn on');
});

test('Undo counts only the person’s marks against the live-mark limit', async (t) => {
  const { runFrames } = stage(t);
  const { engine } = board();
  t.after(() => engine.destroy());
  await placeMarks(engine);
  runFrames();
  engine.clear();
  // 100 marks a workflow owns stay out of the person's count (and keep the
  // undo), so every one of the person's marks comes back.
  await engine.annotate(
    Array.from({ length: 100 }, (_, i) => ({
      type: 'highlight',
      target: `mark-${1000 + i}`,
      label: `Owned ${i}`,
      persistent: true,
    })),
    { origin: 'draw', persistent: true, owner: 'workflow' },
  );
  assert.equal(engine.undoCount(), COUNT);
  assert.equal(engine.undoClear(), true);
  assert.equal(
    engine.list().filter((anno) => anno.label.startsWith('Mark ')).length,
    COUNT,
  );
});

test('the hybrid renderer batches its screen marks the same way', async (t) => {
  const { runFrames } = stage(t);
  const { engine, counts } = board({ hybrid: true });
  t.after(() => engine.destroy());
  await placeMarks(engine);
  runFrames();
  counts.publishes = 0;
  engine.clear();
  assert.equal(counts.publishes, 1);
  counts.publishes = 0;
  assert.equal(engine.undoClear(), true);
  assert.equal(engine.list().length, COUNT);
  assert.equal(counts.publishes, 1);
});

test('callout cards sized together share one projection, then ask for a frame', async (t) => {
  const { runFrames, projectStub } = stage(t);
  const { engine, store, counts } = board();
  t.after(() => engine.destroy());
  await placeMarks(engine);
  runFrames();
  const controls = store.controls;
  const owner = store.board.owner;
  // The view hands back every card's text element in one render.
  const text = () => {
    const element = document.createElementNS(
      'http://www.w3.org/2000/svg',
      'text',
    );
    element.getComputedTextLength = () => 40;
    element.getBBox = () => ({ x: 0, y: 0, width: 40, height: 12 });
    return element;
  };
  projectStub.calls = 0;
  counts.renders = 0;
  for (const mark of store.board.marks)
    controls.attach(owner, mark.key, 'text', text());
  assert.equal(
    projectStub.calls,
    0,
    'nothing is projected while the view attaches',
  );
  await Promise.resolve();
  assert.ok(projectStub.calls > 0, 'projected once the cards are in');
  assert.ok(
    projectStub.calls <= COUNT * 4,
    `one pass: ${projectStub.calls} projections`,
  );
  assert.equal(counts.renders, 1, 'and a frame is asked for');
});
