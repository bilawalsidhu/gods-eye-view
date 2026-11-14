/** FAA temporary flight restriction categories, as published. */
export const TFR_TYPES = Object.freeze([
  'SECURITY',
  'VIP',
  'HAZARDS',
  'SPACE OPERATIONS',
  'AIR SHOWS/SPORTS',
  'UAS PUBLIC GATHERING',
  'SPECIAL',
  'OTHER',
]);
/** What an altitude limit is measured from. */
export const TFR_ALTITUDE_REFERENCES = Object.freeze(['AGL', 'MSL']);
export const FEET_TO_METERS = 0.3048;
export const TFR_MAX_RING_VERTICES = 2000;
// A detail area further than this (summed bounding-box error, degrees) from a
// published polygon is not that polygon's area.
const AREA_MATCH_TOLERANCE_DEG = 0.2;

const text = (value) => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || null;
};
const finiteOrNull = (value) => (Number.isFinite(value) ? value : null);
const tag = (xml, name) =>
  text(new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]);

// The detail's times are UTC whatever display zone the notice names: they
// match the UTC period in the NOTAM text digit for digit (checked against live
// notices labelled EDT, CDT and PDT).
function notamTime(value) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})$/.exec(value ?? '');
  if (!match) return null;
  const ms = Date.parse(`${match[1]}T${match[2]}Z`);
  return Number.isFinite(ms) ? ms : null;
}

function altitude(code, value, unit) {
  const number = /^\d{1,6}$/.test(value ?? '') ? Number(value) : null;
  if (number === null) return { ft: null, ref: null };
  if (unit === 'FL') return { ft: number * 100, ref: 'MSL' };
  if (unit !== 'FT') return { ft: null, ref: null };
  if (code === 'HEI') return { ft: number, ref: 'AGL' };
  if (code === 'ALT') return { ft: number, ref: 'MSL' };
  return { ft: null, ref: null };
}

function degrees(value, positive, negative, limit) {
  const match = /^(\d{1,3}(?:\.\d+)?)([NSEW])$/.exec(value ?? '');
  if (!match || (match[2] !== positive && match[2] !== negative)) return null;
  const number = Number(match[1]) * (match[2] === negative ? -1 : 1);
  return Math.abs(number) <= limit ? number : null;
}

function boundsOf(points) {
  if (!points.length) return null;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lon, lat] of points) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return [west, south, east, north];
}

/**
 * Read the effective period and the vertical limits of each area from one FAA
 * TFR detail document (XNOTAM XML).
 *
 * Only the handful of scalar fields the layer needs are read, by tag name;
 * nothing is evaluated and no markup is passed on. Returns null when the
 * document names no area.
 * @param {unknown} xml
 * @returns {{effectiveMs: number|null, expireMs: number|null,
 *   areas: Array<{name: string|null, lowerFt: number|null,
 *   lowerRef: string|null, upperFt: number|null, upperRef: string|null,
 *   bounds: number[]|null}>}|null}
 */
export function parseTfrDetail(xml) {
  if (typeof xml !== 'string' || !xml.includes('<TFRAreaGroup>')) return null;
  const [head, ...groups] = xml.split('<TFRAreaGroup>');
  const areas = groups.map((group) => {
    const lower = altitude(
      tag(group, 'codeDistVerLower'),
      tag(group, 'valDistVerLower'),
      tag(group, 'uomDistVerLower'),
    );
    const upper = altitude(
      tag(group, 'codeDistVerUpper'),
      tag(group, 'valDistVerUpper'),
      tag(group, 'uomDistVerUpper'),
    );
    // The merged area is the outline the FAA publishes as the polygon.
    const merged = group.split('<abdMergedArea>')[1] ?? group;
    const points = [];
    for (const vertex of merged.split('<Avx>').slice(1)) {
      const lat = degrees(tag(vertex, 'geoLat'), 'N', 'S', 90);
      const lon = degrees(tag(vertex, 'geoLong'), 'E', 'W', 180);
      if (lat !== null && lon !== null) points.push([lon, lat]);
    }
    return {
      name: tag(group, 'txtName'),
      lowerFt: lower.ft,
      lowerRef: lower.ref,
      upperFt: upper.ft,
      upperRef: upper.ref,
      bounds: boundsOf(points),
    };
  });
  return {
    effectiveMs: notamTime(tag(head, 'dateEffective')),
    expireMs: notamTime(tag(head, 'dateExpire')),
    areas,
  };
}

