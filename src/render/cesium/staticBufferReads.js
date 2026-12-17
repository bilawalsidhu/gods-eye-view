/**
 * @module render/cesium/staticBufferReads
 * @description Reads of a static vertex or index buffer's contents answered
 * from a copy kept in memory, so the GPU is waited on once per buffer instead
 * of on every read.
 *
 * Cesium reads a model's vertices and indices back from the GPU
 * (`Buffer#getBufferData`, WebGL 2's `getBufferSubData`) whenever it casts a
 * ray at a model it keeps no copy of: the ground height under the camera over
 * 3D tiles, read on frames the camera moves, and again when a tile under it
 * loads. Each read waits for the GPU to finish all the work queued before it.
 * The same tiles are read frame after frame while the camera moves over them.
 *
 * The first read of a buffer copies all of it; every later read copies from
 * that copy, the same bytes, as long as nothing has written to the buffer
 * since. Only buffers whose contents change through `Buffer` alone are kept:
 * vertex and index buffers made `STATIC_DRAW`. A write through
 * `copyFromArrayView` or `copyFromBuffer` drops the copy, as does `destroy`,
 * so the next read waits for the GPU again. Pixel buffers, which the GPU
 * writes itself, and dynamic buffers are always read from the GPU.
 *
 * Every read is checked as `Buffer#getBufferData` checks it (the same call,
 * on a stand-in context), so a read it refuses throws as before; a read
 * outside the buffer or the array goes to WebGL as before, with its error.
 * While a context is lost nothing is read from a copy or copied, and the
 * copies of its buffers are dropped when it is lost and when it is restored;
 * a buffer whose handle its context does not hold (one made before a
 * restore) is never copied, its reads failing as they did.
 * The copies held come to at most `KEPT_BYTES_CAP` bytes: past it the copy
 * read longest ago is dropped (its buffer is then read from the GPU again),
 * and a buffer larger than that is never copied.
 */
import {
  bufferContext,
  bufferHandle,
  bufferOnContext,
  staticBufferSize,
} from './internals.js';

/** The most bytes of copies held at once, over every context. */
export const KEPT_BYTES_CAP = 32 * 1024 * 1024;

/** Marks a `Buffer` prototype that already reads through the kept copies. */
const INSTALLED = Symbol.for('staticBufferReads');

/**
 * Each kept buffer's whole contents, with the context and WebGL buffer they
 * were read from, read longest ago first.
 * @type {Map<object, {copy: Uint8Array, gl: object, handle: object}>}
 */
const kept = new Map();
let keptBytes = 0;
/** Contexts whose loss and restore drop their copies. */
const watched = new WeakSet();

/** A context answering `Buffer#getBufferData`'s calls without the GPU. */
const NO_GPU = Object.freeze({
  bindBuffer() {},
  getBufferSubData() {},
});

function drop(buffer) {
  const entry = kept.get(buffer);
  if (!entry) return;
  kept.delete(buffer);
  keptBytes -= entry.copy.byteLength;
}

function dropContext(gl) {
  for (const [buffer, entry] of kept) if (entry.gl === gl) drop(buffer);
}

/** Drop a context's copies whenever it is lost or restored. */
function watch(gl) {
  if (watched.has(gl)) return;
  watched.add(gl);
  const canvas = gl.canvas;
  if (typeof canvas?.addEventListener !== 'function') return;
  canvas.addEventListener('webglcontextlost', () => dropContext(gl));
  canvas.addEventListener('webglcontextrestored', () => dropContext(gl));
}

const lost = (gl) => gl?.isContextLost?.() === true;

/**
 * Whether `buffer`'s WebGL buffer is one its context holds now. A buffer made
 * before a restore keeps a handle the restored context does not know, while
 * the context is not lost: reading it fails (an INVALID_OPERATION) and leaves
 * the array untouched. Without `isBuffer` to ask, it is not taken as known.
 */
const live = (gl, buffer) =>
  typeof gl?.isBuffer === 'function' && gl.isBuffer(bufferHandle(buffer));

/**
 * Whether WebGL refuses a read into `view` itself: an array over a resizable
 * or growable buffer (`getBufferSubData` throws a TypeError for it).
 */
const resizable = (view) =>
  view.buffer?.resizable === true || view.buffer?.growable === true;

/** WebGL's error flag, read (and so cleared), or 0 without one to read. */
const glError = (gl) =>
  typeof gl?.getError === 'function' ? gl.getError() : 0;

/**
 * What the copies hold now: how many buffers and bytes.
 * @returns {{buffers: number, bytes: number}}
 */
export function keptBufferReads() {
  return { buffers: kept.size, bytes: keptBytes };
}

