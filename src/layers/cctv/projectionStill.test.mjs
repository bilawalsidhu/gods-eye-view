import test from 'node:test';
import assert from 'node:assert/strict';
import { createCctvLayer } from './index.js';
import { createProjection } from './projection.js';
import { createFrames } from './frames.js';
import { createModel } from './model.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { framePortFor } from '../../testSupport/fakeFramePort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';
import { bindRenderer } from '../../render/rendererOf.js';
import * as governor from '../../renderGovernor.js';

/** Pixels standing for what a canvas holds, so different frames differ. */
function pixelsOf(content) {
  let hash = 7;
  for (const ch of String(content ?? ''))
    hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return new Uint8ClampedArray([
    hash & 255,
    (hash >> 8) & 255,
    (hash >> 16) & 255,
    255,
  ]);
}

/**
 * Canvases whose 2D contexts keep what each holds as a name (`content`),
 * not a reference: 'blank' once cleared, 'placeholder' once its text is
 * painted, `image:<src>` once an image is drawn, and a copy of another
 * canvas takes that canvas's name as it is then. Each copy of a canvas onto
 * another (a texture swap) is logged, with its time (`copies`). Painting
 * the placeholder or drawing an image calls `onPaint`, once, with
 * 'placeholder' or 'image' (a test's drawing time).
 */
function createMockCanvasTracker() {
  const copies = [];
  const tracker = { copies, onPaint: null };
  const contextFor = (canvas) =>
    new Proxy(
      {},
      {
        get: (_, key) => {
          switch (key) {
            case 'createLinearGradient':
              // Only the placeholder paints a gradient: its paint begins.
              return () => {
                tracker.onPaint?.('placeholder');
                return { addColorStop() {} };
              };
            case 'getImageData':
              return () => ({ data: pixelsOf(canvas.content) });
            case 'measureText':
              return () => ({
                width: 20,
                actualBoundingBoxAscent: 10,
                actualBoundingBoxDescent: 3,
              });
            case 'clearRect':
              return () => {
                canvas.content = 'blank';
              };
            case 'fillText':
              return () => {
                canvas.content = 'placeholder';
              };
            case 'drawImage':
              return (from) => {
                if (!from?.isMockCanvas) {
                  canvas.content = `image:${from?.src ?? ''}`;
                  tracker.onPaint?.('image');
                  return;
                }
                canvas.content = from.content;
                canvas.copiedFrom = from;
                copies.push({ at: Date.now(), from, shows: from.content });
              };
            default:
              return () => {};
          }
        },
        set: () => true,
      },
    );
  return Object.assign(tracker, {
    makeCanvas() {
      const canvas = {
        isMockCanvas: true,
        width: 0,
        height: 0,
        content: 'blank',
        copiedFrom: null,
      };
      const ctx = contextFor(canvas);
      canvas.getContext = () => ctx;
      return canvas;
    },
  });
}

function makeFakeVideo() {
  const video = new EventTarget();
  Object.assign(video, {
    muted: false,
    playsInline: false,
    crossOrigin: '',
    preload: '',
    paused: true,
    ended: false,
    readyState: 0,
    videoWidth: 0,
    videoHeight: 0,
    src: '',
    pause() {
      video.paused = true;
    },
    play() {
      video.paused = false;
      return Promise.resolve();
    },
    load() {},
    removeAttribute(attr) {
      if (attr === 'src') video.src = '';
    },
    requestVideoFrameCallback: () => 1,
    cancelVideoFrameCallback() {},
  });
  return video;
}

function makeLayerServices(overrides = {}) {
  return {
    overlays: {
      clearOverlaySource: () => {},
      hitTestWorldOverlay: () => null,
      setOverlayEntries: () => {},
      setOverlaySourceVisible: () => {},
      setSurfaceBracketMaskQuad: () => {},
      registerWorldOverlayPaintLane: () => ({
        setActive: () => {},
        requestPaint: () => {},
        unregister: () => {},
      }),
      keyholeAlpha: () => 1,
    },
    render: governor,
    activation: {
      CCTV_ACTIVATION_RESULT: {
        ACTIVATED: 'activated',
        UNCHANGED: 'unchanged',
        NOT_FOUND: 'not-found',
      },
      activateCctvCameraFromWorldClick: () => {},
    },
    picking: {
      resolvePickId: () => null,
      findPickOwner: () => null,
      registerPickOwner: () => {},
      unregisterPickOwner: () => {},
      registerClickClaim: () => {},
      unregisterClickClaim: () => {},
      clickCard: () => null,
      isOwnedByOtherLayer: () => false,
      isUnderOtherCard: () => false,
    },
    focus: {
      focusNowMs: (now) => now,
      getFocusTarget: () => null,
      focusPassIsNeeded: () => false,
      advanceSpriteFocus: () => ({
        factor: 1,
        active: false,
        transitioning: false,
      }),
      focusAlphaNeedsWrite: () => false,
      onFocusTargetAppear: () => () => {},
    },
    terrain: {
      resolveEllipsoidalGround: () => 0,
      geoidUndulationAt: () => 0,
    },
    mesh: {
      sampleMeshFloor: () => null,
      sampleMeshFloorCells: async () => new Map(),
      cachedMeshFloor: () => null,
      resetMeshFloorCache: () => {},
    },
    ground: {
      resolveGroundPriors: async () => null,
      resolveGroundFloorCells: async () => new Map(),
      cachedGroundFloor: () => null,
      floorAltitudeM: () => 0,
      warmGroundFloor: async () => {},
    },
    credits: {
      addDataCredit: () => {},
      removeDataCredit: () => {},
      syncLayerCredits: () => {},
    },
    locations: { CITY_POIS: {} },
    context: {
      selectEntityContext: () => {},
      clearSelectedEntityContextForLayer: () => {},
    },
    sprites: { spriteDrawOrder: () => 0 },
    ...overrides,
  };
}

/**
 * Frame requests that wait for the test to answer them, and images that
 * decode when the test says: nothing settles on its own.
 */
function explicitStills() {
  const requests = [];
  const images = [];
  const created = [];
  let blobs = 0;
  /** `landed(src)` hears each image given a source. */
  const hooks = { landed: null };
  class FakeImage {
    constructor() {
      this.naturalWidth = 1280;
      this.naturalHeight = 720;
      this._src = '';
      images.push(this);
    }
    set src(value) {
      this._src = value;
      if (value) hooks.landed?.(value);
    }
    get src() {
      return this._src;
    }
  }
  return {
    FakeImage,
    hooks,
    requests,
    images,
    created,
    fetch: (url, { signal } = {}) => {
      const request = { url, signal };
      request.promise = new Promise((resolve, reject) => {
        Object.assign(request, { resolve, reject });
      });
      requests.push(request);
      return request.promise;
    },
    createObjectURL: () => {
      const url = `blob:still-${++blobs}`;
      created.push(url);
      return url;
    },
    revokeObjectURL: () => {},
    /** A frame response whose bytes are `body` (the request's URL, say). */
    response: (body) => {
      const bytes = Promise.resolve(new TextEncoder().encode(body));
      return {
        ok: true,
        headers: { get: () => 'image/jpeg' },
        arrayBuffer: () => bytes,
        bytes,
      };
    },
  };
}

