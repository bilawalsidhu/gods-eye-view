/**
 * Where a wreck lies in a lake or river above sea level, as boxes
 * `[south, west, north, east]` in degrees. No box holds any sea, so each can
 * be wide; waters a few metres up (most estuaries) are left out.
 */
const INLAND_WATERS = Object.freeze([
  // The Mississippi, Missouri and Ohio, Lakes Superior, Michigan and Huron.
  [31.2, -113, 50, -82],
  // Lake Tahoe and the Great Basin; Lake Winnipeg.
  [36, -120.5, 49, -113],
  [50, -113, 54.5, -95.5],
  // Lakes Erie and Ontario.
  [41.3, -82, 50, -75.9],
  // Lake Champlain and Lake George.
  [43.3, -74, 45.1, -73],
  // The Amazon above its delta, and the rivers and lakes of the Andes.
  [-4, -70, -1, -54],
  [-16.9, -71, -9, -60],
  // The Seine above Paris, the Alps' lakes and rivers.
  [48, 1.5, 49.2, 5],
  [45.9, 5.9, 48.5, 16.5],
  // The Italian lakes.
  [45.45, 8.4, 46.2, 10.95],
  // Lake Schwerin; Berlin's lakes.
  [53.4, 11.3, 53.75, 11.6],
  [52.2, 12.5, 52.8, 14],
  // Loch Ness.
  [57.05, -4.75, 57.45, -4.3],
  // The Daugava and the upper Volga.
  [51, 27, 58.5, 45],
  // Lakes Victoria, Tanganyika and Malawi.
  [-14.5, 28.5, 2.5, 35.3],
  // Lake Van; Lake Baikal.
  [38, 41.9, 39.2, 44],
  [51, 103, 56, 110],
  // Lake Toba.
  [2.3, 98.5, 3, 99.1],
  // The Yangtze above its delta, and the Yellow River.
  [28.5, 104, 36, 117],
  // Lake Biwa.
  [34.9, 135.85, 35.6, 136.35],
]);

/** Whether a place is in inland water above sea level. */
export function inInlandWater(lat, lon) {
  return INLAND_WATERS.some(
    ([south, west, north, east]) =>
      lat >= south && lat <= north && lon >= west && lon <= east,
  );
}
