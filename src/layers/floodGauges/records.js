/** NWS flood categories a gauge can be at or above, least severe first. */
export const FLOOD_CATEGORIES = Object.freeze([
  'action',
  'minor',
  'moderate',
  'major',
]);

const text = (value) => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || null;
};
// The service publishes every reading as a string, with blanks and sentinel
// negatives for "not measured".
const reading = (value) => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) && number > -900 ? number : null;
};
const gaugeUrl = (value) => {
  try {
    const url = new URL(String(value ?? ''));
    return url.protocol === 'https:' &&
      url.hostname === 'water.noaa.gov' &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
};
// Observation times arrive as "YYYY-MM-DD HH:MM:SS" in UTC with no zone.
const observedAt = (value) => {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(
    String(value ?? '').trim(),
  );
  if (!match) return null;
  const ms = Date.parse(`${match[1]}T${match[2]}Z`);
  return Number.isFinite(ms) ? ms : null;
};

/**
 * Normalize an "Observed River Stages" query response from the NOAA river
 * gauge map service into gauges at or above action stage.
 *
 * Returns null when the payload is malformed or reports a service error, so
 * the last good snapshot is kept. A gauge the service lists outside the four
 * flood categories, or without identity or position, is skipped.
 * @param {unknown} payload Parsed ArcGIS JSON query response.
 * @returns {Array<object>|null}
 */
export function normalizeFloodGaugeSnapshot(payload) {
  if (!payload || typeof payload !== 'object' || payload.error) return null;
  if (!Array.isArray(payload.features)) return null;
  const rows = [];
  const ids = new Set();
  for (const feature of payload.features) {
    const attributes = feature?.attributes;
    if (!attributes || typeof attributes !== 'object') return null;
    const lid = text(attributes.gaugelid)?.toUpperCase() ?? null;
    const category = text(attributes.status)?.toLowerCase() ?? null;
    const lat = attributes.latitude;
    const lon = attributes.longitude;
    if (
      !lid ||
      !/^[A-Z0-9]{3,10}$/.test(lid) ||
      !FLOOD_CATEGORIES.includes(category) ||
      !Number.isFinite(lat) ||
      Math.abs(lat) > 90 ||
      !Number.isFinite(lon) ||
      Math.abs(lon) > 180
    )
      continue;
    // The service occasionally repeats a gauge; the first row wins.
    if (ids.has(lid)) continue;
    ids.add(lid);
    rows.push({
      stableId: lid,
      lid,
      name: text(attributes.location) ?? lid,
      waterbody: text(attributes.waterbody),
      state: text(attributes.state)?.toUpperCase() ?? null,
      office: text(attributes.wfo)?.toUpperCase() ?? null,
      lat,
      lon,
      category,
      stage: reading(attributes.observed),
      units: text(attributes.units),
      flowKcfs:
        text(attributes.secunit) === 'kcfs'
          ? reading(attributes.secvalue)
          : null,
      actionStage: reading(attributes.action),
      floodStage: reading(attributes.flood),
      moderateStage: reading(attributes.moderate),
      majorStage: reading(attributes.major),
      observedAtMs: observedAt(attributes.obstime),
      url: gaugeUrl(attributes.url),
    });
  }
  return rows;
}

/** 1-4 for action, minor, moderate, major; 0 for anything else. */
export function floodSeverity(row) {
  return FLOOD_CATEGORIES.indexOf(row?.category) + 1;
}
