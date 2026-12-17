import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { failBuild } from './failedBuildFixture.mjs';
import { guardFailedBuilds, setAsideFailedBuilds } from './failedBuilds.js';
import { renderLoopFixture } from './renderLoopFixture.mjs';

// What a frame hands `Primitive.update` up to its failure checks.
const frameState = {
  mode: Cesium.SceneMode.SCENE3D,
  scene3DOnly: false,
  passes: { render: true, pick: false },
};

function polyline() {
  return new Cesium.Primitive({
    geometryInstances: new Cesium.GeometryInstance({
      id: 'line',
      geometry: new Cesium.PolylineGeometry({
        positions: Cesium.Cartesian3.fromDegreesArray([0, 0, 1, 1]),
      }),
    }),
    appearance: new Cesium.PolylineColorAppearance(),
  });
}

// A failed request, as a worker posts it back without its class.
const failRequestBuild = (primitive) =>
  failBuild(primitive, structuredClone(new Cesium.RequestErrorEvent()));

const collection = (...items) => {
  const made = new Cesium.PrimitiveCollection({ destroyPrimitives: false });
  for (const item of items) made.add(item);
  return made;
};

function startFailingBuild(t, shape, error) {
  t.mock.method(Cesium.TaskProcessor.prototype, 'scheduleTask', async () => {
    Cesium.TaskProcessor.taskCompletedEvent.raiseEvent(error);
    throw error;
  });
  // Let Cesium build the batch table, skipping its texture upload.
  t.mock.property(Cesium.ContextLimits, '_maximumVertexTextureImageUnits', 1);
  t.mock.property(Cesium.ContextLimits, '_maximumTextureSize', 16);
  t.mock.method(Cesium.BatchTable.prototype, 'update', () => {});
  const frame = {
    ...frameState,
    context: { createPickId: () => ({ color: Cesium.Color.WHITE }) },
    afterRender: [],
  };
  shape.update(frame);
  return frame;
}

test('a failed build stops throwing and has no bounds once set aside', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const error = structuredClone(new Cesium.RequestErrorEvent());
  const shape = polyline();
  const scene = { primitives: collection(shape) };
  const frame = startFailingBuild(t, shape, error);
  await new Promise(setImmediate);
  for (let i = 0; i < 2; i += 1)
    assert.throws(
      () => shape.update(frame),
      (thrown) => thrown === error,
    );

  assert.deepEqual(setAsideFailedBuilds(scene), [error]);
  assert.doesNotThrow(() => shape.update(frame));
  assert.doesNotThrow(() => shape.update(frame));
  assert.deepEqual(setAsideFailedBuilds(scene), [], 'set aside once');

  for (const complete of frame.afterRender) complete();
  assert.equal(shape.ready, true);
  assert.equal(shape.geometryInstances, undefined, 'failed input was released');
  const attributes = shape.getGeometryInstanceAttributes('line');
  assert.equal(attributes.boundingSphere, undefined);
  assert.equal(attributes.boundingSphereCV, undefined);
});

test('failed builds are found in nested, ground and entity ground collections', (t) => {
  t.mock.method(console, 'warn', () => {});
  // A ground line or polygon builds in an inner primitive (a ground polygon
  // through its classification primitive); their constructors need a
  // browser, so stand-ins hold the inner ones here.
  const nested = polyline();
  const groundLine = polyline();
  const groundPolygon = polyline();
  const entityShape = polyline();
  const errors = [nested, groundLine, groundPolygon, entityShape].map(
    failRequestBuild,
  );
  // Where entities keep their ground shapes, one collection per z-index.
  const entityGround = new Cesium.OrderedGroundPrimitiveCollection();
  const entity = new Cesium.GroundPrimitive();
  entity._primitive = { _primitive: entityShape };
  entity._boundingSpheresKeys.push('entity');
  entity._boundingSpheres.push(new Cesium.BoundingSphere());
  assert.ok(entity.getBoundingSphere('entity'));
  entityGround.add(entity, 2);
  const scene = {
    primitives: collection(polyline(), collection(nested)),
    groundPrimitives: collection(
      { _primitive: groundLine },
      { _primitive: { _primitive: groundPolygon } },
      entityGround,
    ),
  };
  const dropped = setAsideFailedBuilds(scene);
  assert.equal(dropped.length, 4);
  for (const error of errors) assert.ok(dropped.includes(error));
  assert.equal(entity.getBoundingSphere('entity'), undefined);
});

