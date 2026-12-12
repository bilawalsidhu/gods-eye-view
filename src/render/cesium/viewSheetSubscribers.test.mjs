import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from './draw.js';
import { HALVE_STRIP_ROWS } from './halveSheet.js';
import { AIRCRAFT_VIEWS } from '../../data/aircraftViews.js';
import { fakeDrawScene } from '../../testSupport/fakeDrawScene.mjs';

const AT = Cesium.Cartesian3.fromDegrees(4.1, 51.95, 2);
const viewIcon = (id) => ({
  id,
  pos: { x: AT.x, y: AT.y, z: AT.z },
  size: [32, 32],
  image: {
    views: AIRCRAFT_VIEWS.id,
    first: AIRCRAFT_VIEWS.subjects.widebody,
    fallback: 'glyph.png',
  },
  rotationMode: 'course',
  course: 30,
});

function hostOn(id, viewSheetScale) {
  const scene = fakeDrawScene();
  const part = createCesiumDraw({
    scene,
    report: (e) => assert.fail(e),
    viewSheetScale,
  });
  part.port.views(AIRCRAFT_VIEWS.id, {
    ...AIRCRAFT_VIEWS.sheet,
    image: '/sprites/view-sheet-subscribers.webp',
  });
  const set = part.port.icons({ id });
  set.set([viewIcon('a')]);
  return { scene, draw: part.port, host: part.sets.get(id).host };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('only live subscribers are notified when a shared view sheet settles', async (t) => {
  const urls = [];
  let fail;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', (url) => {
    urls.push(url);
    return new Promise((_, reject) => {
      fail = reject;
    });
  });
  const saved = globalThis.createImageBitmap;
  globalThis.createImageBitmap = () => assert.fail('unexpected decode');
  try {
    const context = {};
    const a = hostOn('gpu:a');
    const b = hostOn('gpu:b');
    a.host._syncViews(context);
    b.host._syncViews(context);
    assert.deepEqual(urls, ['/sprites/view-sheet-subscribers.webp']);
    a.host.destroy();
    const before = b.scene.renders;
    fail(new Error('offline'));
    await tick();
    assert.equal(b.scene.renders - before, 1);
    assert.equal(b.host._viewEntry[0].listeners.size, 0);
    assert.equal(b.host.viewsState(), 'failed');
    b.host.destroy();
  } finally {
    if (saved === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = saved;
  }
});

test('a view sheet uses bitmap decoding and rejects an image of the wrong size', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response('blob'));
  const saved = globalThis.createImageBitmap;
  const close = t.mock.fn();
  const decode = t.mock.fn(async () => ({ width: 8, height: 8, close }));
  globalThis.createImageBitmap = decode;
  try {
    const { host, draw } = hostOn('gpu:size');
    const context = {};
    host._syncViews(context);
    await tick();
    assert.equal(decode.mock.callCount(), 1);
    const [blob, options] = decode.mock.calls[0].arguments;
    assert.ok(blob instanceof Blob);
    assert.equal(await blob.text(), 'blob');
    assert.deepEqual(options, {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    });
    assert.equal(host.viewsState(), 'failed');
    assert.equal(close.mock.callCount(), 1);

    // A replacement layout at the same URL needs its own size check.
    draw.views(AIRCRAFT_VIEWS.id, {
      ...AIRCRAFT_VIEWS.sheet,
      image: host._views(0).image,
      rows: AIRCRAFT_VIEWS.sheet.rows + 1,
    });
    assert.equal(host.viewsState(), 'loading');
    host._syncViews(context);
    await tick();
    assert.equal(decode.mock.callCount(), 2);
    assert.equal(close.mock.callCount(), 2);
    assert.equal(host.viewsState(), 'failed');
    host.destroy();
  } finally {
    if (saved === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = saved;
  }
});

