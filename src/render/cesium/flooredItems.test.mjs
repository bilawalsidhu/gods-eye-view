// Clamped points and icons given a floor: on the floor while the eye is far,
// clamped as Cesium clamps them once it is near, switched in place.
//
// Run with: npm test
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from './draw.js';
import {
  createFlooredItems,
  FLOOR_BLEND_MS,
  FLOOR_FAR_M,
  FLOOR_NEAR_M,
} from './flooredItems.js';

const H = Cesium.HeightReference;
const referenceOf = (height) =>
  height === 'relativeGround' ? H.RELATIVE_TO_GROUND : H.CLAMP_TO_GROUND;

/** An eye `metres` straight above (lon, lat) at `floor`. */
const eyeAbove = (lon, lat, floor, metres) =>
  Cesium.Cartesian3.fromDegrees(lon, lat, floor + metres);

/**
 * A scene with what floored items touch: its camera's eye, height reads
 * (counted) and follows of the ground.
 */
function fakeScene({ eye, ground = 87 } = {}) {
  const scene = {
    camera: { positionWC: eye ?? new Cesium.Cartesian3(2e7, 0, 0) },
    ground,
    reads: [],
    follows: [],
    getHeight(cartographic, reference) {
      scene.reads.push(reference);
      return typeof scene.ground === 'function'
        ? scene.ground(cartographic)
        : scene.ground;
    },
    updateHeight(cartographic, callback, reference) {
      const follow = { cartographic, callback, reference, live: true };
      scene.follows.push(follow);
      return () => {
        follow.live = false;
      };
    },
    requestRender() {},
  };
  return scene;
}

/** A set's handle that keeps what it is handed. */
function fakeHandle() {
  const calls = [];
  const items = new Map();
  return {
    calls,
    items,
    handle: {
      set(list) {
        calls.push(['set', list]);
        items.clear();
        for (const item of list) items.set(item.id, item);
      },
      upsert(list, options) {
        // A copy: a frame's list is reused once written.
        calls.push(['upsert', [...list], options]);
        for (const item of list) items.set(item.id, item);
      },
      remove(ids) {
        calls.push(['remove', ids]);
        for (const id of ids) items.delete(id);
      },
      clear() {
        calls.push(['clear']);
        items.clear();
      },
      setOptions(options) {
        calls.push(['setOptions', options]);
      },
      dispose() {
        calls.push(['dispose']);
      },
    },
  };
}

function floored(scene) {
  const port = createFlooredItems({ scene, blendMs: 0 });
  const inner = fakeHandle();
  const handle = port.wrap(inner.handle, referenceOf);
  return { port, handle, ...inner };
}

const pin = (id, lon, lat, floor, extra = {}) => ({
  id,
  pos: { lon, lat, height: floor },
  height: 'clampGround',
  floor,
  pixelSize: 9,
  color: '#fff',
  disableDepthTest: Number.POSITIVE_INFINITY,
  ...extra,
});

const live = (scene) => scene.follows.filter((follow) => follow.live);

test('far from the eye, a floored item stands at its floor, unclamped, and reads nothing', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 120, 20_000) });
  const { handle, items } = floored(scene);
  handle.set([pin('a', 10, 20, 120)]);
  const item = items.get('a');
  assert.equal(item.height, 'absolute', 'a fixed height');
  assert.deepEqual(item.pos, { lon: 10, lat: 20, height: 120 });
  assert.equal('floor' in item, false, 'handed on without its floor');
  assert.equal(item.disableDepthTest, Number.POSITIVE_INFINITY, 'on top');
  assert.equal(item.pixelSize, 9, 'its look as given');
  assert.equal(scene.reads.length, 0, 'no read');
  assert.equal(scene.follows.length, 0, 'no follow');
});

test('near the eye, a floored item stands exactly where the clamp puts it, and follows the ground', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 120, 300), ground: 87.25 });
  const { port, handle, items, calls } = floored(scene);
  handle.set([pin('a', 10, 20, 120)]);
  const item = items.get('a');
  assert.equal(item.height, 'absolute');
  assert.deepEqual(item.pos, { lon: 10, lat: 20, height: 87.25 }, 'clamped');
  assert.deepEqual(scene.reads, [H.CLAMP_TO_GROUND], 'one read, as a clamp');
  assert.equal(live(scene).length, 1, 'and its follow');
  assert.equal(live(scene)[0].reference, H.CLAMP_TO_GROUND);
  // A tile loads under it: the follow answers, and the next frame moves it.
  const follow = live(scene)[0];
  follow.callback(new Cesium.Cartographic(0, 0, 91.5));
  calls.length = 0;
  port.beforeRender();
  assert.deepEqual(
    calls.map(([name]) => name),
    ['upsert'],
  );
  assert.equal(items.get('a').pos.height, 91.5, 'on the ground that loaded');
  // The same item written again where it stood: no new read.
  handle.set([pin('a', 10, 20, 120, { color: '#000' })]);
  assert.equal(scene.reads.length, 1);
  assert.equal(items.get('a').pos.height, 91.5);
  assert.equal(items.get('a').color, '#000');
});

test('near, a read that finds no ground leaves the item at its floor', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 120, 300), ground: null });
  const { handle, items } = floored(scene);
  handle.set([pin('a', 10, 20, 120)]);
  assert.equal(items.get('a').pos.height, 120);
});

test('an item relative to the ground stands its height above the floor, or above the clamped ground', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 120, 20_000), ground: 80 });
  const { port, handle, items } = floored(scene);
  const ring = {
    ...pin('r', 10, 20, 120),
    pos: { lon: 10, lat: 20, height: 15 },
    height: 'relativeGround',
  };
  handle.set([ring]);
  assert.equal(items.get('r').pos.height, 135, 'floor + 15 m');
  scene.camera.positionWC = eyeAbove(10, 20, 120, 400);
  port.beforeRender();
  assert.equal(items.get('r').pos.height, 95, 'ground + 15 m');
  assert.deepEqual(scene.reads, [H.RELATIVE_TO_GROUND]);
});

test('the switch holds within its band: near below FLOOR_NEAR_M, far past FLOOR_FAR_M', () => {
  const at = (metres) => eyeAbove(10, 20, 120, metres);
  const scene = fakeScene({ eye: at(FLOOR_FAR_M + 500), ground: 100 });
  const { port, handle, items } = floored(scene);
  handle.set([pin('a', 10, 20, 120)]);
  const heightAt = (metres) => {
    scene.camera.positionWC = at(metres);
    port.beforeRender();
    return items.get('a').pos.height;
  };
  assert.equal(items.get('a').pos.height, 120, 'far');
  assert.equal(heightAt((FLOOR_NEAR_M + FLOOR_FAR_M) / 2), 120, 'still far');
  assert.equal(heightAt(FLOOR_NEAR_M + 1), 120, 'still far at the edge');
  assert.equal(scene.reads.length, 0);
  assert.equal(heightAt(FLOOR_NEAR_M - 1), 100, 'near');
  assert.equal(scene.reads.length, 1);
  assert.equal(heightAt((FLOOR_NEAR_M + FLOOR_FAR_M) / 2), 100, 'still near');
  assert.equal(heightAt(FLOOR_FAR_M - 1), 100, 'still near at the edge');
  assert.equal(heightAt(FLOOR_NEAR_M - 500), 100);
  assert.equal(scene.reads.length, 1, 'no read while it stays near');
  assert.equal(heightAt(FLOOR_FAR_M + 1), 120, 'far again');
  assert.equal(live(scene).length, 0, 'its follow gone');
  assert.equal(scene.reads.length, 1, 'going far reads nothing');
  assert.equal(heightAt((FLOOR_NEAR_M + FLOOR_FAR_M) / 2), 120, 'far');
  assert.equal(scene.reads.length, 1);
});

