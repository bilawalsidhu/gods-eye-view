import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import {
  DetectionRowReader,
  DetectionSource,
  DetectionSourceMirror,
  FLAG_TRACKED,
  NUM_HEADING,
  OUT_COURSE,
  OUT_DRAWN_PX,
  OUT_HALF_HEIGHT,
  OUT_HALF_WIDTH,
  FLAG_TURN_AS_MODEL,
  FLAG_TURN_AT_TRUE_SIZE,
  FLAG_TURN_BY_HEADING,
  PackedDetectionColumns,
  SIZE_FIXED,
  SIZE_NONE,
  detectionMessageTransfer,
} from './detectionSource.js';
import { motionCourse, motionPosition } from '../render/motion/iconMotion.js';
import { IconSizer, sizeOrientedBracket } from './iconTrueSize.js';
import { headingFrame } from './modelRecord.js';

const CURVE = Object.freeze({
  near: 100_000,
  nearValue: 1.6,
  far: 20_000_000,
  farValue: 0.6,
});
const ORIENTED = Object.freeze({ beam: 36, length: 40, height: 9, quadM: 64 });
const RECEDE = Object.freeze({
  active: true,
  limbM: 3_500_000,
  strength: 0.5,
  shrink: 1,
});
const RECEDE_PARAMS = Object.freeze({ startLimbRatio: 0.4, scaleFloor: 0.6 });

/** Seeded segments of every kind, from a point near (lon 10, lat 45). */
function segments(count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const fx = 4_400_000 + i * 913.7;
    const fy = 776_000 + i * 411.3;
    const fz = 4_480_000 - i * 271.9;
    const t0 = 1_000_000 + i * 17;
    if (i % 3 === 0)
      out.push({
        kind: 'lerp',
        from: { x: fx, y: fy, z: fz },
        to: { x: fx + 9_000, y: fy - 4_000, z: fz + 2_000 },
        t0,
        t1: t0 + (i % 5 === 0 ? 0 : 3_000),
        ...(i % 2 === 0 ? { course0Deg: 30 + i, courseSlopeDeg: 4 } : {}),
      });
    else if (i % 3 === 1)
      out.push({
        kind: 'arc',
        fix: { x: fx, y: fy, z: fz },
        t0,
        minDtS: -2,
        maxDtS: 30,
        speedMps: 200 + i,
        trackDeg: (i * 37) % 360,
        turnRateDps: i % 4 === 0 ? 0 : (i % 7) - 3,
        climbMps: i % 5,
      });
    else out.push({ kind: 'hold', courseDeg: i * 11 });
  }
  return out;
}

test('a slot reads where iconMotion places its segment, bit for bit, and the course it draws', () => {
  const source = new DetectionSource();
  const list = segments(60);
  const reader = new DetectionRowReader();
  const xyz = new Float64Array(3);
  list.forEach((seg, i) => {
    const slot = source.slotFor(`c${i}`);
    const pos = { x: 4_400_000 + i, y: 776_000, z: 4_480_000 };
    source.setMotion(slot, seg, pos);
    const glide =
      i % 4 === 1 ? { fromCourseDeg: 300, t0: 1_000_500, rateDps: 3 } : null;
    const own = seg.kind === 'hold' ? seg.courseDeg : 12;
    source.setCourse(slot, own, glide);
    for (const t of [999_000, 1_000_400, 1_002_000, 1_050_000]) {
      source.beginFrame(t);
      reader.position(source, slot, xyz);
      const want = motionPosition(seg, pos, t);
      assert.deepEqual([...xyz], [want.x, want.y, want.z], `${i} at ${t}`);
      reader.course(source, slot);
      assert.equal(
        reader.out[OUT_COURSE],
        motionCourse(seg, own, t, glide ?? undefined),
        `course ${i} at ${t}`,
      );
    }
  });
});

