/**
 * GPU icon sets (gpuIcons.js) allocate nothing a row once settled: items
 * upserted again as they are and columns written again as they were take
 * nothing but a call's few bytes; rows whose segments move on every frame
 * (items, `moveIcons`, columns) take no copies, only the few numbers V8
 * boxes as they are written, under a budget a row. Each scenario is sampled
 * in a predictable V8 of its own (testSupport/predictableV8.mjs), so no
 * other scenario's values reach the code first; a control making new items
 * every frame goes past every budget.
 */
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createCesiumDraw } from './draw.js';
import {
  iconCourse,
  iconPosition,
  motionPosition,
} from '../motion/iconMotion.js';
import { fakeDrawScene } from '../../testSupport/fakeDrawScene.mjs';
import { predictableTests } from '../../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../../testSupport/allocationSampler.mjs';

/**
 * The literal shapes a layer's items are made in, given values that are not
 * numbers once, as some code in an app always does: V8 then keeps every
 * such literal's numbers boxed, so reading them boxes nothing and writing
 * them boxes each. Copies written in place must be of shapes of their own.
 * Never read: it works by being made, so keep it.
 */
export const MIXED_SHAPES = [
  { x: null, y: null, z: null },
  { lon: null, lat: null, height: null },
  {
    kind: null,
    from: null,
    to: null,
    t0: null,
    t1: null,
    course0Deg: null,
  },
  { kind: null, courseDeg: null },
  { fromCourseDeg: null, t0: null, rateDps: null },
];

const N = 400;
// A row's budget a frame where its segment changes on every frame: its
// numbers boxed as written and handed on, never a copy of anything (which
// took 600 to 800 B a row before).
const LERP_ROW_BYTES = 96;
const HOLD_ROW_BYTES = 224;
const MOVE_ROW_BYTES = 64;
const COLUMN_ROW_BYTES = 160;
const LOOK_ROW_BYTES = 64;
const WARM_FRAMES = 300;
const FRAMES = 100;
const BASE_MS = Date.UTC(2026, 0, 1, 12);

function drawOver() {
  const scene = fakeDrawScene({ timeMs: BASE_MS });
  const part = createCesiumDraw({
    scene,
    report: (error) => assert.fail(error),
  });
  return { scene, part, draw: part.port };
}

/** An ECEF point near Rotterdam, `i` places along. */
function ecefAt(i) {
  const c = Cesium.Cartesian3.fromDegrees(4.1 + i * 0.001, 51.95, 2);
  return { x: c.x, y: c.y, z: c.z };
}

/** Items moving on lerps, each in an object of its own, kept. */
function lerpItems() {
  const items = [];
  for (let i = 0; i < N; i++) {
    const from = ecefAt(i);
    const to = ecefAt(i + 0.5);
    items.push({
      id: `lerp${i}`,
      pos: { x: from.x, y: from.y, z: from.z },
      image: 'ship.png',
      size: [24, 24],
      color: [1, 0.5, 0.25, 1],
      rotationMode: 'course',
      course: 30.5,
      motion: {
        kind: 'lerp',
        from,
        to,
        t0: BASE_MS,
        t1: BASE_MS + 5000,
        course0Deg: 30.5,
      },
    });
  }
  return items;
}

/** Items holding at lon/lat/height places, a course glide each. */
function holdItems() {
  const items = [];
  for (let i = 0; i < N; i++)
    items.push({
      id: `hold${i}`,
      pos: { lon: 4.1 + i * 0.001, lat: 51.95, height: 10.5 },
      image: 'ship.png',
      size: [24, 24],
      rotationMode: 'course',
      course: 12.5,
      motion: { kind: 'hold', courseDeg: 12.5 },
      courseGlide: { fromCourseDeg: 2.5, t0: BASE_MS, rateDps: 3.5 },
    });
  return items;
}

