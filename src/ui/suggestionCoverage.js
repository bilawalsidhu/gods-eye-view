const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

/** The four-character geohash shared by the offline coverage builder and UI. */
export function coverageCell({ lat, lon } = {}) {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  )
    return '';
  let south = -90;
  let north = 90;
  let west = -180;
  let east = 180;
  let cell = '';
  let digit = 0;
  for (let bit = 0; bit < 20; bit++) {
    digit <<= 1;
    if (bit % 2 === 0) {
      const middle = (west + east) / 2;
      if (lon >= middle) {
        digit++;
        west = middle;
      } else east = middle;
    } else {
      const middle = (south + north) / 2;
      if (lat >= middle) {
        digit++;
        south = middle;
      } else north = middle;
    }
    if (bit % 5 === 4) {
      cell += BASE32[digit];
      digit = 0;
    }
  }
  return cell;
}
