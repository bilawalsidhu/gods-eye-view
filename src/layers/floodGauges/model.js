import { floodSeverity } from './records.js';
export const FLOOD_GAUGE_OVERLAY_SOURCE_ID = 'flood-gauges';
export const FLOOD_GAUGE_OVERLAY_COHORT_LIMIT = 48;
export const FLOOD_GAUGE_OVERLAY_COLLISION_CAPACITY = 32;
/** Gauges at or above this severity (minor flooding) carry a label. */
export const FLOOD_GAUGE_LABEL_SEVERITY = 2;

// The National Weather Service's own flood category colours.
const SEVERITY_COLORS = Object.freeze([
  '#8fa3ad',
  '#ffe600', // action
  '#ff9900', // minor
  '#ff2a1a', // moderate
  '#cc33ff', // major
]);
/** CSS colour for a gauge's flood category. */
export function floodGaugeColor(row) {
  return SEVERITY_COLORS[floodSeverity(row)];
}

/** Marker size in pixels: worse flooding reads first. */
export function floodGaugePixelSize(row) {
  return 4 + floodSeverity(row) * 2;
}

/** Stage words for a label or summary, e.g. "MODERATE · 12.4 ft". */
export function floodGaugeStatusText(row) {
  const category = String(row?.category ?? '').toUpperCase() || 'UNKNOWN';
  return Number.isFinite(row?.stage)
    ? `${category} · ${row.stage} ${row.units ?? ''}`.trim()
    : category;
}

/** Build the ambient label for one flooding gauge. */
export function createFloodGaugeOverlayEntry({ row, position }) {
  return {
    id: String(row.stableId),
    position,
    variant: 'label',
    title: `${row.waterbody ?? row.name} · ${floodGaugeStatusText(row)}`,
    accent: floodGaugeColor(row),
    priority: floodSeverity(row) * 1000,
    collisionGroup: 'ambient-label',
    paintLane: 'ambient-label',
    interactive: false,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: 13,
    verticalOnly: true,
    placement: 'above',
  };
}

/** Keep the worst flooding, with stable identity as the tie-break. */
export function selectFloodGaugeOverlayCohort(
  entries,
  limit = FLOOD_GAUGE_OVERLAY_COHORT_LIMIT,
) {
  const cap = Math.max(
    0,
    Math.min(FLOOD_GAUGE_OVERLAY_COHORT_LIMIT, Math.floor(Number(limit) || 0)),
  );
  if (!Array.isArray(entries) || cap === 0) return [];
  return entries
    .slice()
    .sort(
      (a, b) =>
        b.priority - a.priority || String(a.id).localeCompare(String(b.id)),
    )
    .slice(0, cap);
}

/**
 * Map one gauge row to a JSON-safe analyst record. Missing fields are null.
 * @returns {{id: string, name: string|null, waterbody: string|null,
 *   state: string|null, lat: number|null, lon: number|null,
 *   category: string|null, severity: number, stage: number|null,
 *   units: string|null, floodStage: number|null, flowKcfs: number|null,
 *   observedAtMs: number|null}}
 */
export function mapAnalystRecord(row, index = 0) {
  const num = (value) => (Number.isFinite(value) ? value : null);
  return {
    id: row?.lid ?? `GAUGE-${String(index).padStart(4, '0')}`,
    name: row?.name ?? null,
    waterbody: row?.waterbody ?? null,
    state: row?.state ?? null,
    lat: num(row?.lat),
    lon: num(row?.lon),
    category: row?.category ?? null,
    severity: floodSeverity(row),
    stage: num(row?.stage),
    units: row?.units ?? null,
    floodStage: num(row?.floodStage),
    flowKcfs: num(row?.flowKcfs),
    observedAtMs: num(row?.observedAtMs),
  };
}

export {
  normalizeFloodGaugeSnapshot,
  floodSeverity,
  FLOOD_CATEGORIES,
} from './records.js';
