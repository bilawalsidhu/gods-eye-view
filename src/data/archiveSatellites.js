/**
 * The satellites whose images Recent Imagery's open archives hold: the id a
 * granule carries, the name shown, the NORAD catalog number their passes go
 * by, the mission that heads them in the satellite dropdown, and the products
 * their images come in (src/layers/recentImagery/model.js).
 * Sentinel-2 days come as `S2` (10 m, boxes to 200 km) or `S30` (HLS, 30 m);
 * Landsat as `L30`; NOAA-21 is the VIIRS daily overview.
 */
export const ARCHIVE_SATELLITES = {
  S2A: Object.freeze({
    name: 'Sentinel-2A',
    short: 'S-2A',
    norad: 40697,
    family: 's2',
    mission: 'Sentinel-2',
  }),
  S2B: Object.freeze({
    name: 'Sentinel-2B',
    short: 'S-2B',
    norad: 42063,
    family: 's2',
    mission: 'Sentinel-2',
  }),
  S2C: Object.freeze({
    name: 'Sentinel-2C',
    short: 'S-2C',
    norad: 60989,
    family: 's2',
    mission: 'Sentinel-2',
  }),
  L8: Object.freeze({
    name: 'Landsat 8',
    short: 'L8',
    norad: 39084,
    family: 'landsat',
    mission: 'Landsat',
  }),
  L9: Object.freeze({
    name: 'Landsat 9',
    short: 'L9',
    norad: 49260,
    family: 'landsat',
    mission: 'Landsat',
  }),
  N21: Object.freeze({
    name: 'NOAA-21',
    norad: 54234,
    family: 'viirs',
    mission: 'JPSS',
  }),
};
const BUILT_IN_IDS = Object.freeze(Object.keys(ARCHIVE_SATELLITES));

/** The ids in display order: Core's, then any an app added. */
export const ARCHIVE_SATELLITE_IDS = [...BUILT_IN_IDS];

const BY_PLATFORM = new Map(
  Object.entries(ARCHIVE_SATELLITES).map(([id, { name }]) => [
    name.toLowerCase().replace(/[^a-z0-9]/g, ''),
    id,
  ]),
);
const BY_NORAD = new Map(
  Object.entries(ARCHIVE_SATELLITES).map(([id, { norad }]) => [norad, id]),
);
const platformKey = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Whether the id is one of Core's own satellites. */
export function isBuiltInArchiveSatellite(id) {
  return BUILT_IN_IDS.includes(id);
}

/**
 * Adds satellites an app registered (src/layers/recentImagery/extensions.js
 * validates them first): their names and NORAD numbers are then found like
 * Core's own.
 * @param {Record<string, {name: string, short?: string, norad: number, family: string, mission?: string}>} satellites
 */
export function addArchiveSatellites(satellites) {
  for (const [id, { name, short, norad, family, mission }] of Object.entries(
    satellites,
  )) {
    ARCHIVE_SATELLITES[id] = Object.freeze({
      name,
      ...(short ? { short } : {}),
      norad,
      family,
      ...(mission ? { mission } : {}),
    });
    ARCHIVE_SATELLITE_IDS.push(id);
    BY_PLATFORM.set(platformKey(name), id);
    BY_NORAD.set(norad, id);
  }
}

/** Back to Core's own satellites; for tests. */
export function resetArchiveSatellitesForTests() {
  for (const id of Object.keys(ARCHIVE_SATELLITES)) {
    if (BUILT_IN_IDS.includes(id)) continue;
    const { name, norad } = ARCHIVE_SATELLITES[id];
    BY_PLATFORM.delete(platformKey(name));
    BY_NORAD.delete(norad);
    delete ARCHIVE_SATELLITES[id];
  }
  ARCHIVE_SATELLITE_IDS.splice(0, Infinity, ...BUILT_IN_IDS);
}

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

/** The families whose days Recent Imagery has a product for. */
const IMAGE_FAMILIES = Object.freeze(['s2', 'landsat', 'viirs']);

/**
 * The archive satellite with this NORAD number when Recent Imagery can show
 * its days (a family with a product), or null.
 * @param {unknown} norad
 * @returns {string | null}
 */
export function imageSatelliteByNorad(norad) {
  const id = archiveSatelliteByNorad(norad);
  return id && IMAGE_FAMILIES.includes(ARCHIVE_SATELLITES[id].family)
    ? id
    : null;
}