test('an icon is bracketed as IconSizer sizes it, turned above its threshold as sizeOrientedBracket turns it', () => {
  const source = new DetectionSource();
  source.setRecede(RECEDE, RECEDE_PARAMS);
  source.setBracket({ num: 20, den: 23, pad: 2, orientMinPx: 16 });
  const reader = new DetectionRowReader();
  const sizer = new IconSizer();
  const pose = {
    position: { x: 4_400_000, y: 776_000, z: 7_000_000 },
    direction: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
    fovy: 1,
  };
  reader.view(pose, pose.position, 900);
  sizer.view(pose, pose.position, 900);
  sizer.recedeBy(RECEDE, RECEDE_PARAMS);
  const frame = new Float64Array(16);
  const list = segments(40);
  let turned = 0;
  list.forEach((seg, i) => {
    const slot = source.slotFor(`c${i}`);
    source.setMotion(slot, seg, { x: 4_400_000, y: 776_000, z: 4_480_000 });
    // A hold's course is the slot's own.
    if (seg.kind === 'hold') source.setCourse(slot, seg.courseDeg);
    const tracked = i % 9 === 0;
    source.setFlags(slot, tracked ? FLAG_TRACKED : 0);
    const symPx = 10 + (i % 6) * 4;
    source.setIconSize(slot, symPx, i % 2 ? 60 : 0, CURVE, ORIENTED);
    source.beginFrame(1_001_000);
    const xyz = new Float64Array(3);
    reader.position(source, slot, xyz);
    reader.bracket(source, slot, xyz);
    // As a layer sizes its own (Hosted's flights, before the port).
    sizer.posX = xyz[0];
    sizer.posY = xyz[1];
    sizer.posZ = xyz[2];
    sizer.measure(CURVE);
    let limb = 1;
    if (!tracked) {
      sizer.measureRecede();
      limb = sizer.recedeScale;
    }
    sizer.symPx = symPx * sizer.nearFarScale * limb;
    sizer.trueSizeM = i % 2 ? 60 : 0;
    sizer.drawn();
    const want = { bracketHalfWidth: 0, bracketHalfHeight: 0 };
    want.bracketHalfWidth = want.bracketHalfHeight =
      Math.ceil((sizer.drawnPx * 20) / 23) + 2;
    if (sizer.drawnPx >= 16) {
      turned++;
      const course = motionCourse(seg, undefined, 1_001_000);
      headingFrame(
        { x: xyz[0], y: xyz[1], z: xyz[2] },
        ((course || 0) * Math.PI) / 180,
        frame,
      );
      sizeOrientedBracket(
        want,
        pose,
        frame,
        ORIENTED.beam,
        ORIENTED.length,
        ORIENTED.height,
        ORIENTED.quadM / sizer.drawnPx,
      );
    }
    assert.equal(reader.out[OUT_DRAWN_PX], sizer.drawnPx, `drawn ${i}`);
    assert.equal(reader.out[OUT_HALF_WIDTH], want.bracketHalfWidth, `w ${i}`);
    assert.equal(reader.out[OUT_HALF_HEIGHT], want.bracketHalfHeight, `h ${i}`);
  });
  assert.ok(turned > 5 && turned < 40, `${turned} turned`);
});

test('an override holds for its frame only', () => {
  const source = new DetectionSource();
  const reader = new DetectionRowReader();
  const slot = source.slotFor('a');
  source.setPoint(slot, { x: 1, y: 2, z: 3 });
  source.setFixedSize(slot, 9, 7);
  source.beginFrame(10);
  source.setOverride(slot, { x: 4, y: 5, z: 6 }, 11, 12);
  const xyz = new Float64Array(3);
  reader.position(source, slot, xyz);
  reader.bracket(source, slot, xyz);
  assert.deepEqual([...xyz], [4, 5, 6]);
  assert.deepEqual([...reader.out.subarray(0, 2)], [11, 12]);
  source.beginFrame(20);
  reader.position(source, slot, xyz);
  reader.bracket(source, slot, xyz);
  assert.deepEqual([...xyz], [1, 2, 3]);
  assert.deepEqual([...reader.out.subarray(0, 2)], [9, 7]);
});

