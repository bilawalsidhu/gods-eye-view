import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjection } from './projection.js';
import { createFrames } from './frames.js';

/**
 * Real projection loop and frames on a hand-cranked 60 Hz clock; records
 * plane writes and render calls. With `loop: false` no focus fade runs the
 * projection loop: the still is served by its own events and timer, on the
 * same clock (`t.mock.timers`).
 */
function harness(t, runtime, { loop = true } = {}) {
  let clock = 1_000_000;
  const queue = [];
  const original = {
    now: performance.now,
    dateNow: Date.now,
    request: globalThis.requestAnimationFrame,
    cancel: globalThis.cancelAnimationFrame,
    document: globalThis.document,
  };
  performance.now = () => clock;
  Date.now = () => clock;
  globalThis.requestAnimationFrame = (step) => queue.push(step);
  globalThis.cancelAnimationFrame = () => queue.splice(0);
  // The pixels a decoded still hashes to (frames.js projectionFrameSignature).
  let picture = new Uint8ClampedArray([0, 0, 0, 255]);
  const ctx = new Proxy(
    {},
    {
      get: (_, key) =>
        key === 'createLinearGradient'
          ? () => ({ addColorStop() {} })
          : key === 'getImageData'
            ? () => ({ data: picture })
            : () => {},
      set: () => true,
    },
  );
  globalThis.document = {
    hidden: false,
    createElement: () => ({ getContext: () => ctx }),
  };
  // A frame request never answers: a refresh stays in flight.
  t.mock.method(globalThis, 'fetch', () => new Promise(() => {}));
  if (!loop) t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    performance.now = original.now;
    Date.now = original.dateNow;
    globalThis.requestAnimationFrame = original.request;
    globalThis.cancelAnimationFrame = original.cancel;
    if (original.document === undefined) delete globalThis.document;
    else globalThis.document = original.document;
  });

  const state = {
    _viewer: {},
    _enabled: true,
    _showProjection: true,
    _projectionRaf: 0,
    _projectionEntities: [],
    _healthById: new Map([
      ['cam-1', { status: 'offline', message: 'offline' }],
    ]),
    _activeCameraId: 'cam-1',
  };
  const record = {
    camera: { id: 'cam-1', name: 'X', city: 'Y' },
    projection: {
      mode: 'image',
      video: null,
      ctx,
      canvas: {},
      image: {},
      imageLoading: true,
      imageReady: false,
      drawnImageStamp: -1,
      lastImageRefreshAt: clock,
      canvasStamp: 0,
      plane: { id: 'p', show: true },
      ...runtime,
    },
  };
  const written = [];
  const renders = [];
  const parts = {
    model: {
      projectionLoopIsNeeded: () => loop,
      projectionWorkIsNeeded: () => !loop,
      isVideoFeedCamera: () => false,
      safeNumber: (v, f) => (Number.isFinite(v) ? v : f),
    },
    rendering: { refreshCctvFocusStyles() {} },
    selection: { getActiveRecord: () => record },
    drawSets: { writePlane: (plane) => written.push(plane.source) },
  };
  parts.frames = createFrames({
    state,
    services: {},
    parts,
    source: { getFrameUrl: () => '/frame' },
  });
  parts.projection = createProjection({
    state,
    services: {
      render: {
        holdContinuousRender: (owner) => renders.push(['hold', owner]),
        releaseContinuousRender: (owner) => renders.push(['release', owner]),
        governorRequestRender: (owner) => renders.push(['request', owner]),
      },
    },
    parts,
    source: {},
  });
  return {
    projection: parts.projection,
    runtime: record.projection,
    written,
    renders,
    /** A still decoded with `pixels`, as the image's onload in projection.js. */
    decode(pixels) {
      picture = Uint8ClampedArray.from(pixels);
      record.projection.imageLoading = false;
      record.projection.imageReady = true;
      record.projection.imageStamp = Date.now();
      parts.projection.stillSettled(record.projection);
    },
    /** Run `seconds` of 60 Hz animation frames (and timers due meanwhile). */
    run(seconds) {
      for (let i = 0; i < 60 * seconds; i++) {
        clock += 1000 / 60;
        if (!loop) t.mock.timers.tick(1000 / 60);
        queue.shift()?.();
      }
    },
    /** Frames asked of the animation loop and not yet run. */
    pendingFrames: () => queue.length,
    /** One animation frame, the clock where it is. */
    frame: () => queue.shift()?.(),
  };
}

test('stills reach the plane with no render asked by the projection loop', (t) => {
  // A camera whose first still is pending: its placeholder is repainted and
  // swapped onto the plane about once a second.
  const h = harness(t);
  h.projection.startProjectionLoop();
  h.run(5);
  assert.ok(h.written.length >= 3, 'the placeholder reaches the plane');
  assert.ok(h.written.every((source) => source.canvas));
  h.decode([10, 20, 30, 255]);
  h.written.length = 0;
  h.run(2);
  assert.equal(h.written.length, 1, 'the decoded still replaces it once');
  // The next fetch starts at 10 s; the still stays as it is meanwhile.
  h.written.length = 0;
  h.run(4);
  assert.deepEqual(h.written, [], 'an unchanged still is not written again');
  h.decode([10, 20, 30, 255]);
  h.run(2);
  assert.deepEqual(h.written, [], 'nor the same picture decoded anew');
  h.decode([40, 50, 60, 255]);
  h.run(2);
  assert.equal(h.written.length, 1, 'a new picture is written once');
  assert.ok(h.written[0].canvas);
  // The plane's set asks for the frames a new canvas needs: 'a quad given
  // another canvas asks for the frames that bind it, then none' in
  // src/render/cesium/draw.test.mjs.
  assert.deepEqual(h.renders, []);
});

