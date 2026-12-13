import { readResponseBytesCapped } from '../../sources/httpBody.js';
import {
  weatherImageUrl,
  weatherPixelSize,
  drawWeatherPixels,
  closeWeatherPixels,
} from './source.js';
import { applyInfraredAlpha, infraredAmount } from './infraredAlpha.js';

export const MAX_MOSAIC_BYTES = 4 * 1024 * 1024;

const isImageData = (value) =>
  typeof ImageData !== 'undefined' && value instanceof ImageData;

/** Apply the display transfer once to a decoded image. */
export function processInfraredImage(image, mode, createCanvas) {
  const needsTransfer = infraredAmount(mode) > 0;
  const canvas = createCanvas();
  canvas.width = image.width;
  canvas.height = image.height;
  if (isImageData(image)) {
    if (needsTransfer) applyInfraredAlpha(image.data, mode);
    canvas.getContext('2d').putImageData(image, 0, 0);
    return canvas;
  }
  const context = needsTransfer
    ? canvas.getContext('2d', { willReadFrequently: true })
    : canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  if (needsTransfer) applyInfraredTransfer(context, canvas, mode);
  return canvas;
}

function applyInfraredTransfer(context, canvas, mode) {
  if (infraredAmount(mode) === 0) return;
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  // In place: a copy of a 4096×2048 image is 33 MB, made and written back.
  applyInfraredAlpha(pixels.data, mode);
  context.putImageData(pixels, 0, 0);
}

/** Reject tainted pixels while acquiring the frame, before WebGL uploads it. */
function assertSameOrigin(pixels, createCanvas) {
  if (isImageData(pixels)) return;
  const probe = createCanvas();
  probe.width = 1;
  probe.height = 1;
  const context = probe.getContext('2d', { willReadFrequently: true });
  context.drawImage(pixels, 0, 0, 1, 1, 0, 0, 1, 1);
  context.getImageData(0, 0, 1, 1);
}

/** Draw pixels a frame source supplied into a new canvas, with the display
 * transfer for infrared products, and release them. They must be `size`. */
function drawSuppliedImage(pixels, product, mode, size, signal, createCanvas) {
  try {
    signal.throwIfAborted();
    const { width, height } = weatherPixelSize(pixels);
    if (width !== size.width || height !== size.height)
      throw new Error('Invalid weather image dimensions');
    assertSameOrigin(pixels, createCanvas);
    const infrared = product === 'clouds' || product === 'clouds-regional';
    const needsTransfer = infrared && infraredAmount(mode) > 0;
    const texture = createCanvas();
    texture.width = width;
    texture.height = height;
    if (isImageData(pixels)) {
      if (needsTransfer) applyInfraredAlpha(pixels.data, mode);
      drawWeatherPixels(texture.getContext('2d'), pixels);
      return texture;
    }
    const context = needsTransfer
      ? texture.getContext('2d', { willReadFrequently: true })
      : texture.getContext('2d');
    drawWeatherPixels(context, pixels);
    if (needsTransfer) applyInfraredTransfer(context, texture, mode);
    return texture;
  } finally {
    closeWeatherPixels(pixels);
  }
}

/** Fetch one capped whole-extent frame, or a `bbox` detail window of it, and draw
 * it into a canvas. Infrared frames get the display transfer; a canvas also keeps
 * Cesium's texture row order, which an ImageBitmap upload would not. The decoded
 * image is always released. With a `frameSource` that has `getImage`, the host
 * supplies the decoded pixels instead and nothing is fetched or decoded here. */
export async function acquireWeatherImage(
  product,
  time,
  {
    signal,
    mode,
    size,
    bbox = null,
    maxBytes,
    createCanvas,
    fetchImpl,
    decodeImage = (blob, signal) => {
      signal.throwIfAborted();
      return globalThis.createImageBitmap(blob);
    },
    now = () => performance.now(),
    onFetched = () => {},
    frameSource = null,
  },
) {
  if (frameSource?.getImage) {
    signal.throwIfAborted();
    const started = now();
    const pixels = await frameSource.getImage({
      product,
      time,
      size,
      bbox,
      signal,
    });
    onFetched();
    const texture = drawSuppliedImage(
      pixels,
      product,
      mode,
      size,
      signal,
      createCanvas,
    );
    return { texture, decodeMs: now() - started };
  }
  const response = await fetchImpl(weatherImageUrl(product, time, size, bbox), {
    signal,
  });
  if (!response.ok) throw new Error(`Weather HTTP ${response.status}`);
  const bytes = await readResponseBytesCapped(response, maxBytes);
  signal.throwIfAborted();
  onFetched();
  const started = now();
  const image = await decodeImage(
    new Blob([bytes], { type: 'image/png' }),
    signal,
  );
  try {
    signal.throwIfAborted();
    if (image.width !== size.width || image.height !== size.height)
      throw new Error('Invalid weather image dimensions');
    let texture;
    if (product === 'clouds' || product === 'clouds-regional')
      texture = processInfraredImage(image, mode, createCanvas);
    else {
      texture = createCanvas();
      texture.width = image.width;
      texture.height = image.height;
      texture.getContext('2d').drawImage(image, 0, 0);
    }
    return { texture, decodeMs: now() - started };
  } finally {
    image.close?.();
  }
}

/** Acquire one capped global mosaic before adding any imagery layer. */
export function acquireInfraredMosaic(time, options) {
  return acquireWeatherImage('clouds', time, {
    ...options,
    size: { width: 2048, height: 1024 },
    maxBytes: MAX_MOSAIC_BYTES,
  });
}