test('a switch moves each item where it is drawn: written in place, never set, removed or cleared, shown throughout', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 120, 20_000), ground: 90 });
  const { port, handle, items, calls } = floored(scene);
  const list = [
    pin('a', 10, 20, 120),
    pin('b', 10.001, 20, 121),
    { id: 'plain', pos: { lon: 0, lat: 0 }, pixelSize: 4, color: '#fff' },
  ];
  handle.set(list);
  calls.length = 0;
  scene.camera.positionWC = eyeAbove(10, 20, 120, 500);
  port.beforeRender();
  assert.equal(calls.length, 1, 'one write');
  const [name, written] = calls[0];
  assert.equal(name, 'upsert', 'in place');
  assert.deepEqual(written.map((item) => item.id).sort(), ['a', 'b']);
  for (const item of written) {
    assert.equal(item.show, undefined, 'shown as it was');
    assert.equal(item.pos.height, 90);
  }
  assert.equal(items.size, 3, 'every item still there');
  calls.length = 0;
  scene.camera.positionWC = eyeAbove(10, 20, 120, 20_000);
  port.beforeRender();
  assert.deepEqual(
    calls.map(([call]) => call),
    ['upsert'],
  );
  assert.equal(items.get('a').pos.height, 120);
  assert.equal(items.get('b').pos.height, 121);
  // A still eye: nothing to do.
  calls.length = 0;
  port.beforeRender();
  assert.equal(calls.length, 0);
});

test('coming near reads once for each item that comes near, and only those', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 20_000) });
  const { port, handle } = floored(scene);
  handle.set([
    pin('near-1', 10, 20, 100),
    pin('near-2', 10.002, 20, 100),
    pin('near-3', 10, 20.002, 100),
    // About 11 km away.
    pin('far-1', 10.1, 20, 100),
    pin('far-2', 10, 20.1, 100),
  ]);
  assert.equal(scene.reads.length, 0);
  scene.camera.positionWC = eyeAbove(10, 20, 100, 600);
  port.beforeRender();
  assert.equal(scene.reads.length, 3, 'the burst: one read per near item');
  assert.equal(live(scene).length, 3);
  scene.camera.positionWC = eyeAbove(10, 20, 100, 20_000);
  port.beforeRender();
  assert.equal(scene.reads.length, 3, 'nothing read going far');
  assert.equal(live(scene).length, 0);
});

test('items not floored pass through as given', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300) });
  const { handle, items } = floored(scene);
  const clamped = { ...pin('c', 10, 20, 100) };
  delete clamped.floor;
  const absolute = { ...pin('d', 10, 20, 100), height: 'absolute' };
  handle.set([clamped, absolute]);
  assert.equal(items.get('c'), clamped, 'clamped at any distance');
  assert.equal(items.get('d'), absolute);
  assert.equal(scene.reads.length, 0);
});

test('an item gone, or moved, lets its follow go', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300) });
  const { handle } = floored(scene);
  handle.set([pin('a', 10, 20, 100), pin('b', 10.001, 20, 100)]);
  assert.equal(live(scene).length, 2);
  handle.set([pin('a', 10, 20, 100)]);
  assert.equal(live(scene).length, 1, 'b left the set');
  handle.upsert([pin('a', 10.0005, 20, 100)]);
  assert.equal(live(scene).length, 1, 'a moved: followed where it is');
  assert.equal(scene.follows.length, 3);
  handle.remove(['a']);
  assert.equal(live(scene).length, 0);
  handle.upsert([pin('c', 10, 20, 100)]);
  handle.clear();
  assert.equal(live(scene).length, 0);
  handle.upsert([pin('d', 10, 20, 100)]);
  handle.dispose();
  assert.equal(live(scene).length, 0);
});

test('an item at an ECEF position is placed by its longitude and latitude', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 20_000) });
  const { handle, items } = floored(scene);
  const ecef = Cesium.Cartesian3.fromDegrees(10, 20, 100);
  handle.set([
    { ...pin('a', 0, 0, 100), pos: { x: ecef.x, y: ecef.y, z: ecef.z } },
  ]);
  const { pos } = items.get('a');
  assert.ok(Math.abs(pos.lon - 10) < 1e-9);
  assert.ok(Math.abs(pos.lat - 20) < 1e-9);
  assert.equal(pos.height, 100);
});

/** A scene with what the draw port touches, and a movable eye. */
function drawScene(eye) {
  const added = [];
  const scene = {
    ...fakeScene({ eye, ground: 90 }),
    added,
    postRender: new Cesium.Event(),
    preRender: new Cesium.Event(),
    frameState: { mode: Cesium.SceneMode.SCENE3D },
    primitives: {
      add: (primitive) => (added.push(primitive), primitive),
      remove: (primitive) => {
        const at = added.indexOf(primitive);
        if (at >= 0) added.splice(at, 1);
        return at >= 0;
      },
      length: 0,
    },
    isDestroyed: () => false,
  };
  // The spread copied the methods; the reads and follows are this scene's.
  scene.getHeight = function (cartographic, reference) {
    this.reads.push(reference);
    return this.ground;
  };
  scene.updateHeight = function (cartographic, callback, reference) {
    const follow = { cartographic, callback, reference, live: true };
    this.follows.push(follow);
    return () => {
      follow.live = false;
    };
  };
  return scene;
}

const heightOf = (position) =>
  Cesium.Cartographic.fromCartesian(position).height;

test('a follow pending for an item moved since writes nothing over it', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const { port, handle, items } = floored(scene);
  handle.set([pin('a', 10, 20, 100)]);
  live(scene)[0].callback(new Cesium.Cartographic(0, 0, 95));
  handle.upsert([pin('a', 10.001, 20, 100)]);
  port.beforeRender();
  assert.equal(items.get('a').pos.lon, 10.001, 'where it was moved to');
  assert.equal(items.get('a').pos.height, 90);
});

test('an id sent twice in one write is followed once, as the last one', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300) });
  const { handle, items } = floored(scene);
  handle.set([pin('a', 10, 20, 100), pin('a', 10.001, 20, 100)]);
  assert.equal(live(scene).length, 1);
  assert.equal(items.get('a').pos.lon, 10.001);
  handle.dispose();
  assert.equal(live(scene).length, 0, 'nothing left following');
});

test('an item raised or lowered across the band switches without the eye moving', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 3_000), ground: 90 });
  const { handle, items } = floored(scene);
  const ring = (above) => ({
    ...pin('r', 10, 20, 100),
    pos: { lon: 10, lat: 20, height: above },
    height: 'relativeGround',
  });
  handle.set([ring(2_000)]);
  assert.equal(live(scene).length, 1, '1,000 m from the eye: near');
  assert.equal(items.get('r').pos.height, 2_090);
  handle.set([ring(0)]);
  assert.equal(live(scene).length, 0, '3,000 m from the eye: far');
  assert.equal(items.get('r').pos.height, 100);
});

