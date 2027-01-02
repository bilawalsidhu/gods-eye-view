import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { rng } from '../testSupport/rng.mjs';
import { DetectionOffView } from './detectionOffView.js';
import { worldCellKeyAt, worldCellWidthMeters } from './worldHierarchy.js';
import {
  DetectionRowReader,
  PARAM_COUNT,
  PARAM_HALF_DEN,
  PARAM_HALF_MAX,
  PARAM_HALF_MIN,
  PARAM_HALF_NUM,
  PARAM_HALF_PAD,
  PARAM_LIMB_M,
  PARAM_ORIENT_MIN_PX,
  PARAM_RECEDES,
  PARAM_SCALE_FLOOR,
  PARAM_SHRINK,
  PARAM_START_LIMB_RATIO,
  PARAM_STRENGTH,
  FLAG_TURN_AS_MODEL,
  FLAG_TURN_AT_TRUE_SIZE,
  FLAG_TURN_BY_HEADING,
  OUT_HALF_HEIGHT,
  OUT_HALF_WIDTH,
  SIZE_FIXED,
  SIZE_ICON,
  SIZE_NONE,
  SIZE_STRIDE,
} from './detectionSource.js';

const WIDTH = 1600;
const HEIGHT = 900;
const REACH_PX = 192;

/** One slot's columns, sized by its type unless told. */
function oneSlot(kind = SIZE_NONE, size = []) {
  const cols = {
    overrideFrame: new Uint32Array(1),
    frame: 1,
    override: new Float64Array(8),
    sizeKind: Uint8Array.of(kind),
    size: new Float64Array(SIZE_STRIDE).fill(Number.NaN),
    params: new Float64Array(PARAM_COUNT),
    flags: new Uint16Array(1),
    course: new Float64Array(1),
  };
  cols.size.set(size);
  cols.params[PARAM_HALF_NUM] = 1;
  cols.params[PARAM_HALF_DEN] = 2;
  cols.params[PARAM_HALF_MAX] = Number.POSITIVE_INFINITY;
  cols.params[PARAM_SHRINK] = 1;
  cols.params[PARAM_SCALE_FLOOR] = 1;
  cols.params[PARAM_START_LIMB_RATIO] = 0.5;
  return cols;
}

/** A camera at a place, height and turn: its pose and view projection. */
function look(lon, lat, height, heading, pitch) {
  const camera = new Cesium.Camera({
    canvas: { clientWidth: WIDTH, clientHeight: HEIGHT },
    drawingBufferWidth: WIDTH,
    drawingBufferHeight: HEIGHT,
    mapProjection: new Cesium.GeographicProjection(),
    mode: Cesium.SceneMode.SCENE3D,
    camera: {},
  });
  camera.frustum.aspectRatio = WIDTH / HEIGHT;
  camera.frustum.fov = Cesium.Math.toRadians(60);
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(lon, lat, height),
    orientation: { heading, pitch, roll: 0 },
  });
  const vp = Cesium.Matrix4.multiply(
    camera.frustum.projectionMatrix,
    camera.viewMatrix,
    new Cesium.Matrix4(),
  );
  return { camera, vp };
}

