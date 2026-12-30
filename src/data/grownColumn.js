/**
 * @module grownColumn
 * @description Growing a typed-array column without leaving its old copy behind.
 *
 * A column grown by making a bigger array and copying into it leaves the old
 * array's memory held until a collection finds it: a store that doubles from
 * small to tens of thousands of rows leaves about as much again as it holds,
 * all garbage, for as long as the collector leaves it. Here the old buffer is
 * moved into the bigger one (`ArrayBuffer.prototype.transfer`), which gives
 * its memory back at once and leaves the old array empty (detached).
 */

/**
 * `array`'s values in an array of its type `length` long, the rest `fill`.
 * Where its buffer is its own (all of it, not shared, not resizable) and the
 * engine can move buffers, the buffer is moved: `array` is left empty, and
 * must not be read again. Elsewhere it is copied, as before.
 * @template {Int8Array|Uint8Array|Uint16Array|Int16Array|Int32Array|Uint32Array|Float32Array|Float64Array} T
 * @param {T} array
 * @param {number} length At least `array.length`.
 * @param {number} [fill]
 * @returns {T}
 */
export function grownColumn(array, length, fill = 0) {
  const kept = array.length;
  const buffer = array.buffer;
  let grown;
  if (
    typeof buffer.transfer === 'function' &&
    !buffer.resizable &&
    array.byteOffset === 0 &&
    array.byteLength === buffer.byteLength
  )
    grown = new array.constructor(
      buffer.transfer(length * array.BYTES_PER_ELEMENT),
    );
  else {
    grown = new array.constructor(length);
    grown.set(array);
  }
  if (fill !== 0 && length > kept) grown.fill(fill, kept);
  return grown;
}

/** Rows below which a column doubles, and the fewest it grows by after. */
export const GROWTH_MIN_ROWS = 64;

/**
 * How many rows a column of `capacity` rows that must hold `least` grows
 * to: `least` where that is more than a step past `capacity` (a fill whose
 * count is known, such as an answer's rows), else a step more. The step is
 * a sixteenth of `capacity` (at least `GROWTH_MIN_ROWS` rows; below that, the
 * column doubles). A column grown a row at a time holds at most a sixteenth
 * (or `GROWTH_MIN_ROWS` rows) more than it uses, where doubling left up to
 * half of it empty.
 * @param {number} capacity The rows it has room for.
 * @param {number} least The rows it must hold.
 * @returns {number} At least `least`.
 */
export function grownCapacity(capacity, least) {
  const step = Math.max(
    Math.min(capacity, GROWTH_MIN_ROWS),
    Math.ceil(capacity / 16),
  );
  return Math.max(least, capacity + step);
}
