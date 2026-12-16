import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DetectionRowReader,
  DetectionSource,
  DetectionSourceMirror,
  FLAG_HIDDEN,
  FLAG_TURN_AS_MODEL,
  FLAG_TURN_AT_TRUE_SIZE,
  FLAG_TURN_BY_HEADING,
  OUT_HALF_HEIGHT,
  OUT_HALF_WIDTH,
} from './detectionSource.js';
import {
  CELL_LIFTED_R,
  CELL_R,
  CELL_STRIDE,
  CELL_X,
  DetectionSweepEngine,
  DetectionSweepInput,
  DetectionSweepResult,
  RJOB_CELL_AT,
  RJOB_FROM,
  RJOB_SLOT_AT,
  RJOB_STRIDE,
  RJOB_TO,
  SPHERE_HIDDEN,
  SPHERE_SEEN,
  WINDOW_MS,
  halfBound,
  rowHalfExtents,
  sphereHorizon,
  sphereOffScreen,
} from './detectionSweep.js';
import {
  createDetectionSweepClient,
  createDetectionSweepHost,
} from './detectionSweepClient.js';
import { horizonNumbersInto, pointVisibleByNumbers } from '../geo/horizon.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import { roundTripTransport } from '../testSupport/detectionTransport.mjs';

/** A seeded random number source. */
function seeded(seed) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/**
 * A source of `n` slots moving every way a slot can, from `clock`: points,
 * lerps (spans zero, short, long, past, to come) and arcs (straight,
 * turning, climbing, clamped before and after, fast as a satellite and
 * slow), some with a horizon lift.
 */
function movingSource(n, random, clock) {
  const src = new DetectionSource();
  const order = [];
  for (let i = 0; i < n; i++) {
    const slot = src.slotFor(`m${i}`);
    const at = fromDegrees(
      random() * 360 - 180,
      random() * 170 - 85,
      random() < 0.3 ? -50 + random() * 100 : random() * 600_000,
    );
    const kind = i % 3;
    if (kind === 0) src.setPoint(slot, at);
    else if (kind === 1) {
      const to = fromDegrees(
        random() * 360 - 180,
        random() * 170 - 85,
        random() * 20_000,
      );
      const t0 = clock + (random() - 0.5) * 8_000;
      const t1 = random() < 0.2 ? t0 : t0 + random() * 6_000 * (random() < 0.1 ? -1 : 1);
      src.setMotion(slot, { kind: 'lerp', from: at, to, t0, t1 }, at);
    } else {
      const t0 = clock + (random() - 0.5) * 20_000;
      src.setMotion(
        slot,
        {
          kind: 'arc',
          fix: at,
          t0,
          minDtS: -5 * random(),
          maxDtS: random() < 0.5 ? 1 + random() * 3 : 1e6,
          speedMps: random() < 0.2 ? 7_800 : random() * 600,
          trackDeg: random() * 360,
          turnRateDps: random() < 0.5 ? 0 : (random() - 0.5) * 20,
          climbMps: (random() - 0.5) * 40,
        },
        at,
      );
    }
    src.setType(slot, 'AIR');
    order.push(slot);
  }
  src.setOrder(Int32Array.from(order), order.length);
  src.setHorizonCulls(true, random() < 0.5 ? 0 : 12);
  src.beginFrame(clock);
  return src;
}

/** Index one source; the result and its job. */
function indexOf(src, key = 1) {
  const engine = new DetectionSweepEngine();
  const result = new DetectionSweepResult();
  const r = engine.indexJob(key, src, result);
  return { result, r };
}

