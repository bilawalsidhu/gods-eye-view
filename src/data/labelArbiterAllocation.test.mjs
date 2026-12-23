/**
 * The crowding vector a contact's label is fanned away from
 * (`SpatialHash.neighborVectorExcludingOwnerAt`) makes, in Maglev as most
 * code runs on a phone, only what its `Math.sqrt` calls box (Maglev calls
 * the builtin, boxing the number passed and the root; no exact sum of plain
 * arithmetic replaces it): its running sums box nothing a neighbour. Sampled in a
 * predictable V8 of its own without TurboFan (testSupport/predictableV8.mjs);
 * a control boxing a number a contact goes past the budget.
 */
import assert from 'node:assert/strict';
import { SpatialHash } from './labelArbiter.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../testSupport/allocationSampler.mjs';
import { rng } from '../testSupport/rng.mjs';

const WARM_FRAMES = 400;
const FRAMES = 200;
const CONTACTS = 64;
const ICONS = 600;
const RADIUS_PX = 96;
const MAGLEV = { v8Flags: ['--no-turbofan'] };

/** An icon's rectangle, as the detection layer pools them. */
class CornerRect {
  constructor() {
    this.x = 0.5;
    this.y = 0.5;
    this.w = 0.5;
    this.h = 0.5;
  }
}

const random = rng(2093);
const hash = new SpatialHash();
const layers = ['flights', 'vessels', 'satellites'];
const tags = [];
for (let i = 0; i < ICONS; i++) {
  const rect = new CornerRect();
  rect.x = random() * 1200 - 11;
  rect.y = random() * 800 - 9;
  rect.w = 22;
  rect.h = 18;
  const tag = [layers[i % 3], `id-${i}`];
  tags.push(tag);
  hash.addTagged(rect, tag[0], tag[1]);
}
// Where each contact asks from: its own icon's centre, a little off.
const at = new Float64Array(2);
const xs = Float64Array.from({ length: ICONS }, () => random() * 1200);
const ys = Float64Array.from({ length: ICONS }, () => random() * 800);
const out = { dx: 0, dy: 0, magnitude: 0, count: 0 };
const counts = new Int32Array(CONTACTS);
let shift = 0;

/** Bytes `frame` makes over `FRAMES` frames, once warm, in Maglev. */
async function framesOf(frame) {
  assert.ok(process.execArgv.includes('--no-turbofan'), 'not Maglev-only');
  for (let f = 0; f < WARM_FRAMES; f++) {
    shift = f % ICONS;
    frame();
  }
  return sampleAllocations(() => {
    for (let f = 0; f < FRAMES; f++) {
      shift = (f * 7) % ICONS;
      frame();
    }
  });
}

const crowd = predictableTests(
  import.meta.url,
  'labelArbiter: the crowding vector in Maglev makes only its roots (predictable V8)',
  MAGLEV,
);
crowd(
  'neighborVectorExcludingOwnerAt makes only its roots in Maglev',
  async () => {
    const sampled = await framesOf(function frame() {
      for (let i = 0; i < CONTACTS; i++) {
        const k = (i + shift) % ICONS;
        at[0] = xs[k];
        at[1] = ys[k];
        const tag = tags[k];
        hash.neighborVectorExcludingOwnerAt(at, RADIUS_PX, tag[0], tag[1], out);
        counts[i] = out.count;
      }
    });
    const report = `${sampled.bytes / FRAMES / CONTACTS} B a contact: ${sampled.found.join(', ')}`;
    const bytesOf = (name) =>
      sampled.found
        .filter((entry) => entry.startsWith(`${name}:`))
        .reduce((sum, entry) => sum + Number(entry.split(' ')[1]), 0);
    const roots = bytesOf('sqrt');
    const own = bytesOf('neighborVectorExcludingOwnerAt');
    // Nothing else allocates, and the method itself only the numbers it
    // passes to `Math.sqrt`, one for each root the builtin returns (the same
    // size; sampled, so within a tenth). Before, its sums boxed two more a
    // neighbour: three times the roots.
    assert.equal(roots + own, sampled.bytes, report);
    assert.ok(roots > 0 && own <= roots * 1.1, report);
    // The contacts had neighbours to weigh.
    assert.ok(counts.some((n) => n > 1));
  },
);

const control = predictableTests(
  import.meta.url,
  'labelArbiter: the Maglev control allocates (predictable V8)',
  MAGLEV,
);
const boxed = [0.5, ''];
control('control: a number boxed a contact allocates in Maglev', async () => {
  const sampled = await framesOf(function frame() {
    for (let i = 0; i < CONTACTS; i++) boxed[0] = xs[i] * 1.5;
  });
  assert.ok(sampled.bytes / FRAMES / CONTACTS >= 8, `${sampled.bytes} B`);
});
