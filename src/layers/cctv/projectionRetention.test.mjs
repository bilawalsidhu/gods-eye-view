import test from 'node:test';
import assert from 'node:assert/strict';
import { createCctvLayer } from './index.js';
import { createProjection } from './projection.js';
import { createFrames } from './frames.js';
import { createModel } from './model.js';
import { MAX_INACTIVE_PROJECTION_RUNTIMES } from './policy.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { framePortFor } from '../../testSupport/fakeFramePort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';
import { bindRenderer } from '../../render/rendererOf.js';
import * as governor from '../../renderGovernor.js';

/** Canvases whose 2D contexts record what is drawn onto each. */
function createMockCanvasTracker() {
  const canvases = [];
  const contextFor = (canvas) =>
    new Proxy(
      {},
      {
        get: (_, key) =>
          key === 'createLinearGradient'
            ? () => ({ addColorStop() {} })
            : key === 'getImageData'
              ? () => ({ data: new Uint8ClampedArray([10, 20, 30, 255]) })
              : key === 'measureText'
                ? () => ({
                    width: 20,
                    actualBoundingBoxAscent: 10,
                    actualBoundingBoxDescent: 3,
                  })
                : key === 'drawImage'
                  ? (from) => canvas.drawn.push(from)
                  : () => {},
        set: () => true,
      },
    );
  return {
    canvases,
    makeCanvas() {
      const canvas = { width: 0, height: 0, drawn: [] };
      const ctx = contextFor(canvas);
      canvas.getContext = () => ctx;
      canvases.push(canvas);
      return canvas;
    },
  };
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
  const revoked = [];
  let blobs = 0;
  class FakeImage {
    constructor() {
      this.naturalWidth = 1280;
      this.naturalHeight = 720;
      this._src = '';
      this.landed = null;
      images.push(this);
    }
    set src(value) {
      this._src = value;
      if (value) this.landed?.(value);
    }
    get src() {
      return this._src;
    }
  }
  return {
    FakeImage,
    requests,
    images,
    created,
    revoked,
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
    revokeObjectURL: (url) => revoked.push(url),
    /** A frame response whose bytes name the camera it is for. */
    response: (url) => {
      const bytes = Promise.resolve(new TextEncoder().encode(url));
      return {
        ok: true,
        headers: { get: () => 'image/jpeg' },
        arrayBuffer: () => bytes,
        bytes,
      };
    },
  };
}

test('hopping across 20 still feeds keeps 3 runtimes, and a camera left behind shows its last frame at once', async (t) => {
  const originalDocument = globalThis.document;
  const originalImage = globalThis.Image;
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  const tracker = createMockCanvasTracker();
  const stills = explicitStills();
  globalThis.document = {
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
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
  const { draw, unbind } = bindFakeDraw(viewer, { camera: camera.port });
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
  });

  const cameras = Array.from({ length: 20 }, (_, i) => ({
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
    services: makeLayerServices(),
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
        for (const img of stills.images) img.landed = resolve;
      });
      request.resolve(stills.response(request.url));
      const src = await landed;
      stills.images.find((img) => img.src === src).onload?.();
    }
  };

  for (let i = 0; i < cameras.length; i++) {
    fakeNow += 2_000;
    layer.setActiveCamera(`still-${i}`);
    await answerFrames();
    const plane = planeOf(`still-${i}`);
    assert.equal(plane?.show, true);
    assert.ok(
      plane.source.canvas.drawn.length > 0,
      `still-${i}'s frame is swapped onto its plane`,
    );
  }

  const kept = 1 + MAX_INACTIVE_PROJECTION_RUNTIMES;
  assert.equal(Object.keys(layer._cctvDrawnForTest().planes).length, kept);
  const quadSet = [...draw.sets.values()].find((s) => s.kind === 'quads');
  assert.equal(quadSet.items.size, kept, 'only their planes are drawn');
  const live1080p = tracker.canvases.filter(
    (c) => c.width === 1920 && c.height === 1080,
  );
  assert.equal(
    live1080p.length,
    3 * kept,
    'each kept runtime holds its canvas and two swap buffers; the rest are let go',
  );

  // Back to a camera whose runtime went: before its request is answered,
  // the plane shows the frame it last showed, drawn from the same image.
  const back = 'still-0';
  const requestsBefore = stills.requests.length;
  layer.setActiveCamera(back);
  await Promise.resolve();
  const plane = planeOf(back);
  assert.equal(plane.show, true);
  assert.ok(stills.requests.length > requestsBefore, 'its refresh is asked');
  assert.equal(
    plane.source.canvas.drawn.at(-1)?.constructor,
    stills.FakeImage,
    'its canvas holds the decoded frame, not a placeholder',
  );
  const shown = plane.source.canvas.drawn.at(-1);
  assert.equal(shown.src.startsWith('blob:still-'), true);
  assert.equal(stills.revoked.includes(shown.src), false, 'its bytes kept');
  // Leaving the layer lets every canvas, retained frame and blob go.
  layer.destroy(viewer);
  layer = null;
  assert.equal(
    tracker.canvases.filter((c) => c.width > 0 || c.height > 0).length,
    0,
    'every canvas is let go',
  );
  assert.deepEqual(
    [...new Set(stills.revoked)].sort(),
    [...stills.created].sort(),
    'every frame blob is revoked',
  );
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
  globalThis.document = {
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
    createElement: () => ({ width: 0, height: 0, getContext: () => null }),
  };
  globalThis.Image = class {};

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
  parts.projection.setPlaneVisible(runtime, true);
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

  // Another owner takes a 15 fps hold: onHoldsChange immediately takes uncapped video hold.
  governor.holdContinuousRender('satellites', { maxFps: 15 });
  assert.equal(
    held(),
    true,
    'event-driven video hold engages under another owner hold',
  );
  assert.equal(scene.targetFps, 60, 'uncapped under satellites 15 fps hold');
  assert.equal(rafCalls, 0, 'still 0 rAF spin');

  // Pausing video immediately drops the hold with 0 rAF.
  video.paused = true;
  video.dispatchEvent(new Event('pause'));
  assert.equal(held(), false, 'paused video drops cctv-projection hold');
  assert.equal(scene.targetFps, 15);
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