/**
 * A CCTV layer over `count` still cameras whose frame requests and image
 * decodes wait for the test (`explicitStills`), on a fake clock: `Date.now`
 * is `now()`, and timers run only when the test moves the clock (`tick`,
 * `advance`). Animation frames run only when the test draws one (`frame`,
 * and after each `advance` while the page shows), so a timer and the next
 * frame can be told apart. A focus pass is needed (the projection loop
 * runs) while `focus.on`.
 */
async function stillsLayer(t, { count = 1, focus = { on: false } } = {}) {
  const originalDocument = globalThis.document;
  const originalImage = globalThis.Image;
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;

  const frames = new Map();
  let frameIds = 0;
  globalThis.requestAnimationFrame = (cb) => {
    frames.set(++frameIds, cb);
    return frameIds;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  /** One animation frame: the callbacks asked for before it run. */
  const frame = () => {
    const due = [...frames.values()];
    frames.clear();
    for (const cb of due) cb(fakeNow);
  };

  const tracker = createMockCanvasTracker();
  const stills = explicitStills();
  const documentListeners = new Map();
  globalThis.document = {
    hidden: false,
    addEventListener: (type, fn) => documentListeners.set(type, fn),
    removeEventListener: (type, fn) => {
      if (documentListeners.get(type) === fn) documentListeners.delete(type);
    },
    createElement: (tag) => (tag === 'canvas' ? tracker.makeCanvas() : {}),
  };
  globalThis.Image = stills.FakeImage;
  globalThis.fetch = stills.fetch;
  URL.createObjectURL = stills.createObjectURL;
  URL.revokeObjectURL = stills.revokeObjectURL;

  let fakeNow = 100_000;
  t.mock.method(Date, 'now', () => fakeNow);
  // No timer runs unless the test says so (init's ground-prior wait, the
  // still's refresh timer).
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  /** How long painting each kind takes (ms): the clock moves on by it. */
  const paintMs = { placeholder: 0, image: 0 };
  tracker.onPaint = (kind) => {
    const ms = paintMs[kind];
    if (!ms) return;
    fakeNow += ms;
    t.mock.timers.tick(ms);
  };

  const viewer = {
    isDestroyed: () => false,
    scene: {
      canvas: { clientWidth: 1200, clientHeight: 800, style: {} },
      requestRender() {},
    },
  };
  const camera = fakeCameraPort({
    pose: {
      lat: 30.27,
      lon: -97.74,
      height: 1_000,
      position: { x: -742_000, y: -5_462_000, z: 3_198_000 },
      direction: { x: 0, y: 0, z: -1 },
      right: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 1, z: 0 },
      fovy: Math.PI / 3,
      aspectRatio: 1.5,
    },
  });
  const { unbind } = bindFakeDraw(viewer, { camera: camera.port });
  const { input } = fakeInput(viewer);
  let layer = null;
  t.after(() => {
    layer?.destroy(viewer);
    input.destroy();
    unbind();
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalImage === undefined) delete globalThis.Image;
    else globalThis.Image = originalImage;
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  const cameras = Array.from({ length: count }, (_, i) => ({
    id: `still-${i}`,
    name: `Still ${i}`,
    city: 'Austin',
    lat: 30.27 + i * 0.0005,
    lon: -97.74,
    headingDeg: 90,
    pitchDeg: -10,
    fovDeg: 60,
    rangeM: 200,
    mountHeightM: 12,
    feedType: 'image',
    groundElevationM: 150,
  }));
  layer = createCctvLayer({
    services: (() => {
      const services = makeLayerServices();
      services.focus.focusPassIsNeeded = () => focus.on;
      return services;
    })(),
    source: {
      getCatalog: async () => ({ sources: cameras }),
      getHealth: async () => ({}),
      getFrameUrl: (cam) => `/api/cctv/frame/${cam.id}`,
      getMediaUrl: () => null,
    },
  });
  await layer.init(viewer);
  layer.enable(viewer);

  const planeOf = (id) => layer._cctvDrawnForTest().planes[`cctv-${id}-plane`];
  /** Answer every frame request; each lands in its image, which decodes. */
  const answerFrames = async () => {
    while (stills.requests.length) {
      const request = stills.requests.shift();
      const landed = new Promise((resolve) => {
        stills.hooks.landed = resolve;
      });
      request.resolve(stills.response(request.url));
      const src = await landed;
      stills.images.find((img) => img.src === src).onload?.();
    }
  };

  /** Move the clock on, running the timers due meanwhile: no frame. */
  const tick = (ms) => {
    fakeNow += ms;
    t.mock.timers.tick(ms);
  };
  /** `tick`, then draw a frame if the page shows. */
  const advance = (ms) => {
    tick(ms);
    if (!globalThis.document.hidden) frame();
  };
  /** The request for a camera's frame, oldest first, and not yet answered. */
  const requestFor = (id) =>
    stills.requests.find((r) => r.url.startsWith(`/api/cctv/frame/${id}?`));
  /**
   * Answer a camera's request: its bytes (`body`, else its URL, new each
   * time) land in an image, not decoded.
   */
  const answer = async (id, body) => {
    const request = requestFor(id);
    assert.ok(request, `a request for ${id}`);
    stills.requests.splice(stills.requests.indexOf(request), 1);
    const landed = new Promise((resolve) => {
      stills.hooks.landed = resolve;
    });
    request.resolve(stills.response(body ?? request.url));
    const src = await landed;
    return stills.images.find((img) => img.src === src);
  };
  /** Answer a camera's request with the bytes of the frame it shows. */
  const answerUnchanged = async (id, body) => {
    const request = requestFor(id);
    assert.ok(request, `a request for ${id}`);
    stills.requests.splice(stills.requests.indexOf(request), 1);
    request.resolve(stills.response(body));
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  /** Fail a camera's request, as a 5xx answer does. */
  const fail = async (id) => {
    const request = requestFor(id);
    assert.ok(request, `a request for ${id}`);
    stills.requests.splice(stills.requests.indexOf(request), 1);
    request.resolve({ ok: false, status: 503, headers: { get: () => null } });
    await request.promise;
    await Promise.resolve();
    await Promise.resolve();
  };
  /** Pick a camera, answer and decode its frame, and draw a frame. */
  const visit = async (id) => {
    layer.setActiveCamera(id);
    (await answer(id)).onload();
    frame();
  };
  return {
    layer,
    tracker,
    stills,
    planeOf,
    answerFrames,
    tick,
    advance,
    frame,
    pendingFrames: () => frames.size,
    paintMs,
    answer,
    answerUnchanged,
    fail,
    visit,
    now: () => fakeNow,
    /** Hide or show the page, as the browser tells the layer. */
    setPageHidden(hidden) {
      globalThis.document.hidden = hidden;
      documentListeners.get('visibilitychange')?.();
    },
  };
}

/**
 * What a camera's plane shows: what was copied into the buffer it was last
 * swapped, as it was at the copy (`image:<src>`, 'placeholder'); null
 * before its first swap.
 */
function planeContent(h, id) {
  const buffer = h.planeOf(id)?.source?.canvas;
  return buffer?.copiedFrom ? buffer.content : null;
}

/** `planeContent`, any image as 'image'. */
function planeShows(h, id) {
  const content = planeContent(h, id);
  return content?.startsWith('image:') ? 'image' : content;
}

/** When a camera's plane was swapped, ms after `since`. */
function swapsOf(h, id, since) {
  const staging = h.planeOf(id)?.source?.canvas?.copiedFrom;
  return h.tracker.copies
    .filter((copy) => copy.from === staging)
    .map((copy) => copy.at - since);
}

test('a still decoded before the first frame after its activation is on its first swap', async (t) => {
  const h = await stillsLayer(t, { count: 2 });
  h.layer.setActiveCamera('still-1');
  assert.equal(h.pendingFrames(), 1, 'its first service waits for a frame');
  const sources = [];
  (await h.answer('still-1')).onload();
  assert.equal(planeShows(h, 'still-1'), null, 'nothing is swapped yet');

  h.frame();
  sources.push(h.planeOf('still-1').source.canvas);
  assert.equal(
    planeShows(h, 'still-1'),
    'image',
    'the first swap is the frame',
  );
  assert.equal(h.pendingFrames(), 0, 'one frame, then its events');
  h.advance(1_000);
  assert.equal(h.planeOf('still-1').source.canvas, sources[0], 'and stays');
});

test('a still decoded after the first frame after its activation waits out the swap cooldown, as the loop did', async (t) => {
  const h = await stillsLayer(t, { count: 2 });
  h.layer.setActiveCamera('still-1');
  h.frame();
  const first = h.planeOf('still-1').source.canvas;
  assert.equal(planeShows(h, 'still-1'), 'placeholder', 'the placeholder');

  h.advance(100);
  (await h.answer('still-1')).onload();
  assert.equal(h.planeOf('still-1').source.canvas, first, 'in its cooldown');
  h.advance(899);
  assert.equal(h.planeOf('still-1').source.canvas, first, 'still waiting');
  h.advance(1);
  assert.notEqual(h.planeOf('still-1').source.canvas, first, 'swapped');
  assert.equal(planeShows(h, 'still-1'), 'image', 'a second after the first');
  assert.equal(h.pendingFrames(), 0);
});

test("the active still's timer stops while the page is hidden and starts again when it shows", async (t) => {
  const h = await stillsLayer(t, { count: 1 });
  // Timers that run while the page is hidden.
  const ranHidden = [];
  const mockedSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) =>
    mockedSetTimeout(
      (...args) => {
        if (globalThis.document.hidden) ranHidden.push(ms);
        return fn(...args);
      },
      ms,
      ...rest,
    );
  t.after(() => {
    globalThis.setTimeout = mockedSetTimeout;
  });
  await h.visit('still-0');
  const asked = () =>
    h.stills.requests.filter((r) =>
      r.url.startsWith('/api/cctv/frame/still-0?'),
    ).length;
  h.advance(10_000);
  assert.equal(asked(), 1, 'its refresh runs on its timer while shown');
  await h.answerFrames();

  h.setPageHidden(true);
  h.advance(60_000);
  assert.equal(asked(), 0, 'no refresh while the page is hidden');
  assert.deepEqual(ranHidden, [], 'no timer serves the still while hidden');

  h.setPageHidden(false);
  await Promise.resolve();
  h.advance(0);
  assert.equal(asked(), 1, 'the overdue refresh runs once the page shows');
  await h.answerFrames();
  h.advance(10_000);
  assert.equal(asked(), 1, 'and its timer goes on');
});

test('a still decoded between a deadline and the next frame is drawn and swapped on that frame', async (t) => {
  const h = await stillsLayer(t);
  const T0 = h.now();
  h.layer.setActiveCamera('still-0');
  h.frame();
  assert.equal(planeShows(h, 'still-0'), 'placeholder');
  // The placeholder is repainted at 750 ms; its swap waits for 1 s.
  h.advance(750);
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0]);
  // The swap's time passes between frames: nothing is swapped off a frame.
  h.tick(250);
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0]);
  assert.equal(h.pendingFrames(), 1, 'the next frame is asked for');
  h.tick(2);
  (await h.answer('still-0')).onload();
  assert.equal(h.pendingFrames(), 1, 'the landing asks for no other frame');
  h.tick(9);
  h.frame();
  assert.equal(planeShows(h, 'still-0'), 'image', 'that frame swaps the still');
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0, 1_011]);
});

