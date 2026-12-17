import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import * as Cesium from 'cesium';
import pickModel from '@cesium/engine/Source/Scene/Model/pickModel.js';
import {
  KEPT_BYTES_CAP,
  keepStaticBufferReads,
  keptBufferReads,
} from './staticBufferReads.js';

const require = createRequire(import.meta.url);
const ENGINE = path.join(
  path.dirname(require.resolve('@cesium/engine/package.json')),
  'Source',
);

/**
 * WebGL 2's buffer calls on bytes kept in memory, with every
 * `getBufferSubData` counted: what Cesium's `Buffer` asks of a context.
 */
function fakeGl() {
  const bound = new Map();
  const listeners = new Map();
  const gl = {
    reads: 0,
    /** Lost: reads give nothing, as a lost context's do. */
    lost: false,
    isContextLost: () => gl.lost,
    canvas: {
      addEventListener(type, fn) {
        listeners.set(type, [...(listeners.get(type) ?? []), fn]);
      },
    },
    /** The canvas's `webglcontextlost` / `webglcontextrestored`. */
    fire(type) {
      gl.lost = type === 'webglcontextlost';
      if (type === 'webglcontextrestored') gl.generation += 1;
      for (const fn of listeners.get(type) ?? []) fn({ type });
    },
    /** The context's generation: a restore makes every older handle invalid. */
    generation: 0,
    error: 0,
    createBuffer: () => ({
      bytes: new Uint8Array(0),
      generation: gl.generation,
    }),
    isBuffer: (buffer) =>
      Boolean(buffer) && buffer.generation === gl.generation,
    getError() {
      const error = gl.error;
      gl.error = 0;
      return error;
    },
    bindBuffer(target, buffer) {
      bound.set(target, buffer);
    },
    bufferData(target, data, _usage) {
      const buffer = bound.get(target);
      buffer.bytes =
        typeof data === 'number'
          ? new Uint8Array(data)
          : new Uint8Array(
              data.buffer,
              data.byteOffset,
              data.byteLength,
            ).slice();
    },
    bufferSubData(target, offset, data) {
      bound
        .get(target)
        .bytes.set(
          new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
          offset,
        );
    },
    copyBufferSubData(readTarget, writeTarget, readOffset, writeOffset, size) {
      const from = bound.get(readTarget).bytes;
      bound
        .get(writeTarget)
        .bytes.set(from.slice(readOffset, readOffset + size), writeOffset);
    },
    getBufferSubData(
      target,
      sourceOffset,
      view,
      destinationOffset = 0,
      length = 0,
    ) {
      gl.reads += 1;
      if (gl.lost) return;
      // A read WebGL refuses (`failNext`): its error, nothing read.
      if (gl.failNext) {
        gl.failNext = false;
        gl.error = 0x0502;
        return;
      }
      // A handle from before a restore: WebGL's INVALID_OPERATION, nothing read.
      if (!gl.isBuffer(bound.get(target))) {
        gl.error = 0x0502;
        return;
      }
      const size = view.BYTES_PER_ELEMENT ?? 1;
      const count = length || view.byteLength / size - destinationOffset;
      const from = bound.get(target).bytes;
      new Uint8Array(
        view.buffer,
        view.byteOffset + destinationOffset * size,
        count * size,
      ).set(from.subarray(sourceOffset, sourceOffset + count * size));
    },
    deleteBuffer() {},
  };
  return gl;
}

const contextOf = (gl) => ({ _gl: gl, _webgl2: true });

const vertexBuffer = (
  context,
  typedArray,
  usage = Cesium.BufferUsage.STATIC_DRAW,
) => Cesium.Buffer.createVertexBuffer({ context, typedArray, usage });
const indexBuffer = (context, typedArray) =>
  Cesium.Buffer.createIndexBuffer({
    context,
    typedArray,
    usage: Cesium.BufferUsage.STATIC_DRAW,
    indexDatatype: Cesium.IndexDatatype.UNSIGNED_SHORT,
  });

/**
 * A model as `pickModel` reads it: one node of one primitive, a grid of
 * triangles over the ellipsoid at `lon`, `lat` whose positions and indices
 * are kept on the GPU alone, as a 3D tile's are.
 */
