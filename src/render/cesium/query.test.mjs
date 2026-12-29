import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { bindRenderer, drawOf, findQuery, queryOf } from '../rendererOf.js';
import './query.js';

/**
 * A viewer's scene with what the draw and query ports touch: primitives,
 * frame events, picks, and height samples that record what they see
 * through.
 */
function fakeViewer() {
  const added = [];
  const sampled = [];
  const scene = {
    added,
    sampled,
    preRender: new Cesium.Event(),
    postRender: new Cesium.Event(),
    frameState: { mode: Cesium.SceneMode.SCENE3D },
    camera: {
      positionWC: new Cesium.Cartesian3(2e7, 0, 0),
      pickEllipsoid: (s) =>
        s.x === 50 && s.y === 50 ? new Cesium.Cartesian3(6378137, 0, 0) : null,
    },
    primitives: {
      add: (primitive) => (added.push(primitive), primitive),
      remove: (primitive) => {
        const at = added.indexOf(primitive);
        if (at >= 0) added.splice(at, 1);
        return at >= 0;
      },
      length: 0,
    },
    picked: undefined,
    pick() {
      return this.picked;
    },
    drillPick() {
      return this.picked ? [this.picked] : [];
    },
    sampleHeightSupported: true,
    sampleHeight(carto, exclude) {
      sampled.push(exclude);
      return 12;
    },
    updateHeight: () => () => {},
    getHeight: () => undefined,
    requestRender() {},
    isDestroyed: () => false,
  };
  return { scene };
}

test('a viewer of its own, with no renderer bound, is queried through a built port over its draw sets', () => {
  const viewer = fakeViewer();
  const { scene } = viewer;
  const query = queryOf(viewer);
  assert.equal(findQuery(viewer), query, 'one per viewer');

  const ground = drawOf(viewer).points({
    id: 'mine',
    includeInHeightQueries: true,
  });
  ground.set([
    { id: 'a', pos: { lon: 0, lat: 0 }, pixelSize: 4, meta: { n: 1 } },
  ]);
  const other = drawOf(viewer).points({ id: 'theirs' });
  other.set([{ id: 'b', pos: { lon: 1, lat: 0 }, pixelSize: 4 }]);
  const idsOf = (exclude) => exclude.map((id) => `${id.set}:${id.id}`).sort();

  // Heights see through the sets not drawn as ground, and those excluded.
  assert.equal(query.sampleHeightNow({ lon: 0, lat: 0 }), 12);
  assert.deepEqual(idsOf(scene.sampled.at(-1)), ['theirs:b']);
  query.sampleHeightNow({ lon: 0, lat: 0 }, { exclude: ['mine'] });
  assert.deepEqual(idsOf(scene.sampled.at(-1)), ['mine:a', 'theirs:b']);

  // Picks name the set's item.
  scene.picked = { id: scene.added[0].get(0).id };
  assert.deepEqual(query.pick(5, 5), {
    set: 'mine',
    id: 'a',
    meta: { n: 1 },
    surface: false,
  });

  // The screen centre's ellipsoid point, and the horizon from the eye.
  assert.deepEqual(query.pickEllipsoid(50, 50), { x: 6378137, y: 0, z: 0 });
  assert.equal(query.pickEllipsoid(0, 0), null);
  assert.equal(query.isOccluded({ x: 6378137, y: 0, z: 0 }), false);
  assert.equal(query.isOccluded({ x: -6378137, y: 0, z: 0 }), true);
  // isOccludedAt, of a point given in numbers, answers as isOccluded.
  for (const p of [
    { x: 6378137, y: 0, z: 0 },
    { x: -6378137, y: 0, z: 0 },
    { x: 0, y: 6378137, z: 1000 },
    { x: 1e7, y: -3e6, z: 2e6 },
  ])
    assert.equal(
      query.isOccludedAt(Float64Array.of(p.x, p.y, p.z)),
      query.isOccluded(p),
    );
  // The horizon follows the eye, asked first by numbers.
  Cesium.Cartesian3.fromElements(-2e7, 0, 0, scene.camera.positionWC);
  assert.equal(query.isOccludedAt(Float64Array.of(6378137, 0, 0)), true);
  assert.equal(query.isOccludedAt(Float64Array.of(-6378137, 0, 0)), false);
  assert.equal(query.isOccluded({ x: 6378137, y: 0, z: 0 }), true);
  assert.equal(query.isOccluded({ x: -6378137, y: 0, z: 0 }), false);
  Cesium.Cartesian3.fromElements(2e7, 0, 0, scene.camera.positionWC);

  // A renderer bound later answers new callers.
  const unbind = bindRenderer(viewer, { query: { id: 'renderer' } });
  assert.equal(findQuery(viewer).id, 'renderer');
  unbind();
  assert.notEqual(findQuery(viewer), query, 'built again once unbound');
  ground.dispose();
  other.dispose();
});

