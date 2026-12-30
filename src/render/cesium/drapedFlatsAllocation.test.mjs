/**
 * Draped lines moved on every frame, and lines drawn over the surface for
 * draped ones, keep where they run in arrays they write again
 * (`flatPositionsInto`, draw.js): a move makes no new flat positions. A
 * draped line is still built anew where it moves, and only where it moves.
 * The allocation tests run in a predictable V8 of their own
 * (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from './draw.js';
import { predictableTests } from '../../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../../testSupport/allocationSampler.mjs';

// Node has no WebGL context to report line-width limits.
Cesium.ContextLimits._minimumAliasedLineWidth = 1;
Cesium.ContextLimits._maximumAliasedLineWidth = 10;

/** A scene with what the draw port touches. */
function fakeScene() {
  const added = [];
  return {
    added,
    postRender: new Cesium.Event(),
    preRender: new Cesium.Event(),
    camera: { positionWC: new Cesium.Cartesian3(2e7, 0, 0) },
    frameState: { mode: Cesium.SceneMode.SCENE3D },
    updateHeight: () => () => {},
    getHeight: () => undefined,
    primitives: {
      add: (primitive) => (added.push(primitive), primitive),
      remove: (primitive) => {
        const at = added.indexOf(primitive);
        if (at >= 0) added.splice(at, 1);
        return at >= 0;
      },
      length: 0,
    },
    requestRender() {},
    isDestroyed: () => false,
  };
}

/** Run `fn` with the image classes and terrain heights Cesium asks for. */
function withCesiumStubs(fn) {
  const names = [
    'HTMLCanvasElement',
    'HTMLImageElement',
    'ImageBitmap',
    'OffscreenCanvas',
  ];
  const real = names.map((name) => globalThis[name]);
  for (const name of names) globalThis[name] ??= class {};
  const heights = Cesium.ApproximateTerrainHeights;
  const was = heights._terrainHeights;
  heights._terrainHeights ??= {};
  const restore = () => {
    heights._terrainHeights = was;
    names.forEach((name, i) => (globalThis[name] = real[i]));
  };
  let result;
  try {
    result = fn();
  } catch (error) {
    restore();
    throw error;
  }
  if (result instanceof Promise) return result.finally(restore);
  restore();
  return result;
}

const POINTS = 12;

/** A line `id` whose points run from `lon` (degrees). */
function line(id, lon, clampTo) {
  const positions = [];
  for (let k = 0; k < POINTS; k++)
    positions.push({ lon: lon + k * 0.01, lat: 1 + k * 0.01, height: 2.5 });
  return {
    id,
    positions,
    widthPx: 3,
    mode: 'draped',
    ...(clampTo ? { clampTo } : {}),
    style: { kind: 'dash', color: '#fff', length: 16 },
  };
}

/** A lines set over a fake scene, drawn and ready. */
function drawnSet(id, items) {
  const scene = fakeScene();
  const draw = createCesiumDraw({ scene });
  const set = draw.port.lines({ id });
  set.set(items);
  for (const host of scene.added)
    for (let i = 0; i < (host.length ?? 0); i++)
      if (host.get(i) instanceof Cesium.GroundPolylinePrimitive)
        Object.defineProperty(host.get(i), 'ready', { value: true });
  draw.afterRender();
  return { scene, draw, set };
}

/** Every ground polyline drawn now, in order. */
function groundLines(scene) {
  const found = [];
  for (const host of scene.added)
    for (let i = 0; i < (host.length ?? 0); i++)
      if (host.get(i) instanceof Cesium.GroundPolylinePrimitive)
        found.push(host.get(i));
  return found;
}

/** The ECEF points a ground polyline draws. */
const drawnPoints = (primitive) =>
  [primitive.geometryInstances]
    .flat()
    .flatMap((instance) => instance.geometry._positions ?? []);

