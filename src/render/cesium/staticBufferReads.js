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
 * writes itself, and dynamic buffers are always read from the GPU. A read
 * outside the buffer or the array goes to WebGL as before, with its error.
 */
import { staticBufferSize } from './internals.js';

/** Marks a `Buffer` prototype that already reads through the kept copies. */
const INSTALLED = Symbol.for('staticBufferReads');

/** Each kept buffer's whole contents. @type {WeakMap<object, Uint8Array>} */
const copies = new WeakMap();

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
    const kept = staticBufferSize(this);
    if (!kept || !ArrayBuffer.isView(arrayView))
      return read.call(
        this,
        arrayView,
        sourceOffset,
        destinationOffset,
        length,
      );
    const from = sourceOffset ?? 0;
    const to = destinationOffset ?? 0;
    const size = arrayView.BYTES_PER_ELEMENT ?? 1;
    const elements = arrayView.byteLength / size;
    const count = length ? length : elements - to;
    const bytes = count * size;
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      !Number.isInteger(count) ||
      from < 0 ||
      to < 0 ||
      count < 0 ||
      to + count > elements ||
      from + bytes > kept
    )
      return read.call(
        this,
        arrayView,
        sourceOffset,
        destinationOffset,
        length,
      );
    let copy = copies.get(this);
    if (!copy) {
      copy = new Uint8Array(kept);
      read.call(this, copy, 0, 0, kept);
      copies.set(this, copy);
    }
    new Uint8Array(
      arrayView.buffer,
      arrayView.byteOffset + to * size,
      bytes,
    ).set(copy.subarray(from, from + bytes));
  };

  proto.copyFromArrayView = function (...args) {
    copies.delete(this);
    return copyFromArrayView.apply(this, args);
  };

  if (typeof copyFromBuffer === 'function')
    proto.copyFromBuffer = function (...args) {
      copies.delete(this);
      return copyFromBuffer.apply(this, args);
    };

  proto.destroy = function (...args) {
    copies.delete(this);
    return destroy.apply(this, args);
  };

  Object.defineProperty(proto, INSTALLED, { value: true });
}
