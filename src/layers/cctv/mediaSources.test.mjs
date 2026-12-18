import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjection } from './projection.js';
import { createControls } from './controls.js';

/** A media element as far as the plane and the player touch it. */
function videoElement() {
  const v = new EventTarget();
  Object.assign(v, {
    src: '',
    played: 0,
    pause() {},
    load() {},
    removeAttribute() {},
    play() {
      v.played++;
      return Promise.resolve();
    },
  });
  return v;
}

/**
 * A projection whose camera plays the URL `mediaUrl()` gives, with a fake
 * player that records each stream it is asked to attach.
 */
function harness(t, mediaUrl) {
  const original = { document: globalThis.document, Image: globalThis.Image };
  const draws = [];
  globalThis.document = {
    hidden: false,
    createElement: (tag) =>
      tag === 'video'
        ? videoElement()
        : { getContext: () => ({ drawImage: (from) => draws.push(from) }) },
  };
  globalThis.Image = class {};
  t.after(() => {
    if (original.document === undefined) delete globalThis.document;
    else globalThis.document = original.document;
    if (original.Image === undefined) delete globalThis.Image;
    else globalThis.Image = original.Image;
  });

  const attached = [];
  const attachVideo = (video, url, feedType, options) => {
    const stream = {
      url,
      options,
      disposed: false,
      dispose() {
        stream.disposed = true;
      },
      pause() {},
      resume() {},
    };
    attached.push(stream);
    return stream;
  };
  const camera = { id: 'cam-1', name: 'X', feedType: 'hls' };
  const record = { camera, projection: null };
  const state = {
    _viewer: {},
    _enabled: true,
    _showProjection: true,
    _projectionEntities: [],
    _recordById: new Map([['cam-1', record]]),
    _streams: new Set(),
    _streamsPaused: false,
    _showingPast: false,
  };
  const notices = [];
  const stillsAsked = [];
  const planes = [];
  const parts = {
    model: {
      isBrowserOverlayCamera: () => false,
      isVideoFeedCamera: () => true,
      isVideoFeedType: (type) => type === 'hls',
      isNoFeedType: (type) => type === 'none',
      normalizeFeedType: (type) => type,
      planeOrientationFor: () => ({}),
    },
    frames: {
      mediaUrlFor: () => mediaUrl(),
      paintProjectionPlaceholder() {},
      refreshProjectionImage: () => stillsAsked.push(true),
    },
    drawSets: { writePlane: (plane) => planes.push(plane.source) },
    geometry: { computeFrustumGeometry: () => ({ halfW: 1, halfH: 1 }) },
    ground: { groundAltFor: () => 0 },
    rendering: {
      frustumCartesians: () => ({
        label: { x: 0, y: 0, z: 0 },
        capCenter: { x: 0, y: 0, z: 0 },
      }),
    },
    presentation: { notifyListeners: () => notices.push(true) },
  };
  parts.projection = createProjection({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
    },
    parts,
    source: {},
    attachVideo,
  });
  const runtime = parts.projection.ensureProjectionRuntime(record);
  return {
    state,
    record,
    runtime,
    attached,
    stillsAsked,
    parts,
    draws,
    planes,
    notices,
  };
}

test('a video plane reattaches only when its source names another URL', (t) => {
  let url = '/api/cctv/media/cam-1?ts=1';
  const { runtime, attached, parts } = harness(t, () => url);
  assert.equal(attached.length, 1);
  assert.equal(runtime.mode, 'video');

  // The same source asked again (a new time stamp) keeps its stream.
  url = '/api/cctv/media/cam-1?ts=2';
  parts.projection.syncMediaSources();
  assert.equal(attached.length, 1);

  // A new source (another start time, another token) replaces it.
  url = 'https://media.example/cam-1/master.m3u8?t=abc&at=1000';
  parts.projection.syncMediaSources();
  assert.equal(attached.length, 2);
  assert.equal(attached[0].disposed, true);
  assert.equal(attached[1].url, url);
});

