/**
 * The geoid lookup (`geoidHeight`) makes nothing a call in Maglev, as most
 * code runs on a phone, beyond the one number it answers: a number passed
 * to a helper not inlined, or returned from one, would be boxed into a new
 * heap number. Sampled in a predictable V8 of its own without TurboFan
 * (testSupport/predictableV8.mjs); a control boxing a number a point goes
 * past the budget.
 */
import assert from 'node:assert/strict';
import { ensureGeoidReady, geoidHeight } from './geoid.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../testSupport/allocationSampler.mjs';
import { rng } from '../testSupport/rng.mjs';

const WARM_FRAMES = 400;
const FRAMES = 200;
const POINTS = 64;
const KINDS = 97;
const MAGLEV = { v8Flags: ['--no-turbofan'] };

const random = rng(2093);
/**
 * Numbers in an array of any values, each a heap number already: passed on
 * as they are, as a caller passes a number it read off a record.
 */
const tagged = (values) => {
  const out = [...values];
  out.push('');
  out.pop();
  return out;
};
const lats = tagged(Array.from({ length: KINDS }, () => random() * 180 - 90));
const lons = tagged(Array.from({ length: KINDS }, () => random() * 360 - 180));
const heights = new Float64Array(POINTS);
let shift = 0;

/** Bytes `frame` makes over `FRAMES` frames, once warm, in Maglev. */
async function framesOf(frame) {
  assert.ok(process.execArgv.includes('--no-turbofan'), 'not Maglev-only');
  await ensureGeoidReady();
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

const lookup = predictableTests(
  import.meta.url,
  'geoid: a lookup in Maglev makes only its answer (predictable V8)',
  MAGLEV,
);
lookup('geoidHeight makes nothing but its answer in Maglev', async () => {
  const sampled = await framesOf(function frame() {
    for (let i = 0; i < POINTS; i++) {
      const k = (i + shift) % KINDS;
      heights[i] = geoidHeight(lats[k], lons[k]);
    }
  });
  const report = `${sampled.bytes / FRAMES / POINTS} B a point: ${sampled.found.join(', ')}`;
  // At most the number it answers (12 B without pointer compression, 16 B
  // allocated), sampled.
  assert.ok(sampled.bytes / FRAMES / POINTS <= 20, report);
});

const control = predictableTests(
  import.meta.url,
  'geoid: the Maglev control allocates (predictable V8)',
  MAGLEV,
);
const boxed = [0.5, ''];
const halves = Float64Array.from({ length: POINTS }, (_, i) => i + 0.25);
control('control: a number boxed a point allocates in Maglev', async () => {
  const sampled = await framesOf(function frame() {
    for (let i = 0; i < POINTS; i++) boxed[0] = halves[i] * 1.5;
  });
  assert.ok(sampled.bytes / FRAMES / POINTS >= 8, `${sampled.bytes} B`);
});
