import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  createWeatherShell,
  detailWindow,
  isConstrainedWeatherDevice,
  WEATHER_SHELL_CACHE_BYTES,
  WEATHER_SHELL_CONSTRAINED_CACHE_BYTES,
  WEATHER_SHELL_CONSTRAINED_MAX_TEXTURE_SIZE,
} from './shellRendering.js';
import { bindRenderer } from '../../render/rendererOf.js';
import {
  followShellLift,
  shellLift,
  WEATHER_SHELL_HEIGHTS,
} from './shellPlacement.js';
import { NO_IMAGERY_HOST } from '../../maps/imageryHost.js';
import {
  bindShellFields,
  createShellCesium,
  createShellScene,
  renderShells,
} from './shellFixture.mjs';

const times = [
  '2026-09-15T20:00:00.000Z',
  '2026-09-15T20:05:00.000Z',
  '2026-09-15T20:10:00.000Z',
];
const bounds = { west: -130, south: 20, east: -60, north: 55 };
const snapshot = (product = 'radar', extra = {}) => ({
  product,
  times,
  latest: times[2],
  bounds,
  ...extra,
});
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
function canvas() {
  const output = { width: 0, height: 0 };
  output.getContext = () => ({
    drawImage(source) {
      output.source = source;
    },
    getImageData: () => ({ data: new Uint8ClampedArray([194, 0, 0, 200]) }),
    putImageData(pixels) {
      output.pixels = pixels.data;
    },
  });
  return output;
}
const response = () => ({
  ok: true,
  headers: new Headers(),
  arrayBuffer: async () => new ArrayBuffer(1),
});
// The detail window uniform; NONE is the empty window.
const NONE = { x: 0, y: 0, z: -1, w: -1 };
const windowOf = (primitive) => {
  const { x, y, z, w } = primitive.appearance.material.uniforms.window;
  return { x, y, z, w };
};

function harness({ product = 'radar', camera, ...options } = {}) {
  const cesium = options.cesium ?? createShellCesium();
  const scene = createShellScene();
  const fetches = [];
  const decoded = [];
  let host = { collection: null, kind: 'tileset' };
  const viewer = { scene, camera };
  bindShellFields(viewer, cesium);
  const shell = createWeatherShell({
    viewer,
    product,
    maxTextureSize: cesium.ContextLimits.maximumTextureSize,
    getHost: () => host,
    fetchImpl: async (url, init) => {
      fetches.push({ url, signal: init.signal });
      return response();
    },
    decodeImage: async () => {
      const size =
        product === 'clouds'
          ? { width: 2048, height: 1024 }
          : { width: 4096, height: 2048 };
      const image = {
        ...size,
        closed: false,
        close() {
          this.closed = true;
        },
      };
      decoded.push(image);
      return image;
    },
    createCanvas: canvas,
    ...options,
  });
  return {
    shell,
    cesium,
    scene,
    fetches,
    decoded,
    setHost(value) {
      host = value;
    },
    render: (count) => renderShells(cesium, scene, count),
    primitives: () => scene.primitives.items,
    material: () => scene.primitives.items.at(-1)?.appearance.material,
  };
}
async function show(h, time, options) {
  const pending = h.shell.setFrame(snapshot(h.shell.product), time, options);
  await flush();
  h.render();
  return pending;
}

test('shell heights stack every product with lightning highest', () => {
  assert.equal(
    Math.max(...Object.values(WEATHER_SHELL_HEIGHTS)),
    WEATHER_SHELL_HEIGHTS.lightning,
  );
});

test('shells rise with the camera over coarse 3D tiles, in steps, up to 60 km', () => {
  assert.equal(shellLift(undefined), 0);
  assert.equal(shellLift(1_200), 0, 'city views keep the shell heights');
  assert.equal(shellLift(3_000_000), 12_000);
  assert.equal(shellLift(8_000_000), 32_000);
  assert.equal(shellLift(18_500_000), 60_000);
  let height = 1_200;
  const preRender = new Set();
  const lifts = [];
  const off = followShellLift({}, (lift) => lifts.push(lift), {
    cameraOf: () => ({ pose: () => ({ height }) }),
    frameOf: () => ({
      on(phase, cb) {
        assert.equal(phase, 'preRender');
        preRender.add(cb);
        return () => preRender.delete(cb);
      },
    }),
  });
  const frame = () => [...preRender].forEach((cb) => cb());
  assert.deepEqual(lifts, [0], 'told at once');
  frame();
  assert.deepEqual(lifts, [0], 'no change, nothing told');
  height = 8_000_000;
  frame();
  height = 8_010_000;
  frame();
  assert.deepEqual(lifts, [0, 32_000], 'the same step is told once');
  off();
  assert.equal(preRender.size, 0);
});

test('first frame stages invisibly, requests renders until drawable and then commits', async () => {
  const h = harness();
  const pending = h.shell.setFrame(snapshot(), times[0]);
  assert.equal(h.shell.getDiagnostics().loading, true);
  await flush();
  const material = h.material();
  assert.equal(h.primitives().length, 1);
  assert.equal(material.uniforms.alpha, 0, 'staging surface is invisible');
  assert.equal(material.uniforms.image.width, 4096);
  assert.equal(h.scene.postRender.size, 1, 'render loop while not drawable');
  const before = h.scene.renders;
  h.scene.postRender.emit();
  assert.ok(h.scene.renders > before, 'each render asks for another');
  assert.equal(h.shell.getDiagnostics().time, null);
  h.render();
  assert.equal(await pending, true);
  assert.equal(material.uniforms.alpha, 0.7);
  assert.equal(h.scene.postRender.size, 0, 'render loop ends');
  const diagnostics = h.shell.getDiagnostics();
  assert.equal(diagnostics.host, 'shell');
  assert.equal(diagnostics.height, 6_200);
  assert.deepEqual(diagnostics.imageSize, { width: 4096, height: 2048 });
  assert.equal(diagnostics.time, times[0]);
  assert.equal(diagnostics.product, 'radar');
  assert.equal(diagnostics.loading, false);
  assert.equal(diagnostics.imageryCount, 1);
  assert.deepEqual(diagnostics.shell, {
    height: 6_200,
    ready: true,
    uploaded: true,
    show: true,
    alpha: 0.7,
    rendering: false,
    detail: {
      bbox: null,
      size: { width: 4096, height: 2048 },
      ready: false,
      enabled: false,
    },
  });
  assert.equal(h.fetches.length, 1, 'no camera, no detail window');
  assert.equal(
    new URL(h.fetches[0].url, 'https://example.test').search,
    `?product=radar&time=${encodeURIComponent(times[0])}`,
  );
  h.shell.clear();
});

test('a new frame keeps the previous image until decoded, then swaps the uniform', async () => {
  const decode = deferred();
  let first = true;
  const h = harness({
    decodeImage: async () =>
      first
        ? ((first = false), { width: 4096, height: 2048, close() {} })
        : decode.promise,
  });
  assert.equal(await show(h, times[0]), true);
  const material = h.material();
  const previous = material.uniforms.image;
  const pending = h.shell.setFrame(snapshot(), times[1]);
  await flush();
  assert.equal(material.uniforms.image, previous, 'previous image stays');
  assert.equal(h.shell.getDiagnostics().time, times[0]);
  assert.equal(h.shell.getDiagnostics().loading, true);
  let closed = false;
  decode.resolve({
    width: 4096,
    height: 2048,
    close() {
      closed = true;
    },
  });
  assert.equal(await pending, true);
  assert.equal(closed, true, 'decoded image is released');
  assert.notEqual(material.uniforms.image, previous);
  assert.equal(material.uniforms.image.source.width, 4096, 'canvas copy');
  assert.equal(h.primitives().length, 1, 'same extent reuses the surface');
  assert.equal(h.shell.getDiagnostics().time, times[1]);
  assert.equal(h.scene.postRender.size, 1, 'renders until the upload');
  h.render();
  assert.equal(h.scene.postRender.size, 0);
  h.shell.clear();
});

