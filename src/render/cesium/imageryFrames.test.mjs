import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test, { mock } from 'node:test';
import {
  MissingTile,
  createTileVideos,
  decodedHeld,
  decodedProvider,
  decodedShownAt,
  framesOf,
  heldFrames,
  layerDrawn,
  shownAt,
  VIDEO_DURATION_TIMEOUT_MS,
  VIDEO_RETRY_MS,
  VIDEO_SEEK_TIMEOUT_MS,
  VIDEO_STEP_MS,
  videoProvider,
} from './imageryFrames.js';

test('frames come in time order; video segments are seen at steps from start to end', () => {
  assert.deepEqual(
    framesOf({
      kind: 'frames',
      frames: [
        { time: 20, url: 'b' },
        { time: 10, url: 'a' },
        { time: NaN, url: 'x' },
      ],
    }),
    [
      { time: 10, url: 'a' },
      { time: 20, url: 'b' },
    ],
  );
  const video = framesOf({
    kind: 'video',
    segments: [
      { url: 'late', start: 5000, end: 5000 + 2 * VIDEO_STEP_MS },
      { url: 'early', start: 0, end: VIDEO_STEP_MS },
    ],
  });
  assert.deepEqual(
    video.map((f) => [f.time, f.url, f.fraction]),
    [
      [0, 'early', 0],
      [VIDEO_STEP_MS, 'early', 1],
      [5000, 'late', 0],
      [5000 + VIDEO_STEP_MS, 'late', 0.5],
      [5000 + 2 * VIDEO_STEP_MS, 'late', 1],
    ],
  );
  assert.throws(() => framesOf({ kind: 'nope' }), /Unknown timed source/);
});

test('a time shows its nearest frame, or in blend mode the two either side', () => {
  const frames = [0, 100, 200].map((time) => ({ time, url: String(time) }));
  assert.deepEqual(shownAt(frames, 40), {
    nearest: 0,
    shown: [{ index: 0, weight: 1 }],
  });
  assert.equal(shownAt(frames, 160).nearest, 2);
  assert.equal(shownAt(frames, -50).nearest, 0, 'before the first');
  assert.equal(shownAt(frames, 900).nearest, 2, 'after the last');
  assert.deepEqual(shownAt(frames, 140, 'blend'), {
    nearest: 1,
    shown: [
      { index: 1, weight: 1 },
      { index: 2, weight: 0.4 },
    ],
  });
  assert.deepEqual(shownAt(frames, 60, 'blend').shown, [
    { index: 0, weight: 1 },
    { index: 1, weight: 0.6 },
  ]);
  assert.deepEqual(shownAt(frames, 100, 'blend').shown, [
    { index: 1, weight: 1 },
  ]);
  assert.deepEqual(shownAt(frames, 900, 'blend').shown, [
    { index: 2, weight: 1 },
  ]);
  assert.equal(shownAt([], 0), null);
  assert.equal(shownAt(frames, NaN), null, 'no time yet');
});

test('the frames held are those shown and the next ones to prefetch', () => {
  const frames = [0, 1, 2, 3, 4].map((time) => ({ time, url: '' }));
  assert.deepEqual(heldFrames(frames, shownAt(frames, 1), 2), [1, 2, 3]);
  assert.deepEqual(
    heldFrames(frames, shownAt(frames, 1.5, 'blend'), 1),
    [1, 2, 3],
  );
  assert.deepEqual(heldFrames(frames, shownAt(frames, 4), 3), [4]);
});

test('a video provider asks for each tile’s video at the frame’s place in it', async () => {
  const asked = [];
  const videos = {
    frame: (url, fraction) => (asked.push([url, fraction]), 'canvas'),
  };
  const tiled = videoProvider(
    { kind: 'xyz', url: '', tiling: 'geographic' },
    { url: 'v/{z}/{x}/{y}.webm', fraction: 0.25 },
    videos,
  );
  assert.equal(await tiled.requestImage(3, 1, 2), 'canvas');
  const single = videoProvider(
    {
      kind: 'single-image',
      url: '',
      rectangle: { west: -10, south: -5, east: 10, north: 5 },
    },
    { url: 'one.webm', fraction: 0.5 },
    videos,
  );
  await single.requestImage(0, 0, 0);
  assert.deepEqual(asked, [
    ['v/2/3/1.webm', 0.25],
    ['one.webm', 0.5],
  ]);
  assert.equal(single.maximumLevel, 0, 'one tile');
  assert.ok(Math.abs(Cesium.Math.toDegrees(single.rectangle.east) - 10) < 1e-9);
});