function gridModel(context, { lon, lat, size = 8, step = 40 }) {
  const ellipsoid = Cesium.Ellipsoid.WGS84;
  const centre = Cesium.Cartesian3.fromDegrees(lon, lat, 0);
  const frame = Cesium.Transforms.eastNorthUpToFixedFrame(centre, ellipsoid);
  const positions = [];
  for (let row = 0; row <= size; row++)
    for (let col = 0; col <= size; col++) {
      const x = (col - size / 2) * step;
      const y = (row - size / 2) * step;
      // Uneven ground: every vertex at its own height.
      positions.push(x, y, 20 + ((row * 7 + col * 13) % 11));
    }
  const indices = [];
  const at = (row, col) => row * (size + 1) + col;
  for (let row = 0; row < size; row++)
    for (let col = 0; col < size; col++)
      indices.push(
        at(row, col),
        at(row, col + 1),
        at(row + 1, col),
        at(row + 1, col),
        at(row, col + 1),
        at(row + 1, col + 1),
      );
  const primitive = {
    attributes: [
      {
        semantic: Cesium.VertexAttributeSemantic.POSITION,
        buffer: vertexBuffer(context, new Float32Array(positions)),
        count: positions.length / 3,
        componentDatatype: Cesium.ComponentDatatype.FLOAT,
        type: Cesium.AttributeType.VEC3,
        byteOffset: 0,
      },
    ],
    indices: {
      buffer: indexBuffer(context, new Uint16Array(indices)),
      count: indices.length,
      indexDatatype: Cesium.IndexDatatype.UNSIGNED_SHORT,
    },
  };
  return {
    _ready: true,
    backFaceCulling: false,
    sceneGraph: {
      computedModelMatrix: frame,
      _runtimeNodes: [
        {
          node: {},
          computedTransform: Cesium.Matrix4.IDENTITY,
          runtimePrimitives: [{ primitive }],
        },
      ],
    },
  };
}

/** A ray straight down onto `lon`, `lat`, as `Cesium3DTileset#getHeight` casts it. */
function downAt(lon, lat) {
  const position = Cesium.Cartesian3.fromDegrees(lon, lat, 0);
  const direction = Cesium.Cartesian3.negate(
    Cesium.Cartesian3.normalize(position, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const origin = Cesium.Cartesian3.multiplyByScalar(
    direction,
    -2 * Cesium.Ellipsoid.WGS84.maximumRadius,
    new Cesium.Cartesian3(),
  );
  return new Cesium.Ray(origin, direction);
}

const frameState = {
  mode: Cesium.SceneMode.SCENE3D,
  context: { webgl2: true },
};

/** The camera passing over the model: a ray under it on each of `frames`. */
function heightsOver(model, frames) {
  const found = [];
  for (let i = 0; i < frames; i++) {
    const lon = -40.867 + (i - frames / 2) * 2e-5;
    const hit = pickModel(model, downAt(lon, -6.005), frameState);
    found.push(hit ? [hit.x, hit.y, hit.z] : null);
  }
  return found;
}

// Installed once for the whole file, as the app installs it: the reads made
// before it in the first test are Cesium's own.
test('a ray cast at a model on every frame waits for the GPU once per buffer, with the same answers', () => {
  const frames = 60;
  const before = fakeGl();
  const own = heightsOver(
    gridModel(contextOf(before), { lon: -40.867, lat: -6.005 }),
    frames,
  );
  // Cesium's own: the indices and the positions, on every frame.
  assert.equal(before.reads, 2 * frames);
  assert.ok(own.every(Boolean), 'every ray hits the grid');

  keepStaticBufferReads(Cesium);
  const after = fakeGl();
  const kept = heightsOver(
    gridModel(contextOf(after), { lon: -40.867, lat: -6.005 }),
    frames,
  );
  assert.ok(after.reads <= 2, `${after.reads} reads for ${frames} frames`);
  assert.deepEqual(kept, own);
});

test('a second install changes nothing', () => {
  const read = Cesium.Buffer.prototype.getBufferData;
  keepStaticBufferReads(Cesium);
  assert.equal(Cesium.Buffer.prototype.getBufferData, read);
});

test('every read is the bytes WebGL would give, at any offset, destination and length', () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const source = new Uint8Array(96).map((_, i) => (i * 37 + 11) & 0xff);
  const buffer = vertexBuffer(contextOf(gl), source);
  const reads = [
    [new Uint8Array(96)],
    [new Float32Array(24)],
    [new Float32Array(10), 8, 2, 4],
    [new Uint16Array(20), 6, 3],
    [new Uint8Array(40), 50, 0, 40],
    [new DataView(new ArrayBuffer(16)), 32],
  ];
  for (const [view, ...args] of reads) {
    const expected = new view.constructor(view.buffer.slice(0));
    const raw = fakeGl();
    raw.bindBuffer(0x8f36, { bytes: source, generation: raw.generation });
    raw.getBufferSubData(
      0x8f36,
      args[0] ?? 0,
      expected,
      args[1] ?? 0,
      args[2] ?? 0,
    );
    buffer.getBufferData(view, ...args);
    assert.deepEqual(
      new Uint8Array(view.buffer),
      new Uint8Array(expected.buffer),
      `read ${view.constructor.name} ${args.join(', ')}`,
    );
  }
  assert.equal(gl.reads, 1, 'one read of the GPU for all of them');
});

test('a write to the buffer is read from the GPU again', () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const context = contextOf(gl);
  const buffer = vertexBuffer(context, new Float32Array([1, 2, 3, 4]));
  const out = new Float32Array(4);
  buffer.getBufferData(out);
  buffer.getBufferData(out);
  assert.equal(gl.reads, 1);

  buffer.copyFromArrayView(new Float32Array([9, 8]), 4);
  buffer.getBufferData(out);
  assert.deepEqual([...out], [1, 9, 8, 4]);
  assert.equal(gl.reads, 2);

  const other = vertexBuffer(context, new Float32Array([5, 6, 7, 0]));
  buffer.copyFromBuffer(other, 0, 0, 8);
  buffer.getBufferData(out);
  assert.deepEqual([...out], [5, 6, 8, 4]);
  assert.equal(gl.reads, 3);
  buffer.getBufferData(out);
  assert.equal(gl.reads, 3);
});