test('every slot is within its cell for every time of the window, every kind of motion, and lifted within its lifted bound', () => {
  const reader = new DetectionRowReader();
  const xyz = new Float64Array(3);
  const lifted = new Float64Array(3);
  for (let round = 0; round < 12; round++) {
    const random = seeded(17 + round);
    const clock = 1_700_000_000_000 + round * 7_777;
    const src = movingSource(300, random, clock);
    const { result, r } = indexOf(src);
    const o = r * RJOB_STRIDE;
    assert.equal(result.jobs[o + RJOB_FROM], clock);
    assert.equal(result.jobs[o + RJOB_TO], clock + WINDOW_MS);
    const slotAt = result.jobs[o + RJOB_SLOT_AT];
    const cellAt = result.jobs[o + RJOB_CELL_AT];
    let checked = 0;
    for (let k = 0; k <= 20; k++) {
      // The ends, and times between.
      const t = clock + (WINDOW_MS * k) / 20;
      src.clock = t;
      for (let slot = 0; slot < src.high; slot++) {
        const cell = result.slotCells[slotAt + slot];
        if (cell < 0) continue;
        reader.position(src, slot, xyz);
        const co = (cellAt + cell) * CELL_STRIDE;
        const cx = result.cells[co + CELL_X];
        const cy = result.cells[co + CELL_X + 1];
        const cz = result.cells[co + CELL_X + 2];
        const d = Math.hypot(xyz[0] - cx, xyz[1] - cy, xyz[2] - cz);
        assert.ok(
          d <= result.cells[co + CELL_R],
          `round ${round} slot ${slot} at +${t - clock} ms: ${d} past ${result.cells[co + CELL_R]}`,
        );
        reader.horizonPoint(src, xyz, lifted);
        const dl = Math.hypot(lifted[0] - cx, lifted[1] - cy, lifted[2] - cz);
        assert.ok(dl <= result.cells[co + CELL_LIFTED_R], `lifted slot ${slot}`);
        checked++;
      }
    }
    assert.ok(checked > 5_000);
    src.clock = clock;
  }
});

test('a slot moved by its layer this frame (an override) is left to the page', () => {
  const src = movingSource(20, seeded(3), 1_000_000);
  src.beginFrame(1_000_000);
  src.setOverride(4, fromDegrees(10, 10, 0), 8, 8);
  const { result, r } = indexOf(src);
  assert.equal(result.slotCells[result.jobs[r * RJOB_STRIDE + RJOB_SLOT_AT] + 4], -1);
});

test('a cell called wholly past the horizon is past it at every point, and one called wholly seen is seen at every point', () => {
  const random = seeded(5);
  const h = new Float64Array(7);
  let hidden = 0;
  let seen = 0;
  for (let i = 0; i < 400; i++) {
    const eye = fromDegrees(
      random() * 360 - 180,
      random() * 170 - 85,
      200_000 + random() * 3e7,
    );
    horizonNumbersInto(eye, h);
    const c = fromDegrees(
      random() * 360 - 180,
      random() * 170 - 85,
      random() * 500_000,
    );
    const r = random() * 400_000;
    const state = sphereHorizon(h, Float64Array.of(c.x, c.y, c.z, r), 0, 3);
    if (state === SPHERE_HIDDEN) hidden++;
    if (state === SPHERE_SEEN) seen++;
    if (state !== SPHERE_HIDDEN && state !== SPHERE_SEEN) continue;
    for (let k = 0; k < 60; k++) {
      // Points through the sphere, its surface included.
      let dx = random() - 0.5;
      let dy = random() - 0.5;
      let dz = random() - 0.5;
      const len = Math.hypot(dx, dy, dz);
      const reach = (k % 3 === 0 ? 1 : random()) * r;
      dx = (dx / len) * reach;
      dy = (dy / len) * reach;
      dz = (dz / len) * reach;
      const visible = pointVisibleByNumbers(h, c.x + dx, c.y + dy, c.z + dz);
      assert.equal(visible, state === SPHERE_SEEN, `eye ${i} point ${k}`);
    }
  }
  assert.ok(hidden > 20 && seen > 20, `${hidden} hidden, ${seen} seen`);
});

/** A small source with hidden and moving slots. */
function source(n, seed = 7) {
  const random = seeded(seed);
  const src = new DetectionSource();
  const order = [];
  for (let i = 0; i < n; i++) {
    const slot = src.slotFor(`a${i}`);
    src.setPoint(slot, fromDegrees(random() * 360 - 180, random() * 160 - 80, 9_000));
    src.setType(slot, 'AIR');
    src.setFlags(slot, i % 11 === 0 ? FLAG_HIDDEN : 0);
    order.push(slot);
  }
  src.setOrder(Int32Array.from(order), order.length);
  src.beginFrame(1_000);
  return src;
}