test('a plane that failed to stills plays again once its source gives a new URL', (t) => {
  let url = 'https://media.example/cam-1/master.m3u8?t=a';
  const { runtime, attached, parts } = harness(t, () => url);
  attached[0].options.onFailure();
  assert.equal(runtime.mode, 'image');
  assert.equal(runtime.video, null);

  parts.projection.syncMediaSources();
  assert.equal(attached.length, 1, 'the URL that failed is not tried again');

  url = 'https://media.example/cam-1/master.m3u8?t=b';
  parts.projection.syncMediaSources();
  assert.equal(attached.length, 2);
  assert.equal(runtime.mode, 'video');
});

test('no media URL shows stills until the source gives one', (t) => {
  let url = null;
  const { runtime, attached, stillsAsked, parts } = harness(t, () => url);
  assert.equal(attached.length, 0);
  assert.equal(runtime.mode, 'image');
  assert.ok(runtime.image);

  url = 'https://media.example/cam-1/master.m3u8?at=5';
  parts.projection.syncMediaSources();
  assert.equal(attached.length, 1);
  assert.equal(runtime.mode, 'video');

  url = null;
  parts.projection.syncMediaSources();
  assert.equal(attached[0].disposed, true);
  assert.equal(runtime.mode, 'image');
  assert.ok(stillsAsked.length >= 1);
});

test('a recorded stream waiting for video shows stills and keeps its stream', (t) => {
  const { runtime, attached } = harness(t, () => '/m?at=5');
  attached[0].options.onStills();
  assert.equal(runtime.mode, 'image');
  assert.equal(attached[0].disposed, false);
  attached[0].options.onVideo();
  assert.equal(runtime.mode, 'video');
});

test('the layer pauses and resumes every attached stream, and one attached while paused starts paused', async (t) => {
  const { state, attached, parts } = harness(t, () => '/m?at=5');
  const { methods } = createControls({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
      activation: {},
    },
    parts,
    source: { getMediaUrl: () => '/clip.mp4' },
  });
  const calls = [];
  attached[0].pause = () => calls.push('pause');
  attached[0].resume = () => calls.push('resume');
  methods.pauseStreams();
  methods.resumeStreams();
  assert.deepEqual(calls, ['pause', 'resume']);

  methods.pauseStreams();
  const video = videoElement();
  const handle = methods.attachCameraStream(video, {
    url: '/clip.mp4',
    feedType: 'mp4',
  });
  assert.ok(state._streams.has(handle));
  video.dispatchEvent(new Event('canplay'));
  assert.equal(video.played, 0);
  methods.resumeStreams();
  assert.equal(video.played, 1);
  handle.dispose();
  assert.equal(state._streams.has(handle), false);
});

test('a docked stream source with no media URL is no stream', (t) => {
  let url = null;
  const { state, parts } = harness(t, () => url);
  const { methods } = createControls({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
      activation: {},
    },
    parts,
    source: { getMediaUrl: () => url },
  });
  assert.equal(methods.streamSourceForCamera('cam-1'), null);
  url = '/m?at=1&ts=7';
  assert.deepEqual(methods.streamSourceForCamera('cam-1'), {
    url,
    feedType: 'hls',
    key: '/m?at=1',
  });
});

