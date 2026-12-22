import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from './draw.js';
import { drawHitOf } from './drawHit.js';
import { gpuIconCapabilities } from './gpuIcons.js';
import { IconSetPrimitive } from './iconSetPrimitive.js';
import { MAX_ICON_SLOTS } from '../../data/iconAtlas.js';
import {
  ICON_CULL_LIFT,
  ICON_GROUND_PLANE,
  ICON_RECEDES,
  ICON_ROTATES,
  ICON_TINT_TO_MODEL,
  ICON_UPRIGHT_FALLBACK,
  ICON_VIEWS,
  ICON_VIEWS_SECOND,
} from '../../data/iconSet.js';
import { AIRCRAFT_VIEWS } from '../../data/aircraftViews.js';
import { SEGMENT_STRIDE, writeLerpSegment } from '../../data/iconSegment.js';
import { LERP_STEP_MS } from '../motion/iconMotion.js';
import { viewLayout } from '../../data/viewSheet.js';
import {
  iconCourse,
  iconPosition,
  motionCourse,
  motionPosition,
} from '../motion/iconMotion.js';
import { fakeDrawScene } from '../../testSupport/fakeDrawScene.mjs';
import { Vec3 } from '../../geo/vector.js';

function drawOver(options = {}) {
  const scene = fakeDrawScene();
  const part = createCesiumDraw({
    scene,
    report: (error) => assert.fail(error),
    ...options,
  });
  return { scene, part, draw: part.port };
}

const AT = Cesium.Cartesian3.fromDegrees(4.1, 51.95, 2);
const ecef = (c) => ({ x: c.x, y: c.y, z: c.z });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const julian = (ms) => Cesium.JulianDate.fromDate(new Date(ms));
/** A fixed noon, for tests whose times must not hang on the wall clock. */
const BASE_NOON = Date.UTC(2026, 0, 1, 12);

/** The record's icon set, and where a row is drawn at epoch ms `ms`. */
function rows(part, id) {
  const set = part.sets.get(id).gpu.set;
  return {
    set,
    position: (rowId, ms) =>
      set.position(set.row(rowId), set.seconds(julian(ms))),
    course: (rowId, ms) => set.course(set.row(rowId), set.seconds(julian(ms))),
  };
}

const icon = (id, extra = {}) => ({
  id,
  pos: ecef(AT),
  image: 'ship.png',
  size: [32, 32],
  ...extra,
});

test('a moving item takes its icon set onto the GPU, in its billboards’ place', () => {
  const { scene, part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:switch', horizonCull: true });
  set.set([icon('a')]);
  assert.ok(scene.added[0] instanceof Cesium.BillboardCollection);
  set.upsert([icon('b', { motion: { kind: 'hold', courseDeg: 30 } })]);
  assert.equal(scene.added.length, 1, 'one host');
  const host = scene.added[0];
  assert.ok(host instanceof IconSetPrimitive, 'drawn by the GPU icon set');
  assert.equal(host.drawSetId, 'gpu:switch', 'named for finding its host');
  const { set: rowsOf, course } = rows(part, 'gpu:switch');
  assert.equal(rowsOf.count, 2, 'the items it had are rows too');
  assert.equal(set.size(), 2);
  assert.equal(course('b', Date.now()), 30);
  // It stays on the GPU: still items draw as holds where they are.
  set.set([icon('c')]);
  assert.equal(scene.added[0], host);
  assert.equal(rowsOf.count, 1);
  assert.ok(distance(rows(part, 'gpu:switch').position('c', 0), AT) < 0.01);
  set.remove(['c']);
  assert.equal(rowsOf.count, 0);
  set.dispose();
  assert.equal(scene.added.length, 0, 'disposed: gone from the scene');
});

test('an axis-turned still icon goes onto the GPU, which turns it by its projected axis', () => {
  const { scene, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:axis' });
  set.set([
    icon('a', {
      anchor: 'center',
      rotationMode: 'axis',
      alignedAxis: { x: 0, y: 0, z: 1 },
    }),
  ]);
  assert.equal(scene.added.length, 1, 'one host');
  assert.ok(
    scene.added[0] instanceof IconSetPrimitive,
    'not a billboard, whose own aligned-axis angle differs',
  );
  set.dispose();
});

test('a KML pin turned by its heading with a hot spot still mounts on WebGL 2, as a billboard', () => {
  const { scene, draw } = drawOver();
  const set = draw.icons({ id: 'kml:pins' });
  // As geoImportPins.js draws a placemark with a 90 degree heading and a
  // bottom-centre hot spot: the GPU set has no distance-scaled pixel offsets.
  assert.doesNotThrow(() =>
    set.set([
      icon('kml', {
        anchor: 'bottom',
        pixelOffset: { x: 0, y: -8 },
        offsetScalesByDistance: true,
        rotationMode: 'axis',
        alignedAxis: { x: 0, y: 0, z: 1 },
        rotation: -Math.PI / 2,
      }),
    ]),
  );
  assert.ok(scene.added[0] instanceof Cesium.BillboardCollection);
  assert.equal(set.size(), 1);
  // An atlas stem in a set of its own still goes onto the GPU at first draw.
  const stems = draw.icons({ id: 'alpr:stems' });
  stems.set([
    icon('stem', {
      anchor: 'center',
      rotationMode: 'axis',
      alignedAxis: { x: 0, y: 0, z: 1 },
    }),
  ]);
  assert.ok(scene.added.at(-1) instanceof IconSetPrimitive);
  set.dispose();
  stems.dispose();
});

test('segments draw where the contract’s motion puts them, on the scene clock', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:motion', motionClock: { kind: 'scene' } });
  // Near the set's epoch (now), as live times are: segment times are float32.
  const t0 = Date.now();
  const fix = ecef(Cesium.Cartesian3.fromDegrees(4.1, 51.95, 12000));
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.3, 51.95, 12000));
  const motions = {
    lerp: { kind: 'lerp', from: fix, to, t0, t1: t0 + 10000 },
    arc: {
      kind: 'arc',
      fix,
      t0,
      speedMps: 150,
      trackDeg: 20,
      turnRateDps: 3,
      climbMps: 12,
      minDtS: -10,
      maxDtS: 20,
    },
    straight: {
      kind: 'arc',
      fix,
      t0,
      speedMps: 200,
      trackDeg: 90,
      turnRateDps: 0,
      climbMps: -5,
      minDtS: 0,
      maxDtS: 10,
    },
    hold: { kind: 'hold', courseDeg: 45 },
  };
  set.set(
    Object.entries(motions).map(([id, motion]) => ({
      ...icon(id),
      pos: fix,
      motion,
    })),
  );
  const { position } = rows(part, 'gpu:motion');
  for (const dt of [-30000, -5000, 0, 2500, 8000, 15000, 60000])
    for (const [id, motion] of Object.entries(motions)) {
      const want = motionPosition(motion, fix, t0 + dt);
      const off = distance(position(id, t0 + dt), want);
      assert.ok(off < 0.1, `${id} at ${dt} ms: ${off} m off`);
    }
});

test('a segment written far from the set’s epoch (a seek of days) is as exact as one near it', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:far', motionClock: { kind: 'scene' } });
  const fix = ecef(Cesium.Cartesian3.fromDegrees(4.1, 51.95, 500000));
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.17, 51.95, 500000));
  const near = Date.now();
  set.set([{ ...icon('near'), pos: fix }]);
  // Ten days and 20 ms on, at about 7.5 km/s: float32 seconds that far from
  // the epoch would put it about 150 m off.
  const t0 = near + 10 * 86400000 + 20;
  const motion = { kind: 'lerp', from: fix, to, t0, t1: t0 + 1000 };
  set.upsert([{ ...icon('far'), pos: fix, motion }]);
  const { set: rowsOf, position } = rows(part, 'gpu:far');
  // A frame drawn then moves the set's epoch to its render time.
  assert.equal(rowsOf.rebase(julian(t0)), true);
  for (const dt of [0, 400, 1000]) {
    const off = distance(
      position('far', t0 + dt),
      motionPosition(motion, fix, t0 + dt),
    );
    assert.ok(off < 0.5, `${dt} ms: ${off.toFixed(1)} m off`);
  }
});

test('a segment written far from the set’s epoch moves no other row, there or back', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:keep', motionClock: { kind: 'scene' } });
  const fix = ecef(Cesium.Cartesian3.fromDegrees(4.1, 51.95, 500000));
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.17, 51.95, 500000));
  // A row moving about 7.5 km/s now.
  const now = Date.now();
  const fast = { kind: 'lerp', from: fix, to, t0: now + 20, t1: now + 1020 };
  set.set([{ ...icon('now'), pos: fix, motion: fast }]);
  const { set: rowsOf, position } = rows(part, 'gpu:keep');
  const times = [0, 400, 1000].map((dt) => fast.t0 + dt);
  const drawn = () => times.map((ms) => ({ ...position('now', ms) }));
  const before = drawn();
  for (const [k, ms] of times.entries())
    assert.ok(distance(before[k], motionPosition(fast, fix, ms)) < 0.5);

  // Another row's segment starts ten days earlier.
  const t0 = now - 10 * 86400000;
  set.upsert([
    {
      ...icon('past'),
      pos: fix,
      motion: { kind: 'lerp', from: fix, to, t0, t1: t0 + 1000 },
    },
  ]);
  const same = (label) => {
    for (const [k, at] of drawn().entries()) {
      const off = distance(at, before[k]);
      assert.ok(off < 0.01, `${label}, ${k}: ${off.toFixed(2)} m off`);
    }
  };
  same('after the far write');
  // A frame drawn at the far row's time, then one back at the clock.
  assert.equal(rowsOf.rebase(julian(t0)), true);
  assert.equal(rowsOf.rebase(julian(now)), true);
  same('there and back');
});

test('every row a rebase writes again draws what it drew, whatever upserts, moves and column writes came first', () => {
  const fix = ecef(Cesium.Cartesian3.fromDegrees(4.1, 51.95, 500000));
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.17, 51.95, 500000));
  // A fixed epoch, so how far rows' float32 times round does not hang on the
  // wall clock: 864000.02 s rounds to a sixteenth of a second.
  const now = Date.UTC(2026, 0, 1);
  // About 7.5 km/s, ten days ahead.
  const far = now + 10 * 86400000 + 20;
  const lerpAt = (t0, end = to) => ({
    kind: 'lerp',
    from: fix,
    to: end,
    t0,
    t1: t0 + 1000,
  });
  const ahead = lerpAt(far);
  const other = lerpAt(
    far + 5000,
    ecef(Cesium.Cartesian3.fromDegrees(4.03, 51.95, 500000)),
  );
  const hide = (set) =>
    set.setColumns({ ids: ['m'], shown: new Uint8Array([0]) });
  const move = (motion) => (set) =>
    assert.equal(
      set.moveIcons(1, () => ({ id: 'm', pos: fix, motion })),
      true,
    );
  const upsert = (motion) => (set) =>
    set.upsert([{ ...icon('m'), pos: fix, motion }]);
  const orders = {
    'move, then a column write of visibility alone': [move(ahead), hide],
    'a column write of visibility alone, then move': [hide, move(ahead)],
    'move, column write, move again': [move(other), hide, move(ahead)],
    'move, then the item handed over again': [move(other), upsert(ahead)],
    'column write, then the item handed over again': [
      move(other),
      hide,
      upsert(ahead),
    ],
  };
  for (const [label, steps] of Object.entries(orders)) {
    const { part, draw } = drawOver();
    const set = draw.icons({ id: 'gpu:order', motionClock: { kind: 'scene' } });
    set.set([{ ...icon('m'), pos: fix, motion: lerpAt(now) }]);
    const { set: rowsOf, position } = rows(part, 'gpu:order');
    assert.equal(rowsOf.rebase(julian(now)), true);
    for (const step of steps) step(set);
    // A frame at the moved row's time, then one back at the clock, where a
    // segment ten days off is as coarse as float32 seconds that far out
    // are, and one at its time again.
    for (const at of [far, now, far]) {
      assert.equal(rowsOf.rebase(julian(at)), true);
      if (at !== far) continue;
      for (const dt of [0, 400, 1000]) {
        const off = distance(
          position('m', far + dt),
          motionPosition(ahead, fix, far + dt),
        );
        assert.ok(off < 0.5, `${label}, ${dt} ms: ${off.toFixed(1)} m off`);
      }
    }
  }
});

