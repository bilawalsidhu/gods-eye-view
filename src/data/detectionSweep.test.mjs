import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  DetectionRowReader,
  DetectionSource,
  DetectionSourceMirror,
  FLAG_HIDDEN,
  FLAG_TRACKED,
  FLAG_UNCULLED,
} from './detectionSource.js';
import {
  DetectionSweepEngine,
  DetectionSweepInput,
  DetectionSweepResult,
  ENTRY_ROW,
  ENTRY_SAMPLE,
  IN_BEHIND_M,
  IN_CAMERA,
  IN_EYE,
  IN_FLAGS,
  IN_HAS_EYE,
  IN_HEIGHT,
  IN_HORIZON,
  IN_LIFT_M,
  IN_MARGIN_PX,
  IN_POSED,
  IN_VIEW_HEIGHT,
  IN_VIEW_PROJECTION,
  IN_WIDTH,
  ENTRY_UNSURE,
  IN_SLACK_M,
  MODE_COLLECT,
  MODE_HINT,
  MODE_REUSE,
  RJOB_BITS_AT,
  RJOB_BITS_WORDS,
  RJOB_AT,
  RJOB_COLLECTED,
  RJOB_COUNT,
  RJOB_STRIDE,
  SAMPLE_HH,
  SAMPLE_HW,
  SAMPLE_STRIDE,
  SAMPLE_SX,
  SAMPLE_SY,
  SAMPLE_X,
  SWEEP_ENTRY_MARGIN,
  SWEEP_LENS,
  SWEEP_SAMPLES,
  rowHalfExtents,
} from './detectionSweep.js';
import {
  createDetectionSweepClient,
  createDetectionSweepHost,
} from './detectionSweepClient.js';
import { horizonNumbersInto, pointVisibleByNumbers } from '../geo/horizon.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import { roundTripTransport } from '../testSupport/detectionTransport.mjs';

const WIDTH = 800;
/** A collection of every row. */
const ALL = Object.freeze({ maxCount: Number.MAX_SAFE_INTEGER, seed: 0 });
const HEIGHT = 600;

