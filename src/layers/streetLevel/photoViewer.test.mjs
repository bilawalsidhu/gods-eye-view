import assert from 'node:assert/strict';
import test from 'node:test';
import { createPhotoViewer } from './photoViewer.js';
import { createPhotoHistory } from './photos.js';
import { createState } from './state.js';
import { createViewerHost, KEEP_OPEN_PHOTO } from './viewerHost.js';
import {
  fakeHost,
  until,
  resetPhotoView,
} from '../../testSupport/kartaViewFakes.mjs';

// Each test draws its own viewers only.
test.beforeEach(resetPhotoView);

const PHOTOS = {
  a: { id: 'a', sequenceId: 's', lon: 1, lat: 2, heading: 0, isPano: true },
  b: { id: 'b', sequenceId: 's', lon: 1, lat: 2, heading: 0, isPano: true },
  f: { id: 'f', sequenceId: 's', lon: 1, lat: 2, heading: 0, isPano: false },
  g: { id: 'g', sequenceId: 's', lon: 1, lat: 2, heading: 0, isPano: false },
};

/** Sources whose panoramas and sharper flat versions are named after the photo. */
const SOURCES = {
  hasPano: (photo) => photo.isPano,
  panoFirst: (photo) => ({ url: `${photo.id}-first`, width: 2048 }),
  panoSharp: (photo) => ({ url: `${photo.id}-sharp` }),
  flatFirst: (photo) => [`${photo.id}-first`],
  flatSharp: (photo, pixels) => (pixels > 1000 ? `${photo.id}-sharp` : null),
  describe: () => ({ externalUrl: 'https://example.org' }),
};