test('rows made from columns keep a floored point floored', () => {
  const scene = drawScene(eyeAbove(10, 20, 120, 20_000));
  const clock = { ms: 0 };
  const part = createCesiumDraw({
    scene,
    report: (error) => {
      throw error;
    },
    capabilities: new Set(['columns']),
    now: () => clock.ms,
  });
  const set = part.port.points({ id: 'pins', clampTo: 'both' });
  set.set([pin('a', 10, 20, 120)]);
  set.setColumns({ ids: ['a'], shown: new Uint8Array([1]) });
  scene.camera.positionWC = eyeAbove(10, 20, 120, 300);
  part.beforeRender();
  clock.ms += FLOOR_BLEND_MS;
  part.beforeRender();
  const point = scene.added[0].get(0);
  assert.ok(Math.abs(heightOf(point.position) - 90) < 1e-6, 'clamped near');
  assert.equal(scene.reads.length, 1);
  set.dispose();
});

test('a hidden item reads nothing up close, and clamps once shown', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const { handle, items } = floored(scene);
  handle.set([pin('a', 10, 20, 100, { show: false })]);
  assert.equal(scene.reads.length, 0);
  assert.equal(items.get('a').pos.height, 100);
  handle.upsert([pin('a', 10, 20, 100)]);
  assert.equal(scene.reads.length, 1);
  assert.equal(items.get('a').pos.height, 90);
  handle.upsert([pin('a', 10, 20, 100, { show: false })]);
  assert.equal(live(scene).length, 0, 'hidden again: its follow gone');
});

test('a new clamp target is followed afresh', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  let clampTo = 'both';
  const port = createFlooredItems({ scene, blendMs: 0 });
  const inner = fakeHandle();
  const handle = inner.handle;
  handle.setOptions = (options) => {
    clampTo = options.clampTo ?? clampTo;
  };
  port.wrap(handle, () =>
    clampTo === 'tiles' ? H.CLAMP_TO_3D_TILE : H.CLAMP_TO_GROUND,
  );
  handle.set([pin('a', 10, 20, 100)]);
  assert.deepEqual(
    live(scene).map((follow) => follow.reference),
    [H.CLAMP_TO_GROUND],
  );
  handle.setOptions({ clampTo: 'tiles' });
  assert.deepEqual(
    live(scene).map((follow) => follow.reference),
    [H.CLAMP_TO_3D_TILE],
  );
  assert.deepEqual(scene.reads, [H.CLAMP_TO_GROUND, H.CLAMP_TO_3D_TILE]);
});

test("the port's disposal lets every follow go", () => {
  const scene = drawScene(eyeAbove(10, 20, 120, 300));
  const part = createCesiumDraw({
    scene,
    report: (error) => {
      throw error;
    },
  });
  part.port.points({ id: 'pins' }).set([pin('a', 10, 20, 120)]);
  part.port.icons({ id: 'markers' }).set([
    {
      ...pin('b', 10, 20, 120),
      image: 'data:image/png;base64,iVBORw0KGgo=',
      size: [16, 16],
    },
  ]);
  assert.equal(live(scene).length, 2);
  part.dispose();
  assert.equal(live(scene).length, 0);
});

test('a write the set refuses leaves the follows as they were', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const refuse = () => {
    throw new TypeError('refused');
  };
  // A fresh wrapper over a handle that refuses every write after the first.
  const port = createFlooredItems({ scene, blendMs: 0 });
  const fake = fakeHandle();
  let refusing = false;
  const realSet = fake.handle.set;
  const realUpsert = fake.handle.upsert;
  fake.handle.set = (list) => (refusing ? refuse() : realSet(list));
  fake.handle.upsert = (list, options) =>
    refusing ? refuse() : realUpsert(list, options);
  port.wrap(fake.handle, referenceOf);
  fake.handle.set([pin('b', 10, 20, 100)]);
  const before = live(scene).length;
  refusing = true;
  assert.throws(() =>
    fake.handle.upsert([pin('b', 10.001, 20, 100), pin('c', 10, 20, 100)]),
  );
  assert.throws(() => fake.handle.set([pin('d', 10, 20, 100)]));
  assert.equal(live(scene).length, before, 'no follow gained or lost');
  refusing = false;
  scene.camera.positionWC = eyeAbove(10, 20, 100, 20_000);
  port.beforeRender();
  assert.equal(fake.items.get('b').pos.lon, 10, 'still where the set has it');
  assert.equal(fake.items.get('b').pos.height, 100, 'far again: on its floor');
});

test('an id written unfloored then floored in one write is followed', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const { handle, items } = floored(scene);
  handle.set([pin('a', 10, 20, 100)]);
  handle.set([
    { ...pin('a', 10, 20, 100), height: 'absolute' },
    pin('a', 10, 20, 100),
  ]);
  assert.equal(live(scene).length, 1);
  assert.equal(items.get('a').pos.height, 90);
});

test('icon columns written on the GPU keep the floors of rows they restyle, with what they wrote', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0 });
  const fake = fakeHandle();
  const tracked = port.wrap(fake.handle, referenceOf);
  fake.handle.set([pin('a', 10, 20, 100), pin('b', 10, 20, 100)]);
  assert.equal(live(scene).length, 2);
  // The set's row after the columns: hidden.
  const rowOf = (id) => ({ ...fake.items.get(id), show: false });
  tracked.columns({ ids: ['a'], shown: new Uint8Array([0]) }, undefined, rowOf);
  assert.equal(live(scene).length, 0, 'b left out; a now hidden: no follow');
  // A tile loads nowhere; the eye leaves and comes back: a stays hidden.
  scene.camera.positionWC = eyeAbove(10, 20, 100, 20_000);
  port.beforeRender();
  assert.notEqual(fake.items.get('a').show, true);
});

test('position columns let go of the floors of the rows they place only', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0 });
  const fake = fakeHandle();
  const tracked = port.wrap(fake.handle, referenceOf);
  fake.handle.set([pin('a', 10, 20, 100), pin('b', 10, 20, 100)]);
  const rowOf = (id) => fake.items.get(id);
  tracked.columns(
    { ids: ['a', 'b'], shown: new Uint8Array([1, 1]) },
    undefined,
    rowOf,
  );
  assert.equal(live(scene).length, 2);
  // The GPU wrote only b's run.
  tracked.columns(
    {
      ids: ['a', 'b'],
      positions: new Float64Array(6),
      dirty: [{ start: 1, end: 1 }],
    },
    [{ start: 1, end: 1 }],
    rowOf,
  );
  assert.equal(live(scene).length, 1, 'a keeps its floor');
});

test('icons moved on the GPU are floored no more; the others keep their floors', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0 });
  const fake = fakeHandle();
  const tracked = port.wrap(fake.handle, referenceOf);
  fake.handle.set([pin('a', 10, 20, 100), pin('b', 10, 20, 100)]);
  tracked.movedOnGpu('a');
  assert.equal(live(scene).length, 1);
});