/** A camera `height` m over (lon, lat) looking straight down. */
function camera(lon, lat, height) {
  const eye = fromDegrees(lon, lat, height);
  const position = new Cesium.Cartesian3(eye.x, eye.y, eye.z);
  const up0 = Cesium.Cartesian3.normalize(position, new Cesium.Cartesian3());
  const direction = Cesium.Cartesian3.negate(up0, new Cesium.Cartesian3());
  const north = new Cesium.Cartesian3(0, 0, 1);
  const right = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.cross(direction, north, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const up = Cesium.Cartesian3.cross(right, direction, new Cesium.Cartesian3());
  const view = Cesium.Matrix4.computeView(
    position,
    direction,
    up,
    right,
    new Cesium.Matrix4(),
  );
  const projection = Cesium.Matrix4.computePerspectiveFieldOfView(
    Math.PI / 3,
    WIDTH / HEIGHT,
    1,
    1e8,
    new Cesium.Matrix4(),
  );
  const vp = Cesium.Matrix4.multiply(projection, view, new Cesium.Matrix4());
  return { eye, vp: Cesium.Matrix4.toArray(vp) };
}

/** An input's parameter block for `cam`, as the page fills it in place. */
function fill(input, cam, flags, slack = 0) {
  const p = input.params;
  p.fill(0);
  p[IN_WIDTH] = WIDTH;
  p[IN_HEIGHT] = HEIGHT;
  p[IN_FLAGS] = flags;
  p[IN_MARGIN_PX] = slack ? 64 : 0;
  p[IN_LIFT_M] = slack ? 4000 : 0;
  p[IN_BEHIND_M] = slack ? 1000 : 0;
  p[IN_CAMERA] = cam.eye.x;
  p[IN_CAMERA + 1] = cam.eye.y;
  p[IN_CAMERA + 2] = cam.eye.z;
  for (let i = 0; i < 16; i++) p[IN_VIEW_PROJECTION + i] = cam.vp[i];
  horizonNumbersInto(cam.eye, p.subarray(IN_HORIZON, IN_HORIZON + 7));
  p[IN_POSED] = 0;
  p[IN_HAS_EYE] = 1;
  p[IN_EYE] = cam.eye.x;
  p[IN_EYE + 1] = cam.eye.y;
  p[IN_EYE + 2] = cam.eye.z;
  p[IN_VIEW_HEIGHT] = HEIGHT;
}

/**
 * A source of `n` aircraft over the globe and near (10, 50), some hidden,
 * one tracked, one with a card, one kept whatever the horizon; fixed-size
 * brackets, as points.
 */
function source(n, seed = 7) {
  let s = seed;
  const random = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const src = new DetectionSource();
  const order = [];
  for (let i = 0; i < n; i++) {
    const slot = src.slotFor(`a${i}`);
    const near = i % 3 === 0;
    const p = near
      ? fromDegrees(10 + (random() - 0.5) * 30, 50 + (random() - 0.5) * 20, 9_000)
      : fromDegrees(random() * 360 - 180, random() * 160 - 80, 9_000);
    src.setPoint(slot, p);
    src.setType(slot, i % 7 === 0 ? 'SAT' : 'AIR');
    src.setFixedSize(slot, 8 + (i % 5), 6 + (i % 3));
    let flags = 0;
    if (i % 11 === 0) flags |= FLAG_HIDDEN;
    if (i === 5) flags |= FLAG_TRACKED;
    if (i === 6) flags |= FLAG_UNCULLED;
    src.setFlags(slot, flags);
    if (i === 9) src.setCard(slot, 'cards', 'c9');
    order.push(slot);
  }
  src.setOrder(Int32Array.from(order), order.length);
  src.beginFrame(1_000);
  return src;
}

/** What `_pushSourceRows` takes of `cols`, as detection collects it. */
function referenceTake(cols, maxCount, seed, h) {
  const reader = new DetectionRowReader();
  const xyz = new Float64Array(3);
  const lifted = new Float64Array(3);
  const n = cols.count;
  const cap = !(maxCount < n) ? n : Math.max(1, Math.floor(maxCount));
  const stride =
    cap === n || cols.params[13] === 1 ? 1 : Math.max(1, Math.ceil(n / cap));
  const start = seed === 0 ? 0 : Math.floor(seed) % stride;
  const out = [];
  for (let i = start; i < n && out.length < cap; i += stride) {
    const slot = cols.order[i];
    if ((cols.flags[slot] & FLAG_HIDDEN) !== 0 || cols.ids[slot] === undefined)
      continue;
    reader.position(cols, slot, xyz);
    if (
      cols.params[10] === 1 &&
      (cols.flags[slot] & (FLAG_TRACKED | FLAG_UNCULLED)) === 0
    ) {
      reader.horizonPoint(cols, xyz, lifted);
      if (!pointVisibleByNumbers(h, lifted[0], lifted[1], lifted[2])) continue;
    }
    out.push(slot);
  }
  return out;
}

/** The entries of job `r` of `result`: `[kind, slot]` each. */
function entries(result, r) {
  const o = r * RJOB_STRIDE;
  const at = result.jobs[o + RJOB_AT];
  const out = [];
  for (let e = at; e < at + result.jobs[o + RJOB_COUNT]; e++)
    out.push([result.kinds[e], result.slots[e]]);
  return out;
}

/** Sweep one job of `cols` with `input` filled; the result and job index. */
function sweep(engine, input, cols, mode, maxCount, seed, forced = []) {
  input.beginJobs();
  input.addJob(1, mode, { maxCount, seed });
  for (const slot of forced) input.addForced(slot);
  engine.view(input.params);
  const result = new DetectionSweepResult();
  const r = engine.sweepJob(input, 0, cols, result);
  return { result, r };
}

test('the sweep takes a source’s rows as the collection takes them: cap, stride, seed, the hidden and those past the horizon', () => {
  const cam = camera(10, 50, 1_500_000);
  const input = new DetectionSweepInput();
  // Through a lens nothing on this side of the horizon is left out.
  fill(input, cam, SWEEP_LENS);
  const h = input.params.subarray(IN_HORIZON, IN_HORIZON + 7);
  for (const culls of [false, true]) {
    const src = source(400);
    src.setHorizonCulls(culls, 12);
    for (const [maxCount, seed] of [
      [Number.MAX_SAFE_INTEGER, 0],
      [50, 0],
      [50, 3],
      [1, 0],
    ]) {
      const engine = new DetectionSweepEngine();
      const { result, r } = sweep(
        engine,
        input,
        src,
        MODE_COLLECT,
        maxCount,
        seed,
      );
      const taken = referenceTake(src, maxCount, seed, h);
      assert.equal(result.jobs[r * RJOB_STRIDE + RJOB_COLLECTED], taken.length);
      // Every row taken is handed back or left out past the horizon, in
      // its order.
      const kept = entries(result, r).map(([, slot]) => slot);
      const reader = new DetectionRowReader();
      const xyz = new Float64Array(3);
      const expected = taken.filter((slot) => {
        reader.position(src, slot, xyz);
        return (
          (src.flags[slot] & (FLAG_TRACKED | FLAG_UNCULLED)) !== 0 ||
          src.cardEntry[slot] >= 0 ||
          pointVisibleByNumbers(h, xyz[0], xyz[1], xyz[2])
        );
      });
      assert.deepEqual(kept, expected, `culls ${culls}, cap ${maxCount}`);
    }
  }
});

test('a row is left out only past the horizon, behind the eye or off the screen; a sample is off the screen with its numbers, the bracket groups’ count', () => {
  const cam = camera(10, 50, 1_500_000);
  const input = new DetectionSweepInput();
  const src = source(900);
  const reader = new DetectionRowReader();
  const xyz = new Float64Array(3);
  const ext = { halfW: 0, halfH: 0 };
  for (const flags of [0, SWEEP_SAMPLES, SWEEP_SAMPLES | SWEEP_ENTRY_MARGIN]) {
    fill(input, cam, flags);
    const p = input.params;
    const h = p.subarray(IN_HORIZON, IN_HORIZON + 7);
    const engine = new DetectionSweepEngine();
    const forcedSlot = src.slotOf('a12');
    const { result, r } = sweep(
      engine,
      input,
      src,
      MODE_COLLECT,
      Number.MAX_SAFE_INTEGER,
      0,
      [forcedSlot],
    );
    const got = new Map(entries(result, r).map(([k, slot], i) => [slot, [k, i]]));
    let samples = 0;
    let left = 0;
    for (const slot of referenceTake(src, Number.MAX_SAFE_INTEGER, 0, h)) {
      reader.position(src, slot, xyz);
      const [x, y, z] = xyz;
      const always =
        (src.flags[slot] & (FLAG_TRACKED | FLAG_UNCULLED)) !== 0 ||
        src.cardEntry[slot] >= 0 ||
        slot === forcedSlot;
      if (always) {
        assert.equal(got.get(slot)?.[0], ENTRY_ROW, `slot ${slot} is a row`);
        continue;
      }
      const vp = cam.vp;
      const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      if (!pointVisibleByNumbers(h, x, y, z) || w <= 0) {
        assert.equal(got.has(slot), false, `slot ${slot} past the horizon`);
        left++;
        continue;
      }
      // The page's projection (`_projectRowAt`), sum for sum.
      const invW = 1 / w;
      const sx =
        ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) * invW * 0.5 + 0.5) *
        WIDTH;
      const sy =
        (0.5 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) * invW * 0.5) *
        HEIGHT;
      reader.bracket(src, slot, xyz);
      rowHalfExtents(
        reader.out,
        src.types[src.type[slot]],
        src,
        slot,
        xyz,
        Float64Array.of(cam.eye.x, cam.eye.y, cam.eye.z),
        false,
        ext,
      );
      const on =
        sx >= -ext.halfW &&
        sx <= WIDTH + ext.halfW &&
        sy >= -ext.halfH &&
        sy <= HEIGHT + ext.halfH;
      if (on) {
        assert.equal(got.get(slot)?.[0], ENTRY_ROW, `slot ${slot} on the screen`);
        continue;
      }
      if (!(flags & SWEEP_SAMPLES)) {
        assert.equal(got.has(slot), false, `slot ${slot} off the screen`);
        left++;
        continue;
      }
      const [kind, i] = got.get(slot);
      if (kind === ENTRY_ROW) {
        // Only where the entry margin is the page's to judge.
        assert.ok(flags & SWEEP_ENTRY_MARGIN);
        continue;
      }
      assert.equal(kind, ENTRY_SAMPLE);
      samples++;
      const e = result.jobs[r * RJOB_STRIDE + RJOB_AT] + i;
      const o = e * SAMPLE_STRIDE;
      const nums = result.nums;
      assert.deepEqual(
        [
          nums[o + SAMPLE_SX],
          nums[o + SAMPLE_SY],
          nums[o + SAMPLE_HW],
          nums[o + SAMPLE_HH],
          nums[o + SAMPLE_X],
          nums[o + SAMPLE_X + 1],
          nums[o + SAMPLE_X + 2],
        ],
        [sx, sy, ext.halfW, ext.halfH, x, y, z],
      );
    }
    assert.ok(left > 50, `${left} left out`);
    if (flags & SWEEP_SAMPLES) assert.ok(samples > 20, `${samples} samples`);
  }
});

