// src/layers/wind/inspectionMarker.test.mjs — the wind inspection marker
// follows only its captured point, renders in its container, and releases
// its frame listener.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useWindInspectionStore } from '../../ui/stores/windInspection.js';
import WindInspectionMarker from '../../ui/views/panels/WindInspectionMarker.vue';
import { createWindInspectionMarker } from './inspectionMarker.js';
import { bindRenderer } from '../../render/rendererOf.js';

/** Whether the fake query port sees the point over the horizon. */
const horizon = { visible: true };

function fixture(t) {
  document.body.replaceChildren();
  const container = document.body.appendChild(document.createElement('div'));
  container.getBoundingClientRect = () => ({ left: 5, top: 10 });
  const pinia = createPinia();
  const app = createApp(WindInspectionMarker).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const frames = { listener: null };
  const projected = [];
  const requests = [];
  const viewer = {
    get canvas() {
      return this.scene?.canvas;
    },
    scene: {
      canvas: {
        clientWidth: 800,
        clientHeight: 600,
        getBoundingClientRect: () => ({ left: 15, top: 30 }),
      },
    },
  };
  bindRenderer(viewer, {
    query: {
      project(point) {
        projected.push(point);
        return { x: 100, y: 200 };
      },
      isOccluded: () => !horizon.visible,
    },
    frame: {
      on(phase, fn) {
        assert.equal(phase, 'postRender');
        assert.equal(frames.listener, null);
        frames.listener = fn;
        return () => {
          frames.listener = null;
        };
      },
      requestRender: (reason) => requests.push(reason),
    },
  });
  const store = useWindInspectionStore(pinia);
  horizon.visible = true;
  const owner = createWindInspectionMarker({
    container,
    viewer,
    store,
  });
  const nodes = () => [
    ...container.querySelectorAll('.gev-wind-inspection-marker'),
  ];
  return {
    owner,
    viewer,
    store,
    frames,
    projected,
    requests,
    nodes,
    container,
  };
}

test('the marker follows only its captured point, hides beyond the limb, and releases its listener', async (t) => {
  const { owner, frames, projected, requests, nodes } = fixture(t);
  const point = { x: 1, y: 2, z: 3 };
  owner.show(point);
  assert.ok(requests.length > 0, 'showing asks the frame port for a frame');
  await nextTick();
  assert.equal(nodes().length, 1);
  const [marker] = nodes();
  assert.equal(marker.getAttribute('aria-hidden'), 'true');
  assert.equal(marker.style.pointerEvents, 'none');
  assert.equal(marker.style.position, 'absolute');
  assert.equal(marker.style.zIndex, '150');
  assert.equal(marker.style.left, '110px');
  assert.equal(marker.style.top, '220px');
  assert.equal(marker.hidden, false);
  horizon.visible = false;
  frames.listener();
  await nextTick();
  assert.equal(marker.hidden, true);
  assert.equal(marker.style.left, '110px', 'a hidden marker keeps its place');
  assert.ok(projected.every((value) => value === point));
  horizon.visible = true;
  frames.listener();
  await nextTick();
  assert.equal(marker.hidden, false);
  owner.show({ x: 4 });
  await nextTick();
  assert.equal(nodes().length, 1);
  owner.clear();
  await nextTick();
  assert.equal(nodes().length, 0);
  assert.equal(frames.listener, null);
  owner.show(point);
  owner.destroy();
  owner.destroy();
  await nextTick();
  assert.equal(nodes().length, 0);
  assert.equal(frames.listener, null);
});

test('an unchanged frame publishes nothing, and an older owner leaves a newer marker', (t) => {
  const { owner, viewer, store, frames, container } = fixture(t);
  owner.show({ x: 1 });
  let publishes = 0;
  const publish = store.publish;
  store.publish = (next) => {
    publishes += 1;
    publish(next);
  };
  frames.listener();
  assert.equal(publishes, 0);
  frames.listener = null;
  const newer = createWindInspectionMarker({
    container,
    viewer,
    store,
  });
  newer.show({ x: 2 });
  const shown = store.marker;
  owner.destroy();
  assert.ok(store.marker === shown);
  newer.destroy();
  assert.equal(store.marker, null);
});

/**
 * A marker over a real canvas element in its container, with observers the
 * test drives (`deliver(node)` runs each observer watching `node`) and rect
 * reads counted.
 */