for (const outcome of ['fetch', 'decode', 'dimensions', 'timeout']) {
  test(`${outcome} failure retains the previous frame and reports it`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let fail = false;
    const h = harness({
      fetchImpl: async () => {
        if (fail && outcome === 'fetch') throw new Error('offline');
        return response();
      },
      decodeImage: async () => {
        if (fail && outcome === 'decode') throw new Error('bad png');
        if (fail && outcome === 'timeout') return new Promise(() => {});
        return {
          width: fail && outcome === 'dimensions' ? 2048 : 4096,
          height: 2048,
          close() {},
        };
      },
    });
    assert.equal(await show(h, times[0]), true);
    const image = h.material().uniforms.image;
    fail = true;
    const pending = h.shell.setFrame(snapshot(), times[1]);
    await flush();
    if (outcome === 'timeout') t.mock.timers.tick(25_000);
    assert.equal(await pending, false);
    assert.equal(h.material().uniforms.image, image);
    assert.equal(h.shell.getDiagnostics().time, times[0]);
    assert.equal(
      h.shell.getDiagnostics().error,
      'Weather tiles unavailable · previous frame retained',
    );
    fail = false;
    assert.equal(await show(h, times[2]), true);
    assert.equal(h.shell.getDiagnostics().error, null);
    h.shell.clear();
  });
}

test('time on a hidden page does not count against a frame', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const listeners = new Set();
  const documentRef = {
    hidden: true,
    addEventListener: (_name, fn) => listeners.add(fn),
    removeEventListener: (_name, fn) => listeners.delete(fn),
  };
  const h = harness({ documentRef });
  const shown = h.shell.setFrame(snapshot(), times[0]);
  await flush();
  t.mock.timers.tick(60_000);
  assert.equal(h.shell.getDiagnostics().loading, true);
  documentRef.hidden = false;
  for (const listener of [...listeners]) listener();
  t.mock.timers.tick(24_999);
  assert.equal(h.shell.getDiagnostics().loading, true);
  h.render();
  assert.equal(await shown, true);
  assert.equal(listeners.size, 0);
});

test('alpha writes the uniform and hidden hides without losing the frame', async () => {
  const h = harness();
  h.shell.setAlpha(0.4);
  assert.equal(await show(h, times[0]), true);
  const material = h.material();
  assert.equal(material.uniforms.alpha, 0.4);
  const renders = h.scene.renders;
  h.shell.setAlpha(0.8);
  assert.equal(material.uniforms.alpha, 0.8);
  assert.ok(h.scene.renders > renders);
  const primitive = h.primitives()[0];
  const pending = h.shell.setFrame(snapshot(), times[1]);
  h.shell.setHidden(true);
  assert.equal(await pending, false, 'hiding cancels a stage');
  assert.equal(primitive.show, false);
  assert.equal(h.shell.getDiagnostics().time, null);
  assert.equal(h.shell.getDiagnostics().hidden, true);
  assert.equal(
    await h.shell.prefetch(snapshot(), times[2]),
    false,
    'hidden frames do not prefetch',
  );
  h.shell.setHidden(false);
  assert.equal(primitive.show, true);
  assert.equal(h.shell.getDiagnostics().time, times[0]);
  h.shell.clear();
});

test('clear destroys the primitive, material, listeners, timers and decoded images', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  assert.equal(await show(h, times[0]), true);
  const [primitive] = h.primitives();
  const material = primitive.appearance.material;
  const pending = h.shell.setFrame(snapshot(), times[1]);
  const signal = h.fetches.at(-1)?.signal;
  h.shell.clear();
  assert.equal(await pending, false);
  assert.equal(h.primitives().length, 0);
  assert.equal(primitive.destroyed, true);
  assert.equal(material.destroyed, true, 'the material is destroyed too');
  assert.equal(h.scene.postRender.size, 0);
  assert.equal(signal?.aborted ?? true, true);
  assert.deepEqual(h.shell.getDiagnostics().cache, {
    mosaics: 0,
    bytes: 0,
    prefetching: false,
  });
  assert.equal(h.shell.getDiagnostics().time, null);
  t.mock.timers.tick(30_000);
  assert.equal(h.primitives().length, 0);
});

test('a new extent stages a second surface and retires the first only once drawable', async () => {
  const h = harness();
  assert.equal(await show(h, times[0]), true);
  const [first] = h.primitives();
  const pending = h.shell.setFrame(
    snapshot('radar', { bounds: { ...bounds, south: 21 } }),
    times[0],
  );
  await flush();
  assert.equal(h.primitives().length, 2);
  const second = h.primitives()[1];
  assert.equal(second.appearance.material.uniforms.alpha, 0);
  assert.equal(h.shell.getDiagnostics().imageryCount, 2);
  h.render();
  assert.equal(await pending, true);
  assert.deepEqual(h.primitives(), [second]);
  assert.equal(first.destroyed, true);
  assert.equal(first.appearance.material.destroyed, true);
  assert.equal(second.appearance.material.uniforms.alpha, 0.7);
  h.shell.clear();
});

test('decoded frames are a byte-bounded LRU that never evicts the displayed frame', async () => {
  const clouds = harness({
    product: 'clouds',
    cacheBytes: 48 * 1024 * 1024,
  });
  const extra = Array.from({ length: 5 }, (_, i) =>
    new Date(Date.parse(times[2]) + (i + 1) * 60_000).toISOString(),
  );
  const all = [...times, ...extra];
  const sample = snapshot('clouds', { times: all, latest: all.at(-1) });
  for (const time of all.slice(0, 6)) {
    const pending = clouds.shell.setFrame(sample, time);
    await flush();
    clouds.render();
    assert.equal(await pending, true);
  }
  assert.deepEqual(clouds.shell.getDiagnostics().cache, {
    mosaics: 6,
    bytes: 6 * 8 * 1024 * 1024,
    prefetching: false,
  });
  const pending = clouds.shell.setFrame(sample, all[6]);
  await flush();
  clouds.render();
  assert.equal(await pending, true);
  assert.equal(clouds.shell.getDiagnostics().cache.mosaics, 6);
  const fetches = clouds.fetches.length;
  const again = clouds.shell.setFrame(sample, all[0]);
  await flush();
  assert.equal(await again, true);
  assert.equal(clouds.fetches.length, fetches + 1, 'oldest was evicted');
  const cached = clouds.shell.setFrame(sample, all[5]);
  assert.equal(await cached, true);
  assert.equal(clouds.fetches.length, fetches + 1);
  assert.deepEqual(clouds.shell.getDiagnostics().mosaic, {
    fetched: false,
    decodeMs: 0,
    cached: true,
  });
  clouds.shell.clear();

  const radar = harness({ cacheBytes: 48 * 1024 * 1024 });
  assert.equal(await show(radar, times[0]), true);
  assert.equal(await show(radar, times[1]), true);
  assert.deepEqual(radar.shell.getDiagnostics().cache, {
    mosaics: 1,
    bytes: 32 * 1024 * 1024,
    prefetching: false,
  });
  assert.equal(await radar.shell.prefetch(snapshot(), times[2]), true);
  assert.equal(
    radar.shell.getDiagnostics().cache.bytes,
    64 * 1024 * 1024,
    'the displayed frame and the newest decode stay',
  );
  assert.equal(await show(radar, times[2]), true);
  assert.equal(radar.shell.getDiagnostics().cache.mosaics, 1);
  assert.equal(radar.fetches.length, 3);
  radar.shell.clear();
});

