// src/ui/dockedCamera.test.mjs — the docked view says "live" only over a
// picture that moves or a frame that loaded: a video camera keeps playing its
// own stream after Cameras goes off (shared with the map while it is on, held
// by the dock after, one connection at a time), and shows only its own last
// frame, paused, when the stream cannot go on; a still camera is loading,
// live or failed as its frames load, fail or come back blank.
import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { useCctvStore } from './stores/cctv.js';
import { useEntityCardStore } from './stores/entityCard.js';
import { useDockedStore } from './stores/docked.js';
import {
  _setBlankFrameCheckForTest,
  _setFrameStillCaptureForTest,
} from './frameStill.js';
import { presentCctvPanel } from './cctvPresentation.js';
import DockedView from './views/panels/DockedView.vue';

// The dock paints on animation frames; a frame asked for after its own
// runs once it has painted.
const frames = () => new Promise((resolve) => requestAnimationFrame(resolve));

const camera = {
  id: 'deldot-7',
  name: 'DE 7 @ VALLEY RD',
  lat: 39.7749,
  lon: -75.7154,
};
const KEY = `cctv:${camera.id}`;
const streamFor = (id) => ({
  url: `/api/cctv/media/${id}?ts=1`,
  feedType: 'hls',
});

function decoded(video) {
  for (const [name, value] of Object.entries({
    readyState: 4,
    videoWidth: 1280,
    videoHeight: 720,
  }))
    Object.defineProperty(video, name, { value, configurable: true });
  let time = 0;
  Object.defineProperty(video, 'currentTime', {
    get: () => (time += 1),
    configurable: true,
  });
}

// Cameras with one docked camera; the layer module as the dock reads it.
function dock(
  t,
  {
    stream = streamFor,
    frameUrl = `/api/cctv/frame/${camera.id}`,
    refreshMs = 10_000,
    sourceKind = 'upstream-image',
  } = {},
) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const mapVideo = {
    readyState: 0,
    videoWidth: 0,
    videoHeight: 0,
    currentTime: 0,
  };
  const layer = { enabled: true };
  const attached = [];
  const sharedHolds = [];
  const frameReads = [];
  const module = {
    setVideoConsumer: (surface, id) => sharedHolds.push([surface, id]),
    getActiveVideoElement: () => (layer.enabled ? mapVideo : null),
    streamSourceForCamera: (id) => stream?.(id),
    attachCameraStream(video, source, options) {
      const hold = {
        video,
        source,
        onFailure: options.onFailure,
        options,
        disposed: false,
        dispose: () => (hold.disposed = true),
      };
      attached.push(hold);
      return hold;
    },
    frameUrlForCamera: (id) => {
      frameReads.push(id);
      const url = typeof frameUrl === 'function' ? frameUrl(id) : frameUrl;
      return frameUrl
        ? {
            url,
            refreshMs,
            readImage: async (_signal, { liveOnly } = {}) => {
              assert.equal(liveOnly, true, 'the dock requests camera imagery');
              return { url, sourceKind, release() {} };
            },
          }
        : null;
    },
    cameraDetails: () =>
      layer.enabled ? { refreshMs: 10_000, provider: 'Camera network' } : null,
  };
  const cards = useEntityCardStore(pinia);
  const manager = {
    layers: new Map([['cctv', { module }]]),
    isEnabled: (id) => id === 'cctv' && layer.enabled,
  };
  cards.connect({
    dataManager: () => manager,
  });
  const draws = [];
  const clears = [];
  const realGetContext = globalThis.HTMLCanvasElement.prototype.getContext;
  globalThis.HTMLCanvasElement.prototype.getContext = () => ({
    drawImage: (source) => draws.push(source),
    clearRect: () => clears.push(true),
  });
  const kept = [];
  _setFrameStillCaptureForTest(async ({ shown }) => {
    kept.push(shown);
    return `data:image/jpeg;base64,KEPT${kept.length}`;
  });
  const cctv = useCctvStore(pinia);
  const app = createApp(DockedView).use(pinia);
  t.after(() => {
    app.unmount();
    cards.connect(null);
    _setFrameStillCaptureForTest(null);
    _setBlankFrameCheckForTest(null);
    globalThis.HTMLCanvasElement.prototype.getContext = realGetContext;
  });
  const docked = useDockedStore(pinia);
  const open = (source) => {
    docked.dock({
      key: KEY,
      kind: 'camera',
      title: camera.name,
      source,
      identity: { layerId: 'cctv', id: camera.id },
    });
    app.mount(document.body.appendChild(document.createElement('div')));
  };
  // Cameras on with this camera active and playing on the map, or off.
  const camerasOn = (
    on,
    { video = true, waiting = false, past = false } = {},
  ) => {
    layer.enabled = on;
    const active = { id: camera.id, isVideo: video, videoWaiting: waiting };
    cctv.publish(
      presentCctvPanel(
        on
          ? {
              enabled: true,
              count: 1,
              cameraIndex: [active],
              activeCameraId: camera.id,
              activeCamera: active,
              showingPast: past,
            }
          : { enabled: false, count: 1, cameraIndex: [] },
        on,
      ),
    );
    cctv.setLive(on && video);
  };
  return {
    open,
    camerasOn,
    cctv,
    mapVideo,
    sharedHolds,
    attached,
    frameReads,
    draws,
    clears,
    kept,
    docked,
  };
}