test('terrain heights answer without depth textures; the drawn surface does not', () => {
  const viewer = fakeViewer();
  viewer.scene.sampleHeightSupported = false;
  viewer.scene.globe = { getHeight: () => 2600 };
  const query = queryOf(viewer);
  const point = { lon: 1, lat: 2 };
  assert.equal(query.sampleHeightNow(point, { against: 'terrain' }), 2600);
  assert.equal(query.sampleHeightNow(point), null);
});

test('the surface, when the globe is all of it, is the terrain’s height, read without a depth sample', () => {
  const viewer = fakeViewer();
  const { scene } = viewer;
  scene.globe = { show: true, getHeight: () => 2600 };
  // The scene's primitives, readable as Cesium's are.
  const held = [];
  scene.primitives.get = (i) => held[i];
  Object.defineProperty(scene.primitives, 'length', { get: () => held.length });
  const query = queryOf(viewer);
  const point = { lon: 1, lat: 2 };
  const samples = () => scene.sampled.length;

  // Lines and models over the globe are not ground: the globe answers.
  held.push({ show: true });
  assert.equal(query.sampleHeightNow(point), 2600);
  assert.equal(samples(), 0);

  // A shown tileset is surface the globe does not know: sampled.
  const tileset = Object.create(Cesium.Cesium3DTileset.prototype);
  Object.defineProperty(tileset, 'show', { value: true, writable: true });
  held.push(tileset);
  assert.equal(query.sampleHeightNow(point), 12);
  assert.equal(samples(), 1);
  tileset.show = false;
  assert.equal(query.sampleHeightNow(point), 2600);
  assert.equal(samples(), 1);

  // A tileset held in a collection counts too.
  held.pop();
  const collection = new Cesium.PrimitiveCollection({
    destroyPrimitives: false,
  });
  tileset.show = true;
  collection.add(tileset);
  held.push(collection);
  assert.equal(query.sampleHeightNow(point), 12);
  assert.equal(samples(), 2);
  held.pop();

  // A set drawn as ground is sampled, unless the caller sees through it.
  const ground = drawOf(viewer).points({
    id: 'ground',
    includeInHeightQueries: true,
  });
  ground.set([{ id: 'a', pos: { lon: 0, lat: 0 }, pixelSize: 4 }]);
  held.push(...scene.added);
  assert.equal(query.sampleHeightNow(point), 12);
  assert.equal(samples(), 3);
  assert.equal(query.sampleHeightNow(point, { exclude: ['ground'] }), 2600);
  assert.equal(samples(), 3);

  // Against tiles, or with the globe hidden, the scene is sampled.
  ground.dispose();
  query.sampleHeightNow(point, { against: 'tiles' });
  assert.equal(samples(), 4);
  scene.globe.show = false;
  query.sampleHeightNow(point);
  assert.equal(samples(), 5);
});

test('nothing to query, no port', () => {
  assert.equal(findQuery({ scene: {} }), null);
  assert.throws(() => queryOf({ scene: {} }), /no renderer to query/);
  assert.throws(
    () => queryOf({ scene: {}, isDestroyed: () => true }),
    /destroyed/,
  );
});

