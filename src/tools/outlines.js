/**
 * The outline a place name has in the bundled boundary packs: Natural Earth's
 * named seas and natural regions, countries, and states or provinces.
 *
 * `outlines.resolve(name, { point, types, found, countryCode, signal })` gives
 * `{ id, name, level, source, bbox, contains(point) }`, with `country` for a
 * state or province, or null when the packs have no outline for the name.
 * Names are matched by the ladder the app's own area questions use
 * (data/areaResolver.js), without its rungs that need the page or the
 * network, so a name is the same area, with the same id, in both. The packs
 * carry English names, so a name they do not have ("Sverige") is looked up by
 * the one the caller's geocoder gave the place it found (`found`, "Sweden"),
 * and a country then by its code (`countryCode`, "SE"), since a geocoder may
 * answer in the page's language.
 *
 * The packs ship beside the source and load on the first lookup: a browser
 * fetches them, Node reads them from disk (data/bundledJson.js), so this works
 * wherever the tools run. Applications with their own boundaries can supply
 * any object with the same contract.
 */

import {
  findAdminCandidates,
  findCountriesByCode,
  polygonsContain,
} from '../data/adminBoundaries.js';
import { pointInPreparedArea, prepareBboxArea } from '../data/areaGeometry.js';
import { createAreaResolver } from '../data/areaResolver.js';
import { createAreaStore } from '../data/areaStore.js';
import { findNaturalRegion } from '../data/naturalEarthRegions.js';

/** How long a lookup may take; the packs are local, so this is the first load. */
const OUTLINE_BUDGET_MS = 3_000;

/** Area sources as a result names them. */
const SOURCE_NAMES = Object.freeze({
  'natural-earth': 'Natural Earth',
  geoboundaries: 'geoBoundaries, © OpenStreetMap contributors',
});

/** The type, in Google's names, a geocoder gives a place of each level. */
const LEVEL_TYPES = Object.freeze({
  country: 'country',
  admin1: 'administrative_area_level_1',
});

/** Types of a town or a part of one, which no natural region is. */
const SETTLEMENT_TYPES = Object.freeze([
  'locality',
  'postal_town',
  'sublocality',
  'neighborhood',
]);

// A geocoder that says what kind of place it found must have found this
// kind: "New York" the city is not the state's outline, and "Ibiza" the town
// is not the island's. The packs have England and Puerto Rico as countries;
// geocoders type them as states, so such a place must lie inside the outline.
const kindFits = (record, types, point) => {
  if (!types?.length) return true;
  const wanted = LEVEL_TYPES[record.level];
  if (!wanted) return !SETTLEMENT_TYPES.some((type) => types.includes(type));
  if (types.includes(wanted)) return true;
  return (
    record.level === 'country' &&
    types.includes(LEVEL_TYPES.admin1) &&
    Boolean(point) &&
    holds(record, point)
  );
};

const holds = (record, point) =>
  pointInPreparedArea(record.prepared, point.lat, point.lon);
const boxHolds = (record, point) =>
  pointInPreparedArea(prepareBboxArea(record.bbox), point.lat, point.lon);

function outlineOf(record) {
  return {
    id: record.areaId,
    name: record.name,
    level: record.level,
    ...(record.meta?.country ? { country: record.meta.country } : {}),
    source: SOURCE_NAMES[record.source] || record.source,
    // [west, south, east, north]; west exceeds east across the antimeridian.
    bbox: record.bbox,
    contains: (point) => holds(record, point),
  };
}

/**
 * The packs' name for the country with this code, or null. Of several units
 * with one code (Australia and its islands) it is the one holding the point.
 */
async function countryNameOf(code, { lat, lon }) {
  const units = code ? await findCountriesByCode(code) : [];
  const own =
    units.length > 1
      ? units.filter((unit) => polygonsContain(unit.polygons, lat, lon))
      : units;
  return own.length === 1 ? own[0].name : null;
}

/** Outlines from the packs bundled with the source. */
export function createBundledOutlineService({
  budgetMs = OUTLINE_BUDGET_MS,
} = {}) {
  const resolver = createAreaResolver({
    store: createAreaStore(),
    findNaturalRegion,
    findAdminCandidates,
  });
  const ask = (args, signal) => resolver.resolve(args, { signal, budgetMs });

  /** The one outline `name` has for the place at `point`, or null. */
  async function outlineNamed(name, { point, types, signal }) {
    const usable = (record) =>
      !record.approximate && kindFits(record, types, point);
    const found = await ask({ query: name }, signal);
    if (found.ok)
      return usable(found.record) && (!point || boxHolds(found.record, point))
        ? outlineOf(found.record)
        : null;
    if (!found.needsClarification) return null;
    const records = (
      await Promise.all(
        found.candidates.map(({ candidateId }) => ask({ candidateId }, signal)),
      )
    )
      .filter((candidate) => candidate.ok)
      .map((candidate) => candidate.record)
      .filter(usable);
    const inside = point
      ? records.filter((record) => holds(record, point))
      : records;
    const near =
      inside.length || !point
        ? inside
        : records.filter((record) => boxHolds(record, point));
    return near.length === 1 ? outlineOf(near[0]) : null;
  }

  return {
    /**
     * @param {string} name The place as asked for.
     * @param {object} [options]
     * @param {{lat: number, lon: number}} [options.point] Where the caller's
     *   geocoder put the name. An outline whose box does not hold it is
     *   another place of the same name, and a name several units share
     *   ("Georgia") is the one that holds it.
     * @param {string[]} [options.types] What the geocoder says the place is,
     *   in Google's type names. A country's or a state's outline answers
     *   only a place of that kind, or a country's a place typed as a state
     *   that lies inside it (England); a natural region's answers no town.
     * @param {string} [options.found] The geocoder's own name for the place it
     *   found ("Sweden" for "Sverige"), asked when `name` has no outline. A
     *   country's or a state's outline then needs `types` to say so: without
     *   them the place may be a business of that name.
     * @param {string} [options.countryCode] The ISO code the geocoder gives a
     *   place that is a country, asked last.
     * @param {AbortSignal} [options.signal]
     */
    async resolve(
      name,
      {
        point = null,
        types = null,
        found = null,
        countryCode = null,
        signal,
      } = {},
    ) {
      const placed =
        Number.isFinite(point?.lat) && Number.isFinite(point?.lon)
          ? point
          : null;
      try {
        const place = { point: placed, types, signal };
        const asked = await outlineNamed(name, place);
        if (asked || !placed) return asked;
        const outline = found ? await outlineNamed(found, place) : null;
        if (outline && (types?.length || outline.level === 'natural'))
          return outline;
        const country = types?.includes(LEVEL_TYPES.country)
          ? await countryNameOf(countryCode, placed)
          : null;
        return country ? await outlineNamed(country, place) : null;
      } catch {
        // No outline is not a failure: the caller counts over the box.
        return null;
      }
    },
  };
}
