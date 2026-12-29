import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cartographic, Math as CesiumMath } from 'cesium';
import { from, pausedRoute, to } from '../../testSupport/pausedRoute.mjs';
import { installFakeResizeObserver } from '../../testSupport/fakeResizeObserver.mjs';

test('a shown, paused route draws the craft after a position update', async (t) => {
  const { preview, widget } = await pausedRoute();
  t.after(() => preview.destroy());
  let firstFrame;
  widget.scene.postRender.addEventListener(() => {
    const craft = widget.entities.values.find((entity) => entity.billboard);
    firstFrame ??= Cartographic.fromCartesian(craft.position);
  });
  preview.update({ from, to, at: to });
  widget.tick();
  assert.ok(firstFrame, 'the paused preview drew the updated route');
  assert.ok(
    Math.abs(CesiumMath.toDegrees(firstFrame.latitude) - to.lat) < 1e-6,
  );
  assert.ok(
    Math.abs(CesiumMath.toDegrees(firstFrame.longitude) - to.lon) < 1e-6,
  );
});

test('a hidden paused route draws nothing on an update', async () => {
  const { preview, widget } = await pausedRoute();
  preview.setShown(false);
  const before = widget.renders;
  preview.update({ from, to, at: { lat: 50, lon: -40 } });
  for (let i = 0; i < 5; i++) widget.tick();
  assert.equal(widget.renders, before);
  preview.setShown(true);
  assert.equal(widget.renders, before + 1);
  preview.destroy();
});

test('a paused route opens at the current plane pose and only a playing route flies in', async (t) => {
  const { cesiumCardPreviews } = await import('./cardPreviews.js');
  const media = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: false });
  t.after(() => {
    globalThis.matchMedia = media;
  });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const open = async (active) => {
    const host = { tilesLoadedOnFirstFrame: true };
    const preview = cesiumCardPreviews.route(host, {
      from,
      to,
      at: { lat: 52, lon: -20 },
    });
    t.after(() => preview.destroy());
    const widget = host.widget;
    let plane;
    widget.entities.add = (entity) => {
      if (entity.billboard) plane = entity;
      return entity;
    };
    preview.setActive(active);
    await new Promise((resolve) => setImmediate(resolve));
    widget.tick();
    return { widget, plane, preview };
  };
  const still = await open(false);
  assert.equal(
    still.widget.useDefaultRenderLoop,
    false,
    'the first frame settled with imagery ready',
  );
  const playing = await open(true);
  const start = playing.plane.position;
  assert.notDeepEqual(start, still.plane.position);
  now += 500;
  playing.widget.tick();
  assert.notDeepEqual(playing.plane.position, start);
  assert.notDeepEqual(playing.plane.position, still.plane.position);
  playing.preview.setActive(false);
  playing.widget.tick();
  assert.deepEqual(playing.plane.position, still.plane.position);
  assert.equal(playing.widget.useDefaultRenderLoop, false);
});

test('route readiness follows the first frame with geometry', async () => {
  const { cesiumCardPreviews } = await import('./cardPreviews.js');
  const host = {};
  let frames = 0;
  const preview = cesiumCardPreviews.route(
    host,
    { from, to },
    { onReady: () => frames++ },
  );
  try {
    host.widget.tick();
    assert.equal(frames, 0, 'the plain globe is still waiting for the route');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(frames, 0);
    host.widget.tick();
    host.widget.tick();
    assert.equal(frames, 1);
  } finally {
    preview.destroy();
  }
});

test('model readiness waits for a rendered frame after the mesh is ready', async (t) => {
  const { Cartesian3, Event, Model } = await import('cesium');
  const { cesiumCardPreviews } = await import('./cardPreviews.js');
  const mesh = {
    readyEvent: new Event(),
    boundingSphere: { center: Cartesian3.ZERO, radius: 1 },
  };
  t.mock.method(Model, 'fromGltfAsync', async () => mesh);
  const host = {};
  let frames = 0;
  const preview = cesiumCardPreviews.model(
    host,
    { gltf: new Uint8Array() },
    { onReady: () => frames++ },
  );
  try {
    host.widget.scene.primitives = { add: (m) => m };
    await new Promise((resolve) => setImmediate(resolve));
    host.widget.tick();
    assert.equal(frames, 0);
    const render = t.mock.method(host.widget, 'render', () => {});
    mesh.readyEvent.raiseEvent();
    assert.equal(frames, 0, 'a ready mesh has not yet been drawn');
    render.mock.restore();
    host.widget.tick();
    assert.equal(frames, 1);
    host.widget.tick();
    assert.equal(frames, 1);
  } finally {
    preview.destroy();
  }
});

