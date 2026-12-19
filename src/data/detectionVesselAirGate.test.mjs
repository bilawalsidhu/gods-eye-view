/**
 * The aircraft rectangles vessel labels avoid (`detection.js`, `_vesselAir*`)
 * are measured between solves only where a vessel label is tested near
 * them (`_vesselAirHits`): with vessels on and none labelled, an aircraft
 * source's rows the paint does not read are neither collected nor sized.
 * What is drawn is the same as when they are measured on every paint (the
 * main logic, `mainLogicTree`): every part of every frame, the first frame a
 * vessel label shows beside an aircraft, solves, exits and a selected vessel
 * included. Each run is a process of its own
 * (`src/testSupport/detectionVesselAirGate.mjs`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRuns } from '../testSupport/detectionGolden.mjs';
import { mutantTree } from '../testSupport/detectionGoldenRun.mjs';
import {
  VESSELS,
  mainLogicTree,
  runVesselAirScene,
} from '../testSupport/detectionVesselAirGate.mjs';

const isVesselLabel = (label) => label.key.startsWith(`${VESSELS}:`);
const vesselLabels = (frame) => frame.labels.flat().filter(isVesselLabel);

/** The flights a frame boxes or labels: those the paint reads. */
function flightsRead(frame) {
  const keys = new Set();
  for (const box of frame.boxes)
    if (box.key.startsWith('flights:')) keys.add(box.key);
  for (const label of frame.labels.flat())
    if (label.key.startsWith('flights:')) keys.add(label.key);
  return keys.size;
}

let main = null;
test.before(() => {
  main = mainLogicTree();
});
test.after(() => main?.dispose());
const mainLogic = () => `tree:${main.root}`;

test('between solves with vessels on and no vessel label, aircraft rows are neither collected nor sized but those the paint reads', async () => {
  // A globe of aircraft, vessels with no label and satellites, as Santa's.
  const spec = {
    seed: 1,
    frames: 30,
    height: 15_000_000,
    flights: 2_000,
    vessels: 600,
    satellites: 300,
  };
  const [before, after] = await Promise.all([
    runVesselAirScene(spec, mainLogic()),
    runVesselAirScene(spec, 'main'),
  ]);
  const between = after.frames.filter((f) => f.frame > 0 && !f.solved);
  assert.ok(between.length >= 20, `${between.length} paints between solves`);
  for (const frame of between) {
    assert.deepEqual(vesselLabels(frame), [], `frame ${frame.frame}`);
    const read = flightsRead(frame);
    assert.ok(
      frame.positions <= read && frame.brackets <= read,
      `frame ${frame.frame}: ${frame.positions} aircraft collected and ${frame.brackets} sized, ${read} boxed or labelled`,
    );
    // Measured for vessel labels on every paint, they were all of them.
    assert.equal(before.frames[frame.frame].positions, spec.flights);
    assert.equal(before.frames[frame.frame].brackets, spec.flights);
  }
  // A solve still reads every aircraft.
  for (const frame of after.frames.filter((f) => f.solved))
    assert.equal(frame.positions, spec.flights, `solve ${frame.frame}`);
  assert.equal(compareRuns(before.frames, after.frames), null);
});