/** Each lerp item's segment one step on: new ends and times, in place. */
function stepLerps(items, k) {
  for (let i = 0; i < items.length; i++) {
    const m = items[i].motion;
    m.t0 = BASE_MS + k * 1000;
    m.t1 = BASE_MS + k * 1000 + 5000;
    m.from.x += 0.25;
    m.to.x += 0.25;
    m.course0Deg = 30.5 + (k % 7) * 0.5;
  }
}

/** Each hold item a little on, its glide begun again, in place. */
function stepHolds(items, k) {
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    item.pos.lon = 4.1 + i * 0.001 + (k % 11) * 1e-6;
    item.motion.courseDeg = 12.5 + (k % 5) * 0.25;
    item.courseGlide.t0 = BASE_MS + k * 1000;
  }
}

/** A frame's bytes for a set's call, whatever its rows: under this. */
const CALL_BYTES = 256;

/** Nothing a row: no more than a call's bytes a frame, whatever N is. */
function assertSettled(sampled, what) {
  const perFrame = sampled.bytes / FRAMES;
  assert.ok(
    perFrame <= CALL_BYTES,
    `${what}: ${perFrame.toFixed(1)} B a frame\n${sampled.found.join('\n')}`,
  );
}

/** At most `budget` bytes a row a frame (V8's boxed numbers, no copies). */
function assertPerRow(sampled, budget, what) {
  const perRow = sampled.bytes / FRAMES / N;
  assert.ok(
    perRow <= budget,
    `${what}: ${perRow.toFixed(1)} B a row a frame\n${sampled.found.join('\n')}`,
  );
}

/** Course `b` from `a`, degrees, the short way round. */
const turnBetween = (a, b) => Math.abs(((b - a + 540) % 360) - 180);

/**
 * Outside the sampling: rows `ids[i]` of set `setId` draw `items[i]` (its
 * last place, motion, course and glide) at epoch ms `times`, read near the
 * set's time base (its seconds are 32-bit floats).
 */
function assertRowsDraw(part, setId, ids, items, times) {
  const gpu = part.sets.get(setId).gpu.set;
  gpu.rebase(Cesium.JulianDate.fromDate(new Date(times[0])));
  for (let k = 0; k < ids.length; k++) {
    const row = gpu.row(ids[k]);
    assert.ok(row >= 0, `${ids[k]} has a row`);
    for (const ms of times) {
      const seconds = gpu.seconds(Cesium.JulianDate.fromDate(new Date(ms)));
      const p = gpu.position(row, seconds, { x: 0, y: 0, z: 0 });
      const want = iconPosition(items[k], ms);
      const off = Math.hypot(p.x - want.x, p.y - want.y, p.z - want.z);
      assert.ok(off < 0.05, `${ids[k]} at ${ms}: ${off} m off`);
      const turn = turnBetween(
        gpu.course(row, seconds),
        iconCourse(items[k], ms),
      );
      assert.ok(turn < 0.01, `${ids[k]} at ${ms}: course ${turn}° off`);
    }
  }
}

const upsertAgain = predictableTests(
  import.meta.url,
  'GPU icons: items upserted again as they are allocate nothing (predictable V8)',
);
upsertAgain(
  'items upserted again as they are allocate nothing in GPU icons',
  async () => {
    const { draw } = drawOver();
    const set = draw.icons({ id: 'alloc:same' });
    const items = lerpItems();
    set.set(items);
    const frame = () => set.upsert(items);
    for (let f = 0; f < WARM_FRAMES; f++) frame();
    const sampled = await sampleAllocations(() => {
      for (let f = 0; f < FRAMES; f++) frame();
    });
    assertSettled(sampled, 'upserted as they are');
  },
);