/** An active, shown route that has flown in and rests, with a resize hook. */
async function restingRoute(t) {
  const { cesiumCardPreviews } = await import('./cardPreviews.js');
  const media = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: false });
  const sizes = installFakeResizeObserver();
  t.after(() => {
    globalThis.matchMedia = media;
    sizes.restore();
  });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const host = { tilesLoadedOnFirstFrame: true };
  const preview = cesiumCardPreviews.route(host, {
    from,
    to,
    at: { lat: 52, lon: -20 },
  });
  t.after(() => preview.destroy());
  await new Promise((resolve) => setImmediate(resolve));
  const { widget } = host;
  widget.tick();
  assert.ok(widget.useDefaultRenderLoop, 'still flying in');
  now = 1700;
  for (let i = 0; i < 5 && widget.useDefaultRenderLoop; i++) widget.tick();
  assert.equal(widget.useDefaultRenderLoop, false, 'rests once flown in');
  return { host, preview, widget, sizes };
}

test('an active route rests after fly-in, drawing once per move or resize', async (t) => {
  const { host, preview, widget, sizes } = await restingRoute(t);
  const before = widget.renders;
  for (let i = 0; i < 600; i++) widget.tick();
  assert.equal(widget.renders, before);
  preview.update({ from, to, at: { lat: 50, lon: -40 } });
  assert.equal(widget.renders, before + 1, 'a move draws at once');
  assert.equal(widget.useDefaultRenderLoop, false);
  sizes.report(host, 320, 200);
  assert.equal(widget.renders, before + 2, 'a resize draws at once');
  widget.tick();
  assert.equal(widget.renders, before + 2);
  preview.destroy();
  assert.equal(sizes.watching(host).length, 0);
});

test('an active route keeps drawing while its lines build or images load', async (t) => {
  const { preview, widget } = await restingRoute(t);
  // A move rebuilds the two lines off the main thread; the clock holds
  // until they are swapped in.
  widget.clock.canAnimate = false;
  preview.update({ from, to, at: { lat: 50, lon: -40 } });
  assert.equal(widget.useDefaultRenderLoop, true);
  const drawing = widget.renders;
  for (let i = 0; i < 3; i++) widget.tick();
  assert.equal(widget.renders, drawing + 3);
  widget.clock.canAnimate = true;
  // A billboard image still on its way.
  const { clustering } = widget.dataSourceDisplay.defaultDataSource;
  clustering.ready = false;
  widget.tick();
  assert.equal(widget.useDefaultRenderLoop, true);
  clustering.ready = true;
  widget.tick();
  assert.equal(widget.useDefaultRenderLoop, false);
});

test('an active route keeps drawing while a frame asks for another', async (t) => {
  const { widget } = await restingRoute(t);
  let asks = 2;
  widget.scene.preRender.addEventListener(() => {
    if (asks-- > 0) widget.scene.requestRender();
  });
  widget.useDefaultRenderLoop = true;
  const before = widget.renders;
  for (let i = 0; i < 10; i++) widget.tick();
  assert.equal(widget.renders, before + 3);
  assert.equal(widget.useDefaultRenderLoop, false);
});

test('a hidden active route draws nothing, and draws at once when shown', async (t) => {
  const { host, preview, widget, sizes } = await restingRoute(t);
  preview.setShown(false);
  const before = widget.renders;
  preview.update({ from, to, at: { lat: 50, lon: -40 } });
  sizes.report(host, 320, 200);
  for (let i = 0; i < 5; i++) widget.tick();
  assert.equal(widget.renders, before);
  preview.setShown(true);
  assert.equal(widget.renders, before + 1);
});

test('a new route draws at once and flies in again before resting', async (t) => {
  const { preview, widget } = await restingRoute(t);
  const before = widget.renders;
  preview.update({ from: { ...from, code: undefined }, to, at: to });
  assert.equal(widget.renders, before + 1);
  assert.equal(widget.useDefaultRenderLoop, true, 'flying in');
});

test('a paused route draws nothing on a resize or while lines build, as before', async (t) => {
  const sizes = installFakeResizeObserver();
  t.after(() => sizes.restore());
  const { preview, widget } = await pausedRoute();
  t.after(() => preview.destroy());
  assert.equal(widget.useDefaultRenderLoop, false);
  widget.clock.canAnimate = false;
  const before = widget.renders;
  preview.update({ from, to, at: { lat: 50, lon: -40 } });
  assert.equal(widget.renders, before + 1);
  assert.equal(widget.useDefaultRenderLoop, false);
  sizes.report(sizes.observers[0].targets.values().next().value, 320, 200);
  for (let i = 0; i < 5; i++) widget.tick();
  assert.equal(widget.renders, before + 1);
});

