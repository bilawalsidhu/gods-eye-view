/**
 * Asking what a vessel record is (`nonVesselKind`) makes nothing, and what
 * it is drawn with (`vesselModelSpec`) next to nothing, once asked before:
 * a vessel layer asks again for each record a feed sends anew. Each
 * scenario is sampled in a predictable V8 of its own
 * (testSupport/predictableV8.mjs); controls that copy each record first,
 * or ask for specs never made before, go past the budgets. A set asked for
 * its first spec makes little more than the spec.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fleetModelSpec, vesselModelSpec } from './fleetModels.js';
import { nonVesselKind } from './vesselTypes.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../testSupport/allocationSampler.mjs';

const DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../public/models/fleet',
);
const json = (name) =>
  JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
const set = { catalog: json('catalog.json'), types: json('types.json') };

const WARM_FRAMES = 300;
const SPEC_RECORD_BYTES = 16;
const FRAMES = 100;
// A set's first spec: the spec, and the room a set keeps specs in at first.
const FIRST_SPEC_BYTES = 8192;

/** A feed's records: ships by code and by text, aids, stations, beacons. */
function records() {
  const out = [];
  for (let i = 0; i < 40; i++) {
    out.push(
      { type: 70 + (i % 10), mmsi: 235_000_000 + i, length: 100 + i, beam: 20 },
      { type: String(30 + (i % 8)), mmsi: String(366_000_000 + i) },
      { type: 'Tug', typeBroad: 'Service', mmsi: `${244_000_000 + i}` },
      { type: 'Cargo', name: `SHIP ${i}`, length: 180, beam: 30 },
      { type: null, mmsi: 992_351_000 + i, virtual: i % 2 === 0 },
      { type: 'Buoy', mmsi: `99235${1000 + i}` },
      { mmsi: 2_320_000 + i },
      { mmsi: `970${100_000 + i}` },
      { type: 'Platform', destination: 'STEADY OBJECT' },
      { mmsi: 111_232_000 + i, altitudeM: 300 },
    );
  }
  return out;
}

const kinds = new Array(400);
const specs = new Array(400);

/** Bytes a frame of `ask` over the records takes, once warm. */
async function framesOf(ask) {
  const feed = records();
  const frame = () => {
    for (let i = 0; i < feed.length; i++) ask(feed[i], i);
  };
  for (let f = 0; f < WARM_FRAMES; f++) frame();
  return sampleAllocations(() => {
    for (let f = 0; f < FRAMES; f++) frame();
  });
}

const kindScenario = predictableTests(
  import.meta.url,
  'vessels: kinds asked again make nothing (predictable V8)',
);
kindScenario('nonVesselKind asked of a feed again makes nothing', async () => {
  const sampled = await framesOf((record, i) => {
    kinds[i] = nonVesselKind(record);
  });
  assert.deepEqual(sampled.found, [], `${sampled.bytes / FRAMES} B a frame`);
  // What it gives is the kinds the records name.
  assert.deepEqual(kinds.slice(0, 10), [
    null,
    null,
    null,
    null,
    'aid',
    'aid',
    'station',
    'beacon',
    'platform',
    'aircraft',
  ]);
});

const specScenario = predictableTests(
  import.meta.url,
  'vessels: specs asked again make nothing (predictable V8)',
);
specScenario(
  'vesselModelSpec asked of a feed again makes nothing',
  async () => {
    const sampled = await framesOf((record, i) => {
      specs[i] = vesselModelSpec(set, record);
    });
    // A length the model is picked at is written as a number: now and then
    // V8 boxes it (a few bytes a record, against the spec it made each time).
    const perRecord = sampled.bytes / FRAMES / specs.length;
    assert.ok(perRecord < SPEC_RECORD_BYTES, `${perRecord} B a record`);
    // The same spec each time it is asked.
    const again = records();
    for (let i = 0; i < again.length; i++)
      assert.equal(vesselModelSpec(set, again[i]), specs[i]);
  },
);

const control = predictableTests(
  import.meta.url,
  'vessels: the control allocates (predictable V8)',
);
control(
  'control: records copied before they are asked make each copy',
  async () => {
    const sampled = await framesOf((record, i) => {
      kinds[i] = nonVesselKind({ ...record });
    });
    assert.ok(sampled.bytes / FRAMES > 400 * 16, `${sampled.bytes} B`);
  },
);

const coldSet = predictableTests(
  import.meta.url,
  'vessels: a set asked for its first spec makes little more (predictable V8)',
);
coldSet(
  'a new set asked for a spec makes it and a little room to keep it',
  async () => {
    const kept = new Array(1);
    // A new set object each time, as a caller wrapping the catalog would.
    // Named `frame`: what the sampler counts is made under it.
    const ask = function frame(i) {
      kept[0] = fleetModelSpec(
        { catalog: set.catalog, types: set.types },
        'tug',
        30 + (i % 7),
      );
    };
    for (let i = 0; i < WARM_FRAMES; i++) ask(i);
    const sampled = await sampleAllocations(() => {
      for (let i = 0; i < FRAMES; i++) ask(i);
    });
    const perSet = sampled.bytes / FRAMES;
    assert.ok(perSet < FIRST_SPEC_BYTES, `${perSet} B a set`);
    assert.ok(perSet > 512, `${perSet} B a set: the spec is made`);
  },
);

const coldSpecs = predictableTests(
  import.meta.url,
  'vessels: specs never made before make each (predictable V8)',
);
coldSpecs(
  'control: a feed of lengths never asked before makes a spec for each',
  async () => {
    let n = 0;
    const sampled = await framesOf((record, i) => {
      // A length of its own each time: each spec made, then kept.
      specs[i] = vesselModelSpec(set, {
        ...record,
        length: 50 + n++ / 1024,
      });
    });
    const perRecord = sampled.bytes / FRAMES / specs.length;
    assert.ok(perRecord > SPEC_RECORD_BYTES * 8, `${perRecord} B a record`);
  },
);
