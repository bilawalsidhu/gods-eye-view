import { outageSeverity } from './records.js';
export const OUTAGE_OVERLAY_SOURCE_ID = 'power-outages';
export const OUTAGE_OVERLAY_COHORT_LIMIT = 40;
export const OUTAGE_OVERLAY_COLLISION_CAPACITY = 28;
/** Counties at or above this severity (1,000 customers) carry a label. */
export const OUTAGE_LABEL_SEVERITY = 2;

const SEVERITY_COLORS = Object.freeze([
  '#9fb3bd',
  '#ffe14d',
  '#ff9f1a',
  '#ff3b30',
]);
/** CSS colour for a county's outage size. */
export function outageColor(row) {
  return SEVERITY_COLORS[outageSeverity(row)];
}

/** Marker size in pixels, growing with the logarithm of customers out. */
export function outagePixelSize(row) {
  const customers = Math.max(1, row?.customersOut ?? 1);
  return Math.min(26, 5 + Math.log10(customers) * 4);
}

/** "36,376 out" style count for labels and summaries. */
export function outageCountText(row) {
  return `${Number(row?.customersOut ?? 0).toLocaleString('en-US')} out`;
}

/** Build the ambient label for one large county outage. */
export function createOutageOverlayEntry({ row, position }) {
  return {
    id: String(row.stableId),
    position,
    variant: 'label',
    title: `${row.county ?? row.fips}${row.state ? `, ${row.state}` : ''} · ${outageCountText(row)}`,
    accent: outageColor(row),
    priority:
      outageSeverity(row) * 1000 + Math.min(999, row.customersOut / 100),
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

/** Keep the largest outages, with stable identity as the tie-break. */
export function selectOutageOverlayCohort(
  entries,
  limit = OUTAGE_OVERLAY_COHORT_LIMIT,
) {
  const cap = Math.max(
    0,
    Math.min(OUTAGE_OVERLAY_COHORT_LIMIT, Math.floor(Number(limit) || 0)),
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
 * Map one county row to a JSON-safe analyst record. Missing fields are null.
 * @returns {{id: string, county: string|null, state: string|null,
 *   lat: number|null, lon: number|null, customersOut: number|null,
 *   severity: number, reportCount: number|null, utility: string|null,
 *   cause: string|null, startedAtMs: number|null}}
 */
export function mapAnalystRecord(row, index = 0) {
  const num = (value) => (Number.isFinite(value) ? value : null);
  return {
    id: row?.fips ?? `OUTAGE-${String(index).padStart(4, '0')}`,
    county: row?.county ?? null,
    state: row?.state ?? null,
    lat: num(row?.lat),
    lon: num(row?.lon),
    customersOut: num(row?.customersOut),
    severity: outageSeverity(row),
    reportCount: num(row?.reportCount),
    utility: row?.utilities?.[0] ?? null,
    cause: row?.cause ?? null,
    startedAtMs: num(row?.startedAtMs),
  };
}

export {
  normalizeOutageSnapshot,
  outageSeverity,
  OUTAGE_SEVERITY_THRESHOLDS,
} from './records.js';
