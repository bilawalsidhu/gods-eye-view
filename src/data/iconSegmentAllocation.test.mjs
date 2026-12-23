/**
 * Writing a segment makes nothing in Maglev, as most code runs on a phone:
 * a lerp, a hold and a course glide, each written for many rows a frame;
 * an arc only the two square roots of its axes. A number passed to a call that is not inlined, or returned from
 * one, or through `Math.max`, would be boxed into a new heap number. Each
 * scenario is sampled in a predictable V8 of its own without TurboFan
 * (testSupport/predictableV8.mjs); a control boxing a number a row goes past
 * the budget.
 */
import assert from 'node:assert/strict';
import {
  SEGMENT_STRIDE,
  writeArcSegment,
  writeCourseGlide,
  writeHoldSegment,
  writeLerpSegment,
} from './iconSegment.js';
import { Vec3 } from '../geo/vector.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../testSupport/allocationSampler.mjs';
import { rng } from '../testSupport/rng.mjs';

const WARM_FRAMES = 400;
const FRAMES = 200;
const ROWS = 64;
const KINDS = 97;
const MAGLEV = { v8Flags: ['--no-turbofan'] };

const random = rng(2093);
const point = () =>
  new Vec3(
    6_378_137 * (random() * 2 - 1),
    6_378_137 * (random() * 2 - 1),
    6_356_752 * (random() * 2 - 1),
  );
/**
 * Numbers in an array of any values, each a heap number already: passed on
 * as they are, as a caller passes a number it read off an object.
 */
const tagged = (values) => {
  const out = [...values];
  out.push('');
  out.pop();
  return out;
};
const numbers = (make) => tagged(Array.from({ length: KINDS }, make));

const lerps = Array.from({ length: KINDS }, () => {
  const t0 = random() * 30 - 5;
  return {
    from: point(),
    to: point(),
    t0,
    t1: t0 + random() * 20 - 2,
    course0Deg: random() * 720 - 360,
    courseSlopeDeg: random() * 90 - 45,
  };
});
const arcs = Array.from({ length: KINDS }, () => ({
  fix: point(),
  t0: random() * 30,
  minDt: -random() * 10,
  maxDt: random() * 60,
  speedMps: random() * 250,
  trackDeg: random() * 360,
  turnRateDps: random() * 6 - 3,
  climbMps: random() * 20 - 10,
}));
const holds = Array.from({ length: KINDS }, point);
const courses = numbers(() => random() * 720 - 360);
const glideFrom = numbers(() => random() * 360);
const glideT0 = numbers(() => random() * 30 + 0.5);
const glideRate = numbers(() => random() * 8 - 1);
const glideOffset = tagged(
  Array.from({ length: KINDS }, (_, i) =>
    i % 2 === 0 ? undefined : random() * 360 - 180,
  ),
);

const seg = new Float32Array(ROWS * SEGMENT_STRIDE);
let shift = 0;

/** Bytes `frame` makes over `FRAMES` frames, once warm, in Maglev. */
async function framesOf(frame) {
  assert.ok(process.execArgv.includes('--no-turbofan'), 'not Maglev-only');
  for (let f = 0; f < WARM_FRAMES; f++) {
    shift = f % KINDS;
    frame();
  }
  return sampleAllocations(() => {
    for (let f = 0; f < FRAMES; f++) {
      shift = (f * 7) % KINDS;
      frame();
    }
  });
}

const noneFrom = async (frame) => {
  const sampled = await framesOf(frame);
  assert.deepEqual(
    sampled.found,
    [],
    `${sampled.bytes / FRAMES / ROWS} B a row`,
  );
};

const lerp = predictableTests(
  import.meta.url,
  'iconSegment: a lerp written in Maglev makes nothing (predictable V8)',
  MAGLEV,
);
lerp('writeLerpSegment makes nothing in Maglev', () =>
  noneFrom(function frame() {
    for (let row = 0; row < ROWS; row++)
      writeLerpSegment(seg, row, lerps[(row + shift) % KINDS]);
  }),
);

const arc = predictableTests(
  import.meta.url,
  'iconSegment: an arc written in Maglev makes only its roots (predictable V8)',
  MAGLEV,
);
arc('writeArcSegment makes only its east and north axes roots', async () => {
  const sampled = await framesOf(function frame() {
    for (let row = 0; row < ROWS; row++)
      writeArcSegment(seg, row, arcs[(row + shift) % KINDS]);
  });
  // Maglev calls `Math.sqrt` (writeEastNorth takes two), boxing the number
  // passed and the root: no exact sum of plain arithmetic replaces it.
  // Anything else the arc writes makes nothing.
  assert.deepEqual(
    sampled.found.filter((entry) => !/^(sqrt|writeEastNorth):/.test(entry)),
    [],
    `${sampled.bytes / FRAMES / ROWS} B a row`,
  );
});

const hold = predictableTests(
  import.meta.url,
  'iconSegment: a hold written in Maglev makes nothing (predictable V8)',
  MAGLEV,
);
hold('writeHoldSegment makes nothing in Maglev', () =>
  noneFrom(function frame() {
    for (let row = 0; row < ROWS; row++) {
      const k = (row + shift) % KINDS;
      writeHoldSegment(seg, row, holds[k], courses[k]);
    }
  }),
);

const glide = predictableTests(
  import.meta.url,
  'iconSegment: a course glide written in Maglev makes nothing (predictable V8)',
  MAGLEV,
);
glide('writeCourseGlide over lerps and arcs makes nothing in Maglev', () => {
  for (let row = 0; row < ROWS; row++)
    if (row % 2 === 0) writeLerpSegment(seg, row, lerps[row]);
    else writeArcSegment(seg, row, arcs[row]);
  return noneFrom(function frame() {
    for (let row = 0; row < ROWS; row++) {
      const k = (row + shift) % KINDS;
      writeCourseGlide(
        seg,
        row,
        glideFrom[k],
        glideT0[k],
        glideRate[k],
        glideOffset[k],
      );
    }
  });
});

const control = predictableTests(
  import.meta.url,
  'iconSegment: the Maglev control allocates (predictable V8)',
  MAGLEV,
);
const boxed = [0.5, ''];
const halves = Float64Array.from({ length: ROWS }, (_, i) => i + 0.25);
control('control: a number boxed a row allocates in Maglev', async () => {
  const sampled = await framesOf(function frame() {
    for (let row = 0; row < ROWS; row++) boxed[0] = halves[row] * 1.5;
  });
  assert.ok(sampled.bytes / FRAMES / ROWS >= 8, `${sampled.bytes} B`);
});
