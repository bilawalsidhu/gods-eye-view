/**
 * Web Mercator (XYZ) tile math for draping imagery on geographic tiles.
 * Normalised mercator: x in [0,1] west→east, y in [0,1] north→south.
 */

export const MAX_LAT = 85.05112878 * (Math.PI / 180);

/** Normalised mercator x of a longitude (radians). */
export const mercX = (lon) => (lon + Math.PI) / (2 * Math.PI);

/** Normalised mercator y of a latitude (radians), clamped to the mercator limit. */
export function mercY(lat) {
  const l = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  return (1 - Math.log(Math.tan(Math.PI / 4 + l / 2)) / Math.PI) / 2;
}

/**
 * The XYZ tiles that cover a lon/lat box (radians) at about `px` pixels
 * across it, at most `maxTiles` per side and zoom `maxZoom`.
 * Returns { z, x0, x1, y0, y1 } (inclusive tile indices).
 */
export function tileRange(
  { west, south, east, north },
  { px = 512, maxTiles = 4, maxZoom = 19 } = {},
) {
  const mx0 = mercX(west);
  const mx1 = mercX(east);
  const my0 = mercY(north);
  const my1 = mercY(south);
  const span = Math.max(mx1 - mx0, my1 - my0, 1e-12);
  let z = Math.max(
    0,
    Math.min(maxZoom, Math.round(Math.log2(px / 256 / span))),
  );
  for (;;) {
    const n = 2 ** z;
    const clamp = (v) => Math.max(0, Math.min(n - 1, Math.floor(v * n)));
    const r = {
      z,
      x0: clamp(mx0),
      x1: clamp(mx1 - 1e-12),
      y0: clamp(my0),
      y1: clamp(my1 - 1e-12),
    };
    if (z === 0 || (r.x1 - r.x0 < maxTiles && r.y1 - r.y0 < maxTiles)) return r;
    z--;
  }
}
