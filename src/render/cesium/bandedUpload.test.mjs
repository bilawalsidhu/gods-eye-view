import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  UPLOAD_BAND_BYTES,
  bandRows,
  imageCubeMap,
  imageTexture,
  writeImageInBands,
} from './bandedUpload.js';

// A WebGL context that records every call; constants it does not name get
// stable stand-ins, methods it does not name do nothing.
function recordingGl() {
  const calls = [];
  const state = new Map();
  let next = 0x10000;
  const named = {
    TEXTURE_2D: 0x0de1,
    TEXTURE_CUBE_MAP: 0x8513,
    TEXTURE_CUBE_MAP_POSITIVE_X: 0x8515,
    TEXTURE_CUBE_MAP_NEGATIVE_X: 0x8516,
    TEXTURE_CUBE_MAP_POSITIVE_Y: 0x8517,
    TEXTURE_CUBE_MAP_NEGATIVE_Y: 0x8518,
    TEXTURE_CUBE_MAP_POSITIVE_Z: 0x8519,
    TEXTURE_CUBE_MAP_NEGATIVE_Z: 0x851a,
    TEXTURE0: 0x84c0,
    UNPACK_ALIGNMENT: 0x0cf5,
    UNPACK_SKIP_ROWS: 0x0cf3,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243,
    BROWSER_DEFAULT_WEBGL: 0x9244,
    NONE: 0,
    RGBA: 0x1908,
    LUMINANCE_ALPHA: 0x190a,
    UNSIGNED_BYTE: 0x1401,
  };
  const textures = [];
  const methods = {
    createTexture() {
      const handle = { id: textures.length + 1 };
      textures.push(handle);
      return handle;
    },
    pixelStorei(key, value) {
      state.set(key, value);
      calls.push(['pixelStorei', key, value]);
    },
    texSubImage2D(...args) {
      calls.push(['texSubImage2D', ...args, state.get(named.UNPACK_SKIP_ROWS)]);
    },
  };
  const gl = new Proxy(
    {},
    {
      get(_, key) {
        if (key in named) return named[key];
        if (key in methods) return methods[key];
        if (typeof key !== 'string') return undefined;
        if (/^[A-Z][A-Z0-9_]*$/.test(key)) return (named[key] = next++);
        return (...args) => {
          calls.push([key, ...args]);
          return null;
        };
      },
    },
  );
  return { gl, calls, state, named, textures };
}

function fakeContext(gl, webgl2 = true) {
  return {
    _gl: gl,
    webgl2,
    _webgl2: webgl2,
    floatingPointTexture: true,
    halfFloatingPointTexture: true,
    textureFloatLinear: true,
    depthTexture: true,
    isDestroyed: () => false,
  };
}

function withTextureLimits(t) {
  const saved = [
    Cesium.ContextLimits._maximumTextureSize,
    Cesium.ContextLimits._maximumCubeMapSize,
  ];
  Cesium.ContextLimits._maximumTextureSize = 16384;
  Cesium.ContextLimits._maximumCubeMapSize = 16384;
  t.after(() => {
    [
      Cesium.ContextLimits._maximumTextureSize,
      Cesium.ContextLimits._maximumCubeMapSize,
    ] = saved;
  });
}

const image = (width, height) => ({
  width,
  height,
  label: `${width}x${height}`,
});
const bands = (calls) => calls.filter((c) => c[0] === 'texSubImage2D');

test('an image goes in bands of at most a megabyte that cover every row once, each read from its own rows', () => {
  const { gl, calls, state, named } = recordingGl();
  const source = image(1000, 2500);
  writeImageInBands(
    gl,
    named.TEXTURE_2D,
    source,
    named.RGBA,
    named.UNSIGNED_BYTE,
  );
  const sent = bands(calls);
  const rows = bandRows(1000);
  assert.equal(rows, Math.floor(UPLOAD_BAND_BYTES / 4000));
  let y = 0;
  for (const [
    ,
    target,
    level,
    x,
    at,
    width,
    height,
    format,
    type,
    from,
    skip,
  ] of sent) {
    assert.equal(target, named.TEXTURE_2D);
    assert.equal(level, 0);
    assert.equal(x, 0);
    assert.equal(at, y, 'bands follow one another');
    assert.equal(skip, y, 'each band reads the source from its own first row');
    assert.equal(width, 1000);
    assert.ok(height >= 1 && width * height * 4 <= UPLOAD_BAND_BYTES);
    assert.equal(format, named.RGBA);
    assert.equal(type, named.UNSIGNED_BYTE);
    assert.ok(from === source, 'the image itself is the source');
    y += height;
  }
  assert.equal(y, 2500);
  assert.equal(sent.length, Math.ceil(2500 / rows));
  assert.equal(state.get(named.UNPACK_SKIP_ROWS), 0, 'rows skipped are reset');
  // The pixel-store state of an unflipped, unpremultiplied image upload.
  assert.equal(state.get(named.UNPACK_ALIGNMENT), 4);
  assert.equal(state.get(named.UNPACK_FLIP_Y_WEBGL), false);
  assert.equal(state.get(named.UNPACK_PREMULTIPLY_ALPHA_WEBGL), false);
  assert.equal(
    state.get(named.UNPACK_COLORSPACE_CONVERSION_WEBGL),
    named.BROWSER_DEFAULT_WEBGL,
  );
});

