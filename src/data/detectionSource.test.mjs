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
    // As a layer handing objects sizes its own.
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
    source.recycle(
      structuredClone(copy, { transfer: detectionMessageTransfer(copy) }),
    );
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
  // What the source allocates over one window of frames, by its functions.
  const session = new Session();
  session.connect();
  await session.post('HeapProfiler.enable');
  let next = 0;
  const window = async () => {
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 16,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    // Within the first 28.8 s, while lerps run and arcs are short of their
    // clamp: what moving icons allocate is in it.
    for (let f = 0; f < 300; f++) frame(next++ % 1800);
    const { profile } = await session.post('HeapProfiler.stopSampling');
    // Everything allocated under a frame, the source's calls included: once
    // optimized, they are inlined into the frame and named for it.
    const found = [];
    const under = (node) => {
      if (node.selfSize > 0)
        found.push(
          `${node.callFrame.functionName || '(anonymous)'} ${node.selfSize} B`,
        );
      for (const child of node.children ?? []) under(child);
    };
    const visit = (node) => {
      if (
        node.callFrame.functionName === 'frame' &&
        node.callFrame.url.endsWith('/detectionSource.test.mjs')
      )
        under(node);
      else for (const child of node.children ?? []) visit(child);
    };
    visit(profile.head);
    return found;
  };
  // Optimized code is compiled on another thread and installed when it is
  // ready, later on a busy machine: windows are read until a frame
  // allocates nothing in one. Code that always allocates never gets there.
  let found = await window();
  for (let tries = 1; found.length && tries < 20; tries++)
    found = await window();
  session.disconnect();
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
    const p = {
      x: at.x + (i % 8) * 900,
      y: at.y + Math.floor(i / 8) * 900,
      z: at.z,
    };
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
      sizeOrientedBracket(
        want,
        pose,
        frame,
        length / 6,
        length,
        model ? 12 : 0,
        units,
      );
    } else kept++;
    assert.deepEqual(
      [reader.out[OUT_HALF_WIDTH], reader.out[OUT_HALF_HEIGHT]],
      [want.bracketHalfWidth, want.bracketHalfHeight],
      `${i}`,
    );
  }
  assert.ok(turned > 10 && kept > 10, `${turned} turned, ${kept} kept`);
});

/** A source with `ids` placed in order, at distinct points. */
function placed(ids) {
  const source = new DetectionSource();
  const slots = ids.map((id, i) => {
    const slot = source.slotFor(id);
    source.setPoint(slot, { x: 6_371_000 + i, y: i * 10, z: 0 });
    source.setType(slot, 'AIR');
    return slot;
  });
  source.setOrder(slots, slots.length);
  return source;
}

test('an id made and let go between two messages is not alive in the mirror', () => {
  const source = placed(['a', 'b']);
  const mirror = new DetectionSourceMirror();
  mirror.apply(source.writeMessage());
  // Made, then let go, before the next message.
  source.slotFor('ghost');
  source.release('ghost');
  // A slot let go, then taken by another id: the new one is alive.
  source.release('b');
  const c = source.slotFor('c');
  mirror.apply(source.writeMessage());
  assert.equal(mirror.slotOf('ghost'), -1);
  assert.equal(mirror.slotOf('b'), -1);
  assert.equal(mirror.slotOf('c'), c);
  assert.equal(mirror.ids.filter((id) => id !== undefined).length, 2);
  assert.ok(mirror.free.every((s) => mirror.ids[s] === undefined));
});

test('a full message from a replacement source drops the old overrides', () => {
  const old = placed(['a']);
  old.beginFrame(1000);
  old.setOverride(0, { x: 1, y: 2, z: 3 }, 9, 9);
  const mirror = new DetectionSourceMirror();
  mirror.apply(old.writeMessage());
  assert.ok(mirror.overridden(0));
  // A new source, at the same frame number, with no override.
  const next = placed(['a']);
  next.beginFrame(1000);
  mirror.apply(next.writeMessage());
  assert.equal(mirror.overridden(0), false);
});

test('a source never sent keeps no record of ids made and let go', () => {
  const source = placed(['a']);
  for (let i = 0; i < 1000; i++) {
    source.slotFor(`t${i}`);
    source.release(`t${i}`);
  }
  assert.equal(source._newIds.length, 0);
  assert.equal(source._newIdSlots.length, 0);
  assert.equal(source._freed.length, 0);
  // Its first message still lists every live id.
  const mirror = new DetectionSourceMirror();
  mirror.apply(source.writeMessage());
  assert.equal(mirror.slotOf('a'), 0);
});

test("the collection's horizon test lifts a slot as its source's own test does", async () => {
  const { liftedForHorizonInto } = await import('../geo/horizon.js');
  const source = placed(['a']);
  // On the ellipsoid at the equator.
  const xyz = new Float64Array([6_378_137, 0, 0]);
  const out = new Float64Array(3);
  const reader = new DetectionRowReader();
  source.setHorizonCulls(true);
  reader.horizonPoint(source, xyz, out);
  assert.deepEqual([...out], [...xyz]);
  source.setHorizonCulls(true, 12);
  reader.horizonPoint(source, xyz, out);
  const lifted = liftedForHorizonInto({ x: xyz[0], y: 0, z: 0 }, {}, 12);
  assert.deepEqual([...out], [lifted.x, lifted.y, lifted.z]);
  assert.ok(out[0] > xyz[0]);
});

