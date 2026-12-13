/**
 * The satellites whose images Recent Imagery's open archives hold: the id a
 * granule carries, the name shown, the NORAD catalog number their passes go
 * by, and the products their images come in (src/layers/recentImagery/model.js).
 * Sentinel-2 days come as `S2` (10 m, boxes to 200 km) or `S30` (HLS, 30 m);
 * Landsat as `L30`; NOAA-21 is the VIIRS daily overview.
 */
export const ARCHIVE_SATELLITES = Object.freeze({
  S2A: Object.freeze({
    name: 'Sentinel-2A',
    short: 'S-2A',
    norad: 40697,
    family: 's2',
  }),
  S2B: Object.freeze({
    name: 'Sentinel-2B',
    short: 'S-2B',
    norad: 42063,
    family: 's2',
  }),
  S2C: Object.freeze({
    name: 'Sentinel-2C',
    short: 'S-2C',
    norad: 60989,
    family: 's2',
  }),
  L8: Object.freeze({
    name: 'Landsat 8',
    short: 'L8',
    norad: 39084,
    family: 'landsat',
  }),
  L9: Object.freeze({
    name: 'Landsat 9',
    short: 'L9',
    norad: 49260,
    family: 'landsat',
  }),
  N21: Object.freeze({ name: 'NOAA-21', norad: 54234, family: 'viirs' }),
});

/** The ids in display order. */
export const ARCHIVE_SATELLITE_IDS = Object.freeze(
  Object.keys(ARCHIVE_SATELLITES),
);

const BY_PLATFORM = new Map(
  Object.entries(ARCHIVE_SATELLITES).map(([id, { name }]) => [
    name.toLowerCase().replace(/[^a-z0-9]/g, ''),
    id,
  ]),
);
const BY_NORAD = new Map(
  Object.entries(ARCHIVE_SATELLITES).map(([id, { norad }]) => [norad, id]),
);

/**
 * The archive satellite a platform name means, as the archives spell it
 * (`sentinel-2b` in Earth Search, `LANDSAT-9` in NASA's CMR), or null.
 * @param {unknown} platform
 * @returns {string | null}
 */
export function archiveSatellite(platform) {
  if (typeof platform !== 'string') return null;
  return (
    BY_PLATFORM.get(platform.toLowerCase().replace(/[^a-z0-9]/g, '')) ?? null
  );
}

/**
 * The archive satellite with this NORAD number, or null.
 * @param {unknown} norad
 * @returns {string | null}
 */
export function archiveSatelliteByNorad(norad) {
  return BY_NORAD.get(Number(norad)) ?? null;
}