const $ = (selector) => document.querySelector(selector);
const tag = () => $('.docked-view__tag')?.textContent || '';
const dot = () => $('.docked-view .feed-dot')?.dataset.state;
const wait = () => $('.docked-view .docked-view__wait')?.textContent || '';
// The page shown or hidden, as a browser tab says it.
function setHidden(hidden) {
  Object.defineProperty(document, 'hidden', {
    value: hidden,
    configurable: true,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}
async function settle() {
  await nextTick();
  await frames();
  await nextTick();
}

// Advance the dock's polling interval independently of the real animation frames.
function pollClock(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 100_000 });
  return async () => {
    await nextTick();
    t.mock.timers.tick(2000);
    await nextTick();
  };
}

test('a docked stream camera keeps playing its own stream after Cameras goes off, never another picture', async (t) => {
  const poll = pollClock(t);
  const scene = dock(t);
  scene.camerasOn(true);
  scene.open();
  await settle();
  assert.deepEqual(scene.sharedHolds, [['dock', camera.id]]);
  const canvas = $('canvas.docked-view__stream');
  assert.ok(canvas, 'the stream plays in the dock');
  assert.equal(tag(), 'Docked · loading', 'not live before a frame is drawn');
  assert.equal(dot(), 'loading');
  assert.equal(wait(), 'Acquiring frame…');
  assert.equal(
    scene.attached.length,
    0,
    'shared with the map: no second connection',
  );

  decoded(scene.mapVideo);
  await settle();
  assert.equal(tag(), 'Docked · live');
  assert.equal(wait(), '');
  assert.ok(
    scene.draws.length > 0 &&
      scene.draws.every((source) => source === scene.mapVideo),
  );

  // Cameras off: the map lets its decoder go; the dock holds the stream.
  scene.camerasOn(false);
  await settle();
  assert.deepEqual(scene.sharedHolds.at(-1), ['dock', null]);
  assert.equal(scene.attached.length, 1, 'one connection of its own');
  assert.deepEqual(scene.attached[0].source, streamFor(camera.id));
  assertSameNode(
    $('canvas.docked-view__stream'),
    canvas,
    'the same canvas, its last frame kept',
  );
  assertSameNode($('.docked-view img'), null, 'no other picture');
  assert.equal(
    tag(),
    'Docked · loading',
    'loading again, not live over a held frame',
  );
  assert.equal(wait(), '', 'its last frame stays drawn meanwhile');

  decoded(scene.attached[0].video);
  const before = scene.draws.length;
  await settle();
  assert.ok(
    scene.draws.length > before &&
      scene.draws
        .slice(before)
        .every((source) => source === scene.attached[0].video),
  );
  assert.equal(tag(), 'Docked · live');
  assert.deepEqual(
    scene.frameReads,
    [],
    'its frame URL (another picture altogether) is never read',
  );

  // Clear all, a later tick: still the one hold, still live.
  await poll();
  await settle();
  assert.equal(scene.attached.length, 1);
  assert.equal(scene.attached[0].disposed, false);
  assert.equal(tag(), 'Docked · live');

  // Cameras back on: the map's decoder again, and the dock lets its own go.
  scene.camerasOn(true);
  await settle();
  assert.equal(scene.attached[0].disposed, true, 'never two connections');

  // Closing the dock releases everything.
  scene.camerasOn(false);
  await settle();
  assert.equal(scene.attached.length, 2);
  scene.docked.close();
  await settle();
  assert.equal(scene.attached[1].disposed, true, 'released with the dock');
});

