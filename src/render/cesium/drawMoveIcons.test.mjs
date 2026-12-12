import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from './draw.js';
import { fakeDrawScene } from '../../testSupport/fakeDrawScene.mjs';

// One clock for every set, so their rows' times are written alike.
const NOW = Date.UTC(2026, 0, 1);
const date = () => NOW;

const at = (lon, lat, h = 10_000) => ({
  ...Cesium.Cartesian3.fromDegrees(lon, lat, h),
});
const look = { image: 'a.png', size: [20, 20], rotationMode: 'course' };
const lerp = (step, from) => ({
  kind: 'lerp',
  from: at(-97 + from, 30),
  to: at(-97 + from + 0.1, 30.05),
  t0: NOW + 1_000 * step,
  t1: NOW + 1_000 * step + 5_000,
  course0Deg: 40 + step,
  courseSlopeDeg: 0.5,
});
const arc = (step, from) => ({
  kind: 'arc',
  fix: at(-97 + from, 30.1),
  t0: NOW + 1_000 * step,
  minDtS: 0,
  maxDtS: 30,
  speedMps: 220 + step,
  trackDeg: 80 + step,
  turnRateDps: 1.5,
  climbMps: 2,
});

/** An icon set on the GPU, and every number its rows are drawn from. */
function drawn() {
  const scene = fakeDrawScene({ mode: Cesium.SceneMode.SCENE3D, events: true });
  const part = createCesiumDraw({
    scene,
    report: (error) => assert.fail(error),
    date,
  });
  const set = part.port.icons({ id: 'icons:moved' });
  const rows = () => {
    const gpu = part.sets.get('icons:moved').gpu.set;
    const out = {};
    for (const name of ['segments', 'style', 'colors', 'extras'])
      out[name] = Array.from(gpu[name]);
    out.rows = ['one', 'two', 'ground'].map((id) => gpu.row(id));
    return out;
  };
  return { set, rows };
}

/** The moves of step `step`: 'one' turns from a lerp to an arc and back,
 *  'two' the other way, 'ground' stays on the ground. */
const movesAt = (step) => [
  {
    id: 'one',
    pos: at(-97 + step * 0.1, 30),
    course: step,
    motion: step % 2 ? arc(step, step * 0.1) : lerp(step, step * 0.1),
  },
  {
    id: 'two',
    pos: at(-96 + step * 0.1, 30),
    motion: step % 2 ? lerp(step, 1 + step * 0.1) : arc(step, 1 + step * 0.1),
    courseGlide: { fromCourseDeg: step, t0: NOW, rateDps: 3 },
  },
  {
    id: 'ground',
    pos: at(-95 + step * 0.1, 30, 0),
    motion: lerp(step, 2 + step * 0.1),
  },
];

test('icons moved by moveIcons draw what the same moves handed over as items draw', () => {
  const a = drawn();
  const b = drawn();
  const looks = {
    one: { ...look },
    two: { ...look },
    ground: { ...look, height: 'clampGround' },
  };
  const first = movesAt(0).map((move) => ({ ...looks[move.id], ...move }));
  a.set.set(first.map((item) => structuredClone(item)));
  b.set.set(first.map((item) => structuredClone(item)));
  assert.deepEqual(a.rows(), b.rows());
  // One reused object, as a caller reading columns gives it.
  const reused = {};
  for (let step = 1; step <= 6; step++) {
    const moves = movesAt(step);
    const took = a.set.moveIcons(moves.length, (k) => {
      for (const key of Object.keys(reused)) delete reused[key];
      return Object.assign(reused, structuredClone(moves[k]));
    });
    assert.equal(took, true);
    b.set.upsert(moves.map((move) => ({ ...looks[move.id], ...move })));
    assert.deepEqual(a.rows(), b.rows(), `step ${step}`);
    // A new look once, as an item: it keeps the move given before it.
    if (step === 3) {
      looks.two.scale = 1.5;
      const item = { ...looks.two, ...moves[1] };
      a.set.upsert([structuredClone(item)]);
      b.set.upsert([structuredClone(item)]);
      assert.deepEqual(a.rows(), b.rows(), 'a new look');
    }
  }
});

test('moveIcons skips ids it does not have, and a set off the GPU or disposed answers that it cannot', () => {
  const { set, rows } = drawn();
  set.set([{ id: 'one', ...look, pos: at(-97, 30), motion: lerp(0, 0) }]);
  const before = rows();
  const move = { id: 'nobody', pos: at(0, 0), motion: lerp(1, 0) };
  assert.equal(
    set.moveIcons(1, () => move),
    true,
  );
  assert.deepEqual(rows(), before);
  const scene = fakeDrawScene({ mode: Cesium.SceneMode.SCENE3D, events: true });
  const part = createCesiumDraw({ scene, report: (e) => assert.fail(e) });
  const empty = part.port.icons({ id: 'icons:empty' });
  assert.equal(
    empty.moveIcons(1, () => move),
    false,
  );
  const lines = part.port.lines({ id: 'lines' });
  assert.equal(lines.moveIcons?.(1, () => move) ?? false, false);
  set.dispose();
  assert.equal(
    set.moveIcons(1, () => move),
    false,
  );
});

test('a move keeps the height last written, reads the next columns whole, and a lerp needs no pos', () => {
  const { set, rows } = drawn();
  const item = { id: 'one', ...look, pos: at(-97, 30), motion: lerp(0, 0) };
  set.set([item]);
  const twin = drawn();
  twin.set.set([structuredClone(item)]);
  // The caller's item changed without being handed over: not drawn.
  item.height = 'clampGround';
  const move = { id: 'one', motion: lerp(1, 0.1) };
  assert.equal(
    set.moveIcons(1, () => move),
    true,
  );
  twin.set.upsert([{ ...look, ...move }]);
  assert.deepEqual(rows().style, twin.rows().style);
  assert.deepEqual(rows().segments, twin.rows().segments);
});

test('columns after a move are read whole, as after an item', () => {
  const a = drawn();
  const b = drawn();
  const columns = (xs, dirty) => ({
    ids: ['A', 'B'],
    positions: new Float64Array([xs[0], 1, 1, xs[1], 1, 1]),
    ...(dirty ? { dirty } : {}),
  });
  for (const { set } of [a, b]) set.setColumns(columns([20, 40]));
  a.set.moveIcons(1, () => ({ id: 'A', pos: { x: 30, y: 1, z: 1 } }));
  b.set.upsert([{ id: 'A', pos: { x: 30, y: 1, z: 1 } }]);
  for (const { set } of [a, b])
    set.setColumns(columns([20, 50], [{ start: 1, end: 1 }]));
  assert.deepEqual(a.rows(), b.rows());
});

test('a move refused owes no drawn', () => {
  const scene = fakeDrawScene({ mode: Cesium.SceneMode.SCENE3D, events: true });
  const part = createCesiumDraw({ scene, report: (e) => assert.fail(e), date });
  const icons = part.port.icons({ id: 'icons:none' });
  let drawnCount = 0;
  icons.on?.('drawn', () => (drawnCount += 1));
  assert.equal(
    icons.moveIcons(1, () => ({ id: 'x', pos: at(0, 0) })),
    false,
  );
  scene.render?.();
  assert.equal(drawnCount, 0);
});
