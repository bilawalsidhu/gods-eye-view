// Vertex and index buffers read back from the GPU are read once and kept:
// later reads give the bytes a GPU read would, writes and destroy drop the
// copy, and nothing else in Cesium writes a buffer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as Cesium from 'cesium';
import {
  bufferReadCopyBytes,
  keepBufferReadCopies,
} from './bufferReadCopies.js';
import { bufferGl } from './internals.js';

const { Buffer, BufferUsage, IndexDatatype, WebGLConstants } = Cesium;

// Cesium's own, before it is patched.
const CESIUM_METHODS = {
  getBufferData: Buffer.prototype.getBufferData,
  copyFromArrayView: Buffer.prototype.copyFromArrayView,
  copyFromBuffer: Buffer.prototype.copyFromBuffer,
  destroy: Buffer.prototype.destroy,
};
keepBufferReadCopies(Cesium);

/**
 * A WebGL 2 context holding buffers in memory, by WebGL's rules for the
 * calls Cesium's Buffer makes. `reads` counts `getBufferSubData` calls;
 * `error` is the last error a refused call set.
 */
function fakeGl() {
  const bound = new Map();
  const gl = {
    reads: 0,
    error: 0,
    lost: false,
    /** Reads that fail as a GPU under pressure fails one: an error, no bytes. */
    failReads: 0,
    isContextLost: () => gl.lost,
    getError() {
      const error = gl.error;
      gl.error = 0;
      return error;
    },
    createBuffer: () => ({ bytes: new Uint8Array(0) }),
    deleteBuffer() {},
    bindBuffer(target, buffer) {
      bound.set(target, buffer);
    },
    bufferData(target, data) {
      bound.get(target).bytes =
        typeof data === 'number'
          ? new Uint8Array(data)
          : new Uint8Array(
              data.buffer,
              data.byteOffset,
              data.byteLength,
            ).slice();
    },
    bufferSubData(target, offset, view) {
      bound
        .get(target)
        .bytes.set(
          new Uint8Array(view.buffer, view.byteOffset, view.byteLength),
          offset,
        );
    },
    copyBufferSubData(readTarget, writeTarget, readOffset, writeOffset, size) {
      const from = bound.get(readTarget).bytes;
      bound
        .get(writeTarget)
        .bytes.set(from.subarray(readOffset, readOffset + size), writeOffset);
    },
    getBufferSubData(target, srcByteOffset, dst, dstOffset = 0, length = 0) {
      gl.reads++;
      if (gl.lost) return;
      if (gl.failReads > 0) {
        gl.failReads--;
        gl.error = WebGLConstants.OUT_OF_MEMORY;
        return;
      }
      const bytes = bound.get(target).bytes;
      const isDataView = dst instanceof DataView;
      const size = isDataView ? 1 : dst.BYTES_PER_ELEMENT;
      const dstLength = isDataView ? dst.byteLength : dst.length;
      const count = length === 0 ? dstLength - dstOffset : length;
      if (
        srcByteOffset < 0 ||
        dstOffset > dstLength ||
        dstOffset + count > dstLength ||
        srcByteOffset + count * size > bytes.length
      ) {
        gl.error = WebGLConstants.INVALID_VALUE;
        return;
      }
      new Uint8Array(
        dst.buffer,
        dst.byteOffset + dstOffset * size,
        count * size,
      ).set(bytes.subarray(srcByteOffset, srcByteOffset + count * size));
    },
  };
  return gl;
}

const fakeContext = (gl = fakeGl()) => ({ _gl: gl, _webgl2: true });

/** Bytes that are not a pattern, NaNs with payloads among them. */
function noise(n, seed = 7) {
  const bytes = new Uint8Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    bytes[i] = s >>> 24;
  }
  // A float32 and a float64 NaN, each with a payload.
  bytes.set([0x01, 0x00, 0xc0, 0x7f], 8);
  bytes.set([0x02, 0, 0, 0, 0, 0, 0xf8, 0x7f], 16);
  return bytes;
}

const vertexBuffer = (bytes, context = fakeContext()) =>
  Buffer.createVertexBuffer({
    context,
    typedArray: bytes,
    usage: BufferUsage.STATIC_DRAW,
  });

/** The array the GPU would fill: `make()` read straight from `gl`. */
function gpuRead(buffer, make, sourceOffset, destinationOffset, length) {
  const gl = bufferGl(buffer);
  const reads = gl.reads;
  const array = make();
  gl.bindBuffer(WebGLConstants.COPY_READ_BUFFER, buffer._getBuffer());
  gl.getBufferSubData(
    WebGLConstants.COPY_READ_BUFFER,
    sourceOffset ?? 0,
    array,
    destinationOffset ?? 0,
    length,
  );
  gl.reads = reads;
  return array;
}