test('a refused write keeps a ground a follow brought', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0 });
  const fake = fakeHandle();
  let refusing = false;
  const realUpsert = fake.handle.upsert;
  fake.handle.upsert = (list, options) => {
    if (refusing) throw new TypeError('refused');
    return realUpsert(list, options);
  };
  port.wrap(fake.handle, referenceOf);
  fake.handle.set([pin('a', 10, 20, 100)]);
  live(scene)[0].callback(new Cesium.Cartographic(0, 0, 95));
  refusing = true;
  assert.throws(() => fake.handle.upsert([pin('b', 10, 20, 100)]));
  assert.throws(
    () => fake.handle.upsert([pin('a', 10, 20, 100)]),
    'its own id',
  );
  refusing = false;
  port.beforeRender();
  assert.equal(fake.items.get('a').pos.height, 95);
});

test('a still eye with nothing queued visits no set', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const { port, handle, calls } = floored(scene);
  handle.set([pin('a', 10, 20, 100)]);
  port.beforeRender();
  calls.length = 0;
  port.beforeRender();
  port.beforeRender();
  assert.equal(calls.length, 0);
});

test('a ground read that throws in a frame is tried again as the eye moves', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 20_000), ground: 90 });
  const reported = [];
  const port = createFlooredItems({
    scene,
    blendMs: 0,
    report: (e) => reported.push(e),
  });
  const fake = fakeHandle();
  port.wrap(fake.handle, referenceOf);
  fake.handle.set([pin('a', 10, 20, 100), pin('b', 10.001, 20, 100)]);
  const read = scene.getHeight;
  scene.getHeight = () => {
    throw new TypeError('no read');
  };
  scene.camera.positionWC = eyeAbove(10, 20, 100, 300);
  port.beforeRender();
  assert.equal(reported.length, 1, 'reported once a frame');
  assert.equal(fake.items.get('a').pos.height, 100, 'on its floor meanwhile');
  scene.getHeight = read;
  port.beforeRender();
  assert.equal(fake.items.get('a').pos.height, 100, 'the eye still: not tried');
  scene.camera.positionWC = eyeAbove(10, 20, 100, 310);
  port.beforeRender();
  assert.equal(fake.items.get('a').pos.height, 90);
  assert.equal(fake.items.get('b').pos.height, 90);
  assert.equal(live(scene).length, 2);
});

test('a ground read that throws leaves the item on its floor, and is tried again next frame', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const reported = [];
  const port = createFlooredItems({
    scene,
    blendMs: 0,
    report: (e) => reported.push(e),
  });
  const fake = fakeHandle();
  port.wrap(fake.handle, referenceOf);
  let reads = 0;
  const read = scene.getHeight;
  scene.getHeight = (...args) => {
    reads += 1;
    if (reads === 2) throw new TypeError('no read');
    return read(...args);
  };
  fake.handle.set([pin('a', 10, 20, 100), pin('b', 10.001, 20, 100)]);
  assert.equal(fake.items.get('a').pos.height, 90);
  assert.equal(fake.items.get('b').pos.height, 100, 'on its floor');
  assert.equal(live(scene).length, 1);
  // The eye still: the next frame tries again, and reports the failure.
  port.beforeRender();
  assert.equal(reported.length, 1);
  assert.equal(fake.items.get('b').pos.height, 90);
  assert.equal(live(scene).length, 2);
  fake.handle.dispose();
  assert.equal(live(scene).length, 0);
});

test('a new clamp target whose read throws is followed next frame', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  let clampTo = 'both';
  const port = createFlooredItems({ scene, blendMs: 0, report: () => {} });
  const inner = fakeHandle();
  inner.handle.setOptions = (options) => {
    clampTo = options.clampTo ?? clampTo;
  };
  port.wrap(inner.handle, () =>
    clampTo === 'tiles' ? H.CLAMP_TO_3D_TILE : H.CLAMP_TO_GROUND,
  );
  inner.handle.set([pin('a', 10, 20, 100), pin('b', 10.001, 20, 100)]);
  const read = scene.getHeight;
  let once = true;
  scene.getHeight = (...args) => {
    if (once) {
      once = false;
      throw new TypeError('no read');
    }
    return read(...args);
  };
  inner.handle.setOptions({ clampTo: 'tiles' });
  assert.equal(live(scene).length, 1, 'the other followed afresh');
  port.beforeRender();
  assert.deepEqual(
    live(scene).map((follow) => follow.reference),
    [H.CLAMP_TO_3D_TILE, H.CLAMP_TO_3D_TILE],
  );
});

test('a refused write that would hide an item keeps the ground queued for it', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0 });
  const fake = fakeHandle();
  let refusing = false;
  const realUpsert = fake.handle.upsert;
  fake.handle.upsert = (list, options) => {
    if (refusing) throw new TypeError('refused');
    return realUpsert(list, options);
  };
  port.wrap(fake.handle, referenceOf);
  fake.handle.set([pin('a', 10, 20, 100)]);
  live(scene)[0].callback(new Cesium.Cartographic(0, 0, 95));
  refusing = true;
  assert.throws(() =>
    fake.handle.upsert([pin('a', 10, 20, 100, { show: false })]),
  );
  refusing = false;
  port.beforeRender();
  assert.equal(fake.items.get('a').pos.height, 95);
  assert.equal(live(scene).length, 1);
});

test('a ground read that keeps throwing is reported once, and asks for no frame', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  let frames = 0;
  scene.requestRender = () => {
    frames += 1;
  };
  const reported = [];
  const port = createFlooredItems({
    scene,
    blendMs: 0,
    report: (e) => reported.push(e),
  });
  const fake = fakeHandle();
  port.wrap(fake.handle, referenceOf);
  scene.getHeight = () => {
    throw new TypeError('no read');
  };
  fake.handle.set([pin('a', 10, 20, 100)]);
  for (let i = 0; i < 5; i++) port.beforeRender();
  assert.equal(reported.length, 1);
  assert.equal(frames, 0, 'no frame asked for');
  assert.equal(fake.items.get('a').pos.height, 100);
});

test('one item whose read keeps throwing holds back no other', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 20_000), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0, report: () => {} });
  const fake = fakeHandle();
  port.wrap(fake.handle, referenceOf);
  fake.handle.set([
    pin('a', 10, 20, 100),
    pin('b', 10.001, 20, 100),
    pin('c', 10, 20.001, 100),
  ]);
  const read = scene.getHeight;
  scene.getHeight = (cartographic, reference) => {
    if (
      Math.abs(Cesium.Math.toDegrees(cartographic.longitude) - 10) < 1e-9 &&
      Math.abs(Cesium.Math.toDegrees(cartographic.latitude) - 20) < 1e-9
    )
      throw new TypeError('no read at a');
    return read.call(scene, cartographic, reference);
  };
  scene.camera.positionWC = eyeAbove(10, 20, 100, 300);
  port.beforeRender();
  port.beforeRender();
  assert.equal(fake.items.get('a').pos.height, 100, 'a on its floor');
  assert.equal(fake.items.get('b').pos.height, 90);
  assert.equal(fake.items.get('c').pos.height, 90);
  scene.getHeight = read;
  scene.camera.positionWC = eyeAbove(10, 20, 100, 310);
  port.beforeRender();
  assert.equal(fake.items.get('a').pos.height, 90, 'a clamped once it reads');
  assert.equal(live(scene).length, 3);
});