test('a segment’s points changed in place by its caller draw as they did after an upsert, and after a rebase', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:inplace', motionClock: { kind: 'scene' } });
  const now = Date.now();
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.3, 51.95, 2));
  const motion = {
    kind: 'lerp',
    from: ecef(AT),
    to,
    t0: now,
    t1: now + 3600000,
  };
  const item = icon('m', { motion });
  set.set([item]);
  const { set: rowsOf, position } = rows(part, 'gpu:inplace');
  const times = [0.6, 0.75, 0.9].map((f) => now + f * 3600000);
  const drawnAt = () => times.map((ms) => ({ ...position('m', ms) }));
  const before = drawnAt();
  const same = (label) => {
    for (const [k, at] of drawnAt().entries()) {
      const off = distance(at, before[k]);
      assert.ok(off < 0.01, `${label}, ${k}: ${off.toFixed(2)} m off`);
    }
  };
  // Changed in place and handed over again: the row keeps the segment it
  // has, as it always did, for the item compares as the one written.
  to.x += 200;
  set.upsert([item]);
  same('handed over again');
  // The frame's rebase a half hour on writes it again from what it drew.
  assert.equal(rowsOf.rebase(julian(now + 1900000)), true);
  same('after a rebase');
});

test('a GPU row given a CSS colour draws it, and an array colour after it', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:css', motionClock: { kind: 'scene' } });
  const motion = { kind: 'hold', courseDeg: 10 };
  set.set([icon('c', { color: '#ff8800', motion })]);
  const { set: gpu } = rows(part, 'gpu:css');
  const channels = () => {
    const { red, green, blue, alpha } = gpu.color(gpu.row('c'));
    return [red, green, blue, alpha].map((c) => Math.round(c * 255));
  };
  assert.deepEqual(channels(), [255, 136, 0, 255]);
  set.upsert([icon('c', { color: 'rgba(0, 0, 255, 0.5)', motion })]);
  assert.deepEqual(channels(), [0, 0, 255, 128]);
  set.upsert([icon('c', { color: [0, 1, 0], motion })]);
  assert.deepEqual(channels(), [0, 255, 0, 255]);
});

/**
 * Moves a row, refreshes its atlas, hands the move over again in the
 * caller's own objects (`shape` gives its ends and fields), changes its end
 * in place and hands it over again, then rebases. Returns, at each of those
 * three, whether the row draws the motion as changed (`true`) or as it was
 * when last copied (`false`).
 */
function reatlasInPlace(shape) {
  const { part, draw } = drawOver();
  const set = draw.icons({
    id: 'gpu:reatlas-inplace',
    motionClock: { kind: 'scene' },
  });
  const now = Date.now();
  const image = { atlas: 'ships', slot: 'x' };
  const fix = ecef(AT);
  const lerp = (to) => ({
    kind: 'lerp',
    from: fix,
    to,
    t0: now,
    t1: now + 3600000,
  });
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.3, 51.95, 2));
  set.set([icon('m', { image, motion: { kind: 'hold' } })]);
  assert.equal(
    set.moveIcons(1, () => ({ id: 'm', pos: fix, motion: lerp(to) })),
    true,
  );
  // The atlas registered: the moved row is written again from its move.
  draw.atlas('ships', { x: 'ship-x.png' });
  const { set: rowsOf, position } = rows(part, 'gpu:reatlas-inplace');
  // Handed over with the same values, in objects of the caller's own.
  const motion = shape(lerp(to));
  const before = { ...motion, to: { ...motion.to } };
  const item = icon('m', { image, pos: fix, motion });
  set.upsert([item]);
  const times = [0.6, 0.75, 0.9].map((f) => now + f * 3600000);
  const draws = (want) =>
    times.every(
      (ms) => distance(position('m', ms), motionPosition(want, fix, ms)) < 0.05,
    );
  // Whether it draws the motion as changed (true), as it was (false), or
  // neither (null).
  const drawn = () =>
    draws(motion) && !draws(before) ? true : draws(before) ? false : null;
  const seen = [];
  assert.ok(draws(before), 'handed over as it moves');
  motion.to.x += 200;
  set.upsert([item]);
  seen.push(drawn());
  assert.equal(rowsOf.rebase(julian(now + 1900000)), true);
  seen.push(drawn());
  return seen;
}

test('after an atlas refresh, a segment handed over again as it moves still sees its points changed in place, and after a rebase', () => {
  // Plain ends: the copy kept is the move's, which the changed end differs from.
  assert.deepEqual(
    reatlasInPlace((m) => ({ ...m, from: { ...m.from }, to: { ...m.to } })),
    [true, true],
  );
});

test('after an atlas refresh, a segment with a field left undefined, or with class ends, is copied as handed over', () => {
  // Neither compares equal to the move's copy as a copy of the item would
  // be made (a spread keeps the undefined field and the class ends), so the
  // row takes the item's copy, which shares the caller's ends: their change
  // in place is not seen, nor after a rebase.
  const vec = (p) => Object.assign(new Vec3(), p);
  assert.deepEqual(
    reatlasInPlace((m) => ({
      ...m,
      from: { ...m.from },
      to: { ...m.to },
      courseSlopeDeg: undefined,
    })),
    [false, false],
    'a field left undefined',
  );
  assert.deepEqual(
    reatlasInPlace((m) => ({ ...m, from: vec(m.from), to: vec(m.to) })),
    [false, false],
    'class ends',
  );
});

test('a set’s motion clock is the frame’s scene time, or wall time less its delay', (t) => {
  const now = Date.UTC(2024, 5, 1, 12);
  t.mock.timers.enable({ apis: ['Date'], now });
  const { scene, part, draw } = drawOver();
  const live = draw.icons({
    id: 'gpu:live',
    motionClock: { kind: 'live', delayMs: 2000 },
  });
  live.set([icon('a', { motion: { kind: 'hold' } })]);
  const host = part.sets.get('gpu:live').host;
  assert.equal(
    Cesium.JulianDate.toDate(host.renderTime({})).getTime(),
    now - 2000,
  );
  const sceneSet = draw.icons({
    id: 'gpu:scene',
    motionClock: { kind: 'scene' },
  });
  sceneSet.set([icon('a', { motion: { kind: 'hold' } })]);
  const frameState = { time: julian(Date.UTC(2020, 0, 1)) };
  const sceneHost = part.sets.get('gpu:scene').host;
  assert.ok(
    Cesium.JulianDate.equals(sceneHost.renderTime(frameState), frameState.time),
  );
  assert.equal(scene.frameState.time instanceof Cesium.JulianDate, true);
});

test('a motion clock with its own time is read at that time, live less its delay', () => {
  const { part, draw } = drawOver();
  const at = Date.UTC(2024, 5, 1, 12);
  const live = draw.icons({
    id: 'gpu:live-at',
    motionClock: { kind: 'live', delayMs: 2000, at: () => at },
  });
  live.set([icon('a', { motion: { kind: 'hold' } })]);
  assert.equal(
    Cesium.JulianDate.toDate(
      part.sets.get('gpu:live-at').host.renderTime({}),
    ).getTime(),
    at - 2000,
  );
  const sceneSet = draw.icons({
    id: 'gpu:scene-at',
    motionClock: { kind: 'scene', at: () => at },
  });
  sceneSet.set([icon('a', { motion: { kind: 'hold' } })]);
  const frameState = { time: julian(Date.UTC(2020, 0, 1)) };
  assert.equal(
    Cesium.JulianDate.toDate(
      part.sets.get('gpu:scene-at').host.renderTime(frameState),
    ).getTime(),
    at,
    'not the frame’s scene time',
  );
});

test('a motion clock whose own time is not a number reads the renderer’s', (t) => {
  const now = Date.UTC(2024, 5, 1, 12);
  t.mock.timers.enable({ apis: ['Date'], now });
  const { part, draw } = drawOver();
  const live = draw.icons({
    id: 'gpu:live-nan',
    motionClock: { kind: 'live', delayMs: 2000, at: () => Number.NaN },
  });
  live.set([icon('a', { motion: { kind: 'hold' } })]);
  assert.equal(
    Cesium.JulianDate.toDate(
      part.sets.get('gpu:live-nan').host.renderTime({}),
    ).getTime(),
    now - 2000,
  );
});

test('a live clock’s new delay is read the next frame with nothing restyled', (t) => {
  const now = Date.UTC(2024, 5, 1, 12);
  t.mock.timers.enable({ apis: ['Date'], now });
  const { part, draw } = drawOver();
  const live = draw.icons({
    id: 'gpu:delay',
    motionClock: { kind: 'live', delayMs: 2000 },
  });
  live.set([icon('a', { motion: { kind: 'hold' } })]);
  const record = part.sets.get('gpu:delay');
  let restyles = 0;
  const restyle = record.gpu.restyle;
  record.gpu.restyle = () => ((restyles += 1), restyle());
  live.setOptions({ motionClock: { kind: 'live', delayMs: 5000 } });
  assert.equal(restyles, 0, 'a delay alone restyles nothing');
  assert.equal(
    Cesium.JulianDate.toDate(record.host.renderTime({})).getTime(),
    now - 5000,
  );
  live.setOptions({ motionClock: { kind: 'scene' } });
  assert.equal(restyles, 1, 'a clock of another kind still restyles');
});

test('rows moving on a live clock keep frames coming until their segments end', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 5, 1, 12) });
  const { scene, part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:animate' });
  const now = Date.now();
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.2, 51.95, 2));
  set.set([
    icon('a', {
      motion: { kind: 'lerp', from: ecef(AT), to, t0: now, t1: now + 60000 },
    }),
  ]);
  const before = scene.renders;
  part.afterRender();
  assert.equal(scene.renders, before + 1, 'still moving: another frame');
  t.mock.timers.tick(59_999);
  part.afterRender();
  assert.equal(scene.renders, before + 2, 'a millisecond before its end');
  t.mock.timers.tick(1);
  const ended = scene.renders;
  part.afterRender();
  assert.equal(scene.renders, ended, 'its segment over: no frames asked for');
  set.set([icon('a', { motion: { kind: 'hold' } })]);
  const held = scene.renders;
  part.afterRender();
  assert.equal(scene.renders, held, 'held: no frames asked for');
  // A scene clock moves with the scene's own time.
  set.setOptions({ motionClock: { kind: 'scene' } });
  set.set([
    icon('a', {
      motion: { kind: 'lerp', from: ecef(AT), to, t0: now, t1: now + 60000 },
    }),
  ]);
  const onScene = scene.renders;
  part.afterRender();
  assert.equal(scene.renders, onScene);
});

test('a live set whose owner asks for its frames asks for none itself', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 5, 1, 12) });
  const { scene, part, draw } = drawOver();
  const set = draw.icons({
    id: 'gpu:owned',
    motionClock: { kind: 'live', delayMs: 2000, frames: 'owner' },
  });
  const now = Date.now();
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.2, 51.95, 2));
  set.set([
    icon('a', {
      motion: { kind: 'lerp', from: ecef(AT), to, t0: now, t1: now + 60000 },
    }),
  ]);
  const moving = scene.renders;
  part.afterRender();
  assert.equal(scene.renders, moving, 'moving rows ask for no frame');
  set.setOptions({
    motionClock: { kind: 'live', delayMs: 3000, frames: 'owner' },
  });
  assert.equal(scene.renders, moving, 'a new delay asks for no frame');
  // A row restyled in place, as the owner does when a frame begins (a
  // helicopter's rotor), asks for none either: that frame draws it.
  set.upsert([
    icon('a', {
      scale: 2,
      motion: { kind: 'lerp', from: ecef(AT), to, t0: now, t1: now + 60000 },
    }),
  ]);
  assert.equal(scene.renders, moving, 'a write in place asks for no frame');
  set.setOptions({ motionClock: { kind: 'live', delayMs: 4000 } });
  part.afterRender();
  assert.ok(scene.renders > moving, 'back to the set: frames again');
});

test('a set that recedes draws on the GPU, every row receding by the set’s parameters, and changes live', () => {
  const { scene, part, draw } = drawOver();
  // An item's own `recede` is not the contract's: it changes nothing.
  const still = draw.icons({ id: 'gpu:still' });
  still.set([icon('a', { recede: true })]);
  assert.ok(
    !(scene.added.at(-1) instanceof IconSetPrimitive),
    'still icons stay billboards',
  );
  const set = draw.icons({
    id: 'gpu:recede',
    recede: { scaleFloor: 0.6 },
  });
  set.set([icon('a'), icon('b')]);
  const host = scene.added.at(-1);
  assert.ok(host instanceof IconSetPrimitive, 'on the GPU, though still');
  const { set: s } = rows(part, 'gpu:recede');
  for (const id of ['a', 'b'])
    assert.equal(s.flags(s.row(id)) & ICON_RECEDES, ICON_RECEDES, id);
  assert.equal(host._recedeParams().scaleFloor, 0.6);
  assert.equal(host._recedeParams().alphaFloor, 0.35, 'the rest the defaults');
  set.setOptions({ recede: null });
  for (const id of ['a', 'b'])
    assert.equal(s.flags(s.row(id)) & ICON_RECEDES, 0, `${id} no longer`);
  assert.equal(host._recedeParams(), null);
  // A billboard set told to recede goes onto the GPU, its icons with it.
  still.setOptions({ recede: {} });
  const moved = part.sets.get('gpu:still').gpu;
  assert.ok(moved, 'on the GPU now');
  assert.equal(moved.set.count, 1);
  assert.equal(
    moved.set.flags(moved.set.row('a')) & ICON_RECEDES,
    ICON_RECEDES,
  );
});