test('a setter given what a slot has changes nothing; one given another value marks it changed', () => {
  const source = new DetectionSource();
  const slot = source.slotFor('a');
  source.setMotion(slot, segments(2)[1], null);
  source.setNumber(slot, NUM_HEADING, -0);
  source.setLabel(slot, 'ABC');
  source.writeMessage();
  const rev = source.rev[slot];
  source.setMotion(slot, segments(2)[1], null);
  source.setNumber(slot, NUM_HEADING, -0);
  source.setLabel(slot, 'ABC');
  source.setNumber(slot, 3, undefined);
  assert.equal(source.rev[slot], rev);
  assert.equal(source.writeMessage().dirtyCount, 0);
  // -0 and 0 differ, as Object.is has them; NaN is NaN.
  source.setNumber(slot, NUM_HEADING, 0);
  assert.equal(source.rev[slot], rev + 1);
  assert.equal(source.writeMessage().dirtyCount, 1);
});

/** A mirror's columns as detection reads them. */
function snapshot(cols) {
  const reader = new DetectionRowReader();
  const xyz = new Float64Array(3);
  const out = [];
  for (let i = 0; i < cols.count; i++) {
    const slot = cols.order[i];
    reader.position(cols, slot, xyz);
    reader.bracket(cols, slot, xyz);
    out.push({
      id: cols.ids[slot],
      at: [...xyz],
      bracket: [...reader.out.subarray(0, 2)],
      type: cols.types[cols.type[slot]],
      tier: cols.tiers[cols.tier[slot]],
      flags: cols.flags[slot],
      label: cols.stringAt(cols.label[slot]),
      metric: cols.stringAt(cols.metric[slot]),
      card: [
        cols.stringAt(cols.cardSource[slot]),
        cols.stringAt(cols.cardEntry[slot]),
      ],
      num: [...cols.num.subarray(slot * 6, slot * 6 + 6)],
    });
  }
  return out;
}

test('a mirror kept by messages reads as its source, through copies that move their buffers', () => {
  const source = new DetectionSource();
  const mirror = new DetectionSourceMirror();
  const list = segments(30);
  const send = () => {
    const message = source.writeMessage();
    const transfer = detectionMessageTransfer(message);
    const copy = structuredClone(message, { transfer });
    // What was sent is gone from the sender.
    assert.ok(transfer.every((b) => b.detached));
    mirror.apply(copy);
    // Handed back, written again.
    source.recycle(structuredClone(copy, { transfer: detectionMessageTransfer(copy) }));
  };
  const slots = [];
  list.forEach((seg, i) => {
    const slot = source.slotFor(`c${i}`);
    slots.push(slot);
    source.setMotion(slot, seg, { x: 1, y: 2, z: 3 });
    source.setType(slot, i % 2 ? 'AIR' : 'SEA');
    source.setTier(slot, i % 5 === 0 ? 'military' : undefined);
    source.setLabel(slot, `C${i}`);
    source.setMetric(slot, i % 3 ? `FL${i}` : undefined);
    source.setCard(slot, i % 4 ? undefined : 'cards', `c${i}`);
    source.setNumber(slot, NUM_HEADING, i * 1.5);
    if (i % 2) source.setFixedSize(slot, 9 + i, 7);
  });
  source.setOrder(slots, slots.length);
  source.beginFrame(1_001_000);
  source.setOverride(slots[3], { x: 7, y: 8, z: 9 }, 5, 6);
  send();
  assert.deepEqual(snapshot(mirror), snapshot(source));
  // Changes: one moved, one gone and its slot used again, labels, order.
  source.setMotion(slots[4], list[7], null);
  source.release('c5');
  const reused = source.slotFor('new');
  assert.equal(reused, slots[5]);
  source.setPoint(reused, { x: 10, y: 11, z: 12 });
  source.setType(reused, 'SAT');
  source.setLabel(slots[6], 'RENAMED');
  slots.reverse();
  source.setOrder(slots, slots.length);
  source.beginFrame(1_002_000);
  send();
  assert.deepEqual(snapshot(mirror), snapshot(source));
  assert.equal(mirror.slotOf('c5'), -1);
  assert.equal(mirror.slotOf('new'), reused);
  // Nothing changed: an empty message, the same columns.
  source.beginFrame(1_003_000);
  const empty = source.writeMessage();
  assert.equal(empty.dirtyCount, 0);
  assert.equal(empty.orderCount, -1);
  mirror.apply(empty);
  assert.deepEqual(snapshot(mirror), snapshot(source));
});