test('prefetch warms a decoded frame without staging and cancels cleanly', async () => {
  const h = harness();
  assert.equal(await show(h, times[0]), true);
  const warm = h.shell.prefetch(snapshot(), times[1]);
  assert.equal(h.shell.getDiagnostics().cache.prefetching, true);
  assert.equal(await warm, true);
  assert.equal(h.primitives().length, 1);
  assert.equal(h.shell.getDiagnostics().time, times[0]);
  assert.equal(
    await h.shell.prefetch(snapshot(), times[1]),
    false,
    'completed work is not repeated',
  );
  assert.equal(await h.shell.setFrame(snapshot(), times[1]), true);
  assert.equal(h.fetches.length, 2);
  assert.equal(h.shell.getDiagnostics().mosaic.cached, true);
  for (const cancel of ['cancelPrefetch', 'clear', 'setHidden']) {
    const decode = deferred();
    const other = harness({ decodeImage: () => decode.promise });
    const pending = other.shell.prefetch(snapshot(), times[2]);
    await flush();
    other.shell[cancel](true);
    assert.equal(other.fetches[0].signal.aborted, true);
    let closed = false;
    decode.resolve({
      width: 4096,
      height: 2048,
      close() {
        closed = true;
      },
    });
    assert.equal(await pending, false);
    assert.equal(closed, true);
    assert.equal(other.shell.getDiagnostics().cache.mosaics, 0);
    other.shell.clear();
  }
  h.shell.clear();
});

test('infrared frames reach the renderer as decoded, with the cloud key as a uniform; radar and lightning get none', async () => {
  for (const [product, amount] of [
    ['clouds-regional', 1],
    ['clouds', 1],
    ['radar', 0],
    ['lightning', 0],
  ]) {
    const h = harness({ product });
    const pending = h.shell.setFrame(snapshot(product), times[0]);
    await flush();
    const image = h.material().uniforms.image;
    assert.equal(image.source, h.decoded[0], 'drawn into a canvas');
    assert.equal(h.decoded[0].closed, true);
    assert.equal(image.pixels, undefined, `${product}: pixels never rewritten`);
    h.render();
    assert.equal(await pending, true);
    assert.equal(h.material().uniforms.cloudKey, amount, product);
    assert.equal(
      h.shell.getDiagnostics().height,
      WEATHER_SHELL_HEIGHTS[product],
    );
    h.shell.clear();
  }
});

test('an infrared mode change is a uniform on the same image: no fetch, no new canvas', async () => {
  const h = harness({ product: 'clouds' });
  assert.equal(await show(h, times[0]), true);
  const image = h.material().uniforms.image;
  assert.equal(h.material().uniforms.cloudKey, 1);
  assert.equal(await show(h, times[0]), true, 'same frame is a no-op');
  assert.equal(h.fetches.length, 1);
  const renders = h.scene.renders;
  assert.equal(await show(h, times[0], { infrared: 0 }), true);
  assert.equal(h.material().uniforms.image, image);
  assert.equal(h.material().uniforms.cloudKey, 0);
  assert.equal(h.shell.getDiagnostics().infrared, 0);
  assert.ok(h.scene.renders > renders, 'the new strength is drawn');
  assert.equal(await show(h, times[0], { infrared: 40 }), true);
  assert.equal(h.material().uniforms.cloudKey, 0.4);
  assert.equal(h.shell.getDiagnostics().infrared, 40);
  assert.equal(await show(h, times[0], { infrared: 100 }), true);
  assert.equal(h.material().uniforms.image, image);
  assert.equal(h.material().uniforms.cloudKey, 1);
  assert.equal(h.fetches.length, 1);
  assert.equal(h.decoded.length, 1);
  assert.equal(h.shell.getDiagnostics().cache.mosaics, 1);
  h.primitives().forEach((p) => assert.equal(p.destroyed, false));
  assert.equal(h.primitives().length, 1, 'never rebuilt');
  h.shell.clear();
});

test('image size follows the product maximum and halves for small texture limits', async () => {
  for (const [product, limit, size, query] of [
    ['radar', 0, [4096, 2048], null],
    ['clouds-regional', 16_384, [4096, 2048], null],
    ['radar', 2048, [2048, 1024], '2048x1024'],
    ['lightning', 0, [4096, 2048], null],
    ['lightning', 4096, [4096, 2048], null],
    ['clouds', 0, [2048, 1024], null],
    ['clouds', 1024, [1024, 512], '1024x512'],
  ]) {
    const h = harness({
      product,
      cesium: createShellCesium({ maximumTextureSize: limit }),
      decodeImage: async () => ({
        width: size[0],
        height: size[1],
        close() {},
      }),
    });
    assert.deepEqual(h.shell.getDiagnostics().imageSize, {
      width: size[0],
      height: size[1],
    });
    const pending = h.shell.setFrame(snapshot(product), times[0]);
    await flush();
    h.render();
    assert.equal(await pending, true);
    const url = new URL(h.fetches[0].url, 'https://example.test');
    assert.equal(url.pathname, '/api/weather/image');
    assert.equal(url.searchParams.get('product'), product);
    assert.equal(url.searchParams.get('size'), query);
    h.shell.clear();
  }
});

test('a host without imagery hides the shell, keeps the frame and refuses work', async () => {
  const h = harness();
  assert.equal(await show(h, times[0]), true);
  const [primitive] = h.primitives();
  h.setHost({ collection: null, kind: 'none' });
  assert.equal(h.shell.rehome(), true);
  assert.equal(primitive.show, false);
  assert.equal(h.shell.getDiagnostics().time, times[0]);
  assert.equal(h.shell.getDiagnostics().error, NO_IMAGERY_HOST);
  assert.equal(await h.shell.setFrame(snapshot(), times[1]), false);
  assert.equal(await h.shell.prefetch(snapshot(), times[1]), false);
  h.setHost({ collection: null, kind: 'tileset' });
  h.shell.rehome();
  assert.equal(primitive.show, true);
  assert.equal(h.shell.getDiagnostics().error, null);
  h.shell.clear();
});

test('an unowned restage is joined by the next request for the same frame', async () => {
  const h = harness();
  const restage = h.shell.setFrame(snapshot(), times[0]);
  const controller = new AbortController();
  const joined = h.shell.setFrame(snapshot(), times[0], {
    signal: controller.signal,
  });
  await flush();
  assert.equal(h.fetches.length, 1, 'one acquisition');
  const other = h.shell.setFrame(snapshot(), times[0], {
    signal: new AbortController().signal,
  });
  assert.equal(await restage, false, 'an owned stage is not joined');
  assert.equal(await joined, false);
  await flush();
  h.render();
  assert.equal(await other, true);
  const cancelled = h.shell.setFrame(snapshot(), times[1]);
  const abort = new AbortController();
  const owner = h.shell.setFrame(snapshot(), times[1], {
    signal: abort.signal,
  });
  abort.abort();
  assert.equal(await cancelled, false);
  assert.equal(await owner, false);
  assert.equal(h.shell.getDiagnostics().time, times[0]);
  h.shell.clear();
});

const footprint = (west, south, east, north) => ({ west, south, east, north });
const box = (west, south, east, north) => ({ west, south, east, north });