test('a draped line is built anew where it moves, and only where it moves', () =>
  withCesiumStubs(() => {
    const { scene, set } = drawnSet('moves', [line('a', 1)]);
    // Each upsert's lists of starts, and whether it moves the line.
    const steps = [
      [[2], 1],
      [[2], 0],
      [[3], 1],
      [[1], 1],
      [[1], 0],
      [[5], 1],
      [[5, 5], 0],
      [[6], 1],
      [[6], 0],
      [[2], 1],
    ];
    let built = new Set(groundLines(scene));
    for (const [starts, moves] of steps) {
      set.upsert(starts.map((lon) => line('a', lon)));
      const now = groundLines(scene);
      const fresh = now.filter((primitive) => !built.has(primitive));
      assert.equal(
        fresh.length > 0,
        moves > 0,
        `built anew on ${starts}: ${fresh.length}`,
      );
      if (fresh.length) {
        const drawn = drawnPoints(fresh.at(-1));
        const want = line('a', starts.at(-1)).positions.map((p) =>
          Cesium.Cartesian3.fromDegrees(p.lon, p.lat, p.height),
        );
        assert.equal(drawn.length, want.length);
        drawn.forEach((p, k) =>
          assert.ok(Cesium.Cartesian3.equalsEpsilon(p, want[k], 0, 1e-6)),
        );
      }
      // Built: ready, and showing as asked.
      for (const primitive of fresh) {
        Object.defineProperty(primitive, 'ready', { value: true });
        const attributes = { show: [1] };
        primitive.getGeometryInstanceAttributes = () => attributes;
      }
      built = new Set([...built, ...now]);
    }
    set.dispose();
  }));

test('a line over the surface for a draped one is built anew where it moves, and only there', () =>
  withCesiumStubs(() => {
    const { scene, set } = drawnSet('overlay', [line('a', 1, 'overlay')]);
    // Every primitive drawn now, in the collections' collections too.
    const primitivesNow = () => {
      const found = [];
      const visit = (primitive) => {
        found.push(primitive);
        if (primitive instanceof Cesium.PrimitiveCollection)
          for (let i = 0; i < primitive.length; i++) visit(primitive.get(i));
      };
      scene.added.forEach(visit);
      return found;
    };
    let before = new Set(primitivesNow());
    for (const [lon, moves] of [
      [2, true],
      [2, false],
      [3, true],
      [3, false],
      [1, true],
    ]) {
      set.upsert([line('a', lon, 'overlay')]);
      const now = primitivesNow();
      assert.equal(
        now.some((primitive) => !before.has(primitive)),
        moves,
        `to ${lon}`,
      );
      before = new Set(now);
    }
    set.dispose();
  }));

const LINES = 20;
const WARM_FRAMES = 40;
const FRAMES = 40;

/** Bytes new flat positions take while `LINES` lines move `FRAMES` times. */
function flatsWhileMoving(clampTo, move) {
  return withCesiumStubs(async () => {
    const lines = Array.from({ length: LINES }, (_, i) =>
      line(`line-${i}`, i, clampTo),
    );
    const { set } = drawnSet(`moving-${clampTo}`, lines);
    let frame = 0;
    const step = () => {
      frame += 1;
      for (const item of lines)
        for (let k = 0; k < item.positions.length; k++)
          item.positions[k].lon += 1e-4;
      move(set, lines, frame);
    };
    for (let f = 0; f < WARM_FRAMES; f++) step();
    const sampled = await sampleAllocations(
      () => {
        for (let f = 0; f < FRAMES; f++) step();
      },
      { under: 'flatPositions' },
    );
    set.dispose();
    return sampled;
  });
}

const upsertAll = (set, lines) => set.upsert(lines);

const allocationTest = predictableTests(
  import.meta.url,
  'draped line flats: the allocation tests pass in a predictable V8',
);

allocationTest(
  'draped lines moved on every frame make no new flat positions',
  async () => {
    const sampled = await flatsWhileMoving(undefined, upsertAll);
    assert.deepEqual(sampled.found, [], `${sampled.bytes / FRAMES} B a frame`);
  },
);

allocationTest(
  'lines over the surface moved on every frame make no new flat positions',
  async () => {
    const sampled = await flatsWhileMoving('overlay', upsertAll);
    assert.deepEqual(sampled.found, [], `${sampled.bytes / FRAMES} B a frame`);
  },
);

allocationTest(
  'control: lines built anew every frame make new flat positions',
  async () => {
    // A new width every frame: every line is built anew.
    const sampled = await flatsWhileMoving(undefined, (set, lines, frame) =>
      set.set(lines.map((item) => ({ ...item, widthPx: 3 + (frame % 2) }))),
    );
    assert.ok(
      sampled.bytes / FRAMES > LINES * POINTS * 3 * 8,
      `${sampled.bytes / FRAMES} B a frame`,
    );
  },
);