const bytesOf = (view) =>
  new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

// Each read: an array to read into (holding bytes of its own, which a read
// leaves outside its range), then `getBufferData`'s other arguments.
const READS = [
  ['whole, bytes', () => new Uint8Array(256).fill(0xee)],
  ['whole, float32', () => new Float32Array(64).fill(-3)],
  ['a range, float32', () => new Float32Array(10).fill(9), 12, 0, 10],
  ['to the end from an offset, uint16', () => new Uint16Array(40), 64, 5],
  ['into an offset, a length, float64', () => new Float64Array(12), 16, 2, 6],
  ['int8 from an odd offset', () => new Int8Array(33), 3],
  ['uint16 from an odd offset', () => new Uint16Array(20).fill(7), 5, 1, 9],
  ['uint32 into a subarray', () => new Uint32Array(30).subarray(4, 20), 32],
  ['a data view', () => new DataView(new ArrayBuffer(48), 8, 32), 100, 4, 20],
];

test('a read after the first gives exactly the bytes a GPU read does, for whole and part ranges and any array type', () => {
  const buffer = vertexBuffer(noise(256));
  // The first read takes the copy; every read after is checked twice.
  buffer.getBufferData(new Uint8Array(1));
  for (let round = 0; round < 2; round++)
    for (const [name, make, ...args] of READS) {
      const got = make();
      buffer.getBufferData(got, ...args);
      assert.deepEqual(
        bytesOf(got),
        bytesOf(gpuRead(buffer, make, ...args)),
        name,
      );
    }
  assert.equal(bufferGl(buffer).reads, 1, 'the GPU read once');
  assert.equal(bufferReadCopyBytes(buffer), 256);
});

test('the first read, of any range, is the GPU read', () => {
  for (const [name, make, ...args] of READS) {
    const buffer = vertexBuffer(noise(256, name.length));
    const got = make();
    buffer.getBufferData(got, ...args);
    assert.deepEqual(
      bytesOf(got),
      bytesOf(gpuRead(buffer, make, ...args)),
      name,
    );
  }
});

test('an index buffer’s indices are read once', () => {
  const indices = new Uint16Array([0, 1, 2, 2, 1, 3, 65535, 4]);
  const buffer = Buffer.createIndexBuffer({
    context: fakeContext(),
    typedArray: indices,
    usage: BufferUsage.STATIC_DRAW,
    indexDatatype: IndexDatatype.UNSIGNED_SHORT,
  });
  for (let i = 0; i < 5; i++) {
    const got = new Uint16Array(indices.length);
    buffer.getBufferData(got);
    assert.deepEqual(got, indices);
  }
  assert.equal(bufferGl(buffer).reads, 1);
});

test('N reads of one buffer read the GPU once', () => {
  const buffer = vertexBuffer(noise(1024));
  const vertices = new Float32Array(96);
  for (let i = 0; i < 200; i++) buffer.getBufferData(vertices, 12, 0, 96);
  assert.equal(bufferGl(buffer).reads, 1);
  // Cesium's own context is back after every read.
  assert.equal(typeof bufferGl(buffer).bufferData, 'function');
});

test('a write from an array drops the copy: the next read is the GPU’s, with the new bytes', () => {
  const buffer = vertexBuffer(noise(64));
  const got = new Float32Array(16);
  buffer.getBufferData(got);
  buffer.getBufferData(got);
  const written = new Float32Array([1.5, -2.25, Number.NaN, 4]);
  buffer.copyFromArrayView(written, 8);
  assert.equal(bufferReadCopyBytes(buffer), 0, 'no copy kept');
  buffer.getBufferData(got);
  assert.equal(bufferGl(buffer).reads, 2);
  assert.deepEqual(bytesOf(got.subarray(2, 6)), bytesOf(written));
  assert.deepEqual(
    bytesOf(got),
    bytesOf(gpuRead(buffer, () => new Float32Array(16))),
  );
  buffer.getBufferData(got);
  assert.equal(bufferGl(buffer).reads, 2, 'kept again');
});