test('a failed sheet request skips bitmap decoding', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 404 }));
  const saved = globalThis.createImageBitmap;
  const decode = t.mock.fn();
  globalThis.createImageBitmap = decode;
  try {
    const { host } = hostOn('gpu:missing');
    host._syncViews({});
    await tick();
    assert.equal(host.viewsState(), 'failed');
    assert.equal(decode.mock.callCount(), 0);
    host.destroy();
  } finally {
    if (saved === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = saved;
  }
});

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

// Halving yields to a timer between strips: wait those out too.
const settleHalving = async () => {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await settle();
  }
};

function useDecoder(t, decode) {
  const saved = globalThis.createImageBitmap;
  globalThis.createImageBitmap = decode;
  t.after(() => {
    if (saved === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = saved;
  });
  return decode;
}

function specDecoder(srcWidth, srcHeight) {
  return async (source, options = {}) => ({
    width: options.resizeWidth ?? source?.width ?? srcWidth,
    height: options.resizeHeight ?? source?.height ?? srcHeight,
    close() {},
  });
}

// A sheet whose body the test feeds; aborting the request errors it.
function slowSheet(t) {
  let feed;
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    const body = new ReadableStream({ start: (c) => (feed = c) });
    signal.addEventListener('abort', () =>
      feed.error(new DOMException('aborted', 'AbortError')),
    );
    return new Response(body);
  });
  return () => feed;
}

test('a view sheet still arriving after a minute is decoded', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const feed = slowSheet(t);
  const saved = globalThis.createImageBitmap;
  const decode = t.mock.fn(async () => ({ width: 8, height: 8, close() {} }));
  globalThis.createImageBitmap = decode;
  try {
    const { host } = hostOn('gpu:slow');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    host._syncViews({});
    await settle();
    for (let i = 0; i < 5; i++) {
      feed().enqueue(new Uint8Array(1));
      await settle();
      t.mock.timers.tick(20000);
      await settle();
    }
    feed().close();
    await settle();
    assert.equal(decode.mock.callCount(), 1);
    assert.equal(decode.mock.calls[0].arguments[0].size, 5);
    host.destroy();
  } finally {
    if (saved === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = saved;
  }
});

test('a view sheet that stops arriving fails after a minute without data', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const feed = slowSheet(t);
  const saved = globalThis.createImageBitmap;
  const decode = t.mock.fn();
  globalThis.createImageBitmap = decode;
  try {
    const { host } = hostOn('gpu:stall');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    host._syncViews({});
    await settle();
    feed().enqueue(new Uint8Array(1));
    await settle();
    t.mock.timers.tick(59000);
    await settle();
    assert.equal(host.viewsState(), 'loading');
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(host.viewsState(), 'failed');
    assert.equal(decode.mock.callCount(), 0);
    assert.match(warn.mock.calls.at(-1).arguments[0], /no data for 60 s/);
    host.destroy();
  } finally {
    if (saved === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = saved;
  }
});

/** Build a fake WebGL2 Cesium context so real Cesium.Texture runs and records GL allocations/deletes. */
function fakeSheetGpuContext(t) {
  const prevMaxTex = Cesium.ContextLimits._maximumTextureSize;
  Cesium.ContextLimits._maximumTextureSize = 8192;
  t.after(() => {
    Cesium.ContextLimits._maximumTextureSize = prevMaxTex;
  });
  const createdTextures = [];
  const deletedTextures = new Set();
  const gl = {
    MAX_TEXTURE_SIZE: 0x0d33,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MAX_LEVEL: 0x813d,
    TEXTURE_MAX_LOD: 0x813b,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    ACTIVE_TEXTURE: 0x84e0,
    TEXTURE0: 0x84c0,
    UNPACK_ALIGNMENT: 0x0cf5,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243,
    NONE: 0,
    RGBA: 0x1908,
    LUMINANCE_ALPHA: 0x190a,
    UNSIGNED_BYTE: 0x1401,
    getParameter: (param) => (param === 0x0d33 ? 4096 : 0),
    activeTexture() {},
    createTexture() {
      const handle = { id: createdTextures.length + 1 };
      createdTextures.push(handle);
      return handle;
    },
    deleteTexture(handle) {
      deletedTextures.add(handle);
    },
    bindTexture() {},
    pixelStorei() {},
    texImage2D() {},
    texSubImage2D() {},
    texParameteri() {},
    texParameterf() {},
    hint() {},
    generateMipmap() {},
    isContextLost: () => false,
  };
  const context = {
    _gl: gl,
    defaultTexture: { id: 'default' },
    webgl2: true,
    _webgl2: true,
    floatingPointTexture: true,
    textureFloatLinear: false,
    isDestroyed: () => false,
  };
  return {
    context,
    createdTextures,
    deletedTextures,
    isDeleted: (handle) => deletedTextures.has(handle),
  };
}