test('dynamic and pixel buffers, and reads outside a buffer, go to WebGL every time', () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const context = contextOf(gl);
  const dynamic = vertexBuffer(
    context,
    new Float32Array([1, 2, 3, 4]),
    Cesium.BufferUsage.DYNAMIC_DRAW,
  );
  const out = new Float32Array(4);
  dynamic.getBufferData(out);
  dynamic.getBufferData(out);
  assert.equal(gl.reads, 2);

  const pixels = Cesium.Buffer.createPixelBuffer({
    context,
    sizeInBytes: 16,
    // Static too: a pixel buffer is the GPU's to write whatever its usage.
    usage: Cesium.BufferUsage.STATIC_DRAW,
  });
  pixels.getBufferData(new Uint8Array(16));
  pixels.getBufferData(new Uint8Array(16));
  assert.equal(gl.reads, 4);

  const kept = vertexBuffer(context, new Float32Array([1, 2, 3, 4]));
  kept.getBufferData(new Float32Array(8), 0, 0, 0);
  assert.equal(gl.reads, 5, 'more than the buffer holds');
});

test('a destroyed buffer keeps nothing', () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const before = keptBufferReads();
  const buffer = vertexBuffer(contextOf(gl), new Float32Array([1, 2]));
  buffer.getBufferData(new Float32Array(2));
  assert.deepEqual(keptBufferReads(), {
    buffers: before.buffers + 1,
    bytes: before.bytes + 8,
  });
  buffer.destroy();
  assert.equal(buffer.isDestroyed(), true);
  assert.deepEqual(keptBufferReads(), before);
});

