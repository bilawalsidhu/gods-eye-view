/** Default rows on a page of a Context list. */
export const LIST_PAGE_SIZE = 5;

/** Whether a layer that is off prefers its last load over the worldwide summary. */
export const keepsFullLoad = (id) => id === 'satellites';

/**
 * Layers whose snapshot is worldwide when it reports no loadedCountArea.
 * Flights' regional ADS-B fallback is checked before this set (nearbyCountCoverage).
 */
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
