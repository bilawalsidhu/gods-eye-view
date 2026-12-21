/**
 * Projected coordinates converted to longitude and latitude on import, from
 * the system a Shapefile's `.prj` describes. proj4 reads the well-known text
 * and is loaded only when such a file arrives.
 */
import { GeoImportError } from './geoImportShared.js';
import { msg } from '../i18n/marker.js';

const UNREADABLE = msg(
  'That Shapefile’s coordinate system, {system}, cannot be converted to longitude and latitude.',
);

// Shifts to WGS84 (TOWGS84: metres, arc-seconds, ppm) for datums whose
// `.prj` usually carries none and proj4 does not know by that name: without
// one, their coordinates land 30–460 m off.
// DHDN (Germany): proj4's `potsdam`, EPSG:1777; about 3 m.
const DHDN = '598.1,73.7,418.2,0.202,0.045,-2.455,6.7';
// NTF (France): IGN's, as proj4 lists for EPSG:4275; about 2 m.
const NTF = '-168,-60,320';
// NAD27: the contiguous US mean proj4 lists for EPSG:4267; 3 m at Meades Ranch.
const NAD27 = '-8,160,176';
// Tokyo (Japan): 1 m at Japan's geodetic origin.
const TOKYO = '-146.414,507.337,680.507';
// ED50 (Europe): EPSG:1133, the western European mean; about 10 m.
const ED50 = '-87,-98,-121';
// Pulkovo 1942 (Russia): EPSG:1254; about 10 m.
const PULKOVO_1942 = '28,-130,-95';

/** The shifts by DATUM name, without case, punctuation or a leading `D_`. */
const DATUM_SHIFTS = new Map([
  ['deutscheshauptdreiecksnetz', DHDN],
  ['dhdn', DHDN],
  ['ntf', NTF],
  ['nouvelletriangulationfrancaise', NTF],
  ['nouvelletriangulationfrancaiseparis', NTF],
  ['northamerican1927', NAD27],
  ['northamericandatum1927', NAD27],
  ['nad27', NAD27],
  ['tokyo', TOKYO],
  ['european1950', ED50],
  ['europeandatum1950', ED50],
  ['ed50', ED50],
  ['pulkovo1942', PULKOVO_1942],
]);

const stripBom = (text) => String(text ?? '').replace(/^﻿/, '');

/**
 * The system's name from its `.prj`, readable: the part after the last
 * " / " (EPSG's "OSGB 1936 / British National Grid"), underscores as spaces
 * (ESRI's "British_National_Grid"). The projected system's own name, also
 * inside a wrapper (COMPD_CS); unnamed, its projection method's name; with
 * neither, the outermost name (LOCAL_CS).
 * @param {string} wkt
 * @returns {string}
 */
export function projectionName(wkt) {
  const text = stripBom(wkt);
  const own = /\b(?:PROJCS|PROJCRS|PROJECTEDCRS)\s*[[(]\s*"([^"]*)"/i.exec(
    text,
  )?.[1];
  const method = /\b(?:PROJECTION|METHOD)\s*[[(]\s*"([^"]*)"/i.exec(text)?.[1];
  const outer = /^\s*\w+\s*[[(]\s*"([^"]*)"/.exec(text)?.[1];
  const readable = (name) =>
    String(name ?? '')
      .split(' / ')
      .pop()
      .replace(/_/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
  return readable(own) || readable(method) || readable(outer) || '?';
}

/**
 * The refusal for a coordinate system that cannot be converted, naming it.
 * @param {string} system As `projectionName` gives it.
 * @returns {GeoImportError}
 */
export function unreadableSystemError(system) {
  return new GeoImportError(
    `That Shapefile’s coordinate system, ${system}, cannot be converted to longitude and latitude.`,
    UNREADABLE,
    { system },
  );
}

/** The index of the `]` closing the bracket opened at `open`, or -1. */
function closingBracket(text, open) {
  let depth = 0;
  let quoted = false;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === '[') depth += 1;
    else if (c === ']' && --depth === 0) return i;
  }
  return -1;
}

/**
 * Well-known text 1 with a datum shift from DATUM_SHIFTS added to its DATUM,
 * when it has none of its own; anything else unchanged.
 * @param {string} wkt
 * @returns {string}
 */
export function withDatumShift(wkt) {
  const text = stripBom(wkt).trim();
  if (!/^PROJCS\s*\[/i.test(text) || /\bTOWGS84\s*\[/i.test(text)) return text;
  const datum = /\bDATUM\s*\[\s*"([^"]*)"/i.exec(text);
  if (!datum) return text;
  const key = datum[1]
    .toLowerCase()
    .replace(/^d_/, '')
    .replace(/[^a-z0-9]/g, '');
  const shift = DATUM_SHIFTS.get(key);
  const close = closingBracket(text, text.indexOf('[', datum.index));
  if (!shift || close < 0) return text;
  return `${text.slice(0, close)},TOWGS84[${shift}]${text.slice(close)}`;
}

/**
 * Read a `.prj`'s projected system: its readable name and a conversion of
 * one x/y pair to `[longitude, latitude]` on WGS84 (null where it fails).
 * Loads proj4. Refuses, naming the system, a `.prj` proj4 cannot read.
 * @param {string} wkt
 * @returns {Promise<{system: string, toLonLat: (x: number, y: number) => number[]|null}>}
 */
export async function projectionToLonLat(wkt) {
  const system = projectionName(wkt);
  const { default: proj4 } = await import('proj4');
  let forward;
  try {
    ({ forward } = proj4(withDatumShift(wkt), 'WGS84'));
  } catch {
    // proj4 throws strings as well as errors.
    throw unreadableSystemError(system);
  }
  return {
    system,
    toLonLat(x, y) {
      try {
        return forward([x, y]);
      } catch {
        return null;
      }
    },
  };
}