test('detail windows are sized from the footprint, snapped to 0.5° and clamped inside the product', () => {
  // max(2 × the longitude span, 6°) wide, half as tall.
  assert.deepEqual(
    detailWindow(footprint(-100, 35, -98, 36), bounds),
    box(-102, 34, -96, 37),
  );
  assert.deepEqual(
    detailWindow(footprint(-100, 30, -95, 40), bounds),
    box(-102.5, 32.5, -92.5, 37.5),
  );
  assert.deepEqual(
    detailWindow(footprint(-100, 35, -95.8, 36), bounds),
    box(-102.5, 33.5, -93.5, 38),
    'whole-degree widths keep the half height on the grid',
  );
  assert.deepEqual(
    detailWindow(footprint(-98.3, 34.6, -96.3, 35.6), bounds),
    box(-100.5, 33.5, -94.5, 36.5),
  );
  assert.deepEqual(
    detailWindow(footprint(-131, 20, -129, 21), bounds),
    box(-130, 20, -124, 23),
  );
  assert.deepEqual(
    detailWindow(footprint(-61, 54, -59, 56), bounds),
    box(-66, 52, -60, 55),
  );
  const uneven = { west: -129.99, south: 20.01, east: -60.2, north: 54.9 };
  assert.deepEqual(
    detailWindow(footprint(-131, 20, -129, 21), uneven),
    box(-129.5, 20.5, -123.5, 23.5),
    'clamped to the grid inside uneven bounds',
  );
  // Enabled only while narrower than half the product extent (70° here).
  assert.deepEqual(
    detailWindow(footprint(-110, 30, -93, 40), bounds),
    box(-118.5, 26.5, -84.5, 43.5),
  );
  assert.equal(detailWindow(footprint(-110, 30, -92.5, 40), bounds), null);
  assert.equal(detailWindow(footprint(-180, -90, 180, 90), bounds), null);
  assert.equal(
    detailWindow(footprint(10, 45, 12, 46), bounds),
    null,
    'a view away from the product',
  );
  assert.equal(detailWindow(null, bounds), null);
  assert.equal(
    detailWindow(footprint(-100, 35, -98, 36), {
      west: -130,
      south: 30,
      east: -60,
      north: 32,
    }),
    null,
    'a window taller than the product',
  );
  const world = { west: -180, south: -60, east: 180, north: 60 };
  assert.deepEqual(
    detailWindow(footprint(170, 0, -170, 10), world),
    box(140, -5, 180, 15),
    'a footprint across the antimeridian',
  );
  for (const [west, south, east, north] of [
    [-100, 35, -98, 36],
    [-129.7, 20.2, -121.1, 24.4],
    [-75.3, 41.1, -61.2, 54.8],
    [-97.77, 30.03, -96.41, 30.9],
  ]) {
    const next = detailWindow(footprint(west, south, east, north), bounds);
    assert.equal(next.east - next.west, 2 * (next.north - next.south));
    assert.ok(Object.values(next).every((edge) => Number.isInteger(edge * 2)));
    assert.ok(
      next.west >= bounds.west &&
        next.east <= bounds.east &&
        next.south >= bounds.south &&
        next.north <= bounds.north,
    );
  }
});

test('detail windows hold while the view stays in their inner half and the span within 50 %', () => {
  const first = detailWindow(footprint(-100, 35, -98, 36), bounds);
  assert.equal(
    detailWindow(footprint(-98.6, 35.5, -96.6, 36.5), bounds, first),
    first,
    'panning inside the inner half costs nothing',
  );
  assert.deepEqual(
    detailWindow(footprint(-98.4, 35, -96.4, 36), bounds, first),
    box(-100.5, 34, -94.5, 37),
  );
  assert.deepEqual(
    detailWindow(footprint(-100, 36, -98, 37), bounds, first),
    box(-102, 35, -96, 38),
  );
  const wide = detailWindow(footprint(-100, 30, -95, 40), bounds);
  assert.equal(detailWindow(footprint(-101, 30, -94, 40), bounds, wide), wide);
  assert.equal(detailWindow(footprint(-99, 30, -96, 40), bounds, wide), wide);
  const out = detailWindow(footprint(-101.5, 30, -93.5, 40), bounds, wide);
  assert.deepEqual(out, box(-105.5, 31, -89.5, 39), 'zoomed out');
  assert.deepEqual(
    detailWindow(footprint(-99.25, 34.5, -95.75, 35.5), bounds, out),
    box(-101, 33.5, -94, 37),
    'zoomed in',
  );
  assert.equal(
    detailWindow(footprint(-106, 30, -88, 40), bounds, out),
    null,
    'zooming past half the product disables the window',
  );
  const edge = detailWindow(footprint(-131, 20, -129, 21), bounds);
  assert.equal(
    detailWindow(footprint(-131.2, 20, -129.2, 21), bounds, edge),
    edge,
    'a clamped window that would not move is kept',
  );
});

function camera(west, south, east, north) {
  const startListeners = new Set();
  const listeners = new Set();
  let rectangle = Cesium.Rectangle.fromDegrees(west, south, east, north);
  return {
    moveStart: {
      addEventListener(listener) {
        startListeners.add(listener);
        return () => startListeners.delete(listener);
      },
      get size() {
        return startListeners.size;
      },
    },
    moveEnd: {
      addEventListener(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      get size() {
        return listeners.size;
      },
    },
    computeViewRectangle: () => rectangle,
    startMove() {
      for (const listener of [...startListeners]) listener();
    },
    look(...edges) {
      rectangle = Cesium.Rectangle.fromDegrees(...edges);
      for (const listener of [...listeners]) listener();
    },
  };
}
// A window in degrees, in the full-extent image's texture coordinates.
const windowFor = (w) => ({
  x: (w.west - bounds.west) / (bounds.east - bounds.west),
  y: (w.south - bounds.south) / (bounds.north - bounds.south),
  z: (w.east - bounds.west) / (bounds.east - bounds.west),
  w: (w.north - bounds.south) / (bounds.north - bounds.south),
});
const query = (url) => new URL(url, 'https://example.test').searchParams;

test('a detail window follows the view after the full-extent frame, on the same surface', async () => {
  const view = camera(-100, 35, -98, 36);
  const h = harness({ camera: view });
  const pending = h.shell.setFrame(snapshot(), times[0]);
  await flush();
  assert.equal(h.fetches.length, 1, 'the full-extent image comes first');
  h.render();
  assert.equal(await pending, true);
  assert.equal(view.moveEnd.size, 1);
  await flush();
  assert.equal(h.fetches.length, 2);
  assert.equal(query(h.fetches[1].url).get('bbox'), '-102,34,-96,37');
  assert.equal(query(h.fetches[1].url).get('time'), times[0]);
  assert.equal(query(h.fetches[1].url).get('size'), null);
  const [shell] = h.primitives();
  assert.equal(h.primitives().length, 1, 'no second surface');
  const { uniforms } = shell.appearance.material;
  assert.equal(uniforms.detail.source, h.decoded[1]);
  assert.deepEqual(windowOf(shell), NONE, 'the full-extent image covers');
  assert.deepEqual(h.shell.getDiagnostics().shell.detail, {
    bbox: [-102, 34, -96, 37],
    size: { width: 4096, height: 2048 },
    ready: false,
    enabled: true,
  });
  h.render();
  assert.deepEqual(windowOf(shell), windowFor(box(-102, 34, -96, 37)));
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, true);
  assert.equal(h.shell.getDiagnostics().imageryCount, 1);
  assert.equal(h.scene.postRender.size, 0);

  view.look(-99.5, 35.2, -97.5, 36.2);
  await flush();
  assert.equal(
    h.fetches.length,
    2,
    'panning inside the window fetches nothing',
  );

  view.look(-90, 40, -88, 41);
  assert.equal(
    uniforms.detail,
    Cesium.Material.DefaultImageId,
    'a moved window clears at once',
  );
  assert.deepEqual(windowOf(shell), NONE);
  assert.deepEqual(h.shell.getDiagnostics().shell.detail, {
    bbox: [-92, 39, -86, 42],
    size: { width: 4096, height: 2048 },
    ready: false,
    enabled: true,
  });
  await flush();
  assert.equal(query(h.fetches[2].url).get('bbox'), '-92,39,-86,42');
  assert.equal(uniforms.detail.source, h.decoded[2]);
  assert.deepEqual(windowOf(shell), NONE, 'until the new image has drawn');
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, false);
  h.render();
  assert.deepEqual(windowOf(shell), windowFor(box(-92, 39, -86, 42)));
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, true);

  view.look(-120, 25, -100, 50);
  assert.equal(
    uniforms.detail,
    Cesium.Material.DefaultImageId,
    'a wide view needs no window',
  );
  assert.deepEqual(windowOf(shell), NONE);
  assert.deepEqual(h.shell.getDiagnostics().shell.detail, {
    bbox: null,
    size: { width: 4096, height: 2048 },
    ready: false,
    enabled: false,
  });
  await flush();
  assert.equal(h.fetches.length, 3);
  assert.deepEqual(h.primitives(), [shell]);
  assert.equal(h.shell.getDiagnostics().imageryCount, 1);
  h.shell.clear();
  assert.equal(view.moveEnd.size, 0);
});

