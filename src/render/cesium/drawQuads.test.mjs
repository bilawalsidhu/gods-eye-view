import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import * as Cesium from 'cesium';
import { createQuadSets } from './drawQuads.js';
import { predictableTests } from '../../testSupport/predictableV8.mjs';

// Sampled in a predictable V8 of its own (testSupport/predictableV8.mjs).
const allocationTest = predictableTests(import.meta.url);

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
  // A new frame presented: each waiting callback runs once, with the
  // frame's metadata as a browser gives it.
  video.presentedFrames = 0;
  video.present = () => {
    const waiting = [...video.pending];
    assert.ok(waiting.length, 'a callback waits for the frame');
    const metadata = {
      presentedFrames: ++video.presentedFrames,
      mediaTime: video.currentTime ?? 0,
    };
    video.lastMediaTime = metadata.mediaTime;
    for (const [id, callback] of waiting) {
      video.pending.delete(id);
      callback(0, metadata);
    }
  };
  // The frame shown already, reported again (a callback that comes again
  // for it, as after a resume).
  video.repeat = () => {
    const waiting = [...video.pending];
    assert.ok(waiting.length, 'a callback waits for the frame');
    const metadata = {
      presentedFrames: video.presentedFrames,
      mediaTime: video.lastMediaTime ?? 0,
    };
    for (const [id, callback] of waiting) {
      video.pending.delete(id);
      callback(0, metadata);
    }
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
  // A followed video's safety-net timer runs on mock time.
  t.mock.timers.enable({ apis: ['setInterval'] });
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
  t.mock.timers.enable({ apis: ['setInterval'] });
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

/**
 * A video quad set as the scene updates it, counting the copies of the video
 * into its texture Cesium's material makes: its primitives' update reaches
 * the material as Cesium's does (nothing while hidden), and the material's
 * update copies the video whenever it has a current frame.
 */
function videoQuadScene(t) {
  stubImageClasses(t);
  // A wall clock the test moves, timers on it.
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const uploads = [];
  t.mock.method(Cesium.Primitive.prototype, 'update', function (frameState) {
    if (!this.show) return;
    this.appearance.material?.update(frameState.context);
  });
  t.mock.method(Cesium.Material.prototype, 'update', function () {
    const image = this.uniforms.image;
    if (image instanceof globalThis.HTMLVideoElement && image.readyState >= 2)
      uploads.push(image.currentTime);
  });
  const sets = createQuadSets({
    toColor: () => ({ alpha: 1 }),
    toImage: (image) => image,
    pickId: (record, item) => ({ set: record.id, id: item.id }),
    replaceHost: (record, host) => {
      record.host = host;
    },
    lineWidth: (px) => px,
    requestRender() {
      renders.asked++;
    },
  });
  const renders = { asked: 0 };
  const video = playingVideo();
  Object.assign(video, {
    currentTime: 0,
    videoWidth: 640,
    videoHeight: 360,
    listeners: new Map(),
    addEventListener(name, listener) {
      if (!this.listeners.has(name)) this.listeners.set(name, new Set());
      this.listeners.get(name).add(listener);
    },
    removeEventListener(name, listener) {
      this.listeners.get(name)?.delete(listener);
    },
    emit(name) {
      for (const listener of this.listeners.get(name) ?? []) listener();
    },
    listening() {
      let n = 0;
      for (const set of this.listeners.values()) n += set.size;
      return n;
    },
  });
  const record = {
    id: 'quads-video',
    kind: 'quads',
    spec: { show: true },
    items: new Map(),
  };
  const item = (show = true, source = { video }) => ({
    id: 'plane',
    center: { x: 6378137, y: 0, z: 0 },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    size: [10, 6],
    source,
    alpha: 0.95,
    outline: { color: [1, 1, 1, 1], widthPx: 1 },
    show,
  });
  const put = (show, source) => {
    const it = item(show, source);
    record.items.set(it.id, it);
    sets.upsert(record, [it]);
  };
  put(true);
  let visibility = Cesium.Intersect.INSIDE;
  const passes = { render: true, pick: false };
  const frameState = {
    passes,
    mode: Cesium.SceneMode.SCENE3D,
    cullingVolume: { computeVisibility: () => visibility },
    context: {},
  };
  /** One frame: before it, the primitives' updates, after it. */
  /** One frame; true when it asks for the next at once. */
  const frame = () => {
    sets.beforeRender([record]);
    record.host.update(frameState);
    return sets.afterRender([record]);
  };
  /** Uploads over `n` frames. */
  const over = (n = 1) => {
    const before = uploads.length;
    for (let i = 0; i < n; i++) frame();
    return uploads.length - before;
  };
  /** The video moves on a frame, reported if a callback waits for it. */
  const present = (dt = 1 / 15) => {
    video.currentTime += dt;
    if (video.pending.size) video.present();
  };
  /**
   * Wall time passes; the clock of a playing video runs with it (not while
   * it waits for data or has ended).
   */
  const wait = (ms) => {
    now += ms;
    if (!video.paused && !video.ended && video.readyState >= 2)
      video.currentTime += ((video.playbackRate ?? 1) * ms) / 1000;
    t.mock.timers.tick(ms);
  };
  /**
   * Play for `ms`, a millisecond at a time: the decoder makes a frame after
   * each of `gaps` in turn (reported unless `report` is false; with
   * `repeat`, reported as the frame it reported last), and the
   * scene draws at 60 Hz, or with `demand` only when asked.
   * @returns {{frames: number, uploads: number[], renders: number}} The
   *   frames made, the times of the frames that copied, and the frames
   *   drawn.
   */
  const play = ({
    ms,
    gaps = [1000 / 15],
    report = true,
    repeat = false,
    demand = false,
  }) => {
    let nextFrame = gaps[0];
    let gap = 0;
    let nextDraw = 1000 / 60;
    let served = renders.asked;
    let wanted = false;
    const out = { frames: 0, uploads: [], renders: 0 };
    for (let at = 1; at <= ms; at++) {
      wait(1);
      if (at >= nextFrame) {
        out.frames++;
        if (report && video.pending.size)
          if (repeat) video.repeat();
          else video.present();
        nextFrame += gaps[++gap % gaps.length];
      }
      const draw = demand
        ? wanted || renders.asked > served
        : at >= nextDraw;
      if (!draw) continue;
      if (!demand) nextDraw += 1000 / 60;
      served = renders.asked;
      const before = uploads.length;
      wanted = frame();
      out.renders++;
      if (uploads.length > before) out.uploads.push(at);
    }
    return out;
  };
  return {
    sets,
    record,
    video,
    put,
    over,
    present,
    passes,
    renders,
    wait,
    play,
    /** Make its texture, then have it report a frame. */
    start() {
      frame();
      present();
      frame();
    },
    setVisibility: (v) => (visibility = v),
  };
}

test("a playing video's texture takes each frame it presents once, not every drawn frame", (t) => {
  const { over, present, video } = videoQuadScene(t);
  assert.equal(over(), 1, 'the first drawn frame makes its texture');
  assert.equal(video.pending.size, 1, 'its frames are followed');
  assert.equal(over(3), 0, 'no new frame: nothing copied');
  present();
  assert.equal(over(), 1, 'a new frame: one copy');
  assert.equal(over(4), 0, 'the scene draws on: no copy until the next');
  present();
  present();
  assert.equal(over(), 1, 'two frames between draws: the newest, once');
  for (let i = 0; i < 5; i++) present();
  // Faster playback: still one copy for each drawn frame with a new one.
  video.playbackRate = 2;
  let copies = 0;
  for (let i = 0; i < 6; i++) {
    present(2 / 15);
    copies += over(2);
  }
  assert.equal(copies, 6, 'one copy per new frame at any rate');
});

test('a video whose frames are not reported is copied when its time moves', (t) => {
  const { over, video } = videoQuadScene(t);
  delete video.requestVideoFrameCallback;
  assert.equal(over(), 1);
  assert.equal(over(3), 0, 'its time stands: nothing copied');
  video.currentTime += 0.04;
  assert.equal(over(3), 1, 'its time moved: one copy');
});

/** How long a playing video's frame reports may stay quiet, in ms. */
const QUIET_MS = 1500;
/** The shortest wait between copies while they are quiet, in ms. */
const SAFETY_NET_MS = 250;
/** A frame's slack at 60 Hz, in ms. */
const SLACK_MS = 20;

/** The gaps between copy times, in ms. */
const gapsOf = (times) => times.slice(1).map((at, i) => at - times[i]);

/**
 * Assert that copies start within the quiet wait and a safety-net wait of
 * `from` (the last report) and then come every safety-net wait, never
 * sooner, until `ms`.
 */
function assertRecovers(uploads, from, ms) {
  assert.ok(uploads.length >= 2, `copied ${uploads.length} times`);
  assert.ok(
    uploads[0] - from <= QUIET_MS + SAFETY_NET_MS + SLACK_MS,
    `first copy ${uploads[0] - from} ms in`,
  );
  for (const gap of gapsOf(uploads)) {
    assert.ok(gap >= SAFETY_NET_MS, `a copy ${gap} ms after the last`);
    assert.ok(gap <= SAFETY_NET_MS + SLACK_MS, `a ${gap} ms wait`);
  }
  assert.ok(
    ms - uploads.at(-1) <= SAFETY_NET_MS + SLACK_MS,
    'copies keep coming',
  );
}

test('a steady 15 fps video at 60 Hz copies once per frame', (t) => {
  const { start, play } = videoQuadScene(t);
  start();
  const run = play({ ms: 3000 });
  assert.equal(run.uploads.length, run.frames, 'one copy per frame');
});

test('a video with uneven frame gaps copies once per frame', (t) => {
  const { start, play } = videoQuadScene(t);
  start();
  const run = play({ ms: 4000, gaps: [33, 300] });
  assert.equal(run.uploads.length, run.frames, 'one copy per frame');
});

test('a steady 1 fps camera copies once per frame', (t) => {
  const { start, play } = videoQuadScene(t);
  start();
  const run = play({ ms: 10_000, gaps: [1000] });
  assert.equal(run.frames, 10);
  assert.equal(run.uploads.length, 10, 'one copy per frame');
});

test('a video whose callbacks have reported no frame yet is copied as its clock moves', (t) => {
  const { over, play, video } = videoQuadScene(t);
  over();
  const run = play({ ms: 500, report: false });
  assert.ok(run.uploads.length >= run.frames, 'never frozen');
  assert.equal(video.pending.size, 1, 'a callback waits for its first frame');
  const reported = play({ ms: 2000 });
  // Its first report comes with its next frame, 1/15 s in.
  assert.equal(
    reported.uploads.filter((at) => at >= 1000 / 15).length,
    reported.frames,
    'once it reports: one copy per frame',
  );
});

test('a video whose frame reports stop is copied again within 1.75 s, then every 250 ms', (t) => {
  const { start, play } = videoQuadScene(t);
  start();
  const run = play({ ms: 4000, report: false });
  assertRecovers(run.uploads, 0, 4000);
});

test('after a forward seek, a video whose reports stop recovers within 1.75 s', (t) => {
  const { start, over, play, present, video } = videoQuadScene(t);
  start();
  play({ ms: 500 });
  video.currentTime = 120;
  video.emit('seeking');
  video.emit('seeked');
  present(0);
  over();
  const run = play({ ms: 4000, report: false });
  assertRecovers(run.uploads, 0, 4000);
});

test('shown again after 60 s hidden, a video whose reports stop recovers within 1.75 s', (t) => {
  const { start, over, play, put, present, wait } = videoQuadScene(t);
  start();
  play({ ms: 500 });
  put(false);
  over();
  wait(60_000);
  put(true);
  assert.equal(over(), 1, 'shown again: its frame copied');
  present();
  over();
  const run = play({ ms: 4000, report: false });
  assertRecovers(run.uploads, 0, 4000);
});

test('drawn only on request, a video whose reports stop asks for frames and recovers within 1.75 s', (t) => {
  const { start, play } = videoQuadScene(t);
  start();
  play({ ms: 500, demand: true });
  const run = play({ ms: 4000, report: false, demand: true });
  assertRecovers(run.uploads, 0, 4000);
  assert.ok(
    run.renders <= (4000 - QUIET_MS) / SAFETY_NET_MS + 2,
    `${run.renders} frames asked in 4 s`,
  );
});

test('drawn only on request, paused, resumed and reported again, a video whose reports stop recovers within 1.75 s', (t) => {
  const { start, over, play, video } = videoQuadScene(t);
  start();
  play({ ms: 500, demand: true });
  video.paused = true;
  video.emit('pause');
  over();
  play({ ms: 2000, report: false, demand: true });
  video.paused = false;
  video.emit('play');
  over();
  // The frame shown at the pause, reported again; then nothing more.
  video.repeat();
  const run = play({ ms: 4000, report: false, demand: true });
  assertRecovers(run.uploads, 0, 4000);
});

test('a video whose callbacks keep reporting the same frame recovers within 1.75 s', (t) => {
  const { start, play } = videoQuadScene(t);
  start();
  // Callbacks keep coming, each naming the frame already reported, while
  // its clock runs on.
  const run = play({ ms: 10_000, repeat: true });
  assert.ok(run.frames >= 100, `${run.frames} reports`);
  assertRecovers(run.uploads, 0, 10_000);
});

test('drawn only on request, a quad out of view asks for no frame, and is copied once back in view', (t) => {
  const { start, over, play, renders, setVisibility } = videoQuadScene(t);
  start();
  play({ ms: 500, demand: true });
  setVisibility(Cesium.Intersect.OUTSIDE);
  const asked = renders.asked;
  const away = play({ ms: 4000, report: false, demand: true });
  assert.equal(away.uploads.length, 0, 'out of view: nothing copied');
  assert.ok(
    renders.asked - asked <= 1,
    `out of view: ${renders.asked - asked} frames asked in 4 s`,
  );
  // The camera brings it back: that move draws a frame of its own.
  setVisibility(Cesium.Intersect.INSIDE);
  assert.equal(over(), 1, 'back in view: its newest frame copied');
  const back = play({ ms: 1000, report: false, demand: true });
  assert.ok(back.uploads.length >= 3, 'and copied each 250 ms again');
});

for (const [stop, how] of [
  ['waits for data', (video) => (video.readyState = 1)],
  ['ends with no pause', (video) => (video.ended = true)],
])
  test(`drawn only on request, a video that ${stop} lets its timer and frame callback go, and is followed again as it plays`, (t) => {
    const { start, over, play, present, video, record, renders, wait } =
      videoQuadScene(t);
    start();
    play({ ms: 500, demand: true });
    // It stops right on a frame it reported and the texture took.
    present();
    assert.equal(over(), 1);
    how(video);
    // No frame comes, and nothing else draws.
    play({ ms: 3000, report: false, demand: true });
    const entry = record.quads.get('plane');
    assert.equal(entry.safetyNet, null, 'no timer left');
    assert.equal(video.pending.size, 0, 'no frame callback left');
    const asked = renders.asked;
    wait(5000);
    assert.equal(renders.asked, asked, 'nothing asks for frames');

    video.readyState = 4;
    video.ended = false;
    video.emit('playing');
    over();
    assert.equal(video.pending.size, 1, 'followed again');
    const run = play({ ms: 2000, demand: true });
    assert.equal(run.uploads.length, run.frames, 'its frames copied again');
  });

test('drawn only on request, callbacks repeating the frame reported ask for no frame', (t) => {
  const { start, video, renders } = videoQuadScene(t);
  start();
  const asked = renders.asked;
  for (let i = 0; i < 100; i++) video.repeat();
  assert.ok(
    renders.asked - asked <= 1,
    `${renders.asked - asked} frames asked for 100 repeats`,
  );
});

test('drawn only on request, a playing video whose clock stands still asks for no frame', (t) => {
  const { start, over, play, present, video, renders } = videoQuadScene(t);
  start();
  play({ ms: 500, demand: true });
  video.playbackRate = 0;
  present(0);
  over();
  const asked = renders.asked;
  const run = play({ ms: 4000, report: false, demand: true });
  assert.equal(renders.asked, asked, 'its still clock asks for nothing');
  assert.equal(run.uploads.length, 0);
});

test('a video quad dropped while its timer runs leaves no timer', (t) => {
  const { start, play, record, sets, video, renders, wait } =
    videoQuadScene(t);
  start();
  play({ ms: 2000, report: false });
  const entry = record.quads.get('plane');
  assert.notEqual(entry.safetyNet, null, 'its timer runs');
  record.items.delete('plane');
  sets.build(record);
  assert.equal(entry.safetyNet, null, 'dropped: no timer');
  assert.equal(video.pending.size, 0, 'dropped: no frame callback');
  const asked = renders.asked;
  wait(5000);
  assert.equal(renders.asked, asked, 'nothing asks for frames');
});

test('a video quad whose host was destroyed elsewhere lets its timer go on its next tick', (t) => {
  const { start, play, record, video, renders, wait } = videoQuadScene(t);
  start();
  play({ ms: 500 });
  const entry = record.quads.get('plane');
  // Destroyed as a collection, not through the quad sets' own destroy.
  Cesium.PrimitiveCollection.prototype.destroy.call(record.host);
  wait(300);
  assert.equal(entry.safetyNet, null, 'no timer left');
  assert.equal(video.pending.size, 0, 'no frame callback left');
  const asked = renders.asked;
  wait(5000);
  assert.equal(renders.asked, asked, 'nothing asks for frames');
});

test('drawn only on request, a video reporting its frames asks for no frame more than it has', (t) => {
  const { start, play } = videoQuadScene(t);
  start();
  const run = play({ ms: 3000, demand: true });
  assert.equal(run.uploads.length, run.frames, 'one copy per frame');
  assert.equal(run.renders, run.frames, 'one frame drawn for each');
});

test("a video quad's safety net is one timer, its callback made once", (t) => {
  const made = new Set();
  const { start, play, put, video } = videoQuadScene(t);
  const setInterval = globalThis.setInterval;
  t.mock.method(globalThis, 'setInterval', (callback, ms) => {
    made.add(callback);
    return setInterval(callback, ms);
  });
  start();
  play({ ms: 3000, report: false });
  put(false);
  play({ ms: 500 });
  put(true);
  start();
  video.paused = true;
  video.emit('pause');
  play({ ms: 500 });
  video.paused = false;
  video.emit('play');
  play({ ms: 3000 });
  assert.equal(made.size, 1, 'the same callback each time it starts');
});

test('paused, hidden, ended, switched or destroyed, a video quad keeps no timer asking for frames', (t) => {
  const { start, over, play, put, record, video, wait, renders } =
    videoQuadScene(t);
  const quiet = (what) => {
    const asked = renders.asked;
    wait(5000);
    assert.equal(renders.asked, asked, `${what}: no frame asked`);
  };
  start();
  play({ ms: 500 });
  video.paused = true;
  video.emit('pause');
  over();
  quiet('paused');
  video.paused = false;
  video.emit('play');
  start();
  play({ ms: 500 });
  put(false);
  over();
  quiet('hidden');
  put(true);
  start();
  play({ ms: 500 });
  video.ended = true;
  over();
  quiet('ended');
  video.ended = false;
  video.emit('play');
  start();
  play({ ms: 500 });
  const canvas = Object.assign(new globalThis.HTMLCanvasElement(), {
    width: 4,
    height: 4,
  });
  put(true, { canvas });
  over();
  quiet('switched to a canvas');
  put(true);
  start();
  play({ ms: 500 });
  record.host.destroy();
  quiet('destroyed');
});

test('a quad hidden, out of view or only picked copies nothing, and takes what it missed once drawn', (t) => {
  const { over, present, put, passes, setVisibility } = videoQuadScene(t);
  assert.equal(over(), 1);
  put(false);
  present();
  assert.equal(over(3), 0, 'hidden: nothing copied');
  put(true);
  assert.equal(over(), 1, 'shown again: the frame it missed');
  assert.equal(over(2), 0);

  setVisibility(Cesium.Intersect.OUTSIDE);
  present();
  present();
  assert.equal(over(3), 0, 'out of view: nothing copied');
  setVisibility(Cesium.Intersect.INTERSECTING);
  assert.equal(over(2), 1, 'back in view: the newest frame, once');

  present();
  passes.render = false;
  passes.pick = true;
  assert.equal(over(3), 0, 'pick passes copy nothing');
  passes.render = true;
  passes.pick = false;
  assert.equal(over(2), 1, 'the next drawn frame takes it');
});

test('a paused video copies nothing until it seeks or plays; a seek copies the frame it lands on', (t) => {
  const { over, present, video, renders } = videoQuadScene(t);
  over();
  present();
  assert.equal(over(), 1);
  // It plays on past its last reported frame, then pauses before the next.
  video.currentTime += 1 / 15;
  video.paused = true;
  const asked = renders.asked;
  video.emit('pause');
  assert.ok(renders.asked > asked, 'pausing asks for a frame');
  assert.equal(over(), 1, 'that frame copies the frame it paused on');
  assert.equal(over(5), 0, 'paused: nothing copied');
  assert.equal(video.pending.size, 0, 'a paused video is not followed');

  // A seek: the element has no frame until it lands.
  video.currentTime = 42;
  video.readyState = 1;
  video.emit('seeking');
  assert.equal(over(2), 0, 'no current frame: nothing copied');
  video.readyState = 4;
  video.emit('seeked');
  assert.deepEqual(
    [over(), over(3)],
    [1, 0],
    'the frame it landed on, copied once',
  );

  video.paused = false;
  video.emit('play');
  assert.equal(over(), 1, 'playing again: its frame read once');
  assert.equal(over(), 0, 'then followed');
  present();
  assert.equal(over(), 1);
});

test('a paused video that seeks copies the frame it presents after seeked', (t) => {
  const { over, present, video, renders } = videoQuadScene(t);
  over();
  video.paused = true;
  video.emit('pause');
  over(3);
  assert.equal(video.pending.size, 0, 'a paused video is not followed');

  video.currentTime = 42;
  video.emit('seeking');
  assert.equal(video.pending.size, 1, 'a seek waits for its frame');
  video.emit('seeked');
  assert.equal(over(), 1, 'seeked: the frame it has then, copied');
  assert.equal(over(2), 0);
  // The frame it landed on is presented only now.
  const asked = renders.asked;
  present(0);
  assert.ok(renders.asked > asked, 'its frame asks for a frame');
  assert.equal(over(), 1, 'and is copied');
  assert.equal(over(3), 0, 'once');
  assert.equal(video.pending.size, 0, 'nothing waits after it');
});

test('a dropped or destroyed video quad copies nothing and leaves no callback or listener', (t) => {
  const { over, present, record, sets, video, put } = videoQuadScene(t);
  over();
  assert.equal(video.pending.size, 1);
  assert.ok(video.listening() > 0);
  const material = record.quads.get('plane').material;
  record.items.delete('plane');
  sets.build(record);
  assert.equal(video.pending.size, 0, 'dropped: no frame callback left');
  assert.equal(video.listening(), 0, 'dropped: no listener left');
  assert.ok(material.isDestroyed(), 'its material freed');
  assert.equal(over(3), 0);

  put(true);
  over();
  present();
  video.paused = true;
  video.emit('seeking');
  assert.ok(video.listening() > 0);
  record.host.destroy();
  assert.equal(video.pending.size, 0, 'destroyed: no frame callback left');
  assert.equal(video.listening(), 0, 'destroyed: no listener left');
});

// The sampling heap profiler, keeping what a collection freed: a function
// that allocates nothing is never sampled; one that allocates each call is
// sampled at this interval for certain.
const SAMPLING_INTERVAL_BYTES = 16;

/** Bytes sampled in the frames named `callers` while `run` runs. */
async function sampledIn(callers, run) {
  const session = new Session();
  session.connect();
  let profile;
  try {
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: SAMPLING_INTERVAL_BYTES,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    run();
    ({ profile } = await session.post('HeapProfiler.stopSampling'));
  } finally {
    session.disconnect();
  }
  const found = [];
  const visit = (node) => {
    if (node.selfSize > 0 && callers.has(node.callFrame.functionName))
      found.push(
        `${node.callFrame.functionName} ${node.callFrame.url}:${node.callFrame.lineNumber + 1} ${node.selfSize} B`,
      );
    for (const child of node.children ?? []) visit(child);
  };
  visit(profile.head);
  return found;
}

allocationTest(
  "a video quad's safety-net tick allocates nothing",
  async (t) => {
    stubImageClasses(t);
    t.mock.method(Cesium.Primitive.prototype, 'update', function (frameState) {
      if (this.show) this.appearance.material?.update(frameState.context);
    });
    t.mock.method(Cesium.Material.prototype, 'update', () => {});
    let tick = null;
    t.mock.method(globalThis, 'setInterval', (callback) => {
      tick = callback;
      return 1;
    });
    t.mock.method(globalThis, 'clearInterval', () => {});
    let asked = 0;
    const sets = createQuadSets({
      toColor: () => ({ alpha: 1 }),
      toImage: (image) => image,
      pickId: (record, item) => ({ set: record.id, id: item.id }),
      replaceHost: (record, host) => {
        record.host = host;
      },
      lineWidth: (px) => px,
      requestRender: function requestRender() {
        asked += 1;
      },
    });
    const video = Object.assign(playingVideo(), {
      currentTime: 0,
      videoWidth: 640,
      videoHeight: 360,
    });
    const item = {
      id: 'plane',
      center: { x: 6378137, y: 0, z: 0 },
      orientation: { x: 0, y: 0, z: 0, w: 1 },
      size: [10, 6],
      source: { video },
      alpha: 0.95,
      show: true,
    };
    const record = {
      id: 'quads-tick',
      kind: 'quads',
      spec: { show: true },
      items: new Map([['plane', item]]),
    };
    sets.upsert(record, [item]);
    sets.beforeRender([record]);
    record.host.update({
      passes: { render: true },
      mode: Cesium.SceneMode.SCENE3D,
      cullingVolume: { computeVisibility: () => Cesium.Intersect.INSIDE },
      context: {},
    });
    sets.afterRender([record]);
    assert.equal(typeof tick, 'function', 'following started its timer');
    // Quiet reports, the quad drawn and its clock moved on: each tick asks
    // for a frame.
    record.quads.get('plane').lastReportAt = -Infinity;
    video.currentTime = 1;
    function ticks() {
      for (let i = 0; i < 20_000; i++) tick();
    }
    // Warmed until optimized.
    for (let i = 0; i < 3; i++) ticks();
    asked = 0;
    const found = await sampledIn(
      new Set(['ticks', tick.name, 'requestRender']),
      ticks,
    );
    assert.equal(asked, 20_000, 'each tick asked for a frame');
    assert.deepEqual(found, []);
    record.host.destroy();
  },
);
