import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import {
  GLOBE_PRELOAD_IDLE_FRAMES,
  GLOBE_PRELOAD_SETTLED_FRAMES,
  GLOBE_PRELOAD_TIMEOUT_MS,
  preloadGlobeSurface,
} from './globePreload.js';

function fakeScene() {
  const renders = [];
  const scene = {
    globe: {
      show: true,
      tilesLoaded: true,
      translucency: {
        enabled: false,
        frontFaceAlpha: 1,
        backFaceAlpha: 1,
        frontFaceAlphaByDistance: undefined,
        backFaceAlphaByDistance: undefined,
      },
    },
    postRender: new Cesium.Event(),
    requestRender: () => renders.push('frame'),
  };
  /** One drawn frame, the surface loading or loaded. */
  const frame = (loaded) => {
    scene.globe.tilesLoaded = loaded;
    scene.postRender.raiseEvent(scene);
  };
  return { scene, renders, frame };
}

/** Whether `promise` has settled by now. */
async function settled(promise) {
  let done = false;
  promise.then(() => {
    done = true;
  });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  return done;
}

const transparent = (scene) =>
  scene.globe.translucency.enabled === true &&
  scene.globe.translucency.frontFaceAlpha === 0 &&
  scene.globe.translucency.backFaceAlpha === 0;

test('the globe is drawn transparent while it loads, and gets its own translucency back', async () => {
  const { scene, frame } = fakeScene();
  const byDistance = { near: 1, nearValue: 0.5, far: 2, farValue: 1 };
  Object.assign(scene.globe.translucency, {
    enabled: true,
    frontFaceAlpha: 0.75,
    backFaceAlpha: 0.5,
    frontFaceAlphaByDistance: byDistance,
  });
  const preload = preloadGlobeSurface(scene);
  assert.equal(transparent(scene), true);
  assert.equal(
    scene.globe.translucency.frontFaceAlphaByDistance,
    undefined,
    'no distance fade lets the surface through',
  );
  frame(false);
  assert.equal(transparent(scene), true);
  preload.end();
  assert.deepEqual(scene.globe.translucency, {
    enabled: true,
    frontFaceAlpha: 0.75,
    backFaceAlpha: 0.5,
    frontFaceAlphaByDistance: byDistance,
    backFaceAlphaByDistance: undefined,
  });
  assert.equal(await settled(preload.ready), true, 'end() settles the wait');
  preload.end();
  assert.equal(scene.postRender.numberOfListeners, 0);
});

test('the surface is ready once it stays loaded after loading, never on one loaded frame between refinements', async () => {
  const { scene, frame, renders } = fakeScene();
  const preload = preloadGlobeSurface(scene);
  frame(false);
  frame(true);
  // A coarser level is in; the finer one is asked for on the next frame.
  frame(false);
  assert.equal(await settled(preload.ready), false);
  assert.ok(renders.length >= 3, 'each waiting frame asks for the next');
  for (let i = 1; i < GLOBE_PRELOAD_SETTLED_FRAMES; i++) frame(true);
  assert.equal(await settled(preload.ready), false);
  frame(true);
  assert.equal(await settled(preload.ready), true);
  preload.end();
});

test('a surface waiting on its terrain or imagery is not loaded, whatever the tiles say', async () => {
  const { scene, frame } = fakeScene();
  let busy = true;
  const preload = preloadGlobeSurface(scene, { busy: () => busy });
  // A hidden globe's tile queues are empty until its first frames.
  for (let i = 0; i < GLOBE_PRELOAD_IDLE_FRAMES + 2; i++) frame(true);
  assert.equal(await settled(preload.ready), false);
  busy = false;
  for (let i = 0; i < GLOBE_PRELOAD_SETTLED_FRAMES; i++) frame(true);
  assert.equal(await settled(preload.ready), true);
  preload.end();
});

test('a surface with nothing to load is ready after a run of loaded frames', async () => {
  const { scene, frame } = fakeScene();
  const preload = preloadGlobeSurface(scene);
  for (let i = 1; i < GLOBE_PRELOAD_IDLE_FRAMES; i++) frame(true);
  assert.equal(await settled(preload.ready), false);
  frame(true);
  assert.equal(await settled(preload.ready), true);
  preload.end();
});

test('a surface that never loads is waited for no longer than the timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { scene, frame } = fakeScene();
  const preload = preloadGlobeSurface(scene);
  frame(false);
  t.mock.timers.tick(GLOBE_PRELOAD_TIMEOUT_MS - 1);
  assert.equal(await settled(preload.ready), false);
  t.mock.timers.tick(1);
  assert.equal(await settled(preload.ready), true);
  assert.equal(transparent(scene), true, 'the caller ends it');
  preload.end();
  assert.equal(transparent(scene), false);
});

test('a scene that cannot draw its globe transparent, or tells no frames, preloads nothing', () => {
  const { scene } = fakeScene();
  assert.equal(preloadGlobeSurface(null), null);
  assert.equal(preloadGlobeSurface({}), null);
  assert.equal(
    preloadGlobeSurface({
      globe: { show: true },
      postRender: scene.postRender,
    }),
    null,
  );
  assert.equal(preloadGlobeSurface({ globe: scene.globe }), null);
  assert.equal(scene.globe.translucency.enabled, false, 'left as it was');
});