/** A viewer whose loads wait until `release(url)` (or fail with `fail(url)`). */
function setup({ step = async () => null, onStep = () => {} } = {}) {
  const pending = new Map();
  const loads = [];
  const images = [];
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step,
    onStep,
    load: (url) =>
      new Promise((resolve, reject) => {
        loads.push(url);
        pending.set(url, { resolve, reject });
      }),
    createRenderer: () => ({
      setImage: (image) => images.push(image.src),
      setView() {},
      getView: () => ({ yaw: 0, pitch: 0, fov: 80 }),
      resize() {},
      clear() {},
      destroy() {},
    }),
  });
  const release = (url) => {
    const closed = { value: false };
    pending.get(url).resolve({ src: url, close: () => (closed.value = true) });
    pending.delete(url);
    return closed;
  };
  const fail = (url) => {
    pending.get(url).reject(new Error('gone'));
    pending.delete(url);
  };
  return { viewer, loads, images, release, fail, host: fakeHost(viewer) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const parts = (host) => {
  const [picture, canvas] = host.children[0].children;
  return { picture, canvas };
};

test('a panorama that arrives after another photo opened is released, not shown', async () => {
  const env = setup();
  await env.viewer.mount(env.host);
  const first = env.viewer.open('a');
  await tick();
  const second = env.viewer.open('b');
  await tick();
  const stale = env.release('a-first');
  await first;
  assert.equal(stale.value, true, 'its bitmap is closed');
  env.release('b-first');
  await second;
  assert.deepEqual(env.images, ['b-first']);
});

test('withdrawing a pending card photo keeps the previous drawn frame', async () => {
  const env = setup();
  const state = createState({ services: {} });
  state.enabled = true;
  state.notify = () => {};
  state.street.host = env.host;
  state.providers.set('test', {
    def: { id: 'test', name: 'Test', label: 'Test' },
    instance: { viewer: env.viewer },
  });
  const photos = createPhotoHistory();
  const host = createViewerHost({
    state,
    parts: {
      photos,
      marker: { set() {}, clear() {} },
      framing: { cancel() {} },
    },
  });
  const first = host.open('test', 'f', { frame: false });
  assert.ok(await until(() => env.loads.includes('f-first')));
  env.release('f-first');
  assert.equal(await first, true);

  const request = new AbortController();
  const replacement = host.open('test', 'g', {
    frame: false,
    signal: request.signal,
  });
  assert.ok(await until(() => env.loads.includes('g-first')));
  assert.equal(parts(env.host).picture.src, 'f-first');
  request.abort(KEEP_OPEN_PHOTO);
  env.release('g-first');

  assert.equal(await replacement, false);
  assert.equal(host.acceptedPhoto()?.id, 'test:f');
  assert.equal(parts(env.host).picture.src, 'f-first');
  assert.equal(state.street.loading, false);
  assert.equal(state.street.opening, false);
  assert.equal(photos.get('test:g'), null);
});

test('steps queued for the previous photo cannot move an explicit open', async () => {
  let release;
  let lookedFromFirst = 0;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const stepped = [];
  const env = setup({
    step: async (photo) => {
      if (photo.id !== 'f') return 'a';
      lookedFromFirst++;
      return held;
    },
    onStep: (id) => stepped.push(id),
  });
  await env.viewer.mount(env.host);
  const first = env.viewer.open('f');
  assert.ok(await until(() => env.loads.includes('f-first')));
  env.release('f-first');
  await first;
  const next = env.host.children[0].children[3];
  next.fire('click');
  next.fire('click');
  // Beyond the two warm-up lookups, the first press is waiting on the same
  // neighbour. The second press is still queued.
  assert.ok(await until(() => lookedFromFirst === 3));

  const replacement = env.viewer.open('g', { explicit: true });
  assert.ok(await until(() => env.loads.includes('g-first')));
  env.release('g-first');
  await replacement;
  release('a');
  await tick();
  assert.deepEqual(stepped, []);
  assert.equal(parts(env.host).picture.src, 'g-first');
});

test('Next retries the same photo after the layer declines a step', async () => {
  const requested = [];
  const env = setup({
    step: async (photo) => (photo.id === 'f' ? 'g' : 'a'),
    onStep: async (id) => {
      requested.push(id);
      return requested.length > 1;
    },
  });
  await env.viewer.mount(env.host);
  const first = env.viewer.open('f');
  assert.ok(await until(() => env.loads.includes('f-first')));
  env.release('f-first');
  await first;
  const next = env.host.children[0].children[3];
  next.fire('click');
  next.fire('click');

  assert.ok(await until(() => requested.length === 2));
  assert.deepEqual(requested, ['g', 'g']);
});

test('one sharp panorama download per open, even across a quick switch and a burst of resizes', async (t) => {
  const env = setup();
  t.after(() => delete globalThis.devicePixelRatio);
  globalThis.devicePixelRatio = 1;
  await env.viewer.mount(env.host);
  const { canvas } = parts(env.host);
  canvas.clientWidth = 1800;
  const opening = env.viewer.open('a');
  await tick();
  env.release('a-first');
  await opening;
  await tick();
  assert.ok(env.loads.includes('a-sharp'), 'expanded: the sharp one is asked');
  // Photo b opens while a's sharp version is still on its way.
  const next = env.viewer.open('b');
  await tick();
  env.release('b-first');
  await next;
  await tick();
  assert.ok(env.loads.includes('b-sharp'));
  // a's download finishes late; resizes must not ask for b's again.
  env.release('a-sharp');
  await tick();
  env.viewer.resize();
  env.viewer.resize();
  await tick();
  assert.equal(env.loads.filter((url) => url === 'b-sharp').length, 1);
  env.release('b-sharp');
  await tick();
  assert.deepEqual(env.images, ['a-first', 'b-first', 'b-sharp']);
});

test('a sharper flat version that failed is tried again on the next resize', async (t) => {
  const env = setup();
  t.after(() => delete globalThis.devicePixelRatio);
  globalThis.devicePixelRatio = 1;
  await env.viewer.mount(env.host);
  const { picture } = parts(env.host);
  picture.clientWidth = 1200;
  const opening = env.viewer.open('f');
  await tick();
  env.release('f-first');
  await opening;
  await tick();
  env.fail('f-sharp');
  await tick();
  assert.equal(picture.src, 'f-first');
  env.viewer.resize();
  await tick();
  assert.equal(env.loads.filter((url) => url === 'f-sharp').length, 2);
  env.release('f-sharp');
  assert.ok(await until(() => picture.src === 'f-sharp'));
});

test('Esc: the docked viewer offers it to the provider first; expanded, it is the dialog’s', async () => {
  let asked = 0;
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step: async () => null,
    onStep() {},
    onEscape: () => ++asked > 0,
    load: async (url) => ({ src: url }),
  });
  const host = fakeHost(viewer);
  await viewer.mount(host);
  const root = host.children[0];
  const press = () => {
    const event = { key: 'Escape', prevented: false, stopped: false };
    event.preventDefault = () => (event.prevented = true);
    event.stopPropagation = () => (event.stopped = true);
    root.fire('keydown', event);
    return event;
  };
  const docked = press();
  assert.equal(asked, 1);
  assert.equal(docked.prevented && docked.stopped, true);
  root.closest = (selector) =>
    selector.includes('sl-viewer-wrap:fullscreen') ? {} : null;
  const expanded = press();
  assert.equal(asked, 1, 'not asked while expanded');
  assert.equal(expanded.prevented, false);
});