test('a query port built before its viewer can draw sees the sets drawn later, and goes with the viewer', () => {
  const viewer = fakeViewer();
  const { scene } = viewer;
  const primitives = scene.primitives;
  scene.primitives = undefined;
  const query = queryOf(viewer);
  assert.equal(query.pick(5, 5)?.set, undefined, 'nothing drawn yet');
  scene.primitives = primitives;
  const set = drawOf(viewer).points({ id: 'later' });
  set.set([{ id: 'a', pos: { lon: 0, lat: 0 }, pixelSize: 4 }]);
  scene.picked = { id: scene.added[0].get(0).id };
  assert.equal(query.pick(5, 5)?.set, 'later', 'its sets are picked');
  query.sampleHeightNow({ lon: 0, lat: 0 }, { exclude: ['later'] });
  assert.deepEqual(
    scene.sampled.at(-1).map((id) => id.set),
    ['later'],
    'and seen through',
  );
  set.dispose();
  viewer.isDestroyed = () => true;
  assert.equal(findQuery(viewer), null, 'gone with its viewer');
});

test('a height sample hides the sets it sees through for that sample alone', () => {
  const viewer = fakeViewer();
  const { scene } = viewer;
  const shownWhileSampling = [];
  scene.sampleHeight = (carto, exclude) => {
    scene.sampled.push(exclude);
    shownWhileSampling.push(scene.added.map((host) => host.show));
    return 12;
  };
  const query = queryOf(viewer);
  const ground = drawOf(viewer).points({
    id: 'ground',
    includeInHeightQueries: true,
  });
  ground.set([{ id: 'a', pos: { lon: 0, lat: 0 }, pixelSize: 4 }]);
  const markers = drawOf(viewer).points({ id: 'markers' });
  markers.set([{ id: 'b', pos: { lon: 1, lat: 0 }, pixelSize: 4 }]);
  const hidden = drawOf(viewer).points({ id: 'hidden' });
  hidden.set([{ id: 'c', pos: { lon: 2, lat: 0 }, pixelSize: 4 }]);
  hidden.show = false;
  const [groundHost, markersHost, hiddenHost] = scene.added;

  assert.equal(query.sampleHeightNow({ lon: 0, lat: 0 }), 12);
  assert.deepEqual(
    shownWhileSampling.at(-1),
    [true, false, false],
    'the markers are hidden while it samples, the ground is not',
  );
  assert.deepEqual(
    scene.sampled
      .at(-1)
      .map((id) => id.set)
      .sort(),
    ['hidden', 'markers'],
    'and their items are still seen through',
  );
  assert.equal(groundHost.show, true);
  assert.equal(markersHost.show, true, 'shown again after');
  assert.equal(hiddenHost.show, false, 'a hidden set stays hidden');

  query.sampleHeightNow({ lon: 0, lat: 0 }, { exclude: ['ground'] });
  assert.deepEqual(shownWhileSampling.at(-1), [false, false, false]);
  assert.deepEqual(
    scene.added.map((host) => host.show),
    [true, true, false],
  );

  const out = [
    query.sampleHeightNow({ lon: 0, lat: 0 }),
    query.sampleHeightNow({ lon: 1, lat: 0 }),
  ];
  assert.deepEqual(out, [12, 12]);
  assert.deepEqual(shownWhileSampling.slice(-2), [
    [true, false, false],
    [true, false, false],
  ]);
  assert.deepEqual(
    scene.added.map((host) => host.show),
    [true, true, false],
  );

  // A sample that throws is a miss, and shows them again.
  scene.sampleHeight = () => {
    throw new Error('lost context');
  };
  assert.equal(query.sampleHeightNow({ lon: 0, lat: 0 }), null);
  assert.deepEqual(
    scene.added.map((host) => host.show),
    [true, true, false],
  );

  // Terrain samples render nothing, so they hide nothing.
  const before = shownWhileSampling.length;
  scene.globe = { getHeight: () => 5 };
  query.sampleHeightNow({ lon: 0, lat: 0 }, { against: 'terrain' });
  assert.equal(shownWhileSampling.length, before);
  ground.dispose();
  markers.dispose();
  hidden.dispose();
});

