import { tsunamiSeverity } from './records.js';
export const TSUNAMI_OVERLAY_SOURCE_ID = 'tsunami';
export const TSUNAMI_OVERLAY_COHORT_LIMIT = 16;
export const TSUNAMI_OVERLAY_COLLISION_CAPACITY = 12;
/** An information statement is shown for this long after it is issued. */
export const TSUNAMI_INFORMATION_WINDOW_MS = 48 * 3_600_000;
/** A watch, advisory, threat or warning is shown for this long. */
export const TSUNAMI_ALERT_WINDOW_MS = 7 * 24 * 3_600_000;

const SEVERITY_COLORS = Object.freeze([
  '#8fd3ff', // information or unclassified
  '#ffe14d', // watch
  '#ff9f1a', // advisory
  '#ff6a3d', // threat
  '#ff2bd6', // warning
]);
/** CSS colour for a bulletin's level. */
export function tsunamiColor(row) {
  return SEVERITY_COLORS[tsunamiSeverity(row)];
}

/** Marker size in pixels: higher levels read first. */
export function tsunamiPixelSize(row) {
  return 8 + tsunamiSeverity(row) * 3;
}

/**
 * Whether a bulletin is recent enough to draw. The feeds keep each centre's
 * latest bulletin indefinitely, so an old one must not sit on the globe as if
 * it were news.
 */
export function tsunamiIsCurrent(row, nowMs) {
  const age = nowMs - row.issuedAtMs;
  return (
    age <
    (tsunamiSeverity(row) > 0
      ? TSUNAMI_ALERT_WINDOW_MS
      : TSUNAMI_INFORMATION_WINDOW_MS)
  );
}

/** Level words for a label, e.g. "TSUNAMI WARNING" or "Tsunami information". */
export function tsunamiLevelText(row) {
  if (tsunamiSeverity(row) > 0) return `TSUNAMI ${row.level}`;
  return row?.level ? 'Tsunami information' : 'Tsunami bulletin';
}

/** Build the ambient label for one drawn bulletin. */
export function createTsunamiOverlayEntry({ row, position }) {
  return {
    id: String(row.stableId),
    position,
    variant: 'label',
    title: `${tsunamiLevelText(row)}${row.magnitude === null ? '' : ` · M${row.magnitude.toFixed(1)}`} · ${row.center}`,
    accent: tsunamiColor(row),
    priority: tsunamiSeverity(row) * 1000 + (row.center === 'NTWC' ? 1 : 0),
    collisionGroup: 'ambient-label',
    paintLane: 'ambient-label',
    interactive: false,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: 15,
    verticalOnly: true,
    placement: 'above',
  };
}

/**
 * Map one bulletin to a JSON-safe analyst record. Missing fields are null.
 * @returns {{id: string, center: string|null, level: string|null,
 *   severity: number, region: string|null, magnitude: number|null,
 *   lat: number|null, lon: number|null, issuedAtMs: number|null,
 *   current: boolean}}
 */
export function mapAnalystRecord(row, index = 0, nowMs = Date.now()) {
  const num = (value) => (Number.isFinite(value) ? value : null);
  return {
    id: row?.stableId ?? `TSUNAMI-${String(index).padStart(4, '0')}`,
    center: row?.center ?? null,
    level: row?.level ?? null,
    severity: tsunamiSeverity(row),
    region: row?.region ?? null,
    magnitude: num(row?.magnitude),
    lat: num(row?.lat),
    lon: num(row?.lon),
    issuedAtMs: num(row?.issuedAtMs),
    current: Number.isFinite(row?.issuedAtMs)
      ? tsunamiIsCurrent(row, nowMs)
      : false,
  };
}

export {
  parseTsunamiFeed,
  normalizeTsunamiSnapshot,
  tsunamiSeverity,
  TSUNAMI_LEVELS,
  TSUNAMI_CENTERS,
} from './records.js';
