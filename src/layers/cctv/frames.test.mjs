// src/layers/cctv/frames.test.mjs
// Still-frame fit (#1201): stills draw at their source aspect, centered on the
// 1920x1080 projection canvas, instead of being stretched to fill it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindRenderer } from '../../render/rendererOf.js';
import { createFrames, fitToProjection } from './frames.js';
import { bytesKey } from '../../data/bytesKey.js';
import {
  CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M,
  FRAME_SIGNATURE_W,
  FRAME_SIGNATURE_H,
  PROJECTION_CANVAS_WIDTH,
  PROJECTION_CANVAS_HEIGHT,
  PROJECTION_MATTE_COLOR,
} from './policy.js';

// The expected rectangles below are written for a 1920x1080 canvas.

const FULL_CANVAS = {
  x: 0,
  y: 0,
  w: PROJECTION_CANVAS_WIDTH,
  h: PROJECTION_CANVAS_HEIGHT,
};

test('a 4:3 still is pillarboxed at full height', () => {
  assert.deepEqual(fitToProjection(640, 480), {
    x: 240,
    y: 0,
    w: 1440,
    h: 1080,
  });
});

test('a source wider than 16:9 is letterboxed at full width', () => {
  assert.deepEqual(fitToProjection(3840, 1080), {
    x: 0,
    y: 270,
    w: 1920,
    h: 540,
  });
});

test('a 16:9 still fills the canvas', () => {
  assert.deepEqual(fitToProjection(1920, 1080), FULL_CANVAS);
});

test('a missing or zero dimension falls back to the full canvas', () => {
  assert.deepEqual(fitToProjection(0, 480), FULL_CANVAS);
  assert.deepEqual(fitToProjection(640, 0), FULL_CANVAS);
  assert.deepEqual(fitToProjection(640, undefined), FULL_CANVAS);
  assert.deepEqual(fitToProjection(undefined, undefined), FULL_CANVAS);
});

// Draw path: the fit reaches drawImage, and the unchanged-frame skip keys on the
// fitted size as well as the pixels (the 64x36 hash alone drops aspect).
function stillHarness() {
  const calls = [];
  const ctx = {
    fillStyle: null,
    fillRect: (...rect) => calls.push(['fillRect', ctx.fillStyle, ...rect]),
    clearRect: () => {},
    drawImage: (_image, ...rect) => calls.push(['drawImage', ...rect]),
  };
  // Every frame downsamples to the same pixels, so only the size differs.
  const pixels = new Uint8ClampedArray(
    FRAME_SIGNATURE_W * FRAME_SIGNATURE_H * 4,
  ).fill(7);
  const runtime = {
    mode: 'image',
    ctx,
    image: { naturalWidth: 0, naturalHeight: 0 },
    imageReady: true,
    // In flight, so refreshProjectionImage returns before touching image.src.
    imageLoading: true,
    imageStamp: 0,
    drawnImageStamp: -1,
    lastFrameSignature: null,
    canvasStamp: 0,
    signatureCtx: {
      clearRect: () => {},
      drawImage: () => {},
      getImageData: () => ({ data: pixels }),
    },
  };
  const record = { camera: { id: 'still' }, projection: runtime };
  const { drawProjectionFrame } = createFrames({
    state: { _healthById: new Map(), _activeCameraId: null },
    services: {},
    parts: {},
    source: {},
  });
  const load = (width, height) => {
    runtime.image = { naturalWidth: width, naturalHeight: height };
    runtime.imageStamp += 1;
    calls.length = 0;
    drawProjectionFrame(record);
    return calls.slice();
  };
  return { runtime, load };
}

test('a still is drawn into its fitted rectangle over a full matte', () => {
  const { runtime, load } = stillHarness();
  assert.deepEqual(load(640, 480), [
    [
      'fillRect',
      PROJECTION_MATTE_COLOR,
      0,
      0,
      PROJECTION_CANVAS_WIDTH,
      PROJECTION_CANVAS_HEIGHT,
    ],
    ['drawImage', 240, 0, 1440, 1080],
  ]);
  assert.equal(runtime.canvasStamp, 1);
});

test('same pixels at the same size skip the redraw', () => {
  const { runtime, load } = stillHarness();
  load(640, 480);
  assert.deepEqual(load(640, 480), []);
  assert.equal(runtime.canvasStamp, 1);
});

test('same pixels at a new aspect redraw at the new fit', () => {
  const { runtime, load } = stillHarness();
  load(640, 480);
  assert.deepEqual(load(1920, 1080), [
    [
      'fillRect',
      PROJECTION_MATTE_COLOR,
      0,
      0,
      PROJECTION_CANVAS_WIDTH,
      PROJECTION_CANVAS_HEIGHT,
    ],
    ['drawImage', 0, 0, 1920, 1080],
  ]);
  assert.equal(runtime.canvasStamp, 2);
});

