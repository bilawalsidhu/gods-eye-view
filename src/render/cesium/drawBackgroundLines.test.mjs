import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test, { after } from 'node:test';
import { createCesiumDraw } from './draw.js';
import { fakeDrawScene } from '../../testSupport/fakeDrawScene.mjs';

// Node has no WebGL context to report line-width limits.
Cesium.ContextLimits._minimumAliasedLineWidth = 1;
Cesium.ContextLimits._maximumAliasedLineWidth = 10;

// A material's texture uniform is told from the browser's image classes, which
// Node lacks.
const IMAGE_CLASSES = [
  'HTMLCanvasElement',
  'HTMLImageElement',
  'ImageBitmap',
  'OffscreenCanvas',
];
const realClasses = IMAGE_CLASSES.map((name) => globalThis[name]);
for (const name of IMAGE_CLASSES) globalThis[name] ??= class {};
after(() =>
  IMAGE_CLASSES.forEach((name, i) => (globalThis[name] = realClasses[i])),
);

/** A port over a fake scene whose primitives go as Cesium's do: destroyed. */
function backgroundDraw(capabilities = ['backgroundLines', 'lineBreaks']) {
  const scene = fakeDrawScene({
    mode: Cesium.SceneMode.SCENE3D,
    events: true,
  });
  const remove = scene.primitives.remove;
  scene.primitives.remove = (primitive) => {
    const removed = remove(primitive);
    if (removed && !primitive.isDestroyed()) primitive.destroy();
    return removed;
  };
  const part = createCesiumDraw({
    scene,
    report: (error) => assert.fail(error),
    capabilities: new Set(capabilities),
  });
  return { scene, part, draw: part.port };
}

const at = (lon, lat) => Cesium.Cartesian3.fromDegrees(lon, lat, 0);

/**
 * Map borders as a host sends them: many plain lines (one batch,
 * `overlayBatch`), a line in runs (`batchedOverlayLine`) and a dashed line
 * (a primitive of its own, `depthFailLine`), all draped over the surface.
 */
function borders(shift = 0) {
  const plain = Array.from({ length: 40 }, (_, i) => ({
    id: `edge-${i}`,
    positions: [at(i + shift, 0), at(i + shift + 0.5, 1)],
    widthPx: 2,
    mode: 'draped',
    style: { kind: 'solid', color: [i / 40, 1, 0, 0.9] },
  }));
  const runs = {
    id: 'coast',
    positions: [at(0, 5), at(1, 5), at(2, 6), at(3, 6)],
    breaks: [2],
    widthPx: 1.5,
    mode: 'draped',
    style: { kind: 'solid', color: [1, 1, 1, 1] },
  };
  const dashed = {
    id: 'claim',
    positions: [at(0, 8), at(0.5, 8.5), at(1, 9)],
    widthPx: 1,
    mode: 'draped',
    style: { kind: 'dash', color: [1, 0.5, 0, 1], length: 16 },
  };
  return [...plain, runs, dashed];
}

/** Every Cesium primitive drawn for lines over the surface in `host`. */
function overlayPrimitives(host) {
  const all = [];
  const walk = (p) => {
    if (p instanceof Cesium.Primitive && p.depthFailAppearance) all.push(p);
    if (typeof p?.get === 'function' && Number.isFinite(p.length))
      for (let i = 0; i < p.length; i++) walk(p.get(i));
  };
  walk(host);
  return all;
}

/** Cesium's `Primitive.ready`, as it reads once its build is done. */
const markReady = (primitives) =>
  primitives.forEach((p) => Object.defineProperty(p, 'ready', { value: true }));

/** What a primitive is built from, but whether it builds asynchronously. */
const recipe = (p) => ({
  type: p.constructor.name,
  instances: [p.geometryInstances].flat().map((instance) => ({
    id: instance.id,
    geometry: instance.geometry,
    attributes: instance.attributes,
  })),
  appearance: p.appearance.constructor.name,
  fragment: p.appearance.fragmentShaderSource,
  material: p.appearance.material?.type,
  depthFailFragment: p.depthFailAppearance.fragmentShaderSource,
  depthFailMaterial: p.depthFailAppearance.material?.type,
  show: p.show,
  allowPicking: p.allowPicking,
});