test('draw.views registers metadata only and triggers zero fetch, decode or GPU upload until an active row references it', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('unused view sheet must not fetch'),
  );
  const savedBitmap = globalThis.createImageBitmap;
  const decodeMock = t.mock.fn(async () =>
    assert.fail('unused view sheet must not decode'),
  );
  globalThis.createImageBitmap = decodeMock;
  const { context, createdTextures } = fakeSheetGpuContext(t);
  try {
    const scene = fakeDrawScene();
    const part = createCesiumDraw({ scene, report: (e) => assert.fail(e) });
    const rendersBefore = scene.renders;
    part.port.views(AIRCRAFT_VIEWS.id, {
      ...AIRCRAFT_VIEWS.sheet,
      image: '/sprites/unused-demand.webp',
    });
    assert.equal(
      scene.renders,
      rendersBefore,
      'first registration needs no render',
    );

    // Empty GPU icon set (columns of no rows) triggers zero sheet work.
    const emptySet = part.port.icons({ id: 'gpu:empty-demand' });
    emptySet.setColumns({ ids: [] });
    const emptyHost = part.sets.get('gpu:empty-demand').host;
    emptyHost.update({
      context,
      passes: { render: true, pick: false, depth: false, offscreen: false },
      commandList: [],
    });

    // Hidden set with a view row also triggers zero fetch/decode/upload.
    const hiddenSet = part.port.icons({ id: 'gpu:hidden-demand', show: false });
    hiddenSet.set([viewIcon('h1')]);
    const hiddenHost = part.sets.get('gpu:hidden-demand').host;
    hiddenHost.update({
      context,
      passes: { render: true, pick: false, depth: false, offscreen: false },
      commandList: [],
    });

    await tick();
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal(decodeMock.mock.callCount(), 0);
    assert.equal(createdTextures.length, 0);

    emptySet.dispose();
    hiddenSet.dispose();
  } finally {
    if (savedBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = savedBitmap;
  }
});