test('an item’s look goes into its row: size, scale, tint, focus, flags, proxy, depth and images', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:look', horizonCull: true, recede: {} });
  set.set([
    icon('a', {
      motion: { kind: 'hold', courseDeg: 10 },
      size: [20, 24],
      scale: 1.5,
      alpha: 0.5,
      color: [1, 0, 0, 1],
      focus: 0.25,
      rotationMode: 'course',
      pickProxy: { size: [48, 40] },
      disableDepthTest: Infinity,
      scaleByDistance: { near: 1000, nearValue: 3, far: 8e6, farValue: 0.5 },
      imageLod: { near: 'ship-large.png', switchPx: 60 },
    }),
    icon('b', { motion: { kind: 'hold' }, show: false }),
  ]);
  const { set: s } = rows(part, 'gpu:look');
  const a = s.row('a');
  assert.equal(s.width(a), 20);
  assert.equal(s.height(a), 24);
  assert.equal(s.scale(a), 1.5);
  assert.equal(s.alpha(a), 0.5);
  assert.ok(Cesium.Color.equals(s.color(a), Cesium.Color.RED));
  assert.equal(s.focus(a), 0.25);
  assert.equal(s.flags(a) & ICON_ROTATES, ICON_ROTATES);
  assert.equal(s.flags(a) & ICON_RECEDES, ICON_RECEDES);
  assert.equal(s.flags(a) & ICON_CULL_LIFT, ICON_CULL_LIFT, 'culled lifted');
  assert.equal(s.pickProxyWidth(a), 48);
  assert.equal(s.pickProxyHeight(a), 40);
  assert.ok(s.depthTestDistance(a) >= 1e30, 'over depth everywhere');
  assert.equal(s.scaleByDistance(a).nearValue, 3);
  assert.equal(s.imageSwitch(a), 60);
  assert.notEqual(s.imageNear(a), s.imageFar(a), 'a near image of its own');
  assert.equal(s.shown(a), true);
  const b = s.row('b');
  assert.equal(s.shown(b), false);
  assert.equal(s.depthTestDistance(b), 0, 'depth-tested by default');
  assert.equal(s.flags(b) & ICON_ROTATES, 0, 'upright by default');
  assert.equal(s.focus(b), 1);
  assert.equal(s.imageNear(b), s.imageFar(b));

  // The cull lift follows the set's horizon cull.
  set.setOptions({ horizonCull: false });
  assert.equal(s.flags(a) & ICON_CULL_LIFT, 0);
  assert.equal(part.sets.get('gpu:look').host._cull(), false);
  set.setOptions({ horizonCull: true });
  assert.equal(s.flags(a) & ICON_CULL_LIFT, ICON_CULL_LIFT);
  assert.equal(part.sets.get('gpu:look').host._cull(), true);
});

test('a row picks as a draw-set item, with the meta its item has now', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:pick' });
  set.set([icon('a', { motion: { kind: 'hold' }, meta: { n: 1 } })]);
  const host = part.sets.get('gpu:pick').host;
  const facade = { show: true };
  const picked = host._pickObject('a', null, facade);
  assert.equal(picked.primitive, facade, 'drill picks hide it by its facade');
  assert.deepEqual(drawHitOf(picked), {
    set: 'gpu:pick',
    id: 'a',
    meta: { n: 1 },
    surface: false,
  });
  set.upsert([icon('a', { motion: { kind: 'hold' }, meta: { n: 2 } })]);
  assert.deepEqual(drawHitOf(picked).meta, { n: 2 });
});

test('a course glides at its rate with courseGlide, and turns at once without it', () => {
  const t0 = Date.now();
  const glideItem = (rateDps) =>
    icon('a', {
      motion: { kind: 'hold', courseDeg: 90 },
      rotationMode: 'course',
      courseGlide: { fromCourseDeg: 0, t0, rateDps },
    });
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:glide' });
  set.set([glideItem(10)]);
  const { course } = rows(part, 'gpu:glide');
  assert.ok(Math.abs(course('a', t0 + 3000) - 30) < 0.01, 'at 10°/s');
  assert.ok(Math.abs(course('a', t0 + 20000) - 90) < 0.01, 'then on course');
  set.set([glideItem(0)]);
  assert.ok(Math.abs(course('a', t0 + 20000) - 0) < 0.01, '0°/s holds');

  // Without the capability: the glide is ignored and the course turns at once.
  const without = drawOver({
    capabilities: new Set(['motionSegments', 'columns']),
  });
  const turned = without.draw.icons({ id: 'gpu:turn' });
  const turn = (courseDeg) =>
    icon('a', {
      motion: { kind: 'hold', courseDeg },
      courseGlide: { fromCourseDeg: 180, t0, rateDps: 1 },
    });
  turned.set([turn(0)]);
  const r = rows(without.part, 'gpu:turn');
  assert.ok(
    Math.abs(r.course('a', Date.now())) < 0.01,
    'new: on course at once, its glide ignored',
  );
  turned.upsert([turn(60)]);
  assert.ok(Math.abs(r.course('a', Date.now()) - 60) < 0.01, 'turned at once');
});

test('without motionSegments, motion is ignored: billboards at the item’s place', () => {
  const { scene, draw } = drawOver({ capabilities: new Set() });
  const set = draw.icons({ id: 'gpu:none' });
  set.set([icon('a', { motion: { kind: 'hold' } })]);
  assert.ok(scene.added[0] instanceof Cesium.BillboardCollection);
  assert.equal(set.setColumns, undefined, 'no columns either');
});

test('on WebGL 1, GPU icon sets refuse what their rows read from extras, changing nothing', () => {
  const { part, draw, scene } = drawOver();
  scene.context = { webgl2: false };
  const set = draw.icons({ id: 'gpu:refuse' });
  set.set([icon('a', { motion: { kind: 'hold' } })]);
  for (const extra of [
    { height: 'clampGround' },
    { fadeByDistance: { near: 1, nearValue: 1, far: 2, farValue: 0 } },
    { displayRange: [0, 10] },
    { pixelOffset: { x: 1, y: 0 } },
    { anchor: 'bottom' },
    { rotationMode: 'axis' },
    { rotationMode: 'screen', rotation: 1 },
  ])
    assert.throws(
      () => set.upsert([icon('b', { motion: { kind: 'hold' }, ...extra })]),
      /GPU icons have no .* on WebGL 1/,
      JSON.stringify(extra),
    );
  assert.equal(set.size(), 1);
  assert.equal(rows(part, 'gpu:refuse').set.count, 1);
  // A billboard set refuses to move over when what it holds cannot.
  const billboards = draw.icons({ id: 'gpu:stay' });
  billboards.set([icon('a', { anchor: 'bottom' })]);
  assert.throws(
    () => billboards.upsert([icon('b', { motion: { kind: 'hold' } })]),
    /anchors/,
  );
  assert.equal(part.sets.get('gpu:stay').gpu, undefined);
  assert.equal(billboards.size(), 1);
});

test('offsets, anchors, rotations, fades and display ranges go into a row’s extras', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:extras' });
  // A billboard set holding them moves over whole.
  set.set([icon('a', { anchor: 'top', pixelOffset: { x: 3, y: -4 } })]);
  set.upsert([
    icon('b', {
      motion: { kind: 'hold' },
      anchor: 'bottom',
      rotationMode: 'screen',
      rotation: 0.5,
      fadeByDistance: { near: 10, nearValue: 1, far: 1e5, farValue: 0 },
      displayRange: [5, 2e6],
    }),
    icon('c', {
      motion: { kind: 'hold' },
      rotationMode: 'axis',
      alignedAxis: { x: 0, y: 0, z: 4 },
    }),
    icon('d', { motion: { kind: 'hold' }, displayRange: [10, 10] }),
  ]);
  const { set: s } = rows(part, 'gpu:extras');
  const a = s.row('a');
  assert.deepEqual(s.offset(a), { x: 3, y: -4 });
  assert.equal(s.anchor(a), -1, 'top');
  const b = s.row('b');
  assert.equal(s.anchor(b), 1, 'bottom');
  assert.equal(s.rotation(b), 0.5);
  assert.deepEqual(s.fade(b), {
    near: 10,
    nearValue: 1,
    far: 1e5,
    farValue: 0,
  });
  assert.deepEqual(s.displayRange(b), [5, 2e6]);
  assert.equal(s.shown(b), true);
  const c = s.row('c');
  assert.deepEqual(s.axis(c), { x: 0, y: 0, z: 1 }, 'normalised');
  assert.equal(s.rotation(c), 0);
  assert.equal(s.shown(s.row('d')), false, 'an empty range shows nowhere');
  // Dropped in place, each goes back to none.
  set.upsert([icon('b', { motion: { kind: 'hold' } })]);
  assert.equal(s.anchor(b), 0);
  assert.equal(s.rotation(b), 0);
  assert.deepEqual(s.fade(b), { near: 0, nearValue: 0, far: 0, farValue: 0 });
  assert.deepEqual(s.displayRange(b), [0, 0]);
  // A row moved by a removal keeps its own.
  set.remove(['a']);
  assert.deepEqual(s.axis(s.row('c')), { x: 0, y: 0, z: 1 });
});

test('clamped rows stand on the ground sampled under their segment ends, after a frame', () => {
  const { part, draw, scene } = drawOver();
  // Terrain rising 1 m a hundredth of a degree east.
  const asked = [];
  scene.globe = {
    tilesLoaded: false,
    getHeight: (carto) => {
      asked.push(carto);
      return Cesium.Math.toDegrees(carto.longitude) * 100;
    },
  };
  const set = draw.icons({ id: 'gpu:ground', clampTo: 'terrain' });
  const from = Cesium.Cartesian3.fromDegrees(4, 52, 900);
  const to = Cesium.Cartesian3.fromDegrees(5, 52, 900);
  const t0 = Date.now();
  set.set([
    icon('a', {
      height: 'clampGround',
      motion: { kind: 'lerp', from, to, t0, t1: t0 + 1000 },
    }),
    icon('b', { height: 'relativeGround', motion: { kind: 'hold' } }),
    icon('c', { motion: { kind: 'hold' } }),
  ]);
  const { set: s } = rows(part, 'gpu:ground');
  const a = s.row('a');
  assert.deepEqual(s.groundHeights(a), [0, 0], 'none sampled while drawing');
  assert.equal(asked.length, 0);
  const renders = scene.renders;
  part.afterRender();
  const [g0, g1] = s.groundHeights(a);
  assert.ok(
    Math.abs(g0 - 400) < 1e-3 && Math.abs(g1 - 500) < 1e-3,
    `${g0} ${g1}`,
  );
  const [span0, span1] = s.groundSpan(a);
  assert.ok(distance(span0, from) < 1 && distance(span1, to) < 1, 'its ends');
  assert.equal(s.groundMode(a), 1, 'clamped');
  assert.equal(s.groundMode(s.row('b')), 2, 'relative');
  assert.equal(s.groundMode(s.row('c')), 0, 'absolute');
  assert.ok(scene.renders > renders, 'a frame for the new ground');
  // Sampled once: no samples in frames after.
  const once = asked.length;
  assert.equal(once, 3, 'two ends, and a held row’s one');
  part.afterRender();
  assert.equal(asked.length, once);
  // Its tiles loaded: sampled again.
  scene.globe.tilesLoaded = true;
  part.afterRender();
  assert.equal(asked.length, once * 2);
  // Unclamped, it drops its ground.
  set.upsert([icon('a', { motion: { kind: 'hold' } })]);
  assert.equal(s.groundMode(a), 0);
  assert.deepEqual(s.groundHeights(a), [0, 0]);
});

test('a clamped row’s ground is taken along its segment as a rebase writes it again', () => {
  const { part, draw, scene } = drawOver();
  // Terrain rising 10 m a hundredth of a degree east.
  scene.globe = {
    tilesLoaded: false,
    getHeight: (carto) => Cesium.Math.toDegrees(carto.longitude) * 1000,
  };
  const set = draw.icons({ id: 'gpu:rebased-ground', clampTo: 'terrain' });
  const from = Cesium.Cartesian3.fromDegrees(4, 52, 900);
  const to = Cesium.Cartesian3.fromDegrees(5, 52, 900);
  // A fixed epoch, and a segment 864000.02 s on: its float32 start rounds
  // to a sixteenth of a second against that epoch.
  const now = Date.UTC(2026, 0, 1);
  const t0 = now + 10 * 86400000 + 20;
  set.set([icon('h', { motion: { kind: 'hold' } })]);
  const { set: s } = rows(part, 'gpu:rebased-ground');
  assert.equal(s.rebase(julian(now)), true);
  set.upsert([
    icon('a', {
      height: 'clampGround',
      motion: { kind: 'lerp', from, to, t0, t1: t0 + 1000 },
    }),
  ]);
  part.afterRender();
  // A frame at its time: segment and ground both as written near it.
  assert.equal(s.rebase(julian(t0)), true);
  part.afterRender();
  const a = s.row('a');
  const [span0, span1] = s.groundSpan(a);
  assert.ok(distance(span0, from) < 1, `${distance(span0, from)} m`);
  assert.ok(distance(span1, to) < 1, `${distance(span1, to)} m`);
  const [g0, g1] = s.groundHeights(a);
  assert.ok(
    Math.abs(g0 - 4000) < 0.1 && Math.abs(g1 - 5000) < 0.1,
    `${g0} ${g1}`,
  );
});