test('a new extent restages the surface and the detail follows onto it', async () => {
  const h = harness({ camera: camera(-100, 35, -98, 36) });
  assert.equal(await show(h, times[0]), true);
  await flush();
  h.render();
  const [first] = h.primitives();
  const detail = first.appearance.material.uniforms.detail;
  const wider = { ...bounds, west: -140 };
  const pending = h.shell.setFrame(
    snapshot('radar', { bounds: wider }),
    times[0],
  );
  await flush();
  const [, second] = h.primitives();
  assert.equal(
    second.appearance.material.uniforms.detail,
    Cesium.Material.DefaultImageId,
  );
  assert.equal(h.shell.getDiagnostics().imageryCount, 2, 'staged, no detail');
  h.render();
  assert.equal(await pending, true);
  assert.deepEqual(h.primitives(), [second]);
  assert.equal(first.destroyed, true);
  assert.equal(second.appearance.material.uniforms.detail, detail);
  assert.deepEqual(windowOf(second), NONE, 'a new mesh uploads it first');
  h.render();
  const x = (edge) => (edge - wider.west) / (wider.east - wider.west);
  assert.deepEqual(windowOf(second), {
    x: x(-102),
    y: windowFor(box(-102, 34, -96, 37)).y,
    z: x(-96),
    w: windowFor(box(-102, 34, -96, 37)).w,
  });
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, true);
  h.shell.clear();
});

test('a new frame swaps the full-extent image first and keeps the detail until its own image decodes', async () => {
  const view = camera(-100, 35, -98, 36);
  const urls = [];
  let gate = null;
  let offline = false;
  const h = harness({
    camera: view,
    fetchImpl: async (url) => {
      urls.push(url);
      if (offline && url.includes('bbox=')) throw new Error('offline');
      return response();
    },
    decodeImage: async () => {
      if (gate && urls.at(-1).includes('bbox=')) await gate.promise;
      return { width: 4096, height: 2048, close() {} };
    },
  });
  assert.equal(await show(h, times[0]), true);
  await flush();
  h.render();
  const [shell] = h.primitives();
  const { uniforms } = shell.appearance.material;
  const previous = { image: uniforms.image, detail: uniforms.detail };
  const applied = uniforms.window;
  gate = deferred();
  assert.equal(await h.shell.setFrame(snapshot(), times[1]), true);
  await flush();
  assert.notEqual(uniforms.image, previous.image);
  assert.equal(h.shell.getDiagnostics().time, times[1]);
  assert.equal(query(urls.at(-1)).get('time'), times[1]);
  assert.equal(query(urls.at(-1)).get('bbox'), '-102,34,-96,37');
  assert.equal(uniforms.detail, previous.detail, 'the previous detail stays');
  assert.equal(uniforms.window, applied);
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, false);
  gate.resolve();
  await flush();
  assert.notEqual(uniforms.detail, previous.detail);
  assert.equal(
    uniforms.window,
    applied,
    'the same window swaps only the image',
  );
  h.render();
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, true);

  gate = null;
  offline = true;
  assert.equal(await h.shell.setFrame(snapshot(), times[2]), true);
  await flush();
  assert.equal(
    uniforms.detail,
    Cesium.Material.DefaultImageId,
    'a failed detail leaves no older one over the frame',
  );
  assert.deepEqual(windowOf(shell), NONE);
  assert.equal(h.shell.getDiagnostics().time, times[2]);
  assert.equal(h.shell.getDiagnostics().error, null);
  h.shell.clear();
});

test('an older detail stays over at most one newer frame; a warmed detail follows every frame', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const all = Array.from({ length: 5 }, (_, i) =>
    new Date(Date.parse(times[0]) + i * 300_000).toISOString(),
  );
  const playback = snapshot('radar', { times: all, latest: all.at(-1) });
  const rect = windowFor(box(-102, 34, -96, 37));
  const advance = async (h, time) => {
    const pending = h.shell.setFrame(playback, time);
    await flush();
    h.render();
    assert.equal(await pending, true);
    await flush();
  };

  const requests = [];
  let slow = false;
  const h = harness({
    camera: camera(-100, 35, -98, 36),
    fetchImpl: async (url, init) => {
      requests.push({ url, signal: init.signal });
      return response();
    },
    decodeImage: async () =>
      slow && requests.at(-1).url.includes('bbox=')
        ? new Promise(() => {})
        : { width: 4096, height: 2048, close() {} },
  });
  await advance(h, all[0]);
  h.render();
  const [shell] = h.primitives();
  const { uniforms } = shell.appearance.material;
  const first = uniforms.detail;
  assert.deepEqual(windowOf(shell), rect);
  slow = true;
  await advance(h, all[1]);
  assert.equal(uniforms.detail, first, 'over one newer frame');
  assert.deepEqual(windowOf(shell), rect);
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, false);
  await advance(h, all[2]);
  assert.equal(
    uniforms.detail,
    Cesium.Material.DefaultImageId,
    'cleared at the second',
  );
  assert.deepEqual(windowOf(shell), NONE);
  for (const time of all.slice(3)) {
    await advance(h, time);
    assert.equal(uniforms.detail, Cesium.Material.DefaultImageId);
    assert.deepEqual(windowOf(shell), NONE);
  }
  const details = requests.filter(({ url }) => url.includes('bbox='));
  assert.deepEqual(
    details.map(({ url }) => query(url).get('time')),
    all,
  );
  assert.ok(
    details.slice(1, -1).every(({ signal }) => signal.aborted),
    'each newer frame replaces the pending detail',
  );
  assert.equal(details.at(-1).signal.aborted, false);
  h.shell.clear();

  const warm = harness({ camera: camera(-100, 35, -98, 36) });
  await advance(warm, all[0]);
  warm.render();
  const [surface] = warm.primitives();
  const material = surface.appearance.material;
  const applied = material.uniforms.window;
  assert.deepEqual(windowOf(surface), rect);
  for (const time of all.slice(1)) {
    assert.equal(await warm.shell.prefetch(playback, time), true);
    const fetches = warm.fetches.length;
    const previous = material.uniforms.detail;
    await advance(warm, time);
    assert.equal(warm.fetches.length, fetches, 'both images from the cache');
    assert.notEqual(material.uniforms.detail, previous, time);
    assert.equal(material.uniforms.window, applied, 'the window never empties');
    assert.equal(warm.shell.getDiagnostics().shell.detail.ready, true);
  }
  warm.shell.clear();
});