test('a copy from another buffer drops the copy of the one written, not the one read', () => {
  const context = fakeContext();
  const from = vertexBuffer(noise(64, 1), context);
  const to = vertexBuffer(noise(64, 2), context);
  const got = new Uint8Array(64);
  from.getBufferData(got);
  to.getBufferData(got);
  const reads = context._gl.reads;
  to.copyFromBuffer(from, 16, 0, 32);
  assert.equal(bufferReadCopyBytes(to), 0);
  assert.equal(bufferReadCopyBytes(from), 64);
  to.getBufferData(got);
  assert.equal(context._gl.reads, reads + 1);
  assert.deepEqual(got.subarray(0, 32), noise(64, 1).subarray(16, 48));
  assert.deepEqual(got.subarray(32), noise(64, 2).subarray(32));
  from.getBufferData(got);
  assert.equal(context._gl.reads, reads + 1, 'the one read kept its copy');
});

test('destroy drops the copy', () => {
  const buffer = vertexBuffer(noise(64));
  buffer.getBufferData(new Uint8Array(64));
  assert.equal(bufferReadCopyBytes(buffer), 64);
  buffer.destroy();
  assert.equal(bufferReadCopyBytes(buffer), 0);
  assert.equal(buffer.isDestroyed(), true);
});

test('only a buffer read gets a copy', () => {
  const buffer = vertexBuffer(noise(64));
  buffer.copyFromArrayView(new Uint8Array(8), 0);
  assert.equal(bufferReadCopyBytes(buffer), 0);
});

test('a read WebGL refuses goes to the GPU as before and fills nothing', () => {
  const buffer = vertexBuffer(noise(64));
  buffer.getBufferData(new Uint8Array(64));
  // Cesium's checks pass it (a length in bytes) but WebGL counts elements.
  const got = new Float32Array(4).fill(5);
  buffer.getBufferData(got, 0, 0, 8);
  assert.equal(bufferGl(buffer).reads, 2);
  assert.equal(bufferGl(buffer).error, WebGLConstants.INVALID_VALUE);
  assert.deepEqual(got, new Float32Array(4).fill(5));
});

test('a first read the GPU fails keeps no copy: the caller’s array is left as it was, and the next read is the GPU’s', () => {
  const bytes = noise(64);
  const buffer = vertexBuffer(bytes);
  const gl = bufferGl(buffer);
  // The copy's read and the read as before both fail, as the same read would.
  gl.failReads = 2;
  const got = new Uint8Array(64).fill(3);
  buffer.getBufferData(got);
  assert.deepEqual(got, new Uint8Array(64).fill(3));
  assert.equal(gl.error, WebGLConstants.OUT_OF_MEMORY);
  assert.equal(bufferReadCopyBytes(buffer), 0);
  gl.error = 0;
  // Read again, it is read from the GPU, and kept from then on.
  buffer.getBufferData(got);
  assert.deepEqual(got, bytes);
  assert.equal(bufferReadCopyBytes(buffer), 64);
  const reads = gl.reads;
  buffer.getBufferData(got);
  assert.equal(gl.reads, reads);
});

test('a read Cesium refuses throws as before, and the buffer keeps its own context', () => {
  const buffer = vertexBuffer(noise(64));
  const gl = bufferGl(buffer);
  assert.throws(
    () => buffer.getBufferData(new Uint8Array(8), 60),
    Cesium.DeveloperError,
  );
  assert.equal(bufferGl(buffer), gl);
  assert.equal(gl.reads, 0);
});

test('a lost context is read as before, and no copy is taken', () => {
  const buffer = vertexBuffer(noise(64));
  bufferGl(buffer).lost = true;
  const got = new Uint8Array(64).fill(3);
  buffer.getBufferData(got);
  buffer.getBufferData(got);
  assert.equal(bufferGl(buffer).reads, 2);
  assert.equal(bufferReadCopyBytes(buffer), 0);
  assert.deepEqual(got, new Uint8Array(64).fill(3));
});

test('a pixel buffer, which the GPU writes, is always read from the GPU', () => {
  const pixels = Buffer.createPixelBuffer({
    context: fakeContext(),
    sizeInBytes: 16,
    usage: BufferUsage.DYNAMIC_READ,
  });
  for (let i = 0; i < 3; i++) pixels.getBufferData(new Uint8Array(16));
  assert.equal(bufferGl(pixels).reads, 3);
  assert.equal(bufferReadCopyBytes(pixels), 0);
});

test('installing again changes nothing', () => {
  const methods = {
    getBufferData: Buffer.prototype.getBufferData,
    copyFromArrayView: Buffer.prototype.copyFromArrayView,
    copyFromBuffer: Buffer.prototype.copyFromBuffer,
    destroy: Buffer.prototype.destroy,
  };
  for (const [name, method] of Object.entries(methods))
    assert.notEqual(method, CESIUM_METHODS[name], `${name} patched`);
  keepBufferReadCopies(Cesium);
  keepBufferReadCopies({ Buffer });
  for (const [name, method] of Object.entries(methods))
    assert.equal(Buffer.prototype[name], method, name);
  const buffer = vertexBuffer(noise(64));
  for (let i = 0; i < 10; i++) buffer.getBufferData(new Uint8Array(64));
  assert.equal(bufferGl(buffer).reads, 1);
  buffer.copyFromArrayView(new Uint8Array(4), 0);
  buffer.getBufferData(new Uint8Array(64));
  assert.equal(bufferGl(buffer).reads, 2);
});

