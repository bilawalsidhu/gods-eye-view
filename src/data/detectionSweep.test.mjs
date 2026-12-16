import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DetectionRowReader,
  DetectionSource,
  DetectionSourceMirror,
  FLAG_HIDDEN,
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
  sphereHorizon,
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