const lerpsOn = predictableTests(
  import.meta.url,
  'GPU icons: lerps moved on every frame make no copies (predictable V8)',
);
lerpsOn(
  'items whose lerps move on every frame make no copies in GPU icons',
  async () => {
    const { part, draw } = drawOver();
    const set = draw.icons({ id: 'alloc:lerps' });
    const items = lerpItems();
    set.set(items);
    let k = 0;
    // The layer's own stepping is not what is sampled: only `frame`.
    const frame = () => set.upsert(items);
    for (let f = 0; f < WARM_FRAMES; f++) {
      stepLerps(items, ++k);
      frame();
    }
    const sampled = await sampleAllocations(() => {
      for (let f = 0; f < FRAMES; f++) {
        stepLerps(items, ++k);
        frame();
      }
    });
    assertPerRow(sampled, LERP_ROW_BYTES, 'lerps on');
    const last = items[N - 1].motion;
    assertRowsDraw(
      part,
      'alloc:lerps',
      [items[0].id, items[N - 1].id],
      [items[0], items[N - 1]],
      [last.t0, last.t0 + 2500, last.t1],
    );
  },
);

const holdsOn = predictableTests(
  import.meta.url,
  'GPU icons: holds at lon/lat moved on every frame make no copies (predictable V8)',
);
holdsOn(
  'items holding at lon/lat places moved on every frame make no copies in GPU icons',
  async () => {
    const { part, draw } = drawOver();
    const set = draw.icons({ id: 'alloc:holds' });
    const items = holdItems();
    set.set(items);
    let k = 0;
    const frame = () => set.upsert(items);
    for (let f = 0; f < WARM_FRAMES; f++) {
      stepHolds(items, ++k);
      frame();
    }
    const sampled = await sampleAllocations(() => {
      for (let f = 0; f < FRAMES; f++) {
        stepHolds(items, ++k);
        frame();
      }
    });
    assertPerRow(sampled, HOLD_ROW_BYTES, 'holds on');
    // Where they hold, and their course as it glides on from its new start.
    const t0 = items[0].courseGlide.t0;
    assertRowsDraw(
      part,
      'alloc:holds',
      [items[0].id, items[N - 1].id],
      [items[0], items[N - 1]],
      [t0, t0 + 1000, t0 + 2000],
    );
  },
);

const movesOn = predictableTests(
  import.meta.url,
  'GPU icons: rows moved by their motion alone make no copies (predictable V8)',
);
movesOn(
  'rows moved by their motion alone on every frame make no copies in GPU icons',
  async () => {
    const { part, draw } = drawOver();
    const set = draw.icons({ id: 'alloc:moves' });
    const items = lerpItems();
    set.set(items);
    // A move for each row, written before each frame (the layer's work,
    // not what is sampled), handed over by index.
    const moves = items.map((item) => ({
      id: item.id,
      pos: { x: 0, y: 0, z: 0 },
      course: 30.5,
      motion: {
        kind: 'lerp',
        from: { x: 0, y: 0, z: 0 },
        to: { x: 0, y: 0, z: 0 },
        t0: 0,
        t1: 0,
        course0Deg: 30.5,
      },
    }));
    let k = 0;
    const step = () => {
      k++;
      for (let i = 0; i < N; i++) {
        const m = items[i].motion;
        const move = moves[i];
        move.pos.x = m.from.x;
        move.pos.y = m.from.y;
        move.pos.z = m.from.z;
        move.motion.from.x = m.from.x + k * 0.25;
        move.motion.from.y = m.from.y;
        move.motion.from.z = m.from.z;
        move.motion.to.x = m.to.x + k * 0.25;
        move.motion.to.y = m.to.y;
        move.motion.to.z = m.to.z;
        move.motion.t0 = BASE_MS + k * 1000;
        move.motion.t1 = BASE_MS + k * 1000 + 5000;
      }
    };
    const at = (i) => moves[i];
    const options = { requestRender: true };
    // Every move taken: a refused one would write nothing.
    let refused = 0;
    const frame = () => {
      if (set.moveIcons(N, at, options) !== true) refused++;
    };
    for (let f = 0; f < WARM_FRAMES; f++) {
      step();
      frame();
    }
    const sampled = await sampleAllocations(() => {
      for (let f = 0; f < FRAMES; f++) {
        step();
        frame();
      }
    });
    assertPerRow(sampled, MOVE_ROW_BYTES, 'moves');
    assert.equal(refused, 0, 'moves refused');
    // Each row draws its last move: at its start, then halfway along it.
    const gpu = part.sets.get('alloc:moves').gpu.set;
    // Read near the set's time base: its seconds are 32-bit floats.
    gpu.rebase(Cesium.JulianDate.fromDate(new Date(moves[0].motion.t0)));
    for (const i of [0, N - 1]) {
      const m = moves[i].motion;
      const row = gpu.row(items[i].id);
      for (const f of [0, 0.5]) {
        const ms = m.t0 + f * (m.t1 - m.t0);
        const p = gpu.position(
          row,
          gpu.seconds(Cesium.JulianDate.fromDate(new Date(ms))),
          { x: 0, y: 0, z: 0 },
        );
        const want = motionPosition(m, moves[i].pos, ms);
        const off = Math.hypot(p.x - want.x, p.y - want.y, p.z - want.z);
        assert.ok(off < 0.05, `${items[i].id} at ${f}: ${off} m off`);
      }
    }
  },
);

