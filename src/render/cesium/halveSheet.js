/**
 * Halving a view sheet's pixels for a device short of memory.
 *
 * Each texel of the half-size sheet is its 2 × 2 block of the whole sheet,
 * with colour averaged by alpha and alpha averaged plainly. A sheet's
 * transparent pixels are black, so a plain average of colour (what
 * `createImageBitmap`'s `resizeWidth` does, whatever its `premultiplyAlpha`)
 * darkens every edge texel by the transparent pixels around it, and drawn
 * magnified that is a dark outline round each view.
 *
 * The sheet is read a strip of rows at a time through a small 2D canvas, so
 * the whole sheet's pixels are never copied out at once, and the work yields
 * between strips.
 */

/**
 * Rows of the half-size sheet made per strip: a 4096 px wide sheet reads
 * 128 source rows (2 MiB) a strip.
 */
export const HALVE_STRIP_ROWS = 64;

/**
 * Halve `rows` rows of the output from `2 * rows` rows of RGBA source pixels.
 * @param {Uint8ClampedArray|Uint8Array} source RGBA, straight alpha,
 *   `sourceWidth` pixels a row, at least `2 * rows` rows.
 * @param {number} sourceWidth Even.
 * @param {number} rows Output rows to make.
 * @param {Uint8Array} out The half-size sheet, `channels` bytes a texel.
 * @param {number} outRow The first output row to write.
 * @param {2|4} channels 2: luminance (from red) and alpha; 4: RGBA.
 */
export function halveRows(source, sourceWidth, rows, out, outRow, channels) {
  const width = sourceWidth >> 1;
  const stride = sourceWidth * 4;
  for (let y = 0; y < rows; y++) {
    const top = 2 * y * stride;
    const bottom = top + stride;
    let o = (outRow + y) * width * channels;
    for (let x = 0; x < width; x++) {
      const a = top + 8 * x;
      const b = a + 4;
      const c = bottom + 8 * x;
      const d = c + 4;
      const aa = source[a + 3];
      const ab = source[b + 3];
      const ac = source[c + 3];
      const ad = source[d + 3];
      const alpha = aa + ab + ac + ad;
      const colours = channels === 4 ? 3 : 1;
      for (let k = 0; k < colours; k++) {
        out[o + k] =
          alpha === 0
            ? 0
            : Math.round(
                (source[a + k] * aa +
                  source[b + k] * ab +
                  source[c + k] * ac +
                  source[d + k] * ad) /
                  alpha,
              );
      }
      out[o + channels - 1] = Math.round(alpha / 4);
      o += channels;
    }
  }
}

/**
 * Yield to the page's other work. A message port, not a timer, where there
 * is no `scheduler.yield`: a hidden tab runs timers about once a second, and
 * the decoded sheet would be held all that while.
 */
function nextTask() {
  if (globalThis.scheduler?.yield) return globalThis.scheduler.yield();
  if (typeof MessageChannel !== 'function')
    return new Promise((resolve) => setTimeout(resolve, 0));
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/**
 * Halve a decoded sheet (straight alpha, even width and height).
 * @param {ImageBitmap} bitmap Decoded with `premultiplyAlpha: 'none'`.
 * @param {{ channels: 2|4, cancelled: () => boolean }} options `cancelled`
 *   is asked after each strip; when it says so, the work stops.
 * @returns {Promise<{width:number, height:number, arrayBufferView:Uint8Array}|null>}
 *   The half-size sheet, or null when cancelled. Throws when the browser has
 *   no 2D `OffscreenCanvas` or the sheet's size is odd.
 */
export async function halveSheet(bitmap, { channels, cancelled }) {
  const { width: sourceWidth, height: sourceHeight } = bitmap;
  if (sourceWidth % 2 || sourceHeight % 2)
    throw new Error(`Sheet is ${sourceWidth}×${sourceHeight} px, not even`);
  if (typeof OffscreenCanvas !== 'function')
    throw new Error('No OffscreenCanvas to halve the sheet');
  const width = sourceWidth / 2;
  const height = sourceHeight / 2;
  const stripRows = Math.min(HALVE_STRIP_ROWS, height);
  const canvas = new OffscreenCanvas(sourceWidth, 2 * stripRows);
  let out;
  try {
    const g = canvas.getContext('2d', { willReadFrequently: true });
    if (!g) throw new Error('No 2D context to halve the sheet');
    // Strips are copied 1:1: nothing is to be filtered on the way.
    g.imageSmoothingEnabled = false;
    out = new Uint8Array(width * height * channels);
    for (let row = 0; row < height; row += stripRows) {
      const rows = Math.min(stripRows, height - row);
      g.clearRect(0, 0, sourceWidth, 2 * rows);
      g.drawImage(
        bitmap,
        0,
        2 * row,
        sourceWidth,
        2 * rows,
        0,
        0,
        sourceWidth,
        2 * rows,
      );
      const { data } = g.getImageData(0, 0, sourceWidth, 2 * rows);
      halveRows(data, sourceWidth, rows, out, row, channels);
      if (row + rows < height) {
        await nextTask();
        if (cancelled()) return null;
      }
    }
  } finally {
    // Safari holds a canvas's backing store until its size is zero.
    canvas.width = 0;
    canvas.height = 0;
  }
  return { width, height, arrayBufferView: out };
}