test('a placeholder repaint that takes time leaves its swap deadline where it was: the still decoded after it waits out the cooldown, as the tick did', async (t) => {
  const h = await stillsLayer(t);
  const T0 = h.now();
  h.layer.setActiveCamera('still-0');
  h.frame();
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0]);
  // Its repaint at 750 ms takes 8 ms; the swap is due at 1 s all the same.
  h.paintMs.placeholder = 8;
  h.advance(750);
  assert.equal(h.now() - T0, 758);
  h.tick(242);
  h.frame();
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0, 1_000], 'swapped at 1 s');
  // A still decoded just after waits for the next swap, at 2 s.
  h.tick(2);
  (await h.answer('still-0')).onload();
  h.tick(14);
  h.frame();
  assert.equal(planeShows(h, 'still-0'), 'placeholder', 'in its cooldown');
  h.advance(983);
  assert.equal(planeShows(h, 'still-0'), 'placeholder', 'not before 2 s');
  h.advance(1);
  assert.equal(planeShows(h, 'still-0'), 'image');
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0, 1_000, 2_000]);
});

test('a swap that falls due while a still is drawn is made on that frame, as the tick did', async (t) => {
  const h = await stillsLayer(t);
  const T0 = h.now();
  h.layer.setActiveCamera('still-0');
  h.frame();
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0]);
  h.advance(750);
  // Decoded at 998 ms; drawing it (its signature, then the canvas) takes
  // 4 ms, past the 1 s swap cooldown.
  h.paintMs.image = 2;
  h.tick(248);
  (await h.answer('still-0')).onload();
  h.frame();
  assert.equal(h.now() - T0, 1_002);
  assert.equal(planeShows(h, 'still-0'), 'image', 'swapped on that frame');
  h.tick(14);
  h.frame();
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0, 1_002]);
});