test('same pixels at a new resolution with the same fit skip the redraw', () => {
  const { runtime, load } = stillHarness();
  load(640, 480);
  assert.deepEqual(load(1280, 960), []);
  assert.equal(runtime.canvasStamp, 1);
  assert.equal(runtime.drawnImageStamp, 2);
});

test('changed pixels redraw even when the fitted rectangle is unchanged', () => {
  const { runtime, load } = stillHarness();
  load(640, 480);
  const changedPixels = new Uint8ClampedArray(
    FRAME_SIGNATURE_W * FRAME_SIGNATURE_H * 4,
  ).fill(90);
  runtime.signatureCtx.getImageData = () => ({ data: changedPixels });
  const calls = load(640, 480);
  assert.equal(calls[0][0], 'fillRect');
  assert.deepEqual(calls[1], ['drawImage', 240, 0, 1440, 1080]);
  assert.equal(runtime.canvasStamp, 2);
});

test('a failed pixel signature redraws rather than assuming equal content', () => {
  const { runtime, load } = stillHarness();
  load(640, 480);
  runtime.signatureCtx.getImageData = () => {
    throw new Error('tainted canvas');
  };
  assert.deepEqual(load(640, 480).at(-1), ['drawImage', 240, 0, 1440, 1080]);
  assert.equal(runtime.canvasStamp, 2);
});

const MOUNT = { x: 0, y: 0, z: 0 };

function planeRecord() {
  return {
    camera: { id: 'plane' },
    position: MOUNT,
    frustumPositions: {
      mount: MOUNT,
      capCenter: { x: 1, y: 0, z: 0 },
      tl: { x: 1, y: -1, z: 1 },
      tr: { x: 1, y: 1, z: 1 },
      br: { x: 1, y: 1, z: -1 },
      bl: { x: 1, y: -1, z: -1 },
    },
    projection: {
      mode: 'image',
      image: {},
      imageLoading: false,
      imageReady: false,
      lastImageRefreshAt: 0,
    },
  };
}

function framesFor(viewer, frameUrl = '/api/cctv/frame?id=plane') {
  const state = {
    _viewer: viewer,
    _healthById: new Map(),
    _activeCameraId: 'plane',
  };
  return createFrames({
    state,
    services: {},
    parts: {
      model: {
        safeNumber: (value, fallback) =>
          Number.isFinite(Number(value)) ? Number(value) : fallback,
      },
    },
    source: { getFrameUrl: () => frameUrl },
  });
}

// Answers every frame request with the next body in `bodies` (the last one
// repeats) and records each URL asked for.
function mockFrames(t, bodies = [[1, 2, 3]]) {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const body = bodies[Math.min(urls.length, bodies.length - 1)];
    urls.push(url);
    return new Response(new Uint8Array(body), {
      headers: { 'content-type': 'image/jpeg' },
    });
  });
  let created = 0;
  const revoked = [];
  t.mock.method(URL, 'createObjectURL', () => `blob:frame-${created++}`);
  t.mock.method(URL, 'revokeObjectURL', (url) => revoked.push(url));
  return { urls, revoked };
}

// Lets a frame request's fetch and body read settle.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function framesWithCamera(t, camera) {
  const host = {};
  t.after(bindRenderer(host, { camera }));
  return framesFor(host);
}

test('a plane the renderer may show fetches its picture', (t) => {
  const visiblePoints = t.mock.fn(() => true);
  const { urls } = mockFrames(t);
  const frames = framesWithCamera(t, { visiblePoints });
  const record = planeRecord();
  frames.refreshProjectionImage(record);
  assert.match(urls[0], /^\/api\/cctv\/frame\?id=plane&projTs=/);
  assert.equal(record.projection.imageLoading, true);
  assert.equal(visiblePoints.mock.callCount(), 1);
  const [points, margin] = visiblePoints.mock.calls[0].arguments;
  const { mount, tl, tr, br, bl } = record.frustumPositions;
  assert.deepEqual(points, [mount, tl, tr, br, bl]);
  assert.equal(points[0], mount);
  assert.equal(margin, 200);
});

test('a plane the renderer cannot show is not fetched, but a forced refresh is', (t) => {
  const { urls } = mockFrames(t);
  const frames = framesWithCamera(t, { visiblePoints: () => false });
  const record = planeRecord();
  frames.refreshProjectionImage(record);
  assert.equal(urls.length, 0);
  assert.equal(record.projection.lastImageRefreshAt, 0);
  frames.refreshProjectionImage(record, true);
  assert.match(urls[0], /projTs=/);
});

