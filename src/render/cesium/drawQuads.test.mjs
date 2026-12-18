import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuadSets } from './drawQuads.js';

/** A playing video as far as the quad sets read it, with frame callbacks. */
function playingVideo({ frameCallbacks = true } = {}) {
  const video = new globalThis.HTMLVideoElement();
  Object.assign(video, {
    paused: false,
    ended: false,
    readyState: 4,
    pending: new Map(),
    next: 1,
  });
  if (frameCallbacks) {
    video.requestVideoFrameCallback = (callback) => {
      video.pending.set(video.next, callback);
      return video.next++;
    };
    video.cancelVideoFrameCallback = (id) => video.pending.delete(id);
  }
  // A new frame presented: its waiting callback runs once.
  video.present = () => {
    const [id, callback] = [...video.pending][0];
    video.pending.delete(id);
    callback(0, {});
  };
  return video;
}

function setup(t) {
  const original = globalThis.HTMLVideoElement;
  globalThis.HTMLVideoElement = class {};
  t.after(() => {
    if (original === undefined) delete globalThis.HTMLVideoElement;
    else globalThis.HTMLVideoElement = original;
  });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const asked = [];
  const sets = createQuadSets({ requestRender: () => asked.push(now) });
  const record = (video, show = true) => ({
    kind: 'quads',
    spec: { show },
    host: { show: true },
    quads: new Map([
      ['q', { fill: { show: true }, source: video, uploadFrames: 0 }],
    ]),
  });
  return { sets, asked, record, advance: (ms) => (now += ms) };
}

test('a playing video asks one redraw per frame it presents, not every frame', (t) => {
  const { sets, asked, record, advance } = setup(t);
  const video = playingVideo();
  const quads = record(video);
  // Until its first frame is reported it redraws each frame, so it never waits.
  assert.equal(sets.afterRender([quads]), true);
  assert.equal(video.pending.size, 1);
  video.present();
  assert.equal(sets.afterRender([quads]), false, 'no redraw asked each frame');
  asked.length = 0;
  video.present();
  assert.equal(asked.length, 1, 'one redraw for the frame');
  assert.equal(video.pending.size, 1, 'one callback waits at a time');
  advance(5000);
  assert.equal(sets.afterRender([quads]), false, 'still following its frames');
  video.paused = true;
  sets.afterRender([quads]);
  assert.equal(video.pending.size, 0, 'a paused video asks for nothing');
});

test('a video that reports no frame, or cannot, redraws every frame, as before', (t) => {
  const { sets, record, advance } = setup(t);
  const video = playingVideo();
  const quads = record(video);
  for (let i = 0; i < 3; i++) {
    assert.equal(sets.afterRender([quads]), true);
    advance(1000);
  }
  const without = playingVideo({ frameCallbacks: false });
  assert.equal(sets.afterRender([record(without)]), true);
});

test('a hidden set lets its video frames go', (t) => {
  const { sets, record } = setup(t);
  const video = playingVideo();
  const quads = record(video);
  sets.afterRender([quads]);
  assert.equal(video.pending.size, 1);
  quads.spec.show = false;
  assert.equal(sets.afterRender([quads]), false);
  assert.equal(video.pending.size, 0);
});

test('beforeRender and afterRender visit no hidden quad, each walked on its own', (t) => {
  const { sets } = setup(t);
  // Any read of the hidden entry, its fill included, is a visit.
  const visits = [];
  const hiddenEntry = new Proxy(
    { fill: { show: false }, source: null, uploadFrames: 0 },
    {
      get(target, key) {
        visits.push(key);
        return target[key];
      },
    },
  );
  const visibleVideo = Object.assign(playingVideo(), {
    videoWidth: 1280,
    videoHeight: 720,
  });
  const visibleEntry = {
    fill: { show: true },
    source: visibleVideo,
    videoWidth: null,
    videoHeight: null,
    uploadFrames: 0,
  };
  const quads = {
    kind: 'quads',
    spec: { show: true },
    host: { show: true },
    quads: new Map([
      ['hidden-1', hiddenEntry],
      ['visible-1', visibleEntry],
    ]),
    activeQuads: new Set([visibleEntry]),
  };

  sets.beforeRender([quads]);
  assert.deepEqual(visits, [], 'beforeRender visits no hidden quad');
  assert.equal(visibleEntry.videoWidth, 1280, 'it reads the shown one');
  sets.afterRender([quads]);
  assert.deepEqual(visits, [], 'afterRender visits no hidden quad');
  assert.equal(visibleVideo.pending.size, 1, 'it follows the shown one');
});