test('a clamped row’s moves write its ground from points kept for it', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:kept-ground', clampTo: 'terrain' });
  const t0 = Date.now();
  const lerp = (lon) => ({
    kind: 'lerp',
    from: ecef(Cesium.Cartesian3.fromDegrees(lon, 52, 900)),
    to: ecef(Cesium.Cartesian3.fromDegrees(lon + 0.01, 52, 900)),
    t0,
    t1: t0 + 1000,
  });
  set.set([icon('a', { height: 'clampGround', motion: lerp(4) })]);
  const { set: s } = rows(part, 'gpu:kept-ground');
  const given = [];
  const setGround = s.setGround;
  s.setGround = (row, mode, from, to) => {
    given.push(from, to);
    return setGround(row, mode, from, to);
  };
  const move = (lon) =>
    assert.equal(
      set.moveIcons(1, () => ({ id: 'a', motion: lerp(lon) })),
      true,
    );
  move(4.1);
  move(4.2);
  assert.equal(given.length, 4, 'written for each new span');
  assert.equal(given[0], given[2], 'the same start point');
  assert.equal(given[1], given[3], 'the same end point');
  // The same span again: nothing written.
  move(4.2);
  assert.equal(given.length, 4);
});

test('a removed row’s motion is let go', async () => {
  const v8 = await import('node:v8');
  const vm = await import('node:vm');
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const { draw } = drawOver();
  const set = draw.icons({ id: 'gpu:released', clampTo: 'terrain' });
  let ref;
  // Made in a function of their own, so nothing here holds them. The set
  // draws from copies of its own; an object a point carries is copied by
  // reference, so it lives as long as those copies.
  (() => {
    const t0 = Date.now();
    const marker = {};
    ref = new WeakRef(marker);
    const motion = {
      kind: 'lerp',
      from: { ...ecef(Cesium.Cartesian3.fromDegrees(4, 52, 900)), marker },
      to: ecef(Cesium.Cartesian3.fromDegrees(4.01, 52, 900)),
      t0,
      t1: t0 + 1000,
    };
    set.set([icon('a', { height: 'clampGround', motion: { kind: 'hold' } })]);
    set.moveIcons(1, () => ({ id: 'a', motion }));
  })();
  set.remove(['a']);
  await new Promise((resolve) => setImmediate(resolve));
  gc();
  assert.equal(ref.deref(), undefined);
});

test('ground samples are budgeted across frames, the drawn surface the fewest', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 5, 1, 12) });
  const { part, draw, scene } = drawOver();
  let terrain = 0;
  let surface = 0;
  scene.globe = { getHeight: () => (terrain++, 10) };
  scene.sampleHeightSupported = true;
  scene.sampleHeight = () => (surface++, 30);
  const set = draw.icons({ id: 'gpu:budget' });
  const n = 300;
  set.set(
    Array.from({ length: n }, (_, i) =>
      icon(`r${i}`, { height: 'clampGround', motion: { kind: 'hold' } }),
    ),
  );
  const { set: s } = rows(part, 'gpu:budget');
  part.afterRender();
  assert.ok(
    terrain + surface <= 256,
    `at most 256 a frame: ${terrain} ${surface}`,
  );
  assert.equal(surface, 8, 'eight on the drawn surface');
  const heights = () =>
    [...Array(n).keys()].map((i) => s.groundHeights(s.row(`r${i}`))[0]);
  assert.equal(heights().filter((h) => h === 30).length, 8);
  assert.equal(
    heights().filter((h) => h === 10).length,
    248,
    'the rest on terrain for now',
  );
  for (let i = 0; i < 60; i++) part.afterRender();
  assert.ok(
    heights().every((h) => h === 30),
    'in time all on the drawn surface',
  );
});

test('a GPU icon set clusters its rows where their segments put them in the frame', () => {
  const transforms = Cesium.SceneTransforms;
  const project = transforms.worldToWindowCoordinates;
  // Window positions: a degree of longitude is `spread` pixels.
  let spread = 1;
  transforms.worldToWindowCoordinates = (_, position, result) => {
    const at = Cesium.Cartographic.fromCartesian(position);
    result ??= new Cesium.Cartesian2();
    result.x = 200 + Cesium.Math.toDegrees(at.longitude) * spread;
    result.y = 150 - Cesium.Math.toDegrees(at.latitude) * spread;
    return result;
  };
  try {
    const { part, draw, scene } = drawOver({
      capabilities: new Set(['motionSegments', 'columns', 'cluster']),
    });
    scene.camera.directionWC = new Cesium.Cartesian3(-1, 0, 0);
    scene.camera.positionCartographic = { height: 1000 };
    scene.canvas = { clientWidth: 400, clientHeight: 300 };
    const t0 = Cesium.JulianDate.toDate(scene.frameState.time).getTime();
    const counts = [];
    const set = draw.icons({
      id: 'gpu:cluster',
      motionClock: { kind: 'scene' },
      cluster: {
        pixelRange: 10,
        minimumSize: 2,
        icon: (count) => (counts.push(count), 'badge.png'),
      },
    });
    // Each given far apart, each moving to within a few pixels of the rest.
    const mover = (id, lon) => {
      const from = ecef(Cesium.Cartesian3.fromDegrees(lon * 40, 30));
      const to = ecef(Cesium.Cartesian3.fromDegrees(lon, 0));
      return icon(id, {
        pos: from,
        size: [8, 8],
        meta: { id },
        motion: { kind: 'lerp', from, to, t0, t1: t0 + 1000 },
      });
    };
    set.set([mover('a', 0), mover('b', 2), mover('c', 4)]);
    // At the start, apart: no cluster.
    part.beforeRender();
    const { set: s } = rows(part, 'gpu:cluster');
    assert.deepEqual(counts, []);
    assert.ok(['a', 'b', 'c'].every((id) => s.shown(s.row(id))));
    // At the end, together.
    scene.frameState.time = julian(t0 + 5000);
    part.beforeRender();
    assert.deepEqual(counts, [3]);
    assert.ok(
      ['a', 'b', 'c'].every((id) => !s.shown(s.row(id))),
      'members are not drawn',
    );
    const clusters = part.sets.get('gpu:cluster').clusterHost;
    assert.equal(clusters.length, 1);
    const { id, width } = clusters.get(0);
    assert.equal(width, 8, 'at its seed’s size');
    assert.deepEqual(id.cluster.ids, ['a', 'b', 'c'], 'seed first');
    const mean = Cesium.Cartographic.fromCartesian(
      new Cesium.Cartesian3(
        id.cluster.position.x,
        id.cluster.position.y,
        id.cluster.position.z,
      ),
    );
    assert.ok(Math.abs(Cesium.Math.toDegrees(mean.longitude) - 2) < 1e-3);
    // Held still, not made again.
    part.beforeRender();
    assert.deepEqual(counts, [3]);
    // The camera moved: apart, each drawn again.
    spread = 100;
    scene.camera.positionWC = new Cesium.Cartesian3(2e7, 1, 0);
    part.beforeRender();
    assert.equal(clusters.length, 0);
    assert.ok(['a', 'b', 'c'].every((id) => s.shown(s.row(id))));
    // A member hidden by its item stays hidden out of a cluster.
    set.upsert([{ ...mover('b', 2), show: false }]);
    part.beforeRender();
    assert.equal(s.shown(s.row('b')), false);
    set.dispose();
    assert.ok(!scene.added.includes(clusters), 'let go with the set');
  } finally {
    transforms.worldToWindowCoordinates = project;
  }
});

test('a clustered GPU icon set clusters again after static column changes', () => {
  const transforms = Cesium.SceneTransforms;
  const project = transforms.worldToWindowCoordinates;
  transforms.worldToWindowCoordinates = (_, position, result) => {
    const at = Cesium.Cartographic.fromCartesian(position);
    result ??= new Cesium.Cartesian2();
    result.x = 200 + Cesium.Math.toDegrees(at.longitude) * 100;
    result.y = 150 - Cesium.Math.toDegrees(at.latitude) * 100;
    return result;
  };
  try {
    const { part, draw, scene } = drawOver({
      capabilities: new Set(['columns', 'cluster']),
    });
    scene.camera.directionWC = new Cesium.Cartesian3(-1, 0, 0);
    scene.camera.positionCartographic = { height: 1000 };
    scene.canvas = { clientWidth: 400, clientHeight: 300 };
    const counts = [];
    const set = draw.icons({
      id: 'gpu:cluster-columns',
      cluster: {
        pixelRange: 10,
        minimumSize: 2,
        icon: (count) => (counts.push(count), 'badge.png'),
      },
    });
    const at = (lon) => ecef(Cesium.Cartesian3.fromDegrees(lon, 0));
    set.set([
      icon('a', { pos: at(0), size: [8, 8] }),
      icon('b', { pos: at(1), size: [8, 8] }),
    ]);
    set.setColumns({ ids: ['a', 'b'] });
    // Apart (100 px a degree): no cluster.
    part.beforeRender();
    assert.deepEqual(counts, []);
    const flat = (...points) =>
      new Float64Array(points.flatMap((p) => [p.x, p.y, p.z]));
    // Positions only, nothing moving, the camera still: together now.
    set.setColumns({ ids: ['a', 'b'], positions: flat(at(0), at(0.01)) });
    part.beforeRender();
    assert.deepEqual(counts, [2], 'clustered where the columns put them');
    // Shown only: one hidden, no cluster left.
    set.setColumns({ ids: ['a', 'b'], shown: new Uint8Array([1, 0]) });
    part.beforeRender();
    assert.equal(part.sets.get('gpu:cluster-columns').clusterHost.length, 0);
    set.dispose();
  } finally {
    transforms.worldToWindowCoordinates = project;
  }
});

test('columns update rows by index: positions, courses, shown, scales, tints and meta', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:columns' });
  const b = ecef(Cesium.Cartesian3.fromDegrees(4.2, 51.9, 2));
  set.set([icon('a', { meta: 1 }), icon('b', { pos: b, meta: 2 })]);
  assert.ok(part.sets.get('gpu:columns').gpu === undefined, 'billboards');
  set.setColumns({
    ids: ['a', 'b'],
    positions: new Float64Array([b.x, b.y, b.z, AT.x, AT.y, AT.z]),
    courses: new Float32Array([15, 25]),
    shown: new Uint8Array([1, 0]),
    scales: new Float32Array([2, 3]),
    alphas: new Float32Array([0.5, 1]),
    colors: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]),
    meta: [{ k: 'a' }, { k: 'b' }],
  });
  const r = rows(part, 'gpu:columns');
  const now = Date.now();
  assert.ok(distance(r.position('a', now), b) < 0.01, 'a moved to b');
  assert.ok(distance(r.position('b', now), AT) < 0.01, 'b moved to a');
  assert.equal(r.course('a', now), 15);
  assert.equal(r.set.shown(r.set.row('b')), false);
  assert.equal(r.set.scale(r.set.row('b')), 3);
  assert.equal(r.set.alpha(r.set.row('a')), 0.5);
  assert.ok(
    Cesium.Color.equals(r.set.color(r.set.row('b')), Cesium.Color.BLUE),
  );
  const host = part.sets.get('gpu:columns').host;
  assert.deepEqual(drawHitOf(host._pickObject('b', null, {})).meta, {
    k: 'b',
  });
  assert.equal(r.set.width(r.set.row('a')), 32, 'the item’s look is kept');

  // Dirty runs, for the same ids, rewrite only those rows (end included).
  const scales = new Float32Array([4, 5]);
  set.setColumns({ ids: ['a', 'b'], scales, dirty: [{ start: 1, end: 1 }] });
  assert.equal(r.set.scale(r.set.row('a')), 2, 'not in the run: as it was');
  assert.equal(r.set.scale(r.set.row('b')), 5);

  // New ids: rows not named go, new ones come (drawn once they have a look).
  set.setColumns({
    ids: ['b', 'c'],
    positions: new Float64Array([AT.x, AT.y, AT.z, b.x, b.y, b.z]),
    dirty: [{ start: 0, end: 0 }],
  });
  assert.equal(set.size(), 2);
  assert.equal(r.set.row('a'), -1, 'a went');
  assert.ok(distance(r.position('c', now), b) < 0.01, 'c written in full');
  assert.equal(r.set.imageFar(r.set.row('c')), -1, 'no image: not drawn');
});

