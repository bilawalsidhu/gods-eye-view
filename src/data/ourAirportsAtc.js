// src/data/ourAirportsAtc.js
// Offline lookup over the bundled OurAirports ATC frequency pack
// (src/data/local_data/ourairports_atc/) — "which controlling position could
// the aircraft I am tracking be talking to, and on what frequency".
//
// WHAT THIS MODULE DELIBERATELY DOES NOT DO: map a flight phase onto a
// frequency class. The source data does not support it. Of the 9,562 airports
// in the pack only 443 publish all four of TWR/GND/APP/ATIS, and 6,036 publish
// none of them — at those fields the honest answer is
// "uncontrolled, CTAF 122.800, pilots self-announce", not a tower that does not
// exist. Callers get the classes an airport actually publishes and are expected
// to say what is there, not to promise a rail that isn't.
//
// The pack is loaded lazily and once: nothing is read until a caller asks.

import { loadBundledJson } from './bundledJson.js';
import { createRetryableLoader } from './retryableLoad.js';
import { EARTH_RADIUS_KM, greatCircleKm } from '../geoDistance.js';
import { msg } from '../i18n/marker.js';

/**
 * Frequency classes carried by the pack, in OurAirports' own vocabulary.
 * CONTROLLED means a human controller with authority at THIS airport; ADVISORY
 * means a shared frequency where pilots announce their own intentions
 * (CTAF/UNICOM) or an information officer without control authority (AFIS).
 * CNTR is listed by the pack but sits in neither set: an area-centre frequency
 * is published against a nearby airport yet answers for a whole region, so it
 * does not make that airport a controlled field.
 */
export const CONTROLLED_CLASSES = Object.freeze(['TWR', 'GND', 'APP', 'ATIS']);
export const ADVISORY_CLASSES = Object.freeze(['CTAF', 'UNIC', 'AFIS']);
/** Area-centre class: carried and labelled, but neither controlled nor advisory. */
export const AREA_CLASSES = Object.freeze(['CNTR']);

/** Human-readable expansion for each class the pack can contain. */
export const CLASS_LABELS = Object.freeze({
  TWR: msg('Tower'),
  GND: msg('Ground'),
  APP: msg('Approach'),
  ATIS: msg('ATIS'),
  CNTR: msg('Center'),
  CTAF: msg('CTAF'),
  UNIC: msg('UNICOM'),
  AFIS: msg('AFIS'),
});

const PACK_URL = new URL(
  './local_data/ourairports_atc/frequencies.json',
  import.meta.url,
);

const loadPack = createRetryableLoader(async () => {
  // Fetched as a shipped asset in the browser and read from disk under
  // node:test, the same path as the other bundled packs (see bundledJson.js);
  // never imported as a module, so the build emits the pack once.
  const pack = await loadBundledJson(PACK_URL);
  const types = pack.types || [];
  // Decode by the column map the pack publishes, not by hand-spelled indices:
  // the rows are bare arrays for byte reasons, and a bare array is exactly the
  // shape where an appended column silently shifts every reader.
  const col = pack.columns;
  return {
    meta: pack.meta || null,
    airports: (pack.airports || []).map((row) => {
      const frequencies = row[col.FREQUENCIES];
      return {
        ident: row[col.IDENT],
        name: row[col.NAME],
        lat: row[col.LAT],
        lon: row[col.LON],
        // Field elevation in metres, or null where the source has none (775 of
        // the packed airports). A phase classifier needs height above the
        // FIELD: 900 m MSL is short final on the coast and underground on a
        // plateau. Null means "cannot say", never "sea level".
        elevationM: row[col.ELEVATION_M],
        // Decoded once at load, not per query: the pack stores the class as an
        // index into `types` to keep the bytes down, and every consumer wants
        // the name.
        frequencies: frequencies.map(([typeIndex, mhz]) => ({
          type: types[typeIndex],
          label: CLASS_LABELS[types[typeIndex]] || types[typeIndex],
          mhz,
        })),
      };
    }),
  };
});

/**
 * Load the whole pack (idempotent; the retryable loader collapses concurrent
 * callers onto one import and replays a failure inside its cooldown).
 * @returns {Promise<{meta: object|null, airports: Array<object>}>} The pack.
 */
export async function loadAtcFrequencies() {
  return loadPack();
}

/**
 * True when the airport publishes at least one controlled position — i.e. there
 * is someone to hear. The inverse is not "no radio": an advisory-only field
 * still has a frequency, it just has no controller on it. An area-centre (CNTR)
 * frequency alone does not count: it is not this airport's controller.
 * @param {{frequencies: Array<{type: string}>}} airport - A pack airport.
 * @returns {boolean} Whether any frequency is a controlled class.
 */