test('while its context is lost a buffer is read from WebGL and never copied, and loss and restore drop its copies', () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const before = keptBufferReads();
  const kept = vertexBuffer(contextOf(gl), new Float32Array([1, 2, 3, 4]));
  const out = new Float32Array(4);
  kept.getBufferData(out);
  assert.equal(keptBufferReads().buffers, before.buffers + 1);

  // Lost: the copy goes, and no read is answered from one or makes one.
  gl.fire('webglcontextlost');
  assert.deepEqual(keptBufferReads(), before);
  const other = vertexBuffer(contextOf(gl), new Float32Array([5, 6]));
  const reads = gl.reads;
  const empty = new Float32Array(4);
  kept.getBufferData(empty);
  other.getBufferData(new Float32Array(2));
  other.getBufferData(new Float32Array(2));
  assert.equal(gl.reads, reads + 3, 'each read goes to WebGL');
  assert.deepEqual([...empty], [0, 0, 0, 0], "a lost context's answer");
  assert.deepEqual(keptBufferReads(), before);

  // A loss noticed only by asking: the copy is not used and goes.
  gl.lost = false;
  kept.getBufferData(out);
  assert.equal(keptBufferReads().buffers, before.buffers + 1);
  gl.lost = true;
  kept.getBufferData(empty);
  assert.deepEqual(keptBufferReads(), before);

  // Restored: anything copied between is dropped too.
  gl.lost = false;
  kept.getBufferData(out);
  assert.equal(keptBufferReads().buffers, before.buffers + 1);
  gl.fire('webglcontextrestored');
  assert.deepEqual(keptBufferReads(), before);
  const after = gl.reads;
  kept.getBufferData(out);
  assert.equal(gl.reads, after + 1, 'read from the GPU again');
});

test("a read Cesium's checks refuse throws as it did, copy or not", () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const context = contextOf(gl);
  const values = new Float32Array([1, 2, 3, 4]);
  // A dynamic buffer is read by Cesium's own call: its errors are the reference.
  const own = vertexBuffer(context, values, Cesium.BufferUsage.DYNAMIC_DRAW);
  const kept = vertexBuffer(context, values);
  kept.getBufferData(new Float32Array(4));
  const refused = [
    [undefined],
    [new Float32Array(4), -4],
    [new Float32Array(4), 0, 5],
    [new Float32Array(4), 0, 0, 5],
    [new Uint8Array(4), 20],
  ];
  for (const args of refused) {
    let expected;
    try {
      own.getBufferData(...args);
    } catch (error) {
      expected = error;
    }
    assert.ok(expected, `Cesium refuses ${args.slice(1).join(', ')}`);
    assert.throws(
      () => kept.getBufferData(...args),
      (error) =>
        error.name === expected.name && error.message === expected.message,
      `kept: ${args.slice(1).join(', ')}`,
    );
  }
});

test('the copies held stay under a bound over a long flight, and tiles the cache unloads take theirs', () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const context = contextOf(gl);
  const before = keptBufferReads();
  // A flight over 400 tiles, each a 256 KiB vertex and a 64 KiB index
  // buffer: the camera is over a new tile every 3 frames and casts at the
  // tiles under it; the tile cache keeps the last 40 tiles loaded and
  // destroys the rest, as Cesium unloads a tile's content.
  const tileBytes = 256 * 1024 + 64 * 1024;
  const loaded = [];
  let most = 0;
  for (let frame = 0; frame < 1200; frame++) {
    if (frame % 3 === 0) {
      loaded.push([
        vertexBuffer(context, new Float32Array(64 * 1024)),
        indexBuffer(context, new Uint16Array(32 * 1024)),
      ]);
      if (loaded.length > 40)
        for (const buffer of loaded.shift()) buffer.destroy();
    }
    for (const [vertices, indices] of loaded.slice(-2)) {
      vertices.getBufferData(new Float32Array(64 * 1024));
      indices.getBufferData(new Uint16Array(32 * 1024));
    }
    most = Math.max(most, keptBufferReads().bytes - before.bytes);
  }
  assert.ok(most <= 40 * tileBytes, `${most} bytes at most`);
  for (const tile of loaded) for (const buffer of tile) buffer.destroy();
  assert.deepEqual(keptBufferReads(), before, 'all unloaded: none held');

  // Tiles never unloaded: held up to the cap, the oldest copy dropped first.
  const kept = [];
  for (let i = 0; i < 160; i++) {
    const buffer = vertexBuffer(context, new Float32Array(64 * 1024));
    buffer.getBufferData(new Float32Array(64 * 1024));
    kept.push(buffer);
    assert.ok(keptBufferReads().bytes <= KEPT_BYTES_CAP);
  }
  const reads = gl.reads;
  kept.at(-1).getBufferData(new Float32Array(64 * 1024));
  assert.equal(gl.reads, reads, 'the latest is kept');
  kept[0].getBufferData(new Float32Array(64 * 1024));
  assert.equal(gl.reads, reads + 1, 'the oldest was dropped');
  for (const buffer of kept) buffer.destroy();
  // Filling the cap dropped the copies older tests left too.
  assert.deepEqual(keptBufferReads(), { buffers: 0, bytes: 0 });
});