test('a plane waiting for video draws its stills in the projection loop', (t) => {
  const { state, record, runtime, attached, parts } = harness(
    t,
    () => '/m?at=5',
  );
  const queue = [];
  const original = {
    request: globalThis.requestAnimationFrame,
    cancel: globalThis.cancelAnimationFrame,
  };
  globalThis.requestAnimationFrame = (step) => queue.push(step);
  globalThis.cancelAnimationFrame = () => queue.splice(0);
  t.after(() => {
    globalThis.requestAnimationFrame = original.request;
    globalThis.cancelAnimationFrame = original.cancel;
  });
  const drawn = [];
  Object.assign(parts.frames, {
    drawProjectionFrame: (active) => drawn.push(active),
    refreshProjectionTextures() {},
  });
  parts.model.projectionLoopIsNeeded = () => true;
  parts.model.projectionWorkIsNeeded = () => false;
  parts.rendering.refreshCctvFocusStyles = () => {};
  parts.selection = { getActiveRecord: () => record };
  state._projectionRaf = 0;
  record.projection = runtime;
  parts.projection.startProjectionLoop();
  queue.shift()();
  assert.equal(drawn.length, 0, 'a playing video draws itself');
  attached[0].options.onStills();
  queue.shift()();
  assert.equal(drawn.length, 1, 'its stills are drawn while it waits');
  parts.projection.stopProjectionLoop();
});

test('a plane keeps its last frame while its stream reloads, until the new one plays', (t) => {
  const { runtime, attached, draws, planes } = harness(t, () => '/m?at=5');
  const video = runtime.video;
  Object.assign(video, { videoWidth: 640, videoHeight: 360 });
  video.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(planes.at(-1)?.video, video);

  runtime.lastFrameSignature = 'a still';
  runtime.drawnImageStamp = 5;
  attached[0].options.onHold();
  assert.deepEqual(draws, [video], 'the frame is drawn onto the canvas');
  assert.equal(runtime.lastFrameSignature, null, 'the next still draws');
  assert.equal(runtime.drawnImageStamp, -1);
  assert.equal(planes.at(-1)?.canvas, runtime.canvas);
  video.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(planes.at(-1)?.canvas, runtime.canvas, 'still held');

  attached[0].options.onVideo();
  assert.equal(planes.at(-1)?.video, video);
  assert.equal(runtime.frozen, false);
});

test('a plane waiting for video is published so a docked view follows it', async (t) => {
  const { runtime, attached, notices } = harness(t, () => '/m?at=5');
  attached[0].options.onStills();
  assert.equal(runtime.waiting, true);
  await Promise.resolve();
  assert.equal(notices.length, 1);
  attached[0].options.onVideo();
  assert.equal(runtime.waiting, false);
  await Promise.resolve();
  assert.equal(notices.length, 2);
});

test('streams that fail leave the layer list of attached streams', (t) => {
  const { state, parts } = harness(t, () => '/clip.mp4');
  const { methods } = createControls({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
      activation: {},
    },
    parts,
    source: { getMediaUrl: () => '/clip.mp4' },
  });
  const before = state._streams.size;
  for (let i = 0; i < 5; i++) {
    const video = videoElement();
    methods.attachCameraStream(video, { url: '/clip.mp4', feedType: 'mp4' });
    video.dispatchEvent(new Event('error'));
  }
  assert.equal(state._streams.size, before);
});

test('a stream that fails while waiting for video no longer counts as waiting', async (t) => {
  const { runtime, attached, parts } = harness(t, () => '/m?at=5');
  attached[0].options.onStills();
  assert.equal(runtime.waiting, true);
  const published = [];
  parts.presentation.notifyListeners = () => published.push(runtime.waiting);
  attached[0].options.onFailure();
  assert.deepEqual(published, [false], 'published as stills, not waiting');
});

test('showPast says whether the cameras show the past, publishing once per change', (t) => {
  const { state, parts } = harness(t, () => '/m?at=5');
  let notified = 0;
  const { methods } = createControls({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
      activation: {},
    },
    parts: { ...parts, presentation: { notifyListeners: () => notified++ } },
    source: { getMediaUrl: () => '/clip.mp4' },
  });
  assert.equal(state._showingPast, false);
  methods.showPast(true);
  methods.showPast(true);
  assert.equal(state._showingPast, true);
  assert.equal(notified, 1);
  methods.showPast(false);
  assert.equal(state._showingPast, false);
  assert.equal(notified, 2);
});