export function isControlled(airport) {
  return (airport?.frequencies || []).some((f) =>
    CONTROLLED_CLASSES.includes(f.type),
  );
}

/**
 * Group an airport's frequencies by class, preserving pack order within each.
 * @param {{frequencies: Array<{type: string, mhz: number}>}} airport - A pack airport.
 * @returns {Record<string, Array<{type: string, label: string, mhz: number}>>}
 *   Class → frequencies; classes the airport does not publish are absent, so a
 *   caller cannot mistake "not published" for "published as empty".
 */
export function frequenciesByClass(airport) {
  const out = {};
  for (const frequency of airport?.frequencies || []) {
    (out[frequency.type] ||= []).push(frequency);
  }
  return out;
}

/**
 * The smallest latitude and longitude ranges, in degrees either side of a
 * point, that contain every point within `maxKm` of it on the sphere
 * `greatCircleKm` measures. Used only to reject airports cheaply; the distance
 * decides.
 *
 * A circle of angular radius r around latitude φ spans asin(sin r / cos φ) of
 * longitude, not r / cos φ: the second is the flat-map approximation and it
 * falls short as the circle nears a pole (Svalbard is 21.8° of longitude from
 * a point 496.7 km away, where the flat figure allows 21.7°). A circle that
 * reaches a pole spans every longitude.
 * @param {number} lat - Latitude in degrees.
 * @param {number} maxKm - Search radius in kilometres.
 * @returns {{latWindow: number, lonWindow: number}} Half-widths in degrees.
 */
function searchWindow(lat, maxKm) {
  const radius = maxKm / EARTH_RADIUS_KM;
  const latRad = (Math.abs(lat) * Math.PI) / 180;
  const latWindow = (radius * 180) / Math.PI;
  if (latRad + radius >= Math.PI / 2) return { latWindow, lonWindow: 180 };
  const lonWindow =
    (Math.asin(Math.sin(radius) / Math.cos(latRad)) * 180) / Math.PI;
  return { latWindow, lonWindow };
}

/**
 * The airports nearest a position that publish any frequency, nearest first.
 *
 * Linear scan with a cheap bounding-box reject before the great-circle call —
 * the pack is under ten thousand entries, so an index would cost more to build
 * and keep than it saves.
 * @param {number} lat - Latitude in degrees.
 * @param {number} lon - Longitude in degrees.
 * @param {{limit?: number, maxKm?: number, controlledOnly?: boolean}} [options]
 *   `limit` caps results (default 5); `maxKm` is the search radius (default
 *   250); `controlledOnly` drops advisory-only fields.
 * @returns {Promise<Array<{ident: string, name: string, lat: number,
 *   lon: number, distanceKm: number, controlled: boolean,
 *   frequencies: Array<{type: string, label: string, mhz: number}>}>>}
 *   Nearest airports, nearest first; empty when nothing is in range.
 */
export async function nearestAirportsWithFrequencies(lat, lon, options = {}) {
  const { limit = 5, maxKm = 250, controlledOnly = false } = options;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
  const { airports } = await loadPack();
  const { latWindow, lonWindow } = searchWindow(lat, maxKm);
  const hits = [];
  for (const airport of airports) {
    if (Math.abs(airport.lat - lat) > latWindow) continue;
    // Longitude difference the short way round, so a search near the
    // antimeridian does not reject the airport on the other side of it.
    const dLon = Math.abs(((airport.lon - lon + 540) % 360) - 180);
    if (dLon > lonWindow) continue;
    if (controlledOnly && !isControlled(airport)) continue;
    const distanceKm = greatCircleKm({ lat, lon }, airport);
    if (distanceKm > maxKm) continue;
    hits.push({ ...airport, distanceKm, controlled: isControlled(airport) });
  }
  hits.sort(
    (a, b) => a.distanceKm - b.distanceKm || (a.ident < b.ident ? -1 : 1),
  );
  return hits.slice(0, Math.max(0, limit));
}

/**
 * Look one airport up by its OurAirports ident (ICAO where one exists, else the
 * local code). The route enrichment carries IATA-or-ICAO codes, which are not
 * always the ident, so resolve a route airport by coordinates rather than here.
 * @param {string} ident - Airport ident, case-insensitive.
 * @returns {Promise<object|null>} The pack airport, or null when absent.
 */
export async function airportByIdent(ident) {
  const wanted = String(ident ?? '')
    .trim()
    .toUpperCase();
  if (!wanted) return null;
  const { airports } = await loadPack();
  return airports.find((a) => a.ident === wanted) || null;
}
