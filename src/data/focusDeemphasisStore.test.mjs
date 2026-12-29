/**
 * A focus state store passed in, keyed by integers and kept in arrays of
 * its own behind one reused view, drives the same focus as the default
 * WeakMap keyed by sprite objects: every result bit for bit, frame by frame.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FOCUS_DEEMPHASIS_PARAMS,
  advanceSpriteFocus,
  forgetSpriteFocus,
  spriteFocusAtRest,
} from './focusDeemphasis.js';
import { clearSpotlight, setSpotlight } from './spotlight.js';

/**
 * A store keeping each key's five fields in arrays, read and written through
 * one view of accessors moved to the key on each `get` or `begin`.
 */
function accessorStore(capacity) {
  const factor = new Float64Array(capacity);
  const desired = new Float64Array(capacity);
  const transitionFrom = new Float64Array(capacity);
  const transitionStartMs = new Float64Array(capacity);
  const wasFarther = new Uint8Array(capacity);
  const present = new Uint8Array(capacity);
  const counts = { begins: 0, sets: 0, deletes: 0 };
  let at = 0;
  const view = {
    get factor() {
      return factor[at];
    },
    set factor(value) {
      factor[at] = value;
    },
    get desired() {
      return desired[at];
    },
    set desired(value) {
      desired[at] = value;
    },
    get transitionFrom() {
      return transitionFrom[at];
    },
    set transitionFrom(value) {
      transitionFrom[at] = value;
    },
    get transitionStartMs() {
      return transitionStartMs[at];
    },
    set transitionStartMs(value) {
      transitionStartMs[at] = value;
    },
    get wasFarther() {
      return wasFarther[at] === 1;
    },
    set wasFarther(value) {
      wasFarther[at] = value ? 1 : 0;
    },
  };
  return {
    present,
    counts,
    get(key) {
      if (present[key] !== 1) return undefined;
      at = key;
      return view;
    },
    begin(key) {
      counts.begins += 1;
      present[key] = 1;
      at = key;
      return view;
    },
    set() {
      throw new Error('set is not called when the store has begin');
    },
    delete(key) {
      counts.deletes += 1;
      present[key] = 0;
    },
  };
}

/**
 * A store keeping each key's five fields in arrays, through one view of
 * plain fields: loaded from the arrays on `get`, written back to them on the
 * next `get` or `begin`.
 */
function writeBackStore(capacity) {
  const factor = new Float64Array(capacity);
  const desired = new Float64Array(capacity);
  const transitionFrom = new Float64Array(capacity);
  const transitionStartMs = new Float64Array(capacity);
  const wasFarther = new Uint8Array(capacity);
  const present = new Uint8Array(capacity);
  const counts = { begins: 0, sets: 0, deletes: 0 };
  const view = {
    factor: 0.5,
    desired: 0.5,
    transitionFrom: 0.5,
    transitionStartMs: 0.5,
    wasFarther: false,
  };
  // The key the view holds, -1 for none.
  let bound = -1;
  const writeBack = () => {
    if (bound < 0) return;
    factor[bound] = view.factor;
    desired[bound] = view.desired;
    transitionFrom[bound] = view.transitionFrom;
    transitionStartMs[bound] = view.transitionStartMs;
    wasFarther[bound] = view.wasFarther ? 1 : 0;
    bound = -1;
  };
  return {
    present,
    counts,
    get(key) {
      writeBack();
      if (present[key] !== 1) return undefined;
      bound = key;
      view.factor = factor[key];
      view.desired = desired[key];
      view.transitionFrom = transitionFrom[key];
      view.transitionStartMs = transitionStartMs[key];
      view.wasFarther = wasFarther[key] === 1;
      return view;
    },
    begin(key) {
      counts.begins += 1;
      writeBack();
      present[key] = 1;
      bound = key;
      return view;
    },
    set() {
      throw new Error('set is not called when the store has begin');
    },
    delete(key) {
      counts.deletes += 1;
      present[key] = 0;
      if (bound === key) bound = -1;
    },
  };
}

/** A Map keyed by integers, with no `begin`: the focus objects kept as given. */
function mapStore(capacity) {
  const map = new Map();
  const counts = { begins: 0, sets: 0, deletes: 0 };
  return {
    get present() {
      return Uint8Array.from({ length: capacity }, (_, key) =>
        map.has(key) ? 1 : 0,
      );
    },
    counts,
    get: (key) => map.get(key),
    set(key, state) {
      counts.sets += 1;
      map.set(key, state);
    },
    delete(key) {
      counts.deletes += 1;
      map.delete(key);
    },
  };
}

const STORES = {
  'one view of accessors over arrays, with begin': accessorStore,
  'one view written back to arrays, with begin': writeBackStore,
  'a Map, without begin': mapStore,
};

const params = { ...DEFAULT_FOCUS_DEEMPHASIS_PARAMS, paddingPx: 0 };
const targetA = {
  screenRect: { left: 40, top: 40, right: 60, bottom: 60 },
  paddingPx: 0,
  cameraDistance: 1000,
};
// Overlapping A in part: some sprites leave the target, some join it.
const targetB = {
  screenRect: { left: 52, top: 36, right: 74, bottom: 58 },
  paddingPx: 0,
  cameraDistance: 1000,
};

const N = 14;
// Sprite i's place and distance, not whole; some under A, some under B,
// some near an edge, nearer and farther than the target.
const baseX = Float64Array.from({ length: N }, (_, i) => 30.5 + i * 3.25);
const baseY = Float64Array.from({ length: N }, (_, i) => 45.25 + (i % 5) * 2.5);
const baseDistance = Float64Array.from(
  { length: N },
  (_, i) => [1200.5, 800.25, 1003.75, 1250.125][i % 4],
);