test('a row hidden by its column keeps its segment, and shows where it would be', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:shown', motionClock: { kind: 'scene' } });
  const t0 = Date.now();
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.3, 51.95, 2));
  const motion = { kind: 'lerp', from: ecef(AT), to, t0, t1: t0 + 10000 };
  set.set([icon('m', { motion })]);
  set.setColumns({ ids: ['m'], shown: new Uint8Array([0]) });
  const r = rows(part, 'gpu:shown');
  assert.equal(r.set.shown(0), false);
  set.setColumns({ ids: ['m'], shown: new Uint8Array([1]) });
  const want = motionPosition(motion, ecef(AT), t0 + 7000);
  assert.ok(distance(r.position('m', t0 + 7000), want) < 0.1);
});

test('re-registering an atlas rewrites the GPU rows drawing from it', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:atlas' });
  set.set([
    icon('a', {
      motion: { kind: 'hold' },
      image: { atlas: 'ships', slot: 'x' },
    }),
  ]);
  const r = rows(part, 'gpu:atlas');
  assert.equal(r.set.imageFar(0), -1, 'not registered yet: not drawn');
  const before = part.version();
  draw.atlas('ships', { x: 'ship-x.png' });
  assert.ok(r.set.imageFar(0) >= 0, 'drawn once it is');
  assert.ok(part.version() > before);
});

test('held rows still turning keep frames coming until their course settles', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 5, 1, 12) });
  const { scene, part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:turning' });
  const now = Date.now();
  set.set([
    icon('a', {
      motion: { kind: 'hold', courseDeg: 90 },
      rotationMode: 'course',
      courseGlide: { fromCourseDeg: 0, t0: now, rateDps: 10 },
    }),
  ]);
  const before = scene.renders;
  part.afterRender();
  assert.equal(scene.renders, before + 1, 'gliding: another frame');
  // A glide long since over: settled, no frames.
  set.set([
    icon('a', {
      motion: { kind: 'hold', courseDeg: 90 },
      rotationMode: 'course',
      courseGlide: { fromCourseDeg: 0, t0: now - 60000, rateDps: 10 },
    }),
  ]);
  const settled = scene.renders;
  part.afterRender();
  assert.equal(scene.renders, settled);
});

test('an icon set refuses, changing nothing, images the shared atlas has no room for', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:atlas-room' });
  set.set([icon('a', { motion: { kind: 'hold' } })]);
  const many = Array.from({ length: MAX_ICON_SLOTS + 16 }, (_, i) =>
    icon(`m${i}`, { image: `room-${i}.png`, motion: { kind: 'hold' } }),
  );
  assert.throws(() => set.upsert(many), /no room for/);
  assert.equal(set.size(), 1);
  assert.equal(rows(part, 'gpu:atlas-room').set.count, 1);
});

test('an axis-turned icon among more images than the atlas holds keeps its set on billboards', () => {
  const { scene, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:optional-room' });
  // The GPU set is only preferred here (one axis-turned icon): its images
  // would overflow the shared atlas, so the set stays billboards, whole.
  const many = Array.from({ length: MAX_ICON_SLOTS + 1 }, (_, i) =>
    icon(`o${i}`, {
      image: `optional-room-${i}.png`,
      ...(i === 0
        ? { rotationMode: 'axis', alignedAxis: { x: 0, y: 0, z: 1 } }
        : {}),
    }),
  );
  assert.doesNotThrow(() => set.set(many));
  assert.ok(scene.added[0] instanceof Cesium.BillboardCollection);
  assert.equal(set.size(), MAX_ICON_SLOTS + 1);
  set.dispose();
});

test('focus fades a billboard icon as it fades a GPU one', () => {
  const { scene, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:focus-billboard' });
  set.set([icon('a', { focus: 0.25, alpha: 0.8 })]);
  const billboards = scene.added[0];
  assert.ok(billboards instanceof Cesium.BillboardCollection);
  assert.ok(Math.abs(billboards.get(0).color.alpha - 0.2) < 1e-6);
  set.upsert([icon('a', { focus: 3 })]);
  assert.equal(billboards.get(0).color.alpha, 1, 'at most no fade');
});

test('an icon set stays on billboards until an item needs the GPU', () => {
  const { scene, part, draw } = drawOver();
  const stays = draw.icons({ id: 'gpu:stays' });
  stays.set([icon('a', { anchor: 'bottom' })]);
  assert.equal(part.sets.get('gpu:stays').gpu, undefined, 'billboards');
  // Every blend moves over: it is turned where the commands are drawn.
  const additive = draw.icons({ id: 'gpu:additive', blend: 'additive' });
  additive.set([icon('a', { motion: { kind: 'hold' } })]);
  assert.ok(part.sets.get('gpu:additive').gpu, 'on the GPU');
  assert.ok(scene.added.length >= 1);
});

test('a write that moves a row as it already moves keeps its segment', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:keep-segment' });
  const item = icon('a', { motion: { kind: 'hold', courseDeg: 40 } });
  set.set([item]);
  const { set: rowsSet } = rows(part, 'gpu:keep-segment');
  rowsSet.dirty.segments.clear();
  rowsSet.dirty.style.clear();
  set.upsert([{ ...item, focus: 0.5, motion: { ...item.motion } }]);
  assert.ok(rowsSet.dirty.segments.empty, 'no segment written');
  assert.ok(!rowsSet.dirty.style.empty, 'its focus is');
  set.upsert([{ ...item, motion: { kind: 'hold', courseDeg: 41 } }]);
  assert.ok(!rowsSet.dirty.segments.empty, 'a new course is');
});

test('rows draw where the shared evaluator puts them, with the course it gives', () => {
  // A fixed time, not the wall clock's: how near a row's drawn place comes
  // to the evaluator's depends on the time it is read at, so a test read at
  // the time it runs passed or failed by when it ran.
  const t0 = Date.UTC(2026, 11, 18, 12, 0, 0);
  const fix = ecef(Cesium.Cartesian3.fromDegrees(-97.04, 32.9, 10_500));
  const to = { x: fix.x + 4000, y: fix.y - 2500, z: fix.z + 1200 };
  const items = [
    icon('hold', {
      motion: { kind: 'hold', courseDeg: 300 },
      courseGlide: { fromCourseDeg: 10, t0, rateDps: 7 },
    }),
    icon('lerp', {
      course: 15,
      motion: {
        kind: 'lerp',
        from: fix,
        to,
        t0: t0 - 3000,
        t1: t0 + 9000,
        courseSlopeDeg: -40,
      },
    }),
    icon('step', {
      motion: { kind: 'lerp', from: fix, to, t0: t0 + 2000, t1: t0 },
    }),
    icon('arc', {
      motion: {
        kind: 'arc',
        fix,
        t0,
        speedMps: 240,
        trackDeg: 355,
        turnRateDps: -3,
        climbMps: 12,
        minDtS: -30,
        maxDtS: 90,
      },
      courseGlide: { fromCourseDeg: 200, t0: t0 + 1000, rateDps: 4 },
    }),
    icon('straight', {
      motion: {
        kind: 'arc',
        fix,
        t0,
        speedMps: 80,
        trackDeg: 45,
        turnRateDps: 0.003,
        minDtS: 0,
        maxDtS: 60,
      },
      courseGlide: { fromCourseDeg: 90, t0, rateDps: 0 },
    }),
    // An exact half turn: either way is a turn; both read the same one.
    icon('half', {
      motion: { kind: 'hold', courseDeg: 0.7 },
      courseGlide: { fromCourseDeg: 180.7, t0, rateDps: 10 },
    }),
  ];
  const { part, draw } = drawOver();
  const set = draw.icons({
    id: 'gpu:shared',
    // Its clock stands at the same fixed time.
    motionClock: { kind: 'scene', at: () => t0 },
  });
  set.set(items);
  const { position, course } = rows(part, 'gpu:shared');
  for (const item of items)
    for (const dt of [
      -40_000, -1000, 0, 1, 1500, 2001, 5000, 30_000, 200_000,
    ]) {
      const t = t0 + dt;
      const drawnAt = position(item.id, t);
      const shared = iconPosition(item, t);
      assert.ok(
        distance(drawnAt, shared) < 0.1,
        `${item.id} at ${dt} ms: ${distance(drawnAt, shared)} m apart`,
      );
      const turn = Math.abs(
        ((course(item.id, t) - iconCourse(item, t) + 540) % 360) - 180,
      );
      assert.ok(turn < 1e-3, `${item.id} at ${dt} ms: ${turn}° apart`);
    }
});

test('a row takes its item’s motion changed in place', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:in-place' });
  const motion = { kind: 'hold', courseDeg: 0 };
  const item = icon('a', { motion, rotationMode: 'course' });
  set.set([item]);
  motion.courseDeg = 90;
  set.upsert([item]);
  const { course } = rows(part, 'gpu:in-place');
  assert.ok(
    Math.abs(course('a', Date.now()) - 90) < 0.01,
    'the written copy is not the item, so the change is seen',
  );
});

test('GPU icons take blobs and keyed canvases into the atlas, an atlas slot of each too', async () => {
  const { iconAtlas } = await import('../../data/iconAtlas.js');
  const { part, draw } = drawOver();
  const blob = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], {
    type: 'image/svg+xml',
  });
  const canvas = { width: 16, height: 16 };
  draw.atlas('gpu:kinds', { blob: { blob }, canvas: { canvas, key: 'sq' } });
  const set = draw.icons({ id: 'gpu:kinds' });
  const moving = { motion: { kind: 'hold' }, size: [20, 20] };
  set.set([
    icon('blob', { image: { blob }, ...moving }),
    icon('canvas', { image: { canvas, key: 'sq' }, ...moving }),
    icon('atlas-blob', {
      image: { atlas: 'gpu:kinds', slot: 'blob' },
      ...moving,
    }),
    icon('atlas-canvas', {
      image: { atlas: 'gpu:kinds', slot: 'canvas' },
      ...moving,
    }),
  ]);
  const { set: rowsOf } = rows(part, 'gpu:kinds');
  const far = (id) => rowsOf.imageFar(rowsOf.row(id));
  assert.ok(far('blob') >= 0 && far('canvas') >= 0);
  assert.notEqual(far('blob'), far('canvas'));
  assert.equal(far('atlas-blob'), far('blob'), 'one slot per blob');
  assert.equal(far('atlas-canvas'), far('canvas'), 'one slot per canvas key');
  assert.ok(iconAtlas.has('\u0000key\u0000sq', 20), 'the canvas by its key');
  assert.throws(
    () => set.upsert([icon('bad', { image: { nope: 1 }, ...moving })]),
    /an image is a URL, SVG, blob, keyed canvas or atlas slot/,
  );
  assert.equal(set.size(), 4, 'refused, changing nothing');
  set.dispose();
});