test('a result made with the worker’s slack holds every row a camera moved within it keeps', () => {
  const src = source(1200, 3);
  const input = new DetectionSweepInput();
  const later = new DetectionSweepInput();
  for (let step = 0; step < 8; step++) {
    const before = camera(10 + step * 0.4, 50, 1_500_000 - step * 20_000);
    const after = camera(10 + step * 0.4 + 0.05, 50, 1_500_000 - step * 20_000 - 3_000);
    fill(input, before, SWEEP_SAMPLES, true);
    fill(later, after, SWEEP_SAMPLES, false);
    const { result: loose, r: lr } = sweep(
      new DetectionSweepEngine(),
      input,
      src,
      MODE_COLLECT,
      Number.MAX_SAFE_INTEGER,
      0,
    );
    const { result: exact, r: er } = sweep(
      new DetectionSweepEngine(),
      later,
      src,
      MODE_COLLECT,
      Number.MAX_SAFE_INTEGER,
      0,
    );
    const held = new Set(
      entries(loose, lr)
        .filter(([k]) => k === ENTRY_ROW)
        .map(([, slot]) => slot),
    );
    for (const [kind, slot] of entries(exact, er))
      if (kind === ENTRY_ROW)
        assert.ok(held.has(slot), `step ${step}: slot ${slot} kept`);
  }
});

