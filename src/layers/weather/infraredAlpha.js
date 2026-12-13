export const INFRARED_ALPHA_T0 = 0.4;
export const INFRARED_ALPHA_T1 = 0.7;

const BASE_FILTERED = new Float64Array(256);
for (let value = 0; value < 256; value++) {
  // Match Cesium's czm_srgbToLinear conversion in draped imagery.
  const linearMax = (value / 255) ** 2.2;
  const t = Math.max(
    0,
    Math.min(
      1,
      (linearMax - INFRARED_ALPHA_T0) / (INFRARED_ALPHA_T1 - INFRARED_ALPHA_T0),
    ),
  );
  BASE_FILTERED[value] = t * t * (3 - 2 * t);
}

let cachedAmount = 1;
let cachedScale = BASE_FILTERED;

function scaleForAmount(amount) {
  if (amount === 1) return BASE_FILTERED;
  if (amount === cachedAmount) return cachedScale;
  const scale = new Float64Array(256);
  const keep = 1 - amount;
  for (let value = 0; value < 256; value++) {
    scale[value] = keep + BASE_FILTERED[value] * amount;
  }
  cachedAmount = amount;
  cachedScale = scale;
  return scale;
}

/** How much of the cloud key applies, 0–1, for a 0–100 strength; a
 * non-numeric strength means 100. */
export function infraredAmount(strength) {
  return Number.isFinite(strength)
    ? Math.max(0, Math.min(100, strength)) / 100
    : 1;
}

/** Scale each pixel's alpha in place by a 256-entry table indexed by its
 * brightest channel; RGB is unchanged. A table, not `** 2.2` per pixel:
 * 4096×2048 is 8.4 M pixels. `strength` is 0–100: 0 is the full image, 100
 * the cloud key.
 */
export function applyInfraredAlpha(pixels, strength = 100) {
  const amount = infraredAmount(strength);
  if (amount === 0) return pixels;
  const scale = scaleForAmount(amount);
  for (let i = 0, len = pixels.length; i < len; i += 4) {
    const a = pixels[i + 3];
    if (a === 0) continue;
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const max = r > g ? (r > b ? r : b) : g > b ? g : b;
    const s = scale[max];
    if (s !== 1) pixels[i + 3] = a * s;
  }
  return pixels;
}