test('a sharp panorama still downloading when another photo opens is aborted', async (t) => {
  const signals = [];
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step: async () => null,
    onStep() {},
    load: (url, options) =>
      url.endsWith('-sharp')
        ? new Promise((_, reject) => {
            signals.push(options.signal);
            options.signal?.addEventListener('abort', () =>
              reject(new Error('aborted')),
            );
          })
        : Promise.resolve({ src: url }),
    createRenderer: () => ({
      setImage() {},
      setView() {},
      getView: () => ({ yaw: 0, pitch: 0, fov: 80 }),
      resize() {},
      clear() {},
      destroy() {},
    }),
  });
  t.after(() => delete globalThis.devicePixelRatio);
  globalThis.devicePixelRatio = 1;
  const host = fakeHost(viewer);
  await viewer.mount(host);
  parts(host).canvas.clientWidth = 1800;
  await viewer.open('a');
  await tick();
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  await viewer.open('f');
  assert.equal(signals[0].aborted, true, 'not needed any more');
});

test('a lost WebGL context while the first panorama loads releases its bitmap', async () => {
  let closed = false;
  let built = 0;
  let land = null;
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step: async () => null,
    onStep() {},
    load: (url) =>
      new Promise((resolve) => {
        land = () => resolve({ src: url, close: () => (closed = true) });
      }),
    // The first renderer is lost mid-load; a new one cannot be built.
    createRenderer: () => {
      built++;
      if (built > 1) throw new Error('context lost');
      return {
        setImage() {},
        setView() {},
        getView: () => ({ yaw: 0, pitch: 0, fov: 80 }),
        resize() {},
        clear() {},
        destroy() {},
      };
    },
  });
  const host = fakeHost(viewer);
  await viewer.mount(host);
  const opening = viewer.open('a');
  assert.ok(await until(() => land !== null), 'the panorama is loading');
  parts(host).canvas.fire('webglcontextlost', {});
  const first = land;
  first();
  // The panorama failed: the front view is loaded flat instead.
  assert.ok(await until(() => land !== first), 'the flat fallback loads');
  land();
  await opening;
  assert.equal(built, 2, 'a new renderer was tried');
  assert.equal(closed, true, 'the bitmap no renderer took is closed');
});

test('docked, Esc anywhere in the viewer’s box (toolbar, caption) is offered to the provider', async () => {
  let asked = 0;
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step: async () => null,
    onStep() {},
    onEscape: () => ++asked > 0,
    load: async (url) => ({ src: url }),
  });
  const host = fakeHost(viewer);
  const wrap = fakeHost();
  host.closest = (selector) => (selector === '.sl-viewer-wrap' ? wrap : null);
  await viewer.mount(host);
  const flags = { stopped: false, prevented: false };
  // Focus back on EXPAND after a shrink: the key reaches the wrap, not the photo.
  wrap.fire('keydown', {
    key: 'Escape',
    stopPropagation: () => (flags.stopped = true),
    preventDefault: () => (flags.prevented = true),
  });
  assert.equal(asked, 1);
  assert.deepEqual(flags, { stopped: true, prevented: true });
  viewer.unmount();
  wrap.fire('keydown', { key: 'Escape' });
  assert.equal(asked, 1, 'unmounted: the listener is gone');
});

test('a picture file or bitmap past any real photo’s size is refused', async (t) => {
  const { loadImage, MAX_IMAGE_BYTES, MAX_IMAGE_SIDE } =
    await import('./photoViewer.js');
  const saved = {
    fetch: globalThis.fetch,
    createImageBitmap: globalThis.createImageBitmap,
  };
  t.after(() => Object.assign(globalThis, saved));
  let closed = 0;
  const bitmap = (width, height) => ({ width, height, close: () => closed++ });
  globalThis.createImageBitmap = async (blob) => blob.bitmap;
  const respond = ({ length, size, width = 100, height = 50 }) =>
    (globalThis.fetch = async () => ({
      ok: true,
      headers: new Map([['content-length', String(length ?? '')]]),
      blob: async () => ({
        size: size ?? 10,
        bitmap: bitmap(width, height),
        slice: () => ({ arrayBuffer: async () => new ArrayBuffer(0) }),
      }),
    }));
  const refusedForSize = (error) => {
    assert.match(error.message, /could not be loaded/);
    assert.equal(error.tooLarge, true, 'marked as a size refusal');
    return true;
  };
  respond({ length: MAX_IMAGE_BYTES + 1 });
  await assert.rejects(loadImage('https://x/a.jpg'), refusedForSize);
  respond({ size: MAX_IMAGE_BYTES + 1 });
  await assert.rejects(loadImage('https://x/a.jpg'), refusedForSize);
  respond({ width: MAX_IMAGE_SIDE + 1 });
  await assert.rejects(loadImage('https://x/a.jpg'), refusedForSize);
  assert.equal(closed, 1, 'the oversize bitmap is released');
  // No length given, a body that keeps coming: cut off while it streams.
  let pulled = 0;
  globalThis.fetch = async () => ({
    ok: true,
    headers: new Map(),
    body: new ReadableStream({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(8 * 1024 * 1024));
      },
    }),
  });
  await assert.rejects(loadImage('https://x/a.jpg'), refusedForSize);
  assert.ok(pulled * 8 * 1024 * 1024 <= MAX_IMAGE_BYTES + 16 * 1024 * 1024);
  // Other failures are not size refusals.
  globalThis.fetch = async () => ({ ok: false, headers: new Map() });
  await assert.rejects(
    loadImage('https://x/a.jpg'),
    (error) => !error.tooLarge,
  );
  respond({});
  assert.equal((await loadImage('https://x/a.jpg')).width, 100);
});