test('each distinct read error is reported once', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const reported = [];
  const port = createFlooredItems({
    scene,
    blendMs: 0,
    report: (e) => reported.push(e.message),
  });
  const fake = fakeHandle();
  port.wrap(fake.handle, referenceOf);
  let n = 0;
  scene.getHeight = () => {
    n += 1;
    throw new TypeError(n % 2 ? 'A' : 'B');
  };
  fake.handle.set([pin('a', 10, 20, 100), pin('b', 10.001, 20, 100)]);
  for (let i = 0; i < 4; i++) port.beforeRender();
  assert.deepEqual(reported.sort(), ['A', 'B']);
});

test('a read that keeps throwing costs a still frame nothing', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0, report: () => {} });
  const fake = fakeHandle();
  port.wrap(fake.handle, referenceOf);
  let reads = 0;
  scene.getHeight = () => {
    reads += 1;
    throw new TypeError('no read');
  };
  fake.handle.set([pin('a', 10, 20, 100)]);
  port.beforeRender();
  const after = reads;
  for (let i = 0; i < 10; i++) port.beforeRender();
  assert.equal(reads, after, 'not read again on still frames');
});

test('a new floor keeps a near item near, inside the band', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const { port, handle, items } = floored(scene);
  handle.set([pin('a', 10, 20, 100)]);
  scene.camera.positionWC = eyeAbove(10, 20, 100, 2_250);
  port.beforeRender();
  assert.equal(items.get('a').pos.height, 90, 'in the band: still near');
  handle.set([pin('a', 10, 20, 101)]);
  assert.equal(items.get('a').pos.height, 90, 'a new floor: still clamped');
  assert.equal(live(scene).length, 1);
});

test('a write of the same item reads again for a near one whose read threw', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const { handle, items } = floored(scene);
  const read = scene.getHeight;
  scene.getHeight = () => {
    throw new TypeError('no read');
  };
  handle.set([pin('a', 10, 20, 100)]);
  assert.equal(items.get('a').pos.height, 100);
  scene.getHeight = read;
  handle.upsert([pin('a', 10, 20, 100)]);
  assert.equal(items.get('a').pos.height, 90);
  assert.equal(live(scene).length, 1);
});

test('a new clamp target keeps a switch to far queued', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  let clampTo = 'both';
  const port = createFlooredItems({ scene, blendMs: 0 });
  const inner = fakeHandle();
  inner.handle.setOptions = (options) => {
    clampTo = options.clampTo ?? clampTo;
  };
  port.wrap(inner.handle, () =>
    clampTo === 'tiles' ? H.CLAMP_TO_3D_TILE : H.CLAMP_TO_GROUND,
  );
  inner.handle.set([pin('a', 10, 20, 100)]);
  // Hidden in place (as GPU columns would), then a new clamp target.
  inner.handle.upsert([pin('a', 10, 20, 100, { show: false })]);
  inner.handle.setOptions({ clampTo: 'tiles' });
  port.beforeRender();
  assert.equal(inner.items.get('a').pos.height, 100, 'on its floor');
  assert.equal(live(scene).length, 0);
});

test('a refused write leaves an item that read at last on its ground', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0, report: () => {} });
  const fake = fakeHandle();
  let refusing = false;
  const realUpsert = fake.handle.upsert;
  fake.handle.upsert = (list, options) => {
    if (refusing) throw new TypeError('refused');
    return realUpsert(list, options);
  };
  port.wrap(fake.handle, referenceOf);
  const read = scene.getHeight;
  scene.getHeight = () => {
    throw new TypeError('no read');
  };
  fake.handle.set([pin('a', 10, 20, 100)]);
  scene.getHeight = read;
  refusing = true;
  assert.throws(() => fake.handle.upsert([pin('a', 10, 20, 100)]));
  refusing = false;
  port.beforeRender();
  assert.equal(fake.items.get('a').pos.height, 90);
  assert.equal(live(scene).length, 1);
});

test('a frame write the set refuses is written again next frame', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 20_000), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0, report: () => {} });
  const fake = fakeHandle();
  let refusing = false;
  const realUpsert = fake.handle.upsert;
  fake.handle.upsert = (list, options) => {
    if (refusing) throw new TypeError('refused');
    return realUpsert(list, options);
  };
  port.wrap(fake.handle, referenceOf);
  fake.handle.set([pin('a', 10, 20, 100)]);
  scene.camera.positionWC = eyeAbove(10, 20, 100, 300);
  refusing = true;
  port.beforeRender();
  refusing = false;
  port.beforeRender();
  assert.equal(fake.items.get('a').pos.height, 90);
});

/**
 * Frames at 60 fps across a switch on the Cesium port: the heights the point
 * is drawn at, each frame, until it settles.
 */
function framesAcross(part, scene, point, clock, eye) {
  scene.camera.positionWC = eye;
  const heights = [];
  for (let f = 0; f * 16 <= FLOOR_BLEND_MS + 32; f++) {
    part.beforeRender();
    heights.push(heightOf(point.position));
    clock.ms += 16;
  }
  return heights;
}

test('drawn by the Cesium port, a floored point moves smoothly between floor and clamp, on its own primitive, shown', () => {
  const scene = drawScene(eyeAbove(10, 20, 120, 20_000));
  let frames = 0;
  scene.requestRender = () => {
    frames += 1;
  };
  const clock = { ms: 1_000 };
  const part = createCesiumDraw({
    scene,
    report: (error) => {
      throw error;
    },
    capabilities: new Set(['flooredItems']),
    now: () => clock.ms,
  });
  const set = part.port.points({ id: 'pins', clampTo: 'both' });
  set.set([pin('a', 10, 20, 120)]);
  const host = scene.added[0];
  assert.ok(host instanceof Cesium.PointPrimitiveCollection, 'a point');
  const point = host.get(0);
  assert.ok(Math.abs(heightOf(point.position) - 120) < 1e-6, 'on its floor');
  assert.equal(point.disableDepthTestDistance, Number.POSITIVE_INFINITY);
  part.beforeRender();

  // Coming near: the clamp's one read, then the floor-to-ground blend.
  const inward = framesAcross(
    part,
    scene,
    point,
    clock,
    eyeAbove(10, 20, 120, 300),
  );
  assert.equal(scene.reads.length, 1, 'one read for the switch, none after');
  assert.ok(Math.abs(inward[0] - 120) < 1e-6, 'starts where it stood');
  assert.ok(Math.abs(inward.at(-1) - 90) < 1e-6, 'ends clamped exactly');
  // Never more than a bounded step a frame: 30 m over 400 ms, eased (at
  // most 1.5 times the even pace), is under 2 m a 16 ms frame.
  for (let i = 1; i < inward.length; i++) {
    const step = Math.abs(inward[i] - inward[i - 1]);
    assert.ok(step < 2, `frame ${i}: ${step} m`);
  }
  assert.ok(
    inward.some((h) => h < 119 && h > 91),
    'drawn on its way',
  );
  assert.equal(host.get(0), point, 'the same point throughout');
  assert.equal(point.show, true, 'shown throughout');
  assert.ok(frames > 0, 'frames asked for while it moves');
  assert.equal(set.flooredHeight('a'), 90, 'its height told');

  // Settled: a still frame writes nothing and asks for no frame.
  const askedBefore = frames;
  part.beforeRender();
  assert.equal(frames, askedBefore);

  // Going far: back to the floor the same way, reading nothing.
  const outward = framesAcross(
    part,
    scene,
    point,
    clock,
    eyeAbove(10, 20, 120, 20_000),
  );
  assert.equal(scene.reads.length, 1);
  assert.ok(Math.abs(outward[0] - 90) < 1e-6);
  assert.ok(Math.abs(outward.at(-1) - 120) < 1e-6, 'on its floor again');
  for (let i = 1; i < outward.length; i++)
    assert.ok(Math.abs(outward[i] - outward[i - 1]) < 2, `frame ${i}`);
  assert.equal(host.get(0), point);
  set.dispose();
  assert.equal(live(scene).length, 0);
});

