/**
 * What the Flights passes that walk every contact allocate once optimized.
 * The motion's walks over every record (the stale grounded refloor and the
 * display corridor) make nothing per record. A thinning pass makes one boxed
 * number per contact (the contact's distance from the eye) and nothing more,
 * whether its rank is the layer's own or a given `rankOf`, and whether or not
 * the icon set answers `look`, `hasUnseen` and the kept horizon. Sampled in a process of its own, so no
 * other test's shapes reach the code first, in a V8 that runs nothing on
 * other threads (`--predictable`), so the code sampled is the code
 * optimized, whatever the machine's load.
 */
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { createContactIcons } from '../../data/aircraftIconLayer.js';
import { isEmergency } from '../../data/aircraftEmergency.js';
import { computeFlightThinningRank } from '../../data/contactThinning.js';
import * as groundFloor from '../../data/groundFloor.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { predictableTests } from '../../testSupport/predictableV8.mjs';
import { createMotion } from './motion.js';
import { createFlightState } from './state.js';
import { createThinning } from './thinning.js';
import { createFlightThinTuning } from './thinTuning.js';

const allocationTest = predictableTests(
  import.meta.url,
  'the Flights pass allocation tests pass in a predictable V8 of their own',
);

/** Contacts in each pass: a pass making anything per contact makes this many. */
const CONTACTS = 2000;
/** Passes sampled. */
const PASSES = 40;
/**
 * The most a pass may allocate, in bytes, whatever its contacts (or more
 * than the pass it is compared with): a pass's own few objects (a closure,
 * a set), never one per contact.
 */
const PER_PASS_BYTES = 2048;
/**
 * What a thinning pass may allocate per contact, in bytes: one boxed number,
 * the contact's distance from the eye. Anything more per contact (an object,
 * an array, a second number) goes over.
 */
const THINNING_BYTES_PER_CONTACT = 16;

/** No-op for any property not given. */
function stub(overrides = {}) {
  return new Proxy(overrides, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
  });
}

/**
 * The bytes allocated under the functions named `name` in this file while
 * `run` runs, sampled at every 16 bytes.
 */
async function bytesUnder(name, run) {
  const session = new Session();
  session.connect();
  await session.post('HeapProfiler.enable');
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 16,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  run();
  const { profile } = await session.post('HeapProfiler.stopSampling');
  session.disconnect();
  let bytes = 0;
  const found = [];
  const under = (node) => {
    if (node.selfSize > 0) {
      bytes += node.selfSize;
      found.push(
        `${node.callFrame.functionName || '(anonymous)'} ${node.callFrame.url}:${node.callFrame.lineNumber + 1} ${node.selfSize} B`,
      );
    }
    for (const child of node.children ?? []) under(child);
  };
  const visit = (node) => {
    if (
      node.callFrame.functionName === name &&
      node.callFrame.url.endsWith('/passAllocation.test.mjs')
    )
      under(node);
    else for (const child of node.children ?? []) visit(child);
  };
  visit(profile.head);
  return { bytes, found };
}

/** An eye straight down over (lon, lat) from `height` metres. */
function nadir(lon, lat, height) {
  const position = fromDegrees(lon, lat, height);
  return { position, height };
}

/**
 * Thinning over `CONTACTS` contacts spread over the view, with the given
 * options (and icon set additions).
 */
function thinningFixture(options = {}, iconsExtra = {}) {
  const icons = Object.assign(createContactIcons(), iconsExtra);
  const data = new Map();
  for (let i = 0; i < CONTACTS; i += 1) {
    const id = `c${i}`;
    data.set(id, {
      onGround: false,
      klass: i % 3 ? 'airliner' : 'widebody',
      squawk: i % 7 ? '1200' : '2000',
    });
    icons.put(
      {
        id,
        pos: fromDegrees(
          8 + (i % 50) * 0.08,
          47 + Math.floor(i / 50) * 0.05,
          10_000,
        ),
        motion: { kind: 'hold', courseDeg: 0 },
        course: 0,
        size: [20, 20],
        scale: 1,
        focus: 1,
        show: true,
      },
      { expiresAt: Infinity },
    );
  }
  const flightState = {
    _icons: icons,
    _viewer: {},
    records: { data },
    _trackedIcao: null,
    _models: new Map(),
    _cockpitContactMode: false,
    _categories: {},
    _focusEvidenceIds: new Set(),
    _thinningHashes: new Map(),
    _thinningDirty: false,
  };
  const pose = nadir(10, 48, 3_000_000);
  const size = { width: 800, height: 600 };
  const thinning = createThinning({
    flightState,
    services: {
      focus: {
        getFocusTarget: () => null,
        nearFarScalarValueAtDistance: () => 1,
      },
      militaryRegistry: { isMilitaryIcao: (id) => id.length === 3 },
    },
    parts: {
      icons: {
        _displayMs: () => 1_000,
        _aboveHorizon: () => true,
        _planIcon() {},
        ...options.iconParts,
      },
      categories: { classOf: (_id, meta) => meta?.klass },
    },
    tuning: createFlightThinTuning(),
    cameraPose: () => pose,
    projectMany(xyz, out) {
      for (let k = 0; k < xyz.length / 3; k += 1) {
        out[k * 2] = (k * 7) % size.width;
        out[k * 2 + 1] = (k * 13) % size.height;
      }
    },
    viewSize: () => size,
    ...options.thinning,
  });
  return { thinning, pose };
}

/** Each thinning pass, in a function of its own name the profile finds. */
function thinningPass(thinning, pose, f) {
  thinning.refresh(1_000 + f, pose);
}

/**
 * A thinning pass's bytes against the absolute bound: one boxed number a
 * contact, and the pass's own few objects.
 */