test('a layer is drawn once every tile drawn shows its own imagery', () => {
  const layer = { ready: true, isDestroyed: () => false, rectangle: undefined };
  const other = { ready: true };
  const { READY, TRANSITIONING, FAILED } = Cesium.ImageryState;
  const world = Cesium.Rectangle.MAX_VALUE;
  const tile = (...imagery) => ({ rectangle: world, data: { imagery } });
  const own = (state, ready = true) => {
    const imagery = { imageryLayer: layer, state };
    return {
      loadingImagery: imagery,
      readyImagery: ready ? imagery : { imageryLayer: layer, state: READY },
    };
  };
  const scene = (tiles) => ({ globe: { _surface: { _tilesToRender: tiles } } });
  const theirs = { loadingImagery: { imageryLayer: other, state: READY } };
  assert.equal(layerDrawn(scene([tile(own(READY), theirs)]), layer), true);
  assert.equal(
    layerDrawn(scene([tile(own(READY)), tile(own(TRANSITIONING))]), layer),
    false,
    'one still loading',
  );
  assert.equal(
    layerDrawn(scene([tile(own(READY, false))]), layer),
    false,
    'drawn from an ancestor still',
  );
  assert.equal(
    layerDrawn(scene([tile(own(FAILED, false))]), layer),
    true,
    'failed: nothing better to come',
  );
  assert.equal(
    layerDrawn(scene([tile(theirs)]), layer),
    false,
    'its imagery not made yet',
  );
  assert.equal(layerDrawn(scene([]), layer), false, 'nothing drawn');
  assert.equal(
    layerDrawn(scene([tile(own(READY))]), { ...layer, ready: false }),
    false,
  );
});

/**
 * A page whose videos load (or never do) as the test says; with `presents`,
 * they say when a frame is presented (`present`), and canvases record what
 * they draw (`drawn`).
 */
function fakeVideoPage({ presents = false } = {}) {
  const made = [];
  const drawn = [];
  const original = globalThis.document;
  globalThis.document = {
    visibilityState: 'visible',
    createElement(tag) {
      if (tag === 'canvas')
        return {
          getContext: () => ({
            drawImage: (video) => drawn.push(video.currentTime),
          }),
        };
      const target = new EventTarget();
      let time = 0;
      // Setting the time starts a seek, which the test ends (`seeked`).
      Object.defineProperty(target, 'currentTime', {
        get: () => time,
        set: (t) => {
          time = t;
          target.seeking = true;
        },
      });
      const video = Object.assign(target, {
        duration: NaN,
        seeking: false,
        videoWidth: 2,
        videoHeight: 2,
        src: '',
        removeAttribute(name) {
          if (name === 'src') video.src = '';
        },
        load() {},
      });
      if (presents) {
        let callbacks = [];
        video.requestVideoFrameCallback = (callback) =>
          callbacks.push(callback);
        video.present = () => {
          const due = callbacks;
          callbacks = [];
          for (const callback of due) callback(0, { mediaTime: time });
        };
      }
      made.push(video);
      return video;
    },
  };
  return {
    made,
    drawn,
    page: globalThis.document,
    restore: () => (globalThis.document = original),
  };
}

test('frames waiting on a tile video that is let go fail, never wait forever', async () => {
  const { made, restore } = fakeVideoPage();
  try {
    const videos = createTileVideos(1);
    // Never loads.
    const first = videos.frame('a.webm', 0);
    const queued = videos.frame('a.webm', 0.5);
    // A second video past the limit lets the first go.
    const other = videos.frame('b.webm', 0);
    assert.equal(made[0].src, '', 'the first is emptied');
    await assert.rejects(first, /let go/);
    await assert.rejects(queued, /let go/);
    videos.clear();
    await assert.rejects(other, /let go/);
  } finally {
    restore();
  }
});

test('a tile video seek that never ends fails its frame after the seek timeout', async () => {
  const { made, restore } = fakeVideoPage();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const videos = createTileVideos(4);
    const frame = videos.frame('a.webm', 0.5);
    made[0].duration = 10;
    made[0].dispatchEvent(new Event('loadeddata'));
    // Let the load settle and the seek start; it never sends `seeked`.
    for (let i = 0; i < 5; i++) await Promise.resolve();
    let failed = null;
    frame.catch((error) => (failed = error));
    mock.timers.tick(VIDEO_SEEK_TIMEOUT_MS);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.match(String(failed), /did not seek/);
  } finally {
    mock.timers.reset();
    restore();
  }
});