test('a skipped refresh does not use up the interval', (t) => {
  const { urls } = mockFrames(t);
  let visible = false;
  const frames = framesWithCamera(t, { visiblePoints: () => visible });
  const record = planeRecord();
  frames.refreshProjectionImage(record);
  assert.equal(urls.length, 0);
  visible = true;
  frames.refreshProjectionImage(record);
  assert.match(urls[0], /projTs=/);
});

test('what cannot be judged counts as visible', (t) => {
  const { urls } = mockFrames(t);
  for (const frames of [
    framesWithCamera(t, { visiblePoints: () => null }),
    framesWithCamera(t, { pose: () => ({}) }),
    framesFor(null),
  ]) {
    const before = urls.length;
    frames.refreshProjectionImage(planeRecord());
    assert.equal(urls.length, before + 1);
  }

  const noGeometry = planeRecord();
  delete noGeometry.frustumPositions;
  const visiblePoints = t.mock.fn(() => false);
  framesWithCamera(t, { visiblePoints }).refreshProjectionImage(noGeometry);
  assert.equal(visiblePoints.mock.callCount(), 0);
  assert.equal(urls.length, 4);
});

test('a frame is decoded only when its bytes differ from the one shown', async (t) => {
  const { urls, revoked } = mockFrames(t, [
    [1, 2, 3],
    [1, 2, 3],
    [4, 5, 6],
  ]);
  const frames = framesWithCamera(t, { visiblePoints: () => true });
  const record = planeRecord();
  const runtime = record.projection;
  const refresh = async () => {
    frames.refreshProjectionImage(record, true);
    await settle();
  };
  // What the image's load handler does once a new picture has decoded.
  const loaded = () => {
    runtime.imageLoading = false;
    runtime.imageReady = true;
  };

  await refresh();
  assert.equal(runtime.image.src, 'blob:frame-0');
  assert.equal(runtime.imageReady, false);
  loaded();

  // The same picture again: nothing is decoded, the shown frame stays ready.
  runtime.lastImageRefreshAt = 0;
  await refresh();
  assert.equal(urls.length, 2);
  assert.equal(runtime.image.src, 'blob:frame-0');
  assert.equal(runtime.imageReady, true);
  assert.equal(runtime.imageLoading, false);
  assert.deepEqual(revoked, []);

  // A new picture is decoded, and the last one's URL let go.
  runtime.lastImageRefreshAt = 0;
  await refresh();
  assert.equal(runtime.image.src, 'blob:frame-1');
  assert.equal(runtime.imageReady, false);
  assert.deepEqual(revoked, ['blob:frame-0']);
});

test('the same bytes after a failed decode are decoded again', async (t) => {
  mockFrames(t);
  const frames = framesWithCamera(t, { visiblePoints: () => true });
  const record = planeRecord();
  const runtime = record.projection;
  frames.refreshProjectionImage(record, true);
  await settle();
  // The image's error handler: the picture did not decode.
  runtime.imageLoading = false;
  runtime.imageReady = false;
  runtime.lastImageRefreshAt = 0;
  frames.refreshProjectionImage(record, true);
  await settle();
  assert.equal(runtime.image.src, 'blob:frame-1');
});

test('a frame request that fails leaves the plane loadable again', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { status: 503 }),
  );
  const frames = framesWithCamera(t, { visiblePoints: () => true });
  const record = planeRecord();
  frames.refreshProjectionImage(record, true);
  assert.equal(record.projection.imageLoading, true);
  await settle();
  assert.equal(record.projection.imageLoading, false);
  assert.equal(record.projection.imageReady, false);
  assert.equal(record.projection.image.src, undefined);
});

test('bytes keys tell different bytes apart', () => {
  const a = bytesKey(new Uint8Array([1, 2, 3]));
  assert.equal(a, bytesKey(new Uint8Array([1, 2, 3])));
  assert.notEqual(a, bytesKey(new Uint8Array([1, 2, 4])));
  assert.notEqual(a, bytesKey(new Uint8Array([1, 2, 3, 0])));
});

test('a frame from another origin loads straight into the image', (t) => {
  const { urls } = mockFrames(t);
  for (const url of [
    'https://frames.example/cam.jpg',
    '/\\frames.example/cam.jpg',
  ]) {
    const record = planeRecord();
    framesFor(null, url).refreshProjectionImage(record, true);
    assert.equal(record.projection.image.src.split('?')[0], url);
    assert.equal(record.projection.imageReady, false);
  }
  assert.equal(urls.length, 0);
});