test('hiding the sets seen through answers as seeing through their items did, nested samples too', () => {
  const viewer = fakeViewer();
  const { scene } = viewer;
  const query = queryOf(viewer);
  const ground = drawOf(viewer).points({
    id: 'ground',
    includeInHeightQueries: true,
  });
  ground.set([{ id: 'a', pos: { lon: 0, lat: 0 }, pixelSize: 4 }]);
  const markers = drawOf(viewer).points({ id: 'markers' });
  markers.set([{ id: 'b', pos: { lon: 0, lat: 0 }, pixelSize: 4 }]);
  const [groundHost, markersHost] = scene.added;
  // The first thing drawn and not seen through answers: the markers at
  // 100 m, the ground at 50 m, else the surface at 12 m.
  const sees = (host, set, exclude) =>
    host.show && !exclude.some((id) => id.set === set);
  let nested = null;
  scene.sampleHeight = (carto, exclude) => {
    const inner = nested?.();
    nested = null;
    if (inner !== undefined) scene.inner = inner;
    if (sees(markersHost, 'markers', exclude)) return 100;
    if (sees(groundHost, 'ground', exclude)) return 50;
    return 12;
  };

  assert.equal(query.sampleHeightNow({ lon: 0, lat: 0 }), 50);
  assert.equal(
    query.sampleHeightNow({ lon: 0, lat: 0 }, { exclude: ['ground'] }),
    12,
  );
  // A sample inside one that hid the ground sees it, and leaves it hidden
  // for the outer one.
  nested = () => query.sampleHeightNow({ lon: 0, lat: 0 });
  assert.equal(
    query.sampleHeightNow({ lon: 0, lat: 0 }, { exclude: ['ground'] }),
    12,
  );
  assert.equal(scene.inner, 50);
  assert.deepEqual(
    [groundHost.show, markersHost.show],
    [true, true],
    'all shown after',
  );
  ground.dispose();
  markers.dispose();
});

test('a canvas with no size has no pick ray: null, not a throw', () => {
  const viewer = fakeViewer();
  const { scene } = viewer;
  scene.mode = Cesium.SceneMode.SCENE3D;
  scene.canvas = { clientWidth: 0, clientHeight: 0 };
  Object.assign(scene.camera, {
    frustum: new Cesium.PerspectiveFrustum({ fov: 1, aspectRatio: 1 }),
    directionWC: new Cesium.Cartesian3(-1, 0, 0),
    rightWC: new Cesium.Cartesian3(0, 1, 0),
    upWC: new Cesium.Cartesian3(0, 0, 1),
  });
  const query = queryOf(viewer);
  assert.equal(query.pickRay(0, 0), null);
  scene.canvas = { clientWidth: 100, clientHeight: 100 };
  const ray = query.pickRay(50, 50);
  assert.deepEqual(ray.origin, { x: 2e7, y: 0, z: 0 });
  assert.ok(Math.abs(ray.direction.x + 1) < 1e-9);
});