/** The scenario's input for sprite i at frame f, into one reused args. */
function fill(args, i, f) {
  args.nowMs = 1000.5 + f * 80.25;
  args.target = f < 3 ? targetA : f < 30 ? targetB : null;
  // Frames 18-29: positions and distances chatter around the edges, across
  // the pixel and distance hysteresis bands.
  const chatter = f >= 18 && f < 30 ? (f % 2 ? 1 : -1) : 0;
  args.screenPosition.x = baseX[i] + chatter * 4.5;
  args.screenPosition.y = baseY[i];
  args.cameraDistance = baseDistance[i] + chatter * 60.5;
  args.spriteHalfWidthPx = 3.5;
  args.spriteHalfHeightPx = 2.25;
  // Frames 33-39: a spotlight on the layer, matching even sprites.
  args.layerId = 'flights';
  args.entityId = `e${i}`;
}

const SPOTLIGHT_FROM = 33;
const SPOTLIGHT_TO = 40;
const FRAMES = 72;
const FORGET_AT = 24;
const FORGOTTEN = [0, 5, 9];

function resultFields(result) {
  return [
    result.factor,
    result.changed,
    result.transitioning,
    result.active,
    result.desired,
  ];
}

for (const [kind, makeStore] of Object.entries(STORES)) {
  test(`a store keyed by integers, ${kind}, drives the same focus as the WeakMap, bit for bit`, () => {
    clearSpotlight();
    const store = makeStore(N);
    const withBegin = 'begin' in store;
    const sprites = Array.from({ length: N }, () => ({}));
    const objectArgs = {
      screenPosition: { x: 0, y: 0 },
      cameraDistance: 0,
      nowMs: 0,
      target: null,
      params,
      spriteHalfWidthPx: 0,
      spriteHalfHeightPx: 0,
      layerId: null,
      entityId: null,
    };
    const keyArgs = { ...objectArgs, screenPosition: { x: 0, y: 0 } };
    keyArgs.focusStates = store;
    let between = 0;
    let atFloor = 0;
    let retargets = 0;
    const lastDesired = new Float64Array(N).fill(1);
    const lastTransitioning = new Uint8Array(N);
    try {
      for (let f = 0; f < FRAMES; f++) {
        if (f === SPOTLIGHT_FROM)
          setSpotlight({
            label: 'Even sprites',
            layerKey: 'flights',
            matchIdsByLayer: {
              flights: new Set(
                Array.from({ length: N }, (_, i) => `e${i}`).filter(
                  (_, i) => i % 2 === 0,
                ),
              ),
            },
          });
        if (f === SPOTLIGHT_TO) clearSpotlight();
        if (f === FORGET_AT)
          for (const i of FORGOTTEN) {
            forgetSpriteFocus(sprites[i]);
            forgetSpriteFocus(i, store);
          }
        for (let i = 0; i < N; i++) {
          assert.equal(
            spriteFocusAtRest(i, store),
            spriteFocusAtRest(sprites[i]),
            `at rest before, frame ${f} sprite ${i}`,
          );
          fill(objectArgs, i, f);
          fill(keyArgs, i, f);
          const expected = resultFields(
            advanceSpriteFocus(sprites[i], objectArgs),
          );
          const actual = resultFields(advanceSpriteFocus(i, keyArgs));
          for (let k = 0; k < 5; k++)
            assert.ok(
              Object.is(actual[k], expected[k]),
              `frame ${f} sprite ${i} field ${k}: ${actual[k]} vs ${expected[k]}`,
            );
          assert.equal(
            spriteFocusAtRest(i, store),
            spriteFocusAtRest(sprites[i]),
            `at rest after, frame ${f} sprite ${i}`,
          );
          const [factor, , transitioning, , desired] = actual;
          if (factor > params.dimFloor && factor < 1) between += 1;
          if (factor === params.dimFloor) atFloor += 1;
          if (lastTransitioning[i] && desired !== lastDesired[i])
            retargets += 1;
          lastDesired[i] = desired;
          lastTransitioning[i] = transitioning ? 1 : 0;
        }
      }
    } finally {
      clearSpotlight();
    }
    // The scenario went through attack, the floor, retargets mid-way, then
    // settled with no target and dropped every state.
    assert.ok(between > 0, 'some factors mid-transition');
    assert.ok(atFloor > 0, 'some factors at the floor');
    assert.ok(retargets > 0, 'some transitions retargeted mid-way');
    assert.ok(store.counts.deletes > N, 'states dropped, more than once');
    assert.deepEqual([...store.present], new Array(N).fill(0));
    if (withBegin) {
      assert.equal(store.counts.sets, 0, 'begin, never set');
      assert.ok(store.counts.begins > N, 'states begun again after a drop');
    } else {
      assert.ok(store.counts.sets > N, 'states set again after a drop');
    }
  });
}

test('a store is given a key only when a state is needed, and 0 is a key like any other', () => {
  const store = accessorStore(2);
  const args = {
    screenPosition: { x: 50, y: 50 },
    cameraDistance: 1200,
    nowMs: 0,
    target: null,
    params,
    focusStates: store,
  };
  // No target: nothing begun.
  assert.equal(advanceSpriteFocus(0, args).factor, 1);
  assert.equal(store.counts.begins, 0);
  assert.equal(spriteFocusAtRest(0, store), true);
  args.target = targetA;
  advanceSpriteFocus(0, args);
  args.nowMs = 300;
  assert.equal(advanceSpriteFocus(0, args).factor, params.dimFloor);
  assert.equal(store.counts.begins, 1);
  assert.equal(spriteFocusAtRest(0, store), false);
  forgetSpriteFocus(0, store);
  assert.equal(store.present[0], 0);
  assert.equal(spriteFocusAtRest(0, store), true);
});