test('hiding, a host without imagery and clear hide or release the detail with its surface', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = camera(-100, 35, -98, 36);
  const h = harness({ camera: view });
  assert.equal(await show(h, times[0]), true);
  await flush();
  h.render();
  const [shell] = h.primitives();
  const rect = windowFor(box(-102, 34, -96, 37));
  h.shell.setHidden(true);
  assert.equal(shell.show, false);
  assert.deepEqual(windowOf(shell), rect, 'the detail hides with its surface');
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, false);
  h.shell.setHidden(false);
  assert.equal(shell.show, true);
  assert.deepEqual(windowOf(shell), rect);
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, true);
  h.shell.setAlpha(0.4);
  assert.equal(shell.appearance.material.uniforms.alpha, 0.4);
  h.setHost({ collection: null, kind: 'none' });
  h.shell.rehome();
  assert.equal(shell.show, false);
  view.look(-90, 40, -88, 41);
  await flush();
  assert.equal(h.fetches.length, 2, 'no window work without a host');
  assert.deepEqual(windowOf(shell), NONE, 'the moved window is dropped');
  h.setHost({ collection: null, kind: 'tileset' });
  h.shell.rehome();
  await flush();
  assert.equal(query(h.fetches[2].url).get('bbox'), '-92,39,-86,42');
  h.render();
  assert.deepEqual(windowOf(shell), windowFor(box(-92, 39, -86, 42)));
  assert.deepEqual(h.primitives(), [shell]);

  // Frames shown while hidden leave no older detail to reappear.
  h.shell.setHidden(true);
  for (const time of [times[1], times[2]])
    assert.equal(await h.shell.setFrame(snapshot(), time), true);
  h.shell.setHidden(false);
  assert.equal(
    shell.appearance.material.uniforms.detail,
    Cesium.Material.DefaultImageId,
  );
  await flush();
  assert.equal(query(h.fetches.at(-1).url).get('time'), times[2]);
  h.render();
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, true);

  h.shell.clear();
  assert.equal(shell.destroyed, true);
  assert.equal(shell.appearance.material.destroyed, true);
  assert.equal(view.moveEnd.size, 0);
  assert.equal(h.scene.postRender.size, 0);
  assert.deepEqual(h.shell.getDiagnostics().cache, {
    mosaics: 0,
    bytes: 0,
    prefetching: false,
  });

  // A detail image still decoding is abandoned, never installed.
  const gate = deferred();
  const requests = [];
  const late = harness({
    camera: camera(-100, 35, -98, 36),
    fetchImpl: async (url, init) => {
      requests.push({ url, signal: init.signal });
      return response();
    },
    decodeImage: async () => {
      if (requests.at(-1).url.includes('bbox=')) await gate.promise;
      return { width: 4096, height: 2048, close() {} };
    },
  });
  assert.equal(await show(late, times[0]), true);
  await flush();
  assert.equal(requests.length, 2);
  late.shell.clear();
  assert.equal(requests[1].signal.aborted, true);
  gate.resolve();
  await flush();
  assert.equal(late.primitives().length, 0);
  assert.equal(late.shell.getDiagnostics().cache.mosaics, 0);
  t.mock.timers.tick(30_000);
  assert.equal(h.primitives().length, 0);
});

test('full-extent and detail images share one byte budget; prefetch warms both', async () => {
  const view = camera(-100, 35, -98, 36);
  const h = harness({ camera: view });
  const MiB = 1024 * 1024;
  assert.equal(await show(h, times[0]), true);
  await flush();
  h.render();
  assert.deepEqual(h.shell.getDiagnostics().cache, {
    mosaics: 2,
    bytes: 64 * MiB,
    prefetching: false,
  });
  assert.equal(await h.shell.prefetch(snapshot(), times[1]), true);
  assert.deepEqual(
    h.fetches
      .slice(2)
      .map(({ url }) => [query(url).get('time'), query(url).get('bbox')]),
    [
      [times[1], null],
      [times[1], '-102,34,-96,37'],
    ],
  );
  assert.equal(
    h.shell.getDiagnostics().cache.bytes,
    128 * MiB,
    'the shown pair and the warmed pair stay',
  );
  assert.equal(
    await h.shell.prefetch(snapshot(), times[1]),
    false,
    'completed work is not repeated',
  );
  assert.equal(await show(h, times[1]), true);
  await flush();
  h.render();
  assert.equal(h.fetches.length, 4, 'both images came from the cache');
  assert.equal(h.shell.getDiagnostics().mosaic.cached, true);
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, true);
  assert.deepEqual(h.shell.getDiagnostics().cache, {
    mosaics: 4,
    bytes: 128 * MiB,
    prefetching: false,
  });
  // After a prefetch the cache holds the shown pair and the warmed pair only.
  assert.equal(await h.shell.prefetch(snapshot(), times[2]), true);
  assert.equal(h.fetches.length, 6);
  assert.deepEqual(h.shell.getDiagnostics().cache, {
    mosaics: 4,
    bytes: 128 * MiB,
    prefetching: false,
  });
  for (const time of [times[2], times[1]]) {
    assert.equal(await show(h, time), true);
    await flush();
    h.render();
    assert.equal(h.fetches.length, 6, `${time} full-extent and detail cached`);
    assert.equal(h.shell.getDiagnostics().shell.detail.ready, true);
  }
  assert.equal(await show(h, times[0]), true);
  await flush();
  assert.equal(h.fetches.length, 8, 'nothing older survived the prefetch');
  assert.equal(h.shell.getDiagnostics().cache.bytes, 128 * MiB);
  h.shell.clear();

  const wide = harness({ camera: camera(-120, 25, -100, 50) });
  assert.equal(await show(wide, times[0]), true);
  assert.equal(await wide.shell.prefetch(snapshot(), times[1]), true);
  assert.equal(wide.fetches.length, 2, 'no window, no detail prefetch');
  assert.ok(wide.fetches.every(({ url }) => !url.includes('bbox=')));
  wide.shell.clear();
});

test('a warmed infrared frame and its detail fit any filter strength', async () => {
  const h = harness({
    product: 'clouds-regional',
    camera: camera(-100, 35, -98, 36),
  });
  assert.equal(await show(h, times[0], { infrared: 100 }), true);
  await flush();
  h.render();
  assert.equal(h.fetches.length, 2);
  assert.equal(
    await h.shell.prefetch(snapshot('clouds-regional'), times[1]),
    true,
  );
  assert.equal(h.fetches.length, 4);
  assert.equal(h.decoded.length, 4);
  assert.equal(await show(h, times[1], { infrared: 40 }), true);
  await flush();
  h.render();
  assert.equal(h.fetches.length, 4, 'neither image is fetched again');
  assert.equal(h.decoded.length, 4, 'nor decoded again');
  assert.equal(h.shell.getDiagnostics().mosaic.cached, true);
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, true);
  assert.equal(h.material().uniforms.cloudKey, 0.4);
  h.shell.clear();
});