/** A viewer whose loads are held, recording each load's signal by url. */
function heldViewer() {
  const pending = new Map();
  const signals = new Map();
  const loads = [];
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step: async () => null,
    onStep() {},
    load: (url, options = {}) =>
      new Promise((resolve, reject) => {
        loads.push(url);
        signals.set(url, options.signal);
        options.signal?.addEventListener('abort', () =>
          reject(new Error('aborted')),
        );
        pending.set(url, { resolve, reject });
      }),
  });
  const release = (url) => {
    pending.get(url).resolve({ src: url });
    pending.delete(url);
  };
  return { viewer, pending, signals, loads, release, host: fakeHost(viewer) };
}

test('a new open, a close or an unmount stops the downloads of the open before it', async () => {
  const env = heldViewer();
  await env.viewer.mount(env.host);
  const first = env.viewer.open('f');
  assert.ok(await until(() => env.signals.has('f-first')));
  const second = env.viewer.open('g');
  assert.equal(env.signals.get('f-first').aborted, true, 'f is not wanted now');
  await first.catch(() => {});
  assert.ok(await until(() => env.signals.has('g-first')));
  env.viewer.close();
  assert.equal(env.signals.get('g-first').aborted, true, 'closed');
  await second.catch(() => {});
  const third = env.viewer.open('f');
  assert.ok(await until(() => env.pending.has('f-first')));
  env.viewer.unmount();
  assert.equal(env.signals.get('f-first').aborted, true, 'unmounted');
  await third.catch(() => {});
});

test('a sharper flat version on its way stops when another photo opens, and is asked again later', async (t) => {
  t.after(() => delete globalThis.devicePixelRatio);
  globalThis.devicePixelRatio = 1;
  const env = heldViewer();
  await env.viewer.mount(env.host);
  parts(env.host).picture.clientWidth = 1200;
  const opening = env.viewer.open('f');
  assert.ok(await until(() => env.pending.has('f-first')));
  env.release('f-first');
  await opening;
  assert.ok(
    await until(() => env.pending.has('f-sharp')),
    'the 1,200 px viewer asks for more',
  );
  // Resizes while it loads (the panel animating) do not ask again.
  env.viewer.resize();
  env.viewer.resize();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(env.loads.filter((url) => url === 'f-sharp').length, 1);
  // g opens (and fails): f's sharp download stops, f stays on screen.
  const failing = env.viewer.open('g');
  assert.equal(env.signals.get('f-sharp').aborted, true);
  assert.ok(await until(() => env.pending.has('g-first')));
  env.pending.get('g-first').reject(new Error('gone'));
  env.pending.delete('g-first');
  await failing.catch(() => {});
  // The discarded response does not block f's sharp version for good.
  env.signals.delete('f-sharp');
  env.viewer.resize();
  assert.ok(await until(() => env.signals.has('f-sharp')), 'asked again');
});

test('a resize while another photo opens does not upgrade the photo still shown', async (t) => {
  t.after(() => delete globalThis.devicePixelRatio);
  globalThis.devicePixelRatio = 1;
  const env = heldViewer();
  await env.viewer.mount(env.host);
  const opening = env.viewer.open('f');
  assert.ok(await until(() => env.pending.has('f-first')));
  env.release('f-first');
  await opening;
  // g is opening; EXPAND resizes the viewer meanwhile.
  const next = env.viewer.open('g');
  assert.ok(await until(() => env.pending.has('g-first')));
  parts(env.host).picture.clientWidth = 1200;
  env.viewer.resize();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(env.pending.has('f-sharp'), false, 'f is on its way out');
  env.release('g-first');
  await next;
  assert.ok(await until(() => env.pending.has('g-sharp')), 'g gets it');
});