test('a video feed is left to the renderer; failing over, the still reaches the plane', (t) => {
  const video = { readyState: 0, videoWidth: 0, videoHeight: 0 };
  const h = harness(t, {
    mode: 'video',
    video,
    plane: { id: 'p', show: true, source: { video } },
  });
  h.projection.startProjectionLoop();
  h.run(2);
  assert.deepEqual(h.written, [], 'the loop leaves the video on the plane');
  // As the feed's onFailure in projection.js does.
  h.runtime.video = null;
  h.runtime.mode = 'image';
  h.projection.setPlaneSource(h.runtime, { canvas: h.runtime.canvas });
  h.written.length = 0;
  h.run(2);
  assert.ok(h.written.length > 0, 'a repainted still is swapped on');
  assert.ok(
    h.written.every(
      (source) => source.canvas && source.canvas !== h.runtime.canvas,
    ),
  );
  h.decode([10, 20, 30, 255]);
  h.written.length = 0;
  h.run(2);
  assert.equal(h.written.length, 1, 'the decoded still replaces it once');
  h.written.length = 0;
  h.run(2);
  assert.deepEqual(h.written, [], 'and stays');
  assert.deepEqual(h.renders, []);
});

test('with no projection loop, stills reach the plane on their own timer as in the loop', (t) => {
  const h = harness(t, {}, { loop: false });
  h.projection.startProjectionLoop();
  assert.equal(h.pendingFrames(), 1, 'its first service waits for a frame');
  h.run(1 / 60);
  assert.equal(h.pendingFrames(), 0, 'then no animation frame is asked for');
  h.run(5);
  assert.ok(h.written.length >= 3, 'the placeholder reaches the plane');
  assert.ok(h.written.every((source) => source.canvas));
  h.decode([10, 20, 30, 255]);
  h.written.length = 0;
  h.run(2);
  assert.equal(h.written.length, 1, 'the decoded still replaces it once');
  h.written.length = 0;
  h.run(4);
  assert.deepEqual(h.written, [], 'an unchanged still is not written again');
  h.decode([10, 20, 30, 255]);
  h.run(2);
  assert.deepEqual(h.written, [], 'nor the same picture decoded anew');
  h.decode([40, 50, 60, 255]);
  h.run(2);
  assert.equal(h.written.length, 1, 'a new picture is written once');
  assert.ok(h.written[0].canvas);
  assert.equal(h.pendingFrames(), 0);
  assert.deepEqual(h.renders, []);
  h.projection.stopProjectionLoop();
});

test('with no projection loop, the placeholder and swaps keep the loop timing', async (t) => {
  // The loop repainted a pending camera's placeholder every 750 ms and
  // swapped it on at most once a second: the timer asks for the frame its
  // time falls in, and swaps on the very frames the loop did.
  const writesAt = async (loop) => {
    const h = harness(t, {}, { loop });
    h.projection.startProjectionLoop();
    await Promise.resolve();
    const at = h.written.map(() => 0);
    for (let i = 0; i < 60 * 6; i++) {
      const before = h.written.length;
      h.run(1 / 60);
      if (h.written.length > before) at.push(i);
    }
    h.projection.stopProjectionLoop();
    t.mock.timers.reset();
    return at;
  };
  const byLoop = await writesAt(true);
  const byTimer = await writesAt(false);
  assert.ok(byLoop.length >= 6);
  assert.deepEqual(byTimer, byLoop);
});

test('a swap that falls due while the service pass runs is timed, not dropped', async (t) => {
  // The clock moves on 1 ms at every read, so each check in a pass would
  // see a later time than the one before it. The drawn still's swap
  // cooldown ends 2 ms after the pass starts: the pass declines it, and
  // must time it, not wait for the next refresh 10 s on.
  const T0 = 5_000_000;
  const h = harness(
    t,
    {
      image: {},
      imageLoading: false,
      imageReady: true,
      imageStamp: 5,
      drawnImageStamp: 5,
      lastImageRefreshAt: T0,
      canvasStamp: 2,
      lastSwappedCanvasStamp: 1,
      lastTextureSwapAt: T0 - 998,
    },
    { loop: false },
  );
  let clock = T0;
  Date.now = () => clock++;
  h.projection.serviceStill();
  assert.deepEqual(h.written, [], 'the swap cooldown has not ended');
  // Its timer asks for a frame, which swaps.
  for (let ms = 0; ms < 10 && !h.written.length; ms++) {
    t.mock.timers.tick(1);
    h.frame();
  }
  assert.equal(h.written.length, 1, 'swapped once its cooldown ended');
  assert.ok(h.written[0].canvas);
  assert.ok(clock < T0 + 50, 'within milliseconds, not at the next refresh');
  h.projection.stopProjectionLoop();
});