/**
 * Read `buffer`'s contents through kept copies from now on (see the module),
 * for every buffer of this Cesium. Once per Cesium: a second call does
 * nothing.
 * @param {{Buffer: Function}} cesium The Cesium namespace.
 */
export function keepStaticBufferReads({ Buffer }) {
  const proto = Buffer?.prototype;
  if (!proto || typeof proto.getBufferData !== 'function' || proto[INSTALLED])
    return;
  const read = proto.getBufferData;
  const copyFromArrayView = proto.copyFromArrayView;
  const copyFromBuffer = proto.copyFromBuffer;
  const destroy = proto.destroy;

  /**
   * `getBufferSubData(target, sourceOffset, arrayView, destinationOffset,
   * length)` from the kept copy: `length` elements of `arrayView` (all from
   * `destinationOffset` on when 0 or left out), from `sourceOffset` bytes.
   */
  proto.getBufferData = function getBufferData(
    arrayView,
    sourceOffset,
    destinationOffset,
    length,
  ) {
    const size = staticBufferSize(this);
    const gl = bufferContext(this);
    if (
      !size ||
      size > KEPT_BYTES_CAP ||
      !ArrayBuffer.isView(arrayView) ||
      resizable(arrayView) ||
      lost(gl)
    ) {
      if (size && lost(gl)) dropContext(gl);
      return read.call(
        this,
        arrayView,
        sourceOffset,
        destinationOffset,
        length,
      );
    }
    // Cesium's own checks of the read, on a context that reads nothing.
    read.call(
      bufferOnContext(this, NO_GPU),
      arrayView,
      sourceOffset,
      destinationOffset,
      length,
    );
    const from = sourceOffset ?? 0;
    const to = destinationOffset ?? 0;
    const element = arrayView.BYTES_PER_ELEMENT ?? 1;
    const elements = arrayView.byteLength / element;
    const count = length ? length : elements - to;
    const bytes = count * element;
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      !Number.isInteger(count) ||
      from < 0 ||
      to < 0 ||
      count < 0 ||
      to + count > elements ||
      from + bytes > size
    )
      return read.call(
        this,
        arrayView,
        sourceOffset,
        destinationOffset,
        length,
      );
    let entry = kept.get(this);
    // A copy is the buffer's only while it has the handle and context the
    // copy was read from, and the context still holds that handle; else it
    // is dropped, and the read goes to WebGL.
    if (
      entry &&
      (entry.gl !== gl ||
        entry.handle !== bufferHandle(this) ||
        !live(gl, this))
    ) {
      drop(this);
      return read.call(
        this,
        arrayView,
        sourceOffset,
        destinationOffset,
        length,
      );
    }
    if (entry) {
      // Read longest ago is dropped first: this one is now the latest.
      kept.delete(this);
      kept.set(this, entry);
    } else {
      // Only a read that can succeed is copied.
      if (!live(gl, this))
        return read.call(
          this,
          arrayView,
          sourceOffset,
          destinationOffset,
          length,
        );
      // An error raised before or by the read: it is not copied. Only a
      // buffer's first read asks. Asking clears WebGL's error flag, and a
      // read that failed once is tried again on the next read: in the app
      // nothing reads WebGL's errors (Cesium calls getError only in
      // Context's throwOnError, when throwOnWebGLError is on, which the app
      // never sets; neither it nor Core calls getError), so the difference
      // shows only under that debugging switch.
      const earlier = glError(gl);
      const copy = new Uint8Array(size);
      read.call(this, copy, 0, 0, size);
      const failed = glError(gl);
      // Lost during the read: what came back is not the buffer's.
      if (earlier || failed || lost(gl) || !live(gl, this)) {
        if (lost(gl)) dropContext(gl);
        return read.call(
          this,
          arrayView,
          sourceOffset,
          destinationOffset,
          length,
        );
      }
      watch(gl);
      entry = { copy, gl, handle: bufferHandle(this) };
      kept.set(this, entry);
      keptBytes += size;
      for (const [buffer] of kept) {
        if (keptBytes <= KEPT_BYTES_CAP || buffer === this) break;
        drop(buffer);
      }
    }
    new Uint8Array(
      arrayView.buffer,
      arrayView.byteOffset + to * element,
      bytes,
    ).set(entry.copy.subarray(from, from + bytes));
  };

  proto.copyFromArrayView = function (...args) {
    drop(this);
    return copyFromArrayView.apply(this, args);
  };

  if (typeof copyFromBuffer === 'function')
    proto.copyFromBuffer = function (...args) {
      drop(this);
      return copyFromBuffer.apply(this, args);
    };

  proto.destroy = function (...args) {
    drop(this);
    return destroy.apply(this, args);
  };

  Object.defineProperty(proto, INSTALLED, { value: true });
}
