export const INFRARED_ALPHA_T0 = 0.4;
export const INFRARED_ALPHA_T1 = 0.7;

// The cloud key for each brightest-channel byte, built once.
const CLOUD_KEY = new Float64Array(256);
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
  CLOUD_KEY[value] = t * t * (3 - 2 * t);
}

// The table for the last strength asked for: every frame of a layer is
// keyed at the same strength.
let tableAmount = NaN;
const table = new Float64Array(256);

function scaleFor(amount) {
  if (amount !== tableAmount) {
    for (let value = 0; value < 256; value++)
      table[value] = 1 - amount + CLOUD_KEY[value] * amount;
    tableAmount = amount;
  }
  return table;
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
  const scale = scaleFor(amount);
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    // A clear pixel stays clear, and a factor of 1 changes nothing.
    if (alpha === 0) continue;
    const factor = scale[Math.max(pixels[i], pixels[i + 1], pixels[i + 2])];
    if (factor !== 1) pixels[i + 3] = alpha * factor;
  }
  return pixels;
}