test('a frame request a newer one replaced changes nothing when it settles', async (t) => {
  const stills = explicitStills();
  const originalImage = globalThis.Image;
  globalThis.Image = stills.FakeImage;
  t.mock.method(globalThis, 'fetch', stills.fetch);
  t.mock.method(URL, 'createObjectURL', stills.createObjectURL);
  t.mock.method(URL, 'revokeObjectURL', stills.revokeObjectURL);
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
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
  /** Answer a request and wait until the layer has read the answer. */
  const answer = async (request, fail = false) => {
    if (fail) request.reject(new DOMException('gone', 'AbortError'));
    else request.resolve(stills.response(request.url));
    const response = await request.promise.catch(() => null);
    await response?.bytes;
  };

  frames.refreshProjectionImage(record, true);
  const [first] = stills.requests;
  // The runtime moves on (as an abort that let a new request start).
  runtime.imageLoading = false;
  now += 20_000;
  frames.refreshProjectionImage(record, true);
  const second = stills.requests[1];
  assert.ok(second && second !== first);

  await answer(first, true);
  assert.equal(runtime.imageLoading, true, 'the newer request still loads');
  assert.equal(runtime.imageReady, true, 'the frame shown stays ready');
  assert.deepEqual(settled, [], 'nothing is served for it');

  // Answered late with other bytes, it lands nowhere either.
  frames.refreshProjectionImage(record, true);
  assert.equal(stills.requests.length, 2, 'no third request while one loads');
  const late = { ...first, url: '/frame?other' };
  await answer({
    ...late,
    promise: Promise.resolve(stills.response(late.url)),
  });
  assert.equal(runtime.image.src, '');

  await answer(second);
  assert.match(runtime.image.src, /^blob:still-/, 'the newer one lands');
  assert.equal(runtime.imageReady, false, 'and decodes');
});

test('a stream waiting for video has its stills drawn with no animation frame', async (t) => {
  const originalDocument = globalThis.document;
  const originalImage = globalThis.Image;
  const originalRaf = globalThis.requestAnimationFrame;
  let rafCalls = 0;
  globalThis.document = {
    hidden: false,
    createElement: (tag) =>
      tag === 'video'
        ? makeFakeVideo()
        : createMockCanvasTracker().makeCanvas(),
  };
  globalThis.Image = class {};
  globalThis.requestAnimationFrame = () => ++rafCalls;
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalImage === undefined) delete globalThis.Image;
    else globalThis.Image = originalImage;
    globalThis.requestAnimationFrame = originalRaf;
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
  await Promise.resolve();
  assert.deepEqual(drawn, [], 'a stream attached as video draws itself');

  attached[0].options.onStills();
  assert.equal(runtime.mode, 'image');
  assert.ok(runtime.video, 'the stream stays attached');
  await Promise.resolve();
  assert.deepEqual(drawn, ['image'], 'its still is drawn');
  // Its still landing draws it again, as the loop's next frame did.
  runtime.image.onload();
  assert.deepEqual(drawn, ['image', 'image']);
  assert.equal(rafCalls, 0, 'no animation frame is asked for');

  attached[0].options.onVideo();
  runtime.image.onload();
  assert.equal(drawn.length, 2, 'playing again, the video draws itself');
  parts.projection.stopProjectionLoop();
});

test('a refresh held back off screen runs on the first drawn frame back in view, not sooner than the provider allows', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const stills = explicitStills();
  const originalDocument = globalThis.document;
  const originalRaf = globalThis.requestAnimationFrame;
  let rafCalls = 0;
  globalThis.document = {
    hidden: false,
    createElement: () => createMockCanvasTracker().makeCanvas(),
  };
  globalThis.requestAnimationFrame = () => ++rafCalls;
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
  });
  const drawFrame = () => {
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
  await Promise.resolve();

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
  assert.equal(rafCalls, 0, 'no animation frame is asked for');
  parts.projection.stopProjectionLoop();
  assert.equal(preRender.size, 0, 'the frame is no longer heard');
});
