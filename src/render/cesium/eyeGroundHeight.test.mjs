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
 * number or a function of the point read.
 * - `frameAt(lon, height)` is one frame of Cesium's widget: the eye placed
 *   there first (by input or a flight), `Scene.initializeFrame`, then
 *   `Scene.render`, which marks the camera moved when it is not where the
 *   last render saw it, and runs the after-render calls.
 * - `tileLoads()` makes the next render select a new tile under every
 *   followed point: the tileset's `processUpdateHeight` then queues each
 *   follow, once, into the frame's after-render calls.
 */
function followingScene(options) {
  const scene = fakeScene(options);
  const groundAt = (cartographic) =>
    typeof scene.ground === 'function'
      ? scene.ground(cartographic)
      : scene.ground;
  const afterRender = [];
  const tilesets = [];
  const makeTileset = (id) => ({
    id,
    isCesium3DTileset: true,
    show: true,
    enableCollision: true,
    tilesLoaded: true,
    _addHeightCallbacks: [],
    updateHeight: Cesium.Cesium3DTileset.prototype.updateHeight,
    getHeight(cartographic) {
      scene.reads++;
      return groundAt(cartographic);
    },
    isDestroyed: () => false,
    destroy() {},
  });
  const primitives = new Cesium.PrimitiveCollection({
    destroyPrimitives: false,
  });
  scene.addTileset = (id) => {
    const tileset = makeTileset(id);
    tilesets.push(tileset);
    primitives.add(tileset);
    return tileset;
  };
  Object.assign(scene, {
    // As the app's viewers are made, the globe hidden under 3D tiles.
    scene3DOnly: true,
    verticalExaggeration: 1,
    ellipsoid: Cesium.Ellipsoid.WGS84,
    _ellipsoid: Cesium.Ellipsoid.WGS84,
    globe: undefined,
    _globe: undefined,
    _removeUpdateHeightCallback: undefined,
    primitives,
    getHeight: Cesium.Scene.prototype.getHeight,
    updateHeight: Cesium.Scene.prototype.updateHeight,
  });
  scene.tiles = scene.addTileset('tiles');
  // The tilesets' follows that still read.
  scene.follows = () =>
    tilesets.reduce(
      (n, tileset) =>
        n + tileset._addHeightCallbacks.filter((f) => f.callback).length,
      0,
    );
  let loading = false;
  scene.tileLoads = () => {
    loading = true;
  };
  const seen = new Cesium.Cartographic(NaN, NaN, NaN);
  /** A frame with the eye at `lon`, `lat` degrees and `height` metres. */
  scene.frameAt = (lon, height, lat = 40.7) => {
    const eye = scene.camera.positionCartographic;
    eye.longitude = Cesium.Math.toRadians(lon);
    eye.latitude = Cesium.Math.toRadians(lat);
    eye.height = height;
    Cesium.Scene.prototype.initializeFrame.call(scene);
    // Scene.render: the camera checked, the tiles updated, then the
    // after-render calls.
    if (!Cesium.Cartographic.equals(eye, seen)) {
      scene._globeHeightDirty = true;
      Cesium.Cartographic.clone(eye, seen);
    }
    if (loading) {
      loading = false;
      for (const tileset of tilesets)
        for (const follow of tileset._addHeightCallbacks) {
          if (follow.invoked) continue;
          follow.invoked = true;
          afterRender.push(() => {
            if (follow.callback) follow.callback();
            follow.invoked = false;
          });
        }
    }
    for (const call of afterRender.splice(0)) call();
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
const floorTop = (lon) =>
  Math.max(terrainAt(lon - 0.0015), terrainAt(lon), terrainAt(lon + 0.0015));

/**
 * The application's terrain floor over that ground: `cached(lat, lon)` says
 * which blocks are cached; `warm` is counted, and settles when the test
 * says (`land()`), or at once with `instant`.
 */
function terrainFloor({ cached = () => true, instant = true } = {}) {
  const pending = [];
  const floor = {
    warmed: [],
    asked: 0,
    topM(lat, lon) {
      floor.asked++;
      return cached(lat, lon) ? floorTop(lon) : null;
    },
    warm(lat, lon) {
      floor.warmed.push([lat, lon]);
      if (instant) return Promise.resolve();
      return new Promise((resolve) => pending.push(resolve));
    },
    land() {
      for (const resolve of pending.splice(0)) resolve();
    },
  };
  return floor;
}

/** Where the floor rule or a ceiling answers without a read. */
const clearOfGround = (lon, height) =>
  height > EARTH_GROUND_CEILING_M || height > floorTop(lon) + FLOOR_CLEARANCE_M;

/**
 * Down from 20 km over the mountain and the city, through the tower's roof,
 * down to the street and under it, and back up: [lon, height] per frame.
 */
function cityFlight() {
  const path = [];
  let at = [-74.06, 20_000];
  const to = (next, frames) => {
    for (let i = 1; i <= frames; i++)
      path.push([
        at[0] + ((next[0] - at[0]) * i) / frames,
        at[1] + ((next[1] - at[1]) * i) / frames,
      ]);
    at = next;
  };
  to([-74.05, 12_000], 20); // high, over the mountain
  to([-74.04, 3_500], 20); // near the mountain's top: read
  to([-74.04, 12_000], 10); // up, keeping the mountain's height
  to([-74.02, 12_000], 10); // over the city with it
  to([-74.002, 2_000], 30); // 2 km
  to([-74.0, 2_000], 10); // over the tower
  to([-74.0, 1_700], 10); // just clear of the floor rule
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
  let skipped = 0;
  let underground = 0;
  cityFlight().forEach(([lon, height], i) => {
    t += 600;
    const ownReads = own.reads;
    const keptReads = kept.reads;
    own.tileLoads();
    kept.tileLoads();
    own.frameAt(lon, height);
    kept.frameAt(lon, height);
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

/** Reads over 120 frames of a drag at `height`, 16 ms and 50 m apart. */
function dragReads(height, floor) {
  const scene = followingScene({ height, ground: groundOf });
  scene.frameAt(-74.02, height);
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  if (floor) useTerrainFloor(scene, floor);
  const at = scene.reads;
  for (let i = 1; i <= 120; i++) {
    t += 16;
    scene.tileLoads();
    scene.frameAt(-74.02 + i * 0.0006, height);
  }
  return scene.reads - at;
}

test('dragging at 20 km and 2 km reads no tiles; at 300 m it reads as before', () => {
  assert.equal(dragReads(20_000, terrainFloor()), 0);
  assert.ok(dragReads(2_000, null) > 100, 'without the floor, as before');
  assert.ok(dragReads(2_000, terrainFloor()) <= 2, 'a frame to see it moved');
  assert.equal(dragReads(300, terrainFloor()), dragReads(300, null));
  assert.ok(dragReads(300, null) > 100);
});

test('low down the floor is not looked at, nor asked for', () => {
  const floor = terrainFloor({ cached: () => false });
  dragReads(1_000, floor);
  assert.equal(floor.asked, 0);
  assert.equal(floor.warmed.length, 0);
});

test('until the floor under the eye comes it reads as before; it is asked for one patch at a time, a few a minute', async () => {
  let cached = false;
  const floor = terrainFloor({ cached: () => cached, instant: false });
  const scene = followingScene({ height: 2_000, ground: groundOf });
  const before = followingScene({ height: 2_000, ground: groundOf });
  scene.frameAt(-74.02, 2_000);
  before.frameAt(-74.02, 2_000);
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  useTerrainFloor(scene, floor);
  reuseEyeGroundHeight(before, () => t);
  // A minute of panning over ground never cached, each warm landing late.
  for (let i = 1; i <= 3_750; i++) {
    t += 16;
    if (i % 100 === 0) {
      floor.land();
      await Promise.resolve();
      await Promise.resolve();
    }
    scene.tileLoads();
    before.tileLoads();
    scene.frameAt(-74.02 + i * 0.0002, 2_000);
    before.frameAt(-74.02 + i * 0.0002, 2_000);
    assert.equal(scene.reads, before.reads, `frame ${i}`);
    assert.equal(scene._cameraUnderground, before._cameraUnderground);
  }
  // Two at once, then six a minute.
  assert.ok(floor.warmed.length <= 8, `${floor.warmed.length} warms`);
  assert.ok(floor.warmed.length >= 6, `${floor.warmed.length} warms`);
  cached = true;
  const at = scene.reads;
  for (let i = 1; i <= 30; i++) {
    t += 16;
    scene.tileLoads();
    scene.frameAt(-73.9 + i * 0.0002, 2_000);
  }
  assert.ok(scene.reads - at <= 2);
});

test('a still eye whose floor comes stops its tiles reading, as the read it had says', async () => {
  let cached = false;
  const floor = terrainFloor({ cached: () => cached, instant: false });
  const scene = followingScene({ height: 2_000, ground: groundOf });
  scene.frameAt(-74.02, 2_000);
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  useTerrainFloor(scene, floor);
  t += 600;
  scene.frameAt(-74.019, 2_000);
  t += 600;
  scene.frameAt(-74.019, 2_000); // read here, the floor asked for
  assert.equal(floor.warmed.length, 1);
  assert.equal(scene.follows(), 1);
  // Still, tiles refining under it: Cesium's follow reads.
  const at = scene.reads;
  scene.tileLoads();
  scene.frameAt(-74.019, 2_000);
  assert.equal(scene.reads, at + 1);
  cached = true;
  floor.land();
  await Promise.resolve();
  await Promise.resolve();
  for (let i = 0; i < 10; i++) {
    scene.tileLoads();
    scene.frameAt(-74.019, 2_000);
  }
  assert.equal(scene.reads, at + 1);
  assert.equal(scene.follows(), 0);
  assert.equal(scene._cameraUnderground, false);
});

test('a camera set between frames out of the floor regime is read on that frame', () => {
  // Still at 2 km, then placed low between two frames. Cesium answers that
  // frame from the height it read where the eye was, and reads on the next;
  // here the kept height is the floor's, so the eye is read at once, and
  // told underground as a read there tells it. From the next frame on both
  // answer alike.
  const truth = (lon, height) =>
    height < groundOf(new Cesium.Cartographic(Cesium.Math.toRadians(lon)));
  for (const [fromLon, toLon] of [
    [-74.009, -74.0], // from the street into the tower
    [-74.0, -74.0], // from over the tower down into it
    [-74.0, -74.009], // from over the tower to the street
  ]) {
    const own = followingScene({ height: 2_000, ground: groundOf });
    const kept = followingScene({ height: 2_000, ground: groundOf });
    let t = 0;
    for (const scene of [own, kept]) scene.frameAt(fromLon - 0.001, 2_000);
    reuseEyeGroundHeight(kept, () => t);
    useTerrainFloor(kept, terrainFloor());
    const steps = [
      [fromLon, 2_000],
      [fromLon, 2_000],
      [fromLon, 2_000],
      [toLon, 500],
      [toLon, 500],
      [toLon, 500],
      [fromLon, 2_000],
      [fromLon, 2_000],
    ];
    steps.forEach(([lon, height], i) => {
      t += 600;
      own.frameAt(lon, height);
      kept.frameAt(lon, height);
      const label = `${fromLon} to ${toLon}, step ${i}`;
      if (i === 3)
        assert.equal(kept._cameraUnderground, truth(lon, height), label);
      else assert.equal(kept._cameraUnderground, own._cameraUnderground, label);
    });
  }
});

test('a tileset added in the floor regime stops reading once the eye moves', () => {
  const scene = followingScene({ height: 2_000, ground: groundOf });
  scene.frameAt(-74.02, 2_000);
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  useTerrainFloor(scene, terrainFloor());
  for (let i = 1; i <= 5; i++) {
    t += 16;
    scene.frameAt(-74.02 + i * 0.0006, 2_000);
  }
  assert.equal(scene.follows(), 0);
  // Cesium's follow takes every tileset added (Scene#updateHeight).
  scene.addTileset('second');
  assert.equal(scene.follows(), 1);
  t += 16;
  scene.frameAt(-74.0, 2_000);
  t += 16;
  scene.frameAt(-73.999, 2_000);
  assert.equal(scene.follows(), 0);
  const at = scene.reads;
  scene.tileLoads();
  scene.frameAt(-73.998, 2_000);
  assert.equal(scene.reads, at);
  // Below, both are read and followed again, as Cesium does.
  t += 600;
  scene.frameAt(-73.998, 300);
  t += 600;
  scene.frameAt(-73.998, 299);
  assert.equal(scene.follows(), 2);
});

test('a tileset added under a still, spared eye reads nothing', () => {
  const scene = followingScene({ height: 2_000, ground: groundOf });
  scene.frameAt(-74.02, 2_000);
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  useTerrainFloor(scene, terrainFloor());
  for (let i = 1; i <= 5; i++) {
    t += 16;
    scene.frameAt(-74.02 + i * 0.0006, 2_000);
  }
  scene.frameAt(-74.017, 2_000);
  scene.addTileset('second');
  const at = scene.reads;
  for (let i = 0; i < 10; i++) {
    scene.tileLoads();
    scene.frameAt(-74.017, 2_000);
  }
  assert.equal(scene.reads, at);
  assert.equal(scene.follows(), 0);
});

test('while a collidable tileset loads, the floor rule stays off; the ceilings still hold', () => {
  for (const nested of [false, true]) {
    for (const height of [2_000, 20_000]) {
      const scene = followingScene({ height, ground: groundOf });
      if (nested) {
        // Inside a collection, as Scene#getHeight finds it.
        const inner = new Cesium.PrimitiveCollection({
          destroyPrimitives: false,
        });
        inner.add({
          isCesium3DTileset: true,
          show: true,
          enableCollision: true,
          tilesLoaded: false,
          getHeight: () => undefined,
          isDestroyed: () => false,
          destroy() {},
        });
        scene.primitives.add(inner);
      } else scene.tiles.tilesLoaded = false;
      scene.frameAt(-74.02, height);
      let t = 0;
      reuseEyeGroundHeight(scene, () => t);
      useTerrainFloor(scene, terrainFloor());
      const at = scene.reads;
      for (let i = 1; i <= 20; i++) {
        t += 600;
        scene.tileLoads();
        scene.frameAt(-74.02 + i * 0.0006, height);
      }
      if (height === 2_000) assert.ok(scene.reads - at >= 38, `${nested}`);
      else assert.ok(scene.reads - at <= 2, `${nested}`);
    }
  }
});

test('a terrain floor that throws or fails leaves the reads to Cesium, and frames run on', async () => {
  const first = {
    topM: () => {
      throw new Error('topM');
    },
    warm: () => Promise.resolve(),
  };
  for (const broken of [
    first,
    {
      topM: () => null,
      warm: () => {
        throw new Error('warm');
      },
    },
    { topM: () => null, warm: () => Promise.reject(new Error('warm')) },
  ]) {
    const scene = followingScene({ height: 2_000, ground: groundOf });
    scene.frameAt(-74.02, 2_000);
    let t = 0;
    reuseEyeGroundHeight(scene, () => t);
    useTerrainFloor(scene, broken);
    let warms = 0;
    const warm = broken.warm;
    broken.warm = (...args) => {
      warms++;
      return warm(...args);
    };
    const at = scene.reads;
    for (let i = 1; i <= 20; i++) {
      t += 60_000;
      scene.tileLoads();
      scene.frameAt(-74.02 + i * 0.0006, 2_000);
      await Promise.resolve();
      await Promise.resolve();
    }
    assert.equal(scene.reads - at, 40);
    // A warm that threw or failed does not stop the next.
    if (broken !== first) assert.ok(warms > 1, `${warms} warms`);
  }
});

test('floor cells gone from the cache give the reads back to Cesium', () => {
  let cached = true;
  const floor = terrainFloor({ cached: () => cached });
  const scene = followingScene({ height: 2_000, ground: groundOf });
  scene.frameAt(-74.02, 2_000);
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  useTerrainFloor(scene, floor);
  const pan = (from, frames) => {
    const at = scene.reads;
    for (let i = 1; i <= frames; i++) {
      t += 600;
      scene.tileLoads();
      scene.frameAt(from + i * 0.0006, 2_000);
    }
    return scene.reads - at;
  };
  assert.ok(pan(-74.02, 20) <= 2);
  cached = false;
  assert.equal(pan(-74.0, 20), 40, 'a read and its follow each frame');
});

test('with the globe shown the floor rule stays off; the ceilings still hold', () => {
  const shown = () => {
    const scene = followingScene({ height: 2_000, ground: groundOf });
    scene.globe = scene._globe = {
      show: true,
      getHeight: () => 10,
      _surface: { updateHeight: () => () => {} },
    };
    return scene;
  };
  for (const height of [2_000, 20_000]) {
    const scene = shown();
    scene.frameAt(-74.02, height);
    let t = 0;
    reuseEyeGroundHeight(scene, () => t);
    useTerrainFloor(scene, terrainFloor());
    const at = scene.reads;
    for (let i = 1; i <= 20; i++) {
      t += 600;
      scene.tileLoads();
      scene.frameAt(-74.02 + i * 0.0006, height);
    }
    if (height === 2_000) assert.ok(scene.reads - at >= 38);
    else assert.ok(scene.reads - at <= 2);
  }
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
    }
    assert.ok(scene.reads - at >= 28, JSON.stringify(Object.keys(variant)));
  }
});

test('a terrain floor no longer used leaves the reads to Cesium again', () => {
  const scene = followingScene({ height: 2_000, ground: groundOf });
  scene.frameAt(-74.02, 2_000);
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  const stop = useTerrainFloor(scene, terrainFloor());
  const pan = (from) => {
    const at = scene.reads;
    for (let i = 1; i <= 20; i++) {
      t += 600;
      scene.tileLoads();
      scene.frameAt(from + i * 0.0006, 2_000);
    }
    return scene.reads - at;
  };
  assert.ok(pan(-74.02) <= 2);
  stop();
  assert.equal(pan(-74.0), 40, 'a read and its follow each frame');
});

test('above the ceilings tile loads read nothing, and the first frame below follows again', () => {
  const scene = followingScene({ height: 1_500_000, ground: 0 });
  // Cesium's own first frames, before a controller: a read and its follow.
  scene.frameAt(0, 1_500_000, 0);
  scene.frameAt(0.1, 1_500_000, 0);
  scene.frameAt(0.1, 1_500_000, 0);
  assert.equal(scene.follows(), 1);
  const at = scene.reads;
  let t = 0;
  reuseEyeGroundHeight(scene, () => t);
  // Moving, then still: tiles load under both.
  for (let i = 0; i < 60; i++) {
    t += 16;
    scene.tileLoads();
    scene.frameAt(i < 30 ? 0.1 + i * 0.1 : 3, 1_500_000, 0);
  }
  // Until Cesium has marked the camera moved its follow reads as before:
  // the two frames before the first it marks.
  assert.equal(scene.reads, at + 2);
  assert.equal(scene.follows(), 0);
  assert.equal(scene._cameraUnderground, false);
  // Below Earth's ceiling, with no floor known: the first frame there
  // reads afresh and follows.
  const below = scene.reads;
  scene.frameAt(3, EARTH_GROUND_CEILING_M - 1, 0);
  assert.equal(scene.reads, below + 1, 'a fresh read below');
  scene.frameAt(3, EARTH_GROUND_CEILING_M - 1, 0);
  assert.equal(scene.reads, below + 1);
  assert.equal(scene.follows(), 1, 'and its follow');
  scene.tileLoads();
  scene.frameAt(3, EARTH_GROUND_CEILING_M - 1, 0);
  assert.equal(scene.reads, below + 2, 'which tile loads read again');
});