test('packed columns read an object as detection reads it', () => {
  const packed = new PackedDetectionColumns();
  packed.begin();
  const a = {
    position: { x: 1, y: 2, z: 3 },
    positionXYZ: new Float64Array([4, 5, 6]),
    type: 'AIR',
    skipLabel: true,
    bracketHalfWidth: 10,
    bracketHalfHeight: 8,
  };
  const b = {
    position: { x: 1, y: 2, z: 3 },
    positionXYZ: new Float64Array(2),
    type: 'FIRE',
    frp: 'x',
    tracked: false,
    skipLabel: true,
    cardEntryId: 'e',
  };
  const c = { type: 'SEA' };
  const sa = packed.add(a);
  const sb = packed.add(b);
  const sc = packed.add(c);
  assert.ok(packed.pack(sa, 0) && packed.pack(sb, 1));
  assert.equal(packed.pack(sc, 2), false);
  assert.deepEqual([...packed.motion.subarray(0, 3)], [4, 5, 6]);
  assert.deepEqual([...packed.motion.subarray(10, 13)], [1, 2, 3]);
  assert.equal(packed.flags[sa] & FLAG_TRACKED, FLAG_TRACKED);
  assert.equal(packed.flags[sb] & FLAG_TRACKED, 0);
  assert.equal(packed.sizeKind[sa], SIZE_FIXED);
  assert.equal(packed.sizeKind[sb], SIZE_NONE);
  assert.ok(Number.isNaN(packed.num[sb * 6 + 3]));
  packed.trim();
  packed.begin();
  packed.trim();
  assert.equal(packed.records[0], undefined);
});

test('a source made current, read and sized each frame allocates nothing once optimized', async () => {
  const source = new DetectionSource();
  source.setRecede(RECEDE, RECEDE_PARAMS);
  source.setBracket({ num: 20, den: 23, pad: 2, orientMinPx: 0 });
  const list = segments(120);
  const points = [];
  for (let i = 0; i < list.length; i++) {
    const slot = source.slotFor(`c${i}`);
    points.push({ x: 4_400_000 + i, y: 776_000, z: 4_480_000 });
    source.setMotion(slot, list[i], points[i]);
  }
  const order = list.map((_, i) => i);
  source.setOrder(order, order.length);
  const reader = new DetectionRowReader();
  const pose = {
    position: { x: 4_400_000, y: 776_000, z: 7_000_000 },
    direction: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
    fovy: 1,
  };
  reader.view(pose, pose.position, 900);
  const xyz = new Float64Array(3);
  const glide = { fromCourseDeg: 300, t0: 1_000_500, rateDps: 3 };
  // A layer making its source current each frame: the same values (no
  // change), an override, and every slot read and sized.
  const frame = (f) => {
    source.beginFrame(1_000_000 + f * 16);
    for (let i = 0; i < list.length; i++) {
      source.setMotion(i, list[i], points[i]);
      source.setCourse(i, 10, i % 4 === 1 ? glide : null);
      source.setIconSize(i, 20, 60, CURVE, ORIENTED);
      source.setNumber(i, NUM_HEADING, 12.5);
      if (i % 10 === 0) source.setOverride(i, points[i], 9, 7);
      reader.position(source, i, xyz);
      reader.bracket(source, i, xyz);
    }
  };
  for (let f = 0; f < 4000; f++) frame(f);
  const session = new Session();
  session.connect();
  await session.post('HeapProfiler.enable');
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 16,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let f = 0; f < 300; f++) frame(f);
  const { profile } = await session.post('HeapProfiler.stopSampling');
  session.disconnect();
  const found = [];
  const visit = (node) => {
    if (node.selfSize > 0 && node.callFrame.url.endsWith('/detectionSource.js'))
      found.push(`${node.callFrame.functionName} ${node.selfSize} B`);
    for (const child of node.children ?? []) visit(child);
  };
  visit(profile.head);
  assert.deepEqual(found, []);
});

