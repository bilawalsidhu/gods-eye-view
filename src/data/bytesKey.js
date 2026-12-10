/**
 * Bytes as a short key: their length and FNV-1a 32-bit hash. Two different
 * byte runs sharing one is possible but rare.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesKey(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return `${bytes.length}:${hash >>> 0}`;
}