function assertThinningBound({ bytes, found }, label) {
  const perPass = bytes / PASSES;
  assert.ok(
    perPass < CONTACTS * THINNING_BYTES_PER_CONTACT + PER_PASS_BYTES,
    `${label}: ${perPass} B a pass for ${CONTACTS} contacts\n${found.join('\n')}`,
  );
}

async function thinningBytes(options, iconsExtra) {
  const { thinning, pose } = thinningFixture(options, iconsExtra);
  for (let f = 0; f < 400; f += 1) thinningPass(thinning, pose, f);
  return bytesUnder('thinningPass', () => {
    for (let f = 0; f < PASSES; f += 1) thinningPass(thinning, pose, f);
  });
}

/** Reused flags for `oldRank`. */
const oldFlags = { isMilitary: false, isEmergency: false };

/** Calls of the given functions, counted while a pass is sampled. */
const calls = {
  oldRank: 0,
  look: 0,
  hasUnseen: 0,
  horizonInto: 0,
  aboveHorizonAt: 0,
};
const resetCalls = () => {
  for (const name of Object.keys(calls)) calls[name] = 0;
};

/** The rank the pass computed in place before it took a `rankOf`, as a function. */
function oldRank(_id, meta, isMilitary) {
  calls.oldRank += 1;
  oldFlags.isMilitary = isMilitary;
  oldFlags.isEmergency =
    isEmergency(meta?.emergency) ||
    meta?.squawk === '7500' ||
    meta?.squawk === '7600' ||
    meta?.squawk === '7700';
  return computeFlightThinningRank(meta, oldFlags);
}

allocationTest(
  'a thinning pass ranking with its own rank makes no more than ranking in place did',
  async () => {
    // Every contact's rank is asked; a pass's other allocations (a boxed
    // distance a contact) are the same both ways.
    const own = await thinningBytes({});
    assertThinningBound(own, 'own rank');
    resetCalls();
    const inPlace = await thinningBytes({ thinning: { rankOf: oldRank } });
    // The given rank ranked every contact on screen, each pass.
    assert.equal(calls.oldRank, (400 + PASSES) * CONTACTS);
    assertThinningBound(inPlace, 'given rank');
    assert.ok(
      (own.bytes - inPlace.bytes) / PASSES < PER_PASS_BYTES,
      `${own.bytes} B vs ${inPlace.bytes} B\n${own.found.join('\n')}`,
    );
  },
);

const keptHorizon = { kept: true };
allocationTest(
  "a thinning pass reading the icon set's look, horizon and unseen answers makes no more than without them",
  async () => {
    const horizonIn = new Float64Array(3);
    const look = { size: [20, 20], scale: 1 };
    resetCalls();
    const given = await thinningBytes(
      {
        iconParts: {
          _horizonIn: horizonIn,
          _horizonInto: () => {
            calls.horizonInto += 1;
            return keptHorizon;
          },
          _aboveHorizonAt: () => {
            calls.aboveHorizonAt += 1;
            return horizonIn[2] > 0;
          },
        },
      },
      {
        look: () => {
          calls.look += 1;
          return look;
        },
        hasUnseen: () => {
          calls.hasUnseen += 1;
          return false;
        },
      },
    );
    // Each answer was asked: the horizon and `hasUnseen` (twice) each pass,
    // the horizon test and the look for every contact.
    const passes = 400 + PASSES;
    assert.deepEqual(calls, {
      oldRank: 0,
      horizonInto: passes,
      hasUnseen: passes * 2,
      aboveHorizonAt: passes * CONTACTS,
      look: passes * CONTACTS,
    });
    assertThinningBound(given, 'given answers');
    const without = await thinningBytes({});
    assertThinningBound(without, 'without answers');
    assert.ok(
      (given.bytes - without.bytes) / PASSES < PER_PASS_BYTES,
      `${given.bytes} B vs ${without.bytes} B\n${given.found.join('\n')}`,
    );
  },
);

/** A motion part over `CONTACTS` records, grounded ones already on the floor. */
function motionFixture() {
  const svc = {
    focus: stub(),
    camera: stub(),
    groundSnap: { createGroundSnap: () => ({ clear() {}, forget() {} }) },
    groundFloor: { ...groundFloor, cachedGroundFloor: () => 100 },
  };
  const flightState = createFlightState({ services: svc, source: {} });
  for (let i = 0; i < CONTACTS; i += 1) {
    flightState.records.data.set(`c${i}`, {
      onGround: i % 2 === 0,
      rawLat: 39 + i * 1e-3,
      rawLon: -77,
      // On the floor already: nothing to lift.
      renderAltitudeM: 101,
    });
  }
  const motion = createMotion({
    flightState,
    services: svc,
    parts: {
      icons: stub(),
      // A model draws every grounded contact: no corridor is walked for it.
      rendering: stub({ _modelOwnsVisual: () => true }),
    },
  });
  return motion;
}

/** Each motion pass, in a function of its own name the profile finds. */
function motionPass(motion, current, out) {
  motion._refloorStaleGroundedContacts(current);
  motion._collectDisplayCorridorCells(out, 39, -77, 1);
}

allocationTest(
  "the motion's walks over every record make nothing per record",
  async () => {
    const motion = motionFixture();
    const current = new Set();
    const out = [];
    for (let f = 0; f < 400; f += 1) motionPass(motion, current, out);
    const { bytes, found } = await bytesUnder('motionPass', () => {
      for (let f = 0; f < PASSES; f += 1) motionPass(motion, current, out);
    });
    assert.ok(bytes / PASSES < PER_PASS_BYTES, found.join('\n'));
  },
);
