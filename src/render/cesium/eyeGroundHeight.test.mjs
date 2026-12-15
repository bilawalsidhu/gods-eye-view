import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { reuseEyeGroundHeight } from './eyeGroundHeight.js';

/** What Cesium's own `initializeFrame` touches, its ground reads counted. */
function fakeScene({ height, ground }) {
  const camera = {
    positionCartographic: new Cesium.Cartographic(0, 0, height),
    get positionWC() {
      return Cesium.Cartographic.toCartesian(camera.positionCartographic);
    },
    update() {},
    _updateCameraChanged() {},
  };
  const scene = {
    camera,
    ground,
    reads: 0,
    mode: Cesium.SceneMode.SCENE3D,
    _mode: Cesium.SceneMode.SCENE3D,
    _shaderFrameCount: 0,
    _globeHeight: undefined,
    _globeHeightDirty: true,
    _tweens: { update() {} },
    _globeTranslucencyState: { update() {} },
    _screenSpaceCameraController: { update() {}, onMap: () => false },
    getHeight() {
      scene.reads++;
      return scene.ground;
    },
    updateHeight: () => () => {},
    isDestroyed: () => false,
  };
  /** A frame with the eye moved `east` metres and `up` metres. */
  scene.frame = (east = 0, up = 0) => {
    camera.positionCartographic.longitude +=
      east / Cesium.Ellipsoid.WGS84.maximumRadius;
    camera.positionCartographic.height += up;
    // `Scene.render` marks the height stale when the camera has moved.
    if (east || up) scene._globeHeightDirty = true;
    Cesium.Scene.prototype.initializeFrame.call(scene);
  };
  return scene;
}

test('Cesium itself reads the ground on every frame the camera moves', () => {
  const scene = fakeScene({ height: 1000, ground: 0 });
  for (let i = 0; i < 10; i++) scene.frame(1);
  assert.equal(scene.reads, 10);
});

test('high over the ground one read serves until the eye has moved a tenth of its height', () => {
  const scene = fakeScene({ height: 1000, ground: 0 });
  reuseEyeGroundHeight(scene, () => 0);
  for (let i = 0; i < 100; i++) scene.frame(1);
  assert.equal(scene.reads, 1);
  scene.frame(5);
  assert.equal(scene.reads, 2);
});

test('a height is read again after half a second, if the eye has moved', () => {
  const scene = fakeScene({ height: 1000, ground: 0 });
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  scene.frame(1);
  t = 499;
  scene.frame(1);
  assert.equal(scene.reads, 1);
  t = 500;
  scene.frame(1);
  assert.equal(scene.reads, 2);
  t = 2000;
  scene.frame();
  assert.equal(scene.reads, 2, 'a still camera asks for none, as in Cesium');
});

test('near the ground and under it every move is read, and underground is told at once', () => {
  const scene = fakeScene({ height: 5, ground: 0 });
  reuseEyeGroundHeight(scene, () => 0);
  for (let i = 0; i < 5; i++) scene.frame(1);
  assert.equal(scene.reads, 5);
  assert.equal(scene._cameraUnderground, false);
  scene.frame(0, -6);
  assert.equal(scene._cameraUnderground, true);
  scene.frame(0.01);
  assert.equal(scene.reads, 7);
});

test('over no ground loaded it is looked for twice a second, not on every move', () => {
  const scene = fakeScene({ height: 1000, ground: undefined });
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  for (let i = 0; i < 100; i++) scene.frame(50);
  assert.equal(scene.reads, 1);
  scene.ground = 0;
  t = 500;
  scene.frame(1);
  assert.equal(scene.reads, 2);
  assert.equal(scene._globeHeight, 0);
});

test('given back, the flag is Cesium’s plain field again, the height due a read', () => {
  const scene = fakeScene({ height: 1000, ground: 0 });
  const giveBack = reuseEyeGroundHeight(scene, () => 0);
  scene.frame(1);
  giveBack();
  assert.deepEqual(
    Object.getOwnPropertyDescriptor(scene, '_globeHeightDirty'),
    { value: true, writable: true, enumerable: true, configurable: true },
  );
  scene.frame(1);
  scene.frame(1);
  assert.equal(scene.reads, 3);
});

test('a scene destroyed before the flag is given back is destroyed cleanly', () => {
  // `Scene.destroy` drops the view its `camera` is read from, then
  // `destroyObject` reads every enumerable field.
  const scene = {
    _globeHeightDirty: true,
    get camera() {
      throw new Error('no view');
    },
  };
  Object.defineProperty(scene, 'camera', { enumerable: false });
  reuseEyeGroundHeight(scene);
  Cesium.destroyObject(scene);
  assert.equal(scene.isDestroyed(), true);
});