test('an image wider than a band goes a row at a time', () => {
  const { gl, calls, named } = recordingGl();
  writeImageInBands(
    gl,
    named.TEXTURE_2D,
    image(300_000, 3),
    named.RGBA,
    named.UNSIGNED_BYTE,
  );
  assert.deepEqual(
    bands(calls).map((c) => [c[4], c[6]]),
    [
      [0, 1],
      [1, 1],
      [2, 1],
    ],
  );
});

test('rows skipped are reset when an upload throws', () => {
  const { gl, state, named } = recordingGl();
  let sent = 0;
  const thrower = new Proxy(gl, {
    get(target, key) {
      if (key === 'texSubImage2D')
        return (...args) => {
          // The second band: rows are being skipped by then.
          if (++sent === 2) throw new Error('lost');
          return target.texSubImage2D(...args);
        };
      return target[key];
    },
  });
  assert.throws(
    () =>
      writeImageInBands(
        thrower,
        named.TEXTURE_2D,
        image(2000, 2000),
        named.RGBA,
        named.UNSIGNED_BYTE,
      ),
    /lost/,
  );
  assert.equal(sent, 2);
  assert.equal(state.get(named.UNPACK_SKIP_ROWS), 0);
});

test('on WebGL 2 a texture is made blank, then its image goes in bands into it', (t) => {
  withTextureLimits(t);
  const { gl, calls, named, textures } = recordingGl();
  const source = image(4096, 2048);
  const texture = imageTexture(fakeContext(gl), source, {
    pixelFormat: Cesium.PixelFormat.LUMINANCE_ALPHA,
  });
  const made = calls.filter((c) => c[0] === 'texImage2D');
  assert.equal(made.length, 1);
  assert.equal(made[0].at(-1), null, 'level 0 is made with no pixels');
  assert.deepEqual([made[0][4], made[0][5]], [4096, 2048]);
  const sent = bands(calls);
  assert.equal(sent.length, Math.ceil(2048 / bandRows(4096)));
  assert.ok(
    sent.every((c) => c[7] === named.LUMINANCE_ALPHA && c[9] === source),
  );
  const binds = calls.filter((c) => c[0] === 'bindTexture');
  const first = calls.indexOf(sent[0]);
  const last = calls.indexOf(sent.at(-1));
  const before = binds.filter((c) => calls.indexOf(c) < first).at(-1);
  assert.ok(
    before[2] === textures[0],
    'its own texture is bound for the bands',
  );
  const after = binds.find((c) => calls.indexOf(c) > last);
  assert.equal(after[2], null, 'and unbound after');
  assert.equal(texture.width, 4096);
  assert.equal(texture.height, 2048);
  assert.equal(texture.pixelFormat, Cesium.PixelFormat.LUMINANCE_ALPHA);
});

test('on WebGL 1 a texture is made from its image whole, as before', (t) => {
  withTextureLimits(t);
  const { gl, calls } = recordingGl();
  const source = image(512, 256);
  imageTexture(fakeContext(gl, false), source);
  const made = calls.filter((c) => c[0] === 'texImage2D');
  assert.equal(made.length, 1);
  assert.ok(made[0].at(-1) === source);
  assert.equal(bands(calls).length, 0);
});

test('on WebGL 2 each cube face goes in bands into its own face', (t) => {
  withTextureLimits(t);
  const { gl, calls, named } = recordingGl();
  const names = [
    'positiveX',
    'negativeX',
    'positiveY',
    'negativeY',
    'positiveZ',
    'negativeZ',
  ];
  const faces = Object.fromEntries(
    names.map((name) => [name, image(2048, 2048)]),
  );
  const cubeMap = imageCubeMap(fakeContext(gl), faces);
  const made = calls.filter((c) => c[0] === 'texImage2D');
  assert.equal(made.length, 6, 'each face is made once');
  assert.ok(
    made.every((c) => c.at(-1) === null),
    'every face is made with no pixels',
  );
  const perFace = bandRows(2048);
  const sent = bands(calls);
  assert.equal(sent.length, 6 * Math.ceil(2048 / perFace));
  const targets = [
    'TEXTURE_CUBE_MAP_POSITIVE_X',
    'TEXTURE_CUBE_MAP_NEGATIVE_X',
    'TEXTURE_CUBE_MAP_POSITIVE_Y',
    'TEXTURE_CUBE_MAP_NEGATIVE_Y',
    'TEXTURE_CUBE_MAP_POSITIVE_Z',
    'TEXTURE_CUBE_MAP_NEGATIVE_Z',
  ];
  names.forEach((name, i) => {
    const mine = sent.filter((c) => c[9] === faces[name]);
    assert.equal(mine.length, Math.ceil(2048 / perFace), name);
    assert.ok(
      mine.every((c) => c[1] === named[targets[i]]),
      `${name} into its own face`,
    );
  });
  assert.equal(cubeMap.width, 2048);
});

test('cube faces of different sizes reach the default renderer, which refuses them as before', (t) => {
  withTextureLimits(t);
  const { gl, calls } = recordingGl();
  const faces = {
    positiveX: image(256, 256),
    negativeX: image(256, 256),
    positiveY: image(256, 256),
    negativeY: image(128, 128),
    positiveZ: image(256, 256),
    negativeZ: image(256, 256),
  };
  assert.throws(
    () => imageCubeMap(fakeContext(gl), faces),
    Cesium.DeveloperError,
  );
  assert.equal(bands(calls).length, 0);
});