test('a still decoded, another camera picked before the next frame, and a failed refresh back on it leave the placeholder, as the tick did', async (t) => {
  const h = await stillsLayer(t, { count: 2 });
  h.layer.setActiveCamera('still-0');
  h.frame();
  assert.equal(planeShows(h, 'still-0'), 'placeholder');
  // Decoded in its swap cooldown; before the next frame another camera is
  // picked, then this one again, and its forced refresh fails.
  h.tick(100);
  (await h.answer('still-0')).onload();
  h.layer.setActiveCamera('still-1');
  h.layer.setActiveCamera('still-0');
  await h.fail('still-0');
  h.advance(1_000);
  assert.equal(
    planeShows(h, 'still-0'),
    'placeholder',
    'the still the tick never drew is not shown',
  );
  h.advance(10_000);
  await h.fail('still-0');
  h.advance(1_000);
  assert.equal(planeShows(h, 'still-0'), 'placeholder', 'nor after another');
});

test('a still landing while the page is hidden reaches the plane on the first frame after it shows; the next waits out the cooldown from there', async (t) => {
  const h = await stillsLayer(t);
  const T0 = h.now();
  await h.visit('still-0');
  const first = planeContent(h, 'still-0');
  assert.match(first, /^image:/);
  h.advance(10_000);
  h.setPageHidden(true);
  h.advance(9_500);
  (await h.answer('still-0')).onload();
  assert.equal(planeContent(h, 'still-0'), first, 'untouched while hidden');
  assert.equal(h.pendingFrames(), 0, 'no frame is asked for while hidden');
  h.tick(400);
  h.setPageHidden(false);
  assert.equal(planeContent(h, 'still-0'), first, 'untouched until a frame');
  h.frame();
  const second = planeContent(h, 'still-0');
  assert.match(second, /^image:/);
  assert.notEqual(second, first, 'the first frame after it shows swaps it');
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0, 19_900]);

  // The next refresh, at 20 s, decodes at once: it waits out the swap
  // cooldown from the frame that showed the page.
  h.advance(100);
  (await h.answer('still-0')).onload();
  h.frame();
  h.advance(899);
  assert.equal(planeContent(h, 'still-0'), second, 'in its cooldown');
  h.advance(1);
  assert.notEqual(planeContent(h, 'still-0'), second);
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0, 19_900, 20_900]);
});

test('while the projection loop runs, its tick is the one still presentation a frame', async (t) => {
  const focus = { on: true };
  const h = await stillsLayer(t, { focus });
  const T0 = h.now();
  const paints = [];
  const onPaint = h.tracker.onPaint;
  h.tracker.onPaint = (kind) => {
    paints.push([h.now() - T0, kind]);
    onPaint(kind);
  };
  h.layer.setActiveCamera('still-0');
  assert.equal(h.pendingFrames(), 1, 'one frame: the tick');
  (await h.answer('still-0')).onload();
  assert.equal(h.pendingFrames(), 1, 'the landing asks for no other');
  h.frame();
  assert.equal(planeShows(h, 'still-0'), 'image');
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0], 'swapped once');
  // The still is drawn once (its signature, then the canvas), not twice.
  assert.deepEqual(paints, [
    [0, 'image'],
    [0, 'image'],
  ]);
  assert.equal(h.pendingFrames(), 1, "the tick's next frame only");
  h.advance(10_000);
  (await h.answer('still-0')).onload();
  assert.equal(h.pendingFrames(), 1);
  h.frame();
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0, 10_000]);
  assert.equal(paints.length, 4);
});

test("the projection loop's tick draws and swaps no still while the page is hidden", async (t) => {
  const focus = { on: true };
  const h = await stillsLayer(t, { focus });
  const T0 = h.now();
  await h.visit('still-0');
  const first = planeContent(h, 'still-0');
  assert.match(first, /^image:/);
  h.advance(10_000);
  (await h.answer('still-0')).onload();
  h.setPageHidden(true);
  // A frame already asked for runs after the page hid.
  assert.equal(h.pendingFrames(), 1);
  h.tick(1_000);
  h.frame();
  assert.equal(planeContent(h, 'still-0'), first, 'untouched while hidden');
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0]);
  h.setPageHidden(false);
  h.frame();
  assert.notEqual(planeContent(h, 'still-0'), first, 'swapped once shown');
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0, 11_000]);
});

test('the tick that ends the projection loop serves the still, and its timer serves it after', async (t) => {
  const focus = { on: true };
  const h = await stillsLayer(t, { focus });
  const T0 = h.now();
  h.layer.setActiveCamera('still-0');
  h.frame();
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0]);
  h.advance(16);
  focus.on = false;
  h.advance(16);
  assert.equal(h.pendingFrames(), 0, 'the loop has stopped');
  // The placeholder is repainted at 750 ms and swapped at 1 s, as the tick
  // did.
  h.advance(718);
  h.advance(250);
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0, 1_000]);
  assert.equal(h.pendingFrames(), 0);
});

test('a frame asked for before the page hid does nothing when it runs hidden', async (t) => {
  const h = await stillsLayer(t);
  const T0 = h.now();
  await h.visit('still-0');
  const first = planeContent(h, 'still-0');
  h.advance(10_000);
  (await h.answer('still-0')).onload();
  assert.equal(h.pendingFrames(), 1, 'its landing asks for a frame');
  h.setPageHidden(true);
  h.tick(10_000);
  h.frame();
  assert.equal(planeContent(h, 'still-0'), first, 'nothing drawn or swapped');
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0]);
  assert.equal(h.stills.requests.length, 0, 'no refresh asked for');
  h.tick(60_000);
  assert.equal(h.pendingFrames(), 0, 'nor any frame or timer after it');
  h.setPageHidden(false);
  h.frame();
  assert.notEqual(planeContent(h, 'still-0'), first, 'the first frame shown');
  assert.deepEqual(swapsOf(h, 'still-0', T0), [0, 80_000]);
});