test('an application primitive with the same private field names is left alone', (t) => {
  t.mock.method(console, 'warn', () => {});
  const error = new Error('belongs to the application');
  const custom = { _state: Cesium.PrimitiveState.FAILED, _error: error };
  const failed = polyline();
  const failedError = failRequestBuild(failed);
  const scene = { primitives: collection(custom, failed) };
  assert.deepEqual(setAsideFailedBuilds(scene), [failedError]);
  assert.equal(custom._error, error);
  assert.equal('_instanceBoundingSpheres' in custom, false);
});

test('a build still under way, or one that drew, is left alone', () => {
  const building = polyline();
  const error = failRequestBuild(building);
  building._state = Cesium.PrimitiveState.CREATING;
  const scene = { primitives: collection(building, polyline()) };
  assert.deepEqual(setAsideFailedBuilds(scene), []);
  assert.equal(building._error, error);
});

function guarded(t, scene) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const warn = t.mock.method(console, 'warn', () => {});
  const failed = () =>
    Cesium.TaskProcessor.taskCompletedEvent.raiseEvent(
      new Error('worker task failed'),
    );
  const stop = guardFailedBuilds(scene);
  return { failed, warn, stop, turn: () => t.mock.timers.tick(0) };
}

test('worker failures share a deferred check that sets both builds aside', (t) => {
  const shape = polyline();
  const other = polyline();
  const scene = {
    primitives: collection(shape, other),
    preUpdate: new Cesium.Event(),
  };
  const walks = t.mock.method(scene.primitives, 'get');
  const { failed, warn, stop, turn } = guarded(t, scene);
  t.after(stop);
  failed();
  // The task's promise reaches the primitive after the event.
  const error = failRequestBuild(shape);
  failed();
  const otherError = failRequestBuild(other);
  assert.equal(shape._error, error);
  assert.equal(other._error, otherError);
  turn();
  assert.equal(walks.mock.callCount(), 2, 'one walk over both shapes');
  assert.equal(warn.mock.callCount(), 2);
  assert.doesNotThrow(() => shape.update(frameState));
  assert.doesNotThrow(() => other.update(frameState));
  turn();
  assert.equal(walks.mock.callCount(), 2, 'no second walk');
  assert.equal(warn.mock.callCount(), 2);
});

test('a failed request warning logs only the reply preview', (t) => {
  const shape = polyline();
  const scene = {
    primitives: collection(shape),
    preUpdate: new Cesium.Event(),
  };
  const { failed, warn, stop } = guarded(t, scene);
  t.after(stop);
  failed();
  const error = failRequestBuild(shape);
  error.statusCode = 503;
  error.response = 'Service unavailable. '.repeat(64);
  error.responseHeaders = { 'x-detail': 'upstream metadata' };

  scene.preUpdate.raiseEvent(scene);

  assert.equal(warn.mock.callCount(), 1);
  const args = warn.mock.calls[0].arguments;
  assert.equal(args.length, 2);
  assert.match(args[1], /^Cesium HTTP 503: Service unavailable/);
  assert.ok(args[1].length < 200);
});

test('a frame that comes first sets it aside, and the turn is cancelled', (t) => {
  const shape = polyline();
  const scene = {
    primitives: collection(shape),
    preUpdate: new Cesium.Event(),
  };
  const walks = t.mock.method(scene.primitives, 'get');
  const { failed, warn, stop, turn } = guarded(t, scene);
  t.after(stop);
  failed();
  failRequestBuild(shape);
  scene.preUpdate.raiseEvent(scene);
  assert.equal(walks.mock.callCount(), 1);
  assert.equal(warn.mock.callCount(), 1);
  turn();
  assert.equal(walks.mock.callCount(), 1, 'the cancelled turn walks nothing');
  assert.equal(warn.mock.callCount(), 1);
});