/** Let promise callbacks run. */
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** End a fake video's seek. */
const endSeek = (video) => {
  video.seeking = false;
  video.dispatchEvent(new Event('seeked'));
};

test('after a seek that timed out, the video is not loaded again for a while, then afresh rather than drawing what shows', async () => {
  const { made, restore } = fakeVideoPage();
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const videos = createTileVideos(4);
    const first = videos.frame('a.webm', 0.5);
    first.catch(() => {});
    made[0].duration = 10;
    made[0].dispatchEvent(new Event('loadeddata'));
    await flush();
    mock.timers.tick(VIDEO_SEEK_TIMEOUT_MS);
    await assert.rejects(first, /did not seek/);
    assert.equal(made[0].src, '', 'the stuck video is let go');
    // Asked again soon: failed at once, never waited on for another timeout.
    await assert.rejects(videos.frame('a.webm', 0.5), /failed to load lately/);
    assert.equal(made.length, 1, 'not loaded again');
    mock.timers.tick(VIDEO_RETRY_MS);
    let drawn = false;
    const second = videos.frame('a.webm', 0.5).then(() => (drawn = true));
    assert.equal(made.length, 2, 'a fresh video');
    made[1].duration = 10;
    made[1].dispatchEvent(new Event('loadeddata'));
    await flush();
    assert.equal(drawn, false, 'waits for its own seek');
    endSeek(made[1]);
    await second;
    assert.equal(drawn, true);
  } finally {
    mock.timers.reset();
    restore();
  }
});

test('clear forgets the videos that failed, so each is loaded again at once', async () => {
  const { made, restore } = fakeVideoPage();
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const videos = createTileVideos(4);
    const first = videos.frame('a.webm', 0.5);
    made[0].dispatchEvent(new Event('error'));
    await assert.rejects(first, /did not load/);
    await assert.rejects(videos.frame('a.webm', 0.5), /failed to load lately/);
    videos.clear();
    const again = videos.frame('a.webm', 0.5);
    assert.equal(made.length, 2, 'loaded again');
    made[1].duration = 10;
    made[1].dispatchEvent(new Event('loadeddata'));
    await flush();
    endSeek(made[1]);
    assert.ok(await again);
  } finally {
    mock.timers.reset();
    restore();
  }
});

test('a video’s length is learnt with a longer wait, and a failed one is not loaded again for a while', async () => {
  const { made, restore } = fakeVideoPage();
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const videos = createTileVideos(4);
    let failed = null;
    videos.frame('a.webm', 0.5).catch((error) => (failed = error));
    // No duration: it seeks past its end to learn it.
    made[0].dispatchEvent(new Event('loadeddata'));
    await flush();
    mock.timers.tick(VIDEO_SEEK_TIMEOUT_MS);
    await flush();
    assert.equal(failed, null, 'not on the short seek wait');
    mock.timers.tick(VIDEO_DURATION_TIMEOUT_MS);
    await flush();
    assert.match(String(failed), /did not seek/);
    // Asked again soon: failed at once, not downloaded again.
    await assert.rejects(videos.frame('a.webm', 0.5), /failed to load lately/);
    assert.equal(made.length, 1);
    // Later: a fresh video, which loads this time.
    mock.timers.tick(VIDEO_RETRY_MS);
    const again = videos.frame('a.webm', 0.5);
    assert.equal(made.length, 2, 'started over');
    made[1].duration = 10;
    made[1].dispatchEvent(new Event('loadeddata'));
    await flush();
    endSeek(made[1]);
    assert.ok(await again);
  } finally {
    mock.timers.reset();
    restore();
  }
});

test('a tile video is drawn once its frame is presented, not when its seek ends', async () => {
  const { made, drawn, restore } = fakeVideoPage({ presents: true });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const videos = createTileVideos(4);
    let done = false;
    const frame = videos.frame('a.webm', 0.5).then(() => (done = true));
    const video = made[0];
    video.duration = 10;
    video.dispatchEvent(new Event('loadeddata'));
    await flush();
    endSeek(video);
    // However long a loaded page takes to present it.
    mock.timers.tick(1000);
    await flush();
    assert.equal(done, false, 'the seek has ended, its frame not presented');
    video.present();
    await frame;
    assert.deepEqual(drawn, [5]);
    // Asked again where it stands: drawn at once, the frame it shows.
    await videos.frame('a.webm', 0.5);
    assert.deepEqual(drawn, [5, 5]);
    // Seeked elsewhere: a frame presented before the seek is not its own.
    let next = false;
    const later = videos.frame('a.webm', 0.8).then(() => (next = true));
    await flush();
    endSeek(video);
    await flush();
    assert.equal(next, false);
    video.present();
    await later;
    assert.deepEqual(drawn, [5, 5, 8]);
  } finally {
    mock.timers.reset();
    restore();
  }
});

