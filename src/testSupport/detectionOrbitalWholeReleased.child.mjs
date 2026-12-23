// The child of detectionOrbitalWholeReleased.test.mjs, run as
// `node --expose-gc ... detectionOrbitalWholeReleased.child.mjs <how>`: a
// satellites layer handing a source, read by its slots between solves, and
// after it a layer handing markers with no id (each named by its row's
// index), so a paint between solves collects the satellites' source whole
// again (`_collectOrbitalWhole`), the markers' rows set aside meanwhile.
// Then that re-collection throws reading the satellites' order (once), and,
// with no paint after, the markers' layer is no longer registered, nothing
// of it held but by detection. `how`:
// - `same`: the markers as many as on the paints before;
// - `more`: more markers on the paint that throws than on any before, so
//   its rows run past those any collection held before.
// Prints how many of the markers and their module are still alive after
// collection by hand, and whether the throw was the re-collection's.
import { runScene } from './detectionGolden.mjs';
import { DetectionSource } from '../data/detectionSource.js';
import { fromDegreesInto } from '../geo/ellipsoid.js';
import { Vec3 } from '../geo/vector.js';

const [how] = process.argv.slice(2);
const FRAMES = 8;
const SATELLITES = 24;
const MARKERS = 12;
const MORE_MARKERS = 40;

/** Of the markers' layer: its objects, then its module. */
const refs = [];
/**
 * `throwNext`: the next paint's re-collection throws; `armed`: the markers
 * were asked this paint, so the satellites' order is read next only by the
 * re-collection; `whole`: the throw was in it.
 */
const state = { throwNext: false, armed: false, whole: false, more: false };

/** The satellites' source, its order throwing once when armed. */
function satellitesSource() {
  const source = new DetectionSource();
  const order = [];
  for (let i = 0; i < SATELLITES; i++) {
    const slot = source.slotFor(`s${i}`);
    source.setPoint(
      slot,
      fromDegreesInto(
        5.6 + (i % 6) * 0.6,
        47.6 + Math.floor(i / 6) * 0.5,
        600_000,
        new Vec3(),
      ),
    );
    source.setType(slot, 'SAT');
    source.setLabel(slot, `S${i}`);
    order.push(slot);
  }
  source.setOrder(order, order.length);
  let kept = source.order;
  Object.defineProperty(source, 'order', {
    get() {
      if (state.armed) {
        state.armed = false;
        state.throwNext = false;
        state.whole = `${new Error().stack}`.includes('_collectOrbitalWhole');
        throw new Error('order unreadable');
      }
      return kept;
    },
    set(value) {
      kept = value;
    },
  });
  return source;
}

/** A marker with no id at `lon`, `lat`, noted in `refs`. */
function markerAt(i, lon, lat) {
  const position = fromDegreesInto(lon, lat, 10_000, new Vec3());
  const marker = {
    position: { x: position.x, y: position.y, z: position.z },
    type: 'AIR',
    metric: `FL${300 + i}`,
    headingDeg: (i * 37) % 360,
    altitudeM: 10_000,
  };
  refs.push(new WeakRef(marker));
  return marker;
}

/** The markers' layer as a data manager registers it. */
function markersLayer() {
  const markers = [];
  const more = [];
  for (let i = 0; i < MORE_MARKERS; i++) {
    const marker = markerAt(i, 5.8 + (i % 8) * 0.4, 47.8 + (i >> 3) * 0.3);
    if (i < MARKERS) markers.push(marker);
    more.push(marker);
  }
  const module = {
    id: 'markers',
    getDetectableObjects() {
      state.armed = state.throwNext;
      return state.more && state.throwNext ? more : markers;
    },
  };
  refs.push(new WeakRef(module));
  return { module, enabled: true };
}

/** The satellites' layer as a data manager registers it. */
function satellitesLayer() {
  const source = satellitesSource();
  return {
    module: {
      id: 'satellites',
      getDetectableObjects: () => [],
      getDetectionSource() {
        source.beginFrame();
        return source;
      },
    },
    enabled: true,
  };
}

// Made in functions: a value the module's own body held would be kept by it.
// What the test holds of the markers' layer, let go of in the end (`live`).
const live = { satellites: satellitesLayer(), markers: markersLayer() };
let result = null;
await runScene(`detectionOrbitalWholeReleased:${how}`, {
  scene: {
    camera: { lon: 7, lat: 48.5, height: 2_400_000 },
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
          ['satellites', live.satellites],
          ['markers', live.markers],
        ]),
      );
    },
    async afterFrame({ core, env, frame }) {
      // The last frame: nothing is painted after it.
      if (frame !== FRAMES - 1) return;
      const { detection } = core;
      const seen = detection.getDetectionDiagnostics()?.contactCount;
      // Paints until one's re-collection of the satellites throws. The
      // page's render loop outlives it; here it is caught.
      state.more = how === 'more';
      state.throwNext = true;
      let thrown = null;
      for (let paints = 0; thrown === null && paints < 8; paints++) {
        env.advance(50);
        try {
          env.postRender.raise();
        } catch (error) {
          thrown = error.message;
        }
      }
      // Gone from the page: nothing of the markers' layer is held but by
      // detection, which must not keep it (nor its objects).
      detection.registerDetectionLayers(
        new Map([['satellites', live.satellites]]),
      );
      live.markers = null;
      for (let i = 0; i < 6; i++) {
        globalThis.gc();
        await new Promise((resolve) => setImmediate(resolve));
      }
      const alive = refs.map((ref) => ref.deref() !== undefined);
      result = {
        seen,
        thrown,
        whole: state.whole,
        markers: alive.slice(0, -1).filter(Boolean).length,
        module: alive[alive.length - 1],
      };
    },
  },
});
// Written directly: a fixture may stand in for console.log.
process.stdout.write(`${JSON.stringify(result)}\n`);
// Done: nothing a fixture left keeps the process.
process.exit(0);