test('a panorama is always decoded at a bounded size', async () => {
  const options = [];
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step: async () => null,
    onStep() {},
    load: async (url, opts) => {
      options.push(opts);
      return { src: url };
    },
    createRenderer: () => ({
      setImage() {},
      setView() {},
      getView: () => ({ yaw: 0, pitch: 0, fov: 80 }),
      resize() {},
      clear() {},
      destroy() {},
    }),
  });
  await viewer.mount(fakeHost(viewer));
  await viewer.open('a');
  // SOURCES' panoFirst names no size: the viewer still bounds it.
  assert.deepEqual(options[0].resize, [2048, 1024]);
});

test('a header that declares a huge image is refused before anything decodes it', async (t) => {
  const { loadImage } = await import('./photoViewer.js');
  const saved = {
    fetch: globalThis.fetch,
    createImageBitmap: globalThis.createImageBitmap,
  };
  t.after(() => Object.assign(globalThis, saved));
  let decoded = 0;
  globalThis.createImageBitmap = async () => {
    decoded++;
    return { width: 10, height: 10 };
  };
  // A 1 kB PNG that says it is 16,384 × 16,384.
  const png = new Uint8Array(1024);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  png.set(
    [...'IHDR'].map((c) => c.charCodeAt(0)),
    12,
  );
  png.set([0, 0, 0x40, 0, 0, 0, 0x40, 0], 16);
  globalThis.fetch = async () => new Response(png);
  await assert.rejects(
    loadImage('https://x/bomb.png'),
    (error) => error.tooLarge === true,
  );
  assert.equal(decoded, 0, 'never decoded');
});

test('an <img> that turns out too large is refused and let go', async (t) => {
  const { loadImage, MAX_IMAGE_SIDE } = await import('./photoViewer.js');
  const saved = globalThis.Image;
  t.after(() => (globalThis.Image = saved));
  let size = [MAX_IMAGE_SIDE + 1, 100];
  const images = [];
  globalThis.Image = class {
    constructor() {
      images.push(this);
    }
    set src(value) {
      this._src = value;
      if (value)
        queueMicrotask(() => {
          [this.naturalWidth, this.naturalHeight] = size;
          this.onload?.();
        });
    }
    get src() {
      return this._src;
    }
  };
  await assert.rejects(
    loadImage('https://x/a.jpg', { crossOrigin: false }),
    (error) => error.tooLarge === true,
  );
  assert.equal(images.at(-1).src, '', 'its pixels let go');
  size = [4000, 3000];
  const ok = await loadImage('https://x/b.jpg', { crossOrigin: false });
  assert.equal(ok.naturalWidth, 4000);
  // An aborted <img> load stops and rejects.
  size = [10, 10];
  const controller = new AbortController();
  const aborted = loadImage('https://x/c.jpg', {
    crossOrigin: false,
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(aborted);
  assert.equal(images.at(-1).src, '', 'its download stops');
});

test('a browser without :fullscreen / :popover-open (Safari < 16.4) still opens a flat photo and hands Esc on', async () => {
  let asked = 0;
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step: async () => null,
    onStep() {},
    onEscape: () => ++asked > 0,
    load: async (url) => ({ src: url }),
  });
  const host = fakeHost(viewer);
  await viewer.mount(host);
  const root = host.children[0];
  // Safari 16.0–16.3: neither pseudo-class parses, so closest() throws.
  root.closest = (selector) => {
    if (/:fullscreen|:popover-open/.test(selector))
      throw new SyntaxError(`'${selector}' is not a valid selector`);
    return null;
  };
  let failure = null;
  try {
    await viewer.open('f');
  } catch (error) {
    failure = error;
  }
  assert.equal(failure, null, 'opening a flat photo does not throw');
  const event = { key: 'Escape' };
  event.preventDefault = () => {};
  event.stopPropagation = () => {};
  assert.doesNotThrow(() => root.fire('keydown', event), 'Esc does not throw');
  assert.equal(asked, 1, 'Esc reaches the provider');
});

