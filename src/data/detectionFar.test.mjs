import test from 'node:test';
import assert from 'node:assert/strict';
import { FarContacts } from './detectionFar.js';
import {
  DetectionRowReader,
  DetectionSource,
  FLAG_TRACKED,
} from './detectionSource.js';
import { WGS84, fromDegreesInto } from '../geo/ellipsoid.js';

const at = (lon, lat, height) =>
  fromDegreesInto(lon, lat, height, { x: 0, y: 0, z: 0 });

/** The occluder's seven numbers for an eye (`horizonInto`). */
function horizonOf(eye) {
  const o = WGS84.oneOverRadii;
  const h = new Float64Array(7);
  h[0] = o.x;
  h[1] = o.y;
  h[2] = o.z;
  h[3] = eye.x * o.x;
  h[4] = eye.y * o.y;
  h[5] = eye.z * o.z;
  h[6] = h[3] * h[3] + h[4] * h[4] + h[5] * h[5] - 1;
  return h;
}

/** The renderer's own test (`isOccludedAt`). */
function hides(h, xyz) {
  const tx = xyz[0] * h[0] - h[3];
  const ty = xyz[1] * h[1] - h[4];
  const tz = xyz[2] * h[2] - h[5];
  const dot = -(tx * h[3] + ty * h[4] + tz * h[5]);
  const limb = h[6];
  return limb < 0
    ? dot > 0
    : dot > limb && (dot * dot) / (tx * tx + ty * ty + tz * tz) > limb;
}

function randomOf(seed) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

const reader = new DetectionRowReader();
const own = new Float64Array(3);
const lifted = new Float64Array(3);

/** One collection: how many were passed over; each checked to be hidden. */
function collect(far, source, h) {
  const usable = far.begin(source, h);
  let passed = 0;
  for (let slot = 0; slot < source.high; slot++) {
    reader.position(source, slot, own);
    reader.horizonPoint(source, own, lifted);
    const hidden = hides(h, lifted);
    if (usable && far.has(source, slot)) {
      passed++;
      assert.ok(hidden, `slot ${slot} passed over in view`);
    } else if (usable && hidden) far.note(source, slot, own);
  }
  return passed;
}

/** `count` contacts over the globe: points, lerps and arcs. */
function world(random, count, t) {
  const source = new DetectionSource();
  for (let i = 0; i < count; i++) {
    const slot = source.slotFor(`c${i}`);
    write(source, slot, random, t);
  }
  return source;
}

function write(source, slot, random, t) {
  const lon = random() * 360 - 180;
  const lat = random() * 180 - 90;
  const height = random() * 16_000 - 200;
  const p = at(lon, lat, height);
  const kind = Math.floor(random() * 3);
  if (kind === 0) source.setPoint(slot, p);
  else if (kind === 1)
    source.setMotion(slot, {
      kind: 'lerp',
      from: p,
      to: at(lon + random() * 0.2, Math.min(90, lat + 0.1), height),
      t0: t - random() * 10_000,
      t1: t + random() * 10_000,
    });
  else
    source.setMotion(slot, {
      kind: 'arc',
      fix: p,
      t0: t - random() * 30_000,
      minDtS: 0,
      maxDtS: 600,
      speedMps: random() * 600,
      trackDeg: random() * 360,
      turnRateDps: random() * 3,
      climbMps: random() * 40 - 20,
    });
}

