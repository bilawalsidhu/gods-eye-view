import { norway } from './norway.js';
import { switzerland } from './switzerland.js';
import { us } from './us.js';

/**
 * The countries with drone zones, one small file each:
 * - `id`: its path under `/api/drone-zones/` and the start of its zone ids;
 * - `name` and `covers`: how the row names it, and what is covered there;
 * - `mapUrl`: the official map a zone's card links to;
 * - `boxes`: `[west, south, east, north]` around its zones, read once one of
 *   them is in view;
 * - `read(getJson)`: ask the source (server only) and give each zone as a
 *   `zoneRow`, or null for one that cannot be drawn.
 */
export const DRONE_ZONE_COUNTRIES = Object.freeze([us, switzerland, norway]);

const overlaps = ([west, south, east, north], view) => {
  if (view.north < south || view.south > north) return false;
  // A view across the antimeridian has its west edge east of its east one.
  return view.west <= view.east
    ? view.west <= east && view.east >= west
    : view.west <= east || view.east >= west;
};

/** The countries whose zones may be in this view (degrees). */
export const countriesInView = (view) =>
  DRONE_ZONE_COUNTRIES.filter(({ boxes }) =>
    boxes.some((box) => overlaps(box, view)),
  );