test('a docked camera playing the past says replay, and live again at now', async (t) => {
  pollClock(t);
  const scene = dock(t);
  scene.camerasOn(true, { past: true });
  scene.open();
  await settle();
  decoded(scene.mapVideo);
  await settle();
  assert.equal(tag(), 'Docked · replay');
  assert.equal(dot(), 'replay', 'playing, without the live pulse');
  assert.deepEqual(
    scene.docked.feedOf(KEY),
    { key: KEY, dot: 'replay', text: 'Docked · replay' },
    'its pin and card say the same',
  );
  scene.camerasOn(true);
  await settle();
  assert.equal(tag(), 'Docked · live');
});

test('a docked still camera reads its latest still, so it stays live while the cameras show the past', async (t) => {
  const scene = dock(t, { stream: null, frameUrl: () => '/frame.jpg' });
  scene.camerasOn(true, { video: false, past: true });
  scene.open();
  await nextTick();
  $('.docked-view img').dispatchEvent(new Event('load'));
  await nextTick();
  assert.equal(tag(), 'Docked · live');
  assert.equal(dot(), 'live');
});

test('a docked stream that cannot go on shows only its own last frame, paused', async (t) => {
  const scene = dock(t);
  scene.camerasOn(true);
  scene.open({ provider: 'Camera network', credit: 'City camera operator' });
  decoded(scene.mapVideo);
  await settle();
  await settle();
  assert.equal(scene.kept.length, 1, 'its drawn frame is kept');
  assert.equal($('.docked-view__credit').textContent, 'Camera network');
  scene.camerasOn(false);
  await settle();
  scene.attached[0].onFailure();
  await settle();
  assertSameNode($('canvas.docked-view__stream'), null, 'no stream left');
  assert.equal(
    $('.docked-view img')?.getAttribute('src'),
    'data:image/jpeg;base64,KEPT1',
    'that camera’s own last frame',
  );
  assert.equal(
    $('.docked-view__credit').textContent,
    'Camera network · City camera operator',
  );
  assert.equal(tag(), 'Docked · paused');
  assert.equal(dot(), 'paused');
  assert.deepEqual(scene.frameReads, [], 'never another source');
});

test('a docked stream that failed tries again: after a growing wait, and at once when the page shows again', async (t) => {
  t.after(() => setHidden(false));
  const scene = dock(t);
  scene.camerasOn(true);
  scene.open();
  decoded(scene.mapVideo);
  await settle();
  await settle();
  scene.camerasOn(false);
  await settle();
  assert.equal(scene.attached.length, 1, 'the dock holds the stream itself');
  // The retry waits on a timer the test moves; from here on only nextTick is awaited.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  scene.attached[0].onFailure();
  await nextTick();
  assert.equal(scene.attached[0].disposed, true);
  t.mock.timers.tick(4_999);
  await nextTick();
  assert.equal(scene.attached.length, 1, 'not before the first wait');
  t.mock.timers.tick(1);
  await nextTick();
  assert.equal(scene.attached.length, 2, 'one try after 5 s');
  scene.attached[1].onFailure();
  await nextTick();
  t.mock.timers.tick(5_000);
  await nextTick();
  assert.equal(scene.attached.length, 2, 'the second wait is longer');
  setHidden(true);
  await nextTick();
  setHidden(false);
  await nextTick();
  assert.equal(scene.attached.length, 3, 'a page shown again tries at once');
});

test('a docked stream that keeps failing waits 5 s, 15 s, 45 s, then every 2 min', async (t) => {
  const scene = dock(t);
  scene.camerasOn(true);
  scene.open();
  decoded(scene.mapVideo);
  await settle();
  await settle();
  scene.camerasOn(false);
  await settle();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [i, waitMs] of [
    5_000, 15_000, 45_000, 120_000, 120_000,
  ].entries()) {
    scene.attached.at(-1).onFailure();
    await nextTick();
    t.mock.timers.tick(waitMs - 1);
    await nextTick();
    assert.equal(scene.attached.length, i + 1, `not before ${waitMs} ms`);
    t.mock.timers.tick(1);
    await nextTick();
    assert.equal(scene.attached.length, i + 2, `one try after ${waitMs} ms`);
  }
});