test('a hull turned by a heading that is not a number is turned as one of 0', () => {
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
  const xyz = new Float64Array([at.x, at.y, at.z]);
  const sized = (heading) => {
    const slot = source.slotFor(`v${heading}`);
    source.setPoint(slot, at);
    source.setFlags(slot, FLAG_TURN_AS_MODEL | FLAG_TURN_BY_HEADING);
    source.setCourse(slot, heading);
    source.setIconSize(slot, 22, 200, null, {
      beam: 30,
      length: 200,
      height: 12,
      quadM: Number.NaN,
    });
    reader.bracket(source, slot, xyz);
    return [reader.out[OUT_HALF_WIDTH], reader.out[OUT_HALF_HEIGHT]];
  };
  const none = sized(Number.NaN);
  assert.ok(none.every(Number.isFinite), `${none}`);
  assert.deepEqual(none, sized(0));
});

test('a mirror applying messages where no id changed allocates nothing', async () => {
  const source = placed(Array.from({ length: 60 }, (_, i) => `c${i}`));
  source.setFlags(3, FLAG_TRACKED);
  const mirror = new DetectionSourceMirror();
  const send = (f) => {
    source.beginFrame(1_000_000 + f * 16);
    source.setNumber(f % 60, NUM_HEADING, f % 360);
    const msg = source.writeMessage();
    mirror.apply(msg);
    source.recycle(msg);
  };
  for (let f = 0; f < 4000; f++) send(f);
  assert.ok(mirror.trackedSlots.has(3));
  const session = new Session();
  session.connect();
  await session.post('HeapProfiler.enable');
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 16,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let f = 0; f < 300; f++) send(f);
  const { profile } = await session.post('HeapProfiler.stopSampling');
  session.disconnect();
  const found = [];
  const visit = (node) => {
    if (
      node.selfSize > 0 &&
      node.callFrame.url.endsWith('/detectionSource.js') &&
      node.callFrame.functionName === 'apply'
    )
      found.push(`${node.callFrame.functionName} ${node.selfSize} B`);
    for (const child of node.children ?? []) visit(child);
  };
  visit(profile.head);
  assert.deepEqual(found, []);
  // The tracked slot is kept as its flags change, and let go with its id.
  source.setFlags(3, 0);
  source.setFlags(4, FLAG_TRACKED);
  send(0);
  assert.deepEqual([...mirror.trackedSlots], [4]);
  source.release('c4');
  send(1);
  assert.equal(mirror.trackedSlots.size, 0);
  assert.ok(mirror.free.includes(4));
});

test('a source writing 10,000 labels keeps its string table bounded, its mirror reading the same', () => {
  const source = placed(['a', 'b']);
  source.setCard(1, 'cards', 'card:b');
  const mirror = new DetectionSourceMirror();
  mirror.apply(source.writeMessage());
  let most = 0;
  for (let i = 0; i < 10_000; i++) {
    source.setLabel(0, `CALL${i}`);
    source.setMetric(0, `${i} M`);
    most = Math.max(most, source.strings.length);
    if (i % 97 === 0) {
      const msg = source.writeMessage();
      mirror.apply(msg);
      source.recycle(msg);
    }
  }
  assert.ok(most <= 2_100, `${most} strings`);
  const msg = source.writeMessage();
  mirror.apply(msg);
  for (const cols of [source, mirror]) {
    assert.equal(cols.stringAt(cols.label[0]), 'CALL9999');
    assert.equal(cols.stringAt(cols.metric[0]), '9999 M');
    assert.equal(cols.stringAt(cols.cardEntry[1]), 'card:b');
    assert.equal(cols.stringAt(cols.cardSource[1]), 'cards');
  }
});

test("packed columns read an object's magnitude and power again when its layer revises them in place", () => {
  const cols = new PackedDetectionColumns();
  const quake = {
    sourceId: 'q1',
    type: 'QUAKE',
    magnitude: 4.2,
    position: { x: 6_371_000, y: 0, z: 0 },
  };
  const fire = {
    sourceId: 'f1',
    type: 'FIRE',
    frp: 12,
    position: { x: 6_371_000, y: 10, z: 0 },
  };
  const pack = () => {
    cols.begin();
    const q = cols.add(quake);
    cols.pack(q, 0);
    const f = cols.add(fire);
    cols.pack(f, 1);
    cols.trim();
    return [cols.num[q * 6 + 4], cols.num[f * 6 + 3]];
  };
  assert.deepEqual(pack(), [4.2, 12]);
  // The same objects, the same ids, revised.
  quake.magnitude = 5.6;
  fire.frp = 340;
  assert.deepEqual(pack(), [5.6, 340]);
});