test('Cesium writes a buffer through its Buffer alone, and keeps the fields read here', () => {
  // A kept copy is the buffer's bytes only while every write goes through
  // `Buffer`; checked against each Cesium installed. A transform feedback or
  // a buffer bound to an indexed target is written by the GPU.
  const writes =
    /\.(bufferData|bufferSubData|copyBufferSubData|beginTransformFeedback|bindBufferBase|bindBufferRange)\(/;
  const writers = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'ThirdParty') walk(file);
      } else if (
        entry.name.endsWith('.js') &&
        writes.test(fs.readFileSync(file, 'utf8'))
      )
        writers.push(path.relative(ENGINE, file).split(path.sep).join('/'));
    }
  };
  walk(ENGINE);
  assert.deepEqual(writers, ['Renderer/Buffer.js']);
  const source = fs.readFileSync(
    path.join(ENGINE, 'Renderer/Buffer.js'),
    'utf8',
  );
  for (const field of [
    '_gl',
    '_webgl2',
    '_usage',
    '_bufferTarget',
    '_sizeInBytes',
  ])
    assert.match(source, new RegExp(`this\\.${field}\\s*=`), field);
  for (const method of [
    'getBufferData',
    'copyFromArrayView',
    'copyFromBuffer',
    'destroy',
  ])
    assert.match(
      source,
      new RegExp(`Buffer\\.prototype\\.${method}\\s*=`),
      method,
    );
});

test("this app's own raw WebGL buffer writes are to buffers it made, never Cesium's", () => {
  const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
  const writes =
    /\.(bufferData|bufferSubData|copyBufferSubData|beginTransformFeedback|bindBufferBase|bindBufferRange)\(/;
  // Each draws with a buffer of its own from `gl.createBuffer()`.
  const OWN_BUFFERS = [
    'src/cockpitCloudEffects.js',
    'src/layers/streetLevel/panorama.js',
    'src/render/occlusion/depthProbe.js',
  ];
  const writers = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (
        /\.(js|vue)$/.test(entry.name) &&
        writes.test(fs.readFileSync(file, 'utf8'))
      )
        writers.push(path.relative(ROOT, file).split(path.sep).join('/'));
    }
  };
  walk(path.join(ROOT, 'src'));
  assert.deepEqual(writers.sort(), OWN_BUFFERS);
  for (const file of OWN_BUFFERS) {
    const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(code, /\.createBuffer\(\)/, `${file} makes its buffer`);
    assert.doesNotMatch(
      code,
      /_getBuffer\(|\._buffer\b/,
      `${file} reaches no Cesium buffer`,
    );
  }
});

test('after a restore, a buffer made before it is never copied: its reads fail as before, and nothing is kept from them', () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const before = keptBufferReads();
  const old = vertexBuffer(contextOf(gl), new Float32Array([1, 2, 3, 4]));
  gl.fire('webglcontextlost');
  gl.fire('webglcontextrestored');
  // Not lost any more, but its handle is gone: the read gives nothing.
  assert.equal(gl.isContextLost(), false);
  for (let i = 0; i < 3; i++) {
    const out = new Float32Array([9, 9, 9, 9]);
    const reads = gl.reads;
    old.getBufferData(out);
    assert.equal(gl.reads, reads + 1, 'each read goes to WebGL');
    assert.deepEqual([...out], [9, 9, 9, 9], 'as WebGL leaves it: untouched');
  }
  assert.deepEqual(keptBufferReads(), before, 'no copy of zeros kept');
  // Those reads' errors are theirs: read and cleared, as an owner would.
  assert.equal(gl.getError(), 0x0502);
  // A buffer made after the restore is kept as ever.
  const fresh = vertexBuffer(contextOf(gl), new Float32Array([5, 6]));
  fresh.getBufferData(new Float32Array(2));
  assert.equal(keptBufferReads().buffers, before.buffers + 1);
  const reads = gl.reads;
  const out = new Float32Array(2);
  fresh.getBufferData(out);
  assert.equal(gl.reads, reads);
  assert.deepEqual([...out], [5, 6]);
  fresh.destroy();
});