test('a paint reading an older index is told every slot written since: moved, hidden, shown, made, let go', () => {
  const transport = roundTripTransport(1, (post) => createDetectionSweepHost(post));
  const client = createDetectionSweepClient({ transport });
  const src = source(80, 13);
  const read = () => {
    client.beginFrame();
    const r = client.index(src);
    const changed = [...client.changed.subarray(0, client.changedCount)];
    client.endFrame();
    transport.tick();
    return { r, changed: [...new Set(changed)].sort((a, b) => a - b) };
  };
  read();
  read();
  assert.deepEqual(read().changed, []);
  const moved = src.slotOf('a4');
  src.setPoint(moved, fromDegrees(11, 50, 9_000));
  const hidden = src.slotOf('a7');
  src.setFlags(hidden, FLAG_HIDDEN);
  const shown = src.slotOf('a11');
  src.setFlags(shown, 0);
  const goneSlot = src.slotOf('a13');
  const keep = [...src.order.subarray(0, src.count)].filter((s) => s !== goneSlot);
  src.setOrder(Int32Array.from(keep), keep.length);
  src.release('a13');
  const made = src.slotFor('new');
  src.setPoint(made, fromDegrees(10, 50, 9_000));
  const next = read();
  assert.ok(next.r >= 0);
  assert.deepEqual(next.changed, [moved, hidden, shown, goneSlot].sort((a, b) => a - b));
  assert.deepEqual(read().changed, [], 'answered: nothing since');
});

test('a source a worker forgot (gone unread, or a new worker) sends itself whole when it comes back, and is indexed again', () => {
  const hostOf = () => roundTripTransport(0, (post) => createDetectionSweepHost(post));
  let transport = hostOf();
  let client = createDetectionSweepClient({ transport });
  const src = source(200, 21);
  const other = source(20, 23);
  const cells = () => {
    client.beginFrame();
    const r = client.index(src);
    client.endFrame();
    return r < 0 ? -1 : client.result.slotCells[client.result.jobs[r * RJOB_STRIDE + RJOB_SLOT_AT] + 5];
  };
  const paintOther = () => {
    client.beginFrame();
    client.index(other);
    client.endFrame();
  };
  cells();
  const before = cells();
  assert.ok(before >= 0);
  for (let i = 0; i < 400; i++) paintOther();
  cells();
  assert.equal(cells(), before, 'indexed again after it came back');
  client.destroy();
  transport = hostOf();
  client = createDetectionSweepClient({ transport });
  cells();
  assert.equal(cells(), before, 'indexed by a new worker');
});

test('a worker that fails or stalls is let go: no index read, and nothing kept for it grows', () => {
  for (const trouble of ['fail', 'stall']) {
    let stalled = false;
    const transport = roundTripTransport(0, (post) =>
      createDetectionSweepHost((m, t) => {
        if (!stalled) post(m, t);
      }),
    );
    const client = createDetectionSweepClient({ transport });
    const src = source(50, 29);
    const paint = () => {
      client.beginFrame();
      const r = client.index(src);
      client.endFrame();
      return r;
    };
    paint();
    assert.ok(paint() >= 0);
    if (trouble === 'fail') transport.failed = true;
    else stalled = true;
    let last = 0;
    for (let i = 0; i < 80; i++) {
      // Contacts come and go while the worker is gone.
      src.release(`a${i % 50}`);
      src.slotFor(`a${i % 50}`);
      last = paint();
    }
    assert.equal(last, -1, `${trouble}: no index read`);
    assert.equal(client.failed, true);
    assert.equal(src._newIds.length, 0, `${trouble}: no new ids kept for it`);
    assert.equal(src._freed.length, 0, `${trouble}: no freed slots kept for it`);
  }
});

test('the worker module answers an input as the index made in place', async () => {
  const { Worker } = await import('node:worker_threads');
  const url = new URL('./detectionSweepWorker.js', import.meta.url).href;
  const worker = new Worker(
    `const { parentPort } = require('node:worker_threads');
     globalThis.self = {
       postMessage: (m, t) => parentPort.postMessage(m, t),
       onmessage: null,
     };
     parentPort.on('message', (data) => self.onmessage({ data }));
     import(${JSON.stringify(url)});`,
    { eval: true },
  );
  try {
    let answer = null;
    const transport = {
      failed: false,
      post: (message, transfer) => worker.postMessage(message, transfer),
      onMessage(fn) {
        worker.on('message', (message) => {
          fn(message);
          answer?.();
        });
      },
      close() {},
    };
    const client = createDetectionSweepClient({ transport });
    const src = movingSource(300, seeded(9), 5_000_000);
    client.beginFrame();
    client.index(src);
    await new Promise((resolve) => {
      answer = resolve;
      client.endFrame();
    });
    client.beginFrame();
    const r = client.index(src);
    assert.ok(r >= 0, 'the answer is read');
    const inPlace = indexOf(src);
    const at = client.result.jobs[r * RJOB_STRIDE + RJOB_SLOT_AT];
    const at2 = inPlace.result.jobs[inPlace.r * RJOB_STRIDE + RJOB_SLOT_AT];
    assert.deepEqual(
      [...client.result.slotCells.subarray(at, at + src.high)],
      [...inPlace.result.slotCells.subarray(at2, at2 + src.high)],
    );
  } finally {
    await worker.terminate();
  }
});