test('without a failed task, no frame walks the scene', (t) => {
  const shape = polyline();
  const error = failRequestBuild(shape);
  const scene = {
    primitives: collection(shape),
    preUpdate: new Cesium.Event(),
  };
  const { warn, stop } = guarded(t, scene);
  t.after(stop);
  Cesium.TaskProcessor.taskCompletedEvent.raiseEvent();
  scene.preUpdate.raiseEvent(scene);
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(shape._error, error);
});

test('stopping removes the listeners and a check still to come', (t) => {
  const scene = { primitives: collection(), preUpdate: new Cesium.Event() };
  const tasks = Cesium.TaskProcessor.taskCompletedEvent;
  const before = tasks.numberOfListeners;
  const { failed, warn, turn, stop } = guarded(t, scene);
  failed();
  stop();
  const shape = polyline();
  failRequestBuild(shape);
  scene.primitives.add(shape);
  turn();
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(tasks.numberOfListeners, before);
  assert.equal(scene.preUpdate.numberOfListeners, 0);
});

// Scene.render's own order: preUpdate first, then an update error is caught
// and raised on renderError, where the widget stops its loop.
function primitiveScene() {
  return {
    renderError: new Cesium.Event(),
    preUpdate: new Cesium.Event(),
    preRender: new Cesium.Event(),
    postRender: new Cesium.Event(),
    primitives: collection(),
    drawn: 0,
    requestRender() {},
    initializeFrame() {},
    render(time) {
      this.preUpdate.raiseEvent(this, time);
      try {
        for (let i = 0; i < this.primitives.length; i += 1)
          this.primitives.get(i).update(frameState);
      } catch (error) {
        this.renderError.raiseEvent(this, error);
        return;
      }
      this.drawn += 1;
      this.preRender.raiseEvent(this, time);
      this.postRender.raiseEvent(this, time);
    },
  };
}

test('a shape whose worker build failed does not stop the render loop', async (t) => {
  const scene = primitiveScene();
  const { warn, stop } = guarded(t, scene);
  const { frames, viewer, store, logged, runFrames, restore } =
    renderLoopFixture(scene);
  try {
    viewer.useDefaultRenderLoop = true;
    runFrames(2);
    const shape = polyline();
    const error = structuredClone(new Cesium.RequestErrorEvent());
    startFailingBuild(t, shape, error);
    await new Promise(setImmediate);
    assert.throws(
      () => shape.update(frameState),
      (thrown) => thrown === error,
    );
    scene.primitives.add(shape);
    scene.drawn = 0;
    runFrames(3);
    assert.equal(scene.drawn, 3, 'the globe draws once a frame');
    assert.equal(viewer.useDefaultRenderLoop, true);
    assert.equal(frames.length, 1, 'one render loop');
    assert.equal(store.renderFailure, null, 'no notice');
    assert.deepEqual(logged, []);
    assert.equal(warn.mock.callCount(), 1);
  } finally {
    restore();
    stop();
  }
});

test('Retry sets aside a failed build no failed task announced', (t) => {
  t.mock.method(console, 'warn', () => {});
  const scene = primitiveScene();
  const { viewer, store, runFrames, restore } = renderLoopFixture(scene);
  try {
    viewer.useDefaultRenderLoop = true;
    const shape = polyline();
    scene.primitives.add(shape);
    failRequestBuild(shape);
    runFrames(1);
    assert.equal(store.renderFailure?.reason, 'render-error');
    store.renderFailure.retry();
    scene.drawn = 0;
    runFrames(3);
    assert.equal(scene.drawn, 3, 'the globe draws again');
    assert.equal(store.renderFailure, null);
  } finally {
    restore();
  }
});