function ringOf(geometry) {
  if (geometry?.type !== 'Polygon') return null;
  const outer = geometry.coordinates?.[0];
  if (
    !Array.isArray(outer) ||
    outer.length < 4 ||
    outer.length > TFR_MAX_RING_VERTICES
  )
    return null;
  const ring = [];
  for (const point of outer) {
    const lon = point?.[0];
    const lat = point?.[1];
    if (
      !Number.isFinite(lon) ||
      Math.abs(lon) > 180 ||
      !Number.isFinite(lat) ||
      Math.abs(lat) > 90
    )
      return null;
    ring.push([lon, lat]);
  }
  return ring;
}

// "YYYYMMDDHHMM" in UTC.
function modifiedTime(value) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(value ?? '');
  if (!match) return null;
  const ms = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
  );
  return Number.isFinite(ms) ? ms : null;
}

function limitsFor(bounds, detail) {
  const none = { lowerFt: null, lowerRef: null, upperFt: null, upperRef: null };
  const areas = detail?.areas ?? [];
  if (!areas.length) return none;
  let best = null;
  let bestError = Infinity;
  for (const area of areas) {
    if (!area.bounds) continue;
    const error = area.bounds.reduce(
      (sum, value, index) => sum + Math.abs(value - bounds[index]),
      0,
    );
    if (error < bestError) {
      best = area;
      bestError = error;
    }
  }
  if (best && bestError <= AREA_MATCH_TOLERANCE_DEG) {
    const { lowerFt, lowerRef, upperFt, upperRef } = best;
    return { lowerFt, lowerRef, upperFt, upperRef };
  }
  // A single-area notice needs no geometric match.
  if (areas.length === 1) {
    const { lowerFt, lowerRef, upperFt, upperRef } = areas[0];
    return { lowerFt, lowerRef, upperFt, upperRef };
  }
  // Several areas and none matches this polygon: claim no limits rather than
  // attach another area's.
  return none;
}

/**
 * Join the FAA's published TFR polygons with the vertical limits and effective
 * period from each notice's detail document.
 *
 * Returns null when the polygon collection is malformed. A polygon the layer
 * cannot draw is skipped. A notice whose detail is missing keeps its polygon
 * with null limits and times: unknown, not unrestricted.
 * @param {unknown} collection GeoJSON FeatureCollection from the FAA WFS.
 * @param {Map<string, object|null>|object} [details] parseTfrDetail results
 *   by NOTAM number (e.g. "6/6654").
 * @returns {Array<object>|null}
 */
export function buildAirspaceRows(collection, details = new Map()) {
  if (!Array.isArray(collection?.features)) return null;
  const lookup = (id) =>
    details instanceof Map ? details.get(id) : details?.[id];
  const rows = [];
  const parts = new Map();
  for (const feature of collection.features) {
    const properties = feature?.properties;
    if (!properties || typeof properties !== 'object') return null;
    const notamId = /^(\d\/\d{4})(?:-|$)/.exec(
      text(properties.NOTAM_KEY) ?? '',
    )?.[1];
    const ring = ringOf(feature.geometry);
    if (!notamId || !ring) continue;
    const part = (parts.get(notamId) ?? 0) + 1;
    parts.set(notamId, part);
    const bounds = boundsOf(ring);
    const detail = lookup(notamId) ?? null;
    const legal = text(properties.LEGAL)?.toUpperCase() ?? null;
    rows.push({
      stableId: `${notamId}#${part}`,
      notamId,
      type: TFR_TYPES.includes(legal) ? legal : 'OTHER',
      title: text(properties.TITLE) ?? `TFR ${notamId}`, // i18n-ignore: NOTAM id
      state: text(properties.STATE)?.toUpperCase() ?? null,
      facility: text(properties.CNS_LOCATION_ID)?.toUpperCase() ?? null,
      lat: (bounds[1] + bounds[3]) / 2,
      lon: (bounds[0] + bounds[2]) / 2,
      ring,
      ...limitsFor(bounds, detail),
      effectiveMs: detail?.effectiveMs ?? null,
      expireMs: detail?.expireMs ?? null,
      modifiedMs: modifiedTime(text(properties.LAST_MODIFICATION_DATETIME)),
      url: `https://tfr.faa.gov/tfr3/?page=detail_${notamId.replace('/', '_')}`,
    });
  }
  return rows;
}