test('an input and its answer cross as postMessage copies them, the mirror indexed as the source', () => {
  const src = movingSource(120, seeded(31), 9_000_000);
  const mirror = new DetectionSourceMirror();
  mirror.apply(structuredClone(src.writeMessage()));
  const a = indexOf(src);
  const b = indexOf(mirror);
  const ja = a.r * RJOB_STRIDE;
  const jb = b.r * RJOB_STRIDE;
  assert.deepEqual(
    [...b.result.slotCells.subarray(0, src.high)],
    [...a.result.slotCells.subarray(0, src.high)],
  );
  assert.equal(b.result.jobs[jb + RJOB_FROM], a.result.jobs[ja + RJOB_FROM]);
  void DetectionSweepInput;
});

/** A unit vector from three numbers. */
function unit(x, y, z) {
  const n = Math.hypot(x, y, z);
  return { x: x / n, y: y / n, z: z / n };
}

test('halfBound bounds every bracket the reader and rowHalfExtents give, at any camera: within its px plus its metres over the metres a px spans', () => {
  const random = seeded(41);
  const reader = new DetectionRowReader();
  const xyz = new Float64Array(3);
  const bracket = new Float64Array(2);
  const cam = new Float64Array(3);
  const extents = { halfW: 0.5, halfH: 0.5 };
  const bound = new Float64Array(2);
  let checked = 0;
  let turned = 0;
  for (let round = 0; round < 400; round++) {
    const src = new DetectionSource();
    src.setBracket({
      num: 10 + random() * 20,
      den: 20 + random() * 10,
      pad: Math.floor(random() * 4),
      orientMinPx: random() < 0.5 ? 4 + random() * 20 : undefined,
      halfMin: random() < 0.5 ? 4 + random() * 4 : undefined,
      halfMax: random() < 0.5 ? 20 + random() * 40 : undefined,
    });
    src.setRecede(
      random() < 0.5
        ? {
            active: true,
            limbM: 1e6 + random() * 5e6,
            strength: random() * 1.5,
            shrink: 0.5 + random(),
          }
        : null,
      { startLimbRatio: random() * 0.5, scaleFloor: 0.3 + random() * 1.2 },
    );
    const at = fromDegrees(random() * 360 - 180, random() * 160 - 80, 10_000);
    const slot = src.slotFor('b');
    src.setPoint(slot, at);
    src.setType(slot, random() < 0.8 ? 'AIR' : 'SEA');
    const kind = random();
    if (kind < 0.15) src.setFixedSize(slot, random() * 80, random() * 80);
    else if (kind > 0.2)
      src.setIconSize(
        slot,
        5 + random() * 40,
        random() < 0.5 ? 10 + random() * 400 : 0,
        random() < 0.5
          ? { near: 1000, nearValue: 0.5 + random() * 2, far: 8e6, farValue: 0.3 + random() }
          : null,
        random() < 0.6
          ? {
              beam: 5 + random() * 60,
              length: 10 + random() * 400,
              height: random() * 60,
              quadM: 1 + random() * 400,
            }
          : null,
      );
    const turn = [0, FLAG_TURN_AS_MODEL, FLAG_TURN_AT_TRUE_SIZE][Math.floor(random() * 3)];
    src.setFlags(slot, turn | (random() < 0.5 ? FLAG_TURN_BY_HEADING : 0));
    src.setCourse(slot, random() * 360);
    src.beginFrame(1000);
    if (!halfBound(src, slot, bound)) continue;
    for (let k = 0; k < 20; k++) {
      // An eye from 50 m to 5,000 km away, looking anywhere.
      const range = 50 * Math.pow(1e5, random());
      const d = unit(random() - 0.5, random() - 0.5, random() - 0.5);
      const eye = { x: at.x + d.x * range, y: at.y + d.y * range, z: at.z + d.z * range };
      const direction = unit(random() - 0.5, random() - 0.5, random() - 0.5);
      const right = unit(direction.y, -direction.x, 0);
      const up = {
        x: right.y * direction.z - right.z * direction.y,
        y: right.z * direction.x - right.x * direction.z,
        z: right.x * direction.y - right.y * direction.x,
      };
      const fovy = 0.3 + random();
      const height = 400 + random() * 800;
      reader.view({ position: eye, direction, right, up, fovy }, eye, height);
      reader.position(src, slot, xyz);
      reader.bracket(src, slot, xyz);
      bracket[0] = reader.out[OUT_HALF_WIDTH];
      bracket[1] = reader.out[OUT_HALF_HEIGHT];
      cam[0] = eye.x;
      cam[1] = eye.y;
      cam[2] = eye.z;
      rowHalfExtents(bracket, src.types[src.type[slot]], src, slot, xyz, cam, false, extents);
      const depth =
        (xyz[0] - eye.x) * direction.x +
        (xyz[1] - eye.y) * direction.y +
        (xyz[2] - eye.z) * direction.z;
      const mpp = depth > 0 ? (2 * depth * Math.tan(fovy / 2)) / height : Infinity;
      const limit = bound[0] + bound[1] / mpp + 1e-6;
      const half = Math.max(extents.halfW, extents.halfH);
      assert.ok(half <= limit, `round ${round} eye ${k}: ${half} past ${limit}`);
      if (bracket[0] > 40) turned++;
      checked++;
    }
  }
  assert.ok(checked > 3000, `${checked} checked`);
  assert.ok(turned > 50, `${turned} brackets past 40 px (turned or true size)`);
});