test('a line set builds its overlay lines at once unless it asks for the background, then the same lines', () => {
  const { scene, draw } = backgroundDraw();
  const sync = draw.lines({ id: 'sync', clampTo: 'overlay', pickable: false });
  sync.set(borders());
  const syncHost = scene.added[0];
  const built = overlayPrimitives(syncHost);
  assert.equal(built.length, 3, 'a batch, a line in runs and a dashed line');
  assert.ok(built.every((p) => p.asynchronous === false));
  assert.equal(sync.ready, true, 'a set built at once is always ready');
  assert.equal(syncHost.show, true);

  const bg = draw.lines({
    id: 'bg',
    clampTo: 'overlay',
    pickable: false,
    build: 'background',
  });
  bg.set(borders());
  const host = scene.added[1];
  const building = overlayPrimitives(host);
  assert.ok(building.every((p) => p.asynchronous === true));
  assert.deepEqual(
    building.map(recipe).map((r) => ({
      ...r,
      instances: r.instances.map((i) => ({ ...i, id: i.id.id })),
    })),
    built.map(recipe).map((r) => ({
      ...r,
      instances: r.instances.map((i) => ({ ...i, id: i.id.id })),
    })),
    'the same primitives, built from the same',
  );
  assert.equal(bg.ready, false, 'not built yet');
  assert.equal(host.show, false, 'drawn once built');
  sync.dispose();
  bg.dispose();
});

test('a background set is ready from the frame its primitives are built, and draws then', () => {
  const { scene, part, draw } = backgroundDraw([
    'backgroundLines',
    'lineBreaks',
    'setDrawn',
  ]);
  const set = draw.lines({
    id: 'borders',
    clampTo: 'overlay',
    pickable: false,
    build: 'background',
  });
  let drawn = 0;
  set.on('drawn', () => (drawn += 1));
  set.set(borders());
  const host = scene.added[0];
  const building = overlayPrimitives(host);
  part.beforeRender();
  part.afterRender();
  assert.equal(set.ready, false, 'still building after a frame');
  assert.equal(host.show, false);
  assert.equal(drawn, 0, 'not drawn while it builds');
  markReady(building.slice(0, 2));
  part.afterRender();
  assert.equal(set.ready, false, 'every part waited on');
  markReady(building.slice(2));
  assert.equal(set.ready, false, 'told after the frame');
  part.afterRender();
  assert.equal(set.ready, true);
  assert.equal(host.show, true, 'drawn once built');
  assert.equal(drawn, 1, "and 'drawn' then");
  set.dispose();
  assert.equal(scene.added.length, 0);
});

test('a hidden background set at alpha 0 still builds, drawing nothing, and stays hidden', () => {
  const { scene, part, draw } = backgroundDraw();
  const set = draw.lines({
    id: 'waiting',
    clampTo: 'overlay',
    pickable: false,
    build: 'background',
    show: false,
    alpha: 0,
  });
  set.set(borders());
  const host = scene.added[0];
  assert.equal(host.show, false);
  const building = overlayPrimitives(host);
  const updates = [];
  for (const primitive of building)
    primitive.update = function () {
      updates.push({ primitive: this, show: this.show });
    };
  const shows = building.map((p) => p.show);
  // Cesium updates the host each frame; hidden, it updates nothing in it.
  const frameState = { passes: { render: true }, commandList: [] };
  host.update(frameState);
  assert.deepEqual(
    updates.map((u) => u.primitive),
    building,
    'each part still building is updated',
  );
  assert.ok(
    updates.every((u) => u.show === false),
    'hidden for the update: it builds and queues no commands',
  );
  assert.deepEqual(
    building.map((p) => p.show),
    shows,
    'each part shows as it did after',
  );
  assert.deepEqual(frameState.commandList, []);
  // One built is not updated again while the rest build.
  markReady(building.slice(0, 1));
  updates.length = 0;
  host.update(frameState);
  assert.deepEqual(
    updates.map((u) => u.primitive),
    building.slice(1),
  );
  markReady(building.slice(1));
  part.afterRender();
  assert.equal(set.ready, true, 'built while hidden');
  assert.equal(host.show, false, 'and still hidden');
  set.show = true;
  assert.equal(host.show, true);
  set.dispose();
});

test('a write built anew in the background keeps the old lines drawn until it is built', () => {
  const { scene, part, draw } = backgroundDraw();
  const set = draw.lines({
    id: 'borders',
    clampTo: 'overlay',
    pickable: false,
    build: 'background',
  });
  set.set(borders());
  const first = scene.added[0];
  markReady(overlayPrimitives(first));
  part.afterRender();
  assert.equal(set.ready, true);

  set.set(borders(1));
  assert.equal(set.ready, false, 'not ready while the write builds');
  assert.equal(scene.added.length, 2);
  const [old, second] = scene.added;
  assert.equal(old, first, 'the old lines stay…');
  assert.equal(old.show, true, '…drawn');
  assert.equal(second.show, false, 'the new hidden while they build');

  // Written again before that is built: the old lines stay, the unbuilt go.
  set.set(borders(2));
  assert.equal(scene.added.length, 2);
  assert.equal(scene.added[0], first);
  assert.equal(second.isDestroyed(), true);
  const third = scene.added[1];
  part.afterRender();
  assert.equal(scene.added.length, 2, 'still building');
  markReady(overlayPrimitives(third));
  part.afterRender();
  assert.deepEqual(scene.added, [third], 'swapped in one frame');
  assert.equal(first.isDestroyed(), true);
  assert.equal(third.show, true);
  assert.equal(set.ready, true);
  set.dispose();
});

