/**
 * Relative-to-eye (RTE) encoding: a float64 coordinate split into two float32
 * halves, so the GPU can subtract the camera in float32 without losing the
 * centimetres that one float32 cannot hold at Earth scale (~0.5 m step).
 */

/** Split a double into [high, low] float32 halves; high + low ≈ v to ~1e-8 m. */
export function splitDouble(v) {
  const high = Math.fround(v);
  return [high, Math.fround(v - high)];
}

/** Write x,y,z of `p` into high/low float32 arrays at instance `i`. */
export function writeSplit(p, i, high, low) {
  for (let k = 0; k < 3; k++) {
    const [h, l] = splitDouble(p[k]);
    high[i * 3 + k] = h;
    low[i * 3 + k] = l;
  }
}

/** The GPU's float32 math for one axis, RTE: (h - ch) + (l - cl). */
export function rteAxis(h, l, ch, cl) {
  const f = Math.fround;
  return f(f(h - ch) + f(l - cl));
}

/** The GPU's float32 math for one axis, naive: (h + l) - (ch + cl). */
export function naiveAxis(h, l, ch, cl) {
  const f = Math.fround;
  return f(f(h + l) - f(ch + cl));
}