test('a paint that sweeps again reads the last collection where its rows are now, past those let go, taken again or hidden since', () => {
  const cam = camera(10, 50, 3_000_000);
  const input = new DetectionSweepInput();
  fill(input, cam, SWEEP_LENS);
  const src = source(60);
  const engine = new DetectionSweepEngine();
  const first = sweep(engine, input, src, MODE_COLLECT, Number.MAX_SAFE_INTEGER, 0);
  const collected = entries(first.result, first.r).map(([, s]) => s);
  assert.ok(collected.length > 10);
  // One let go and its slot taken by another, one hidden, one new.
  const gone = src.ids[collected[1]];
  const goneSlot = collected[1];
  src.setOrder(
    Int32Array.from([...src.order.subarray(0, src.count)].filter((s) => s !== goneSlot)),
    src.count - 1,
  );
  src.release(gone);
  const reborn = src.slotFor('fresh');
  assert.equal(reborn, goneSlot);
  src.setPoint(reborn, fromDegrees(10, 50, 9_000));
  src.setFlags(collected[2], FLAG_HIDDEN);
  const again = sweep(engine, input, src, MODE_REUSE, Number.MAX_SAFE_INTEGER, 0);
  const reread = entries(again.result, again.r).map(([, s]) => s);
  assert.deepEqual(
    reread,
    collected.filter((s) => s !== goneSlot && s !== collected[2]),
  );
  // As many taken as the collection took.
  assert.equal(
    again.result.jobs[again.r * RJOB_STRIDE + RJOB_COLLECTED],
    first.result.jobs[first.r * RJOB_STRIDE + RJOB_COLLECTED],
  );
});

