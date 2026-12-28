/**
 * Approximate areas for named straits and other water features that have no
 * polygon to count over.
 *
 * The Natural Earth marine pack (naturalEarthRegions.js) has real shapes for
 * most main straits. A few busy ones are missing from it, or are only a
 * sliver there, so "tankers in the Strait of Hormuz" had nothing to resolve to. They get a curated centre and
 * radius here instead. Any other named natural feature a geocoder finds
 * without a polygon gets a circle sized from the geocoder's extent
 * (`circleFromExtent`). Both are approximate: callers store them with
 * `approximate: true`, so every scope label says so, and a count over one may
 * include a few records just outside the real water.
 *
 * PURE data module, node-testable.
 */

import { EARTH_RADIUS_KM, greatCircleKm, wrapLon } from '../geoDistance.js';
import { normalizeName, straitCore } from './naturalEarthRegions.js';

/** Spellings of one strait, spoken with or without a strait word. */
const BAB_EL_MANDEB = Object.freeze([
  'bab el mandeb',
  'bab el mandab',
  'bab al mandeb',
  'bab al mandab',
]);

/**
 * Straits the marine pack lacks. Centres and radii are APPROXIMATE, read off
 * the strait's geography: each circle is centred on the passage and sized to
 * cover its water from one end to the other, so it also takes in some coast.
 * A strait ask in any spelling ("Strait of X", "X Strait", "Straits of X")
 * matches through its core name; `names` are normalizeName() forms that match
 * alone. A bare core that also names a town or island (Dover, Messina,
 * Kerch, Lombok) is never one of them.
 */
export const APPROXIMATE_STRAITS = Object.freeze(
  [
    {
      name: 'Strait of Hormuz',
      cores: ['hormuz', 'ormuz'],
      // "Hormuz" alone is how the strait is spoken of; the island in it is
      // inside the circle anyway.
      names: ['hormuz'],
      lat: 26.57,
      lon: 56.25,
      radiusKm: 60,
    },
    {
      name: 'Strait of Dover',
      // Not "Pas de Calais" alone: that is also the French department.
      cores: ['dover'],
      lat: 51.0,
      lon: 1.45,
      radiusKm: 35,
    },
    {
      name: 'Kerch Strait',
      cores: ['kerch'],
      lat: 45.22,
      lon: 36.6,
      radiusKm: 30,
    },
    {
      name: 'Strait of Messina',
      cores: ['messina'],
      lat: 38.12,
      lon: 15.6,
      radiusKm: 20,
    },
    {
      name: 'Strait of Otranto',
      cores: ['otranto'],
      lat: 40.25,
      lon: 18.9,
      radiusKm: 50,
    },
    {
      name: 'Lombok Strait',
      cores: ['lombok'],
      lat: -8.6,
      lon: 115.75,
      radiusKm: 35,
    },
    {
      name: 'Sunda Strait',
      cores: ['sunda'],
      lat: -6.0,
      lon: 105.6,
      radiusKm: 60,
    },
    {
      name: 'Luzon Strait',
      cores: ['luzon'],
      lat: 20.3,
      lon: 121.2,
      radiusKm: 170,
    },
    {
      name: 'Drake Passage',
      names: ['drake passage', 'drakes passage', 'mar de hoces'],
      lat: -59.0,
      lon: -63.5,
      radiusKm: 450,
    },
    // The pack has these only as slivers, which naturalEarthRegions.js drops.
    // Named as the pack names them, which the translated names are keyed by.
    {
      name: 'Strait of Gibraltar',
      cores: ['gibraltar'],
      lat: 35.95,
      lon: -5.65,
      radiusKm: 35,
    },
    {
      name: 'Bab el Mandeb',
      cores: BAB_EL_MANDEB,
      names: BAB_EL_MANDEB,
      lat: 12.6,
      lon: 43.35,
      radiusKm: 40,
    },
    {
      name: 'Yucatan Channel',
      cores: ['yucatan'],
      names: ['yucatan channel', 'canal de yucatan'],
      lat: 21.75,
      lon: -86.0,
      radiusKm: 115,
    },
    {
      name: 'La Pérouse Strait',
      cores: ['la perouse', 'soya'],
      lat: 45.75,
      lon: 142.0,
      radiusKm: 35,
    },
    {
      name: 'Karskiye Strait',
      cores: ['kara', 'karskiye'],
      names: ['kara gates'],
      lat: 70.5,
      lon: 58.0,
      radiusKm: 35,
    },
  ].map((strait) => Object.freeze(strait)),
);

/**
 * A curated approximate strait by name.
 * @param {string} query e.g. "the Strait of Hormuz", "Dover Strait"
 * @returns {{name:string, center:{lat:number, lon:number}, radiusKm:number,
 *   basis:string}|null}
 */
export function findApproximateStrait(query) {
  const norm = normalizeName(query);
  if (!norm) return null;
  const core = straitCore(norm);
  const strait = APPROXIMATE_STRAITS.find(
    (entry) =>
      entry.names?.includes(norm) || (core && entry.cores?.includes(core)),
  );
  return strait
    ? {
        name: strait.name,
        center: { lat: strait.lat, lon: strait.lon },
        radiusKm: strait.radiusKm,
        // The area card's existing line for a sized buffer.
        basis: 'buffer sized to the place',
      }
    : null;
}

/** An extent wider than this is too coarse to stand in for a feature. */
const MAX_EXTENT_RADIUS_KM = 1_000;
const MIN_EXTENT_RADIUS_KM = 1;
/** A box longer than this many times its width is a river or a coast, not a body. */
const MAX_EXTENT_ASPECT = 3;
/**
 * Drawn circles are polygons with vertices on the circle; this much slack
 * keeps the extent's corners inside the edges between them.
 */
const EXTENT_MARGIN = 1.03;

/**
 * The circle that holds a geocoder extent: centred on the box, reaching just
 * past its farthest corner. A box across 180° is read the short way round.
 * @param {{low:{latitude:number, longitude:number},
 *   high:{latitude:number, longitude:number}}|null} viewport
 * @returns {{center:{lat:number, lon:number}, radiusKm:number}|null} null when
 *   there is no usable extent, or it is wider than a circle can honestly stand
 *   in for.
 */
export function circleFromExtent(viewport) {
  const south = viewport?.low?.latitude;
  const west = viewport?.low?.longitude;
  const north = viewport?.high?.latitude;
  let east = viewport?.high?.longitude;
  if (![south, west, north, east].every(Number.isFinite)) return null;
  if (east < west) east += 360;
  const center = { lat: (south + north) / 2, lon: wrapLon((west + east) / 2) };
  const tallKm = greatCircleKm(
    { lat: south, lon: center.lon },
    { lat: north, lon: center.lon },
  );
  const wideKm =
    (Math.abs(east - west) / 360) *
    2 *
    Math.PI *
    EARTH_RADIUS_KM *
    Math.cos((center.lat * Math.PI) / 180);
  if (Math.max(tallKm, wideKm) > MAX_EXTENT_ASPECT * Math.min(tallKm, wideKm))
    return null;
  const radiusKm = Math.max(
    ...[
      [south, west],
      [south, east],
      [north, west],
      [north, east],
    ].map(([lat, lon]) => greatCircleKm(center, { lat, lon: wrapLon(lon) })),
  );
  if (!(radiusKm > 0) || radiusKm > MAX_EXTENT_RADIUS_KM) return null;
  return {
    center,
    radiusKm: Math.max(MIN_EXTENT_RADIUS_KM, radiusKm * EXTENT_MARGIN),
  };
}
