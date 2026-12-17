import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import * as Cesium from 'cesium';
import pickModel from '@cesium/engine/Source/Scene/Model/pickModel.js';
import { keepStaticBufferReads } from './staticBufferReads.js';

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
  const gl = {
    reads: 0,
    createBuffer: () => ({ bytes: new Uint8Array(0) }),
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
    raw.bindBuffer(0x8f36, { bytes: source });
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
  const buffer = vertexBuffer(contextOf(gl), new Float32Array([1, 2]));
  buffer.getBufferData(new Float32Array(2));
  buffer.destroy();
  assert.equal(buffer.isDestroyed(), true);
});

test('Cesium writes a buffer through its Buffer alone, and keeps the fields read here', () => {
  // A kept copy is the buffer's bytes only while every write goes through
  // `Buffer`; checked against each Cesium installed.
  const writes = /\.(bufferData|bufferSubData|copyBufferSubData)\(/;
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
  for (const field of ['_webgl2', '_usage', '_bufferTarget', '_sizeInBytes'])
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