test('a refresh answered with the same bytes, or failing, keeps the still refreshing', async (t) => {
  const h = await stillsLayer(t);
  const asked = () => h.stills.requests.length;
  h.layer.setActiveCamera('still-0');
  (await h.answer('still-0', 'one picture')).onload();
  h.frame();
  h.advance(10_000);
  assert.equal(asked(), 1, 'its refresh is asked for');
  await h.answerUnchanged('still-0', 'one picture');
  h.advance(10_000);
  assert.equal(asked(), 1, 'the same bytes: the next is asked for');
  await h.fail('still-0');
  h.advance(10_000);
  assert.equal(asked(), 1, 'a 503: the next is asked for');
});

test('parked ADJUST mode holds zero continuous render and requests frames on edits', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  governor._resetRenderGovernorForTest();
  const scene = {
    requestRenderMode: true,
    canvas: { clientWidth: 1200, clientHeight: 800, style: {} },
    screenSpaceCameraController: { enableInputs: true },
    renderRequests: 0,
    requestRender() {
      this.renderRequests += 1;
    },
  };
  const framePort = framePortFor(scene);
  governor.installRenderGovernor(framePort);

  const originalDocument = globalThis.document;
  const originalImage = globalThis.Image;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.document = {
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
    createElement: () => ({ width: 0, height: 0, getContext: () => null }),
  };
  globalThis.Image = class {};
  // The still's first service waits for a frame this test never draws.
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};

  const viewer = { isDestroyed: () => false, scene };
  const camera = fakeCameraPort({
    pose: {
      lat: 30.27,
      lon: -97.74,
      height: 1_000,
      position: { x: -742_000, y: -5_462_000, z: 3_198_000 },
      direction: { x: 0, y: 0, z: -1 },
      right: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 1, z: 0 },
      fovy: Math.PI / 3,
      aspectRatio: 1.5,
    },
  });
  const { unbind } = bindFakeDraw(viewer, {
    camera: camera.port,
    frame: framePort,
  });
  const { input } = fakeInput(viewer);
  let layer = null;
  t.after(() => {
    layer?.destroy(viewer);
    input.destroy();
    unbind();
    governor._resetRenderGovernorForTest();
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalImage === undefined) delete globalThis.Image;
    else globalThis.Image = originalImage;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  layer = createCctvLayer({
    services: makeLayerServices({ render: governor }),
    source: {
      getCatalog: async () => ({
        sources: [
          {
            id: 'cal-cam',
            name: 'Cal Cam',
            city: 'Austin',
            lat: 30.27,
            lon: -97.74,
            headingDeg: 90,
            pitchDeg: -10,
            fovDeg: 60,
            rangeM: 200,
            mountHeightM: 12,
            feedType: 'image',
            groundElevationM: 150,
          },
        ],
      }),
      getHealth: async () => ({}),
      getFrameUrl: () => '/api/cctv/frame/cal-cam',
      getMediaUrl: () => null,
    },
  });

  await layer.init(viewer);
  layer.enable(viewer);

  scene.renderRequests = 0;
  layer.setParams({ calibrationMode: true });
  assert.deepEqual(
    governor.getRenderGovernorDiagnostics().holds,
    [],
    'parked ADJUST mode must hold zero continuous renders',
  );
  assert.equal(governor.getRenderGovernorDiagnostics().mode, 'idle');
  assert.ok(
    scene.renderRequests > 0,
    'entering ADJUST requests an on-demand frame',
  );

  // Slider/numeric calibration edits request renders without holding continuous mode.
  const beforeEdit = scene.renderRequests;
  layer.setParams({ calibration: { patch: { headingDeg: 12 } } });
  assert.deepEqual(governor.getRenderGovernorDiagnostics().holds, []);
  assert.ok(scene.renderRequests > beforeEdit);

  const beforeReset = scene.renderRequests;
  layer.setParams({ calibration: { reset: true } });
  assert.deepEqual(governor.getRenderGovernorDiagnostics().holds, []);
  assert.ok(scene.renderRequests > beforeReset);

  layer.setParams({ calibrationMode: false });
  assert.deepEqual(governor.getRenderGovernorDiagnostics().holds, []);
  layer.destroy(viewer);
});