test('projectMany in 3D puts every point where worldToWindowCoordinates does, bit for bit', async () => {
  const { headlessCamera } = await import('./cameraGoldens.js');
  const { scene, camera } = headlessCamera();
  const viewer = { scene: Object.assign(fakeViewer().scene, scene) };
  const query = queryOf(viewer);
  // A seeded spread: points on and above the globe all round it, some
  // behind the camera.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const views = [
    [-122.4, 37.8, 15_000_000, 0, -90],
    [1.4, 51.0, 150_000, 30, -35],
    [103.8, 1.2, 4_000, 200, -8],
  ];
  for (const [lon, lat, height, heading, pitch] of views) {
    camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(lon, lat, height),
      orientation: {
        heading: Cesium.Math.toRadians(heading),
        pitch: Cesium.Math.toRadians(pitch),
      },
    });
    const points = [];
    for (let i = 0; i < 2000; i += 1) {
      const p = Cesium.Cartesian3.fromDegrees(
        lon + (random() - 0.5) * (height > 1e6 ? 360 : 4),
        Math.max(
          -89,
          Math.min(89, lat + (random() - 0.5) * (height > 1e6 ? 180 : 3)),
        ),
        random() * 12_000,
      );
      points.push(p.x, p.y, p.z);
    }
    // Behind the camera: nothing to project.
    for (const back of [10, 1_000, 100_000]) {
      const p = Cesium.Cartesian3.add(
        camera.positionWC,
        Cesium.Cartesian3.multiplyByScalar(
          camera.directionWC,
          -back,
          new Cesium.Cartesian3(),
        ),
        new Cesium.Cartesian3(),
      );
      points.push(p.x, p.y, p.z);
    }
    const source = new Float64Array(points);
    const out = new Float64Array((source.length / 3) * 2);
    query.projectMany(source, out);
    let shown = 0;
    for (let k = 0; k < source.length / 3; k += 1) {
      const w = Cesium.SceneTransforms.worldToWindowCoordinates(
        viewer.scene,
        new Cesium.Cartesian3(
          source[k * 3],
          source[k * 3 + 1],
          source[k * 3 + 2],
        ),
      );
      const x = w ? w.x : NaN;
      const y = w ? w.y : NaN;
      assert.ok(
        Object.is(out[k * 2], x),
        `x of point ${k}: ${out[k * 2]} vs ${x}`,
      );
      assert.ok(
        Object.is(out[k * 2 + 1], y),
        `y of point ${k}: ${out[k * 2 + 1]} vs ${y}`,
      );
      if (Number.isFinite(x)) shown += 1;
    }
    assert.ok(
      shown > 0 && shown < source.length / 3,
      'some points project, some do not',
    );
  }
});

test('projectMany takes the batch path only in 3D, and matches Cesium under an orthographic frustum too', async () => {
  const { headlessCamera } = await import('./cameraGoldens.js');
  const { scene, camera } = headlessCamera();
  const viewer = { scene: Object.assign(fakeViewer().scene, scene) };
  const query = queryOf(viewer);
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(1.4, 51, 200_000),
  });
  const points = [];
  for (let i = 0; i < 50; i += 1) {
    const p = Cesium.Cartesian3.fromDegrees(
      1.4 + (i % 10) * 0.2 - 1,
      51 + Math.floor(i / 10) * 0.2 - 0.5,
      0,
    );
    points.push(p.x, p.y, p.z);
  }
  const source = new Float64Array(points);
  const transforms = Cesium.SceneTransforms;
  const original = transforms.worldToWindowCoordinates;
  let perPoint = 0;
  transforms.worldToWindowCoordinates = (...args) => {
    perPoint += 1;
    return original(...args);
  };
  try {
    const expected = (out) => {
      for (let k = 0; k < source.length / 3; k += 1) {
        const w = original(
          viewer.scene,
          new Cesium.Cartesian3(
            source[k * 3],
            source[k * 3 + 1],
            source[k * 3 + 2],
          ),
        );
        assert.ok(Object.is(out[k * 2], w ? w.x : NaN), `x of point ${k}`);
        assert.ok(Object.is(out[k * 2 + 1], w ? w.y : NaN), `y of point ${k}`);
      }
    };
    const out = new Float64Array((source.length / 3) * 2);
    query.projectMany(source, out);
    assert.equal(perPoint, 0, 'in 3D no point goes through the per-point call');
    expected(out);

    const perspective = camera.frustum;
    const ortho = new Cesium.OrthographicFrustum({
      width: 400_000,
      aspectRatio: perspective.aspectRatio,
      near: 1,
      far: 1e8,
    });
    camera.frustum = ortho;
    const outOrtho = new Float64Array(out.length);
    query.projectMany(source, outOrtho);
    assert.equal(perPoint, 0);
    expected(outOrtho);
    camera.frustum = perspective;

    // The stand-in scene has no map projection: only count the calls.
    transforms.worldToWindowCoordinates = () => {
      perPoint += 1;
      return undefined;
    };
    viewer.scene.frameState.mode = Cesium.SceneMode.SCENE2D;
    query.projectMany(source, new Float64Array(out.length));
    assert.equal(
      perPoint,
      source.length / 3,
      'in 2D every point goes through Cesium',
    );
  } finally {
    transforms.worldToWindowCoordinates = original;
    viewer.scene.frameState.mode = Cesium.SceneMode.SCENE3D;
  }
});