test('a first failed dock hold retains the settled card image after the card releases it', async (t) => {
  const scene = dock(t);
  scene.camerasOn(true, { video: false });
  scene.cctv.setFrame({
    cameraId: camera.id,
    src: '/settled.jpg',
    currentSrc: '/pending.jpg',
    hasFrame: true,
    loading: true,
  });
  scene.open();
  await nextTick();
  scene.cctv.setFrame({ cameraId: '', src: '' });
  scene.attached[0].onFailure();
  await nextTick();
  assert.equal($('.docked-view img')?.getAttribute('src'), '/settled.jpg');
  assert.equal(dot(), 'paused');
  assert.deepEqual(scene.frameReads, []);
});

test('a slow dock refresh settles before another timestamped image is requested', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100_000 });
  const scene = dock(t, {
    stream: null,
    frameUrl: () => '/frame.jpg?ts=' + Date.now(),
  });
  scene.camerasOn(true, { video: false });
  scene.open();
  await nextTick();
  const image = () => $('.docked-view img');
  const src = () => image()?.getAttribute('src');
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await nextTick();
  };
  const first = src();
  await advance(12_000);
  assert.equal(src(), first, 'the initial frame is still pending');
  image().dispatchEvent(new Event('load'));
  await nextTick();
  assert.equal(dot(), 'live');
  await advance(10_000);
  const second = src();
  assert.notEqual(second, first);
  await advance(12_000);
  assert.equal(src(), second, 'a replacement also gets time to settle');
  await advance(60_000);
  assert.notEqual(src(), second, 'a hung request eventually yields to a retry');
});

for (const sourceKind of [
  'streetview',
  'synthetic',
  'provider-maintenance',
  null,
]) {
  test(
    'a proxy fallback is unavailable and never saved: ' + sourceKind,
    async (t) => {
      const scene = dock(t, { stream: null, sourceKind });
      scene.camerasOn(true, { video: false });
      scene.open();
      await nextTick();
      await nextTick();
      const image = $('.docked-view img');
      image.dispatchEvent(new Event('load'));
      await nextTick();
      assert.equal(tag(), 'Docked · frame unavailable');
      scene.docked.close();
      await nextTick();
      assert.equal(scene.kept.length, 0);
      assert.equal(scene.docked.lastStillOf(KEY), '');
    },
  );
}

test('a docked still camera is live only once a real frame has loaded', async (t) => {
  const scene = dock(t, { stream: null });
  scene.camerasOn(true, { video: false });
  scene.open();
  await settle();
  const frame = $('.docked-view__frame');
  assert.ok(frame, 'the 16:9 box is there before the first frame');
  const image = $('.docked-view img');
  assert.equal(image.getAttribute('src'), `/api/cctv/frame/${camera.id}`);
  assert.equal(tag(), 'Docked · loading');
  assert.equal(dot(), 'loading');
  assert.equal(wait(), 'Acquiring frame…');

  image.dispatchEvent(new Event('load'));
  await settle();
  assert.equal(tag(), 'Docked · live');
  assert.equal(dot(), 'live');
  assert.equal(wait(), '');

  // An upstream that answers with an error, or a black frame (rate limited).
  image.dispatchEvent(new Event('error'));
  await settle();
  assert.equal(tag(), 'Docked · frame unavailable');
  assert.equal(dot(), 'lost');
  assert.equal(wait(), 'Frame unavailable');
  _setBlankFrameCheckForTest(() => true);
  const keptBefore = scene.kept.length;
  image.dispatchEvent(new Event('load'));
  await settle();
  assert.equal(
    tag(),
    'Docked · frame unavailable',
    'a black frame is not live',
  );
  assert.equal(scene.kept.length, keptBefore, 'and is never kept for the pin');
  _setBlankFrameCheckForTest(() => false);
  image.dispatchEvent(new Event('load'));
  await settle();
  assert.equal(tag(), 'Docked · live');
});