const columnsOn = predictableTests(
  import.meta.url,
  'GPU icons: columns with new positions make no copies (predictable V8)',
);
columnsOn(
  'columns written again with new positions and courses make no copies in GPU icons',
  async () => {
    const { part, draw } = drawOver();
    const set = draw.icons({ id: 'alloc:columns' });
    const ids = Array.from({ length: N }, (_, i) => `col${i}`);
    const positions = new Float64Array(N * 3);
    const courses = new Float64Array(N);
    const colors = new Uint8Array(N * 4).fill(200);
    for (let i = 0; i < N; i++) {
      const p = ecefAt(i);
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;
    }
    const columns = { ids, positions, courses, colors };
    set.setColumns(columns);
    let k = 0;
    const step = () => {
      k++;
      for (let i = 0; i < N; i++) {
        positions[i * 3] += 0.25;
        courses[i] = (k * 0.5) % 360;
      }
    };
    const frame = () => set.setColumns(columns);
    for (let f = 0; f < WARM_FRAMES; f++) {
      step();
      frame();
    }
    const sampled = await sampleAllocations(() => {
      for (let f = 0; f < FRAMES; f++) {
        step();
        frame();
      }
    });
    assertPerRow(sampled, COLUMN_ROW_BYTES, 'columns');
    // The rows draw the last positions and courses written.
    const at = (i) => ({
      pos: {
        x: positions[i * 3],
        y: positions[i * 3 + 1],
        z: positions[i * 3 + 2],
      },
      course: courses[i],
    });
    assertRowsDraw(
      part,
      'alloc:columns',
      [ids[0], ids[N - 1]],
      [at(0), at(N - 1)],
      [BASE_MS],
    );
  },
);