test('a fresh tile video at its start is seeked there, and drawn once a frame is presented', async () => {
  const { made, drawn, restore } = fakeVideoPage({ presents: true });
  try {
    const videos = createTileVideos(4);
    const frame = videos.frame('a.webm', 0);
    const video = made[0];
    video.duration = 10;
    video.dispatchEvent(new Event('loadeddata'));
    await flush();
    assert.equal(video.seeking, true, 'seeked although it stands there');
    endSeek(video);
    video.present();
    await frame;
    assert.deepEqual(drawn, [0]);
  } finally {
    restore();
  }
});

test('a tile video that presents no frame fails after the seek timeout, counted while the page is shown', async () => {
  const { made, drawn, page, restore } = fakeVideoPage({ presents: true });
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const videos = createTileVideos(4);
    let failed = null;
    videos.frame('a.webm', 0.5).catch((error) => (failed = error));
    made[0].duration = 10;
    made[0].dispatchEvent(new Event('loadeddata'));
    await flush();
    endSeek(made[0]);
    await flush();
    page.visibilityState = 'hidden';
    mock.timers.tick(VIDEO_SEEK_TIMEOUT_MS);
    await flush();
    assert.equal(failed, null, 'a hidden page presents nothing: not failed');
    page.visibilityState = 'visible';
    mock.timers.tick(VIDEO_SEEK_TIMEOUT_MS);
    await flush();
    assert.match(String(failed), /showed no frame/);
    assert.deepEqual(drawn, [], 'never drawn as it stands');
    assert.equal(made[0].src, '', 'let go');
    await assert.rejects(videos.frame('a.webm', 0.5), /failed to load lately/);
  } finally {
    mock.timers.reset();
    restore();
  }
});

/** A decoded source over slots 0, 100, 200, with what its tiles answer. */
function decodedSource(answers = () => ({ missing: true })) {
  const asked = [];
  return {
    asked,
    kind: 'decoded',
    slotAt: (ms) => (ms < 0 ? null : Math.min(200, Math.round(ms / 100) * 100)),
    prefetch: (ms) => [Math.round(ms / 100) * 100, 300, NaN, 300, 400, 500],
    tile: async (request) => {
      asked.push(request);
      return answers(request);
    },
  };
}

test('a decoded source shows the slot its clock names and holds the next it prefetches', () => {
  const source = decodedSource();
  assert.equal(framesOf(source).length, 0, 'no list to step through');
  const at = decodedShownAt(source, 140);
  assert.deepEqual(at, { nearest: 100, shown: [{ index: 100, weight: 1 }] });
  assert.equal(decodedShownAt(source, -5), null, 'no slot: nothing shown');
  assert.equal(decodedShownAt(source, NaN), null);
  assert.deepEqual(decodedHeld(source, at, 2, 140), [100, 300, 400]);
  assert.deepEqual(decodedHeld(source, at, 0, 140), [100]);
  assert.deepEqual(
    decodedHeld({ slotAt: () => 0 }, at, 3, 140),
    [100],
    'a source with no prefetch holds the shown slot only',
  );
});

test("a decoded slot's tiles are the source's images, asked again when deferred", async () => {
  const image = { width: 256, height: 256 };
  let defers = 1;
  const source = decodedSource(({ tile }) => {
    if (tile.level === 9) return { missing: true };
    if (defers-- > 0) return { defer: true };
    return { image };
  });
  let frames = 0;
  let shown = true;
  const signals = new Set();
  const provider = decodedProvider(
    { kind: 'xyz', url: '', maxLevel: 10, tiling: 'webmercator' },
    100,
    source,
    {
      laterFrame: async () => {
        frames += 1;
      },
      signals,
      urgency: () => (shown ? 'shown' : 'prefetch'),
    },
  );
  assert.ok(provider.tilingScheme instanceof Cesium.WebMercatorTilingScheme);
  assert.equal(provider.maximumLevel, 10);
  assert.equal(provider.hasAlphaChannel, true);
  assert.equal(await provider.requestImage(1, 2, 3), image);
  assert.equal(frames, 1, 'the deferred tile waited a frame');
  assert.deepEqual(
    source.asked.map((r) => [r.tile, r.slot, r.urgency]),
    [
      [{ x: 1, y: 2, level: 3 }, 100, 'shown'],
      [{ x: 1, y: 2, level: 3 }, 100, 'shown'],
    ],
  );
  shown = false;
  await assert.rejects(provider.requestImage(0, 0, 9), MissingTile);
  assert.equal(source.asked.at(-1).urgency, 'prefetch');
  assert.equal(signals.size, 0, 'no tile left waiting');
});