test('releasing all references to a view sheet destroys its GPU texture immediately and re-enabling reloads cleanly', async (t) => {
  const width = AIRCRAFT_VIEWS.sheet.columns * AIRCRAFT_VIEWS.sheet.cellPx;
  const height = AIRCRAFT_VIEWS.sheet.rows * AIRCRAFT_VIEWS.sheet.cellPx;
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(url);
    return new Response(new Uint8Array([1, 2, 3]));
  });
  const savedBitmap = globalThis.createImageBitmap;
  const closed = [];
  globalThis.createImageBitmap = async () => {
    const bmp = {
      width,
      height,
      close() {
        closed.push(bmp);
      },
    };
    return bmp;
  };
  const { context, createdTextures, isDeleted } = fakeSheetGpuContext(t);
  try {
    const scene = fakeDrawScene();
    const part = createCesiumDraw({ scene, report: (e) => assert.fail(e) });
    part.port.views(AIRCRAFT_VIEWS.id, {
      ...AIRCRAFT_VIEWS.sheet,
      image: '/sprites/refcount-lifecycle.webp',
    });

    const setA = part.port.icons({ id: 'gpu:rc-a' });
    const setB = part.port.icons({ id: 'gpu:rc-b' });
    setA.set([viewIcon('a')]);
    setB.set([viewIcon('b')]);
    const hostA = part.sets.get('gpu:rc-a').host;
    const hostB = part.sets.get('gpu:rc-b').host;

    hostA._syncViews(context);
    hostB._syncViews(context);
    await settle();
    assert.equal(urls.length, 1, 'shared sheet fetched once');
    assert.equal(
      createdTextures.length,
      1,
      'shared GPU texture allocated once',
    );
    assert.equal(isDeleted(createdTextures[0]), false);
    assert.equal(hostA.viewsState(), 'ready');
    assert.equal(hostB.viewsState(), 'ready');

    // Same-tick host.show = false -> offscreen height query -> host.show = true (query.js)
    // must NOT release or refetch the active view sheet.
    const offscreenPass = {
      commandList: [],
      passes: { render: true, pick: false, depth: false, offscreen: true },
    };
    const renderPass = {
      commandList: [],
      passes: { render: true, pick: false, depth: false, offscreen: false },
    };
    hostA.show = false;
    hostB.show = false;
    hostA.update(offscreenPass);
    hostB.update(offscreenPass);
    assert.equal(
      isDeleted(createdTextures[0]),
      false,
      'same-tick height query hide keeps view sheet alive',
    );
    hostA.show = true;
    hostB.show = true;
    assert.equal(
      urls.length,
      1,
      'no refetch after temporary height query hide',
    );

    // Disabling setA on a real render pass drops refcount 2 -> 1: shared texture stays alive for setB.
    setA.show = false;
    hostA.update(renderPass);
    assert.equal(isDeleted(createdTextures[0]), false, 'kept alive for setB');
    assert.equal(hostB.viewsState(), 'ready');

    // Clearing setB drops refcount 1 -> 0: GPU texture destroyed immediately.
    setB.clear();
    assert.equal(
      isDeleted(createdTextures[0]),
      true,
      'GPU texture destroyed at refcount 0',
    );
    assert.equal(part.sets.get('gpu:rc-b').sheets, null);

    // Re-enabling setA demand-loads a fresh GPU texture cleanly.
    setA.show = true;
    hostA._syncViews(context);
    await settle();
    assert.equal(urls.length, 2, 'sheet fetched again on re-enable');
    assert.equal(createdTextures.length, 2, 'new GPU texture allocated');
    assert.equal(isDeleted(createdTextures[1]), false);
    assert.equal(hostA.viewsState(), 'ready');

    // Switching the only view row to a flat icon also releases the sheet immediately.
    setA.upsert([
      {
        id: 'a',
        pos: { x: AT.x, y: AT.y, z: AT.z },
        size: [32, 32],
        image: 'flat-only.png',
        rotationMode: 'course',
        course: 30,
      },
    ]);
    assert.equal(
      isDeleted(createdTextures[1]),
      true,
      'sheet released when no view rows remain',
    );
    assert.equal(closed.length, 2, 'every decoded ImageBitmap closed');

    setA.dispose();
    setB.dispose();
  } finally {
    if (savedBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = savedBitmap;
  }
});