test('a panorama reopened after a lost context waits for the view’s fresh canvas', async () => {
  const canvases = [];
  const reopened = [];
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step: async () => null,
    onStep() {},
    onReopen: (id) => reopened.push(id),
    load: async (url) => ({ src: url }),
    createRenderer: (canvas) => {
      canvases.push(canvas);
      return {
        setImage() {},
        setView() {},
        getView: () => ({ yaw: 0, pitch: 0, fov: 80 }),
        resize() {},
        clear() {},
        destroy() {},
      };
    },
  });
  // A view that draws on a microtask, as Vue does, handing its canvas back
  // each time, but draws a replacement canvas only a while after it is
  // asked.
  let shown = null;
  let canvas = { name: 'canvas', clientWidth: 400 };
  let late = null;
  viewer.subscribeView((view) => {
    const first = view && !shown;
    const replaced = view && shown && view.canvasKey !== shown.canvasKey;
    shown = view;
    if (!view) return;
    queueMicrotask(() => {
      if (first)
        for (const name of ['root', 'picture', 'prev', 'next'])
          view.actions.attach(name, { name, clientWidth: 400 });
      if (replaced) {
        canvas = null;
        late = () => {
          canvas = { name: 'canvas again', clientWidth: 400 };
          shown.actions.attach('canvas', canvas);
        };
      }
      if (canvas) view.actions.attach('canvas', canvas);
    });
  });
  const poses = [];
  viewer.onPose((pose) => poses.push(pose?.imageId ?? null));
  await viewer.mount({});
  await viewer.open('a');
  assert.equal(shown.kind, 'pano');
  shown.actions.contextLost({ preventDefault() {} });
  assert.deepEqual(reopened, ['a']);
  assert.deepEqual(poses, ['a', null]);
  const opening = viewer.open('a');
  await tick();
  assert.equal(canvases.length, 1, 'no renderer without a canvas');
  late();
  await opening;
  assert.deepEqual(
    canvases.map((canvas) => canvas.name),
    ['canvas', 'canvas again'],
  );
  assert.equal(shown.kind, 'pano', 'not the front view');
  assert.deepEqual(poses, ['a', null, 'a']);
});

/**
 * A panorama viewer whose sequence goes on both ways (its ‹ › present no
 * change once shown), drawn by `view` alone, not by the shared fake view.
 */
function panoramaViewer() {
  const images = [];
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step: async () => 'b',
    onStep() {},
    load: async (url) => ({ src: url }),
    createRenderer: () => ({
      setImage: (image) => images.push(image.src),
      setView() {},
      getView: () => ({ yaw: 0, pitch: 0, fov: 80 }),
      resize() {},
      clear() {},
      destroy() {},
    }),
  });
  return { viewer, images };
}

/** Elements a view hands back: what the viewer measures and focuses. */
const elements = () =>
  Object.fromEntries(
    ['root', 'picture', 'canvas', 'prev', 'next'].map((name) => [
      name,
      { clientWidth: 400, clientHeight: 250 },
    ]),
  );

/** Whether `promise` settles within a few macrotasks. */
const settles = (promise) =>
  Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise((resolve) => setTimeout(() => resolve(false), 50)),
  ]);

test('a view that draws at once, inside its listener, opens a panorama', async () => {
  const { viewer, images } = panoramaViewer();
  const parts = elements();
  const unsubscribe = viewer.subscribeView((view) => {
    if (!view) return;
    for (const [name, element] of Object.entries(parts))
      view.actions.attach(name, element);
  });
  await viewer.mount(fakeHost());
  assert.equal(await settles(viewer.open('a')), true, 'not left pending');
  assert.deepEqual(images, ['a-first']);
  viewer.unmount();
  unsubscribe();
});

test('a panorama’s open waiting on the view’s draw fails as closed when the view leaves', async () => {
  const { viewer, images } = panoramaViewer();
  const parts = elements();
  const kinds = [];
  const presented = [];
  // Draws the mount, then nothing more.
  const unsubscribe = viewer.subscribeView((view) => {
    presented.push(view);
    if (!view) return;
    kinds.push(view.kind);
    if (kinds.length > 1) return;
    for (const [name, element] of Object.entries(parts))
      view.actions.attach(name, element);
  });
  await viewer.mount(fakeHost());
  const opening = viewer.open('a');
  assert.ok(await until(() => kinds.includes('pano')), 'waiting on a draw');
  unsubscribe();
  assert.equal(await settles(opening), true, 'not left pending');
  await assert.rejects(opening, /viewer was closed/);
  assert.deepEqual(images, [], 'nothing uploaded to a canvas never shown');
  // A view back draws the viewer mounted, with no photo shown.
  let again = null;
  const resubscribe = viewer.subscribeView((view) => (again = view));
  assert.ok(again, 'still mounted');
  assert.equal(again.kind, '');
  resubscribe();
  viewer.unmount();
});