const looksOn = predictableTests(
  import.meta.url,
  'GPU icons: columns with new colours, scales and alphas make no copies (predictable V8)',
);
looksOn(
  'columns written again with new colours, scales and alphas make no copies in GPU icons',
  async () => {
    const { part, draw } = drawOver();
    const set = draw.icons({ id: 'alloc:looks' });
    const ids = Array.from({ length: N }, (_, i) => `look${i}`);
    const positions = new Float64Array(N * 3);
    const scales = new Float32Array(N).fill(1);
    const alphas = new Float32Array(N).fill(1);
    const colors = new Uint8Array(N * 4).fill(200);
    for (let i = 0; i < N; i++) {
      const p = ecefAt(i);
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;
    }
    const columns = { ids, positions, scales, alphas, colors };
    set.setColumns(columns);
    let k = 0;
    const step = () => {
      k++;
      for (let i = 0; i < N; i++) {
        // Ends (k = 400) on a scale it did not start at.
        scales[i] = 1 + (k % 7) * 0.125;
        alphas[i] = 0.5 + (k % 4) * 0.125;
        colors[i * 4] = (k * 3 + i) % 256;
        colors[i * 4 + 3] = 128 + (k % 64);
      }
    };
    const frame = () => set.setColumns(columns);
    for (let f = 0; f < WARM_FRAMES; f++) {
      step();
      frame();
    }
    const sampled = await sampleAllocations(() => {
      for (let f = 0; f < FRAMES; f++) {
        step();
        frame();
      }
    });
    assertPerRow(sampled, LOOK_ROW_BYTES, 'looks');
    // The rows draw the last colours, scales and alphas written.
    const gpu = part.sets.get('alloc:looks').gpu.set;
    for (const i of [0, N - 1]) {
      const row = gpu.row(ids[i]);
      assert.ok(row >= 0, `${ids[i]} has a row`);
      const { red, green, blue, alpha } = gpu.color(row);
      assert.deepEqual(
        [red, green, blue, alpha].map((c) => Math.round(c * 255)),
        Array.from(colors.subarray(i * 4, i * 4 + 4)),
      );
      assert.notEqual(scales[i], 1, 'a scale it did not start at');
      assert.equal(gpu.scale(row), scales[i]);
      assert.equal(gpu.alpha(row), alphas[i]);
    }
  },
);

const columnsSame = predictableTests(
  import.meta.url,
  'GPU icons: columns written again as they were allocate nothing (predictable V8)',
);
columnsSame(
  'columns written again as they were allocate nothing in GPU icons',
  async () => {
    const { draw } = drawOver();
    const set = draw.icons({ id: 'alloc:columns-same' });
    const ids = Array.from({ length: N }, (_, i) => `col${i}`);
    const positions = new Float64Array(N * 3);
    const courses = new Float64Array(N).fill(45.5);
    const colors = new Uint8Array(N * 4).fill(200);
    for (let i = 0; i < N; i++) {
      const p = ecefAt(i);
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;
    }
    const columns = { ids, positions, courses, colors };
    const frame = () => set.setColumns(columns);
    for (let f = 0; f < WARM_FRAMES; f++) frame();
    const sampled = await sampleAllocations(() => {
      for (let f = 0; f < FRAMES; f++) frame();
    });
    assertSettled(sampled, 'columns as they were');
  },
);

const control = predictableTests(
  import.meta.url,
  'GPU icons: the control allocates (predictable V8)',
);
control(
  'control: a GPU icon set given new items every frame goes past every budget',
  async () => {
    const { draw } = drawOver();
    const set = draw.icons({ id: 'alloc:control' });
    const items = lerpItems();
    set.set(items);
    let k = 0;
    // New items every frame (as a layer copying its items would hand
    // them): looks and segments copied for each.
    const frame = () => {
      k++;
      const fresh = new Array(N);
      for (let i = 0; i < N; i++) {
        const item = items[i];
        fresh[i] = {
          ...item,
          size: [24, 24],
          color: [1, 0.5, 0.25, 1],
          pos: { ...item.pos, x: item.pos.x + k },
          motion: { ...item.motion, t0: item.motion.t0 + k },
        };
      }
      set.upsert(fresh);
    };
    for (let f = 0; f < WARM_FRAMES; f++) frame();
    const sampled = await sampleAllocations(() => {
      for (let f = 0; f < FRAMES; f++) frame();
    });
    const perRow = sampled.bytes / FRAMES / N;
    assert.ok(
      perRow >
        Math.max(
          LERP_ROW_BYTES,
          HOLD_ROW_BYTES,
          MOVE_ROW_BYTES,
          COLUMN_ROW_BYTES,
        ),
      `${perRow.toFixed(1)} B a row`,
    );
  },
);
