import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import {
  EARTH_GROUND_CEILING_M,
  FLOOR_CLEARANCE_M,
  GROUND_CEILING_M,
  reuseEyeGroundHeight,
  useTerrainFloor,
} from './eyeGroundHeight.js';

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
    _context: {
      shaderCache: { destroyReleasedShaderPrograms() {} },
      textureCache: { destroyReleasedTextures() {} },
    },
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
 * copies tile geometry back from the GPU) is counted. `scene.ground` is a
 * number or a function of the point read. `tileLoads()` is a frame that
 * selects a new tile over every followed point: the tileset's
 * `processUpdateHeight` then calls each follow after the frame.
 */
function followingScene(options) {
  const scene = fakeScene(options);
  const groundAt = (cartographic) =>
    typeof scene.ground === 'function'
      ? scene.ground(cartographic)
      : scene.ground;
  const tileset = {
    id: 'tiles',
    isCesium3DTileset: true,
    show: true,
    enableCollision: true,
    _addHeightCallbacks: [],
    updateHeight: Cesium.Cesium3DTileset.prototype.updateHeight,
    getHeight(cartographic) {
      scene.reads++;
      return groundAt(cartographic);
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
    verticalExaggeration: 1,
    ellipsoid: Cesium.Ellipsoid.WGS84,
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
  /** A frame with the eye at `lon`, `lat` degrees and `height` metres. */
  scene.frameAt = (lon, height, lat = 40.7) => {
    const eye = scene.camera.positionCartographic;
    const moved =
      eye.height !== height ||
      eye.longitude !== Cesium.Math.toRadians(lon) ||
      eye.latitude !== Cesium.Math.toRadians(lat);
    eye.longitude = Cesium.Math.toRadians(lon);
    eye.latitude = Cesium.Math.toRadians(lat);
    eye.height = height;
    if (moved) scene._globeHeightDirty = true;
    Cesium.Scene.prototype.initializeFrame.call(scene);
  };
  return scene;
}

/**
 * Lower Manhattan, much simplified: ground 10 m above the ellipsoid, a
 * 3,000 m mountain west of -74.03 and an 828 m tower (the tallest there is)
 * between -74.0005 and -73.9995. The terrain floor sees the ground and the
 * mountain, never the tower, over each point's block of cells.
 */
const terrainAt = (lon) => (lon < -74.03 ? 3_000 : 10);
const towerAt = (lon) => (lon > -74.0005 && lon < -73.9995 ? 828 : 0);
const groundOf = (cartographic) => {
  const lon = Cesium.Math.toDegrees(cartographic.longitude);
  return terrainAt(lon) + towerAt(lon);
};
function terrainFloor({ cached = () => true } = {}) {
  const floor = {
    warmed: [],
    topM(lat, lon) {
      if (!cached(lat, lon)) return null;
      return Math.max(
        terrainAt(lon - 0.0015),
        terrainAt(lon),
        terrainAt(lon + 0.0015),
      );
    },
    warm(lat, lon) {
      floor.warmed.push([lat, lon]);
    },
  };
  return floor;
}

/** Where the floor rule or a ceiling answers without a read. */
const clearOfGround = (lon, height) =>
  height > EARTH_GROUND_CEILING_M ||
  height > terrainFloor().topM(40.7, lon) + FLOOR_CLEARANCE_M;

/**
 * Down from 20 km over the mountain and the city, through the tower's roof,
 * down to the street and under it, and back up: [lon, height] per frame.
 */
function cityFlight() {
  const path = [];
  const leg = (from, to, frames) => {
    for (let i = 1; i <= frames; i++)
      path.push([
        from[0] + ((to[0] - from[0]) * i) / frames,
        from[1] + ((to[1] - from[1]) * i) / frames,
      ]);
  };
  let at = [-74.06, 20_000];
  const to = (next, frames) => {
    leg(at, next, frames);
    at = next;
  };
  to([-74.05, 12_000], 20); // high, over the mountain
  to([-74.04, 3_500], 20); // near the mountain's top: read
  to([-74.04, 12_000], 10); // up, keeping the mountain's height
  to([-74.02, 12_000], 10); // over the city with it
  to([-74.002, 2_000], 30); // 2 km
  to([-74.0, 2_000], 10); // over the tower
  to([-74.0, 1_100], 10); // just clear of the floor rule
  to([-74.0, 900], 10); // near the roof: read
  to([-74.0, 843], 10); // 5 m over the roof
  to([-74.0, 833], 5); // 5 m inside it
  to([-73.999, 300], 10); // beside it, at 300 m
  to([-73.998, 12], 10); // the street, 2 m up
  to([-73.998, 5], 3); // under the street
  to([-73.998, 12], 3);
  to([-73.99, 20_000], 30);
  return path;
}

test('the eye is told underground as Cesium tells it, high, near roofs, at the street and under it', () => {
  const own = followingScene({ height: 20_000, ground: groundOf });
  const kept = followingScene({ height: 20_000, ground: groundOf });
  own.frameAt(-74.06, 20_000);
  kept.frameAt(-74.06, 20_000);
  let t = 0;
  // Each frame half a second on: the kept read is never reused, so what is
  // compared is where nothing is read at all.
  reuseEyeGroundHeight(kept, () => t);
  useTerrainFloor(kept, terrainFloor());
  const flight = cityFlight();
  let skipped = 0;
  let underground = 0;
  flight.forEach(([lon, height], i) => {
    t += 600;
    const ownReads = own.reads;
    const keptReads = kept.reads;
    own.frameAt(lon, height);
    kept.frameAt(lon, height);
    own.tileLoads();
    kept.tileLoads();
    assert.equal(
      kept._cameraUnderground,
      own._cameraUnderground,
      `frame ${i} at ${lon}, ${height} m`,
    );
    if (own._cameraUnderground) underground++;
    if (clearOfGround(lon, height)) {
      skipped++;
      assert.equal(kept.reads, keptReads, `no read at frame ${i}`);
    } else {
      assert.equal(
        kept.reads - keptReads,
        own.reads - ownReads,
        `Cesium's reads at frame ${i}`,
      );
    }
  });
  assert.ok(skipped > 100, `${skipped} frames without a read`);
  assert.ok(underground >= 5, 'inside the tower and under the street');
});

test('dragging at 20 km and 2 km reads no tiles; at 300 m it reads as before', () => {
  // Frames 16 ms apart, the eye 50 m on each, a new tile under it each.
  const drag = (height, floor) => {
    const scene = followingScene({ height, ground: groundOf });
    scene.frameAt(-74.02, height);
    let t = 0;
    reuseEyeGroundHeight(scene, () => t);
    if (floor) useTerrainFloor(scene, floor);
    const at = scene.reads;
    for (let i = 1; i <= 120; i++) {
      t += 16;
      scene.frameAt(-74.02 + i * 0.0006, height);
      scene.tileLoads();
    }
    return scene.reads - at;
  };
  assert.equal(drag(20_000, terrainFloor()), 0);
  assert.equal(drag(2_000, terrainFloor()), 0);
  assert.ok(drag(2_000, null) > 0, 'without the floor, reads as before');
  assert.equal(drag(300, terrainFloor()), drag(300, null));
  assert.ok(drag(300, null) > 0);
});

test('until the floor under the eye is cached it reads as before, asking for each cell once', () => {
  let cached = false;
  const floor = terrainFloor({ cached: () => cached });
  const scene = followingScene({ height: 2_000, ground: groundOf });
  const before = followingScene({ height: 2_000, ground: groundOf });
  scene.frameAt(-74.02, 2_000);
  before.frameAt(-74.02, 2_000);
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  useTerrainFloor(scene, floor);
  reuseEyeGroundHeight(before, () => t);
  for (let i = 1; i <= 30; i++) {
    t += 16;
    // 0.0002 degrees a frame: a new cell every five frames.
    scene.frameAt(-74.02 + i * 0.0002, 2_000);
    before.frameAt(-74.02 + i * 0.0002, 2_000);
    scene.tileLoads();
    before.tileLoads();
    assert.equal(scene.reads, before.reads, `frame ${i}`);
  }
  assert.ok(floor.warmed.length >= 6 && floor.warmed.length <= 8);
  const asked = new Set(floor.warmed.map(([, lon]) => Math.round(lon * 1000)));
  assert.equal(asked.size, floor.warmed.length, 'each cell once');
  cached = true;
  const at = scene.reads;
  for (let i = 31; i <= 60; i++) {
    t += 16;
    scene.frameAt(-74.02 + i * 0.0002, 2_000);
    scene.tileLoads();
  }
  assert.equal(scene.reads, at);
});

test('the floor rule stays out of scenes not drawn at true height on Earth', () => {
  const variants = [
    { verticalExaggeration: 2 },
    { scene3DOnly: false },
    { ellipsoid: Cesium.Ellipsoid.MOON, _ellipsoid: Cesium.Ellipsoid.MOON },
  ];
  for (const variant of variants) {
    const scene = followingScene({ height: 2_000, ground: groundOf });
    Object.assign(scene, variant);
    scene.frameAt(-74.02, 2_000);
    let t = 0;
    reuseEyeGroundHeight(scene, () => t);
    useTerrainFloor(scene, terrainFloor());
    const at = scene.reads;
    for (let i = 1; i <= 30; i++) {
      t += 600;
      scene.frameAt(-74.02 + i * 0.0006, i < 15 ? 2_000 : 12_000);
      scene.tileLoads();
    }
    assert.ok(scene.reads - at >= 30, JSON.stringify(Object.keys(variant)));
  }
});

test('above the ceilings tile loads read nothing, and the first frame below follows again', () => {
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
  // Below Earth's ceiling, with no floor known.
  scene.frame(0, EARTH_GROUND_CEILING_M - 1_500_000 - 1);
  assert.equal(scene.reads, at + 1, 'a fresh read below');
  assert.equal(scene.follows(), 1, 'and its follow');
  scene.tileLoads();
  assert.equal(
    scene.reads,
    at + 2,
    'which tile loads read again, as in Cesium',
  );
});

test('a terrain floor no longer used leaves the reads to Cesium again', () => {
  const scene = followingScene({ height: 2_000, ground: groundOf });
  scene.frameAt(-74.02, 2_000);
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  const stop = useTerrainFloor(scene, terrainFloor());
  const drag = (from) => {
    const at = scene.reads;
    for (let i = 1; i <= 20; i++) {
      t += 600;
      scene.frameAt(from + i * 0.0006, 2_000);
      scene.tileLoads();
    }
    return scene.reads - at;
  };
  assert.equal(drag(-74.02), 0);
  stop();
  assert.equal(drag(-74.0), 40, 'a read and its follow each frame');
});
