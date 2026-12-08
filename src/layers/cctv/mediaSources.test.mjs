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
  globalThis.document = {
    hidden: false,
    createElement: (tag) =>
      tag === 'video' ? videoElement() : { getContext: () => ({}) },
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
  };
  const notices = [];
  const stillsAsked = [];
  const parts = {
    model: {
      isBrowserOverlayCamera: () => false,
      isVideoFeedCamera: () => true,
      isVideoFeedType: (type) => type === 'hls',
      normalizeFeedType: (type) => type,
      planeOrientationFor: () => ({}),
    },
    frames: {
      mediaUrlFor: () => mediaUrl(),
      paintProjectionPlaceholder() {},
      refreshProjectionImage: () => stillsAsked.push(true),
    },
    drawSets: { writePlane() {} },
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
  return { state, runtime, attached, stillsAsked, parts };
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