test('a kept copy is not used once its handle is gone, and is dropped', () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const before = keptBufferReads();
  const buffer = vertexBuffer(contextOf(gl), new Float32Array([1, 2, 3, 4]));
  buffer.getBufferData(new Float32Array(4));
  assert.equal(keptBufferReads().buffers, before.buffers + 1);
  // The handle goes with no event heard (a restore not reported).
  gl.generation += 1;
  const out = new Float32Array([9, 9, 9, 9]);
  const reads = gl.reads;
  buffer.getBufferData(out);
  assert.equal(gl.reads, reads + 1, 'read from WebGL');
  assert.deepEqual([...out], [9, 9, 9, 9], 'as WebGL leaves it');
  assert.deepEqual(keptBufferReads(), before, 'the copy is dropped');
});

test('a first read WebGL refuses is not copied, and the read is left as WebGL leaves it', () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const before = keptBufferReads();
  const buffer = vertexBuffer(contextOf(gl), new Float32Array([1, 2, 3, 4]));
  gl.failNext = true;
  const out = new Float32Array([9, 9, 9, 9]);
  buffer.getBufferData(out);
  assert.deepEqual(keptBufferReads(), before, 'nothing kept');
  // The caller's own read went to WebGL: the refusal was the copy's.
  assert.deepEqual([...out], [1, 2, 3, 4]);
  // An error raised before the read: not the read's, but no copy is made.
  // Asking takes the error off WebGL's flag, a difference accepted as
  // debug-only: in the app nothing reads WebGL errors (Cesium calls
  // getError only through Context's throwOnError, when throwOnWebGLError is
  // on, which the app never sets; neither it nor Core calls getError).
  gl.error = 0x0500;
  buffer.getBufferData(new Float32Array(4));
  assert.deepEqual(keptBufferReads(), before);
  assert.equal(gl.getError(), 0, 'the flag was read here');
  buffer.getBufferData(new Float32Array(4));
  assert.equal(keptBufferReads().buffers, before.buffers + 1);
  buffer.destroy();
});

test('a read into a resizable array goes to WebGL, as it was', () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const buffer = vertexBuffer(contextOf(gl), new Float32Array([1, 2, 3, 4]));
  buffer.getBufferData(new Float32Array(4));
  const reads = gl.reads;
  const resizable = new Float32Array(
    new ArrayBuffer(16, { maxByteLength: 64 }),
  );
  buffer.getBufferData(resizable);
  assert.equal(gl.reads, reads + 1, 'WebGL is asked (and refuses it there)');
  if (typeof SharedArrayBuffer === 'function') {
    const growable = new Float32Array(
      new SharedArrayBuffer(16, { maxByteLength: 64 }),
    );
    buffer.getBufferData(growable);
    assert.equal(gl.reads, reads + 2);
  }
  buffer.destroy();
});

test('a kept copy is used only for the handle and context it was read from', () => {
  keepStaticBufferReads(Cesium);
  const gl = fakeGl();
  const before = keptBufferReads();
  const buffer = vertexBuffer(contextOf(gl), new Float32Array([1, 2, 3, 4]));
  buffer.getBufferData(new Float32Array(4));
  assert.equal(keptBufferReads().buffers, before.buffers + 1);
  // Another valid handle in its place, holding other bytes.
  const other = vertexBuffer(contextOf(gl), new Float32Array([5, 6, 7, 8]));
  buffer._buffer = other._buffer;
  const out = new Float32Array(4);
  const reads = gl.reads;
  buffer.getBufferData(out);
  assert.equal(gl.reads > reads, true, 'read from WebGL');
  assert.deepEqual([...out], [5, 6, 7, 8], 'the bytes the handle holds');
  // So with another context of its own.
  const moved = vertexBuffer(contextOf(gl), new Float32Array([1, 1, 1, 1]));
  moved.getBufferData(new Float32Array(4));
  const elsewhere = fakeGl();
  elsewhere.isBuffer = () => true;
  moved._gl = elsewhere;
  const readsThere = elsewhere.reads;
  moved.getBufferData(new Float32Array(4));
  assert.equal(elsewhere.reads, readsThere + 1, 'read from its context');
  buffer.destroy();
  other.destroy();
});