test('the dock publishes what it says, so a stalled stream is never live on its pin or card', async (t) => {
  // A clock the test moves, read by the dock's painter.
  let clock = 0;
  const realFrame = globalThis.requestAnimationFrame;
  const realCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (paint) =>
    setImmediate(() => paint((clock += 16)));
  globalThis.cancelAnimationFrame = (handle) => clearImmediate(handle);
  t.after(() => {
    globalThis.requestAnimationFrame = realFrame;
    globalThis.cancelAnimationFrame = realCancel;
  });
  const scene = dock(t);
  scene.camerasOn(true);
  scene.open();
  await settle();
  const published = () => scene.docked.feedOf(KEY);
  assert.deepEqual(
    { ...published() },
    { key: KEY, dot: 'loading', text: 'Docked · loading' },
  );

  decoded(scene.mapVideo);
  await settle();
  assert.equal(tag(), 'Docked · live');
  assert.deepEqual(
    { ...published() },
    { key: KEY, dot: 'live', text: 'Docked · live' },
  );

  // The decoder stops giving new frames: past the stall time it is stalled.
  Object.defineProperty(scene.mapVideo, 'currentTime', {
    value: 1,
    configurable: true,
  });
  // Past the painter's frame interval, so that last frame is drawn.
  clock += 1_000;
  await settle();
  clock += 20_000;
  await settle();
  assert.equal(tag(), 'Docked · stalled');
  assert.equal(dot(), 'paused');
  assert.deepEqual(
    { ...published() },
    { key: KEY, dot: 'paused', text: 'Docked · stalled' },
  );

  // Its own hold fails once Cameras is off: paused on its last frame.
  scene.camerasOn(false);
  await settle();
  scene.attached[0].onFailure();
  await settle();
  assert.equal(tag(), 'Docked · paused');
  assert.equal(published().dot, 'paused');
  assert.equal(published().text, 'Docked · paused');

  // Closed: nothing is published for it.
  scene.docked.close();
  await settle();
  assert.equal(scene.docked.feedOf(KEY), null);
});

test('while Context is the full-height column the dock is hidden and paused, and shrinking brings it back live', async (t) => {
  const poll = pollClock(t);
  const scene = dock(t);
  scene.camerasOn(false);
  scene.open();
  await settle();
  decoded(scene.attached[0].video);
  await settle();
  assert.equal(tag(), 'Docked · live');
  const view = $('.docked-view');

  // Expanded: hidden, its own stream let go, nothing painted.
  scene.docked.setStowed(true);
  await settle();
  assert.equal(view.style.display, 'none', 'hidden');
  assert.equal(scene.attached[0].disposed, true, 'no stream of its own');
  const draws = scene.draws.length;
  await poll();
  await settle();
  assert.equal(scene.draws.length, draws, 'no painting');
  assert.equal(scene.attached.length, 1, 'no new hold while hidden');
  assert.deepEqual(scene.frameReads, []);
  assert.equal(scene.docked.feedOf(KEY).text, 'Docked · paused');

  // Shrunk: shown, and the stream held and painted again.
  scene.docked.setStowed(false);
  await settle();
  assert.equal(view.style.display, '', 'shown again');
  assert.equal(scene.attached.length, 2, 'its stream held again');
  decoded(scene.attached[1].video);
  await settle();
  assert.ok(scene.draws.length > draws, 'painted again');
  assert.equal(tag(), 'Docked · live');
});

test('a docked still camera reads no frame while hidden under the column, and reads one when shown', async (t) => {
  const poll = pollClock(t);
  const scene = dock(t, { stream: null });
  scene.camerasOn(false, { video: false });
  scene.open();
  await settle();
  const reads = scene.frameReads.length;
  assert.ok(reads > 0, 'read while shown');
  scene.docked.setStowed(true);
  await poll();
  await settle();
  assert.equal(scene.frameReads.length, reads, 'no frame request while hidden');
  scene.docked.setStowed(false);
  await settle();
  assert.equal(scene.frameReads.length, reads + 1, 'read again at once');
});

test('a still camera docked from its card shows the card’s frame first, then reads its own on its interval', async (t) => {
  const poll = pollClock(t);
  const scene = dock(t, { stream: null, refreshMs: 0 });
  // The card showed a frame, then docking took its preview away.
  scene.cctv.setFrame({
    cameraId: camera.id,
    src: '/api/cctv/frame/card?ts=42',
  });
  scene.camerasOn(false, { video: false });
  scene.open();
  await settle();
  assert.equal(
    $('.docked-view img')?.getAttribute('src'),
    '/api/cctv/frame/card?ts=42&liveOnly=1',
    'the card’s frame at once',
  );
  await poll();
  await settle();
  assert.ok(scene.frameReads.length > 0, 'the dock asks for a fresh frame');
  assert.equal(
    $('.docked-view img')?.getAttribute('src'),
    `/api/cctv/frame/${camera.id}`,
    'and shows it, not the card’s old one',
  );
});