test("isOccludedAt answers as Cesium's EllipsoidalOccluder for eyes and points of every kind", () => {
  const viewer = fakeViewer();
  const { scene } = viewer;
  const query = queryOf(viewer);
  const ellipsoid = scene.globe?.ellipsoid ?? Cesium.Ellipsoid.WGS84;
  let seed = 3;
  const random = () =>
    (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const R = 6378137;
  const onSphere = (radius) => {
    const z = 2 * random() - 1;
    const a = 2 * Math.PI * random();
    const r = Math.sqrt(1 - z * z) * radius;
    return new Cesium.Cartesian3(r * Math.cos(a), r * Math.sin(a), z * radius);
  };
  let checked = 0;
  let occluded = 0;
  const h = new Float64Array(7);
  // Eyes from below the surface to far out; points on, under and above it,
  // many of them near the limb.
  for (const eyeRadius of [
    R * 0.999,
    R + 300,
    R + 2e4,
    R * 1.5,
    R * 4,
    R * 60,
  ]) {
    for (let e = 0; e < 12; e++) {
      const eye = onSphere(eyeRadius);
      Cesium.Cartesian3.clone(eye, scene.camera.positionWC);
      const reference = new Cesium.EllipsoidalOccluder(ellipsoid, eye);
      for (let k = 0; k < 300; k++) {
        const point = onSphere(
          R * (0.998 + 0.006 * random()) + (k % 7 === 0 ? 1e6 : 0),
        );
        const want = !reference.isPointVisible(point);
        const xyz = Float64Array.of(point.x, point.y, point.z);
        assert.equal(
          query.isOccludedAt(xyz),
          want,
          `eye ${eyeRadius} ${e} point ${k}`,
        );
        assert.equal(query.isOccluded(point), want);
        // Its numbers, the same sums worked by a caller: the same answer.
        assert.equal(query.horizonInto(h), true);
        const tx = xyz[0] * h[0] - h[3];
        const ty = xyz[1] * h[1] - h[4];
        const tz = xyz[2] * h[2] - h[5];
        const dot = -(tx * h[3] + ty * h[4] + tz * h[5]);
        assert.equal(
          h[6] < 0
            ? dot > 0
            : dot > h[6] && (dot * dot) / (tx * tx + ty * ty + tz * tz) > h[6],
          want,
        );
        checked++;
        if (want) occluded++;
      }
    }
  }
  assert.ok(
    occluded > checked * 0.2 && occluded < checked * 0.8,
    `${occluded} of ${checked}`,
  );
  // The eye moved and asked first by point (`isOccluded` rebuilds the
  // occluder), then by numbers; and a globe of another ellipsoid.
  const mars = new Cesium.Ellipsoid(3396190, 3396190, 3376200);
  for (const [globe, radius] of [
    [undefined, R],
    [{ ellipsoid: mars }, 3396190],
  ]) {
    scene.globe = globe;
    const shape = globe?.ellipsoid ?? Cesium.Ellipsoid.WGS84;
    for (let e = 0; e < 20; e++) {
      const eye = onSphere(radius * (1.01 + random()));
      Cesium.Cartesian3.clone(eye, scene.camera.positionWC);
      const reference = new Cesium.EllipsoidalOccluder(shape, eye);
      const first = onSphere(radius);
      assert.equal(query.isOccluded(first), !reference.isPointVisible(first));
      for (let k = 0; k < 100; k++) {
        const point = onSphere(radius * (0.999 + 0.002 * random()));
        assert.equal(
          query.isOccludedAt(Float64Array.of(point.x, point.y, point.z)),
          !reference.isPointVisible(point),
          `globe ${radius} eye ${e} point ${k}`,
        );
      }
    }
  }
  scene.globe = undefined;
});
