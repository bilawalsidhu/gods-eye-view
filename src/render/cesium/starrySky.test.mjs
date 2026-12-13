import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  MILKY_WAY_CONSTRAINED_FACE_SIZE,
  MILKY_WAY_FACE_SIZE,
  MILKY_WAY_INTENSITY,
  STARRY_SKY_CESIUM_VERSION,
  SKY_ROTATION_EPSILON_SECONDS,
  StarrySky,
  computeSkyRotation,
  icrfToFixedAxes,
  isConstrainedSkyDevice,
  isSkyRotationCurrent,
  milkyWayFaceSize,
} from './starrySky.js';
import * as neutral from '../../sky/icrf.js';

const close = (actual, expected, epsilon = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} vs ${expected}`);

test('the sky-box adapter was validated against this engine version', () => {
  assert.equal(
    Cesium.VERSION,
    STARRY_SKY_CESIUM_VERSION,
    'engine upgrades require revalidating the Scene#skyBox contract',
  );
});

test('the ICRF rotation is preferred and TEME fills in while tables load', () => {
  const time = Cesium.JulianDate.fromIso8601('2026-10-19T00:00:00Z');
  const icrf = Cesium.Matrix3.fromRotationZ(0.3);
  const teme = Cesium.Matrix3.fromRotationZ(0.2);
  const { Transforms } = Cesium;
  const original = { ...Transforms };
  try {
    Transforms.computeIcrfToFixedMatrix = (_, result) =>
      Cesium.Matrix3.clone(icrf, result);
    Transforms.computeTemeToPseudoFixedMatrix = () =>
      assert.fail('TEME not needed');
    const precise = computeSkyRotation(time, new Cesium.Matrix3());
    assert.equal(precise.precise, true);
    assert.ok(Cesium.Matrix3.equals(precise.matrix, icrf));
    Transforms.computeIcrfToFixedMatrix = () => undefined;
    Transforms.computeTemeToPseudoFixedMatrix = (_, result) =>
      Cesium.Matrix3.clone(teme, result);
    const approximate = computeSkyRotation(time, new Cesium.Matrix3());
    assert.equal(approximate.precise, false);
    assert.ok(Cesium.Matrix3.equals(approximate.matrix, teme));
  } finally {
    Object.assign(Transforms, original);
  }
});

test('the TEME fallback keeps the celestial pole on the Earth axis', () => {
  // TEME only spins about Z; ICRF differs from it by precession (~0.36° by
  // 2026), so the fallback sky is right up to a fraction of a degree.
  const time = Cesium.JulianDate.fromIso8601('2026-10-19T00:00:00Z');
  const teme = Cesium.Transforms.computeTemeToPseudoFixedMatrix(time);
  const pole = Cesium.Matrix3.multiplyByVector(
    teme,
    Cesium.Cartesian3.UNIT_Z,
    new Cesium.Cartesian3(),
  );
  assert.ok(Math.abs(pole.z - 1) < 1e-9);
});

test('the rotation is reused only within the clock epsilon', () => {
  const time = Cesium.JulianDate.fromIso8601('2026-10-19T00:00:00Z');
  const later = (seconds) =>
    Cesium.JulianDate.addSeconds(time, seconds, new Cesium.JulianDate());
  assert.equal(isSkyRotationCurrent(undefined, time), false);
  assert.equal(isSkyRotationCurrent(time, later(0.5)), true);
  assert.equal(isSkyRotationCurrent(time, later(-0.5)), true);
  assert.equal(
    isSkyRotationCurrent(time, later(SKY_ROTATION_EPSILON_SECONDS)),
    false,
  );
});

test('the sky draws nothing when hidden, outside 3D, or in a pick pass', () => {
  const sky = new StarrySky({ requestRender: () => {} });
  const frameState = (overrides) => ({
    mode: Cesium.SceneMode.SCENE3D,
    passes: { render: true },
    ...overrides,
  });
  sky._loading = true; // keep the test off the network
  sky.show = false;
  assert.equal(sky.update(frameState()), undefined);
  sky.show = true;
  assert.equal(
    sky.update(frameState({ mode: Cesium.SceneMode.SCENE2D })),
    undefined,
  );
  assert.equal(
    sky.update(frameState({ passes: { render: false, pick: true } })),
    undefined,
  );
  // Nothing has loaded yet, so even a render pass has no command.
  sky._cubeMap = { destroy() {} }; // no WebGL context in this unit test
  assert.equal(sky.update(frameState()), undefined);
  assert.equal(sky.isDestroyed(), false);
  assert.equal(sky.destroy(), undefined);
  assert.equal(sky.isDestroyed(), true);
});

const frame = () => new Promise((resolve) => setImmediate(resolve));

for (const iso of ['1970-01-01T00:00:00Z', '2060-01-01T00:00:00Z']) {
  test(`a clock outside the IAU 2006 tables (${iso}) settles on TEME instead of re-rendering every frame`, async () => {
    const time = Cesium.JulianDate.fromIso8601(iso);
    let renders = 0;
    let preloads = 0;
    const original = Cesium.Transforms.preloadIcrfFixed;
    Cesium.Transforms.preloadIcrfFixed = (interval) => {
      preloads += 1;
      return original(interval);
    };
    try {
      const sky = new StarrySky({ requestRender: () => (renders += 1) });
      for (let i = 0; i < 20; i += 1) {
        sky._updateRotation(time); // what update() does once per frame
        await frame();
      }
      assert.ok(
        renders <= 1 && preloads <= 1,
        `20 frames at a frozen clock -> ${preloads} preloads, ${renders} render requests (expected <= 1 each)`,
      );
    } finally {
      Cesium.Transforms.preloadIcrfFixed = original;
    }
  });
}

test('the Milky Way glow scales with its visibility, for styles that hide it', () => {
  const sky = new StarrySky({ requestRender: () => {} });
  close(sky._milkyWayUniforms.u_intensity(), MILKY_WAY_INTENSITY);
  sky.milkyWayVisibility = 0;
  assert.equal(sky._milkyWayUniforms.u_intensity(), 0);
  sky.destroy();
});

test('destroy releases both the background and model environment maps', () => {
  const sky = new StarrySky({ requestRender: () => {} });
  let destroyed = 0;
  sky._cubeMap = {
    destroy: () => {
      destroyed++;
    },
  };
  sky._milkyWayCubeMap = {
    destroy: () => {
      destroyed++;
    },
  };
  sky.destroy();
  assert.equal(destroyed, 2);
  assert.equal(sky._cubeMap, undefined);
  assert.equal(sky._milkyWayCubeMap, undefined);
  sky.destroy();
  assert.equal(destroyed, 2);
});

test('a render update uploads six opaque black environment faces only once', () => {
  const uploads = [];
  const gl = {
    ...Cesium.WebGLConstants,
    createTexture: () => ({}),
    activeTexture() {},
    bindTexture() {},
    texParameteri() {},
    pixelStorei() {},
    texImage2D: (...args) => uploads.push(args),
    deleteTexture() {},
  };
  const previous = Cesium.ContextLimits._maximumCubeMapSize;
  Cesium.ContextLimits._maximumCubeMapSize = 16;
  const sky = new StarrySky({ requestRender: () => {} });
  sky._loading = true;
  const state = {
    context: { _gl: gl },
    mode: Cesium.SceneMode.SCENE3D,
    passes: { render: true },
  };
  try {
    sky.update(state);
    const environment = sky._cubeMap;
    assert.ok(environment instanceof Cesium.CubeMap);
    assert.equal(uploads.length, 6);
    assert.equal(new Set(uploads.map((args) => args[0])).size, 6);
    for (const args of uploads) {
      assert.equal(args[3], 1);
      assert.equal(args[4], 1);
      assert.deepEqual([...args[8]], [0, 0, 0, 255]);
    }
    sky.update(state);
    assert.equal(sky._cubeMap, environment);
    assert.equal(uploads.length, 6);
    sky.destroy();
    assert.equal(environment.isDestroyed(), true);
  } finally {
    if (!sky.isDestroyed()) sky.destroy();
    Cesium.ContextLimits._maximumCubeMapSize = previous;
  }
});

test('the precise frame is given as its axes once its tables answer', (t) => {
  const matrix = Cesium.Matrix3.fromRowMajorArray([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  let asked = null;
  t.mock.method(Cesium.Transforms, 'computeIcrfToFixedMatrix', (time, out) => {
    asked = time;
    return Cesium.Matrix3.clone(matrix, out);
  });
  const ms = Date.UTC(2026, 10, 7);
  assert.deepEqual(icrfToFixedAxes(ms), {
    x: { x: 1, y: 4, z: 7 },
    y: { x: 2, y: 5, z: 8 },
    z: { x: 3, y: 6, z: 9 },
  });
  assert.ok(
    Cesium.JulianDate.equals(asked, Cesium.JulianDate.fromDate(new Date(ms))),
  );
  Cesium.Transforms.computeIcrfToFixedMatrix.mock.mockImplementation(
    () => undefined,
  );
  assert.equal(icrfToFixedAxes(ms), null);
});

test('loading the sky provides its precise rotation to Cesium-free code', () => {
  const ms = Date.parse('2026-10-19T00:00:00Z');
  const original = Cesium.Transforms.computeIcrfToFixedMatrix;
  Cesium.Transforms.computeIcrfToFixedMatrix = (_time, result) =>
    Cesium.Matrix3.clone(Cesium.Matrix3.fromRotationZ(0.3), result);
  try {
    const axes = neutral.icrfToFixedAxes(ms);
    assert.notEqual(axes, null);
    assert.deepEqual(axes, icrfToFixedAxes(ms));
  } finally {
    Cesium.Transforms.computeIcrfToFixedMatrix = original;
  }
});

test('the neutral rotation answers null with nothing provided', () => {
  neutral.provideIcrfToFixed(null);
  try {
    assert.equal(neutral.icrfToFixedAxes(0), null);
  } finally {
    neutral.provideIcrfToFixed(icrfToFixedAxes);
  }
});

/** Runs `fn` with mocked browser pointer media queries and `navigator.deviceMemory`. */
async function inBrowser({ coarse = false, fine = true, deviceMemory }, fn) {
  const hadNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const hadMedia = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia');
  globalThis.matchMedia = (query) => ({
    matches:
      (query === '(pointer: coarse)' && coarse) ||
      (query === '(any-pointer: fine)' && fine),
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { deviceMemory },
  });
  try {
    return await fn();
  } finally {
    if (hadMedia) Object.defineProperty(globalThis, 'matchMedia', hadMedia);
    else delete globalThis.matchMedia;
    if (hadNavigator)
      Object.defineProperty(globalThis, 'navigator', hadNavigator);
    else delete globalThis.navigator;
  }
}

/** Installs a fake `document.createElement('canvas')` recording every canvas created. */
function installFakeCanvas(t) {
  const hadDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases = [];
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const draws = [];
      const ctx = {
        imageSmoothingEnabled: false,
        imageSmoothingQuality: 'low',
        drawImage(...args) {
          draws.push({
            args,
            imageSmoothingEnabled: ctx.imageSmoothingEnabled,
            imageSmoothingQuality: ctx.imageSmoothingQuality,
          });
        },
      };
      const canvas = {
        width: 0,
        height: 0,
        draws,
        getContext(kind) {
          return kind === '2d' ? ctx : null;
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  t.after(() => {
    if (hadDocument) Object.defineProperty(globalThis, 'document', hadDocument);
    else delete globalThis.document;
  });
  return canvases;
}

/** Minimal WebGL context recording cube-map uploads and mipmap calls in order. */
function createCubeMapGl(events) {
  return {
    ...Cesium.WebGLConstants,
    createTexture: () => ({}),
    activeTexture() {},
    bindTexture() {},
    texParameteri() {},
    pixelStorei() {},
    hint() {},
    texImage2D(target, level, internalFormat, format, type, source) {
      events.push({
        op: 'texImage2D',
        target,
        width: source?.width,
        height: source?.height,
        closed: source?.closed ?? false,
        source,
      });
    },
    generateMipmap(target) {
      events.push({ op: 'generateMipmap', target });
    },
    deleteTexture() {},
  };
}

test('milkyWayFaceSize picks 512 on constrained/phone devices and 1024 on desktop', () => {
  assert.equal(MILKY_WAY_FACE_SIZE, 1024);
  assert.equal(MILKY_WAY_CONSTRAINED_FACE_SIZE, 512);

  assert.equal(isConstrainedSkyDevice({}), false);
  assert.equal(milkyWayFaceSize({}), 1024);
  assert.equal(milkyWayFaceSize({ touchOnly: false, deviceMemory: 8 }), 1024);
  assert.equal(milkyWayFaceSize({ deviceMemory: undefined }), 1024);
  assert.equal(milkyWayFaceSize({ deviceMemory: NaN }), 1024);

  assert.equal(isConstrainedSkyDevice({ touchOnly: true }), true);
  assert.equal(milkyWayFaceSize({ touchOnly: true }), 512);
  assert.equal(milkyWayFaceSize({ touchOnly: true, deviceMemory: 8 }), 512);
  assert.equal(milkyWayFaceSize({ deviceMemory: 4 }), 512);
  assert.equal(milkyWayFaceSize({ deviceMemory: 2 }), 512);
});

test('StarrySky defaults faceSize to 512 on phone/low-memory browsers, 1024 on desktop, and honours overrides', async () => {
  await inBrowser(
    { coarse: true, fine: false, deviceMemory: undefined },
    () => {
      const sky = new StarrySky({ requestRender: () => {} });
      assert.equal(sky.faceSize, 512);
      sky.destroy();

      const override = new StarrySky({
        requestRender: () => {},
        faceSize: 1024,
      });
      assert.equal(override.faceSize, 1024);
      override.destroy();
    },
  );

  await inBrowser({ coarse: false, fine: true, deviceMemory: 4 }, () => {
    const sky = new StarrySky({ requestRender: () => {} });
    assert.equal(sky.faceSize, 512);
    sky.destroy();
  });

  // Tablet with trackpad / touch laptop stays at desktop resolution.
  await inBrowser({ coarse: true, fine: true, deviceMemory: 8 }, () => {
    const sky = new StarrySky({ requestRender: () => {} });
    assert.equal(sky.faceSize, 1024);
    sky.destroy();
  });

  await inBrowser({ coarse: false, fine: true, deviceMemory: 8 }, () => {
    const sky = new StarrySky({ requestRender: () => {} });
    assert.equal(sky.faceSize, 1024);
    sky.destroy();

    const forced = new StarrySky({ requestRender: () => {}, faceSize: 512 });
    assert.equal(forced.faceSize, 512);
    forced.destroy();

    // Non-power-of-two overrides round down so generateMipmap() stays valid.
    const rounded = new StarrySky({ requestRender: () => {}, faceSize: 600 });
    assert.equal(rounded.faceSize, 512);
    rounded.destroy();
  });
});

test('constrained phone sky downscales 1024 faces to 512 and zeroes temporary canvases right after WebGL upload', async (t) => {
  const canvases = installFakeCanvas(t);
  const previousMax = Cesium.ContextLimits._maximumCubeMapSize;
  Cesium.ContextLimits._maximumCubeMapSize = 2048;
  t.after(() => {
    Cesium.ContextLimits._maximumCubeMapSize = previousMax;
  });

  const fetched = [];
  t.mock.method(Cesium.Resource, 'fetchImage', async ({ url }) => {
    const img = {
      url,
      width: 1024,
      height: 1024,
      naturalWidth: 1024,
      naturalHeight: 1024,
    };
    fetched.push(img);
    return img;
  });
  t.mock.method(Cesium.VertexArray, 'fromGeometry', () => ({ destroy() {} }));
  t.mock.method(Cesium.RenderState, 'fromCache', () => ({}));

  await inBrowser(
    { coarse: true, fine: false, deviceMemory: undefined },
    async () => {
      let renders = 0;
      const sky = new StarrySky({ requestRender: () => (renders += 1) });
      assert.equal(sky.faceSize, 512);
      try {
        sky._load();
        await frame();
        await frame();

        assert.equal(fetched.length, 6);
        assert.equal(canvases.length, 6);
        assert.ok(renders >= 1);
        for (const canvas of canvases) {
          assert.equal(canvas.width, 512);
          assert.equal(canvas.height, 512);
          assert.equal(canvas.draws.length, 1);
          assert.deepEqual(canvas.draws[0].args.slice(1), [0, 0, 512, 512]);
          assert.equal(canvas.draws[0].imageSmoothingEnabled, true);
          assert.equal(canvas.draws[0].imageSmoothingQuality, 'high');
        }

        const events = [];
        let zeroedBeforeMipmap = false;
        const gl = createCubeMapGl(events);
        const baseGenerateMipmap = gl.generateMipmap;
        gl.generateMipmap = (target) => {
          zeroedBeforeMipmap = canvases.every(
            (c) => c.width === 0 && c.height === 0,
          );
          baseGenerateMipmap(target);
        };

        sky._createMilkyWayCommand({ _gl: gl });

        const uploads = events.filter((e) => e.op === 'texImage2D');
        assert.equal(uploads.length, 6);
        assert.equal(new Set(uploads.map((e) => e.target)).size, 6);
        for (const upload of uploads) {
          assert.equal(
            upload.width,
            512,
            'canvas must be 512 during texImage2D',
          );
          assert.equal(
            upload.height,
            512,
            'canvas must be 512 during texImage2D',
          );
        }
        assert.equal(sky._milkyWayCubeMap.width, 512);
        assert.equal(sky._milkyWayCubeMap.height, 512);
        assert.equal(
          zeroedBeforeMipmap,
          true,
          'temporary face canvases are zeroed immediately after upload, before mipmap generation',
        );
        assert.equal(sky._faceImages, undefined);
        for (const canvas of canvases) {
          assert.equal(canvas.width, 0);
          assert.equal(canvas.height, 0);
        }
      } finally {
        sky.destroy();
      }
    },
  );
});

test('desktop sky uploads 1024 faces directly without creating resize canvases and closes ImageBitmap sources after upload', async (t) => {
  const canvases = installFakeCanvas(t);
  const previousMax = Cesium.ContextLimits._maximumCubeMapSize;
  Cesium.ContextLimits._maximumCubeMapSize = 2048;
  t.after(() => {
    Cesium.ContextLimits._maximumCubeMapSize = previousMax;
  });

  const bitmaps = [];
  t.mock.method(Cesium.Resource, 'fetchImage', async ({ url }) => {
    const bmp = {
      url,
      width: 1024,
      height: 1024,
      closed: false,
      close() {
        bmp.closed = true;
      },
    };
    bitmaps.push(bmp);
    return bmp;
  });
  t.mock.method(Cesium.VertexArray, 'fromGeometry', () => ({ destroy() {} }));
  t.mock.method(Cesium.RenderState, 'fromCache', () => ({}));

  await inBrowser({ coarse: false, fine: true, deviceMemory: 8 }, async () => {
    const sky = new StarrySky({ requestRender: () => {} });
    assert.equal(sky.faceSize, 1024);
    try {
      sky._load();
      await frame();
      await frame();

      assert.equal(bitmaps.length, 6);
      assert.equal(
        canvases.length,
        0,
        'desktop keeps 1024 faces without resize canvases',
      );

      const events = [];
      const gl = createCubeMapGl(events);
      sky._createMilkyWayCommand({ _gl: gl });

      const uploads = events.filter((e) => e.op === 'texImage2D');
      assert.equal(uploads.length, 6);
      for (const upload of uploads) {
        assert.equal(upload.width, 1024);
        assert.equal(upload.height, 1024);
        assert.equal(
          upload.closed,
          false,
          'bitmap stays open during texImage2D',
        );
      }
      assert.equal(sky._milkyWayCubeMap.width, 1024);
      assert.equal(sky._milkyWayCubeMap.height, 1024);
      for (const bmp of bitmaps) {
        assert.equal(bmp.closed, true, 'bitmap is closed right after upload');
      }
    } finally {
      sky.destroy();
    }
  });
});

test('destroy before upload zeroes queued temporary face canvases', async (t) => {
  const canvases = installFakeCanvas(t);
  t.mock.method(Cesium.Resource, 'fetchImage', async ({ url }) => ({
    url,
    width: 1024,
    height: 1024,
  }));

  const sky = new StarrySky({ requestRender: () => {}, faceSize: 512 });
  sky._load();
  await frame();
  await frame();

  assert.equal(canvases.length, 6);
  assert.ok(canvases.every((c) => c.width === 512 && c.height === 512));

  sky.destroy();
  assert.equal(sky._faceImages, undefined);
  for (const canvas of canvases) {
    assert.equal(canvas.width, 0);
    assert.equal(canvas.height, 0);
  }
});

test('destroy or partial fetch failure mid-load zeroes already-created canvases and skips late arrivals', async (t) => {
  const canvases = installFakeCanvas(t);
  const resolvers = [];
  t.mock.method(Cesium.Resource, 'fetchImage', () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    resolvers.push({ resolve, reject });
    return promise;
  });
  t.mock.method(console, 'warn', () => {});

  // 1. Partial fetch rejection releases earlier canvases and ignores later faces.
  const failing = new StarrySky({ requestRender: () => {}, faceSize: 512 });
  failing._load();
  resolvers[0].resolve({ width: 1024, height: 1024 });
  resolvers[1].resolve({ width: 1024, height: 1024 });
  await frame();
  assert.equal(canvases.length, 2);
  resolvers[2].reject(new Error('network error'));
  await frame();
  assert.ok(
    canvases.every((c) => c.width === 0 && c.height === 0),
    'earlier canvases are zeroed on fetch failure',
  );
  for (let i = 3; i < 6; i++) {
    resolvers[i].resolve({ width: 1024, height: 1024 });
  }
  await frame();
  assert.equal(
    canvases.length,
    2,
    'late-resolving faces after failure do not allocate canvases',
  );
  failing.destroy();

  // 2. destroy() mid-load zeroes already-created canvases immediately and skips late faces.
  resolvers.length = 0;
  canvases.length = 0;
  const aborted = new StarrySky({ requestRender: () => {}, faceSize: 512 });
  aborted._load();
  resolvers[0].resolve({ width: 1024, height: 1024 });
  await frame();
  assert.equal(canvases.length, 1);
  assert.equal(canvases[0].width, 512);
  aborted.destroy();
  assert.equal(canvases[0].width, 0);
  assert.equal(canvases[0].height, 0);
  for (let i = 1; i < 6; i++) {
    resolvers[i].resolve({ width: 1024, height: 1024 });
  }
  await frame();
  assert.equal(
    canvases.length,
    1,
    'faces resolving after destroy do not allocate canvases',
  );
});