// What the copies rely on, in the installed Cesium.
const require = createRequire(import.meta.url);
const ENGINE = path.join(
  path.dirname(require.resolve('@cesium/engine/package.json')),
  'Source',
);
const engineFiles = (dir = ENGINE) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return engineFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
const inEngine = (file) =>
  path.relative(ENGINE, file).split(path.sep).join('/');

test('Cesium writes a buffer’s contents only through Buffer, and reads it back only in getBufferData', () => {
  const found = new Map();
  // WebGL's calls that write or read a buffer, `readPixels` on a context
  // (Context#readPixels reads into an array), and Buffer's own WebGL buffer.
  const CALLS =
    /(?:\.(bufferData|bufferSubData|copyBufferSubData|getBufferSubData|beginTransformFeedback|bindBufferBase|bindBufferRange|_getBuffer)|\bgl\.(readPixels))\(/g;
  for (const file of engineFiles()) {
    if (file.includes(`${path.sep}ThirdParty${path.sep}`)) continue;
    for (const [, call, glCall] of fs
      .readFileSync(file, 'utf8')
      .matchAll(CALLS)) {
      const where = `${inEngine(file)} ${call ?? glCall}`;
      found.set(where, (found.get(where) ?? 0) + 1);
    }
  }
  assert.deepEqual(Object.fromEntries([...found].sort()), {
    // Context#readPixels into an array, and #readPixelsToPBO into a pixel
    // buffer it makes.
    'Renderer/Context.js readPixels': 2,
    // The constructor, copyFromArrayView, copyFromBuffer, getBufferData.
    'Renderer/Buffer.js bufferData': 1,
    'Renderer/Buffer.js bufferSubData': 1,
    'Renderer/Buffer.js copyBufferSubData': 1,
    'Renderer/Buffer.js getBufferSubData': 1,
    // Binding only, to point attributes and indices at it.
    'Renderer/VertexArray.js _getBuffer': 2,
  });
  const context = fs.readFileSync(
    path.join(ENGINE, 'Renderer/Context.js'),
    'utf8',
  );
  assert.match(
    context,
    /const pixels = Buffer\.createPixelBuffer\(\{[\s\S]{0,400}?pixels\._bind\(\);\s*gl\.readPixels\(/,
    'readPixels writes only a pixel buffer of its own',
  );
  const vertexArray = fs.readFileSync(
    path.join(ENGINE, 'Renderer/VertexArray.js'),
    'utf8',
  );
  for (const [, line] of vertexArray.matchAll(/^(.*_getBuffer\(\).*)$/gm))
    assert.match(line, /gl\.bindBuffer\(gl\.(ARRAY|ELEMENT_ARRAY)_BUFFER, /);
});

test('Buffer has no other methods, and getBufferData calls its context only to bind and read', () => {
  const source = fs.readFileSync(
    path.join(ENGINE, 'Renderer/Buffer.js'),
    'utf8',
  );
  const methods = [...source.matchAll(/^Buffer\.prototype\.(\w+) = function/gm)]
    .map(([, name]) => name)
    .sort();
  assert.deepEqual(methods, [
    '_bind',
    '_getBuffer',
    '_unBind',
    'copyFromArrayView',
    'copyFromBuffer',
    'destroy',
    'getBufferData',
    'isDestroyed',
  ]);
  const read = source.slice(
    source.indexOf('Buffer.prototype.getBufferData = function'),
  );
  const body = read.slice(0, read.indexOf('\n};'));
  assert.deepEqual(
    [...body.matchAll(/\bgl\.(\w+)\(/g)].map(([, call]) => call),
    ['bindBuffer', 'getBufferSubData', 'bindBuffer'],
  );
  assert.equal(body.match(/this\._gl\b/g).length, 1);
  assert.match(
    body,
    /gl\.getBufferSubData\(\s*target,\s*sourceOffset,\s*arrayView,\s*destinationOffset,\s*length,?\s*\)/,
  );
  // Each Buffer makes a WebGL buffer of its own.
  assert.match(source, /const buffer = gl\.createBuffer\(\);/);
});