test("the video hold follows the video's events with no animation frame: play, pause, other holds, a frozen reload, a dock", (t) => {
  governor._resetRenderGovernorForTest();
  governor.setFrameRateCap(60);
  const scene = { requestRenderMode: true, requestRender() {} };
  const framePort = framePortFor(scene);
  governor.installRenderGovernor(framePort);

  const originalDocument = globalThis.document;
  const originalImage = globalThis.Image;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;

  const tracker = createMockCanvasTracker();
  let rafCalls = 0;
  globalThis.document = {
    hidden: false,
    createElement: (tag) =>
      tag === 'video' ? makeFakeVideo() : tracker.makeCanvas(),
  };
  globalThis.Image = class {};
  globalThis.requestAnimationFrame = () => ++rafCalls;
  globalThis.cancelAnimationFrame = () => {};

  const viewer = {};
  const unbind = bindRenderer(viewer, { frame: framePort });
  t.after(() => {
    unbind();
    governor._resetRenderGovernorForTest();
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalImage === undefined) delete globalThis.Image;
    else globalThis.Image = originalImage;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  const attached = [];
  const state = {
    _viewer: viewer,
    _enabled: true,
    _showProjection: true,
    _projectionRaf: 0,
    _projectionEntities: [],
    _streams: new Set(),
    _streamsPaused: false,
    _activeCameraId: 'vid-1',
    _openingCameraProvisional: false,
    _activeFocusStyleCount: 0,
    _cctvOverlayHost: {
      setEntries() {},
      setVisible() {},
      clearSource() {},
      setMaskQuad() {},
    },
    _projectionOverlayOwnerId: null,
  };
  const record = {
    camera: { id: 'vid-1', name: 'Live', feedType: 'hls' },
    frustumGeometry: { halfW: 10, halfH: 6 },
    frustumPositions: {
      mount: { x: 0, y: 0, z: 0 },
      capCenter: { x: 1, y: 0, z: 0 },
      tl: { x: 1, y: -1, z: 1 },
      tr: { x: 1, y: 1, z: 1 },
      br: { x: 1, y: 1, z: -1 },
      bl: { x: 1, y: -1, z: -1 },
      label: { x: 1, y: 0, z: 2 },
    },
    projection: null,
  };
  state._records = [record];
  state._recordById = new Map([['vid-1', record]]);

  const parts = {};
  parts.model = createModel({
    state,
    services: {
      focus: { getFocusTarget: () => null, focusPassIsNeeded: () => false },
    },
    parts,
    source: {},
  });
  parts.rendering = {
    refreshCctvFocusStyles: () => false,
    frustumCartesians: () => record.frustumPositions,
  };
  parts.selection = { getActiveRecord: () => record };
  parts.geometry = {
    computeFrustumGeometry: () => record.frustumGeometry,
    frustumFrameEcef: () => ({
      dir: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    }),
  };
  parts.ground = { groundAltFor: () => 0 };
  parts.drawSets = { writePlane() {}, removePlane() {} };
  parts.presentation = { notifyListeners() {} };
  parts.frames = {
    mediaUrlFor: () => '/api/cctv/media/vid-1.m3u8',
    paintProjectionPlaceholder() {},
    refreshProjectionImage() {},
  };
  parts.projection = createProjection({
    state,
    services: { render: governor },
    parts,
    source: {},
    attachVideo: (video, url, feedType, options) => {
      const handle = { video, url, feedType, options, dispose() {} };
      attached.push(handle);
      return handle;
    },
  });

  const held = () =>
    governor.getRenderGovernorDiagnostics().holds.includes('cctv-projection');

  const runtime = parts.projection.ensureProjectionRuntime(record);
  // A plane hidden while the page changed theme takes the new one as it shows.
  const { color } = runtime.plane.outline;
  runtime.plane.outline = { color: 'an older look', widthPx: 1 };
  parts.projection.setPlaneVisible(runtime, true);
  assert.deepEqual(runtime.plane.outline.color, color);
  parts.projection.startProjectionLoop();

  // Video starts playing with requestVideoFrameCallback support.
  const video = runtime.video;
  video.paused = false;
  video.readyState = 4;
  video.videoWidth = 1280;
  video.videoHeight = 720;
  video.dispatchEvent(new Event('loadedmetadata'));
  video.dispatchEvent(new Event('playing'));

  assert.equal(rafCalls, 0, 'playing video needs 0 rAF spin');
  assert.equal(
    held(),
    false,
    'alone with requestVideoFrameCallback, video holds nothing',
  );

  // Another owner holds the scene, updating at 15: onHoldsChange takes the
  // video hold at once, with no update rate of its own.
  governor.holdContinuousRender('satellites', { updateFps: 15 });
  assert.equal(
    held(),
    true,
    'event-driven video hold engages under another owner hold',
  );
  assert.equal(scene.targetFps, 60, 'no hold lowers the frame rate');
  assert.equal(rafCalls, 0, 'still 0 rAF spin');

  // Pausing video immediately drops the hold with 0 rAF.
  video.paused = true;
  video.dispatchEvent(new Event('pause'));
  assert.equal(held(), false, 'paused video drops cctv-projection hold');
  assert.equal(scene.targetFps, 60);
  assert.equal(rafCalls, 0, 'paused video spins 0 rAF');

  // Resuming video immediately restores the hold.
  video.paused = false;
  video.dispatchEvent(new Event('playing'));
  assert.equal(held(), true, 'resumed video restores hold');

  // HLS reload freeze frame drops the hold while frozen, then onVideo restores it.
  attached[0].options.onHold();
  assert.equal(runtime.frozen, true);
  assert.equal(held(), false, 'frozen HLS reload releases video hold');
  attached[0].options.onVideo();
  assert.equal(runtime.frozen, false);
  assert.equal(held(), true, 'onVideo restores video hold');

  // Releasing satellites drops the video hold again.
  governor.releaseContinuousRender('satellites');
  assert.equal(held(), false, 'video hold releases when other hold ends');

  // Dock consumer keeps shared decoder alive when projection hides, with 0 hold and 0 rAF.
  parts.projection.setVideoConsumer('dock', 'vid-1');
  state._showProjection = false;
  parts.projection.setPlaneVisible(runtime, false);
  parts.projection.pauseInactiveProjectionFeeds('vid-1');
  assert.equal(
    parts.projection.getActiveVideoElement(),
    video,
    'dock consumer retains shared video element while projection is hidden',
  );
  assert.equal(held(), false);
  assert.equal(rafCalls, 0);

  parts.projection.stopProjectionLoop();
});

/**
 * One still runtime on `createFrames`, its requests and decodes answered by
 * the test (`explicitStills`), on a fake clock.
 */
function frameRequestRig(t) {
  const stills = explicitStills();
  const originalImage = globalThis.Image;
  globalThis.Image = stills.FakeImage;
  t.mock.method(globalThis, 'fetch', stills.fetch);
  t.mock.method(URL, 'createObjectURL', stills.createObjectURL);
  t.mock.method(URL, 'revokeObjectURL', stills.revokeObjectURL);
  const clock = { now: 1_000_000 };
  t.mock.method(Date, 'now', () => clock.now);
  t.after(() => {
    if (originalImage === undefined) delete globalThis.Image;
    else globalThis.Image = originalImage;
  });
  const settled = [];
  const runtime = {
    mode: 'image',
    image: new stills.FakeImage(),
    imageLoading: false,
    imageReady: true,
    lastImageRefreshAt: 0,
    frameBytesKey: null,
  };
  const record = { camera: { id: 'c' }, projection: runtime };
  const frames = createFrames({
    state: { _viewer: {}, _activeCameraId: 'c', _healthById: new Map() },
    services: {},
    parts: {
      model: { safeNumber: (v, f) => (Number.isFinite(v) ? v : f) },
      projection: { stillSettled: (r) => settled.push(r) },
    },
    source: { getFrameUrl: () => '/frame' },
  });
  /** Ask for a frame now, then the next one 20 s on. */
  const ask = () => {
    frames.refreshProjectionImage(record, true);
    return stills.requests.at(-1);
  };
  /** Let every promise the layer awaits settle. */
  const drain = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  return { stills, clock, settled, runtime, record, frames, ask, drain };
}

test('a frame request a newer one replaced changes nothing when it fails', async (t) => {
  const { stills, clock, settled, runtime, ask, drain } = frameRequestRig(t);
  const first = ask();
  // The runtime moves on (as an abort that let a new request start).
  runtime.imageLoading = false;
  clock.now += 20_000;
  const second = ask();
  assert.ok(second && second !== first);

  first.reject(new DOMException('gone', 'AbortError'));
  await drain();
  assert.equal(runtime.imageLoading, true, 'the newer request still loads');
  assert.equal(runtime.imageReady, true, 'the frame shown stays ready');
  assert.deepEqual(settled, [], 'nothing is served for it');

  second.resolve(stills.response(second.url));
  await drain();
  assert.match(runtime.image.src, /^blob:still-/, 'the newer one lands');
  assert.equal(runtime.imageReady, false, 'and decodes');
});

test('a frame request a newer one replaced changes nothing when it succeeds late', async (t) => {
  const { stills, clock, settled, runtime, ask, drain } = frameRequestRig(t);
  const first = ask();
  runtime.imageLoading = false;
  clock.now += 20_000;
  const second = ask();
  assert.ok(second && second !== first);

  // The original request, still outstanding, answers after its replacement
  // started, with bytes of its own.
  first.resolve(stills.response(`${first.url}&late`));
  await drain();
  assert.deepEqual(stills.created, [], 'its bytes make no object URL');
  assert.equal(runtime.image.src, '', 'nothing decodes');
  assert.equal(runtime.imageLoading, true, 'the newer request still loads');
  assert.equal(runtime.imageReady, true, 'the frame shown stays ready');
  assert.equal(runtime.frameBytesKey, null, 'its bytes are not taken');
  assert.deepEqual(settled, []);

  second.resolve(stills.response(second.url));
  await drain();
  assert.deepEqual(stills.created, ['blob:still-1'], 'the newer one lands');
  assert.equal(runtime.image.src, 'blob:still-1');
});

test("a frame's bytes read after its runtime went change nothing", async (t) => {
  const { stills, settled, runtime, ask, drain } = frameRequestRig(t);
  const request = ask();
  let finishBody;
  const body = new Promise((resolve) => {
    finishBody = resolve;
  });
  request.resolve({
    ok: true,
    headers: { get: () => 'image/jpeg' },
    arrayBuffer: () => body,
  });
  await drain();
  assert.equal(runtime.imageLoading, true, 'its bytes are still read');

  // The runtime is torn down (`destroyProjectionRuntime`) mid-read, and the
  // body still completes.
  runtime.disposed = true;
  runtime.frameRequest?.abort();
  runtime.frameRequest = null;
  finishBody(new TextEncoder().encode('late bytes').buffer);
  await drain();
  assert.deepEqual(stills.created, [], 'no object URL');
  assert.equal(runtime.image.src, '', 'nothing decodes');
  assert.equal(runtime.frameBytesKey, null);
  assert.deepEqual(settled, [], 'nothing is served for it');
});

test('a stream waiting for video has its stills drawn on the next frame, then on its own events', async (t) => {
  const originalDocument = globalThis.document;
  const originalImage = globalThis.Image;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  const frames = [];
  globalThis.document = {
    hidden: false,
    createElement: (tag) =>
      tag === 'video'
        ? makeFakeVideo()
        : createMockCanvasTracker().makeCanvas(),
  };
  globalThis.Image = class {};
  globalThis.requestAnimationFrame = (cb) => frames.push(cb);
  globalThis.cancelAnimationFrame = () => frames.splice(0);
  /** One animation frame: the callbacks asked for before it run. */
  const frame = () => {
    for (const cb of frames.splice(0)) cb();
  };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalImage === undefined) delete globalThis.Image;
    else globalThis.Image = originalImage;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });
  const attached = [];
  const record = { camera: { id: 'cam-1', name: 'X', feedType: 'hls' } };
  const state = {
    _viewer: {},
    _enabled: true,
    _showProjection: true,
    _projectionRaf: 0,
    _projectionEntities: [],
    _recordById: new Map([['cam-1', record]]),
    _streams: new Set(),
    _streamsPaused: false,
    _activeCameraId: 'cam-1',
  };
  const drawn = [];
  const parts = {
    model: {
      projectionLoopIsNeeded: () => false,
      projectionWorkIsNeeded: () => true,
      isBrowserOverlayCamera: () => false,
      isVideoFeedCamera: () => true,
      isVideoFeedType: (type) => type === 'hls',
      normalizeFeedType: (type) => type,
      planeOrientationFor: () => ({}),
    },
    frames: {
      mediaUrlFor: () => '/m?at=5',
      paintProjectionPlaceholder() {},
      refreshProjectionImage() {},
      drawProjectionFrame: (active) => drawn.push(active.projection.mode),
      refreshProjectionTextures() {},
      nextStillWorkAt: () => Infinity,
    },
    selection: { getActiveRecord: () => record },
    drawSets: { writePlane() {} },
    geometry: { computeFrustumGeometry: () => ({ halfW: 1, halfH: 1 }) },
    ground: { groundAltFor: () => 0 },
    rendering: {
      frustumCartesians: () => ({
        label: { x: 0, y: 0, z: 0 },
        capCenter: { x: 0, y: 0, z: 0 },
      }),
    },
    presentation: { notifyListeners() {} },
  };
  parts.projection = createProjection({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
    },
    parts,
    source: {},
    attachVideo: (video, url, feedType, options) => {
      const stream = { options, dispose() {}, pause() {}, resume() {} };
      attached.push(stream);
      return stream;
    },
  });
  const runtime = parts.projection.ensureProjectionRuntime(record);
  parts.projection.startProjectionLoop();
  assert.equal(frames.length, 0, 'a stream attached as video asks no frame');
  frame();
  assert.deepEqual(drawn, [], 'a stream attached as video draws itself');

  attached[0].options.onStills();
  assert.equal(runtime.mode, 'image');
  assert.ok(runtime.video, 'the stream stays attached');
  assert.deepEqual(drawn, [], 'its still waits for the next frame');
  assert.equal(frames.length, 1, 'which it asks for once');
  frame();
  assert.deepEqual(drawn, ['image'], 'its still is drawn');
  // Its still landing draws it on the next frame, as the loop's next tick did.
  runtime.image.onload();
  assert.deepEqual(drawn, ['image'], 'not before a frame');
  assert.equal(frames.length, 1, 'one frame is asked for');
  frame();
  assert.deepEqual(drawn, ['image', 'image']);
  assert.equal(frames.length, 0, 'no further animation frame is asked for');

  attached[0].options.onVideo();
  runtime.image.onload();
  assert.equal(frames.length, 0, 'playing again, no frame is asked for');
  assert.equal(drawn.length, 2, 'the video draws itself');
  parts.projection.stopProjectionLoop();
});

