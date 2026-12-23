/**
 * @module render/cesium/bufferReadCopies
 * @description Vertex and index buffers Cesium reads back from the GPU, each
 * read back once and kept.
 *
 * A 3D tileset here keeps no copy of its tiles' geometry (`enablePick` off:
 * on, it would keep one of every tile it loads). So each height read over 3D
 * tiles (`Scene#getHeight`, a follow of `Scene#updateHeight` after a tile
 * loads under it, the camera's own ground read in `Scene.initializeFrame`)
 * picks the tiles under the point (`Cesium3DTileset#pick`, `pickModel`) and
 * reads their positions and indices back (`Buffer#getBufferData`, WebGL's
 * `getBufferSubData`), which waits for the GPU each time, a few milliseconds
 * however small the buffer. The same few buffers are read again and again:
 * zooming over an airport for 10 s read 20 buffers 328 times.
 *
 * Here the first read of a vertex or index buffer takes the whole buffer into
 * a copy, and every read after fills the caller's array from it. Cesium's own
 * `getBufferData` still runs, its checks and its bindings too; only the
 * `getBufferSubData` it calls is answered from the copy, by WebGL's rules
 * (offsets and length in the array's elements, a length of 0 to the array's
 * end). A same-type copy keeps every bit, NaNs' too. A read WebGL would
 * refuse, and any read on a lost context, goes to the GPU as before. The
 * one read that differs: once a lost context is restored, a buffer made
 * before the loss is gone and its read fills nothing, where its copy still
 * answers. Cesium handles neither loss nor restore, and draws nothing of
 * those buffers again.
 *
 * Cesium writes a buffer's contents only through `copyFromArrayView` and
 * `copyFromBuffer`, which drop the buffer's copy, as `destroy` does; it has
 * no transform feedback, and the one buffer the GPU writes (a pixel buffer
 * `readPixels` fills) is never copied. `bufferReadCopies.test.mjs` fails
 * when the installed Cesium writes a buffer any other way. Copies are kept
 * by buffer, so one goes with its buffer; only buffers read get one, and
 * each is the buffer's size. A read of the same range into the same type of
 * array as the buffer's last allocates nothing.
 *
 * Installed once per page by `createApplicationViewer`; installing again
 * does nothing.
 */
import { bufferGl, bufferTarget, setBufferGl } from './internals.js';

/** WebGL's `ARRAY_BUFFER`: a vertex buffer. */
const ARRAY_BUFFER = 0x8892;
/** WebGL's `ELEMENT_ARRAY_BUFFER`: an index buffer. */
const ELEMENT_ARRAY_BUFFER = 0x8893;
/** The largest GLuint; WebGL wraps a larger length, so it is left to WebGL. */
const MAX_GLUINT = 0xffffffff;

/**
 * Each read buffer's copy: its bytes, and a view of them as the last read's
 * array type and range, kept so the same read makes no view again.
 * @type {WeakMap<object, {bytes: Uint8Array, view: ArrayBufferView|null, viewOffset: number}>}
 */
const copies = new WeakMap();
/** The Buffer prototypes already patched. */
const patched = new WeakSet();

// The buffer whose `getBufferData` is running, and its own context.
let reading = null;
let readingGl = null;

/**
 * What a buffer's `getBufferData` calls in place of its context: binding
 * goes to the context; the read is answered from the copy where it can be.
 */
const answeringGl = {
  bindBuffer(target, buffer) {
    readingGl.bindBuffer(target, buffer);
  },
  getBufferSubData(
    target,
    srcByteOffset,
    dstBuffer,
    dstOffset = 0,
    length = 0,
  ) {
    if (!answerFromCopy(target, srcByteOffset, dstBuffer, dstOffset, length))
      readingGl.getBufferSubData(
        target,
        srcByteOffset,
        dstBuffer,
        dstOffset,
        length,
      );
  },
};

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/**
 * Fill `dstBuffer` as WebGL's `getBufferSubData` would from the buffer being
 * read, from its copy (taking the copy on its first read). False, having done
 * nothing, for a read WebGL would refuse or one that is not plain.
 */
