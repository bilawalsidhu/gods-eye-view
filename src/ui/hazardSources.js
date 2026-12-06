// The sources Context's hazards near a spot are read through
// (`hazardReadNear`, ./spotConditions.js): each running application's, set
// by its catalog. Kept apart from the reader so the catalog sets them
// without importing the panel's feeds.

// Every application's sources still in use, newest last: the newest is read.
const sourceSets = [];
let version = 0;

/**
 * Read hazards through an application's own sources, the ones its layers
 * draw, instead of each feed's default: a source it was not given reads as
 * unavailable. While several applications have set theirs, the newest still
 * set is read; with none set, the defaults are.
 * @param {{earthquakes?: object, cyclones?: object, perimeters?: object,
 *   fires?: object}} sources Each with `getSnapshot({signal})`.
 * @returns {() => void} Stops reading these.
 */
export function useHazardSources(sources) {
  const these = Object.freeze({ ...sources });
  sourceSets.push(these);
  version += 1;
  return () => {
    const at = sourceSets.indexOf(these);
    if (at < 0) return;
    sourceSets.splice(at, 1);
    if (at === sourceSets.length) version += 1;
  };
}

/**
 * The sources read now, and a number that changes whenever they do.
 * @returns {{sources: object|null, version: number}}
 */
export function hazardSourcesNow() {
  return { sources: sourceSets.at(-1) ?? null, version };
}