test('a frame on the page origin is fetched, written as a path or in full', (t) => {
  const { urls } = mockFrames(t);
  globalThis.location = { href: 'https://map.example/app' };
  t.after(() => delete globalThis.location);
  for (const url of [
    '/api/cctv/frame?id=plane',
    'https://map.example/api/cctv/frame?id=plane',
  ])
    framesFor(null, url).refreshProjectionImage(planeRecord(), true);
  assert.equal(urls.length, 2);
});

test('a frame request cancelled in flight decodes nothing', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    (url, { signal }) =>
      new Promise((resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      ),
  );
  const frames = framesWithCamera(t, { visiblePoints: () => true });
  const record = planeRecord();
  frames.refreshProjectionImage(record, true);
  const request = record.projection.frameRequest;
  record.projection.disposed = true;
  request.abort();
  await settle();
  assert.equal(request.signal.aborted, true);
  assert.equal(record.projection.frameRequest, null);
  assert.equal(record.projection.image.src, undefined);
});

test('orbital and continental altitude gates provisional projection fetches and resumes on descent', (t) => {
  const { urls } = mockFrames(t);
  let eyeHeightM = 3_000_000;
  const host = {};
  t.after(
    bindRenderer(host, {
      camera: {
        visiblePoints: () => true,
        pose: () => ({ height: eyeHeightM }),
      },
    }),
  );
  const state = {
    _viewer: host,
    _healthById: new Map(),
    _activeCameraId: 'plane',
    _openingCameraProvisional: true,
  };
  const frames = createFrames({
    state,
    services: {},
    parts: {
      model: {
        safeNumber: (value, fallback) =>
          Number.isFinite(Number(value)) ? Number(value) : fallback,
      },
    },
    source: { getFrameUrl: () => '/api/cctv/frame?id=plane' },
  });
  const record = planeRecord();

  // 3,000 km continental and 500 km regional views skip provisional fetches even when forced.
  frames.refreshProjectionImage(record, true);
  assert.equal(urls.length, 0);
  assert.equal(record.projection.lastImageRefreshAt, 0);

  eyeHeightM = 500_000;
  frames.refreshProjectionImage(record, false);
  assert.equal(urls.length, 0);
  assert.equal(record.projection.lastImageRefreshAt, 0);

  // Inside the 35–50.4 km hover reveal band, provisional projection prefetch
  // remains gated at the 35 km bulk ceiling.
  assert.equal(CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M, 35_000);
  for (const heightM of [50_400, 45_000, 35_001]) {
    eyeHeightM = heightM;
    frames.refreshProjectionImage(record, true);
    assert.equal(
      urls.length,
      0,
      `provisional projection fetch must stay blocked at ${heightM} m`,
    );
    assert.equal(record.projection.lastImageRefreshAt, 0);
  }

  // Descending to or below the 35 km bulk prefetch ceiling resumes fetching immediately.
  eyeHeightM = CCTV_FRAME_PREFETCH_MAX_ALTITUDE_M;
  frames.refreshProjectionImage(record, false);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /^\/api\/cctv\/frame\?id=plane&projTs=/);
});

test('explicitly user-selected active camera still fetches its projection frame above 35 km (including 45–50.4 km and orbital)', (t) => {
  const { urls } = mockFrames(t);
  let eyeHeightM = 45_000;
  const host = {};
  t.after(
    bindRenderer(host, {
      camera: {
        visiblePoints: () => true,
        pose: () => ({ height: eyeHeightM }),
      },
    }),
  );
  const state = {
    _viewer: host,
    _healthById: new Map(),
    _activeCameraId: 'plane',
    _openingCameraProvisional: false,
  };
  const frames = createFrames({
    state,
    services: {},
    parts: {
      model: {
        safeNumber: (value, fallback) =>
          Number.isFinite(Number(value)) ? Number(value) : fallback,
      },
    },
    source: { getFrameUrl: () => '/api/cctv/frame?id=plane' },
  });
  const selected = planeRecord();
  const background = planeRecord();
  background.camera.id = 'other-cam';

  // Background non-active camera stays blocked at 45 km and 3,000 km.
  frames.refreshProjectionImage(background, true);
  assert.equal(urls.length, 0);

  // Explicitly user-selected active camera loads at 45 km (hover-reveal band).
  frames.refreshProjectionImage(selected, false);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /^\/api\/cctv\/frame\?id=plane&projTs=/);

  // And still loads when zoomed out to 3,000 km.
  eyeHeightM = 3_000_000;
  selected.projection.imageLoading = false;
  selected.projection.lastImageRefreshAt = 0;
  frames.refreshProjectionImage(selected, false);
  assert.equal(urls.length, 2);
  assert.match(urls[1], /^\/api\/cctv\/frame\?id=plane&projTs=/);
});