test('a switch reversed mid-way turns back from where the item is drawn', () => {
  const scene = drawScene(eyeAbove(10, 20, 120, 20_000));
  const clock = { ms: 0 };
  const part = createCesiumDraw({
    scene,
    report: () => {},
    now: () => clock.ms,
  });
  const set = part.port.points({ id: 'pins', clampTo: 'both' });
  set.set([pin('a', 10, 20, 120)]);
  const point = scene.added[0].get(0);
  scene.camera.positionWC = eyeAbove(10, 20, 120, 300);
  part.beforeRender();
  clock.ms += FLOOR_BLEND_MS / 2;
  part.beforeRender();
  const midway = heightOf(point.position);
  assert.ok(midway < 119 && midway > 91);
  scene.camera.positionWC = eyeAbove(10, 20, 120, 20_000);
  part.beforeRender();
  assert.ok(Math.abs(heightOf(point.position) - midway) < 1e-6, 'no jump');
  clock.ms += FLOOR_BLEND_MS;
  part.beforeRender();
  assert.ok(Math.abs(heightOf(point.position) - 120) < 1e-6);
  set.dispose();
});

test('drawn by the Cesium port, a floored icon moves on its own billboard, shown', () => {
  const scene = drawScene(eyeAbove(10, 20, 120, 20_000));
  const clock = { ms: 0 };
  const part = createCesiumDraw({
    scene,
    report: (error) => {
      throw error;
    },
    capabilities: new Set(),
    now: () => clock.ms,
  });
  const set = part.port.icons({ id: 'markers', clampTo: 'both' });
  set.set([
    {
      ...pin('a', 10, 20, 120),
      image: 'data:image/png;base64,iVBORw0KGgo=',
      size: [16, 16],
    },
  ]);
  const host = scene.added[0];
  assert.ok(host instanceof Cesium.BillboardCollection);
  const billboard = host.get(0);
  assert.equal(billboard.heightReference, H.NONE, 'unclamped');
  part.beforeRender();
  const heights = framesAcross(
    part,
    scene,
    billboard,
    clock,
    eyeAbove(10, 20, 120, 300),
  );
  for (let i = 1; i < heights.length; i++)
    assert.ok(Math.abs(heights[i] - heights[i - 1]) < 2, `frame ${i}`);
  assert.ok(Math.abs(heights.at(-1) - 90) < 1e-6, 'clamped');
  assert.equal(host.get(0), billboard, 'the same billboard');
  assert.equal(billboard.show, true);
  set.dispose();
});

test('a first ground that comes after the item came near glides there too', () => {
  const scene = drawScene(eyeAbove(10, 20, 120, 20_000));
  scene.ground = undefined;
  const clock = { ms: 0 };
  const part = createCesiumDraw({
    scene,
    report: () => {},
    now: () => clock.ms,
  });
  const set = part.port.points({ id: 'pins', clampTo: 'both' });
  set.set([pin('a', 10, 20, 120)]);
  const point = scene.added[0].get(0);
  part.beforeRender();
  scene.camera.positionWC = eyeAbove(10, 20, 120, 300);
  part.beforeRender();
  assert.ok(Math.abs(heightOf(point.position) - 120) < 1e-6, 'no ground yet');
  // The tile under it loads: its follow answers 90 m.
  live(scene)[0].callback(new Cesium.Cartographic(0, 0, 90));
  const heights = [];
  for (let f = 0; f * 16 <= FLOOR_BLEND_MS + 32; f++) {
    part.beforeRender();
    heights.push(heightOf(point.position));
    clock.ms += 16;
  }
  for (let i = 1; i < heights.length; i++)
    assert.ok(Math.abs(heights[i] - heights[i - 1]) < 2, `frame ${i}`);
  assert.ok(Math.abs(heights.at(-1) - 90) < 1e-6);
  set.dispose();
});

/** A wrapper over the fake handle with a clock and the real blend. */
function blended(scene, { refuse = () => false } = {}) {
  const clock = { ms: 0 };
  let frames = 0;
  const port = createFlooredItems({
    scene,
    report: () => {},
    now: () => clock.ms,
    requestRender: () => {
      frames += 1;
    },
  });
  const fake = fakeHandle();
  const realUpsert = fake.handle.upsert;
  fake.handle.upsert = (list, options) => {
    if (refuse()) throw new TypeError('refused');
    return realUpsert(list, options);
  };
  port.wrap(fake.handle, referenceOf);
  return { port, fake, clock, frames: () => frames };
}

test('a new floor at an ECEF place glides to it', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 20_000) });
  const { port, fake, clock } = blended(scene);
  const at = (floor) => {
    const p = Cesium.Cartesian3.fromDegrees(10, 20, floor);
    return { ...pin('a', 0, 0, floor), pos: { x: p.x, y: p.y, z: p.z } };
  };
  fake.handle.set([at(100)]);
  port.beforeRender();
  fake.handle.set([at(120)]);
  assert.ok(Math.abs(fake.items.get('a').pos.height - 100) < 1e-6, 'no step');
  clock.ms += FLOOR_BLEND_MS;
  port.beforeRender();
  assert.ok(Math.abs(fake.items.get('a').pos.height - 120) < 1e-6);
});

test('a refused write keeps a blend under way, and a refused last blend frame is written again', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 20_000), ground: 90 });
  let refusing = false;
  const { port, fake, clock } = blended(scene, { refuse: () => refusing });
  fake.handle.set([pin('a', 10, 20, 100)]);
  port.beforeRender();
  scene.camera.positionWC = eyeAbove(10, 20, 100, 300);
  port.beforeRender();
  clock.ms += FLOOR_BLEND_MS / 2;
  port.beforeRender();
  const midway = fake.items.get('a').pos.height;
  assert.ok(midway < 100 && midway > 90);
  refusing = true;
  assert.throws(() =>
    fake.handle.upsert([pin('a', 10, 20, 100, { color: '#000' })]),
  );
  // Its last frame refused too: written once the set takes writes again.
  clock.ms += FLOOR_BLEND_MS;
  port.beforeRender();
  refusing = false;
  port.beforeRender();
  // Glides on from where it was drawn, and ends on its ground.
  clock.ms += FLOOR_BLEND_MS;
  port.beforeRender();
  assert.equal(fake.items.get('a').pos.height, 90);
});

test('a hidden item is not moved frame by frame', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const { port, fake, frames } = blended(scene);
  fake.handle.set([pin('a', 10, 20, 100)]);
  port.beforeRender();
  const asked = frames();
  fake.handle.upsert([pin('a', 10, 20, 100, { show: false })]);
  port.beforeRender();
  port.beforeRender();
  assert.equal(frames(), asked, 'no frames asked for a hidden item');
});

