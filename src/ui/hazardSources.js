/**
 * @module ui/hazardSources
 * @description The hazard feeds Context's nearby hazards read
 * (`hazardReadNear` in ./spotConditions.js): the sources the application
 * gave its catalog once its data is set up, else Core's own feeds.
 */
let current = null;
/** `{earthquakes, cyclones, 'fire-perimeters', firms}`, or null for Core's own feeds. */
export const hazardSources = () => current;
/** Read hazards from `next` (null: Core's own); returns a function that puts the previous back. */
export function setHazardSources(next = null) {
  const previous = current;
  current = next;
  return () => {
    if (current === next) current = previous;
  };
}