test('a background set disposed while it builds leaves nothing behind', () => {
  const { scene, part, draw } = backgroundDraw();
  const set = draw.lines({
    id: 'borders',
    clampTo: 'overlay',
    pickable: false,
    build: 'background',
  });
  set.set(borders());
  const first = scene.added[0];
  markReady(overlayPrimitives(first));
  part.afterRender();
  set.set(borders(1));
  const second = scene.added[1];
  const building = overlayPrimitives(second);
  set.dispose();
  assert.deepEqual(scene.added, [], 'old and new gone');
  assert.equal(first.isDestroyed(), true);
  assert.equal(second.isDestroyed(), true);
  assert.ok(building.every((p) => p.isDestroyed()));
  // Frames after: nothing to swap, nothing told.
  part.beforeRender();
  part.afterRender();
  assert.deepEqual(scene.added, []);
  assert.equal(set.ready, true, 'a disposed set waits on nothing');
  // A set of the same id is made fresh.
  const again = draw.lines({
    id: 'borders',
    clampTo: 'overlay',
    build: 'background',
  });
  assert.equal(again.ready, true);
  again.dispose();
});

test('a background set with nothing to build is ready at once', () => {
  const { scene, draw } = backgroundDraw();
  const set = draw.lines({
    id: 'empty',
    clampTo: 'overlay',
    build: 'background',
  });
  assert.equal(set.ready, true, 'nothing written');
  set.set([]);
  assert.equal(set.ready, true, 'nothing in the write');
  set.set([
    {
      id: 'stem',
      positions: [at(0, 0), at(0, 0)],
      widthPx: 1,
      mode: 'draped',
      style: { kind: 'solid', color: [1, 1, 1, 1] },
    },
  ]);
  assert.equal(set.ready, true, 'nothing in the write draws');
  assert.equal(scene.added[0].show, true);
  set.dispose();
});

test('without the capability, a set asking for the background builds at once and has no ready', () => {
  const { scene, draw } = backgroundDraw(['lineBreaks']);
  const set = draw.lines({
    id: 'borders',
    clampTo: 'overlay',
    pickable: false,
    build: 'background',
  });
  set.set(borders());
  assert.ok(
    overlayPrimitives(scene.added[0]).every((p) => p.asynchronous === false),
  );
  assert.equal('ready' in set, false);
  set.dispose();
});

test('with the capability every set has a ready, true for any but background lines', () => {
  const { draw } = backgroundDraw();
  for (const kind of ['icons', 'points', 'lines', 'shapes']) {
    const set = draw[kind]({ id: kind });
    assert.equal(set.ready, true, kind);
    set.dispose();
  }
  // Shapes never build in the background.
  const shapes = draw.shapes({ id: 'cells', build: 'background' });
  assert.equal(shapes.ready, true);
  shapes.dispose();
});

test('a line in runs that moved is told from one sent again as it was, short or long', () => {
  /** A coast of `points` points in two runs, packed, `shift` degrees on. */
  const coast = (points, shift, color) => {
    const positions = new Float64Array(points * 3);
    for (let k = 0; k < points; k++) {
      const p = at(shift + k * 0.01, 5);
      positions.set([p.x, p.y, p.z], k * 3);
    }
    return {
      id: 'coast',
      positions,
      breaks: [points / 2],
      widthPx: 1.5,
      mode: 'draped',
      style: { kind: 'solid', color },
    };
  };
  const white = [1, 1, 1, 1];
  const red = [1, 0, 0, 1];
  for (const points of [4, 400]) {
    const { scene, draw } = backgroundDraw();
    const set = draw.lines({
      id: `borders ${points}`,
      clampTo: 'overlay',
      pickable: false,
    });
    const drawn = () => {
      const all = scene.added.flatMap((host) => overlayPrimitives(host));
      assert.equal(all.length, 1);
      return all[0];
    };
    set.upsert([coast(points, 0, white)]);
    const first = drawn();
    set.upsert([coast(points, 0, white)]);
    assert.equal(drawn(), first, 'sent again as it was: not built anew');
    set.upsert([coast(points, 1, white)]);
    const moved = drawn();
    assert.notEqual(moved, first, 'moved: built anew');
    set.upsert([coast(points, 1, red)]);
    assert.equal(drawn(), moved, 'then recoloured where it is');
    assert.equal(moved.appearance.material.uniforms.color.green, 0);
    set.dispose();
  }
});
