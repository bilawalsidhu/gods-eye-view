import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';

const inflate = promisify(inflateRaw);

/** A zip file that cannot be read, or whose entry is over the size allowed. */
export class ZipError extends Error {
  constructor(message = 'zip unreadable') {
    super(message);
    this.name = 'ZipError';
  }
}

/**
 * The bytes of one file in a zip: the entry named `name`, else the first.
 * Only stored and deflated entries are read, decompressed off the main
 * thread and never past `maxBytes`. Throws ZipError for anything else.
 * @param {Uint8Array} bytes the whole zip file
 * @param {{maxBytes: number, name?: string}} options
 * @returns {Promise<Uint8Array>}
 */
export async function readZipEntry(bytes, { maxBytes, name } = {}) {
  const fail = () => {
    throw new ZipError();
  };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 30 || view.getUint32(0, true) !== 0x04034b50) fail();
  // The central directory has the sizes; a local header may leave them 0.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 0x10015); i--)
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) fail();
  const entries = view.getUint16(eocd + 10, true);
  let dir = view.getUint32(eocd + 16, true);
  let found = -1;
  for (let n = 0; n < Math.max(1, entries); n++) {
    if (dir + 46 > bytes.length || view.getUint32(dir, true) !== 0x02014b50)
      fail();
    const nameLength = view.getUint16(dir + 28, true);
    if (dir + 46 + nameLength > bytes.length) fail();
    const entryName = new TextDecoder().decode(
      bytes.subarray(dir + 46, dir + 46 + nameLength),
    );
    if (name === undefined || entryName === name) {
      found = dir;
      break;
    }
    dir +=
      46 +
      nameLength +
      view.getUint16(dir + 30, true) +
      view.getUint16(dir + 32, true);
  }
  if (found < 0) fail();
  const method = view.getUint16(found + 10, true);
  const compressed = view.getUint32(found + 20, true);
  const local = view.getUint32(found + 42, true);
  if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50)
    fail();
  const start =
    local +
    30 +
    view.getUint16(local + 26, true) +
    view.getUint16(local + 28, true);
  if (start + compressed > bytes.length) fail();
  const data = bytes.subarray(start, start + compressed);
  if (method === 0) return data.length > maxBytes ? fail() : data;
  if (method !== 8) fail();
  try {
    return await inflate(data, { maxOutputLength: maxBytes });
  } catch {
    return fail();
  }
}
