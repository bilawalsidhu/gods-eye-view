import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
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

// As Cesium leaves a Primitive whose geometry worker failed: FAILED, holding
// the error the worker posted back (a failed request, copied without its
// class).
function failBuild(primitive) {
  const error = structuredClone(new Cesium.RequestErrorEvent());
  primitive._state = Cesium.PrimitiveState.FAILED;
  primitive._error = error;
  return error;
}

const collection = (...items) => {
  const made = new Cesium.PrimitiveCollection({ destroyPrimitives: false });
  for (const item of items) made.add(item);
  return made;
};

test('a failed build stops throwing and has no bounds once set aside', async (t) => {
  const error = structuredClone(new Cesium.RequestErrorEvent());
  t.mock.method(Cesium.TaskProcessor.prototype, 'scheduleTask', async () => {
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
  const shape = polyline();
  const scene = { primitives: collection(shape) };
  shape.update(frame);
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

test('failed builds are found in nested, ground and entity ground collections', () => {
  // A ground line or polygon builds in an inner primitive (a ground polygon
  // through its classification primitive); their constructors need a
  // browser, so stand-ins hold the inner ones here.
  const nested = polyline();
  const groundLine = polyline();
  const groundPolygon = polyline();
  const entityShape = polyline();
  const errors = [nested, groundLine, groundPolygon, entityShape].map(
    failBuild,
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

test('an application primitive with the same private field names is left alone', () => {
  const error = new Error('belongs to the application');
  const custom = { _state: Cesium.PrimitiveState.FAILED, _error: error };
  const failed = polyline();
  const failedError = failBuild(failed);
  const scene = { primitives: collection(custom, failed) };
  assert.deepEqual(setAsideFailedBuilds(scene), [failedError]);
  assert.equal(custom._error, error);
  assert.equal('_instanceBoundingSpheres' in custom, false);
});

test('a build still under way, or one that drew, is left alone', () => {
  const building = polyline();
  const error = failBuild(building);
  building._state = Cesium.PrimitiveState.CREATING;
  const scene = { primitives: collection(building, polyline()) };
  assert.deepEqual(setAsideFailedBuilds(scene), []);
  assert.equal(building._error, error);
});

function guarded(scene) {
  const failed = new Cesium.Event();
  const deferred = [];
  const logged = [];
  const stop = guardFailedBuilds(scene, {
    onTaskFailed: (cb) => failed.addEventListener(cb),
    defer: (fn) => {
      deferred.push(fn);
      return () => {
        const at = deferred.indexOf(fn);
        if (at >= 0) deferred.splice(at, 1);
      };
    },
    logSetAside: (error) => logged.push(error),
  });
  return { failed, deferred, logged, stop };
}

test('worker failures share a deferred check that sets both builds aside', () => {
  const shape = polyline();
  const other = polyline();
  const scene = {
    primitives: collection(shape, other),
    preUpdate: new Cesium.Event(),
  };
  const { failed, deferred, logged, stop } = guarded(scene);
  failed.raiseEvent();
  // The task's promise reaches the primitive after the event.
  const error = failBuild(shape);
  failed.raiseEvent();
  const otherError = failBuild(other);
  assert.equal(deferred.length, 1);
  deferred[0]();
  assert.deepEqual(new Set(logged), new Set([error, otherError]));
  assert.equal(deferred.length, 0);
  assert.doesNotThrow(() => shape.update(frameState));
  assert.doesNotThrow(() => other.update(frameState));
  stop();
});

test('a failed request warning logs only the reply preview', (t) => {
  const shape = polyline();
  const scene = {
    primitives: collection(shape),
    preUpdate: new Cesium.Event(),
  };
  const failed = new Cesium.Event();
  const warn = t.mock.method(console, 'warn', () => {});
  t.after(
    guardFailedBuilds(scene, {
      onTaskFailed: (cb) => failed.addEventListener(cb),
    }),
  );
  failed.raiseEvent();
  const error = failBuild(shape);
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

test('a frame that comes first sets it aside, and the turn is cancelled', () => {
  const shape = polyline();
  const scene = {
    primitives: collection(shape),
    preUpdate: new Cesium.Event(),
  };
  const { failed, deferred, logged, stop } = guarded(scene);
  failed.raiseEvent();
  const error = failBuild(shape);
  scene.preUpdate.raiseEvent(scene);
  assert.deepEqual(logged, [error]);
  assert.equal(deferred.length, 0);
  scene.preUpdate.raiseEvent(scene);
  assert.equal(logged.length, 1);
  stop();
});

test('without a failed task, no frame walks the scene', () => {
  const shape = polyline();
  const error = failBuild(shape);
  const scene = {
    primitives: collection(shape),
    preUpdate: new Cesium.Event(),
  };
  const { logged, stop } = guarded(scene);
  scene.preUpdate.raiseEvent(scene);
  assert.deepEqual(logged, []);
  assert.equal(shape._error, error);
  stop();
});

test('stopping removes the listeners and a check still to come', () => {
  const scene = { primitives: collection(), preUpdate: new Cesium.Event() };
  const { failed, deferred, stop } = guarded(scene);
  failed.raiseEvent();
  stop();
  assert.equal(deferred.length, 0);
  assert.equal(failed.numberOfListeners, 0);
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

test('a shape whose worker build failed does not stop the render loop', () => {
  const scene = primitiveScene();
  const { failed, stop } = guarded(scene);
  const { frames, viewer, store, logged, runFrames, restore } =
    renderLoopFixture(scene);
  try {
    viewer.useDefaultRenderLoop = true;
    runFrames(2);
    const shape = polyline();
    scene.primitives.add(shape);
    failed.raiseEvent();
    failBuild(shape);
    scene.drawn = 0;
    runFrames(3);
    assert.equal(scene.drawn, 3, 'the globe draws once a frame');
    assert.equal(viewer.useDefaultRenderLoop, true);
    assert.equal(frames.length, 1, 'one render loop');
    assert.equal(store.renderFailure, null, 'no notice');
    assert.deepEqual(logged, []);
  } finally {
    restore();
    stop();
  }
});

test('Retry sets aside a failed build no failed task announced', () => {
  const scene = primitiveScene();
  const { viewer, store, runFrames, restore } = renderLoopFixture(scene);
  try {
    viewer.useDefaultRenderLoop = true;
    const shape = polyline();
    scene.primitives.add(shape);
    failBuild(shape);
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