/** The image source classes Cesium's materials test for, as stand-ins. */
function stubImageClasses(t) {
  const original = {
    HTMLVideoElement: globalThis.HTMLVideoElement,
    HTMLCanvasElement: globalThis.HTMLCanvasElement,
    HTMLImageElement: globalThis.HTMLImageElement,
    ImageBitmap: globalThis.ImageBitmap,
    OffscreenCanvas: globalThis.OffscreenCanvas,
  };
  globalThis.HTMLVideoElement = class {};
  globalThis.HTMLCanvasElement = class {};
  globalThis.HTMLImageElement = class {};
  globalThis.ImageBitmap = class {};
  globalThis.OffscreenCanvas = class {};
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
}

test('upsert updates activeQuads on show/hide and rebuild unlinks removed entries', (t) => {
  stubImageClasses(t);

  const sets = createQuadSets({
    toColor: () => ({ alpha: 1 }),
    toImage: (img) => img,
    pickId: (record, item) => ({
      set: record.id,
      id: item.id,
      meta: item.meta,
    }),
    replaceHost: (record, host) => {
      record.host = host;
    },
    lineWidth: (px) => px,
    requestRender() {},
  });
  const record = {
    id: 'quads-test',
    kind: 'quads',
    spec: { show: true },
    items: new Map(),
  };
  const makeItem = (id, show, canvas) => ({
    id,
    center: { x: 6378137, y: 0, z: 0 },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    size: [10, 10],
    source: { canvas },
    alpha: 0.95,
    show,
  });

  const c1 = Object.assign(new globalThis.HTMLCanvasElement(), {
    width: 4,
    height: 4,
  });
  const c2 = Object.assign(new globalThis.HTMLCanvasElement(), {
    width: 4,
    height: 4,
  });
  const item1 = makeItem('q1', true, c1);
  const item2 = makeItem('q2', false, c2);
  record.items.set('q1', item1);
  record.items.set('q2', item2);
  sets.upsert(record, [item1, item2]);

  assert.equal(record.quads.size, 2);
  assert.equal(record.activeQuads.size, 1, 'only shown quad is in activeQuads');

  // Hiding q1 removes it from activeQuads immediately.
  const hidden1 = makeItem('q1', false, c1);
  record.items.set('q1', hidden1);
  sets.upsert(record, [hidden1]);
  assert.equal(record.activeQuads.size, 0);

  // Removing q2 and rebuilding drops it from quads and clears references.
  const entry2 = record.quads.get('q2');
  record.items.delete('q2');
  sets.build(record);
  assert.equal(record.quads.size, 1);
  assert.equal(entry2.source, null);
  assert.equal(entry2.item, null);
  record.host.destroy();
});

test("a shown video's size is kept as numbers: the same size keeps its material, a new width or height alone rebinds it once, freed after the frame", (t) => {
  stubImageClasses(t);
  t.mock.method(performance, 'now', () => 0);
  const sets = createQuadSets({ requestRender() {} });
  const video = Object.assign(playingVideo(), {
    videoWidth: 640,
    videoHeight: 360,
  });
  /** A material as the quad sets free it, counting its destroys. */
  const material = () => {
    const made = { destroyed: 0 };
    made.isDestroyed = () => made.destroyed > 0;
    made.destroy = () => made.destroyed++;
    return made;
  };
  const first = material();
  const entry = {
    fill: { show: true, appearance: { material: first } },
    source: video,
    alpha: 1,
    item: { source: { video } },
    material: first,
    videoWidth: null,
    videoHeight: null,
    uploadFrames: 0,
  };
  const quads = {
    kind: 'quads',
    spec: { show: true },
    host: { show: true },
    quads: new Map([['q', entry]]),
    activeQuads: new Set([entry]),
  };
  const frame = () => {
    sets.beforeRender([quads]);
    sets.afterRender([quads]);
  };

  frame();
  assert.equal(entry.videoWidth, 640, 'its width, a number');
  assert.equal(entry.videoHeight, 360, 'its height, a number');
  for (let i = 0; i < 3; i++) frame();
  assert.equal(entry.material, first, 'the same size: no rebind');

  video.videoHeight = 480;
  sets.beforeRender([quads]);
  const second = entry.material;
  assert.notEqual(second, first, 'a new height rebinds');
  assert.equal(entry.fill.appearance.material, second);
  assert.equal(first.destroyed, 0, 'the old material lives out the frame');
  sets.afterRender([quads]);
  assert.equal(first.destroyed, 1, 'then is freed');
  frame();
  assert.equal(entry.videoHeight, 480);
  frame();
  assert.equal(entry.material, second, 'its new size kept');

  video.videoWidth = 800;
  frame();
  assert.notEqual(entry.material, second, 'a new width rebinds');
  assert.equal(first.destroyed, 1, 'freed once');
  frame();
  frame();
  assert.equal(entry.videoWidth, 800);
  assert.equal(entry.videoHeight, 480);
  entry.material.destroy?.();
});
