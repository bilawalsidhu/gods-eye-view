/**
 * @module ui/hazardSources
 * @description The hazard feeds Context's nearby hazards read
 * (`hazardReadNear` in ./spotConditions.js): the sources the application
 * gave its catalog once its data is set up, else Core's own feeds.
 */
// The layers that read those feeds.
const HAZARD_LAYERS = new Set([
  'earthquakes',
  'weather-cyclones',
  'fire-perimeters',
  'local-firms',
]);
let current = null;
const refreshes = new Map();
let refreshCount = 0;

/** `{earthquakes, cyclones, 'fire-perimeters', firms}` or null. */
export const hazardSources = () => current;

/** Returns a function that clears them while they are still the ones set. */
export function setHazardSources(next = null) {
  current = next;
  return () => {
    if (current === next) current = null;
  };
}

/** A hazard layer read its feed again, so Context's kept snapshot is out of date. */
export function noteHazardRefresh(layerId) {
  if (!HAZARD_LAYERS.has(layerId)) return;
  refreshes.set(layerId, (refreshes.get(layerId) ?? 0) + 1);
  refreshCount++;
}

/** Number of refreshes for one hazard layer, or across all hazard layers. */
export const hazardRefreshes = (layerId) =>
  layerId === undefined ? refreshCount : (refreshes.get(layerId) ?? 0);
