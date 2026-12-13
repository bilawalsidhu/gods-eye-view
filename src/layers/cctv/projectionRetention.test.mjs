import test from 'node:test';
import assert from 'node:assert/strict';
import { createCctvLayer } from './index.js';
import { createProjection } from './projection.js';
import { createFrames } from './frames.js';
import { createModel } from './model.js';
import { createRendering } from './rendering.js';
import { MAX_INACTIVE_PROJECTION_RUNTIMES } from './policy.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { framePortFor } from '../../testSupport/fakeFramePort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';
import { bindRenderer } from '../../render/rendererOf.js';
import * as governor from '../../renderGovernor.js';

function createMockCanvasTracker() {
  const canvases = [];
  const ctx = new Proxy(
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
              : () => {},
      set: () => true,
    },
  );
  return {
    canvases,
    ctx,
    makeCanvas() {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ctx,
      };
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

test('hopping across 20 still feeds bounds retained runtimes, planes, and 1080p canvases', async (t) => {
  const originalDocument = globalThis.document;
  const originalImage = globalThis.Image;
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  const tracker = createMockCanvasTracker();
  const revokedUrls = [];
  let blobCounter = 0;

  class FakeImage {
    constructor() {
      this.naturalWidth = 1920;
      this.naturalHeight = 1080;
    }
    set src(value) {
      this._src = value;
      if (value && typeof this.onload === 'function') {
        // Trigger decode synchronously so every still hop paints & swaps buffers.
        this.onload();
      }
    }
    get src() {
      return this._src || '';
    }
  }

  globalThis.document = {
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag) => (tag === 'canvas' ? tracker.makeCanvas() : {}),
  };
  globalThis.Image = FakeImage;
  globalThis.fetch = async (url) =>
    new Response(new Uint8Array([url.length & 0xff, 2, 3, 4]), {
      headers: { 'content-type': 'image/jpeg' },
    });
  URL.createObjectURL = () => `blob:still-${++blobCounter}`;
  URL.revokeObjectURL = (url) => revokedUrls.push(url);

  let fakeNow = 100_000;
  t.mock.method(Date, 'now', () => fakeNow);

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

  for (let i = 0; i < cameras.length; i++) {
    fakeNow += 2_000;
    layer.setActiveCamera(`still-${i}`);
    // Let same-origin frame fetch + onload settle so double-buffers allocate.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const maxRetained = 1 + MAX_INACTIVE_PROJECTION_RUNTIMES;
  const drawnPlanes = Object.keys(layer._cctvDrawnForTest().planes);
  const quadSet = [...draw.sets.values()].find((s) => s.kind === 'quads');
  const live1080pCanvases = tracker.canvases.filter(
    (c) => c.width === 1920 && c.height === 1080,
  );

  assert.ok(
    tracker.canvases.length >= cameras.length * 3,
    `each of the ${cameras.length} hops allocated main + double-buffer canvases (${tracker.canvases.length})`,
  );
  assert.equal(
    drawnPlanes.length,
    maxRetained,
    `retained projection runtimes capped at ${maxRetained} after 20 hops`,
  );
  assert.equal(
    quadSet.items.size,
    maxRetained,
    `quad draw set retains only ${maxRetained} plane entries`,
  );
  assert.ok(
    live1080pCanvases.length <= 3 + MAX_INACTIVE_PROJECTION_RUNTIMES,
    `live 1080p canvases bounded (${live1080pCanvases.length} <= ${3 + MAX_INACTIVE_PROJECTION_RUNTIMES}, not 60)`,
  );
  assert.ok(
    revokedUrls.length >= cameras.length - maxRetained,
    'evicted still feeds revoke their blob URLs',
  );

  // Disabling the layer disposes all remaining still runtimes and canvases.
  layer.disable(viewer);
  assert.equal(
    Object.keys(layer._cctvDrawnForTest().planes).length,
    0,
    'disable clears tracked projection runtimes',
  );
  assert.equal(
    quadSet.items.size,
    0,
    'disable removes all plane quads from the draw set',
  );
  assert.equal(
    tracker.canvases.filter((c) => c.width > 0 || c.height > 0).length,
    0,
    'disable zeroes every retained canvas backing store',
  );

  layer.destroy(viewer);
});

test('parked ADJUST mode holds zero continuous render and requests frames on edits', async (t) => {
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

test('still projection uses timer (max(10s, sourceMin)) with 0 rAF spin and syncs title anchor only on dirty preRender frames', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.timers.setTime(100_000);

  const originalDocument = globalThis.document;
  const originalImage = globalThis.Image;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;

  const tracker = createMockCanvasTracker();
  let rafCalls = 0;
  let lastImage = null;
  class FakeImage {
    constructor() {
      this.naturalWidth = 640;
      this.naturalHeight = 360;
      lastImage = this;
    }
    set src(value) {
      this._src = value;
    }
    get src() {
      return this._src || '';
    }
  }

  globalThis.document = {
    hidden: false,
    createElement: () => tracker.makeCanvas(),
  };
  globalThis.Image = FakeImage;
  globalThis.requestAnimationFrame = () => ++rafCalls;
  globalThis.cancelAnimationFrame = () => {};

  const preRenderListeners = new Set();
  let projectCalls = 0;
  const viewer = {};
  const unbind = bindRenderer(viewer, {
    frame: {
      on(event, cb) {
        if (event === 'preRender') preRenderListeners.add(cb);
        return () => preRenderListeners.delete(cb);
      },
      onHoldsChange: () => () => {},
    },
    query: {
      project: (_pos, out = { x: 0, y: 0 }) => {
        projectCalls += 1;
        out.x = 200;
        out.y = 200;
        return out;
      },
    },
    camera: {
      visiblePoints: () => true,
      pose: () => ({ height: 1_000, position: { x: 0, y: 0, z: 1000 } }),
    },
  });

  t.after(() => {
    unbind();
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalImage === undefined) delete globalThis.Image;
    else globalThis.Image = originalImage;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  const fetched = [];
  const written = [];
  const state = {
    _viewer: viewer,
    _enabled: true,
    _showProjection: true,
    _projectionRaf: 0,
    _projectionEntities: [],
    _healthById: new Map(),
    _activeCameraId: 'cam-slow',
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
    camera: {
      id: 'cam-slow',
      name: 'Slow Still',
      city: 'Austin',
      feedType: 'image',
      frameRefreshMs: 25_000,
    },
    position: { x: 1, y: 2, z: 3 },
    frustumGeometry: { halfW: 10, halfH: 6 },
    frustumPositions: {
      mount: { x: 1, y: 2, z: 3 },
      capCenter: { x: 2, y: 2, z: 3 },
      tl: { x: 2, y: 1, z: 4 },
      tr: { x: 2, y: 3, z: 4 },
      br: { x: 2, y: 3, z: 2 },
      bl: { x: 2, y: 1, z: 2 },
      label: { x: 2, y: 2, z: 5 },
    },
    projection: null,
  };
  state._recordById = new Map([[record.camera.id, record]]);
  state._records = [record];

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
    focusNeedsWork: () => false,
    refreshCctvFocusStyles: () => false,
    atlasBadgeHalfPx: () => 14,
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
  parts.drawSets = {
    writePlane: (plane) => written.push(plane.source),
    removePlane() {},
  };
  parts.presentation = { notifyListeners() {} };
  parts.frames = createFrames({
    state,
    services: {},
    parts,
    source: {
      getFrameUrl: (cam) => {
        const url = `https://remote.example/${cam.id}.jpg`;
        fetched.push({ url, at: Date.now() });
        return url;
      },
    },
  });
  parts.projection = createProjection({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
    },
    parts,
    source: {},
  });

  const runtime = parts.projection.ensureProjectionRuntime(record);
  parts.frames.refreshProjectionImage(record, true);
  parts.projection.setPlaneVisible(runtime, true);
  parts.projection.startProjectionLoop();

  assert.equal(rafCalls, 0, 'still feed must not schedule 60 Hz rAF');
  assert.equal(fetched.length, 1, 'initial still frame fetched');

  // Decode arrives 200ms after placeholder swap: swaps via cooldown timer, still 0 rAF.
  t.mock.timers.tick(200);
  written.length = 0;
  lastImage.onload();
  assert.equal(written.length, 0, 'swap throttled during 1s cooldown');
  t.mock.timers.tick(800);
  assert.equal(written.length, 1, 'decoded still swaps once cooldown clears');
  assert.equal(rafCalls, 0, 'still 0 rAF after decode swap');

  // Title anchor must stay completely quiet while idle, and run only on dirty preRender frames.
  const projectsBeforeIdle = projectCalls;
  t.mock.timers.tick(10_000);
  assert.equal(
    projectCalls,
    projectsBeforeIdle,
    'syncTitleAnchor does not run while scene is idle',
  );
  assert.equal(
    fetched.length,
    1,
    'still timer respects sourceMin (25s > 10s) and does not fetch at 11s',
  );

  for (const cb of preRenderListeners) cb();
  assert.ok(
    projectCalls > projectsBeforeIdle,
    'syncTitleAnchor updates on a dirty drawn preRender frame',
  );

  // Advancing to the 25s sourceMin boundary fires the next still refresh.
  t.mock.timers.tick(14_000);
  assert.equal(
    fetched.length,
    2,
    'timer refreshes still at max(10s, sourceMin)',
  );
  assert.equal(rafCalls, 0, 'still 0 rAF across timer refresh');

  parts.projection.stopProjectionLoop();
});

test('video holds are event-driven with 0 rAF spin across play, pause, other holds, HLS freeze, and dock consumers', (t) => {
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
    focusNeedsWork: () => false,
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

test('focus rAF stops automatically once transitioning settles and resumes on target clear via preRender', (t) => {
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  const rafQueue = [];
  globalThis.requestAnimationFrame = (cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  globalThis.cancelAnimationFrame = () => {
    rafQueue.length = 0;
  };

  let now = 1_000;
  t.mock.method(performance, 'now', () => now);

  const preRenderListeners = new Set();
  const viewer = {};
  const camera = fakeCameraPort({
    pose: { position: { x: 6378137 + 1000, y: 0, z: 0 } },
  });
  const { unbind } = bindFakeDraw(viewer, {
    camera: camera.port,
    query: { project: () => ({ x: 10, y: 20 }) },
    frame: {
      on(event, cb) {
        if (event === 'preRender') preRenderListeners.add(cb);
        return () => preRenderListeners.delete(cb);
      },
      onHoldsChange: () => () => {},
    },
  });

  t.after(() => {
    unbind();
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  let target = {
    ownerLayer: 'flights',
    id: 'f1',
    screenRect: { left: 0, top: 0, right: 40, bottom: 40 },
    cameraDistance: 500,
  };
  let phase = 'attack';
  let advanceCalls = 0;

  const focusService = {
    focusNowMs: (ms) => ms,
    getFocusTarget: () => target,
    focusPassIsNeeded: (tgt, count) => Boolean(tgt) || count > 0,
    advanceSpriteFocus: () => {
      advanceCalls += 1;
      if (phase === 'attack') {
        return { factor: 0.6, active: true, transitioning: true };
      }
      if (phase === 'settled') {
        return { factor: 0.25, active: true, transitioning: false };
      }
      return { factor: 1, active: false, transitioning: false };
    },
    focusAlphaNeedsWrite: (before, after) => before !== after,
  };

  const record = {
    camera: { id: 'cam-1', feedType: 'image' },
    position: { x: 6378137, y: 0, z: 0 },
  };
  const state = {
    _viewer: viewer,
    _enabled: true,
    _showProjection: false,
    _projectionRaf: 0,
    _projectionEntities: [],
    _records: [record],
    _recordById: new Map([['cam-1', record]]),
    _activeCameraId: null,
    _activeFocusStyleCount: 0,
    _lastFocusStyleAt: -Infinity,
    _focusTransitioning: false,
    _focusSettledKey: null,
    _viewPassId: 1,
  };
  const parts = {};
  parts.model = createModel({
    state,
    services: { focus: focusService },
    parts,
    source: {},
  });
  parts.rendering = createRendering({
    state,
    services: { focus: focusService },
    parts,
    source: {},
  });
  parts.selection = { getActiveRecord: () => null };
  parts.frames = {
    drawProjectionFrame() {},
    refreshProjectionTextures() {},
  };
  parts.projection = createProjection({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
    },
    parts,
    source: {},
  });

  parts.rendering.createCameraIcons(viewer);
  parts.rendering.addCameraIcon(record);

  parts.projection.startProjectionLoop();
  assert.equal(rafQueue.length, 1, 'focus appear schedules rAF');

  // First tick: still transitioning -> stays scheduled.
  rafQueue.shift()();
  assert.equal(advanceCalls, 1);
  assert.equal(rafQueue.length, 1, 'transitioning focus keeps rAF running');

  // Second tick (80ms later): finishes dimming (transitioning === false) -> stops rAF!
  now += 100;
  phase = 'settled';
  rafQueue.shift()();
  assert.equal(advanceCalls, 2);
  assert.equal(
    rafQueue.length,
    0,
    'rAF stops immediately once transitioning === false',
  );
  assert.equal(state._projectionRaf, 0);

  // Additional preRender frames with unchanged target do NOT rescan or restart rAF.
  now += 200;
  for (const cb of preRenderListeners) cb();
  assert.equal(advanceCalls, 2, 'settled focus performs 0 rescans');
  assert.equal(rafQueue.length, 0);

  // Clearing focus target wakes rAF on next preRender, restores icon, and stops again.
  target = null;
  phase = 'released';
  now += 200;
  for (const cb of preRenderListeners) cb();
  assert.equal(
    rafQueue.length,
    1,
    'clearing target wakes rAF for release fade',
  );
  rafQueue.shift()();
  assert.equal(advanceCalls, 3);
  assert.equal(state._activeFocusStyleCount, 0);
  assert.equal(state._icons.focus('cam-1'), 1);
  assert.equal(rafQueue.length, 0, 'rAF stops once icons return to 1.0');

  parts.projection.stopProjectionLoop();
});
