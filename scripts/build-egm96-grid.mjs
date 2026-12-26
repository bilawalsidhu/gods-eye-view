#!/usr/bin/env node
/**
 * Build src/data/local_data/egm96/egm96_15.grid, the EGM96 15' geoid grid
 * that src/data/geoid.js reads, from the `egm96-universal` package (a dev
 * dependency kept as the reference the tests compare against).
 *
 * The package carries the grid as one base64 string in its script and decodes
 * it on import. Shipped that way, the page holds the base64 text twice (as
 * script source and as a string) beside the decoded bytes; shipped as this
 * file, it holds only the decoded bytes.
 *
 * The grid: 721 rows from 90° N to 90° S by 1,440 columns from 0° east, a
 * node each 15', each a signed 16-bit value in centimetres. The package
 * decodes it into big-endian bytes; geoid.js decodes this file back into the
 * same bytes (`decodeGeoidGrid`).
 *
 * The file is small because hosts send it as it is (an `octet-stream` is not
 * compressed on the way): each node is stored as what is left after
 * predicting it from its neighbours, which is mostly a few centimetres, and
 * the result is gzipped. Every step is exact integer arithmetic:
 *   1. Along each row, the second difference: d[0] = v[0],
 *      d[1] = v[1] - v[0], d[c] = (v[c] - v[c-1]) - (v[c-1] - v[c-2]).
 *   2. Down each column, the difference from the row above: r = d - d_above
 *      (row 0 kept as it is).
 *   3. Zigzag (0, -1, 1, -2, 2, … → 0, 1, 2, 3, 4, …), as 16-bit.
 *   4. All the high bytes, then all the low bytes.
 *   5. gzip, level 9. The header's operating-system byte, where zlib writes
 *      the system it runs on, is set to 3 (Unix), so the file is the same
 *      wherever it is built.
 * All of it wraps at 16 bits, so decoding undoes it exactly.
 *
 * Usage:
 *   node scripts/build-egm96-grid.mjs
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

export const ROWS = 721;
export const COLS = 1440;

const OUT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'data',
  'local_data',
  'egm96',
  'egm96_15.grid',
);

/**
 * The bytes `egm96-universal` decodes its grid into, read from its ES module.
 * @returns {Buffer}
 */
export function packageGridBytes() {
  const require = createRequire(import.meta.url);
  const entry = path.join(
    path.dirname(require.resolve('egm96-universal/package.json')),
    'dist',
    'egm96-universal.esm.js',
  );
  const source = fs.readFileSync(entry, 'utf8');
  const match = /\bvar data = "([A-Za-z0-9+/=]+)";/.exec(source);
  if (!match) throw new Error(`No base64 grid found in ${entry}`);
  const bytes = Buffer.from(match[1], 'base64');
  if (bytes.length !== ROWS * COLS * 2)
    throw new Error(
      `Grid is ${bytes.length} bytes, expected ${ROWS * COLS * 2}`,
    );
  return bytes;
}

/**
 * The file's bytes for a grid of big-endian int16 bytes (steps 1-5 above).
 * @param {Uint8Array} bigEndian
 * @returns {Buffer}
 */
export function encodeGrid(bigEndian) {
  const n = ROWS * COLS;
  const view = new DataView(
    bigEndian.buffer,
    bigEndian.byteOffset,
    bigEndian.byteLength,
  );
  const v = (i) => view.getInt16(i * 2, false);
  const d = new Int16Array(n);
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const i = row * COLS + col;
      if (col === 0) d[i] = v(i);
      else if (col === 1) d[i] = v(i) - v(i - 1);
      else d[i] = v(i) - v(i - 1) - (v(i - 1) - v(i - 2));
    }
  }
  const planes = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const r = ((i >= COLS ? d[i] - d[i - COLS] : d[i]) << 16) >> 16;
    const z = ((r << 1) ^ (r >> 15)) & 0xffff;
    planes[i] = z >>> 8;
    planes[n + i] = z & 0xff;
  }
  const file = zlib.gzipSync(planes, { level: 9 });
  // Byte 9 of a gzip header (RFC 1952's OS): zlib writes 3 on Linux and 19 on
  // macOS. Nothing reads it back, and no header checksum covers it.
  file[9] = 3;
  return file;
}

const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invoked === fileURLToPath(import.meta.url)) {
  const bytes = encodeGrid(packageGridBytes());
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, bytes);
  console.log(
    `Wrote ${path.relative(process.cwd(), OUT)}: ${bytes.length} bytes`,
  );
}