test('a refresh held back off screen runs on the first drawn frame back in view, not sooner than the provider allows', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const stills = explicitStills();
  const originalDocument = globalThis.document;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  const frames = [];
  globalThis.document = {
    hidden: false,
    createElement: () => createMockCanvasTracker().makeCanvas(),
  };
  globalThis.requestAnimationFrame = (cb) => frames.push(cb);
  globalThis.cancelAnimationFrame = () => frames.splice(0);
  t.mock.method(globalThis, 'fetch', stills.fetch);
  let inView = true;
  const preRender = new Set();
  const viewer = {};
  const unbind = bindRenderer(viewer, {
    camera: {
      pose: () => ({ height: 1_000 }),
      visiblePoints: () => inView,
    },
    frame: {
      on: (phase, cb) => {
        if (phase === 'preRender') preRender.add(cb);
        return () => preRender.delete(cb);
      },
      onHoldsChange: () => () => {},
    },
  });
  t.after(() => {
    unbind();
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });
  /** A drawn frame: its animation frame callbacks, then its preRender. */
  const drawFrame = () => {
    for (const cb of frames.splice(0)) cb();
    for (const cb of [...preRender]) cb({});
  };
  const point = { x: 0, y: 0, z: 0 };
  const record = {
    // The provider asks for 30 s between frames.
    camera: { id: 'cam-1', frameRefreshMs: 30_000 },
    frustumPositions: {
      mount: point,
      tl: point,
      tr: point,
      br: point,
      bl: point,
    },
    projection: {
      mode: 'image',
      video: null,
      ctx: createMockCanvasTracker().makeCanvas().getContext(),
      canvas: {},
      image: new stills.FakeImage(),
      imageLoading: false,
      imageReady: true,
      imageStamp: 5,
      drawnImageStamp: 5,
      lastImageRefreshAt: Date.now(),
      canvasStamp: 1,
      lastSwappedCanvasStamp: 1,
      plane: { id: 'p', show: true },
    },
  };
  const state = {
    _viewer: viewer,
    _enabled: true,
    _showProjection: true,
    _projectionRaf: 0,
    _projectionEntities: [],
    _healthById: new Map(),
    _activeCameraId: 'cam-1',
  };
  const parts = {
    model: {
      projectionLoopIsNeeded: () => false,
      projectionWorkIsNeeded: () => true,
      isVideoFeedCamera: () => false,
      safeNumber: (v, f) => (Number.isFinite(v) ? v : f),
    },
    rendering: { atlasBadgeHalfPx: () => 0 },
    selection: { getActiveRecord: () => record },
    drawSets: { writePlane() {} },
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
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
    },
    parts,
    source: {},
  });
  parts.projection.startProjectionLoop();
  assert.equal(frames.length, 1, 'the still is first served on a frame');
  drawFrame();

  t.mock.timers.tick(15_000);
  drawFrame();
  assert.equal(stills.requests.length, 0, 'not before the provider allows');

  // Due at 30 s, but the plane is off screen: held back, not stamped.
  inView = false;
  t.mock.timers.tick(15_000);
  assert.equal(stills.requests.length, 0);
  t.mock.timers.tick(60_000);
  drawFrame();
  assert.equal(stills.requests.length, 0, 'still off screen');

  // The view comes back: the frame that draws it asks at once.
  inView = true;
  drawFrame();
  assert.equal(stills.requests.length, 1, 'asked on the first frame in view');
  assert.equal(frames.length, 0, 'no animation frame is asked for');
  parts.projection.stopProjectionLoop();
  assert.equal(preRender.size, 0, 'the frame is no longer heard');
});

