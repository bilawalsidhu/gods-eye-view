/**
 * The typed-array memory code makes while it runs: each buffer a typed array
 * is made with (`new Float64Array(n)`, `Float64Array.from(...)`, `slice`),
 * each `ArrayBuffer.prototype.slice` and each `transfer`, counted by its
 * bytes. A view over a buffer already made (`subarray`, `new
 * Float64Array(buffer)`) is no new memory and is not counted.
 *
 * What a run made and still holds at its end is told apart from what it made
 * and let go: a buffer moved on (`transfer`) is empty (detached) once moved,
 * while one copied out of and dropped still holds its bytes until a
 * collection, as garbage. Every buffer made is kept here, so none is
 * collected while it is counted.
 */

const TYPES = [
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
];

const isBuffer = (value) =>
  value instanceof ArrayBuffer ||
  (typeof SharedArrayBuffer === 'function' &&
    value instanceof SharedArrayBuffer);

/**
 * Runs `run` with typed-array memory counted. Resolves `{made, result}`:
 * `made` each buffer made (`{buffer, bytes, kind}`, in order), `result` what
 * `run` returned. The globals are as they were after, whatever `run` does.
 * @template T
 * @param {() => T | Promise<T>} run
 * @returns {Promise<{made: Array<{buffer: ArrayBuffer, bytes: number, kind: string}>, result: T}>}
 */
export async function countTypedArrays(run) {
  const made = [];
  const note = (buffer, kind) => {
    if (buffer.byteLength > 0)
      made.push({ buffer, bytes: buffer.byteLength, kind });
  };
  const saved = new Map();
  for (const name of TYPES) {
    const Base = globalThis[name];
    if (typeof Base !== 'function') continue;
    saved.set(name, Base);
    // A subclass, so `array.constructor` and species (`slice`) count too.
    const Counted = class extends Base {
      constructor(...args) {
        super(...args);
        if (!isBuffer(args[0])) note(this.buffer, name);
      }
    };
    Object.defineProperty(Counted, 'name', { value: name });
    globalThis[name] = Counted;
  }
  const { slice, transfer } = ArrayBuffer.prototype;
  ArrayBuffer.prototype.slice = function countedSlice(...args) {
    const copy = slice.apply(this, args);
    note(copy, 'ArrayBuffer.slice');
    return copy;
  };
  if (typeof transfer === 'function')
    ArrayBuffer.prototype.transfer = function countedTransfer(...args) {
      const moved = transfer.apply(this, args);
      note(moved, 'ArrayBuffer.transfer');
      return moved;
    };
  try {
    const result = await run();
    return { made, result };
  } finally {
    for (const [name, Base] of saved) globalThis[name] = Base;
    ArrayBuffer.prototype.slice = slice;
    if (typeof transfer === 'function')
      ArrayBuffer.prototype.transfer = transfer;
  }
}

/** The buffers of `arrays` (typed arrays, nullish left out). */
export function buffersOf(arrays) {
  const held = new Set();
  for (const array of arrays) if (array) held.add(array.buffer);
  return held;
}

/**
 * What was made (`made`, from `countTypedArrays`) and still holds bytes but
 * is none of `held` (buffers): copies left as garbage. Bytes, and a line
 * each.
 * @param {Array<{buffer: ArrayBuffer, bytes: number, kind: string}>} made
 * @param {Set<ArrayBuffer>} held
 */
export function deadBytes(made, held) {
  let bytes = 0;
  const lines = [];
  for (const entry of made) {
    if (held.has(entry.buffer) || entry.buffer.byteLength === 0) continue;
    bytes += entry.buffer.byteLength;
    lines.push(`${entry.kind} ${entry.buffer.byteLength} B`);
  }
  return { bytes, lines };
}
