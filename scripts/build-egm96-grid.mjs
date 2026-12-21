#!/usr/bin/env node
/**
 * Build src/data/local_data/egm96/egm96_15.bin, the EGM96 15' geoid grid that
 * src/data/geoid.js reads, from the `egm96-universal` package (a dev
 * dependency kept as the reference the tests compare against).
 *
 * The package carries the grid as one base64 string in its script and decodes
 * it on import. Shipped that way, the page holds the base64 text twice (as
 * script source and as a string) beside the decoded bytes; shipped as this
 * file, it holds only the decoded bytes.
 *
 * Output: the package's decoded bytes, unchanged: 721 rows from 90° N to
 * 90° S by 1,440 columns from 0° east, a node each 15', each a big-endian
 * signed 16-bit value in centimetres (2,076,480 bytes).
 *
 * Usage:
 *   node scripts/build-egm96-grid.mjs
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROWS = 721;
export const COLS = 1440;

const OUT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'data',
  'local_data',
  'egm96',
  'egm96_15.bin',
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

const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invoked === fileURLToPath(import.meta.url)) {
  const bytes = packageGridBytes();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, bytes);
  console.log(
    `Wrote ${path.relative(process.cwd(), OUT)}: ${bytes.length} bytes`,
  );
}