test('a docked still camera reads no frame while the page is hidden, and reads one on return', async (t) => {
  const poll = pollClock(t);
  t.after(() => setHidden(false));
  const scene = dock(t, { stream: null });
  scene.camerasOn(false, { video: false });
  scene.open();
  await settle();
  const reads = scene.frameReads.length;
  assert.ok(reads > 0, 'read while shown');
  setHidden(true);
  await poll();
  await settle();
  assert.equal(
    scene.frameReads.length,
    reads,
    'no frame request in a background tab',
  );
  setHidden(false);
  await settle();
  assert.equal(scene.frameReads.length, reads + 1, 'read again at once');
});

for (const mode of [
  'cockpit-mode',
  'ui-clean-view',
  'recording-mode',
  'stories-mode',
]) {
  test(`while ${mode} hides the corner the dock holds no stream, paints nothing and reads nothing`, async (t) => {
    const poll = pollClock(t);
    t.after(() => document.body.classList.remove(mode));
    const scene = dock(t);
    scene.camerasOn(false);
    scene.open();
    await settle();
    decoded(scene.attached[0].video);
    await settle();
    assert.equal(tag(), 'Docked · live');

    document.body.classList.add(mode);
    await settle();
    assert.equal(scene.attached[0].disposed, true, 'its stream let go');
    const draws = scene.draws.length;
    await poll();
    await settle();
    assert.equal(scene.draws.length, draws, 'no painting');
    assert.equal(scene.attached.length, 1, 'no new hold while hidden');
    assert.deepEqual(scene.frameReads, []);
    assert.equal(scene.docked.feedOf(KEY).text, 'Docked · paused');

    document.body.classList.remove(mode);
    await settle();
    assert.equal(scene.attached.length, 2, 'its stream held again');
    decoded(scene.attached[1].video);
    await settle();
    assert.ok(scene.draws.length > draws, 'painted again');
    assert.equal(tag(), 'Docked · live');
  });
}

test('a docked still camera reads no frame while clean view hides the corner', async (t) => {
  const poll = pollClock(t);
  t.after(() => document.body.classList.remove('ui-clean-view'));
  const scene = dock(t, { stream: null });
  scene.camerasOn(false, { video: false });
  scene.open();
  await settle();
  const reads = scene.frameReads.length;
  document.body.classList.add('ui-clean-view');
  await poll();
  await settle();
  assert.equal(scene.frameReads.length, reads, 'no frame request while hidden');
  document.body.classList.remove('ui-clean-view');
  await settle();
  assert.equal(scene.frameReads.length, reads + 1, 'read again at once');
});

test('docking another camera over a playing one never keeps the first camera’s frame as its still', async (t) => {
  const scene = dock(t);
  scene.camerasOn(false);
  scene.open();
  await settle();
  assert.deepEqual(
    scene.attached.map(({ source }) => source.url),
    ['/api/cctv/media/deldot-7?ts=1'],
  );
  const first = scene.attached[0];
  decoded(first.video);
  await settle();
  await settle();
  assert.equal(scene.kept.length, 1, 'the first camera’s frame is kept');

  const OTHER = 'cctv:deldot-8';
  scene.docked.dock({
    key: OTHER,
    kind: 'camera',
    title: 'DE 8',
    identity: { layerId: 'cctv', id: 'deldot-8' },
  });
  await settle();
  assert.equal(first.disposed, true, 'the previous stream was released');
  assert.deepEqual(
    scene.attached
      .filter((hold) => !hold.disposed)
      .map(({ source }) => source.url),
    ['/api/cctv/media/deldot-8?ts=1'],
  );
  assert.equal(scene.kept.length, 1, 'nothing kept before its own frame');
  assert.ok(!scene.docked.lastStillOf(OTHER), 'no still of another camera');

  decoded(scene.attached[1].video);
  await settle();
  await settle();
  assert.equal(scene.kept.length, 2, 'its own first frame is kept');
  assert.ok(scene.docked.lastStillOf(OTHER));
});

test('closing the dock while Context is folded moves focus to Context’s fold button', async (t) => {
  const scene = dock(t, { stream: null });
  const panel = document.body.appendChild(document.createElement('section'));
  panel.id = 'global-context-panel';
  panel.className = 'collapsed';
  const body = panel.appendChild(document.createElement('div'));
  body.className = 'cyber-panel-body';
  body.tabIndex = -1;
  const fold = panel.appendChild(document.createElement('button'));
  fold.className = 'panel-collapse-btn';
  fold.dataset.collapseTarget = 'global-context-panel';
  scene.camerasOn(false, { video: false });
  scene.open();
  await settle();
  $('[aria-label="Close the docked view"]').click();
  await settle();
  assertSameNode(
    document.activeElement,
    fold,
    'focus stays on something shown',
  );

  // Unfolded, its body takes focus.
  panel.className = '';
  scene.docked.dock({
    key: KEY,
    kind: 'camera',
    title: camera.name,
    identity: { layerId: 'cctv', id: camera.id },
  });
  await settle();
  $('[aria-label="Close the docked view"]').click();
  await settle();
  assertSameNode(document.activeElement, body);
});