test('a decoded tile answered after its slot was let go is closed, not drawn', async () => {
  let release;
  const closed = [];
  const image = { close: () => closed.push('image') };
  const source = decodedSource(
    () => new Promise((resolve) => (release = () => resolve({ image }))),
  );
  const signals = new Set();
  const provider = decodedProvider({ kind: 'single-image' }, 0, source, {
    laterFrame: async () => {},
    signals,
    urgency: () => 'shown',
  });
  assert.equal(provider.maximumLevel, 0, 'one image over the rectangle');
  const pending = provider.requestImage(0, 0, 0);
  await Promise.resolve();
  assert.ok(source.asked[0].signal instanceof AbortSignal);
  for (const controller of signals) controller.abort();
  release();
  await assert.rejects(pending);
  assert.deepEqual(closed, ['image']);
});

test('decodedProvider flips ImageBitmap tiles for Cesium, closes input, and notifies started/settled', async () => {
  const savedBitmap = globalThis.ImageBitmap;
  const savedCreate = globalThis.createImageBitmap;
  class FakeBitmap {
    constructor(name) {
      this.name = name;
      this.closed = false;
    }
    close() {
      this.closed = true;
    }
  }
  const flips = [];
  const input = new FakeBitmap('upright');
  const output = new FakeBitmap('flipped');
  globalThis.ImageBitmap = FakeBitmap;
  globalThis.createImageBitmap = async (src, opts) => {
    flips.push({ src, opts });
    return output;
  };
  let started = 0;
  let settled = 0;
  try {
    const provider = decodedProvider(
      { kind: 'xyz', url: '', maxLevel: 7, tiling: 'webMercator' },
      100,
      decodedSource(() => ({ image: input })),
      {
        laterFrame: async () => {},
        signals: new Set(),
        urgency: () => 'shown',
        started: () => (started += 1),
        settled: () => (settled += 1),
      },
    );
    const result = await provider.requestImage(0, 0, 0);
    assert.equal(result, output);
    assert.equal(input.closed, true, 'upright source bitmap closed');
    assert.equal(output.closed, false, 'flipped bitmap handed to Cesium');
    assert.deepEqual(flips, [
      {
        src: input,
        opts: {
          imageOrientation: 'flipY',
          premultiplyAlpha: 'none',
          colorSpaceConversion: 'none',
        },
      },
    ]);
    assert.equal(started, 1);
    assert.equal(settled, 1);
  } finally {
    if (savedBitmap === undefined) delete globalThis.ImageBitmap;
    else globalThis.ImageBitmap = savedBitmap;
    if (savedCreate === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = savedCreate;
  }
});

test('decodedProvider closes flipped bitmap if aborted during flip', async () => {
  const savedBitmap = globalThis.ImageBitmap;
  const savedCreate = globalThis.createImageBitmap;
  class FakeBitmap {
    constructor(name) {
      this.name = name;
      this.closed = false;
    }
    close() {
      this.closed = true;
    }
  }
  const input = new FakeBitmap('upright');
  const output = new FakeBitmap('flipped');
  let finishFlip;
  globalThis.ImageBitmap = FakeBitmap;
  globalThis.createImageBitmap = () =>
    new Promise((resolve) => {
      finishFlip = () => resolve(output);
    });
  const signals = new Set();
  let settled = 0;
  try {
    const provider = decodedProvider(
      { kind: 'xyz', url: '', maxLevel: 7, tiling: 'webMercator' },
      100,
      decodedSource(() => ({ image: input })),
      {
        laterFrame: async () => {},
        signals,
        urgency: () => 'shown',
        started: () => {},
        settled: () => (settled += 1),
      },
    );
    const pending = provider.requestImage(0, 0, 0);
    await Promise.resolve();
    await Promise.resolve();
    for (const controller of signals) controller.abort();
    finishFlip();
    await assert.rejects(pending);
    assert.equal(input.closed, true, 'input bitmap closed');
    assert.equal(output.closed, true, 'aborted flipped bitmap closed');
    assert.equal(settled, 1);
  } finally {
    if (savedBitmap === undefined) delete globalThis.ImageBitmap;
    else globalThis.ImageBitmap = savedBitmap;
    if (savedCreate === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = savedCreate;
  }
});