/** How far outside the view (px) the point is, 0 in it, Infinity behind. */
function pxOutside(vp, [x, y, z]) {
  const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (w <= 0) return Number.POSITIVE_INFINITY;
  const sx =
    (((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w) * 0.5 + 0.5) * WIDTH;
  const sy =
    (0.5 - ((vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w) * 0.5) * HEIGHT;
  return Math.max(0, -sx, sx - WIDTH, -sy, sy - HEIGHT);
}

const at = (lon, lat, h) => {
  const p = Cesium.Cartesian3.fromDegrees(lon, lat, h);
  return Float64Array.of(p.x, p.y, p.z);
};

test('no contact passed over shares a group cell with one in view, seen from anywhere', () => {
  const random = rng(20_261_231);
  const off = new DetectionOffView();
  const cols = oneSlot();
  let passed = 0;
  let kept = 0;
  let underHigh = 0;
  for (let view = 0; view < 160; view++) {
    const lon = random() * 360 - 180;
    // The corners of the cube the cells are cut from too.
    const lat = view % 4 === 0 ? 35.26 : random() * 176 - 88;
    const height = 10 ** (4.6 + random() * 2);
    const heading = random() * Math.PI * 2;
    const { vp } = look(
      view % 4 === 0 ? 45 + 90 * (view % 3) : lon,
      lat,
      height,
      heading,
      view % 3 === 0 ? -1.57 : -0.4 - random() * 1.1,
    );
    const mpp = (height * 1.1547) / HEIGHT;
    const level = Math.max(
      2,
      Math.min(14, Math.round(Math.log2(10_007_543 / (mpp * 84)))),
    );
    const span = Math.min(60, (height / 111_000) * 4);
    const lon0 = view % 4 === 0 ? 45 + 90 * (view % 3) : lon;
    const points = [];
    for (let i = 0; i < 1_500; i++)
      points.push(
        at(
          lon0 + ((random() - 0.5) * span) / Math.cos((lat * Math.PI) / 180),
          Math.max(-89.9, Math.min(89.9, lat + (random() - 0.5) * span)),
          i % 60 === 0 ? 3e5 + random() * 2e6 : random() * 14_000,
        ),
      );
    off.begin(vp, WIDTH, HEIGHT, worldCellWidthMeters(level));
    for (const p of points) off.noteHigh(cols, 0, p);
    if (!off.on) continue;
    const inView = new Map();
    points.forEach((p, i) => {
      if (pxOutside(vp, p) <= REACH_PX)
        inView.set(worldCellKeyAt(p, level), i % 60 === 0);
    });
    for (const p of points) {
      const cell = worldCellKeyAt(p, level);
      if (off.passes(cols, 0, p)) {
        passed++;
        assert.ok(!inView.has(cell), `view ${view}: its cell is in view`);
        assert.ok(pxOutside(vp, p) > REACH_PX, `view ${view}: in view`);
      } else {
        kept++;
        if (inView.get(cell) && pxOutside(vp, p) > REACH_PX) underHigh++;
      }
    }
  }
  assert.ok(passed > 50_000, `${passed} passed over, ${kept} read`);
  assert.ok(underHigh > 20, `${underHigh} under a high contact in view`);
});

test('a contact passed over has no part of its bracket in view, whatever its size', () => {
  const random = rng(77);
  const off = new DetectionOffView();
  const reader = new DetectionRowReader();
  let passed = 0;
  let seen;
  for (let i = 0; i < 30_000; i++) {
    const height = 10 ** (2.3 + random() * 4);
    if (i % 50 === 0)
      seen = look(8, 46, height, random() * 6, -1.57 + random());
    const { camera, vp } = seen;
    const eye = camera.positionWC;
    const reach = Math.max(2_000, camera.positionCartographic.height);
    const ground = camera.positionCartographic;
    const deg = Cesium.Math.toDegrees;
    const p = at(
      deg(ground.longitude) + ((random() - 0.5) * 8 * reach) / 77_000,
      deg(ground.latitude) + ((random() - 0.5) * 6 * reach) / 111_000,
      random() * 200,
    );
    const turned = i % 3 !== 0;
    const length = 10 ** (1 + random() * 2);
    const cols = oneSlot(i % 7 === 0 ? SIZE_FIXED : SIZE_ICON, [
      10 + random() * 90,
      i % 5 === 0 ? Number.NaN : length * 10 ** (random() - 0.4),
      1_000,
      0.5 + random() * 2,
      8_000_000,
      0.3 + random(),
      ...(turned
        ? [length / 6, length, length / 8, length * (0.5 + random())]
        : []),
    ]);
    const q = cols.params;
    q[PARAM_HALF_PAD] = 2;
    q[PARAM_HALF_MIN] = 6;
    q[PARAM_ORIENT_MIN_PX] = 12;
    q[PARAM_RECEDES] = i % 2;
    q[PARAM_LIMB_M] = 4e6;
    q[PARAM_STRENGTH] = random();
    q[PARAM_SCALE_FLOOR] = 0.4;
    cols.flags[0] =
      FLAG_TURN_BY_HEADING |
      (i % 4 === 1 ? FLAG_TURN_AS_MODEL : 0) |
      (i % 4 === 2 ? FLAG_TURN_AT_TRUE_SIZE : 0);
    cols.course[0] = random() * 360;
    off.begin(vp, WIDTH, HEIGHT, 0);
    if (!off.passes(cols, 0, p)) continue;
    passed++;
    reader.view(
      {
        position: eye,
        direction: camera.directionWC,
        up: camera.upWC,
        right: camera.rightWC,
        fovy: camera.frustum.fovy,
      },
      eye,
      HEIGHT,
    );
    reader.bracket(cols, 0, p);
    const half = Math.max(
      reader.out[OUT_HALF_WIDTH],
      reader.out[OUT_HALF_HEIGHT],
    );
    assert.ok(
      pxOutside(vp, p) > half,
      `${i}: ${half} px at ${pxOutside(vp, p)} px outside`,
    );
  }
  assert.ok(passed > 3_000, `${passed} passed over`);
});

test('a contact that cannot be told is read', () => {
  const off = new DetectionOffView();
  const { vp } = look(0, 0, 50_000, 0, -1.57);
  const far = at(30, 0, 0);
  const begin = () => off.begin(vp, WIDTH, HEIGHT, 20_000);
  begin();
  assert.equal(off.passes(oneSlot(), 0, far), true);
  const placed = oneSlot();
  placed.overrideFrame[0] = 1;
  assert.equal(off.passes(placed, 0, far), false, 'placed this frame');
  assert.equal(off.passes(oneSlot(SIZE_FIXED, [300, 10]), 0, far), false);
  assert.equal(
    off.passes(oneSlot(SIZE_FIXED, [Number.NaN, 10]), 0, far),
    false,
  );
  assert.equal(off.passes(oneSlot(SIZE_ICON, []), 0, far), false);
  assert.equal(off.passes(oneSlot(), 0, at(30, 0, 400_000)), false, 'high');
  const wide = oneSlot(SIZE_FIXED, [300, 300]);
  off.noteHigh(oneSlot(), 0, at(30, 0, 60_000));
  assert.equal(off.passes(oneSlot(), 0, far), true, 'under one out of view');
  off.noteHigh(wide, 0, at(30, 0, 60_000));
  assert.equal(off.passes(oneSlot(), 0, far), false, 'its bracket may show');
  begin();
  assert.equal(
    off.passes(oneSlot(), 0, Float64Array.of(Number.NaN, 0, 0)),
    false,
  );
  // More high contacts in view than are kept, and cells as wide as the globe.
  for (let i = 0; i < 80; i++) off.noteHigh(oneSlot(), 0, at(0, 0, 25_000 + i));
  assert.equal(off.on, false);
  off.begin(vp, WIDTH, HEIGHT, 5_000_000);
  assert.equal(off.on, false);
  assert.equal(begin(), true);
  assert.equal(off.on, true, 'a later paint starts again');
});