test('global infrared keeps one full-extent image; detail images halve for small texture limits', async () => {
  const view = camera(-100, 35, -98, 36);
  const clouds = harness({ product: 'clouds', camera: view });
  assert.equal(await show(clouds, times[0]), true);
  await flush();
  assert.equal(view.moveEnd.size, 0);
  assert.equal(clouds.fetches.length, 1);
  assert.equal(clouds.shell.getDiagnostics().shell.detail.enabled, false);
  assert.equal(await clouds.shell.prefetch(snapshot('clouds'), times[1]), true);
  assert.ok(clouds.fetches.every(({ url }) => !url.includes('bbox=')));
  clouds.shell.clear();

  const small = harness({
    camera: camera(-100, 35, -98, 36),
    cesium: createShellCesium({ maximumTextureSize: 2048 }),
    decodeImage: async () => ({ width: 2048, height: 1024, close() {} }),
  });
  assert.equal(await show(small, times[0]), true);
  await flush();
  small.render();
  assert.equal(query(small.fetches[1].url).get('size'), '2048x1024');
  assert.equal(query(small.fetches[1].url).get('bbox'), '-102,34,-96,37');
  assert.deepEqual(small.shell.getDiagnostics().shell.detail, {
    bbox: [-102, 34, -96, 37],
    size: { width: 2048, height: 1024 },
    ready: true,
    enabled: true,
  });
  small.shell.clear();
});

test('a frame source supplies the full-extent and detail images, the detail through its bbox', async () => {
  const view = camera(-100, 35, -98, 36);
  const requests = [];
  const supplied = [];
  const h = harness({
    camera: view,
    fetchImpl: () => assert.fail('supplied images are not fetched'),
    decodeImage: () => assert.fail('supplied images are not decoded'),
    frameSource: {
      getImage: async (request) => {
        requests.push(request);
        const image = {
          ...request.size,
          closed: 0,
          close() {
            this.closed++;
          },
        };
        supplied.push(image);
        return image;
      },
    },
  });
  const pending = h.shell.setFrame(snapshot(), times[0]);
  await flush();
  h.render();
  assert.equal(await pending, true);
  await flush();
  assert.deepEqual(
    requests.map(({ product, time, size, bbox }) => ({
      product,
      time,
      size,
      bbox,
    })),
    [
      {
        product: 'radar',
        time: times[0],
        size: { width: 4096, height: 2048 },
        bbox: null,
      },
      {
        product: 'radar',
        time: times[0],
        size: { width: 4096, height: 2048 },
        bbox: box(-102, 34, -96, 37),
      },
    ],
  );
  assert.ok(supplied.every(({ closed }) => closed === 1));
  const [shell] = h.primitives();
  const { uniforms } = shell.appearance.material;
  assert.equal(uniforms.image.source, supplied[0]);
  assert.equal(uniforms.detail.source, supplied[1]);
  h.render();
  assert.deepEqual(windowOf(shell), windowFor(box(-102, 34, -96, 37)));
  h.shell.clear();
});

test('cancelling a supplied frame aborts the frame source request', async () => {
  const gate = deferred();
  let signal;
  const h = harness({
    frameSource: {
      getImage: (request) => {
        signal = request.signal;
        return gate.promise;
      },
    },
  });
  const abort = new AbortController();
  const pending = h.shell.setFrame(snapshot(), times[0], {
    signal: abort.signal,
  });
  await flush();
  abort.abort();
  assert.equal(signal.aborted, true);
  assert.equal(await pending, false);
  const late = {
    width: 4096,
    height: 2048,
    closed: 0,
    close() {
      this.closed++;
    },
  };
  gate.resolve(late);
  await flush();
  assert.equal(
    late.closed,
    1,
    'a frame arriving after cancellation is released',
  );
  assert.equal(h.primitives().length, 0);
  h.shell.clear();
});

test('isConstrainedWeatherDevice matches Core mobile/touch and low-memory signals while keeping desktop unconstrained', () => {
  const emptyEnv = {
    document: { body: { classList: { contains: () => false } } },
    matchMedia: () => ({ matches: false }),
    navigator: { deviceMemory: 8 },
  };
  assert.equal(isConstrainedWeatherDevice(null, emptyEnv), false);

  assert.equal(
    isConstrainedWeatherDevice(null, {
      ...emptyEnv,
      document: {
        body: { classList: { contains: (name) => name === 'mobile-shell' } },
      },
    }),
    true,
    'mobile-shell body class is constrained',
  );

  assert.equal(
    isConstrainedWeatherDevice(null, {
      ...emptyEnv,
      matchMedia: (q) => ({
        matches: q === '(pointer: coarse) and (hover: none)',
      }),
    }),
    true,
    'coarse non-hover pointer is constrained',
  );

  assert.equal(
    isConstrainedWeatherDevice(null, {
      ...emptyEnv,
      matchMedia: (q) => ({ matches: q === '(pointer: coarse)' }),
    }),
    true,
    'touch-only pointer without any fine pointer is constrained',
  );

  assert.equal(
    isConstrainedWeatherDevice(null, {
      ...emptyEnv,
      matchMedia: (q) => ({
        matches: q === '(pointer: coarse)' || q === '(any-pointer: fine)',
      }),
    }),
    false,
    'hybrid touchscreen with fine pointer stays desktop',
  );

  assert.equal(
    isConstrainedWeatherDevice(null, {
      ...emptyEnv,
      navigator: { deviceMemory: 4 },
    }),
    true,
    'deviceMemory <= 4 GiB is constrained',
  );

  const touchViewer = {};
  const unbindTouch = bindRenderer(touchViewer, {
    quality: {
      probe: () => ({ browser: { touchOnly: true, deviceMemory: undefined } }),
    },
  });
  assert.equal(
    isConstrainedWeatherDevice(touchViewer, emptyEnv),
    true,
    'renderer quality probe touchOnly marks iOS/touch devices constrained even without deviceMemory',
  );
  unbindTouch();

  const lowMemViewer = {};
  const unbindLowMem = bindRenderer(lowMemViewer, {
    quality: {
      probe: () => ({ browser: { touchOnly: false, deviceMemory: 4 } }),
    },
  });
  assert.equal(isConstrainedWeatherDevice(lowMemViewer, emptyEnv), true);
  unbindLowMem();
});