test('a dock stream retry keeps the last frame until the new stream draws', async (t) => {
  const scene = dock(t);
  scene.camerasOn(true);
  scene.open();
  decoded(scene.mapVideo);
  await settle();
  await settle();
  scene.camerasOn(false);
  await settle();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  scene.attached[0].onFailure();
  await nextTick();
  await nextTick();
  assert.equal(
    $('.docked-view img')?.getAttribute('src'),
    'data:image/jpeg;base64,KEPT1',
  );
  t.mock.timers.tick(5_000);
  await nextTick();
  await nextTick();
  assert.equal(scene.attached.length, 2, 'the retry attaches');
  assert.equal(
    $('.docked-view img')?.getAttribute('src'),
    'data:image/jpeg;base64,KEPT1',
    'the saved picture stays during the retry',
  );
  assert.equal(wait(), '', 'no wait text over the kept frame');
  assert.equal(tag(), 'Docked · paused');
});

test('a dock retry does not attach a stream the layer no longer offers', async (t) => {
  let available = true;
  const scene = dock(t, { stream: (id) => (available ? streamFor(id) : null) });
  scene.camerasOn(true);
  scene.open();
  decoded(scene.mapVideo);
  await settle();
  await settle();
  scene.camerasOn(false);
  await settle();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  available = false;
  scene.attached[0].onFailure();
  await nextTick();
  t.mock.timers.tick(5_000);
  await nextTick();
  await nextTick();
  assert.equal(
    scene.attached.length,
    1,
    'no retry while the layer offers no stream',
  );
  assert.equal(
    $('.docked-view img')?.getAttribute('src'),
    'data:image/jpeg;base64,KEPT1',
    'the paused last frame stays',
  );
});

for (const change of ['replaced', 'cleared']) {
  test(`dock retains pictured capture time when the card frame is ${change}`, async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 100_000 });
    const scene = dock(t, { stream: null, refreshMs: 10_000 });
    scene.cctv.setFrame({
      cameraId: camera.id,
      src: 'blob:frameA',
      hasFrame: true,
      timeLabel: '12:00:00',
      timeIso: '2026-11-27T12:00:00Z',
    });
    scene.camerasOn(true, { video: false });
    scene.open();
    await nextTick();
    await nextTick();
    _setBlankFrameCheckForTest(() => false);
    $('.docked-view img').dispatchEvent(new Event('load'));
    await nextTick();
    await nextTick();
    assert.equal($('.docked-view__time')?.textContent.trim(), '12:00:00');
    if (change === 'replaced')
      scene.cctv.setFrame({
        cameraId: camera.id,
        src: 'blob:frameB',
        hasFrame: true,
        timeLabel: '12:00:10',
        timeIso: '2026-11-27T12:00:10Z',
      });
    else scene.cctv.setFrame({ cameraId: '', src: '' });
    await nextTick();
    await nextTick();
    assert.equal(
      $('.docked-view img')?.getAttribute('src'),
      'blob:frameA',
      'the dock still shows frame A',
    );
    assert.equal(
      $('.docked-view__time')?.textContent.trim(),
      '12:00:00',
      "and keeps A's capture time",
    );
    assert.equal(
      $('.docked-view__time')?.getAttribute('datetime'),
      '2026-11-27T12:00:00Z',
    );
  });
}

