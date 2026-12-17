// The child of detectionOffLayers.test.mjs, run as
// `node --expose-gc ... detectionOffLayers.child.mjs <mode> <how>`: a layer
// handing its aircraft as a source (`sources`) or as objects (`objects`),
// registered as a data manager registers it and collected by the overlay's
// paints. Then, `how`:
// - `off`: switched off (its record off), detection told;
// - `removed`: no longer registered;
// - `shrink`: its aircraft made anew, one of them only, painted a while
//   (the aircraft cached for the paint shrink from 30 to 1), then off;
// - `cut`: the same aircraft (and source), 3 of the 30 listed, painted a
//   while (the cache shrinks from 30 to 3), then off;
// - `replaced`: another module registered under its id, on;
// - `superseded`: handed to detection at start (`initDetection`), then
//   registered by the manager, then no longer registered.
// Nothing is painted after. The layer lets go of what it made; prints how
// many of what the first module made (its aircraft, their positions, its
// source) are still alive after collection by hand, and how often the
// overlay asked it for anything once it was off.
import { runScene } from '../testSupport/detectionGolden.mjs';
import { DetectionSource } from './detectionSource.js';
import { fromDegreesInto } from '../geo/ellipsoid.js';
import { Vec3 } from '../geo/vector.js';

const [mode, how] = process.argv.slice(2);
const ON_FRAMES = 6;
const SHRUNK_FRAMES = 8;
const SHRINKS = how === 'shrink' || how === 'cut';
const FRAMES = SHRINKS ? ON_FRAMES + SHRUNK_FRAMES : ON_FRAMES;
const COUNT = 30;

const refs = [];
const asked = { source: 0, objects: 0 };
let off = false;

/** An aircraft's position, a class of its own (found by name in a heap). */
class ContactPoint extends Vec3 {}

/** One of the layer's aircraft, as a layer's own class makes it. */
class Contact {
  constructor(i) {
    this.sourceId = `c${i}`;
    this.id = `C${i}`;
    this.type = 'AIR';
    this.position = fromDegreesInto(
      6.5 + (i % 6) * 0.2,
      48.2 + Math.floor(i / 6) * 0.15,
      9_000,
      new ContactPoint(),
    );
  }
}

/**
 * A module's aircraft (`count` of them) and, handing a source, its source:
 * what the first one makes is watched (`watch`).
 */
function made(count, watch) {
  const objects = [];
  for (let i = 0; i < count; i++) {
    const object = new Contact(i);
    if (watch) {
      refs.push(new WeakRef(object));
      refs.push(new WeakRef(object.position));
    }
    objects.push(object);
  }
  if (mode !== 'sources') return { objects, source: null };
  const source = new DetectionSource();
  if (watch) refs.push(new WeakRef(source));
  const order = [];
  for (const object of objects) {
    const slot = source.slotFor(object.sourceId);
    source.setPoint(slot, object.position);
    source.setType(slot, 'AIR');
    source.setLabel(slot, object.id);
    order.push(slot);
  }
  source.setOrder(order, order.length);
  return { objects, source, order };
}

/** A layer module handing what `held.now` holds. */
function moduleOf(held) {
  return {
    id: 'contacts',
    getDetectableObjects() {
      if (off) asked.objects++;
      return held.now?.objects ?? [];
    },
    getDetectionSource:
      mode === 'sources'
        ? () => {
            if (off) asked.source++;
            const source = held.now?.source ?? null;
            if (source) source.beginFrame();
            return source;
          }
        : undefined,
  };
}

// Made in functions: a value the module's own body held would be kept by it.
// What the test holds of the layer, let go of in the end (`live`).
const live = { held: { now: made(COUNT, true) }, record: null };
live.record = { module: moduleOf(live.held), enabled: true };
let result = null;
await runScene(`detectionOffLayers:${mode}:${how}`, {
  scene: {
    camera: { lon: 7, lat: 48.5, height: 900_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: FRAMES,
    // Far enough apart that every paint solves (and caches its aircraft).
    dtMs: SHRINKS ? 400 : 50,
    build: () => [],
  },
  variant: {
    afterInit({ core, viewer }) {
      if (how === 'superseded') {
        // Handed to detection at start, then registered by the manager.
        core.detection.initDetection(viewer, [live.record.module], () => {});
        core.detection.setDetectionTuning({ densityPct: 100 });
        core.detection.setMode('DENSE');
      }
      core.detection.registerDetectionLayers(
        new Map([['contacts', live.record]]),
      );
    },
    async afterFrame({ core, frame }) {
      const { detection } = core;
      if (how === 'shrink' && frame === ON_FRAMES - 1) {
        // Made anew, one aircraft, the first ones let go by the layer.
        live.held.now = made(1, false);
        detection.markDetectionSourcesChanged('contacts');
        return;
      }
      if (how === 'cut' && frame === ON_FRAMES - 1) {
        // The same aircraft (and source), 3 of them listed.
        const now = live.held.now;
        if (now.source) now.source.setOrder(now.order, 3);
        now.objects = now.objects.slice(0, 3);
        detection.markDetectionSourcesChanged('contacts');
        return;
      }
      if (frame !== FRAMES - 1) return;
      const seen = detection.getDetectionDiagnostics()?.contactCount;
      if (how === 'replaced') {
        // Another module under its id, on: the first one's let go.
        const next = { now: made(COUNT, false) };
        detection.registerDetectionLayers(
          new Map([['contacts', { module: moduleOf(next), enabled: true }]]),
        );
        detection.markDetectionSourcesChanged('contacts');
      } else {
        // Off (or gone), detection told as a data manager's listener tells it.
        off = true;
        if (how === 'removed' || how === 'superseded')
          detection.registerDetectionLayers(new Map());
        else {
          live.record.enabled = false;
          detection.markDetectionSourcesChanged('contacts');
        }
      }
      if (how === 'replaced' || how === 'removed' || how === 'superseded') {
        // Gone from the page: nothing of the module is held but by
        // detection, which must not keep it (nor what its closures hold).
        live.record = null;
        live.held = null;
      } else {
        // Still registered, off: the layer lets go of what it made.
        live.held.now = null;
      }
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
