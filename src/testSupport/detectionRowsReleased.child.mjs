// The child of detectionRowsReleased.test.mjs, run as
// `node --expose-gc ... detectionRowsReleased.child.mjs <how>`: two layers, each
// handing its aircraft as a source, registered as a data manager registers
// them, collected and painted. Then a paint's collection throws reading the
// second's order (once), after the first's rows were written again over the
// last collection's, so the second's rows from the last collection are left
// past the count. Then, with no paint after, `how`:
// - `off`: both switched off (their records off), detection told, and they
//   let go of their sources;
// - `removed`: no longer registered, nothing of them held but by detection.
// Prints how many of the two sources and two modules are still alive after
// collection by hand.
import { runScene } from './detectionGolden.mjs';
import { DetectionSource } from '../data/detectionSource.js';
import { fromDegreesInto } from '../geo/ellipsoid.js';
import { Vec3 } from '../geo/vector.js';

const [how] = process.argv.slice(2);
const FRAMES = 8;
const COUNT = 15;

const refs = [];
/** Which of `refs` are sources (the rest are modules). */
const sources = [];
const state = { throwNext: false };

/**
 * A layer's source of `COUNT` aircraft from longitude `lon`; `throws`: its
 * order throws once when `state.throwNext` is set.
 */
function sourceOf(prefix, lon, throws) {
  const source = new DetectionSource();
  const order = [];
  for (let i = 0; i < COUNT; i++) {
    const slot = source.slotFor(`${prefix}${i}`);
    source.setPoint(
      slot,
      fromDegreesInto(
        lon + (i % 5) * 0.2,
        48.2 + Math.floor(i / 5) * 0.2,
        9_000,
        new Vec3(),
      ),
    );
    source.setType(slot, 'AIR');
    source.setLabel(slot, `${prefix.toUpperCase()}${i}`);
    order.push(slot);
  }
  source.setOrder(order, order.length);
  if (throws) {
    let kept = source.order;
    Object.defineProperty(source, 'order', {
      get() {
        if (state.throwNext) {
          state.throwNext = false;
          throw new Error('order unreadable');
        }
        return kept;
      },
      set(value) {
        kept = value;
      },
    });
  }
  refs.push(new WeakRef(source));
  sources.push(refs.length - 1);
  return source;
}

/** A layer module `id` handing `held.source`. */
function moduleOf(id, held) {
  const module = {
    id,
    getDetectableObjects: () => [],
    getDetectionSource() {
      const source = held.source;
      if (source) source.beginFrame();
      return source;
    },
  };
  refs.push(new WeakRef(module));
  return module;
}

/** A layer as a data manager registers it: what it holds, and its record. */
function layerOf(id, prefix, lon, throws) {
  const held = { source: sourceOf(prefix, lon, throws), record: null };
  held.record = { module: moduleOf(id, held), enabled: true };
  return held;
}

// Made in functions: a value the module's own body held would be kept by it.
// The first is collected first, so its rows are written again over the last
// collection's and the second's are left past them when the second throws.
// What the test holds of the layers, let go of in the end (`live`).
const live = {
  first: layerOf('first', 'a', 6.2, false),
  second: layerOf('second', 'b', 7.4, true),
};
let result = null;
await runScene(`detectionRowsReleased:${how}`, {
  scene: {
    camera: { lon: 7, lat: 48.5, height: 900_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: FRAMES,
    dtMs: 50,
    build: () => [],
  },
  variant: {
    afterInit({ core }) {
      core.detection.registerDetectionLayers(
        new Map([
          ['first', live.first.record],
          ['second', live.second.record],
        ]),
      );
    },
    async afterFrame({ core, env, frame }) {
      // The last frame: nothing is painted after it.
      if (frame !== FRAMES - 1) return;
      const { detection } = core;
      const seen = detection.getDetectionDiagnostics()?.contactCount;
      // Paints until one's collection throws reading the second's order.
      // The page's render loop outlives it (Cesium reports a render
      // listener's error); here it is caught.
      state.throwNext = true;
      let thrown = null;
      for (let paints = 0; thrown === null && paints < 4; paints++) {
        env.advance(50);
        try {
          env.postRender.raise();
        } catch (error) {
          thrown = error.message;
        }
      }
      if (how === 'removed') {
        // Gone from the page: nothing of the modules is held but by
        // detection, which must not keep them (nor what they hold).
        detection.registerDetectionLayers(new Map());
        live.first = null;
        live.second = null;
      } else {
        // Switched off, detection told as a data manager's listener tells
        // it; still registered, the layers let go of their sources.
        live.first.record.enabled = false;
        live.second.record.enabled = false;
        detection.markDetectionSourcesChanged('first');
        detection.markDetectionSourcesChanged('second');
        live.first.source = null;
        live.second.source = null;
      }
      for (let i = 0; i < 6; i++) {
        globalThis.gc();
        await new Promise((resolve) => setImmediate(resolve));
      }
      result = {
        seen,
        thrown,
        sources: sources.filter((i) => refs[i].deref() !== undefined).length,
        modules: refs.filter(
          (ref, i) => !sources.includes(i) && ref.deref() !== undefined,
        ).length,
      };
    },
  },
});
// Written directly: a fixture may stand in for console.log.
process.stdout.write(`${JSON.stringify(result)}\n`);
// Done: nothing a fixture left keeps the process.
process.exit(0);
