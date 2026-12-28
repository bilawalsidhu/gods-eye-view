#!/usr/bin/env node
/**
 * half-view-sheets.mjs: writes each view sheet's half-size copy, the image a
 * device short of memory draws in its place (`public/sprites/README.md`).
 *
 * Each texel of the copy is its 2 × 2 block of the sheet: colour averaged by
 * alpha, alpha averaged plainly, rounded half up, and black where the block
 * is transparent. The copy is lossless WebP that keeps the colour under alpha
 * 0, written beside the sheet as `<sheet>-half.webp`, and read back to check
 * it holds exactly those texels.
 *
 * Run:  node scripts/half-view-sheets.mjs [<sheet.webp> ...]
 * With no sheet named, every `public/sprites/*-views.webp`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

/** The sheet's pixels, RGBA. */
async function rgba(file) {
  const { data, info } = await sharp(file)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** The half-size copy of RGBA pixels with an even width and height. */
export function halve({ data, width, height }) {
  if (width % 2 || height % 2)
    throw new Error(`sheet is ${width}×${height} px, not even`);
  const w = width / 2;
  const h = height / 2;
  const out = Buffer.alloc(w * h * 4);
  const stride = width * 4;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // The block's four texels: top left, top right, bottom left, bottom right.
      const a = 2 * y * stride + 8 * x;
      const b = a + 4;
      const c = a + stride;
      const d = c + 4;
      const alpha = data[a + 3] + data[b + 3] + data[c + 3] + data[d + 3];
      const o = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) {
        const sum =
          data[a + k] * data[a + 3] +
          data[b + k] * data[b + 3] +
          data[c + k] * data[c + 3] +
          data[d + k] * data[d + 3];
        out[o + k] = alpha === 0 ? 0 : Math.round(sum / alpha);
      }
      out[o + 3] = Math.round(alpha / 4);
    }
  return { data: out, width: w, height: h };
}

/**
 * Where the copy of the sheet at `file` goes: beside it, `-half` before its
 * `.webp`. A file named anything but `.webp` is refused, so the copy is never
 * written over its sheet.
 */
export function halfPath(file) {
  if (!/\.webp$/.test(file))
    throw new Error(`${file} is not a .webp view sheet`);
  const out = file.replace(/\.webp$/, '-half.webp');
  if (path.resolve(out) === path.resolve(file))
    throw new Error(`${file}'s copy would be written over it`);
  return out;
}

async function main() {
  const dir = path.resolve('public/sprites');
  const named = process.argv.slice(2);
  const sheets = named.length
    ? named
    : fs
        .readdirSync(dir)
        .filter((name) => /-views\.webp$/.test(name))
        .map((name) => path.join(dir, name));
  for (const file of sheets) {
    const out = halfPath(file);
    const half = halve(await rgba(file));
    await sharp(half.data, {
      raw: { width: half.width, height: half.height, channels: 4 },
    })
      .webp({ lossless: true, exact: true, effort: 6 })
      .toFile(out);
    const back = await rgba(out);
    if (!back.data.equals(half.data))
      throw new Error(`${out} does not read back as written`);
    console.log(`wrote ${out} ${half.width}×${half.height}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
