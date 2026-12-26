import { msg } from '../../i18n/marker.js';
import {
  droneAirspaceAltitude,
  normalizePolygons,
} from '../droneAirspace/records.js';

/** Longest a country's zones stay in use while its source cannot be read. */
export const ZONES_STALE_MAX_MS = 24 * 60 * 60 * 1000;

/** How far, in metres, a drawn outline may be from the published one. */
export const OUTLINE_TOLERANCE_M = 20;

/** Coordinates are kept to about a metre. */
const COORDINATE_DIGITS = 1e5;
const METRES_PER_DEGREE = 111_320;
/** The largest part of its area an outline may gain or lose. */
const AREA_CHANGE_MAX = 0.05;
/** Below this an outline has no area to draw: it is a line or a point. */
const MIN_AREA_M2 = 1;

/** ED-269 and ED-318 reason codes, and the FAA's one reason, in words. */
export const ZONE_REASONS = Object.freeze({
  AIR_TRAFFIC: msg('Air traffic'),
  SENSITIVE: msg('Sensitive site'),
  PRIVACY: msg('Privacy'),
  POPULATION: msg('People on the ground'),
  NATURE: msg('Nature protection'),
  NOISE: msg('Noise'),
  EMERGENCY: msg('Emergency'),
  SECURITY: msg('National security'),
});

/**
 * The class of an ED-269 or ED-318 restriction type; null, never a harmless
 * one, for a type this list does not have.
 */
export const ED_CLASSES = Object.freeze({
  PROHIBITED: 'prohibited',
  REQ_AUTHORISATION: 'permission',
  REQ_AUTHORIZATION: 'permission',
  CONDITIONAL: 'conditions',
});

export const textOrNull = (value) =>
  (typeof value === 'string' ? value.trim() : '') || null;

/** A height as `SFC`, `120 m AGL`, `4,500 ft MSL` or `Unlimited`; else null. */
export function zoneHeight(value, unit, reference) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  // ED-269 writes "no upper limit" as 99999.
  if (number >= 99_999) return 'Unlimited';
  const from = reference === 'AMSL' ? 'MSL' : reference;
  if (from !== 'AGL' && from !== 'MSL') return null;
  if (/^ft$/i.test(unit))
    return droneAirspaceAltitude(number, 'FT', from === 'AGL' ? 'SFC' : from);
  if (!/^m$/i.test(unit)) return null;
  if (number === 0 && from === 'AGL') return 'SFC';
  return `${Math.round(number).toLocaleString('en-US')} m ${from}`;
}

function limitOf(value) {
  if (value === null || value === undefined || value === '')
    return { ms: null, read: true };
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? { ms, read: true } : { ms: null, read: false };
}

/**
 * Read a zone's windows, `[start, end]` pairs of date texts or epoch ms.
 * A limit that cannot be read is open, so the zone counts as in force, and
 * `timesUnclear` says so.
 * @returns {{periods: Array<[number|null, number|null]>, timesUnclear?: true}}
 */
export function zonePeriods(windows) {
  let unclear = false;
  const periods = windows.map((window) =>
    window.map((value) => {
      const limit = Number.isFinite(value)
        ? { ms: value, read: true }
        : limitOf(value);
      if (!limit.read) unclear = true;
      return limit.ms;
    }),
  );
  return { periods, ...(unclear && { timesUnclear: true }) };
}

/** The area of a closed ring of a zone's size, in square metres. */
export function ringAreaM2(ring) {
  const [lon0, lat0] = ring[0];
  const scale = METRES_PER_DEGREE * Math.cos((lat0 * Math.PI) / 180);
  let sum = 0;
  for (let i = 1; i < ring.length; i += 1) {
    const [x1, y1] = ring[i - 1];
    const [x2, y2] = ring[i];
    sum += (x1 - lon0) * (y2 - lat0) - (x2 - lon0) * (y1 - lat0);
  }
  return Math.abs(sum / 2) * scale * METRES_PER_DEGREE;
}

/** The area of a polygon without its holes, in square metres. */
export const polygonAreaM2 = ([outer, ...holes]) =>
  holes.reduce((area, hole) => area - ringAreaM2(hole), ringAreaM2(outer));

/**
 * Drop the points of a closed ring that move it by less than `toleranceM`. A
 * ring that would gain or lose more than 5% of its area (a small site) gets
 * half the tolerance until it does not, or stays as published.
 */
export function simplifyRing(ring, toleranceM) {
  const area = ringAreaM2(ring);
  for (let tolerance = toleranceM; tolerance >= 1; tolerance /= 2) {
    const simple = dropPoints(ring, tolerance);
    if (Math.abs(ringAreaM2(simple) - area) <= area * AREA_CHANGE_MAX)
      return simple;
  }
  return ring;
}

