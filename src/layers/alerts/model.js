import { ALERT_KINDS } from './detectors.js';
import { normalizeWatchZones } from './watchZones.js';

export const ALERTS_OVERLAY_SOURCE_ID = 'alerts';
export const ALERTS_OVERLAY_COHORT_LIMIT = 24;
export const ALERTS_OVERLAY_COLLISION_CAPACITY = 20;
export const ALERTS_STORAGE_KEY = 'gev.alerts.v1';
/** Alerts kept for display and query, worst first. */
export const ALERTS_LIMIT = 200;
/** A quake at least this strong, this recent, is a hazard worth a camera. */
export const HAZARD_QUAKE_MAGNITUDE = 4.5;
export const HAZARD_QUAKE_WINDOW_MS = 24 * 3_600_000;

const SEVERITY_COLORS = Object.freeze([
  '#8fa3ad',
  '#ffd84d',
  '#ff9f1a',
  '#ff3b30',
]);
const SEVERITY_MARKS = Object.freeze(['·', '◇', '▲', '■']);
/** CSS colour for an alert's severity (1-3). */
export function alertColor(alert) {
  return SEVERITY_COLORS[alert?.severity] ?? SEVERITY_COLORS[0];
}
/** A one-character mark for an alert's severity, for text lists. */
export function alertMark(alert) {
  return SEVERITY_MARKS[alert?.severity] ?? SEVERITY_MARKS[0];
}

/** Worst first, then by kind order, then by stable identity. */
export function sortAlerts(alerts) {
  return alerts
    .slice()
    .sort(
      (a, b) =>
        b.severity - a.severity ||
        ALERT_KINDS.indexOf(a.kind) - ALERT_KINDS.indexOf(b.kind) ||
        String(a.id).localeCompare(String(b.id)),
    );
}

/** Build the ambient label for one alert. */
export function createAlertOverlayEntry({ alert, position }) {
  return {
    id: String(alert.id),
    position,
    variant: 'label',
    title: alert.title,
    accent: alertColor(alert),
    priority: alert.severity * 1000,
    collisionGroup: 'ambient-label',
    paintLane: 'ambient-label',
    interactive: false,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: 14,
    verticalOnly: true,
    placement: 'above',
  };
}

/**
 * Turn hazard-layer analyst records into the hazards worth pairing with a
 * camera: strong recent quakes, volcanoes at watch or warning, and gauges in
 * moderate or major flood.
 */
export function notableHazards({ quakes, volcanoes, gauges }, nowMs) {
  const hazards = [];
  for (const quake of quakes ?? [])
    if (
      Number.isFinite(quake?.magnitude) &&
      quake.magnitude >= HAZARD_QUAKE_MAGNITUDE &&
      Number.isFinite(quake.timeMs) &&
      nowMs - quake.timeMs <= HAZARD_QUAKE_WINDOW_MS
    )
      hazards.push({
        id: String(quake.id),
        layer: 'earthquakes',
        // i18n-ignore: alert records are English data, read by analyst_query
        title: `M${quake.magnitude.toFixed(1)} earthquake${quake.place ? `, ${quake.place}` : ''}`,
        lat: quake.lat,
        lon: quake.lon,
        severity: quake.magnitude >= 6 ? 3 : 2,
        // Stronger quakes are felt, and seen, further away.
        radiusKm: quake.magnitude >= 6 ? 60 : 30,
      });
  for (const volcano of volcanoes ?? [])
    if (volcano?.concern >= 2)
      hazards.push({
        id: String(volcano.id),
        layer: 'volcanoes',
        title: `${volcano.name} (${volcano.alertLevel ?? volcano.colorCode})`,
        lat: volcano.lat,
        lon: volcano.lon,
        severity: volcano.concern >= 3 ? 3 : 2,
        radiusKm: 50,
      });
  for (const gauge of gauges ?? [])
    if (gauge?.severity >= 3)
      hazards.push({
        id: String(gauge.id),
        layer: 'flood-gauges',
        // i18n-ignore: alert records are English data, read by analyst_query
        title: `${gauge.category} flooding, ${gauge.waterbody ?? gauge.name}`,
        lat: gauge.lat,
        lon: gauge.lon,
        severity: gauge.severity >= 4 ? 3 : 2,
        radiusKm: 5,
      });
  return hazards;
}

/** Flatten cable GeoJSON into the paths the cable index reads. */
export function cablePaths(collection) {
  const cables = [];
  for (const [index, feature] of (collection?.features ?? []).entries()) {
    const geometry = feature?.geometry;
    const paths =
      geometry?.type === 'LineString'
        ? [geometry.coordinates]
        : geometry?.type === 'MultiLineString'
          ? geometry.coordinates
          : [];
    if (!paths.length) continue;
    cables.push({
      id: String(feature.properties?.id ?? feature.id ?? `cable-${index}`),
      name: feature.properties?.name ?? null,
      paths,
    });
  }
  return cables;
}

/** Read the stored zones and settings; anything unreadable is the default. */
export function readAlertSettings(storage) {
  const defaults = { zones: [], autoCue: true };
  try {
    const parsed = JSON.parse(storage?.getItem(ALERTS_STORAGE_KEY) ?? 'null');
    if (!parsed || typeof parsed !== 'object') return defaults;
    return {
      zones: normalizeWatchZones(parsed.zones),
      autoCue: parsed.autoCue !== false,
    };
  } catch {
    return defaults;
  }
}

/** Store zones and settings; a full or blocked store is not an error. */
export function writeAlertSettings(storage, { zones, autoCue }) {
  try {
    storage?.setItem(
      ALERTS_STORAGE_KEY,
      JSON.stringify({ zones, autoCue: autoCue !== false }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Map one alert to a JSON-safe analyst record.
 * @returns {{id: string, kind: string, severity: number, title: string,
 *   detail: string|null, lat: number|null, lon: number|null,
 *   altitudeM: number|null, subjectLayer: string|null,
 *   subjectId: string|null, relatedLayer: string|null,
 *   relatedId: string|null, firstSeenMs: number|null}}
 */
export function mapAnalystRecord(alert) {
  const num = (value) => (Number.isFinite(value) ? value : null);
  return {
    id: String(alert.id),
    kind: alert.kind,
    severity: alert.severity,
    title: alert.title,
    detail: alert.detail ?? null,
    lat: num(alert.lat),
    lon: num(alert.lon),
    altitudeM: num(alert.altitudeM),
    subjectLayer: alert.subject?.layer ?? null,
    subjectId: alert.subject ? String(alert.subject.id) : null,
    relatedLayer: alert.related?.layer ?? null,
    relatedId: alert.related ? String(alert.related.id) : null,
    firstSeenMs: num(alert.firstSeenMs),
  };
}

export { ALERT_KINDS } from './detectors.js';