test('the same ground told again moves nothing and asks for no frame', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const { port, fake, clock, frames } = blended(scene);
  fake.handle.set([pin('a', 10, 20, 100)]);
  port.beforeRender();
  clock.ms += FLOOR_BLEND_MS;
  port.beforeRender();
  const asked = frames();
  for (let i = 0; i < 5; i++) {
    live(scene)[0].callback(new Cesium.Cartographic(0, 0, 90));
    port.beforeRender();
  }
  assert.equal(frames(), asked);
  assert.equal(fake.items.get('a').pos.height, 90);
});

test('a height above the ground changed glides there', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const { port, fake, clock } = blended(scene);
  const ring = (above) => ({
    ...pin('r', 10, 20, 100),
    pos: { lon: 10, lat: 20, height: above },
    height: 'relativeGround',
  });
  fake.handle.set([ring(10)]);
  port.beforeRender();
  assert.equal(fake.items.get('r').pos.height, 100);
  fake.handle.set([ring(50)]);
  assert.equal(fake.items.get('r').pos.height, 100, 'no step');
  clock.ms += FLOOR_BLEND_MS;
  port.beforeRender();
  assert.equal(fake.items.get('r').pos.height, 140);
});

test('a set that keeps refusing is not asked for frames, and tells where its item is drawn', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 20_000), ground: 90 });
  let refusing = false;
  const { port, fake, clock, frames } = blended(scene, {
    refuse: () => refusing,
  });
  fake.handle.set([pin('a', 10, 20, 100)]);
  port.beforeRender();
  scene.camera.positionWC = eyeAbove(10, 20, 100, 300);
  port.beforeRender();
  const told = fake.handle.flooredHeight('a');
  refusing = true;
  clock.ms += FLOOR_BLEND_MS;
  port.beforeRender();
  port.beforeRender();
  const asked = frames();
  for (let i = 0; i < 5; i++) port.beforeRender();
  assert.equal(frames(), asked, 'no frames asked while it keeps refusing');
  assert.equal(fake.handle.flooredHeight('a'), told, 'where it is drawn');
  refusing = false;
  port.beforeRender();
  clock.ms += FLOOR_BLEND_MS;
  port.beforeRender();
  assert.equal(fake.handle.flooredHeight('a'), 90);
});

test('a refused last blend frame is asked for once, and glides on from where it is drawn', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 20_000), ground: 90 });
  let refusing = false;
  const { port, fake, clock, frames } = blended(scene, {
    refuse: () => refusing,
  });
  fake.handle.set([pin('a', 10, 20, 100)]);
  port.beforeRender();
  scene.camera.positionWC = eyeAbove(10, 20, 100, 300);
  port.beforeRender();
  clock.ms += FLOOR_BLEND_MS / 2;
  port.beforeRender();
  const midway = fake.items.get('a').pos.height;
  refusing = true;
  const asked = frames();
  clock.ms += FLOOR_BLEND_MS;
  port.beforeRender();
  assert.equal(frames(), asked + 1, 'one frame asked for');
  port.beforeRender();
  assert.equal(frames(), asked + 1, 'and no more while refused');
  refusing = false;
  clock.ms += 16;
  port.beforeRender();
  const next = fake.items.get('a').pos.height;
  assert.ok(Math.abs(next - midway) < 2, `no step: ${midway} -> ${next}`);
  clock.ms += FLOOR_BLEND_MS;
  port.beforeRender();
  assert.equal(fake.items.get('a').pos.height, 90);
});

test('after refused frames and a pause, the item glides on from where it is drawn', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 20_000), ground: 90 });
  let refusing = false;
  const { port, fake, clock } = blended(scene, { refuse: () => refusing });
  fake.handle.set([pin('a', 10, 20, 100)]);
  port.beforeRender();
  scene.camera.positionWC = eyeAbove(10, 20, 100, 300);
  port.beforeRender();
  clock.ms += FLOOR_BLEND_MS / 2;
  port.beforeRender();
  const midway = fake.items.get('a').pos.height;
  refusing = true;
  clock.ms += 16;
  port.beforeRender();
  clock.ms += 16;
  port.beforeRender();
  refusing = false;
  clock.ms += 600;
  port.beforeRender();
  const next = fake.items.get('a').pos.height;
  assert.ok(Math.abs(next - midway) < 2, `no step: ${midway} -> ${next}`);
});

test('items replaced or gone: a later refusal asks for its frame again', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 20_000), ground: 90 });
  let refusing = false;
  const { port, fake, clock, frames } = blended(scene, {
    refuse: () => refusing,
  });
  const cross = () => {
    port.beforeRender();
    scene.camera.positionWC = eyeAbove(10, 20, 100, 300);
    port.beforeRender();
    clock.ms += 16;
    refusing = true;
    const asked = frames();
    port.beforeRender();
    refusing = false;
    return frames() - asked;
  };
  fake.handle.set([pin('a', 10, 20, 100)]);
  assert.equal(cross(), 1);
  fake.handle.remove(['a']);
  scene.camera.positionWC = eyeAbove(10, 20, 100, 20_000);
  fake.handle.set([pin('b', 10, 20, 100)]);
  assert.equal(cross(), 1, 'asked again for the new item');
});

test('items looked at only as the eye could carry them across switch exactly where a look at every item each frame would', () => {
  // A walk of the eye over a city's items, by steps of every size, with
  // items written again between frames from where the eye then stands.
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const scene = fakeScene({ eye: eyeAbove(-74, 40.75, 0, 2_000) });
  scene.ground = (cartographic) => 40 + cartographic.height;
  const { port, handle, items } = floored(scene);
  const pins = Array.from({ length: 150 }, (_, i) =>
    pin(
      `p${i}`,
      -74 + (rnd() - 0.5) * 0.08,
      40.75 + (rnd() - 0.5) * 0.06,
      10 + rnd() * 20,
    ),
  );
  const at = new Map(
    pins.map((p) => [
      p.id,
      Cesium.Cartesian3.fromDegrees(p.pos.lon, p.pos.lat, p.floor),
    ]),
  );
  const near = new Map(pins.map((p) => [p.id, false]));
  // Each item (of `only`, else all) as a look at it tells it, from `eye`.
  const lookAll = (eye, only = pins) => {
    for (const p of only) {
      const squared = Cesium.Cartesian3.distanceSquared(eye, at.get(p.id));
      near.set(
        p.id,
        near.get(p.id)
          ? !(squared > FLOOR_FAR_M * FLOOR_FAR_M)
          : squared < FLOOR_NEAR_M * FLOOR_NEAR_M,
      );
    }
  };
  const check = (frame) => {
    for (const p of pins)
      assert.equal(
        items.get(p.id).pos.height,
        near.get(p.id) ? 40 + p.floor : p.floor,
        `${p.id} at frame ${frame}`,
      );
  };
  handle.set(pins);
  lookAll(scene.camera.positionWC);
  check(-1);
  let lon = -74;
  let lat = 40.75;
  let height = 2_000;
  let switches = 0;
  // An eye that moved on to write goes back where the frame looked from:
  // what it travelled from there says nothing of what it moved since.
  let back = 0;
  for (let frame = 0; frame < 1_500; frame++) {
    lon -= back;
    back = 0;
    // Mostly small steps, some long ones, some straight down or up.
    const size = rnd() < 0.05 ? 0.02 : rnd() < 0.5 ? 0.0004 : 0.00003;
    lon += (rnd() - 0.5) * size;
    lat += (rnd() - 0.5) * size;
    height = Math.min(4_000, Math.max(50, height + (rnd() - 0.5) * 300));
    scene.camera.positionWC = Cesium.Cartesian3.fromDegrees(lon, lat, height);
    const before = [...near.values()].filter(Boolean).length;
    lookAll(scene.camera.positionWC);
    port.beforeRender();
    if ([...near.values()].filter(Boolean).length !== before) switches++;
    check(frame);
    // Between frames the eye moves on, and a few items are written again
    // from where it stands then.
    if (frame % 7 === 3) {
      back = (rnd() - 0.5) * 0.04;
      lon += back;
      scene.camera.positionWC = Cesium.Cartesian3.fromDegrees(lon, lat, height);
      const written = pins.filter(() => rnd() < 0.1);
      // Only those written are looked at from there.
      lookAll(scene.camera.positionWC, written);
      handle.upsert(written);
      check(`${frame} (written)`);
    }
  }
  assert.ok(switches > 50, `the walk switched items (${switches} times)`);
});