test("an icon's bracket is kept within the source's least and greatest half extent", () => {
  const source = new DetectionSource();
  source.setRecede(null, null);
  source.setBracket({ num: 0.46, den: 1, pad: 2, halfMin: 6, halfMax: 44 });
  const reader = new DetectionRowReader();
  const xyz = new Float64Array([1, 2, 3]);
  const half = (symPx) => {
    const slot = source.slotFor(`s${symPx}`);
    source.setPoint(slot, { x: 1, y: 2, z: 3 });
    source.setIconSize(slot, symPx, 0);
    reader.bracket(source, slot, xyz);
    return reader.out[OUT_HALF_WIDTH];
  };
  assert.equal(half(2), 6);
  assert.equal(half(40), Math.ceil(40 * 0.46) + 2);
  assert.equal(half(400), 44);
});

test('a hull is turned by its own heading once its true size reaches its symbol, a model always at its true size', () => {
  const at = { x: 3_960_000, y: 301_000, z: 4_990_000 };
  const len = Math.hypot(at.x, at.y, at.z);
  const pose = {
    position: { x: at.x * 1.002, y: at.y * 1.002, z: at.z * 1.002 },
    direction: { x: -at.x / len, y: -at.y / len, z: -at.z / len },
    right: { x: 0, y: 1, z: 0 },
    up: { x: 0, y: 0, z: 1 },
    fovy: Math.PI / 3,
  };
  const source = new DetectionSource();
  source.setBracket({ num: 0.8, den: 2, pad: 2 });
  const reader = new DetectionRowReader();
  reader.view(pose, pose.position, 900);
  const sizer = new IconSizer();
  sizer.view(pose, pose.position, 900);
  const curve = { near: 1_000, nearValue: 1.4, far: 2_000_000, farValue: 0.6 };
  const frame = new Float64Array(16);
  let turned = 0;
  let kept = 0;
  for (let i = 0; i < 60; i++) {
    const p = { x: at.x + (i % 8) * 900, y: at.y + Math.floor(i / 8) * 900, z: at.z };
    const length = 40 + (i % 7) * 60;
    const model = i % 9 === 0;
    const heading = (i * 37) % 360;
    const symPx = 22 * (0.8 + (i % 4) * 0.15);
    const slot = source.slotFor(`v${i}`);
    source.setPoint(slot, p);
    source.setFlags(
      slot,
      (model ? FLAG_TURN_AS_MODEL : FLAG_TURN_AT_TRUE_SIZE) |
        FLAG_TURN_BY_HEADING,
    );
    source.setCourse(slot, heading);
    source.setIconSize(slot, symPx, length, curve, {
      beam: length / 6,
      length,
      height: model ? 12 : 0,
      quadM: model ? Number.NaN : length,
    });
    const xyz = new Float64Array([p.x, p.y, p.z]);
    reader.bracket(source, slot, xyz);
    // As a layer sizes a vessel's hull.
    sizer.posX = p.x;
    sizer.posY = p.y;
    sizer.posZ = p.z;
    sizer.measure(curve);
    sizer.measureRecede();
    sizer.symPx = symPx * sizer.nearFarScale * sizer.recedeScale;
    sizer.trueSizeM = length;
    sizer.drawn();
    const drawnPx = sizer.drawnPx;
    const want = { bracketHalfWidth: Math.ceil((drawnPx * 0.8) / 2) + 2 };
    want.bracketHalfHeight = want.bracketHalfWidth;
    const mpp = sizer.metersPerPixel;
    let units = Number.NaN;
    if (model) units = mpp;
    else if (!(length / mpp < sizer.symPx)) units = length / drawnPx;
    if (units === units) {
      turned++;
      headingFrame(p, heading * (Math.PI / 180), frame);
      sizeOrientedBracket(want, pose, frame, length / 6, length, model ? 12 : 0, units);
    } else kept++;
    assert.deepEqual(
      [reader.out[OUT_HALF_WIDTH], reader.out[OUT_HALF_HEIGHT]],
      [want.bracketHalfWidth, want.bracketHalfHeight],
      `${i}`,
    );
  }
  assert.ok(turned > 10 && kept > 10, `${turned} turned, ${kept} kept`);
});