test('an SVG takes the atlas at its own size, other images at the item’s', async () => {
  const { iconAtlas } = await import('../../data/iconAtlas.js');
  const { svgRasterPx } = await import('./gpuIcons.js');
  const svg = (w, h, extra = '') =>
    `<svg xmlns="http://www.w3.org/2000/svg" ${extra} width="${w}" height="${h}" viewBox="0 0 10 10"><rect stroke-width="9"/></svg>`;
  const b64 = (text) => 'data:image/svg+xml;base64,' + btoa(text);
  const enc = (text) =>
    'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
  assert.equal(svgRasterPx(b64(svg(192, 192, 'stroke-width="3"'))), 192);
  assert.equal(
    svgRasterPx(
      enc(
        `<!-- <svg width="4096" height="4096"> -->${svg(32, 32, 'data-x="a>b"')}`,
      ),
    ),
    32,
    'the root, past comments and quoted >',
  );
  assert.equal(svgRasterPx(enc(svg(1024, 1024))), 256, 'at most 256 px');
  assert.equal(svgRasterPx(enc(svg('48px', 30))), 48, 'px, the larger side');
  assert.equal(svgRasterPx(enc(svg('50%', 30))), null, 'not pixels');
  assert.equal(
    svgRasterPx(enc('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    null,
    'no size',
  );
  assert.equal(svgRasterPx('ship.png'), null);
  assert.equal(svgRasterPx('data:image/svg+xml;base64,@@@'), null);

  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:raster' });
  const far = b64(svg(64, 64));
  const near = b64(svg(192, 192));
  set.set([
    icon('a', {
      image: far,
      size: [20, 20],
      imageLod: { near, switchPx: 30 },
      motion: { kind: 'hold' },
    }),
    icon('b', {
      image: 'gpu-raster.png',
      size: [24, 18],
      motion: { kind: 'hold' },
    }),
    icon('c', {
      image: { svg: svg(40, 40) },
      size: [20, 20],
      motion: { kind: 'hold' },
    }),
  ]);
  const { set: rowsOf } = rows(part, 'gpu:raster');
  const a = rowsOf.row('a');
  assert.ok(iconAtlas.has(far, 64) && iconAtlas.has(near, 192));
  assert.equal(rowsOf.imageFar(a), iconAtlas.slot(far, 64), 'far at 64 px');
  assert.equal(rowsOf.imageNear(a), iconAtlas.slot(near, 192), 'near at 192');
  assert.equal(rowsOf.width(a), 20, 'drawn at its size');
  assert.equal(
    rowsOf.imageFar(rowsOf.row('b')),
    iconAtlas.slot('gpu-raster.png', 24),
    'a URL at the item’s larger side',
  );
  assert.ok(
    iconAtlas.has(
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg(40, 40))}`,
      40,
    ),
    'an svg ref at its own',
  );
});

test('an image switch in CSS pixels stands for the aircraft layers’ 76 device pixels', async () => {
  const { nearImageSwitchPx } = await import('../../data/iconAtlas.js');
  assert.equal(nearImageSwitchPx(2), 38);
  const display = globalThis.devicePixelRatio;
  globalThis.devicePixelRatio = 2;
  try {
    assert.equal(
      nearImageSwitchPx(),
      76,
      'the scene’s ratio, not the display’s',
    );
  } finally {
    globalThis.devicePixelRatio = display;
  }
  assert.equal(nearImageSwitchPx(0), 76, 'no ratio: 1');
  assert.equal(nearImageSwitchPx(NaN), 76);
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:switch-px' });
  set.set([
    icon('a', {
      motion: { kind: 'hold' },
      imageLod: { near: 'near.png', switchPx: nearImageSwitchPx(2) },
    }),
  ]);
  const { set: rowsOf } = rows(part, 'gpu:switch-px');
  // Stored as given: the shader (not run here) switches past it in CSS
  // pixels, the drawn width over the scene's pixel ratio.
  assert.equal(rowsOf.imageSwitch(rowsOf.row('a')), 38);
});

test('the atlas holds more than 64 images, every one addressed on WebGL 2', async () => {
  const { addressableIconSlots, MIN_ICON_SLOTS } =
    await import('../../data/iconAtlas.js');
  assert.ok(MAX_ICON_SLOTS > 64);
  assert.equal(addressableIconSlots(256), MAX_ICON_SLOTS, 'WebGL 2’s least');
  assert.equal(addressableIconSlots(4096), MAX_ICON_SLOTS);
  assert.equal(addressableIconSlots(128), MIN_ICON_SLOTS, 'WebGL 1’s least');
  assert.equal(addressableIconSlots(200), 120);
  const { contextIconSlots } = await import('./iconSetPrimitive.js');
  const limits = Cesium.ContextLimits;
  const vectors = limits._maximumVertexUniformVectors;
  try {
    limits._maximumVertexUniformVectors = 4095;
    assert.equal(contextIconSlots({}), MAX_ICON_SLOTS);
    limits._maximumVertexUniformVectors = 128;
    assert.equal(contextIconSlots({}), MIN_ICON_SLOTS);
  } finally {
    limits._maximumVertexUniformVectors = vectors;
  }
  assert.equal(contextIconSlots(undefined), MAX_ICON_SLOTS, 'no context');
  // A scene whose context addresses fewer refuses past them, as before.
  const small = drawOver();
  // (No context created here: ContextLimits leave the least.)
  small.scene.context = {};
  const tight = small.draw.icons({ id: 'gpu:tight-context' });
  assert.throws(
    () =>
      tight.set(
        Array.from({ length: MIN_ICON_SLOTS + 1 }, (_, i) =>
          icon(`t${i}`, { image: `tight-${i}.png`, motion: { kind: 'hold' } }),
        ),
      ),
    /no room for .* \(at most 64 in all\)/,
  );
  assert.equal(addressableIconSlots(0), MIN_ICON_SLOTS, 'no context yet');
  assert.equal(addressableIconSlots(NaN), MIN_ICON_SLOTS);
  // A set of more images than 64 is drawn, not refused.
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:many-images' });
  const items = Array.from({ length: 70 }, (_, i) =>
    icon(`i${i}`, { image: `many-${i}.png`, motion: { kind: 'hold' } }),
  );
  set.set(items);
  const { set: rowsOf } = rows(part, 'gpu:many-images');
  assert.equal(rowsOf.count, 70);
  const slots = new Set(
    items.map((item) => rowsOf.imageFar(rowsOf.row(item.id))),
  );
  assert.equal(slots.size, 70, 'each its own slot');
});

test('a GPU icon set asks the frame port for its atlas frames, under its own reason', async () => {
  const { iconAtlas } = await import('../../data/iconAtlas.js');
  const onChange = iconAtlas.onChange;
  const heard = [];
  iconAtlas.onChange = (listener) => (heard.push(listener), () => {});
  try {
    const reasons = [];
    const { scene, draw } = drawOver({
      requestRender: (reason) => reasons.push(reason),
    });
    const set = draw.icons({ id: 'gpu:reason' });
    set.set([icon('a', { motion: { kind: 'hold' } })]);
    assert.equal(heard.length, 1, 'its host listens for packed images');
    const before = scene.renders;
    heard[0]();
    assert.deepEqual(reasons, ['icons:gpu:reason']);
    assert.equal(scene.renders, before, 'through the frame port only');
    set.dispose();

    // With no frame port, the scene's own request, as before.
    const bare = drawOver();
    const bareSet = bare.draw.icons({ id: 'gpu:bare' });
    bareSet.set([icon('a', { motion: { kind: 'hold' } })]);
    assert.equal(heard.length, 2);
    const was = bare.scene.renders;
    heard[1]();
    assert.equal(bare.scene.renders, was + 1);
    bareSet.dispose();
  } finally {
    iconAtlas.onChange = onChange;
  }
});

test('a live motion clock reads the date the draw port is given', () => {
  const t0 = Date.UTC(2031, 0, 2, 3, 4, 5);
  let date = t0 + 4000;
  const { part, draw } = drawOver({ date: () => date });
  const set = draw.icons({
    id: 'gpu:dated',
    motionClock: { kind: 'live', delayMs: 1000 },
  });
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.2, 51.95, 2));
  const item = icon('a', {
    motion: { kind: 'lerp', from: ecef(AT), to, t0, t1: t0 + 10_000 },
  });
  set.set([item]);
  const at = (ms) => iconPosition(item, ms);
  assert.ok(
    distance(part.drawnPosition({ set: 'gpu:dated', id: 'a' }), at(t0 + 3000)) <
      0.1,
  );
  date = t0 + 8000;
  assert.ok(
    distance(part.drawnPosition({ set: 'gpu:dated', id: 'a' }), at(t0 + 7000)) <
      0.1,
  );
});

/** An item drawn from the aircraft view sheet's subject at `first`. */
const viewIcon = (id, first = AIRCRAFT_VIEWS.subjects.widebody, extra = {}) =>
  icon(id, {
    image: { views: AIRCRAFT_VIEWS.id, first },
    rotationMode: 'course',
    course: 30,
    ...extra,
  });

test('a view takes its set onto the GPU, its row flagged and drawing its subject’s first cell once the sheet is registered', () => {
  const { scene, part, draw } = drawOver();
  draw.views(AIRCRAFT_VIEWS.id, AIRCRAFT_VIEWS.sheet);
  const set = draw.icons({ id: 'gpu:views' });
  set.set([viewIcon('a')]);
  assert.ok(scene.added[0] instanceof IconSetPrimitive, 'a GPU icon set');
  const { set: s } = rows(part, 'gpu:views');
  const a = s.row('a');
  assert.equal(s.flags(a) & ICON_VIEWS, ICON_VIEWS);
  assert.equal(s.flags(a) & ICON_ROTATES, ICON_ROTATES, 'along its course');
  const host = part.sets.get('gpu:views').host;
  assert.equal(s.imageFar(a), AIRCRAFT_VIEWS.subjects.widebody);
  assert.equal(s.imageNear(a), -1, 'no fallback given');
  assert.equal(s.imageSwitch(a), 0, 'one image at any size');
  const sheet = host._views(0);
  assert.equal(sheet.image, AIRCRAFT_VIEWS.sheet.image);
  assert.deepEqual(
    sheet.layout.firsts,
    viewLayout(AIRCRAFT_VIEWS.sheet).firsts,
  );
  assert.equal(sheet.layout.frames, AIRCRAFT_VIEWS.frames);
  // Registered again: a new sheet the host reads afresh.
  draw.views(AIRCRAFT_VIEWS.id, AIRCRAFT_VIEWS.sheet);
  assert.notEqual(host._views(0), sheet);
  // A row added once it is registered draws at once.
  const rotorFrame2 =
    AIRCRAFT_VIEWS.subjects.helicopter + 2 * AIRCRAFT_VIEWS.frames;
  set.upsert([viewIcon('b', rotorFrame2)]);
  assert.equal(s.imageFar(s.row('b')), rotorFrame2);
  set.dispose();
});

test('a row switching between a view and a flat image changes its flag and its image', () => {
  const { part, draw } = drawOver();
  draw.views(AIRCRAFT_VIEWS.id, AIRCRAFT_VIEWS.sheet);
  const set = draw.icons({ id: 'gpu:view-flat' });
  set.set([viewIcon('a')]);
  const { set: s } = rows(part, 'gpu:view-flat');
  const a = s.row('a');
  assert.equal(s.flags(a) & ICON_VIEWS, ICON_VIEWS);
  set.upsert([
    icon('a', {
      rotationMode: 'course',
      course: 30,
      imageLod: { near: 'ship-large.png', switchPx: 60 },
    }),
  ]);
  assert.equal(s.row('a'), a, 'the same row');
  assert.equal(s.flags(a) & ICON_VIEWS, 0, 'flat');
  assert.ok(s.imageFar(a) >= 0, 'an atlas slot');
  assert.notEqual(s.imageNear(a), s.imageFar(a));
  assert.equal(s.imageSwitch(a), 60);
  set.upsert([viewIcon('a', AIRCRAFT_VIEWS.subjects.glider)]);
  assert.equal(s.flags(a) & ICON_VIEWS, ICON_VIEWS, 'a view again');
  assert.equal(s.imageFar(a), AIRCRAFT_VIEWS.subjects.glider);
  assert.equal(s.imageNear(a), -1, 'no fallback given');
  assert.equal(s.imageSwitch(a), 0);
  set.dispose();
});

test('a view’s fallback is the atlas image its row draws until the sheet is', () => {
  const { part, draw } = drawOver();
  draw.views(AIRCRAFT_VIEWS.id, AIRCRAFT_VIEWS.sheet);
  const set = draw.icons({ id: 'gpu:view-fallback' });
  const view = (first) => ({
    views: AIRCRAFT_VIEWS.id,
    first,
    fallback: 'glyph.png',
  });
  set.set([{ ...viewIcon('a'), image: view(AIRCRAFT_VIEWS.subjects.light) }]);
  const { set: s } = rows(part, 'gpu:view-fallback');
  const a = s.row('a');
  assert.equal(s.flags(a) & ICON_VIEWS, ICON_VIEWS);
  const slot = s.imageNear(a);
  assert.ok(slot >= 0, 'the fallback has an atlas slot');
  assert.equal(s.imageSwitch(a), 0);
  assert.equal(s.imageFar(a), AIRCRAFT_VIEWS.subjects.light);
  assert.equal(s.imageNear(a), slot, 'kept for a sheet that fails to load');
  // A view cannot be what a view falls back to.
  assert.throws(
    () =>
      set.upsert([
        {
          ...viewIcon('b'),
          image: {
            views: AIRCRAFT_VIEWS.id,
            first: 0,
            fallback: {
              views: AIRCRAFT_VIEWS.id,
              first: AIRCRAFT_VIEWS.subjects.widebody,
            },
          },
        },
      ]),
    /views as fallbacks/,
  );
  assert.equal(s.row('b'), -1, 'refused, changing nothing');
  set.dispose();
});

test('a GPU icon set refuses, changing nothing, views it cannot draw', () => {
  const { part, draw } = drawOver();
  draw.views(AIRCRAFT_VIEWS.id, AIRCRAFT_VIEWS.sheet);
  draw.views('other-views', AIRCRAFT_VIEWS.sheet);
  const set = draw.icons({ id: 'gpu:view-refuse' });
  set.set([viewIcon('a')]);
  const refused = [
    [viewIcon('b', 1.5), /first cell is a whole number/],
    [viewIcon('b', -1), /first cell is a whole number/],
    [
      viewIcon('b', String(AIRCRAFT_VIEWS.frames)),
      /first cell is a whole number/,
    ],
    // The last block that fits ends at the sheet's last cell; one cell on
    // runs past.
    [
      viewIcon(
        'b',
        AIRCRAFT_VIEWS.sheet.columns * AIRCRAFT_VIEWS.sheet.rows -
          AIRCRAFT_VIEWS.frames +
          1,
      ),
      /run past its sheet/,
    ],
    [viewIcon('b', 0, { rotationMode: 'screen' }), /views but along a course/],
    [viewIcon('b', 0, { rotationMode: undefined }), /views but along a course/],
    [
      viewIcon('b', 0, { imageLod: { near: 'ship.png', switchPx: 30 } }),
      /imageLod for a view/,
    ],
    [
      icon('b', {
        motion: { kind: 'hold' },
        imageLod: {
          near: { views: AIRCRAFT_VIEWS.id, first: 0 },
          switchPx: 30,
        },
      }),
      /views as near images/,
    ],
  ];
  for (const [item, pattern] of refused)
    assert.throws(() => set.upsert([item]), pattern, JSON.stringify(item));
  // A second sheet is taken; a third in the same write is not.
  draw.views('third-views', AIRCRAFT_VIEWS.sheet);
  assert.throws(
    () =>
      set.upsert([
        icon('b', {
          image: { views: 'other-views', first: 0 },
          rotationMode: 'course',
        }),
        icon('c', {
          image: { views: 'third-views', first: 0 },
          rotationMode: 'course',
        }),
      ]),
    /views from more than 2 sheets/,
  );
  assert.equal(set.size(), 1);
  assert.equal(rows(part, 'gpu:view-refuse').set.count, 1);

  // Two sheets in one write to a fresh set.
  const fresh = draw.icons({ id: 'gpu:view-two' });
  assert.throws(
    () =>
      fresh.set([viewIcon('a', 0, { image: { views: 'missing', first: 0 } })]),
    /call views\(\) first/,
  );
  assert.throws(
    () => fresh.set([viewIcon('a', 0, { rotationMode: 'screen' })]),
    /views but along a course/,
  );
  assert.equal(fresh.size(), 0);
  assert.throws(
    () =>
      fresh.set([
        viewIcon('a'),
        icon('b', {
          image: { views: 'other-views', first: 0 },
          rotationMode: 'course',
        }),
        icon('c', {
          image: { views: 'third-views', first: 0 },
          rotationMode: 'course',
        }),
      ]),
    /views from more than 2 sheets/,
  );
  assert.equal(fresh.size(), 0);
});

test('a set draws from two sheets, each row on its own, and a third is refused', () => {
  const { part, draw } = drawOver();
  draw.views(AIRCRAFT_VIEWS.id, AIRCRAFT_VIEWS.sheet);
  const colourSheet = {
    image: '/sprites/two-sheets-colour.webp',
    cellPx: 16,
    columns: 4,
    rows: 2,
    ringStepDeg: 60,
    rings: [1, 2, 1],
    fill: 0.9,
    colour: true,
  };
  draw.views('own-views', colourSheet);
  draw.views('third-views', AIRCRAFT_VIEWS.sheet);
  const set = draw.icons({ id: 'gpu:two-sheets' });
  set.set([
    viewIcon('a'),
    icon('b', {
      image: {
        views: 'own-views',
        first: 4,
        fallback: 'own.png',
        upright: true,
      },
      rotationMode: 'course',
    }),
  ]);
  const { set: s } = rows(part, 'gpu:two-sheets');
  const host = part.sets.get('gpu:two-sheets').host;
  const a = s.row('a');
  const b = s.row('b');
  assert.equal(s.flags(a) & ICON_VIEWS_SECOND, 0, 'the first sheet');
  assert.equal(s.flags(a) & ICON_UPRIGHT_FALLBACK, 0);
  assert.equal(s.flags(b) & ICON_VIEWS, ICON_VIEWS);
  assert.equal(s.flags(b) & ICON_VIEWS_SECOND, ICON_VIEWS_SECOND, 'the second');
  assert.equal(s.flags(b) & ICON_UPRIGHT_FALLBACK, ICON_UPRIGHT_FALLBACK);
  assert.equal(s.imageFar(b), 4);
  assert.equal(host._views(0).image, AIRCRAFT_VIEWS.sheet.image);
  assert.equal(host._views(1).image, colourSheet.image);
  assert.equal(host._views(1).colour, true);
  assert.equal(host._views(2), null);
  assert.equal(host.viewsState(1), 'loading');
  // Each sheet loads on its own: in Node neither can, and both fail.
  host._syncViews({});
  assert.equal(host.viewsState(0), 'failed');
  assert.equal(host.viewsState(1), 'failed');
  assert.equal(host._viewsColour.y, 1, 'the second sheet is in colour');
  assert.equal(host._viewsColour.x, 0);
  assert.throws(
    () =>
      set.upsert([
        icon('c', {
          image: { views: 'third-views', first: 0 },
          rotationMode: 'course',
        }),
      ]),
    /views from more than 2 sheets/,
  );
  assert.equal(set.size(), 2);
  set.dispose();
});

test('without viewSheets the draw port has no views(), and refuses a view', () => {
  const { part, draw } = drawOver({
    capabilities: new Set(['motionSegments', 'columns']),
  });
  assert.equal('views' in draw, false);
  const set = draw.icons({ id: 'gpu:no-views' });
  set.set([icon('a', { motion: { kind: 'hold' } })]);
  assert.throws(() => set.upsert([viewIcon('b')]), /no view sheets/);
  assert.equal(set.size(), 1);
  assert.equal(rows(part, 'gpu:no-views').set.count, 1);
  // A set of billboards refuses one too: it cannot take it onto the GPU.
  const billboards = draw.icons({ id: 'gpu:no-views-billboards' });
  assert.throws(() => billboards.set([viewIcon('a')]), /no view sheets/);
  assert.equal(billboards.size(), 0);
});

test('a view sheet is checked when it is registered', () => {
  const { draw } = drawOver();
  assert.throws(
    () => draw.views('bad', { ...AIRCRAFT_VIEWS.sheet, rings: [2, 3] }),
    TypeError,
  );
  assert.throws(
    () => draw.views('bad', { ...AIRCRAFT_VIEWS.sheet, image: '' }),
    TypeError,
  );
});

test('view rows load with their sheet: loading until it is ready, failed when it cannot load', () => {
  const { part, draw } = drawOver();
  draw.views(AIRCRAFT_VIEWS.id, AIRCRAFT_VIEWS.sheet);
  const set = draw.icons({ id: 'gpu:view-load' });
  set.set([viewIcon('a')]);
  const record = part.sets.get('gpu:view-load');
  assert.equal(record.host.viewsState(), 'loading', 'registered, not drawn');
  assert.equal(record.gpu.imageState(), 'loading');
  // Node has no createImageBitmap: the sheet's texture cannot load on this context.
  record.host._syncViews({});
  assert.equal(record.host.viewsState(), 'failed');
  assert.equal(record.gpu.imageState(), 'failed');
  // A hidden view row waits on nothing.
  set.upsert([viewIcon('a', undefined, { show: false })]);
  assert.equal(record.gpu.imageState(), 'settled');
  set.dispose();
});

test('view sheets and iconTrueSize are offered on WebGL 2, not on WebGL 1', () => {
  // A row that draws views or true-size sprites is on the GPU, where WebGL 1
  // has no extras: a layer whose icons carry a display range would lose them.
  const webgl2 = gpuIconCapabilities({ context: { webgl2: true } });
  assert.ok(webgl2.includes('viewSheets'));
  assert.ok(webgl2.includes('iconTrueSize'));
  assert.ok(gpuIconCapabilities().includes('viewSheets'), 'no scene: a test');
  assert.ok(gpuIconCapabilities().includes('iconTrueSize'), 'no scene: a test');
  const webgl1 = gpuIconCapabilities({ context: { webgl2: false } });
  assert.equal(webgl1.includes('viewSheets'), false);
  assert.equal(webgl1.includes('iconTrueSize'), false);
  assert.deepEqual(webgl1, [
    'columns',
    'motionSegments',
    'courseGlide',
    'iconMoves',
  ]);
});

test('trueSizeM, dissolve, tintToModel and alignGroundPlane write to style4 and lift the set onto the GPU', () => {
  const { scene, part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:true-size' });
  const startedAtMs = Date.now() - 50;
  set.set([
    icon('plane', {
      trueSizeM: 41.05,
      tintToModel: true,
      dissolve: { startedAtMs, durationMs: 180, direction: 'out' },
    }),
    icon('ship', {
      trueSizeM: 334.9,
      alignGroundPlane: true,
      dissolve: { startedAtMs, durationMs: 200, direction: 'in' },
    }),
  ]);
  assert.ok(scene.added[0] instanceof IconSetPrimitive, 'lifted onto GPU');
  const { set: s } = rows(part, 'gpu:true-size');
  const plane = s.row('plane');
  assert.ok(Math.abs(s.trueSize(plane) - 41.05) < 1e-4);
  assert.equal(s.trueSizeFlags(plane), ICON_TINT_TO_MODEL);
  assert.ok(Math.abs(s.dissolveRate(plane) + 1 / 0.18) < 1e-3);
  const ship = s.row('ship');
  assert.ok(Math.abs(s.trueSize(ship) - 334.9) < 1e-3);
  assert.equal(s.trueSizeFlags(ship), ICON_GROUND_PLANE);
  assert.ok(Math.abs(s.dissolveRate(ship) - 1 / 0.2) < 1e-3);

  // Clearing dissolve resets rate to 0; dropping flags clears them.
  set.upsert([icon('plane', { trueSizeM: 41.05 })]);
  assert.equal(s.dissolveT0(plane), 0);
  assert.equal(s.dissolveRate(plane), 0);
  assert.equal(s.trueSizeFlags(plane), 0);
  set.dispose();
});

test('a write that only moves, shows or focuses a row writes nothing of its look', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:moves', motionClock: { kind: 'scene' } });
  const look = { rotationMode: 'course', color: [0.2, 0.4, 0.6, 1] };
  set.set([icon('a', { ...look, motion: { kind: 'hold', courseDeg: 10 } })]);
  const { set: rowsOf, course, position } = rows(part, 'gpu:moves');
  const looks = [];
  for (const name of ['setImage', 'setSize', 'setColor', 'setOffset'])
    rowsOf[name] = new Proxy(rowsOf[name], {
      apply: (fn, self, args) => (looks.push(name), fn.apply(self, args)),
    });
  // A fresh item, its look's arrays fresh too, as a layer builds each time.
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.2, 51.95, 2));
  set.upsert([
    icon('a', {
      ...look,
      color: [...look.color],
      pos: to,
      show: false,
      focus: 0.5,
      motion: { kind: 'hold', courseDeg: 80 },
    }),
  ]);
  assert.deepEqual(looks, [], 'its look is as written');
  const row = rowsOf.row('a');
  assert.ok(distance(position('a', Date.now()), to) < 0.01, 'moved');
  assert.ok(Math.abs(course('a', Date.now()) - 80) < 0.01, 'turned');
  assert.equal(rowsOf.shown(row), false, 'hidden');
  // A look changed is written.
  set.upsert([icon('a', { ...look, color: [1, 0, 0, 1], pos: to })]);
  assert.ok(looks.includes('setColor'), 'a new tint is written');
  assert.equal(rowsOf.shown(row), true);
});

test('a row takes its item’s look changed in place', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:look-in-place' });
  const item = icon('a', {
    motion: { kind: 'hold', courseDeg: 0 },
    pixelOffset: { x: 0, y: 0 },
  });
  set.set([item]);
  const { set: rowsOf } = rows(part, 'gpu:look-in-place');
  const offsets = [];
  rowsOf.setOffset = new Proxy(rowsOf.setOffset, {
    apply: (fn, self, args) => (
      offsets.push(args.slice(1)),
      fn.apply(self, args)
    ),
  });
  item.pixelOffset.y = 6;
  set.upsert([item]);
  assert.deepEqual(offsets, [[0, 6]], 'the written look is a copy');
});

test('a row whose look is as written is still refused what it adds that the set cannot draw', () => {
  const { draw } = drawOver();
  const set = draw.icons({ id: 'gpu:still-checked' });
  const item = icon('a', {
    motion: { kind: 'hold', courseDeg: 0 },
    pixelOffset: { x: 1, y: 2 },
  });
  set.set([item]);
  assert.throws(
    () => set.upsert([{ ...item, offsetScalesByDistance: true }]),
    /pixel offsets scaled by distance/,
  );
});

test('a typed-array look changed in place is written', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:typed-in-place' });
  const color = new Float32Array([1, 1, 1, 1]);
  const item = icon('a', { motion: { kind: 'hold', courseDeg: 0 }, color });
  set.set([item]);
  const { set: rowsOf } = rows(part, 'gpu:typed-in-place');
  const tints = [];
  rowsOf.setColor = new Proxy(rowsOf.setColor, {
    apply: (fn, self, args) => (tints.push(args[1]), fn.apply(self, args)),
  });
  color[1] = 0;
  set.upsert([item]);
  assert.equal(tints.length, 1, 'the written look is a copy');
  set.upsert([{ ...item, color: new Float32Array(color) }]);
  assert.equal(tints.length, 1, 'the same values are the same look');
});

test('a look found as written by a refused write is compared again when next written', () => {
  const { part, draw } = drawOver();
  const set = draw.icons({ id: 'gpu:refused-then-changed' });
  const item = icon('a', {
    motion: { kind: 'hold', courseDeg: 0 },
    pixelOffset: { x: 0, y: 0 },
  });
  set.set([item]);
  const { set: rowsOf } = rows(part, 'gpu:refused-then-changed');
  const offsets = [];
  rowsOf.setOffset = new Proxy(rowsOf.setOffset, {
    apply: (fn, self, args) => (
      offsets.push(args.slice(1)),
      fn.apply(self, args)
    ),
  });
  // Its look is as written, but the write is refused for another item.
  assert.throws(() =>
    set.upsert([
      item,
      icon('b', {
        motion: { kind: 'hold', courseDeg: 0 },
        pixelOffset: { x: 1, y: 2 },
        offsetScalesByDistance: true,
      }),
    ]),
  );
  assert.deepEqual(offsets, [], 'nothing written');
  item.pixelOffset.y = 6;
  set.upsert([item]);
  assert.deepEqual(offsets, [[0, 6]], 'the look changed since is written');
});

test("a segment's times are Cesium's own for its whole ms, with fromDate asked once a UTC day the writes cross", () => {
  const { scene, part, draw } = drawOver();
  // The scene's time a fixed noon: the set's epoch, nothing from the wall
  // clock.
  scene.frameState = { ...scene.frameState, time: julian(BASE_NOON) };
  const set = draw.icons({ id: 'gpu:times', motionClock: { kind: 'scene' } });
  const fix = ecef(Cesium.Cartesian3.fromDegrees(4.1, 51.95, 12000));
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.3, 51.95, 12000));
  // A fixed noon epoch: nothing hangs on the wall clock. Either side of it,
  // whole and part ms, and across the day's end twelve hours on.
  const base = BASE_NOON;
  const dayEnd = Date.UTC(2026, 0, 2);
  const starts = [0, 1, -1, 999.6, -1234.5, 60_000, -600_000.25];
  for (const dt of [-1.5, -1, 0, 1]) starts.push(dayEnd + dt - base);
  const lerp = (dt) => ({
    kind: 'lerp',
    from: fix,
    to,
    t0: base + dt,
    t1: base + dt + 4000,
    course0Deg: 0,
  });
  set.set(
    starts.map((dt, i) => ({ ...icon(`r${i}`), pos: fix, motion: lerp(dt) })),
  );
  const { set: rowsSet } = rows(part, 'gpu:times');
  assert.equal(rowsSet.seconds(julian(base)), 0, 'its epoch the fixed noon');
  const fromDate = Cesium.JulianDate.fromDate;
  let called = 0;
  Cesium.JulianDate.fromDate = (...args) => {
    called++;
    return fromDate(...args);
  };
  try {
    set.set(
      starts.map((dt, i) => ({ ...icon(`r${i}`), pos: fix, motion: lerp(dt) })),
    );
  } finally {
    Cesium.JulianDate.fromDate = fromDate;
  }
  // Each segment's two ends, in the order written: fromDate once per day
  // the writes come to, none for a time in the day before it.
  const days = starts.flatMap((dt) =>
    [base + dt, base + dt + 4000].map((ms) =>
      Math.floor(Math.trunc(ms) / 86_400_000),
    ),
  );
  const dayChanges = days.filter(
    (day, k) => k === 0 || day !== days[k - 1],
  ).length;
  assert.ok(
    called <= dayChanges,
    `fromDate at most once per day the writes come to: ${called} of ${dayChanges}`,
  );
  // Every row as Cesium's own times would write it: its start and span.
  const want = new Float32Array(SEGMENT_STRIDE);
  starts.forEach((dt, i) => {
    const tau = (ms) => rowsSet.seconds(julian(Math.trunc(ms)));
    const t0 = tau(base + dt);
    writeLerpSegment(want, 0, {
      from: fix,
      to,
      t0,
      t1: Math.max(tau(base + dt + 4000), t0 + LERP_STEP_MS / 1000),
      course0Deg: 0,
      courseSlopeDeg: 0,
    });
    const at = rowsSet.row(`r${i}`) * SEGMENT_STRIDE;
    const got = rowsSet.segments.subarray(at, at + SEGMENT_STRIDE);
    for (let k = 0; k < SEGMENT_STRIDE; k++)
      assert.ok(
        Math.abs(got[k] - want[k]) <= 1e-6 * Math.max(1, Math.abs(want[k])),
        `r${i} (${dt} ms), float ${k}: ${got[k]} vs ${want[k]}`,
      );
  });
});

test("a moved icon keeps its own copy of the item's motion and glide, whatever kind of point it was given, through its caller's later writes", () => {
  const { scene, part, draw } = drawOver();
  // The scene's time a fixed noon: the set's epoch, nothing from the wall
  // clock.
  scene.frameState = { ...scene.frameState, time: julian(BASE_NOON) };
  const set = draw.icons({ id: 'gpu:copies', motionClock: { kind: 'scene' } });
  const base = BASE_NOON;
  class Vec3 {
    constructor(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
    }
  }
  const at = (lon, lat = 51.95, height = 12000) =>
    Cesium.Cartesian3.fromDegrees(lon, lat, height);
  // Points as layers hand them: plain, a class of their own, Cesium's.
  const kinds = {
    plain: (c) => ecef(c),
    vec3: (c) => new Vec3(c.x, c.y, c.z),
    cesium: (c) => Cesium.Cartesian3.clone(c),
  };
  const ids = Object.keys(kinds);
  const itemOf = (
    kind,
    lonFrom,
    lonTo,
    t0,
    rateDps,
    lat,
    height,
    startDeg = 10,
  ) => {
    const make = kinds[kind];
    return {
      ...icon(kind),
      pos: make(at(lonFrom, lat, height)),
      motion: {
        kind: 'lerp',
        from: make(at(lonFrom, lat, height)),
        to: make(at(lonTo, lat, height)),
        t0,
        t1: t0 + 10_000,
      },
      courseGlide: { fromCourseDeg: startDeg, t0, rateDps },
    };
  };
  set.set(
    ids.map((id) => ({
      ...icon(id),
      pos: ecef(at(4)),
      motion: { kind: 'hold', courseDeg: 0 },
    })),
  );
  const { set: rowsSet, position, course } = rows(part, 'gpu:copies');
  assert.equal(rowsSet.seconds(julian(base)), 0, 'its epoch the fixed noon');
  // A first move, then a second of other values: the row's own objects take
  // the second's.
  const first = ids.map((id) => itemOf(id, 4.1, 4.3, base, 3));
  set.moveIcons(first.length, (k) => first[k]);
  // Another latitude and height: every coordinate differs.
  const second = ids.map((id) =>
    itemOf(id, 4.2, 4.5, base + 2000, 5, 52.1, 13000, 30),
  );
  set.moveIcons(second.length, (k) => second[k]);
  const t = base + 6000;
  // The second glide turns from 30° at 5°/s from base + 2 s: half a second
  // into it.
  const turning = base + 2500;
  const drawn = ids.map((id) => [position(id, t), course(id, turning)]);
  // Still turning then: the second move's glide decides it.
  const wantCourse = motionCourse(second[0].motion, undefined, turning, {
    fromCourseDeg: 30,
    t0: base + 2000,
    rateDps: 5,
  });
  for (const id of ids)
    assert.ok(
      Math.abs(course(id, turning) - wantCourse) < 1e-3,
      `${id} turning as the second glide says: ${course(id, turning)} vs ${wantCourse}`,
    );
  // The caller writes its objects again in place; a rebase then writes every
  // row again from the row's own copies.
  for (const item of second) {
    item.pos.x += 1000;
    item.motion.from.x += 1000;
    item.motion.to.y += 1000;
    item.motion.t0 += 1000;
    item.courseGlide.rateDps = 99;
    item.courseGlide.fromCourseDeg = 200;
  }
  assert.equal(rowsSet.rebase(julian(base + 3_600_000)), true);
  ids.forEach((id, k) => {
    const want = motionPosition(
      {
        kind: 'lerp',
        from: ecef(at(4.2, 52.1, 13000)),
        to: ecef(at(4.5, 52.1, 13000)),
        t0: base + 2000,
        t1: base + 12_000,
      },
      ecef(at(4.2, 52.1, 13000)),
      t,
    );
    assert.ok(
      distance(position(id, t), want) < 0.1,
      `${id}: drawn where the second move has it`,
    );
    assert.ok(
      distance(position(id, t), drawn[k][0]) < 1e-3,
      `${id}: its position kept`,
    );
    assert.ok(
      Math.abs(course(id, turning) - drawn[k][1]) < 1e-6,
      `${id}: its glide kept`,
    );
  });
});

test('radialBoundsPaddingPx and orbital auto-expansion track O(1) max orbital radius across lerp, hold, moveIcons and reset on clear or full rewrite', () => {
  const { part, draw } = drawOver();
  const orbital = draw.icons({
    id: 'gpu:satellites-moving',
    motionClock: { kind: 'scene' },
    radialBoundsPaddingPx: 20,
  });
  const implicitOrbital = draw.icons({
    id: 'gpu:satellites-implicit',
    motionClock: { kind: 'scene' },
  });
  const surface = draw.icons({
    id: 'gpu:surface-moving',
    motionClock: { kind: 'scene' },
  });

  const t0 = BASE_NOON;
  const ground = { x: 6_378_137, y: 0, z: 0 };
  const leo = { x: 7_000_000, y: 0, z: 0 };
  const geo = { x: -42_164_000, y: 0, z: 0 };
  const heo = { x: 0, y: 90_000_000, z: 0 };

  orbital.set([
    icon('sat-geo', {
      pos: leo,
      motion: { kind: 'lerp', from: leo, to: geo, t0, t1: t0 + 2000 },
    }),
  ]);
  implicitOrbital.set([
    icon('sat-implicit-geo', {
      pos: geo,
      motion: { kind: 'hold' },
    }),
  ]);
  surface.set([
    icon('surf-flight', {
      pos: ground,
      motion: { kind: 'hold' },
    }),
  ]);

  const orbitalHost = part.sets.get('gpu:satellites-moving').host;
  const implicitHost = part.sets.get('gpu:satellites-implicit').host;
  const surfaceHost = part.sets.get('gpu:surface-moving').host;

  const camDist = 173_800_000 + 6_378_137;
  const eye = new Cesium.Cartesian3(camDist, 0, 0);
  const frame = {
    camera: {
      positionWC: eye,
      getPixelSize(sphere, width, height) {
        const dist = Math.max(
          1,
          Cesium.Cartesian3.distance(eye, sphere.center) - sphere.radius,
        );
        return (2 * dist * Math.tan(Math.PI / 6)) / Math.min(width, height);
      },
    },
    context: { drawingBufferWidth: 1280, drawingBufferHeight: 800 },
  };

  // GEO lerp endpoint (`to`) expands the Earth-centred radial bound beyond 42,164 km.
  const geoBounds = orbitalHost._drawBounds(frame);
  assert.deepEqual(geoBounds.center, Cesium.Cartesian3.ZERO);
  assert.ok(geoBounds.radius > 42_164_000);

  // Orbital set without explicit radialBoundsPaddingPx also expands past GEO radius.
  const implicitBounds = implicitHost._drawBounds(frame);
  assert.deepEqual(implicitBounds.center, Cesium.Cartesian3.ZERO);
  assert.ok(implicitBounds.radius > 42_164_000);

  // Surface set without radialBoundsPaddingPx stays pinned to EARTH_BOUNDS (6,500 km).
  assert.equal(surfaceHost._drawBounds(frame).radius, 6_500_000);

  // An HEO moveIcons update expands the radial bound beyond 90,000 km in O(1).
  orbital.upsert([icon('sat-heo', { pos: leo, motion: { kind: 'hold' } })]);
  assert.equal(
    orbital.moveIcons(1, () => ({
      id: 'sat-heo',
      pos: heo,
      motion: { kind: 'lerp', from: leo, to: heo, t0, t1: t0 + 2000 },
    })),
    true,
  );
  assert.ok(orbitalHost._drawBounds(frame).radius > 90_000_000);

  // Partial removal conservatively keeps the max without scanning.
  orbital.remove(['sat-heo']);
  assert.ok(orbitalHost._drawBounds(frame).radius > 90_000_000);

  // Full rewrite (`set`) recomputes from the new items (back to LEO + guard).
  orbital.set([icon('sat-leo', { pos: leo, motion: { kind: 'hold' } })]);
  const leoRadius = orbitalHost._drawBounds(frame).radius;
  assert.ok(leoRadius >= 7_000_000 && leoRadius < 42_164_000);

  // Clearing restores the 6,500 km Earth floor.
  orbital.clear();
  assert.equal(orbitalHost._drawBounds(frame).radius, 6_500_000);
  implicitOrbital.clear();
  assert.equal(implicitHost._drawBounds(frame).radius, 6_500_000);

  // Repopulating with HEO then removing the last row also resets to 6,500 km.
  orbital.set([icon('sat-heo', { pos: heo, motion: { kind: 'hold' } })]);
  assert.ok(orbitalHost._drawBounds(frame).radius > 90_000_000);
  orbital.remove(['sat-heo']);
  assert.equal(orbitalHost._drawBounds(frame).radius, 6_500_000);

  orbital.dispose();
  implicitOrbital.dispose();
  surface.dispose();
});
