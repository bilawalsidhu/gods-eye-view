/** Rows on a page of every Context list. */
export const NEARBY_PAGE_SIZE = 5;

export const SATELLITE_NEARBY_LAYERS = Object.freeze([
  'satellites',
  'flights',
  'bikeshare',
  'rail',
  'transit',
  'air-quality',
  'earthquakes',
  'weather-cyclones',
  'fire-perimeters',
  'local-firms',
  'rocket-launches',
]);

// Layers whose snapshot is worldwide when it reports no loadedCountArea. A flights regional ADS-B fallback is checked first.
export const WORLDWIDE_COUNT_LAYERS = new Set([
  'flights',
  'military',
  'satellites',
  'earthquakes',
  'weather-cyclones',
  'local-firms',
]);

/** Layers whose loaded data can certify a count around a place. */
export const countsNear = (id) =>
  WORLDWIDE_COUNT_LAYERS.has(id) || id === 'ais-live-vessels';