test('a mount waiting on the view’s draw fails as closed when the view leaves, and is unmounted', async () => {
  const { viewer } = panoramaViewer();
  const unsubscribe = viewer.subscribeView(() => {});
  const mounting = viewer.mount(fakeHost());
  unsubscribe();
  assert.equal(await settles(mounting), true, 'not left pending');
  await assert.rejects(mounting, /viewer was closed/);
  let current;
  const resubscribe = viewer.subscribeView((view) => (current = view));
  assert.equal(current, null, 'nothing presented');
  await assert.rejects(viewer.open('a'), /not mounted/);
  resubscribe();
});

test('a view handing back another canvas gets the panorama drawn again on it', async () => {
  const renderers = [];
  const reopened = [];
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step: async () => 'b',
    onStep() {},
    onReopen: (id) => {
      reopened.push(id);
      viewer.open(id);
    },
    load: async (url) => ({ src: url }),
    createRenderer: (canvas) => {
      const renderer = {
        canvas,
        images: [],
        destroyed: false,
        setImage: (image) => renderer.images.push(image.src),
        setView() {},
        getView: () => ({ yaw: 10, pitch: 0, fov: 80 }),
        resize() {},
        clear() {},
        destroy: () => (renderer.destroyed = true),
      };
      renderers.push(renderer);
      return renderer;
    },
  });
  const drawWith = (parts) => (view) => {
    if (!view) return;
    for (const [name, element] of Object.entries(parts))
      view.actions.attach(name, element);
  };
  const first = elements();
  const unsubscribe = viewer.subscribeView(drawWith(first));
  await viewer.mount(fakeHost());
  await viewer.open('a');
  assert.equal(renderers[0].canvas, first.canvas);
  // Another view takes over, with elements of its own.
  const second = elements();
  const resubscribe = viewer.subscribeView(drawWith(second));
  unsubscribe();
  assert.ok(await until(() => renderers[1]?.images.length > 0));
  assert.deepEqual(reopened, ['a']);
  assert.equal(renderers[0].destroyed, true);
  assert.equal(renderers[1].canvas, second.canvas);
  assert.deepEqual(renderers[1].images, ['a-first']);
  viewer.unmount();
  resubscribe();
});

test('the shared fake view draws only the later of two mounts, as the app does', async () => {
  const one = setup();
  const two = setup();
  await one.viewer.mount(one.host);
  assert.equal(one.host.children.length, 1);
  await two.viewer.mount(one.host);
  assert.equal(one.host.children.length, 1, 'one root, not one per viewer');
  await assert.rejects(one.viewer.open('f'), /not mounted/, 'superseded');
  two.viewer.unmount();
});

test('a viewer left by an earlier test is not superseded by a later test’s', async () => {
  const earlier = setup();
  await earlier.viewer.mount(earlier.host);
  // As before each test.
  resetPhotoView();
  const later = setup();
  await later.viewer.mount(later.host);
  await tick();
  const opening = earlier.viewer.open('f');
  await until(() => earlier.loads.includes('f-first'));
  earlier.release('f-first');
  await opening;
  earlier.viewer.unmount();
  later.viewer.unmount();
});

/** A panorama viewer whose renderers and flat loads the test reads. */
function trackedViewer(options = {}) {
  const renderers = [];
  const loads = [];
  const viewer = createPhotoViewer({
    providerId: 'test',
    name: 'Test',
    sources: SOURCES,
    getPhoto: async (id) => PHOTOS[id],
    step: async () => null,
    onStep() {},
    load: async (url) => {
      loads.push(url);
      return { src: url };
    },
    createRenderer: (canvas) => {
      const renderer = {
        canvas,
        images: [],
        setImage: (image) => renderer.images.push(image.src),
        setView() {},
        getView: () => ({ yaw: 0, pitch: 0, fov: 80 }),
        resize() {},
        clear() {},
        destroy() {},
      };
      renderers.push(renderer);
      return renderer;
    },
    ...options,
  });
  return { viewer, renderers, loads };
}

/** Hand `parts` back to the viewer that presented `view`. */
const attachAll = (view, parts) => {
  for (const [name, element] of Object.entries(parts))
    view.actions.attach(name, element);
};

test('a mount overtaken by a second mount of the same viewer closes, and the second stays', async () => {
  const { viewer } = trackedViewer();
  let latest = null;
  const unsubscribe = viewer.subscribeView((view) => (latest = view));
  const first = viewer.mount({ id: 1 });
  const hostTwo = { id: 2 };
  const second = viewer.mount(hostTwo);
  // The view draws on a later macrotask.
  setTimeout(() => latest && attachAll(latest, elements()), 0);
  await assert.rejects(first, /viewer was closed/);
  await second;
  assert.equal(latest?.host, hostTwo, 'the second mount is presented');
  viewer.unmount();
  unsubscribe();
});