function dropPoints(ring, toleranceM) {
  if (ring.length <= 4) return ring;
  const [lon0, lat0] = ring[0];
  const scale = METRES_PER_DEGREE * Math.cos((lat0 * Math.PI) / 180);
  const xs = ring.map(([lon]) => (lon - lon0) * scale);
  const ys = ring.map(([, lat]) => (lat - lat0) * METRES_PER_DEGREE);
  const last = ring.length - 1;
  // A ring starts and ends at one point: split it at the farthest one.
  let far = 1;
  for (let i = 2; i < last; i += 1)
    if (Math.hypot(xs[i], ys[i]) > Math.hypot(xs[far], ys[far])) far = i;
  const keep = new Set([0, far, last]);
  const spans = [
    [0, far],
    [far, last],
  ];
  while (spans.length) {
    const [a, b] = spans.pop();
    const dx = xs[b] - xs[a];
    const dy = ys[b] - ys[a];
    const length2 = dx * dx + dy * dy;
    let worst = -1;
    let distance = toleranceM;
    for (let i = a + 1; i < b; i += 1) {
      const x = xs[i] - xs[a];
      const y = ys[i] - ys[a];
      const along = length2
        ? Math.max(0, Math.min(1, (x * dx + y * dy) / length2))
        : 0;
      const off = Math.hypot(x - along * dx, y - along * dy);
      if (off > distance) {
        distance = off;
        worst = i;
      }
    }
    if (worst > 0) {
      keep.add(worst);
      spans.push([a, worst], [worst, b]);
    }
  }
  // Fewer than three corners is no outline.
  return keep.size < 4 ? ring : ring.filter((_, index) => keep.has(index));
}

const rounded = ([lon, lat]) => [
  Math.round(lon * COORDINATE_DIGITS) / COORDINATE_DIGITS,
  Math.round(lat * COORDINATE_DIGITS) / COORDINATE_DIGITS,
];

/**
 * One zone as the browser gets it: the facts that are known and a simplified
 * outline. Null when it has no id, or no outline with an area to draw.
 * @param {{stableId: string|null, name: string|null, zoneClass: string|null,
 *   rule?: string|null, reason?: string, authority?: string|null,
 *   lowerAltitude?: string|null, upperAltitude?: string|null,
 *   overGrams?: number, aboveMetres?: number, hours?: string|null, periods?: Array<[number|null, number|null]>,
 *   timesUnclear?: boolean}} facts
 * @param {unknown} geometry GeoJSON Polygon or MultiPolygon.
 * @param {number} [toleranceM]
 */
export function zoneRow(facts, geometry, toleranceM = OUTLINE_TOLERANCE_M) {
  const polygons = normalizePolygons(geometry);
  if (!facts.stableId || !polygons?.length) return null;
  const row = {};
  for (const [field, value] of Object.entries(facts))
    if (value !== null && value !== undefined) row[field] = value;
  if (!Object.hasOwn(ZONE_REASONS, row.reason ?? '')) delete row.reason;
  row.polygons = polygons
    .map((rings) =>
      rings
        .map((ring) => simplifyRing(ring, toleranceM).map(rounded))
        .filter((ring, index) => !index || ringAreaM2(ring) >= MIN_AREA_M2),
    )
    .filter(([outer]) => ringAreaM2(outer) >= MIN_AREA_M2);
  return row.polygons.length ? row : null;
}

/**
 * A country's zones from what its adapter read, null for each it could not
 * read. Null when there is none at all: a failed read, not an open sky.
 */
export function zoneSnapshot(zones) {
  const rows = [];
  const ids = new Set();
  for (const zone of zones) {
    if (!zone || ids.has(zone.stableId)) continue;
    ids.add(zone.stableId);
    rows.push(zone);
  }
  return rows.length ? { rows, notShown: zones.length - rows.length } : null;
}

/** The features of a GeoJSON answer; throws when it is not one. */
export function featuresOf(payload) {
  if (!Array.isArray(payload?.features) || !payload.features.length)
    throw new Error('invalid_snapshot');
  return payload.features;
}

/** @returns {'active'|'upcoming'|'ended'} */
export function zoneStatus({ periods }, nowMs) {
  if (!periods?.length) return 'active';
  if (
    periods.some(
      ([start, end]) =>
        (start === null || start <= nowMs) && (end === null || end > nowMs),
    )
  )
    return 'active';
  return periods.some(([start]) => start !== null && start > nowMs)
    ? 'upcoming'
    : 'ended';
}

/** When any of these zones next starts or stops being in force; else null. */
export function zonesNextChange(rows, nowMs) {
  let next = Infinity;
  for (const { periods } of rows)
    for (const limit of periods?.flat() ?? [])
      if (limit !== null && limit > nowMs && limit < next) next = limit;
  return Number.isFinite(next) ? next : null;
}