test('releasing the last reference mid-fetch or mid-decode aborts cleanly with zero GPU texture and zero warning', async (t) => {
  const width = AIRCRAFT_VIEWS.sheet.columns * AIRCRAFT_VIEWS.sheet.cellPx;
  const height = AIRCRAFT_VIEWS.sheet.rows * AIRCRAFT_VIEWS.sheet.cellPx;
  const warn = t.mock.method(console, 'warn', () => {});
  let aborted = false;
  let resolveDecode;
  let fetchPhase = 'fetch';
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    if (fetchPhase === 'fetch') {
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    }
    return new Response(new Uint8Array([4, 5, 6]));
  });
  const savedBitmap = globalThis.createImageBitmap;
  let bitmapClosed = false;
  globalThis.createImageBitmap = () =>
    new Promise((resolve) => {
      resolveDecode = () =>
        resolve({
          width,
          height,
          close() {
            bitmapClosed = true;
          },
        });
    });
  const { context, createdTextures } = fakeSheetGpuContext(t);
  try {
    const scene = fakeDrawScene();
    const part = createCesiumDraw({ scene, report: (e) => assert.fail(e) });
    part.port.views(AIRCRAFT_VIEWS.id, {
      ...AIRCRAFT_VIEWS.sheet,
      image: '/sprites/abort-in-flight.webp',
    });

    // 1. Release while fetch is in flight -> AbortSignal fires, no warning, no texture.
    const set = part.port.icons({ id: 'gpu:abort-sheet' });
    set.set([viewIcon('a')]);
    const host = part.sets.get('gpu:abort-sheet').host;
    host._syncViews(context);
    set.clear();
    await settle();
    assert.equal(aborted, true, 'in-flight fetch aborted');
    assert.equal(createdTextures.length, 0, 'no GPU texture created');
    assert.equal(warn.mock.callCount(), 0, 'abort on release logs no warning');

    // 2. Release while createImageBitmap is in flight -> bitmap closed, no texture, no warning.
    fetchPhase = 'decode';
    set.set([viewIcon('a')]);
    host._syncViews(context);
    await settle();
    assert.equal(typeof resolveDecode, 'function', 'decode started');
    set.show = false;
    host.update({
      commandList: [],
      passes: { render: true, pick: false, depth: false, offscreen: false },
    });
    resolveDecode();
    await settle();
    assert.equal(
      bitmapClosed,
      true,
      'decoded bitmap closed when already released',
    );
    assert.equal(
      createdTextures.length,
      0,
      'no GPU texture uploaded after release',
    );
    assert.equal(warn.mock.callCount(), 0, 'no warning after decode abort');

    set.dispose();
  } finally {
    if (savedBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = savedBitmap;
  }
});

for (const scale of [1, 0.5]) {
  test(`a source one row short of its layout is refused at scale ${scale}`, async (t) => {
    const { columns, rows, cellPx } = AIRCRAFT_VIEWS.sheet;
    t.mock.method(console, 'warn', () => {});
    t.mock.method(globalThis, 'fetch', async () => new Response('blob'));
    useDecoder(t, specDecoder(columns * cellPx, (rows - 1) * cellPx));
    const { context, createdTextures } = fakeSheetGpuContext(t);
    const { host } = hostOn(`gpu:stale-${scale}`, scale);
    host._syncViews(context);
    await settle();
    assert.equal(host.viewsState(), 'failed');
    assert.equal(createdTextures.length, 0);
    host.destroy();
  });
}

for (const scale of [1, 0.5]) {
  test(`two layouts of one image are each checked against it at scale ${scale}`, async (t) => {
    t.mock.method(console, 'warn', () => {});
    t.mock.method(globalThis, 'fetch', async () => new Response('blob'));
    useDecoder(t, specDecoder(128, 128));
    // Halved, both grids ask for 64×64; only the 2×2 grid of 64 px fits.
    const fits = { columns: 2, rows: 2, cellPx: 64 };
    const stale = { columns: 1, rows: 1, cellPx: 127 };
    const hostOf = (id, layout) => {
      const part = createCesiumDraw({
        scene: fakeDrawScene(),
        report: (e) => assert.fail(e),
        viewSheetScale: scale,
      });
      part.port.views('custom', {
        image: '/sprites/two-layouts.webp',
        rings: [1],
        ringStepDeg: 30,
        ...layout,
      });
      part.port.icons({ id }).set([
        {
          ...viewIcon('a'),
          image: { views: 'custom', first: 0, fallback: 'glyph.png' },
        },
      ]);
      return part.sets.get(id).host;
    };
    for (const [name, order] of [
      ['fitting first', [fits, stale]],
      ['stale first', [stale, fits]],
    ]) {
      await t.test(name, async (t) => {
        const { context } = fakeSheetGpuContext(t);
        const hosts = order.map((layout, i) =>
          hostOf(`gpu:layout-${i}`, layout),
        );
        for (const host of hosts) {
          host._syncViews(context);
          await settle();
        }
        assert.deepEqual(
          hosts.map((host) => host.viewsState()),
          order.map((layout) => (layout === fits ? 'ready' : 'failed')),
        );
        for (const host of hosts) host.destroy();
      });
    }
  });
}