test('an upsert of items none of which is floored nor was is handed to the set as it is', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 120, 300), ground: 90 });
  const { handle, calls } = floored(scene);
  handle.set([pin('a', 10, 20, 120)]);
  calls.length = 0;
  const beacons = [
    { id: 'b1', pos: { lon: 10, lat: 20, height: 0 }, pixelSize: 20 },
    { id: 'b2', pos: { lon: 10.1, lat: 20, height: 0 }, height: 'absolute' },
  ];
  handle.upsert(beacons);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'upsert');
  assert.deepEqual(calls[0][1], beacons, 'the same items');
  assert.equal(calls[0][1][0], beacons[0], 'not copied');
  // An item that was floored, written unfloored, is no longer floored.
  calls.length = 0;
  handle.upsert([{ ...pin('a', 10, 20, 120), height: 'absolute' }]);
  assert.equal(handle.flooredHeight('a'), null);
});

test('a refused upsert puts back what it touched: moved, made or let go, each as it stood', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 100, 300), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0, report: () => {} });
  const fake = fakeHandle();
  let refusing = false;
  const realUpsert = fake.handle.upsert;
  fake.handle.upsert = (list, options) => {
    if (refusing) throw new TypeError('refused');
    return realUpsert(list, options);
  };
  port.wrap(fake.handle, referenceOf);
  fake.handle.set([
    pin('a', 10, 20, 100),
    pin('b', 10.00001, 20, 100),
    pin('c', 10.00002, 20, 100),
  ]);
  assert.equal(live(scene).length, 3);
  refusing = true;
  // `a` far off, `b` no longer floored, `d` new and near; `c` untouched.
  assert.throws(() =>
    fake.handle.upsert([
      pin('a', 12, 20, 100),
      { ...pin('b', 10.00001, 20, 100), height: 'absolute' },
      pin('d', 10.00003, 20, 100),
    ]),
  );
  refusing = false;
  // As before the write: three followed, `d` let go, each where it stood.
  assert.equal(live(scene).length, 3);
  for (const id of ['a', 'b', 'c'])
    assert.equal(fake.handle.flooredHeight(id), 90, id);
  assert.equal(fake.handle.flooredHeight('d'), null);
  // And on: the eye moves away and every one of them goes far.
  scene.camera.positionWC = eyeAbove(10, 20, 100, 20_000);
  port.beforeRender();
  for (const id of ['a', 'b', 'c'])
    assert.equal(fake.items.get(id).pos.height, 100, id);
  assert.equal(live(scene).length, 0);
});

test('a refused write of other items reads again a near item whose read threw, as a write of every item did', () => {
  for (const floored of [false, true]) {
    const scene = fakeScene({ eye: eyeAbove(10, 20, 10, 300), ground: 90 });
    const port = createFlooredItems({ scene, blendMs: 0, report: () => {} });
    const fake = fakeHandle();
    let refusing = false;
    const realUpsert = fake.handle.upsert;
    fake.handle.upsert = (list, options) => {
      if (refusing) throw new TypeError('refused');
      return realUpsert(list, options);
    };
    port.wrap(fake.handle, referenceOf);
    const read = scene.getHeight;
    scene.getHeight = () => {
      throw new TypeError('no read');
    };
    fake.handle.set([pin('a', 10, 20, 10)]);
    // A frame looks from the eye, which stays still from then on.
    port.beforeRender();
    scene.getHeight = read;
    assert.equal(fake.items.get('a').pos.height, 10, 'on its floor');
    refusing = true;
    // Another item, not floored (handed on as it is), or floored.
    const other = floored
      ? pin('b', 10.0001, 20, 10)
      : { id: 'b', pos: { lon: 10, lat: 20, height: 0 }, height: 'absolute' };
    assert.throws(() => fake.handle.upsert([other]));
    refusing = false;
    port.beforeRender();
    assert.equal(fake.items.get('a').pos.height, 90, `${floored}: read again`);
  }
});

test('a refused write that let an item go puts the items back in their order, read in it', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 10, 20_000), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0, report: () => {} });
  const fake = fakeHandle();
  let refusing = false;
  const realUpsert = fake.handle.upsert;
  fake.handle.upsert = (list, options) => {
    if (refusing) throw new TypeError('refused');
    return realUpsert(list, options);
  };
  port.wrap(fake.handle, referenceOf);
  fake.handle.set([
    pin('a', 10, 20, 10),
    pin('b', 10.00001, 20, 10),
    pin('c', 10.00002, 20, 10),
  ]);
  refusing = true;
  assert.throws(() =>
    fake.handle.upsert([{ ...pin('a', 10, 20, 10), height: 'absolute' }]),
  );
  refusing = false;
  const order = [];
  scene.getHeight = (cartographic) => {
    order.push(Cesium.Math.toDegrees(cartographic.longitude).toFixed(5));
    return 90;
  };
  scene.camera.positionWC = eyeAbove(10, 20, 10, 300);
  port.beforeRender();
  assert.deepEqual(order, ['10.00000', '10.00001', '10.00002']);
});

test('a refused write of an item at no place it can stand puts the items back in their order', () => {
  const scene = fakeScene({ eye: eyeAbove(10, 20, 10, 20_000), ground: 90 });
  const port = createFlooredItems({ scene, blendMs: 0, report: () => {} });
  const fake = fakeHandle();
  let refusing = false;
  const realUpsert = fake.handle.upsert;
  fake.handle.upsert = (list, options) => {
    if (refusing) throw new TypeError('refused');
    return realUpsert(list, options);
  };
  port.wrap(fake.handle, referenceOf);
  fake.handle.set([
    pin('a', 10, 20, 10),
    pin('b', 10.00001, 20, 10),
    pin('c', 10.00002, 20, 10),
  ]);
  refusing = true;
  assert.throws(() =>
    fake.handle.upsert([
      { ...pin('a', 10, 20, 10), pos: { x: 0, y: 0, z: 0 } },
    ]),
  );
  refusing = false;
  const order = [];
  scene.getHeight = (cartographic) => {
    order.push(Cesium.Math.toDegrees(cartographic.longitude).toFixed(5));
    return 90;
  };
  scene.camera.positionWC = eyeAbove(10, 20, 10, 300);
  port.beforeRender();
  assert.deepEqual(order, ['10.00000', '10.00001', '10.00002']);
});