test('a mirror kept by the source’s messages is swept as the source is', () => {
  const cam = camera(10, 50, 1_500_000);
  const input = new DetectionSweepInput();
  fill(input, cam, SWEEP_SAMPLES | SWEEP_ENTRY_MARGIN);
  const src = source(500, 11);
  src.setHorizonCulls(true, 12);
  const mirror = new DetectionSourceMirror();
  mirror.apply(structuredClone(src.writeMessage()));
  const a = sweep(new DetectionSweepEngine(), input, src, MODE_COLLECT, 200, 1);
  const b = sweep(new DetectionSweepEngine(), input, mirror, MODE_COLLECT, 200, 1);
  assert.deepEqual(entries(b.result, b.r), entries(a.result, a.r));
  assert.deepEqual(
    b.result.nums.subarray(0, b.result.entryCount * SAMPLE_STRIDE),
    a.result.nums.subarray(0, a.result.entryCount * SAMPLE_STRIDE),
  );
});

test('through a host the client reads the rows its paint swept in place, a paint later, every array moved and handed back', () => {
  const cams = Array.from({ length: 6 }, (_, f) => camera(10 + f * 0.2, 50, 1_500_000));
  const run = (client) => {
    const src = source(300, 5);
    const seen = [];
    for (let f = 0; f < cams.length; f++) {
      fill(client.input, cams[f], SWEEP_SAMPLES, client.inWorker);
      client.beginFrame();
      const r = client.rows(src, MODE_COLLECT, ALL, () => {});
      seen.push(r < 0 ? null : entries(client.result, r));
      client.endFrame();
      client.transport?.tick?.();
      // The source changes between paints.
      src.setPoint(src.slotOf('a3'), fromDegrees(10 + f, 50, 9_000));
    }
    return seen;
  };
  const local = run(createDetectionSweepClient({ transport: null }));
  const transport = roundTripTransport(0, (post) => createDetectionSweepHost(post));
  const remote = run(createDetectionSweepClient({ transport }));
  assert.equal(remote[0], null, 'nothing to read before the first answer');
  // With the worker's slack the host keeps more rows; what the page's own
  // tests keep of them is what it keeps in place.
  for (let f = 1; f < cams.length; f++) {
    const held = new Set(remote[f].map(([, s]) => s));
    for (const [kind, slot] of local[f - 1])
      if (kind === ENTRY_ROW) assert.ok(held.has(slot), `paint ${f} slot ${slot}`);
  }
  // Every input, result and source message went back to be written again.
  assert.equal(transport.pending(), 0);
});

test('the worker module answers an input as the sweep in place does', async () => {
  const { Worker } = await import('node:worker_threads');
  const url = new URL('./detectionSweepWorker.js', import.meta.url).href;
  // The worker's own `self`, as a page's module worker has.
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
    const cam = camera(10, 50, 1_500_000);
    const src = source(300, 9);
    fill(client.input, cam, SWEEP_SAMPLES, true);
    client.beginFrame();
    client.rows(src, MODE_COLLECT, ALL, () => {});
    await new Promise((resolve) => {
      answer = resolve;
      client.endFrame();
    });
    fill(client.input, cam, SWEEP_SAMPLES, true);
    client.beginFrame();
    const r = client.rows(src, MODE_COLLECT, ALL, () => {});
    assert.ok(r >= 0, 'the answer is read');
    const input = new DetectionSweepInput();
    fill(input, cam, SWEEP_SAMPLES, true);
    const inPlace = sweep(new DetectionSweepEngine(), input, src, MODE_COLLECT, Number.MAX_SAFE_INTEGER, 0);
    assert.deepEqual(entries(client.result, r), entries(inPlace.result, inPlace.r));
  } finally {
    await worker.terminate();
  }
});

test('a paint reading an older answer is told every slot written since: moved, hidden, shown, made, let go, and the order', () => {
  const cam = camera(10, 50, 1_500_000);
  // Answers a frame late: the paint after a change reads an answer to the
  // input before it.
  const transport = roundTripTransport(1, (post) =>
    createDetectionSweepHost(post),
  );
  const client = createDetectionSweepClient({ transport });
  const src = source(80, 13);
  const read = () => {
    fill(client.input, cam, SWEEP_SAMPLES, true);
    client.beginFrame();
    const r = client.rows(src, MODE_COLLECT, ALL, () => {});
    const changed = [...client.changed.subarray(0, client.changedCount)];
    const order = client.orderChanged;
    client.endFrame();
    transport.tick();
    return { r, changed: [...new Set(changed)].sort((a, b) => a - b), order };
  };
  read();
  read();
  assert.deepEqual(read().changed, [], 'nothing changed');
  // Moved, the same contact: told too (its row is swept by the page).
  const moved = src.slotOf('a4');
  src.setPoint(moved, fromDegrees(11, 50, 9_000));
  // Hidden, shown, let go and made since the last input.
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
  src.setOrder(Int32Array.from([...keep, made]), keep.length + 1);
  // Changed since the input the answer read was asked for (not yet sent).
  const next = read();
  assert.ok(next.r >= 0);
  assert.deepEqual(
    next.changed,
    [moved, hidden, shown, goneSlot].sort((a, b) => a - b),
  );
  assert.equal(next.order, true);
  // The paint after reads the answer to the input that carried them.
  const settled = read();
  assert.deepEqual(settled.changed, []);
  assert.equal(settled.order, false);
});