test('a docked stream is replaced only when the layer gives another URL, also after a failure', async (t) => {
  let url = `/api/cctv/media/${camera.id}?ts=1`;
  const scene = dock(t, {
    stream: () => ({
      url,
      feedType: 'hls',
      key: url.replace(/[?&]ts=\d+/, ''),
    }),
  });
  scene.camerasOn(true);
  scene.open();
  decoded(scene.mapVideo);
  await settle();
  scene.camerasOn(false);
  await settle();
  assert.equal(scene.attached.length, 1);

  // The same source with a new time stamp keeps the playing hold.
  url = `/api/cctv/media/${camera.id}?ts=2`;
  scene.camerasOn(false);
  await settle();
  assert.equal(scene.attached.length, 1);

  // Another source replaces it at once.
  url = `https://media.example/${camera.id}/master.m3u8?at=1000`;
  scene.camerasOn(false);
  await settle();
  assert.equal(scene.attached.length, 2);
  assert.equal(scene.attached[0].disposed, true);
  assert.equal(scene.attached[1].source.url, url);

  // After a failure, a new URL plays without waiting for the retry.
  scene.attached[1].onFailure();
  await settle();
  url = `https://media.example/${camera.id}/master.m3u8?at=2000`;
  scene.camerasOn(false);
  await settle();
  assert.equal(scene.attached.length, 3);
  assert.equal(scene.attached[2].source.url, url);
});

test('a docked camera whose source offers no video shows its stills, and plays once it does', async (t) => {
  let url = null;
  const scene = dock(t, {
    stream: () => (url ? { url, feedType: 'hls' } : null),
  });
  scene.camerasOn(false);
  scene.open();
  await settle();
  assert.equal(scene.attached.length, 0);
  assert.ok(scene.frameReads.length > 0, 'its stills are read');

  url = `https://media.example/${camera.id}/master.m3u8?at=1000`;
  scene.camerasOn(false);
  await settle();
  assert.equal(scene.attached.length, 1);
  assert.ok($('canvas.docked-view__stream'), 'the stream plays');
});

test('a docked recorded stream waiting for video shows stills and keeps its hold', async (t) => {
  const poll = pollClock(t);
  const scene = dock(t, {
    stream: () => ({ url: '/m?at=1000', feedType: 'hls' }),
  });
  scene.camerasOn(false);
  scene.open();
  await settle();
  assert.equal(scene.attached.length, 1);
  assert.ok($('canvas.docked-view__stream'));
  const reads = scene.frameReads.length;
  scene.attached[0].options.onStills();
  await settle();
  await poll();
  await settle();
  assert.equal(scene.attached[0].disposed, false, 'the stream stays attached');
  assertSameNode($('canvas.docked-view__stream'), null, 'no stream drawn');
  assert.ok(scene.frameReads.length > reads, 'its stills are read');
  scene.attached[0].options.onVideo();
  await settle();
  assert.ok($('canvas.docked-view__stream'), 'the stream draws again');
  assert.equal(scene.attached.length, 1);
});

test('a docked camera whose map stream waits for video shows stills, with no stream of its own', async (t) => {
  const poll = pollClock(t);
  const scene = dock(t, {
    stream: () => ({ url: '/m?at=1000', feedType: 'hls', key: '/m?at=1000' }),
  });
  scene.camerasOn(true);
  scene.open();
  await settle();
  assert.ok($('canvas.docked-view__stream'), 'shared with the map');
  const reads = scene.frameReads.length;

  // The plane went to stills while its stream waits: the dock follows.
  scene.camerasOn(true, { video: false, waiting: true });
  await settle();
  await poll();
  await settle();
  assert.equal(scene.attached.length, 0, 'no second stream');
  assert.deepEqual(
    scene.sharedHolds.at(-1),
    ['dock', camera.id],
    "the waiting map stream stays the dock's, so video comes back",
  );
  assertSameNode($('canvas.docked-view__stream'), null, 'no stream drawn');
  assert.ok(scene.frameReads.length > reads, 'its stills are read');

  scene.camerasOn(true);
  await settle();
  assert.ok($('canvas.docked-view__stream'), 'the stream draws again');
  assert.equal(scene.attached.length, 0);
});

test('the dock keeps its last frame while its own stream reloads', async (t) => {
  const scene = dock(t, {
    stream: () => ({ url: '/m?at=1000', feedType: 'hls', key: '/m?at=1000' }),
  });
  scene.camerasOn(false);
  scene.open();
  await settle();
  const own = scene.attached[0].video;
  decoded(own);
  await settle();
  await settle();
  assert.ok(scene.draws.includes(own), 'a frame is drawn');
  const clears = scene.clears.length;
  // A reload replaces the media source: the element has no frame meanwhile.
  Object.defineProperty(own, 'readyState', { value: 0, configurable: true });
  scene.attached[0].options.onHold?.();
  await settle();
  await settle();
  assert.ok($('canvas.docked-view__stream'), 'the canvas stays');
  assert.equal(scene.clears.length, clears, 'its last frame is not cleared');
});