function answerFromCopy(target, srcByteOffset, dstBuffer, dstOffset, length) {
  if (readingGl.isContextLost() || !ArrayBuffer.isView(dstBuffer)) return false;
  if (!isCount(srcByteOffset) || !isCount(dstOffset)) return false;
  if (!isCount(length) || length > MAX_GLUINT) return false;
  const isDataView = dstBuffer instanceof DataView;
  const elementSize = isDataView ? 1 : dstBuffer.BYTES_PER_ELEMENT;
  const dstLength = isDataView ? dstBuffer.byteLength : dstBuffer.length;
  if (dstOffset > dstLength) return false;
  const count = length === 0 ? dstLength - dstOffset : length;
  if (dstOffset + count > dstLength) return false;
  const size = reading.sizeInBytes;
  if (srcByteOffset + count * elementSize > size) return false;
  if (count === 0) return true;
  let copy = copies.get(reading);
  if (copy === undefined) {
    const bytes = new Uint8Array(size);
    readingGl.getBufferSubData(target, 0, bytes);
    // A read WebGL failed (it says so only by its error flag) filled nothing:
    // no copy is kept, and the caller's read goes to the GPU as before, so it
    // fails as it would have and a later read is tried again. (The flag read
    // here is one Cesium reads only when validating.)
    if (typeof readingGl.getError === 'function' && readingGl.getError() !== 0)
      return false;
    copy = { bytes, view: null, viewOffset: 0 };
    copies.set(reading, copy);
  }
  if (!isDataView && srcByteOffset % elementSize === 0) {
    let view = copy.view;
    if (
      view === null ||
      view.constructor !== dstBuffer.constructor ||
      copy.viewOffset !== srcByteOffset ||
      view.length !== count
    ) {
      view = new dstBuffer.constructor(copy.bytes.buffer, srcByteOffset, count);
      copy.view = view;
      copy.viewOffset = srcByteOffset;
    }
    dstBuffer.set(view, dstOffset);
    return true;
  }
  // A DataView, or a range not on the array type's alignment: byte for byte.
  const byteCount = count * elementSize;
  new Uint8Array(
    dstBuffer.buffer,
    dstBuffer.byteOffset + dstOffset * elementSize,
    byteCount,
  ).set(copy.bytes.subarray(srcByteOffset, srcByteOffset + byteCount));
  return true;
}

/**
 * Keep a copy of each vertex and index buffer after its first read back
 * (`Buffer#getBufferData`) and fill later reads from it; see the module's
 * description. Patches `Buffer.prototype` for good; again does nothing.
 * @param {{Buffer: Function}} cesium The Cesium namespace.
 */
export function keepBufferReadCopies({ Buffer }) {
  const proto = Buffer.prototype;
  if (patched.has(proto)) return;
  patched.add(proto);
  const read = proto.getBufferData;
  const writeArray = proto.copyFromArrayView;
  const writeBuffer = proto.copyFromBuffer;
  const destroy = proto.destroy;

  proto.getBufferData = function getBufferData() {
    const target = bufferTarget(this);
    const gl = bufferGl(this);
    if (
      (target !== ARRAY_BUFFER && target !== ELEMENT_ARRAY_BUFFER) ||
      reading !== null ||
      typeof gl?.getBufferSubData !== 'function' ||
      typeof gl.isContextLost !== 'function'
    )
      return read.apply(this, arguments);
    reading = this;
    readingGl = gl;
    setBufferGl(this, answeringGl);
    try {
      return read.apply(this, arguments);
    } finally {
      setBufferGl(this, gl);
      reading = null;
      readingGl = null;
    }
  };
  proto.copyFromArrayView = function copyFromArrayView() {
    copies.delete(this);
    return writeArray.apply(this, arguments);
  };
  proto.copyFromBuffer = function copyFromBuffer() {
    copies.delete(this);
    return writeBuffer.apply(this, arguments);
  };
  proto.destroy = function destroyBuffer() {
    copies.delete(this);
    return destroy.apply(this, arguments);
  };
}

/**
 * The bytes of a buffer's kept copy, or 0 when it has none.
 * @param {object} buffer Cesium Buffer.
 * @returns {number}
 */
export function bufferReadCopyBytes(buffer) {
  return copies.get(buffer)?.bytes.byteLength ?? 0;
}