test('drawn frames read no camera pose: an overdue refresh off screen reads the eye height once a frame, a still or paused video none', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const stills = explicitStills();
  const originalDocument = globalThis.document;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  const frames = [];
  globalThis.document = {
    hidden: false,
    createElement: () => createMockCanvasTracker().makeCanvas(),
  };
  globalThis.requestAnimationFrame = (cb) => frames.push(cb);
  globalThis.cancelAnimationFrame = () => frames.splice(0);
  t.mock.method(globalThis, 'fetch', stills.fetch);
  const reads = { pose: 0, eyeHeight: 0 };
  const preRender = new Set();
  const viewer = {};
  const unbind = bindRenderer(viewer, {
    camera: {
      pose: () => {
        reads.pose += 1;
        return { height: 1_000 };
      },
      eyeHeight: () => {
        reads.eyeHeight += 1;
        return 1_000;
      },
      visiblePoints: () => false,
    },
    frame: {
      on: (phase, cb) => {
        if (phase === 'preRender') preRender.add(cb);
        return () => preRender.delete(cb);
      },
      onHoldsChange: () => () => {},
    },
  });
  t.after(() => {
    unbind();
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });
  /** A drawn frame: its animation frame callbacks, then its preRender. */
  const drawFrame = () => {
    for (const cb of frames.splice(0)) cb();
    for (const cb of [...preRender]) cb({});
  };
  const point = { x: 0, y: 0, z: 0 };
  const record = {
    camera: { id: 'cam-1', name: 'Cam', lat: 30, lon: -97 },
    frustumPositions: {
      mount: point,
      tl: point,
      tr: point,
      br: point,
      bl: point,
    },
    projection: {
      mode: 'image',
      video: null,
      ctx: createMockCanvasTracker().makeCanvas().getContext(),
      canvas: {},
      image: new stills.FakeImage(),
      imageLoading: false,
      imageReady: true,
      imageStamp: 5,
      drawnImageStamp: 5,
      lastImageRefreshAt: Date.now(),
      canvasStamp: 1,
      lastSwappedCanvasStamp: 1,
      plane: { id: 'p', show: true },
    },
  };
  // Opened by the view, not picked: its work and refresh are gated by the
  // eye's height.
  const state = {
    _viewer: viewer,
    _enabled: true,
    _showProjection: true,
    _projectionRaf: 0,
    _projectionEntities: [],
    _healthById: new Map(),
    _activeCameraId: 'cam-1',
    _openingCameraProvisional: true,
    _records: [record],
    _recordById: new Map([['cam-1', record]]),
  };
  const parts = {};
  parts.model = createModel({
    state,
    services: {
      focus: { getFocusTarget: () => null, focusPassIsNeeded: () => false },
    },
    parts,
    source: {},
  });
  parts.rendering = { atlasBadgeHalfPx: () => 0 };
  parts.selection = { getActiveRecord: () => record };
  parts.drawSets = { writePlane() {} };
  parts.frames = createFrames({
    state,
    services: {},
    parts,
    source: { getFrameUrl: () => '/frame' },
  });
  parts.projection = createProjection({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
    },
    parts,
    source: {},
  });
  parts.projection.startProjectionLoop();
  drawFrame();

  reads.pose = reads.eyeHeight = 0;
  for (let i = 0; i < 10; i++) drawFrame();
  assert.deepEqual(reads, { pose: 0, eyeHeight: 0 }, 'a still in its time');

  // Its refresh due, but off screen: held back on every drawn frame.
  t.mock.timers.tick(10_000);
  drawFrame();
  reads.pose = reads.eyeHeight = 0;
  for (let i = 0; i < 10; i++) drawFrame();
  assert.equal(stills.requests.length, 0, 'held back off screen');
  assert.deepEqual(reads, { pose: 0, eyeHeight: 10 }, 'one height a frame');

  // A paused video on the plane: nothing read.
  const video = { paused: true, ended: false, readyState: 4 };
  Object.assign(record.projection, { mode: 'video', video });
  reads.pose = reads.eyeHeight = 0;
  for (let i = 0; i < 10; i++) drawFrame();
  assert.deepEqual(reads, { pose: 0, eyeHeight: 0 }, 'a paused video');
  record.projection.video = null;
  record.projection.mode = 'image';
  parts.projection.stopProjectionLoop();
});