test('a source a worker forgot (gone unread, or a new worker) sends itself whole when it comes back, and its rows are read again', () => {
  const cam = camera(10, 50, 1_500_000);
  const hostOf = () =>
    roundTripTransport(0, (post) => createDetectionSweepHost(post));
  let transport = hostOf();
  let client = createDetectionSweepClient({ transport });
  const src = source(200, 21);
  const other = source(20, 23);
  const paint = (withSource) => {
    fill(client.input, cam, SWEEP_SAMPLES, true);
    client.beginFrame();
    const r = withSource
      ? client.rows(src, MODE_COLLECT, ALL, () => {})
      : client.rows(other, MODE_COLLECT, ALL, () => {});
    const rows = r < 0 ? null : entries(client.result, r).length;
    client.endFrame();
    return rows;
  };
  paint(true);
  const before = paint(true);
  assert.ok(before > 0, `${before} rows`);
  // Gone unread past the idle time: the worker drops its mirror.
  for (let i = 0; i < 400; i++) paint(false);
  paint(true);
  assert.equal(paint(true), before, 'read again after it came back');
  // A new worker in place of the old one.
  client.destroy();
  transport = hostOf();
  client = createDetectionSweepClient({ transport });
  paint(true);
  assert.equal(paint(true), before, 'read again by a new worker');
});

test('a row a layer leaves out past the horizon but that a camera within the slack sees is not dropped: the page decides it', () => {
  const cam = camera(10, 50, 1_500_000);
  const input = new DetectionSweepInput();
  fill(input, cam, SWEEP_SAMPLES);
  input.params[IN_SLACK_M] = 20_000;
  const h = input.params.subarray(IN_HORIZON, IN_HORIZON + 7);
  // Points along a parallel across the horizon from this eye.
  const src = new DetectionSource();
  const order = [];
  for (let i = 0; i < 400; i++) {
    const slot = src.slotFor(`h${i}`);
    src.setPoint(slot, fromDegrees(10 + i * 0.25, 50, 9_000));
    src.setType(slot, 'AIR');
    src.setFixedSize(slot, 8, 8);
    order.push(slot);
  }
  src.setOrder(Int32Array.from(order), order.length);
  src.setHorizonCulls(true, 0);
  src.beginFrame(1_000);
  input.beginJobs();
  input.addJob(1, MODE_HINT, ALL);
  const engine = new DetectionSweepEngine();
  engine.view(input.params);
  const result = new DetectionSweepResult();
  const r = engine.sweepJob(input, 0, src, result);
  const unsure = entries(result, r)
    .filter(([kind]) => kind === ENTRY_UNSURE)
    .map(([, slot]) => slot);
  // Just past the horizon from this eye, within 20 km of it.
  const past = order.find((slot) => {
    const p = fromDegrees(10 + slot * 0.25, 50, 9_000);
    return !pointVisibleByNumbers(h, p.x, p.y, p.z);
  });
  assert.ok(past !== undefined);
  assert.ok(unsure.includes(past), `slot ${past} is the page's to decide`);
  // Those surely taken are counted and set.
  const o = r * RJOB_STRIDE;
  let set = 0;
  for (let w = 0; w < result.jobs[o + RJOB_BITS_WORDS]; w++)
    for (let b = 0; b < 32; b++)
      if (result.bits[result.jobs[o + RJOB_BITS_AT] + w] & (1 << b)) set++;
  assert.equal(set, result.jobs[o + RJOB_COLLECTED]);
});