function observedFixture(t) {
  const win = document.defaultView;
  const saved = {
    ResizeObserver: win.ResizeObserver,
    MutationObserver: win.MutationObserver,
  };
  const made = [];
  class FakeObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      made.push(this);
    }
    observe(target) {
      this.targets.add(target);
    }
    disconnect() {
      this.targets.clear();
    }
  }
  win.ResizeObserver = class extends FakeObserver {};
  win.MutationObserver = class extends FakeObserver {};
  t.after(() => Object.assign(win, saved));
  const deliver = (node) => {
    for (const observer of made)
      if (observer.targets.has(node)) observer.callback([], observer);
  };

  const base = fixture(t);
  const { viewer, container } = base;
  const canvas = container.appendChild(document.createElement('canvas'));
  canvas.width = 800;
  canvas.height = 600;
  const reads = { canvas: 0, container: 0, size: 0 };
  const place = {
    canvas: { left: 15, top: 30 },
    container: { left: 5, top: 10 },
  };
  let clientWidth = 800;
  Object.defineProperty(canvas, 'clientWidth', {
    get: () => {
      reads.size += 1;
      return clientWidth;
    },
  });
  Object.defineProperty(canvas, 'clientHeight', { get: () => 600 });
  canvas.getBoundingClientRect = () => {
    reads.canvas += 1;
    return { ...place.canvas };
  };
  container.getBoundingClientRect = () => {
    reads.container += 1;
    return { ...place.container };
  };
  viewer.scene.canvas = canvas;
  return {
    ...base,
    canvas,
    reads,
    place,
    deliver,
    made,
    setClientWidth: (width) => {
      clientWidth = width;
    },
  };
}

test('every frame reuses the canvas box until something can have moved it', async (t) => {
  const f = observedFixture(t);
  const { owner, frames, store, canvas, container, reads, place } = f;
  owner.show({ x: 1, y: 2, z: 3 });
  await nextTick();
  assert.deepEqual(
    { left: store.marker.left, top: store.marker.top },
    { left: 110, top: 220 },
  );
  const readsAt = () => ({ ...reads });
  let before = readsAt();
  for (let i = 0; i < 10; i += 1) frames.listener();
  assert.deepEqual(readsAt(), before, 'unchanged frames read no layout');

  // A position-only change: the canvas moves inside the container, its size
  // the same. Its style attribute changing is reported, and the next frame
  // reads the new place.
  place.canvas = { left: 40, top: 50 };
  f.deliver(canvas);
  frames.listener();
  assert.deepEqual(
    { left: store.marker.left, top: store.marker.top },
    { left: 135, top: 240 },
  );
  before = readsAt();
  frames.listener();
  assert.deepEqual(readsAt(), before, 'and keeps it');

  // The container moving under the canvas: a change on an ancestor.
  place.container = { left: 0, top: 0 };
  f.deliver(container);
  frames.listener();
  assert.deepEqual(
    { left: store.marker.left, top: store.marker.top },
    { left: 140, top: 250 },
  );

  // A new drawing-buffer size is a new CSS size: read in that same frame.
  f.setClientWidth(90);
  canvas.width = 180;
  frames.listener();
  assert.equal(store.marker.visible, false, 'the point is now off the canvas');
  f.setClientWidth(800);
  canvas.width = 800;
  frames.listener();
  assert.equal(store.marker.visible, true);

  // A viewport resize or a scroll forgets the box.
  for (const fire of [
    () => window.dispatchEvent(new Event('resize')),
    () => document.dispatchEvent(new Event('scroll')),
  ]) {
    before = readsAt();
    fire();
    frames.listener();
    assert.ok(reads.canvas > before.canvas, 're-read after the event');
    before = readsAt();
    frames.listener();
    assert.deepEqual(readsAt(), before, 'once');
  }

  // While a transition moves the container, every frame reads the box.
  const transition = (type) => {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, 'propertyName', { value: 'transform' });
    container.dispatchEvent(event);
  };
  transition('transitionrun');
  before = readsAt();
  frames.listener();
  frames.listener();
  assert.equal(reads.canvas - before.canvas, 2, 'read live while it moves');
  transition('transitionend');
  frames.listener();
  before = readsAt();
  frames.listener();
  assert.deepEqual(readsAt(), before, 'kept again once it stops');

  // Clearing the marker lets go of every observer.
  owner.destroy();
  assert.ok(f.made.every((observer) => observer.targets.size === 0));
});

test('the kept box gives the place a fresh read gives, frame for frame', async (t) => {
  const f = observedFixture(t);
  const { owner, frames, store, canvas, place } = f;
  owner.show({ x: 1, y: 2, z: 3 });
  await nextTick();
  // Fractional places, where the order of the sums could change a bit.
  const places = [
    [
      { left: 15.3, top: 30.1 },
      { left: 5.7, top: 10.9 },
    ],
    [
      { left: 0.1, top: 0.2 },
      { left: 0.3, top: 0.7 },
    ],
    [
      { left: 1e-9, top: 33.33 },
      { left: 1 / 3, top: 2 / 3 },
    ],
  ];
  for (const [canvasPlace, containerPlace] of places) {
    place.canvas = canvasPlace;
    place.container = containerPlace;
    f.deliver(canvas);
    frames.listener();
    frames.listener();
    assert.equal(
      store.marker.left,
      100 + canvasPlace.left - containerPlace.left,
    );
    assert.equal(store.marker.top, 200 + canvasPlace.top - containerPlace.top);
  }
});