test('a sphere sphereOffScreen calls off the screen has every point past an edge by its margin, or behind the eye', () => {
  const random = seeded(43);
  const vp = new Float64Array(16);
  const size = new Float64Array(2);
  const cells = new Float64Array(4);
  const margin = new Float64Array(1);
  let off = 0;
  for (let round = 0; round < 300; round++) {
    // A perspective view-projection (column-major), from an eye looking
    // anywhere.
    const eye = fromDegrees(random() * 360 - 180, random() * 160 - 80, 1e4 + random() * 2e7);
    const f = unit(-eye.x + (random() - 0.5) * 1e7, -eye.y + (random() - 0.5) * 1e7, -eye.z);
    const s0 = unit(f.y, -f.x, 0);
    const u = { x: s0.y * f.z - s0.z * f.y, y: s0.z * f.x - s0.x * f.z, z: s0.x * f.y - s0.y * f.x };
    size[0] = 600 + random() * 1400;
    size[1] = 400 + random() * 800;
    const fovy = 0.4 + random() * 0.8;
    const t = 1 / Math.tan(fovy / 2);
    const aspect = size[0] / size[1];
    const near = 1;
    const far = 1e8;
    const view = [s0.x, u.x, -f.x, 0, s0.y, u.y, -f.y, 0, s0.z, u.z, -f.z, 0,
      -(s0.x * eye.x + s0.y * eye.y + s0.z * eye.z),
      -(u.x * eye.x + u.y * eye.y + u.z * eye.z),
      f.x * eye.x + f.y * eye.y + f.z * eye.z, 1];
    const proj = [t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, -(far + near) / (far - near), -1, 0, 0, (-2 * far * near) / (far - near), 0];
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += proj[k * 4 + r] * view[c * 4 + k];
        vp[c * 4 + r] = sum;
      }
    for (let k = 0; k < 40; k++) {
      const c = fromDegrees(random() * 360 - 180, random() * 160 - 80, random() * 5e5);
      cells[0] = c.x;
      cells[1] = c.y;
      cells[2] = c.z;
      cells[3] = random() * 3e5;
      margin[0] = random() * 60;
      if (!sphereOffScreen(vp, size, cells, 0, 3, margin)) continue;
      off++;
      for (let p = 0; p < 30; p++) {
        const d = unit(random() - 0.5, random() - 0.5, random() - 0.5);
        const reach = (p % 3 === 0 ? 1 : random()) * cells[3];
        const x = c.x + d.x * reach;
        const y = c.y + d.y * reach;
        const z = c.z + d.z * reach;
        const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
        if (w <= 0) continue;
        const invW = 1 / w;
        const sx = ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) * invW * 0.5 + 0.5) * size[0];
        const sy = (0.5 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) * invW * 0.5) * size[1];
        const m = margin[0];
        assert.ok(
          sx < -m || sx > size[0] + m || sy < -m || sy > size[1] + m,
          `round ${round}: (${sx}, ${sy}) within ${m} of the screen`,
        );
      }
    }
  }
  assert.ok(off > 500, `${off} spheres off the screen`);
});
