// The child of detectionOffLayers.test.mjs, run as
// `node --expose-gc ... detectionOffLayers.child.mjs <mode> <how>`: a layer
// handing its contacts as a source (`sources`) or as objects (`objects`),
// registered as a data manager registers it and collected by the overlay's
// paints, then switched off (`off`: its record off) or taken away
// (`removed`: no longer registered), detection told, and not painted again.
// The layer lets go of what it made; prints how many of its objects and
// sources are still alive after collection by hand, and how often the
// overlay asked it for anything once it was off.
import { runScene } from '../testSupport/detectionGolden.mjs';
import { DetectionSource } from './detectionSource.js';
import { fromDegreesInto } from '../geo/ellipsoid.js';
import { Vec3 } from '../geo/vector.js';

const [mode, how] = process.argv.slice(2);
const ON_FRAMES = 6;
const COUNT = 30;

const refs = [];
const asked = { source: 0, objects: 0 };
let off = false;

/** One of the layer's contacts, as a layer's own class makes it. */
class Contact {
  constructor(i) {
    this.sourceId = `c${i}`;
    this.id = `C${i}`;
    this.type = 'AIR';
    this.position = fromDegreesInto(
      6.5 + (i % 6) * 0.2,
      48.2 + Math.floor(i / 6) * 0.15,
      9_000,
      new Vec3(),
    );
  }
}

/** The layer's contacts. */
function contacts() {
  const list = [];
  for (let i = 0; i < COUNT; i++) {
    const object = new Contact(i);
    refs.push(new WeakRef(object));
    list.push(object);
  }
  return list;
}

/** The contacts as a source, a slot each in their order. */
function sourceOf(list) {
  const made = new DetectionSource();
  refs.push(new WeakRef(made));
  const order = [];
  for (const object of list) {
    const slot = made.slotFor(object.sourceId);
    made.setPoint(slot, object.position);
    made.setType(slot, 'AIR');
    made.setLabel(slot, object.id);
    order.push(slot);
  }
  made.setOrder(order, order.length);
  return made;
}

// Made in functions: a value the module's own body held would be kept by it.
let objects = contacts();
let source = mode === 'sources' ? sourceOf(objects) : null;
if (source)
  // Its own records, for the spotlight (`describe`).
  source.describe = (slot) => objects?.[slot] ?? null;

const layer = {
  id: 'contacts',
  getDetectableObjects() {
    if (off) asked.objects++;
    return objects ?? [];
  },
  getDetectionSource:
    mode === 'sources'
      ? () => {
          if (off) asked.source++;
          if (source) source.beginFrame();
          return source;
        }
      : undefined,
};
const record = { module: layer, enabled: true };
let result = null;
await runScene(`detectionOffLayers:${mode}:${how}`, {
  scene: {
    camera: { lon: 7, lat: 48.5, height: 900_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: ON_FRAMES,
    dtMs: 50,
    build: () => [],
  },
  variant: {
    afterInit({ core }) {
      core.detection.registerDetectionLayers(new Map([['contacts', record]]));
    },
    async afterFrame({ core, frame }) {
      if (frame !== ON_FRAMES - 1) return;
      const seen = core.detection.getDetectionDiagnostics()?.contactCount;
      // Off (or gone), detection told as a data manager's listener tells it.
      off = true;
      if (how === 'removed') core.detection.registerDetectionLayers(new Map());
      else {
        record.enabled = false;
        core.detection.markDetectionSourcesChanged('contacts');
      }
      // The layer lets go of what it made.
      objects = null;
      source = null;
      for (let i = 0; i < 6; i++) {
        globalThis.gc();
        await new Promise((resolve) => setImmediate(resolve));
      }
      result = {
        seen,
        made: refs.length,
        alive: refs.filter((ref) => ref.deref() !== undefined).length,
        asked,
      };
    },
  },
});
console.log(JSON.stringify(result));