/** A reduced-motion model preview over a mesh double, made ready. */
async function stillModel(t, mesh = {}, options = {}) {
  const { Cartesian3, Event, Model } = await import('cesium');
  const { cesiumCardPreviews } = await import('./cardPreviews.js');
  const animations = [];
  const made = {
    ready: true,
    readyEvent: new Event(),
    boundingSphere: { center: Cartesian3.ZERO, radius: 1 },
    activeAnimations: {
      get length() {
        return animations.length;
      },
      add(animation) {
        if (animation.name !== 'Rotor') throw new Error('no such animation');
        animations.push(animation);
      },
      removeAll() {
        animations.length = 0;
      },
    },
    ...mesh,
  };
  t.mock.method(Model, 'fromGltfAsync', async () => made);
  const media = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: true });
  const sizes = installFakeResizeObserver();
  t.after(() => {
    globalThis.matchMedia = media;
    sizes.restore();
  });
  const host = {};
  const preview = cesiumCardPreviews.model(host, {
    gltf: new Uint8Array(),
    ...options,
  });
  t.after(() => preview.destroy());
  const { widget } = host;
  widget.scene.primitives = { add: (m) => m };
  widget.scene.context = { colorBufferFloat: true };
  await new Promise((resolve) => setImmediate(resolve));
  made.readyEvent.raiseEvent();
  return { host, preview, widget, made, sizes };
}

test('a reduced-motion model rests after its first ready frame', async (t) => {
  const { host, preview, widget, sizes } = await stillModel(t);
  assert.equal(widget.renders, 1);
  for (let i = 0; i < 600; i++) widget.tick();
  assert.equal(widget.renders, 1);
  sizes.report(host, 320, 200);
  assert.equal(widget.renders, 2, 'a resize draws at once');
  preview.setActive(false);
  sizes.report(host, 300, 200);
  assert.equal(widget.renders, 2, 'a paused one does not');
  preview.setActive(true);
  assert.equal(widget.renders, 3, 'made active again, it draws at once');
  widget.tick();
  assert.equal(widget.renders, 3);
});

test('a reduced-motion model keeps playing its glTF animation', async (t) => {
  const { widget } = await stillModel(t, {}, { animation: 'Rotor' });
  for (let i = 0; i < 10; i++) widget.tick();
  assert.equal(widget.renders, 11, 'the rotors turn every frame');
  assert.equal(widget.useDefaultRenderLoop, true);
});

test('a reduced-motion model without its animation rests', async (t) => {
  const { widget } = await stillModel(t, {}, { animation: 'Missing' });
  widget.tick();
  assert.equal(widget.renders, 1);
});

test('a reduced-motion model keeps drawing while its lighting builds', async (t) => {
  const lighting = {
    enabled: true,
    shouldUpdate: true,
    _radianceMapDirty: true,
    _radianceMapComputeCommands: new Array(6),
    _convolutionComputeCommands: new Array(36),
  };
  const { widget } = await stillModel(t, { environmentMapManager: lighting });
  for (let i = 0; i < 3; i++) widget.tick();
  assert.equal(widget.renders, 4);
  lighting._radianceMapDirty = false;
  lighting._sphericalHarmonicCoefficientsDirty = true;
  widget.tick();
  assert.equal(widget.useDefaultRenderLoop, true);
  lighting._sphericalHarmonicCoefficientsDirty = false;
  widget.tick();
  assert.equal(widget.useDefaultRenderLoop, false);
  const rested = widget.renders;
  widget.tick();
  assert.equal(widget.renders, rested);
});

test('a reduced-motion model keeps drawing while textures stream in', async (t) => {
  let streaming = 3;
  const { widget } = await stillModel(t, {});
  // A model loading textures asks for another frame after each one
  // (Model.js `processLoader`).
  widget.scene.preRender.addEventListener(() => {
    if (streaming-- > 0) widget.scene.requestRender();
  });
  widget.useDefaultRenderLoop = true;
  const before = widget.renders;
  for (let i = 0; i < 10; i++) widget.tick();
  assert.equal(widget.renders, before + 4);
  assert.equal(widget.useDefaultRenderLoop, false);
});

test('a model that turns again draws every frame', async (t) => {
  const { preview, widget } = await stillModel(t);
  // Motion allowed again by the time the card plays it.
  globalThis.matchMedia = () => ({ matches: false });
  preview.setActive(false);
  preview.setActive(true);
  assert.equal(widget.useDefaultRenderLoop, true);
  const before = widget.renders;
  for (let i = 0; i < 10; i++) widget.tick();
  assert.equal(widget.renders, before + 10);
});