const altitudeOk = (ft, ref) =>
  (ft === null && ref === null) ||
  (Number.isFinite(ft) &&
    ft >= 0 &&
    ft <= 999_999 &&
    TFR_ALTITUDE_REFERENCES.includes(ref));
const timeOk = (value) => value === null || Number.isFinite(value);

/**
 * Validate a snapshot from the same-origin airspace route. Returns null when
 * the payload or any row is malformed, so the last good snapshot is kept.
 * @param {unknown} payload `{ rows }` as served by `/api/airspace`.
 * @returns {Array<object>|null}
 */
export function normalizeAirspaceSnapshot(payload) {
  if (!Array.isArray(payload?.rows)) return null;
  const ids = new Set();
  const rows = [];
  for (const row of payload.rows) {
    const ring = ringOf({ type: 'Polygon', coordinates: [row?.ring] });
    if (
      !ring ||
      typeof row.stableId !== 'string' ||
      !/^\d\/\d{4}#\d{1,3}$/.test(row.stableId) ||
      ids.has(row.stableId) ||
      row.notamId !== row.stableId.split('#')[0] ||
      !TFR_TYPES.includes(row.type) ||
      !text(row.title) ||
      !Number.isFinite(row.lat) ||
      !Number.isFinite(row.lon) ||
      !altitudeOk(row.lowerFt, row.lowerRef) ||
      !altitudeOk(row.upperFt, row.upperRef) ||
      !timeOk(row.effectiveMs) ||
      !timeOk(row.expireMs)
    )
      return null;
    ids.add(row.stableId);
    rows.push({
      stableId: row.stableId,
      notamId: row.notamId,
      type: row.type,
      title: text(row.title),
      state: text(row.state),
      facility: text(row.facility),
      lat: row.lat,
      lon: row.lon,
      ring,
      lowerFt: row.lowerFt,
      lowerRef: row.lowerRef,
      upperFt: row.upperFt,
      upperRef: row.upperRef,
      effectiveMs: row.effectiveMs,
      expireMs: row.expireMs,
      modifiedMs: finiteOrNull(row.modifiedMs),
      url: `https://tfr.faa.gov/tfr3/?page=detail_${row.notamId.replace('/', '_')}`,
    });
  }
  return rows;
}

/**
 * Where a restriction stands at a moment: 'active', 'upcoming' or 'expired'.
 * A restriction with no published start is treated as already in effect, and
 * one with no published end as open-ended, which is how the FAA lists
 * standing restrictions.
 */
export function tfrStatus(row, nowMs) {
  if (Number.isFinite(row?.expireMs) && nowMs >= row.expireMs) return 'expired';
  if (Number.isFinite(row?.effectiveMs) && nowMs < row.effectiveMs)
    return 'upcoming';
  return 'active';
}

/** Whether a point lies inside a restriction's outline (even-odd rule). */
export function tfrContainsPoint(row, point) {
  const ring = row?.ring;
  const lon = point?.lon;
  const lat = point?.lat;
  if (!Array.isArray(ring) || !Number.isFinite(lon) || !Number.isFinite(lat))
    return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    )
      inside = !inside;
  }
  return inside;
}

/** Limit words for a label or summary, e.g. "SFC-3000 ft AGL". */
export function tfrLimitsText(row) {
  const one = (ft, ref) =>
    ft === null || ft === undefined
      ? null
      : ft === 0
        ? 'SFC'
        : ref === 'MSL' && ft >= 18_000 && ft % 100 === 0
          ? `FL${ft / 100}`
          : `${ft} ft ${ref}`;
  const lower = one(row?.lowerFt, row?.lowerRef);
  const upper = one(row?.upperFt, row?.upperRef);
  if (!lower && !upper) return 'limits unknown';
  return `${lower ?? '?'}-${upper ?? '?'}`;
}