test('the frame a vessel label first shows, it avoids an aircraft over its corner exactly as on main', async (t) => {
  // An aircraft over the vessel's right corner, both handed from frame 10
  // on, after paints with no vessel label (the aircraft unmeasured).
  const blind = mutantTree([
    [
      'function _rectHitsVesselAir(rect, pad) {',
      'function _rectHitsVesselAir(rect, pad) {\n  return false;',
    ],
  ]);
  t.after(() => blind.dispose());
  for (const port of [true, false]) {
    const spec = {
      seed: 9,
      frames: 16,
      height: 5_000_000,
      port,
      flights: 200,
      flightShift: 150,
      nearFlights: 6,
      vessels: 0,
      satellites: 0,
      pairs: 1,
      spread: 10,
      pan: 0,
      pairOffsetPx: 30,
      pairRise: 0,
      pairsAt: 10,
    };
    const [before, after, unavoided] = await Promise.all([
      runVesselAirScene(spec, mainLogic()),
      runVesselAirScene(spec, 'main'),
      runVesselAirScene(spec, `tree:${blind.root}`),
    ]);
    const first = after.frames.findIndex((f) => vesselLabels(f).length > 0);
    assert.ok(first > 10, `port ${port}: first vessel label at ${first}`);
    const [label] = vesselLabels(after.frames[first]);
    assert.equal(label.key, `${VESSELS}:pv-0`);
    // On that frame as on main: the corner away from the aircraft.
    assert.deepEqual(
      vesselLabels(after.frames[first]),
      vesselLabels(before.frames[first]),
    );
    assert.equal(label.corner, 'LEFT', `port ${port}`);
    // Where it does not avoid the aircraft, the label takes its corner.
    assert.equal(vesselLabels(unavoided.frames[first])[0]?.corner, 'RIGHT');
    if (port) {
      // Before the pair, paints between solves read only what they draw.
      for (const f of after.frames.slice(1, 10))
        if (!f.solved)
          assert.ok(
            f.positions < before.frames[f.frame].positions,
            `frame ${f.frame}: ${f.positions} of ${before.frames[f.frame].positions}`,
          );
    }
    assert.equal(
      compareRuns(before.frames, after.frames),
      null,
      `port ${port}`,
    );
  }
});

/**
 * Scenes each of which one fallback of the gate keeps as on main: with it
 * taken out (`edits`), the scene paints differently.
 */
const FALLBACKS = [
  {
    // The labelled aircraft go between solves: every row left is one held
    // back, the paint then has none (`_drawOverlay` solves at once).
    name: 'every row held back',
    spec: {
      seed: 32,
      frames: 16,
      height: 3_000_000,
      flights: 200,
      flightNorth: 35,
      nearFlights: 6,
      vessels: 0,
      satellites: 0,
      spread: 1,
      pan: 0,
      nearHiddenAt: 7,
    },
    edits: [['(_rowCount === 0 || _heldShiftsIndex)', '_heldShiftsIndex']],
  },
  {
    // A source that gives an aircraft's id another slot.
    name: 'ids off their slots',
    spec: {
      seed: 33,
      frames: 16,
      height: 15_000_000,
      flights: 400,
      vessels: 100,
      satellites: 0,
      slotShuffle: true,
    },
    edits: [['if (_heldMarking.lost) return -1;', '']],
  },
  {
    // Satellites with no id after the aircraft: named by their row's index.
    name: 'objects with no id after held rows',
    spec: {
      seed: 21,
      frames: 30,
      height: 15_000_000,
      flights: 450,
      vessels: 0,
      satellites: 0,
      idless: 10,
    },
    edits: [['(_rowCount === 0 || _heldShiftsIndex)', '_rowCount === 0']],
  },
  {
    // Satellites in the aircraft's source: their orbital cutouts.
    name: 'satellites in an aircraft source',
    spec: {
      seed: 22,
      frames: 30,
      height: 15_000_000,
      flights: 450,
      vessels: 100,
      satellites: 0,
      satsInFlights: 200,
    },
    edits: [
      [
        "held[slot] !== stamp &&\n      types[type[slot]] === 'AIR'",
        'held[slot] !== stamp',
      ],
    ],
  },
];

test('each fallback of the gate keeps its scene as on main, and without it the scene paints differently', async (t) => {
  await t.test('fallbacks', { concurrency: 3 }, async (s) => {
    for (const { name, spec, edits } of FALLBACKS)
      s.test(name, async () => {
        const without = mutantTree(edits);
        try {
          const [before, after, broken] = await Promise.all([
            runVesselAirScene(spec, mainLogic()),
            runVesselAirScene(spec, 'main'),
            runVesselAirScene(spec, `tree:${without.root}`),
          ]);
          const d = compareRuns(before.frames, after.frames);
          assert.equal(d, null, d?.text);
          assert.notEqual(compareRuns(before.frames, broken.frames), null);
        } finally {
          without.dispose();
        }
      });
  });
});