for (const lift of [0, 12, 100_000])
  test(`a contact passed over is past the horizon by its own test, lifted ${lift} m`, () => {
    const random = randomOf(11 + lift);
    let t = 1_000_000;
    const source = world(random, 1500, t);
    source.setHorizonCulls(true, lift);
    const far = new FarContacts();
    let passed = 0;
    for (let leg = 0; leg < 40; leg++) {
      let lon = random() * 360 - 180;
      let lat = random() * 160 - 80;
      let height = 10 ** (2 + random() * 5.5);
      const step = 10 ** (random() * 4 - 3);
      for (let i = 0; i < 12; i++) {
        lon += (random() - 0.5) * step;
        lat = Math.max(-89, Math.min(89, lat + (random() - 0.5) * step));
        height *= 0.8 + random() * 0.45;
        t += (random() - 0.2) * 3000;
        source.beginFrame(t);
        for (let k = 0; k < 20; k++)
          write(source, Math.floor(random() * 1500), random, t);
        passed += collect(far, source, horizonOf(at(lon, lat, height)));
      }
    }
    assert.ok(passed > 100_000, `${passed} passed over`);
  });

test('over a city nearly every contact is passed over from the second collection', () => {
  const source = world(randomOf(5), 4000, 1_000_000);
  source.setHorizonCulls(true, 12);
  source.beginFrame(1_000_000);
  const far = new FarContacts();
  const h = horizonOf(at(2.35, 48.85, 3500));
  assert.equal(collect(far, source, h), 0);
  assert.ok(collect(far, source, h) > 3800);
});

test('a contact written, tracked or overridden is looked at again', () => {
  const source = new DetectionSource();
  const slots = ['a', 'b', 'c', 'd'].map((id) => source.slotFor(id));
  for (const slot of slots) source.setPoint(slot, at(-150, -30, 9000));
  source.setHorizonCulls(true, 12);
  source.beginFrame(1_000_000);
  const far = new FarContacts();
  const h = horizonOf(at(2.35, 48.85, 3500));
  collect(far, source, h);
  assert.equal(collect(far, source, h), 4);
  source.setPoint(slots[0], at(2.35, 48.85, 9000));
  source.setFlags(slots[1], FLAG_TRACKED);
  source.setOverride(slots[2], at(2.35, 48.85, 9000));
  assert.deepEqual(
    slots.map((slot) => far.has(source, slot)),
    [false, false, false, true],
  );
});

test('an eye inside the globe, or not a number, notes nothing', () => {
  const source = world(randomOf(3), 10, 0);
  source.setHorizonCulls(true);
  const far = new FarContacts();
  assert.equal(far.begin(source, horizonOf({ x: 1000, y: 0, z: 0 })), false);
  assert.equal(far.begin(source, new Float64Array(7).fill(Number.NaN)), false);
});

test('a contact its motion has since brought into view is looked at again', () => {
  // Flying west at the eye from 15 degrees off, past the horizon.
  const source = new DetectionSource();
  source.setMotion(source.slotFor('a'), {
    kind: 'arc',
    fix: at(15, 0, 10_000),
    t0: 1_000_000,
    minDtS: 0,
    maxDtS: 3600,
    speedMps: 900,
    trackDeg: 270,
    turnRateDps: 0,
    climbMps: 0,
  });
  source.setHorizonCulls(true, 12);
  const far = new FarContacts();
  const h = horizonOf(at(0, 0, 3500));
  source.beginFrame(1_000_000);
  collect(far, source, h);
  assert.equal(collect(far, source, h), 1);
  source.beginFrame(1_000_000 + 1_800_000);
  reader.position(source, 0, own);
  assert.equal(hides(h, own), false, 'in view by then');
  assert.equal(collect(far, source, h), 0);
});

test('a contact near the centre of the globe is never passed over', () => {
  const source = new DetectionSource();
  source.setMotion(source.slotFor('a'), {
    kind: 'lerp',
    from: { x: -5000, y: 0, z: 0 },
    to: { x: 5000, y: 0, z: 0 },
    t0: 1_000_000,
    t1: 1_001_000,
  });
  source.setHorizonCulls(true, 12);
  const far = new FarContacts();
  const h = horizonOf(at(0, 0, 3500));
  source.beginFrame(1_000_000);
  collect(far, source, h);
  source.beginFrame(1_001_000);
  assert.equal(collect(far, source, h), 0);
});