// A 2D OffscreenCanvas whose pixels are all transparent, counting the strips
// drawn from the sheet; `onDraw` runs after each one.
function useStripCanvas(t, onDraw = () => {}) {
  const saved = globalThis.OffscreenCanvas;
  const strips = [];
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
    }
    getContext() {
      return {
        clearRect() {},
        drawImage: (...args) => {
          strips.push(args);
          onDraw(strips.length);
        },
        getImageData: (x, y, w, h) => ({
          data: new Uint8ClampedArray(w * h * 4),
        }),
      };
    }
  };
  t.after(() => {
    if (saved === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = saved;
  });
  return strips;
}

test('a halved view sheet uses level 0 and a whole sheet keeps its mipmap', async (t) => {
  const { columns, rows, cellPx } = AIRCRAFT_VIEWS.sheet;
  const width = columns * cellPx;
  const height = rows * cellPx;
  const warn = t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response('blob'));
  const natural = specDecoder(width, height);
  const decode = useDecoder(
    t,
    t.mock.fn(async (...args) => ({
      ...(await natural(...args)),
      close: t.mock.fn(),
    })),
  );
  const strips = useStripCanvas(t);
  const { context, createdTextures } = fakeSheetGpuContext(t);
  const gl = context._gl;
  const levels = t.mock.method(gl, 'texParameteri');
  const lods = t.mock.method(gl, 'texParameterf');
  const mipmaps = t.mock.method(gl, 'generateMipmap');
  const uploads = t.mock.method(gl, 'texImage2D');
  const values = (setter, pname) =>
    setter.mock.calls
      .filter(({ arguments: args }) => args[1] === pname)
      .map(({ arguments: args }) => args[2]);

  const { host } = hostOn('gpu:half', 0.5);
  host._syncViews(context);
  await settleHalving();
  assert.equal(host.viewsState(), 'ready');
  assert.equal(createdTextures.length, 1);
  const texture = host._viewEntry[0].texture;
  assert.deepEqual([texture.width, texture.height], [width / 2, height / 2]);
  assert.deepEqual(values(levels, gl.TEXTURE_MAX_LEVEL), [0]);
  assert.deepEqual(values(lods, gl.TEXTURE_MAX_LOD), [0]);
  assert.equal(mipmaps.mock.callCount(), 0);
  // One decode at natural size; the halving reads it in strips.
  assert.equal(decode.mock.callCount(), 1);
  assert.deepEqual(decode.mock.calls[0].arguments[1], {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  assert.equal(strips.length, Math.ceil(height / 2 / HALVE_STRIP_ROWS));
  const bitmap = await decode.mock.calls[0].result;
  assert.equal(strips[0][0], bitmap);
  assert.equal(bitmap.close.mock.callCount(), 1);
  // Uploaded from the half-size grey + alpha bytes, not the bitmap.
  const pixels = uploads.mock.calls.at(-1).arguments.at(-1);
  assert.ok(pixels instanceof Uint8Array);
  assert.equal(pixels.length, (width / 2) * (height / 2) * 2);
  assert.equal(warn.mock.callCount(), 0);
  host.destroy();

  // A browser with no OffscreenCanvas resizes the sheet itself.
  delete globalThis.OffscreenCanvas;
  decode.mock.resetCalls();
  const resized = hostOn('gpu:half-resized', 0.5).host;
  resized._syncViews(context);
  await settleHalving();
  assert.equal(resized.viewsState(), 'ready');
  const resizedTexture = resized._viewEntry[0].texture;
  assert.deepEqual(
    [resizedTexture.width, resizedTexture.height],
    [width / 2, height / 2],
  );
  assert.deepEqual(values(levels, gl.TEXTURE_MAX_LEVEL), [0, 0]);
  assert.equal(mipmaps.mock.callCount(), 0);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(decode.mock.callCount(), 2);
  const [first, second] = decode.mock.calls;
  const naturalBitmap = await first.result;
  assert.equal(second.arguments[0], naturalBitmap);
  assert.deepEqual(second.arguments[1], {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
    resizeWidth: width / 2,
    resizeHeight: height / 2,
  });
  assert.equal(naturalBitmap.close.mock.callCount(), 1);
  assert.equal((await second.result).close.mock.callCount(), 1);
  resized.destroy();

  // A resize that is ignored keeps the whole sheet with its mip levels.
  decode.mock.mockImplementation(async (source) => ({
    ...(await natural(source)),
    close: t.mock.fn(),
  }));
  const whole = hostOn('gpu:half-whole', 0.5).host;
  whole._syncViews(context);
  await settleHalving();
  assert.equal(whole.viewsState(), 'ready');
  const wholeTexture = whole._viewEntry[0].texture;
  assert.deepEqual([wholeTexture.width, wholeTexture.height], [width, height]);
  assert.deepEqual(values(levels, gl.TEXTURE_MAX_LEVEL), [0, 0, 1]);
  assert.equal(mipmaps.mock.callCount(), 1);
  whole.destroy();

  // A resize that fails keeps the whole sheet too.
  let wholeBitmap;
  decode.mock.mockImplementation(async (source, options) => {
    if (options?.resizeWidth) throw new Error('out of memory');
    wholeBitmap = { ...(await natural(source)), close: t.mock.fn() };
    return wholeBitmap;
  });
  const failed = hostOn('gpu:half-failed', 0.5).host;
  failed._syncViews(context);
  await settleHalving();
  assert.equal(failed.viewsState(), 'ready');
  const failedTexture = failed._viewEntry[0].texture;
  assert.deepEqual(
    [failedTexture.width, failedTexture.height],
    [width, height],
  );
  assert.equal(mipmaps.mock.callCount(), 2);
  assert.equal(wholeBitmap.close.mock.callCount(), 1);
  failed.destroy();

  decode.mock.mockImplementation(specDecoder(width / 4, height / 4));
  decode.mock.resetCalls();
  const wrong = hostOn('gpu:half-wrong', 0.5).host;
  wrong._syncViews(context);
  await settleHalving();
  assert.equal(wrong.viewsState(), 'failed');
  assert.equal(decode.mock.callCount(), 1);
  assert.equal(createdTextures.length, 4);
  wrong.destroy();
});

test('releasing a view sheet while it is halved stops the halving and uploads nothing', async (t) => {
  const { columns, rows, cellPx } = AIRCRAFT_VIEWS.sheet;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response('blob'));
  const natural = specDecoder(columns * cellPx, rows * cellPx);
  const decode = useDecoder(
    t,
    t.mock.fn(async (...args) => ({
      ...(await natural(...args)),
      close: t.mock.fn(),
    })),
  );
  let host;
  const strips = useStripCanvas(t, (count) => {
    if (count === 2) host.destroy();
  });
  const { context, createdTextures } = fakeSheetGpuContext(t);
  host = hostOn('gpu:half-released', 0.5).host;
  host._syncViews(context);
  await settleHalving();
  assert.equal(strips.length, 2);
  assert.equal(createdTextures.length, 0);
  const bitmap = await decode.mock.calls[0].result;
  assert.equal(bitmap.close.mock.callCount(), 1);
});