test('seeded scenes paint the same frames as the main logic', async (t) => {
  const specs = [
    // A vessel's label dropped at a solve, fading out, and an aircraft
    // handed over its plate as it fades.
    {
      seed: 31,
      frames: 20,
      height: 5_000_000,
      flights: 200,
      flightShift: 150,
      nearFlights: 6,
      vessels: 0,
      satellites: 0,
      pairs: 1,
      spread: 10,
      pan: 0,
      pairOffsetPx: 30,
      pairRise: 0,
      pairFlightsAt: 11,
      pairsGoneAt: 10,
    },
    // Globe, no vessel label: the gate shut on most paints.
    {
      seed: 11,
      frames: 40,
      height: 15_000_000,
      flights: 1_500,
      vessels: 400,
      satellites: 200,
      selected: true,
    },
    {
      seed: 12,
      frames: 40,
      height: 15_000_000,
      flights: 1_500,
      vessels: 400,
      satellites: 200,
      port: false,
    },
    // Coming down: vessel labels start to show.
    {
      seed: 13,
      frames: 60,
      height: 16_000_000,
      flights: 800,
      vessels: 100,
      satellites: 40,
      pairs: 4,
      spread: 20,
      descent: 0.02,
    },
    {
      seed: 14,
      frames: 60,
      height: 16_000_000,
      flights: 500,
      vessels: 80,
      satellites: 30,
      pairs: 4,
      spread: 20,
      descent: 0.02,
      port: false,
      selected: true,
    },
    // Panning off the vessels: their labels exit and fade.
    {
      seed: 15,
      frames: 60,
      height: 5_000_000,
      flights: 600,
      vessels: 20,
      satellites: 20,
      pairs: 3,
      spread: 30,
      vesselShift: -25,
      pan: 1.5,
    },
    {
      seed: 16,
      frames: 60,
      height: 5_000_000,
      flights: 600,
      vessels: 20,
      satellites: 20,
      pairs: 3,
      spread: 30,
      vesselShift: -25,
      pan: 1.5,
      port: false,
    },
    // Pairs handed late, beside a vessel label already showing.
    {
      seed: 17,
      frames: 48,
      height: 6_000_000,
      flights: 300,
      vessels: 30,
      satellites: 20,
      pairs: 5,
      spread: 12,
      pairsAt: 20,
      pairOffsetPx: 24,
      selected: true,
    },
    // Regional: every glyph drawn, collected again between solves.
    {
      seed: 18,
      frames: 40,
      height: 1_200_000,
      flights: 400,
      vessels: 80,
      satellites: 20,
      pairs: 3,
      spread: 6,
    },
    // The other aircraft layers: military (by id) and local ADS-B (capped,
    // over its cap here and under it).
    {
      seed: 41,
      frames: 24,
      height: 15_000_000,
      flights: 600,
      vessels: 100,
      satellites: 30,
      flightLayer: 'military',
    },
    {
      seed: 42,
      frames: 24,
      height: 15_000_000,
      flights: 3_000,
      vessels: 100,
      satellites: 30,
      flightLayer: 'local-adsb',
    },
    {
      seed: 45,
      frames: 24,
      height: 15_000_000,
      flights: 600,
      vessels: 100,
      satellites: 30,
      flightLayer: 'local-adsb',
    },
    // The aircraft, then the vessels, switched off and on again.
    {
      seed: 43,
      frames: 24,
      height: 15_000_000,
      flights: 600,
      vessels: 100,
      satellites: 30,
      toggles: [
        [0, 6, 13],
        [1, 8, 16],
      ],
    },
    // The spotlight on some aircraft, then on aircraft and vessels.
    {
      seed: 44,
      frames: 24,
      height: 15_000_000,
      flights: 600,
      vessels: 100,
      satellites: 30,
      spotlight: [4, 16],
    },
    {
      seed: 46,
      frames: 30,
      height: 5_000_000,
      flights: 300,
      vessels: 30,
      satellites: 10,
      pairs: 3,
      spread: 12,
      spotlight: [6, 20],
      spotlightMode: 'isolate',
      spotlightVessels: true,
    },
  ];
  let shut = 0;
  await t.test('scenes', { concurrency: 4 }, async (s) => {
    for (const spec of specs)
      s.test(`seed ${spec.seed}`, async () => {
        const [before, after] = await Promise.all([
          runVesselAirScene(spec, mainLogic()),
          runVesselAirScene(spec, 'main'),
        ]);
        const d = compareRuns(before.frames, after.frames);
        assert.equal(d, null, d?.text);
        for (const f of after.frames)
          if (f.positions < before.frames[f.frame].positions) shut++;
      });
  });
  // And the gate was shut on paints of them.
  assert.ok(shut > 60, `${shut} paints read fewer aircraft`);
});