test('constrained profile caps radar and lightning shells to 2048x1024 and 32 MiB per product while desktop stays 4096x2048', async () => {
  const MiB = 1024 * 1024;
  assert.equal(WEATHER_SHELL_CACHE_BYTES, 128 * MiB);
  assert.equal(WEATHER_SHELL_CONSTRAINED_CACHE_BYTES, 32 * MiB);
  assert.equal(WEATHER_SHELL_CONSTRAINED_MAX_TEXTURE_SIZE, 2048);

  const all = Array.from({ length: 5 }, (_, i) =>
    new Date(Date.parse(times[0]) + i * 300_000).toISOString(),
  );
  const makeConstrained = (product) =>
    harness({
      product,
      constrained: true,
      camera: camera(-100, 35, -98, 36),
      cesium: createShellCesium({ maximumTextureSize: 16_384 }),
      decodeImage: async () => ({ width: 2048, height: 1024, close() {} }),
    });

  const radar = makeConstrained('radar');
  const lightning = makeConstrained('lightning');

  for (const h of [radar, lightning]) {
    const snap = snapshot(h.shell.product, { times: all, latest: all.at(-1) });
    assert.deepEqual(h.shell.getDiagnostics().imageSize, {
      width: 2048,
      height: 1024,
    });
    const pending = h.shell.setFrame(snap, all[0]);
    await flush();
    h.render();
    assert.equal(await pending, true);
    await flush();
    h.render();

    assert.equal(query(h.fetches[0].url).get('size'), '2048x1024');
    assert.equal(query(h.fetches[1].url).get('size'), '2048x1024');
    assert.equal(query(h.fetches[1].url).get('bbox'), '-102,34,-96,37');
    assert.deepEqual(h.shell.getDiagnostics().shell.detail.size, {
      width: 2048,
      height: 1024,
    });
    assert.equal(h.shell.getDiagnostics().cache.bytes, 16 * MiB);

    // Constrained prefetch warms only the full-extent frame, deferring detail.
    const beforePrefetch = h.fetches.length;
    assert.equal(await h.shell.prefetch(snap, all[1]), true);
    const prefetched = h.fetches.slice(beforePrefetch);
    assert.equal(prefetched.length, 1, 'detail preload is deferred');
    assert.equal(query(prefetched[0].url).get('bbox'), null);
    assert.equal(query(prefetched[0].url).get('size'), '2048x1024');
    assert.equal(h.shell.getDiagnostics().cache.bytes, 24 * MiB);

    // Stepping through additional frames keeps each shell at or below 32 MiB.
    for (const time of all.slice(1)) {
      const step = h.shell.setFrame(snap, time);
      await flush();
      h.render();
      assert.equal(await step, true);
      await flush();
      h.render();
      assert.ok(
        h.shell.getDiagnostics().cache.bytes <=
          WEATHER_SHELL_CONSTRAINED_CACHE_BYTES,
        `${h.shell.product} cache stays within 32 MiB at ${time}`,
      );
    }
  }

  assert.ok(
    radar.shell.getDiagnostics().cache.bytes +
      lightning.shell.getDiagnostics().cache.bytes <=
      64 * MiB,
    'combined radar + lightning cache stays within 64 MiB on constrained devices',
  );
  radar.shell.clear();
  lightning.shell.clear();

  // Smaller hardware maxTextureSize still wins over the 2048 constrained cap.
  const tiny = harness({
    product: 'radar',
    constrained: true,
    cesium: createShellCesium({ maximumTextureSize: 1024 }),
    decodeImage: async () => ({ width: 1024, height: 512, close() {} }),
  });
  assert.deepEqual(tiny.shell.getDiagnostics().imageSize, {
    width: 1024,
    height: 512,
  });
  const tinyPending = tiny.shell.setFrame(snapshot('radar'), times[0]);
  await flush();
  tiny.render();
  assert.equal(await tinyPending, true);
  assert.equal(query(tiny.fetches[0].url).get('size'), '1024x512');
  tiny.shell.clear();

  // Desktop stays completely unchanged: 4096x2048, proxy default size, dual prefetch.
  const desktop = harness({
    product: 'radar',
    constrained: false,
    camera: camera(-100, 35, -98, 36),
    cesium: createShellCesium({ maximumTextureSize: 16_384 }),
  });
  assert.deepEqual(desktop.shell.getDiagnostics().imageSize, {
    width: 4096,
    height: 2048,
  });
  assert.equal(await show(desktop, times[0]), true);
  await flush();
  desktop.render();
  assert.equal(query(desktop.fetches[0].url).get('size'), null);
  assert.equal(query(desktop.fetches[1].url).get('size'), null);
  assert.equal(await desktop.shell.prefetch(snapshot('radar'), times[1]), true);
  assert.equal(
    desktop.fetches.length,
    4,
    'desktop still warms coarse + detail',
  );
  assert.equal(desktop.shell.getDiagnostics().cache.bytes, 128 * MiB);
  desktop.shell.clear();
});

test('camera movement defers detail preload and refresh until moveEnd, and clear unsubscribes both listeners', async () => {
  const view = camera(-100, 35, -98, 36);
  const h = harness({ camera: view, constrained: false });
  assert.equal(await show(h, times[0]), true);
  await flush();
  h.render();
  assert.equal(view.moveStart.size, 1);
  assert.equal(view.moveEnd.size, 1);
  assert.equal(h.fetches.length, 2);

  // Moving the camera defers next-frame detail prefetch and detail refresh.
  view.startMove();
  assert.equal(await h.shell.prefetch(snapshot(), times[1]), true);
  assert.equal(h.fetches.length, 3, 'moving prefetch warms coarse image only');
  assert.equal(query(h.fetches[2].url).get('bbox'), null);

  assert.equal(await show(h, times[1]), true);
  await flush();
  assert.equal(
    h.fetches.length,
    3,
    'detail refresh waits while camera is moving',
  );
  assert.equal(h.shell.getDiagnostics().mosaic.cached, true);
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, false);

  // Settling inside the same window triggers the deferred detail fetch.
  view.look(-99.5, 35.2, -97.5, 36.2);
  await flush();
  h.render();
  assert.equal(h.fetches.length, 4);
  assert.equal(query(h.fetches[3].url).get('time'), times[1]);
  assert.equal(query(h.fetches[3].url).get('bbox'), '-102,34,-96,37');
  assert.equal(h.shell.getDiagnostics().shell.detail.ready, true);

  h.shell.clear();
  assert.equal(view.moveStart.size, 0);
  assert.equal(view.moveEnd.size, 0);
});

test('evicted, cleared, and late-aborted shell canvases release their backing stores without touching active canvases', async () => {
  const created = [];
  const trackedCanvas = () => {
    const out = canvas();
    out.closed = 0;
    out.close = () => {
      out.closed += 1;
    };
    created.push(out);
    return out;
  };
  const all = Array.from({ length: 5 }, (_, i) =>
    new Date(Date.parse(times[0]) + i * 300_000).toISOString(),
  );
  const snap = snapshot('radar', { times: all, latest: all.at(-1) });
  const h = harness({
    constrained: true,
    camera: camera(-100, 35, -98, 36),
    decodeImage: async () => ({ width: 2048, height: 1024, close() {} }),
    createCanvas: trackedCanvas,
  });

  // Load 4 frames (8 canvases: 4 coarse + 4 detail = 64 MiB produced against 32 MiB cap).
  for (const time of all.slice(0, 4)) {
    const step = h.shell.setFrame(snap, time);
    await flush();
    h.render();
    assert.equal(await step, true);
    await flush();
    h.render();
  }

  const [shell] = h.primitives();
  const activeCoarse = shell.appearance.material.uniforms.image;
  const activeDetail = shell.appearance.material.uniforms.detail;
  assert.equal(activeCoarse.width, 2048);
  assert.equal(activeCoarse.height, 1024);
  assert.equal(activeCoarse.closed, 0);
  assert.equal(activeDetail.width, 2048);
  assert.equal(activeDetail.height, 1024);
  assert.equal(activeDetail.closed, 0);

  const evicted = created.filter((c) => c.width === 0 && c.height === 0);
  assert.equal(
    evicted.length,
    4,
    'evicted canvases have backing stores zeroed to stay within 32 MiB',
  );
  assert.ok(evicted.every((c) => c.closed === 1));

  // Clearing releases all remaining active and cached canvases.
  h.shell.clear();
  assert.ok(
    created.every((c) => c.width === 0 && c.height === 0 && c.closed === 1),
    'clear releases every cached canvas backing store',
  );
  assert.equal(h.shell.getDiagnostics().cache.mosaics, 0);
  assert.equal(h.shell.getDiagnostics().cache.bytes, 0);

  // A canvas produced right as the request aborts is released, never cached.
  const abort = new AbortController();
  const lateCreated = [];
  const late = harness({
    constrained: true,
    decodeImage: async () => ({ width: 2048, height: 1024, close() {} }),
    createCanvas: () => {
      const out = canvas();
      lateCreated.push(out);
      abort.abort();
      return out;
    },
  });
  const res = await late.shell.setFrame(snap, all[0], { signal: abort.signal });
  assert.equal(res, false);
  assert.equal(lateCreated.length, 1);
  assert.equal(lateCreated[0].width, 0);
  assert.equal(lateCreated[0].height, 0);
  assert.equal(late.shell.getDiagnostics().cache.mosaics, 0);
  late.shell.clear();
});