test('a mount whose view subscribes again in the same tick is drawn', async () => {
  const { viewer } = trackedViewer();
  let latest = null;
  const view = (next) => (latest = next);
  let unsubscribe = viewer.subscribeView(view);
  const mounting = viewer.mount({});
  // The view is replaced at once, and draws on a later macrotask.
  unsubscribe();
  unsubscribe = viewer.subscribeView(view);
  setTimeout(() => latest && attachAll(latest, elements()), 0);
  await mounting;
  assert.ok(latest, 'still presented');
  viewer.unmount();
  unsubscribe();
});

test('a canvas handed back while a panorama’s open waits on its draw takes the panorama', async () => {
  const { viewer, renderers, loads } = trackedViewer();
  const first = elements();
  const second = elements();
  let latest = null;
  let hold = false;
  const unsubscribe = viewer.subscribeView((view) => {
    latest = view;
    if (view && !hold) attachAll(view, first);
  });
  await viewer.mount({});
  hold = true;
  const opening = viewer.open('a');
  assert.ok(await until(() => latest?.kind === 'pano'), 'waiting on a draw');
  // The view draws it with a canvas of its own.
  attachAll(latest, second);
  await opening;
  assert.equal(latest.kind, 'pano', 'not the front view');
  assert.deepEqual(loads, ['a-first'], 'no flat version loaded');
  assert.equal(renderers.at(-1).canvas, second.canvas);
  assert.deepEqual(renderers.at(-1).images, ['a-first']);
  viewer.unmount();
  unsubscribe();
});

test('two views handing back canvases of their own do not take the panorama in turns', async () => {
  let reopened = 0;
  const { viewer, renderers } = trackedViewer({
    onReopen: (id) => {
      reopened++;
      if (reopened < 20) viewer.open(id).catch(() => {});
    },
  });
  const one = elements();
  const two = elements();
  const unsubscribes = [
    viewer.subscribeView((view) => view && attachAll(view, one)),
    viewer.subscribeView((view) => view && attachAll(view, two)),
  ];
  await viewer.mount({});
  await viewer.open('a');
  const built = renderers.length;
  // Each presentation is drawn by both views.
  for (const mode of ['fill', 'letterbox', 'fill']) {
    viewer.setRenderMode(mode);
    for (let i = 0; i < 5; i++) await tick();
  }
  assert.equal(reopened, 0);
  assert.equal(renderers.length, built, 'the panorama stays where it is');
  assert.deepEqual(renderers.at(-1).images, ['a-first']);
  viewer.unmount();
  for (const unsubscribe of unsubscribes) unsubscribe();
});

test('the panorama goes back to the one view left once a second view leaves', async () => {
  const { viewer, renderers } = trackedViewer({
    onReopen: (id) => viewer.open(id).catch(() => {}),
  });
  const one = elements();
  const two = elements();
  const unsubscribeOne = viewer.subscribeView(
    (view) => view && attachAll(view, one),
  );
  await viewer.mount({});
  await viewer.open('a');
  // A second view subscribes and draws its own canvas: the panorama moves.
  const unsubscribeTwo = viewer.subscribeView(
    (view) => view && attachAll(view, two),
  );
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(renderers.at(-1).canvas, two.canvas);
  unsubscribeTwo();
  assert.ok(
    await settles(viewer.open('b')),
    'the next open is not left waiting',
  );
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(
    renderers.at(-1).canvas,
    one.canvas,
    'the panorama is back on the view left',
  );
  assert.equal(renderers.at(-1).images.at(-1), 'b-first');
  viewer.unmount();
  unsubscribeOne();
});

test('a mount its view unmounts inside the first draw fails as closed', async () => {
  const { viewer } = trackedViewer();
  const unsubscribe = viewer.subscribeView((view) => {
    if (view) viewer.unmount();
  });
  await assert.rejects(viewer.mount({}), /Street-level viewer was closed/);
  unsubscribe();
});

test('stepping between panoramas on the same canvas keeps a confirmed frame throughout the draw', async () => {
  const env = setup();
  const poses = [];
  env.viewer.onPose((pose) => poses.push(pose?.imageId ?? null));
  await env.viewer.mount(env.host);
  for (const id of ['a', 'b']) {
    const opening = env.viewer.open(id);
    assert.ok(await until(() => env.loads.includes(id + '-first')));
    env.release(id + '-first');
    await opening;
  }
  assert.deepEqual(poses, ['a', 'b']);
  env.viewer.unmount();
});
