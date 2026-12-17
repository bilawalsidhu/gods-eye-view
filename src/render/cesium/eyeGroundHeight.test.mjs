import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { GROUND_CEILING_M, reuseEyeGroundHeight } from './eyeGroundHeight.js';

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

test('above the ceiling nothing is read, and the first frame below reads afresh', () => {
  const scene = fakeScene({ height: 1_500_000, ground: 0 });
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  for (let i = 0; i < 100; i++) {
    t += 16;
    scene.frame(10_000);
  }
  assert.equal(scene.reads, 0);
  assert.equal(scene._cameraUnderground, false);
  scene.frame(0, GROUND_CEILING_M - 1_500_000 - 1);
  assert.equal(scene.reads, 1);
});

test('above the ceiling the eye is told underground as Cesium tells it, with no read', () => {
  // A descent from orbit to the ceiling over ground that rises and falls
  // (Cesium's own reading on every frame, the kept one on none).
  const own = fakeScene({ height: 2_000_000, ground: 0 });
  const kept = fakeScene({ height: 2_000_000, ground: 0 });
  let t = 0;
  reuseEyeGroundHeight(kept, () => t);
  const frames = 110;
  for (let i = 0; i < frames; i++) {
    t += 16;
    own.ground = kept.ground = 8_850 * Math.sin(i / 9);
    own.frame(300, -17_000);
    kept.frame(300, -17_000);
    assert.equal(kept._cameraUnderground, own._cameraUnderground, `frame ${i}`);
  }
  assert.ok(kept.camera.positionCartographic.height > GROUND_CEILING_M);
  assert.equal(own.reads, frames);
  assert.equal(kept.reads, 0);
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

/**
 * `fakeScene` with Cesium's own ground follow: `Scene#updateHeight` and
 * `Scene#getHeight` over a collision tileset whose `getHeight` (the read that
 * copies tile geometry back from the GPU) is counted. `tileLoads()` is a
 * frame that selects a new tile over every followed point: the tileset's
 * `processUpdateHeight` then calls each follow after the frame.
 */
function followingScene(options) {
  const scene = fakeScene(options);
  const tileset = {
    id: 'tiles',
    isCesium3DTileset: true,
    show: true,
    enableCollision: true,
    _addHeightCallbacks: [],
    updateHeight: Cesium.Cesium3DTileset.prototype.updateHeight,
    getHeight() {
      scene.reads++;
      return scene.ground;
    },
    isDestroyed: () => false,
    destroy() {},
  };
  const primitives = new Cesium.PrimitiveCollection({
    destroyPrimitives: false,
  });
  primitives.add(tileset);
  Object.assign(scene, {
    // As the app's viewers are made.
    scene3DOnly: true,
    _ellipsoid: Cesium.Ellipsoid.WGS84,
    _globe: undefined,
    _removeUpdateHeightCallback: undefined,
    primitives,
    getHeight: Cesium.Scene.prototype.getHeight,
    updateHeight: Cesium.Scene.prototype.updateHeight,
  });
  // The tileset's follows that still read.
  scene.follows = () =>
    tileset._addHeightCallbacks.filter((follow) => follow.callback).length;
  scene.tileLoads = () => {
    for (const follow of [...tileset._addHeightCallbacks]) follow.callback?.();
  };
  return scene;
}

test('Cesium itself reads the ground again on every tile loaded under the eye', () => {
  const scene = followingScene({ height: 1_500_000, ground: 0 });
  scene.frame(1);
  assert.equal(scene.reads, 1);
  assert.equal(scene.follows(), 1);
  for (let i = 0; i < 10; i++) scene.tileLoads();
  assert.equal(scene.reads, 11);
});

test('above the ceiling tile loads read nothing, and the first frame below follows again', () => {
  const scene = followingScene({ height: 1_500_000, ground: 0 });
  // Cesium's own first frame, before a controller: a read and its follow.
  scene.frame(1);
  assert.equal(scene.follows(), 1);
  const at = scene.reads;
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  // Moving, then still: tiles load under both.
  for (let i = 0; i < 60; i++) {
    t += 16;
    scene.frame(i < 30 ? 10_000 : 0);
    scene.tileLoads();
  }
  assert.equal(scene.reads, at);
  assert.equal(scene.follows(), 0);
  assert.equal(scene._cameraUnderground, false);
  scene.frame(0, GROUND_CEILING_M - 1_500_000 - 1);
  assert.equal(scene.reads, at + 1, 'a fresh read below');
  assert.equal(scene.follows(), 1, 'and its follow');
  scene.tileLoads();
  assert.equal(
    scene.reads,
    at + 2,
    'which tile loads read again, as in Cesium',
  );
});

test('around the ceiling the eye is told underground as Cesium tells it, tiles loading', () => {
  // Down from orbit to near the ground and back up, over ground that rises
  // and falls, a tile loading under the follow on every frame.
  const own = followingScene({ height: 400_000, ground: 0 });
  const kept = followingScene({ height: 400_000, ground: 0 });
  let t = 0;
  own.frame(1);
  kept.frame(1);
  reuseEyeGroundHeight(kept, () => t);
  const steps = [...Array(40).fill(-9_990), ...Array(40).fill(9_990)];
  steps.forEach((up, i) => {
    t += 16;
    own.ground = kept.ground = 8_850 * Math.sin(i / 7);
    own.frame(300, up);
    kept.frame(300, up);
    assert.equal(kept._cameraUnderground, own._cameraUnderground, `frame ${i}`);
    own.tileLoads();
    kept.tileLoads();
  });
  assert.ok(kept.reads < own.reads / 2, `${kept.reads} of ${own.reads}`);
});

test('an eye carried below the ceiling between frames reads there before Cesium marks it moved', () => {
  // Cesium marks the height stale in `render`, after `initializeFrame` has
  // asked: the first frame below comes with the flag clear.
  const own = followingScene({ height: 1_500_000, ground: 0 });
  const kept = followingScene({ height: 1_500_000, ground: 0 });
  own.frame(1);
  kept.frame(1);
  reuseEyeGroundHeight(kept, () => 0);
  for (const scene of [own, kept]) {
    scene.frame(1);
    // Higher ground loads under the eye.
    scene.ground = 500;
    scene.tileLoads();
    scene.camera.positionCartographic.height = 300;
    Cesium.Scene.prototype.initializeFrame.call(scene);
  }
  assert.equal(own._cameraUnderground, true);
  assert.equal(kept._cameraUnderground, true);
  assert.equal(kept._globeHeight, 500);
  assert.equal(kept.follows(), 1);
});

test('an eye set near the ground before the camera ever moved uses the height followed, as in Cesium', () => {
  // A start view placed between frames, outside the controller's update:
  // the flag is clear, and the frame uses the height Cesium followed.
  const own = followingScene({ height: 1_500_000, ground: 0 });
  const kept = followingScene({ height: 1_500_000, ground: 0 });
  own.frame(1);
  kept.frame(1);
  reuseEyeGroundHeight(kept, () => 0);
  for (const scene of [own, kept]) {
    // Still frames above the ceiling, a tile under the eye reading 900 m.
    scene.frame();
    scene.ground = 900;
    scene.tileLoads();
    scene.frame();
    // Set to 200 m over 10 m ground before Cesium marks it moved.
    scene.ground = 10;
    scene.camera.positionCartographic.height = 200;
    Cesium.Scene.prototype.initializeFrame.call(scene);
  }
  assert.equal(own._cameraUnderground, true);
  assert.equal(kept._cameraUnderground, own._cameraUnderground);
  assert.equal(kept._globeHeight, own._globeHeight);
  assert.equal(kept.reads, own.reads);
});

test('an eye above the ceiling for a frame Cesium never marked keeps the read from below', () => {
  // Set above the ceiling and back between frames, the mark clear while it
  // was up there: the read from below serves on as before.
  for (const [ground, back, reads, underground] of [
    // No ground loaded at the read: none over the eye at 200 m either.
    [undefined, 200, 1, false],
    // Ground at the read, back where it was: the read serves.
    [0, 99_999, 1, false],
  ]) {
    const scene = followingScene({ height: 99_999, ground });
    let t = 0;
    reuseEyeGroundHeight(scene, () => t);
    scene.frame(1);
    assert.equal(scene.reads, 1);
    // Up past the ceiling between frames, the mark clear.
    scene.camera.positionCartographic.height = 100_001;
    t += 16;
    Cesium.Scene.prototype.initializeFrame.call(scene);
    // Cesium marks the move; the eye is set back down before the next frame.
    scene._globeHeightDirty = true;
    scene.ground = 500;
    scene.camera.positionCartographic.height = back;
    t += 16;
    Cesium.Scene.prototype.initializeFrame.call(scene);
    assert.equal(scene.reads, reads, `ground ${ground}`);
    assert.equal(scene._cameraUnderground, underground, `ground ${ground}`);
  }
});

test('a scene that can leave 3D keeps Cesium’s follow above the ceiling', () => {
  // In Columbus view the follow over terrain can answer heights above it.
  const scene = followingScene({ height: 1_500_000, ground: 0 });
  scene.scene3DOnly = false;
  scene.frame(1);
  reuseEyeGroundHeight(scene, () => 0);
  for (let i = 0; i < 10; i++) {
    scene.frame(10_000);
    scene.tileLoads();
  }
  assert.equal(scene.follows(), 1);
  assert.equal(scene.reads, 11);
});

test('a tileset added above the ceiling: the same heights after the descent, without Cesium’s extra follow', () => {
  // Cesium keys a follow's tileset handles by `id`, which a tileset leaves
  // undefined, so a second tileset added under a follow takes the first's
  // handle, and the first keeps that follow after it is removed: each of
  // its tile loads then reads twice for the same height.
  const scene = followingScene({ height: 1_500_000, ground: 0 });
  const [first] = [scene.primitives.get(0)];
  first.id = undefined;
  let t = 0;
  scene.frame(1);
  reuseEyeGroundHeight(scene, () => t);
  scene.frame(10_000);
  const second = {
    ...first,
    _addHeightCallbacks: [],
    getHeight() {
      scene.reads++;
      return scene.ground + 20;
    },
  };
  scene.primitives.add(second);
  scene.frame(0, GROUND_CEILING_M - 1_500_000 - 1_000);
  const active = (tileset) =>
    tileset._addHeightCallbacks.filter((follow) => follow.callback).length;
  assert.equal(active(first), 1);
  assert.equal(active(second), 1);
  const reads = scene.reads;
  for (const tileset of [first, second])
    for (const follow of [...tileset._addHeightCallbacks]) follow.callback?.();
  // The higher of the two, as a fresh read finds.
  assert.equal(scene._globeHeight, 20);
  assert.equal(scene.reads - reads, 4, 'two follows, each over both tilesets');
});

test('above the ceiling the globe keeps following the ground under the eye', () => {
  // Clamped billboards share the globe's height cache with the camera's
  // follow, so only the tilesets' part of it is muted.
  const scene = followingScene({ height: 1_500_000, ground: 0 });
  const globeFollows = new Set();
  scene._globe = scene.globe = {
    show: true,
    getHeight: () => 0,
    _surface: {
      updateHeight(cartographic, callback) {
        const follow = { cartographic, callback };
        globeFollows.add(follow);
        return () => globeFollows.delete(follow);
      },
    },
  };
  scene.frame(1);
  reuseEyeGroundHeight(scene, () => 0);
  for (let i = 0; i < 10; i++) {
    scene.frame(10_000);
    scene.tileLoads();
  }
  assert.equal(scene.follows(), 0);
  assert.equal(globeFollows.size, 1);
  const [follow] = globeFollows;
  assert.equal(follow.cartographic, scene.camera.positionCartographic);
  // A globe tile under the eye: its height, read with no GPU copy.
  const reads = scene.reads;
  follow.callback(new Cesium.Cartographic(0, 0, 12));
  assert.equal(scene._globeHeight, 12);
  assert.equal(scene.reads, reads);
});
