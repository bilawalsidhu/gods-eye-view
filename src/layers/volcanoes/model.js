import { volcanoConcern } from './records.js';
export const VOLCANO_OVERLAY_SOURCE_ID = 'volcanoes';
export const VOLCANO_OVERLAY_COHORT_LIMIT = 48;
export const VOLCANO_OVERLAY_COLLISION_CAPACITY = 32;

const CONCERN_COLORS = Object.freeze([
  '#8fa3ad', // unassigned or normal
  '#f2d024', // advisory / yellow
  '#ff8c1a', // watch / orange
  '#ff3b30', // warning / red
]);
/** CSS colour for a volcano's current status. */
export function volcanoColor(row) {
  return CONCERN_COLORS[volcanoConcern(row)];
}

/** Marker size in pixels: elevated volcanoes read first. */
export function volcanoPixelSize(row) {
  return 6 + volcanoConcern(row) * 3;
}

/** Status words for a label or summary, e.g. "WATCH / ORANGE". */
export function volcanoStatusText(row) {
  if (!row?.alertLevel && !row?.colorCode) return 'UNASSIGNED';
  return [row.alertLevel, row.colorCode].filter(Boolean).join(' / ');
}

/** Build the ambient label for one volcano above normal status. */
export function createVolcanoOverlayEntry({ row, position }) {
  return {
    id: String(row.stableId),
    position,
    variant: 'label',
    title: `${row.name} · ${row.alertLevel ?? row.colorCode}`,
    accent: volcanoColor(row),
    priority: volcanoConcern(row) * 1000,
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

/** Keep the most concerning volcanoes, with stable identity as the tie-break. */
export function selectVolcanoOverlayCohort(
  entries,
  limit = VOLCANO_OVERLAY_COHORT_LIMIT,
) {
  const cap = Math.max(
    0,
    Math.min(VOLCANO_OVERLAY_COHORT_LIMIT, Math.floor(Number(limit) || 0)),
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
 * Map one volcano row to a JSON-safe analyst record. Missing fields are null.
 * @returns {{id: string, name: string|null, lat: number|null,
 *   lon: number|null, elevationM: number|null, alertLevel: string|null,
 *   colorCode: string|null, concern: number, monitored: boolean,
 *   threat: string|null, region: string|null, noticeTimeMs: number|null}}
 */
export function mapAnalystRecord(row, index = 0) {
  const num = (value) => (Number.isFinite(value) ? value : null);
  return {
    id: row?.vnum ?? `VOLCANO-${String(index).padStart(4, '0')}`,
    name: row?.name ?? null,
    lat: num(row?.lat),
    lon: num(row?.lon),
    elevationM: num(row?.elevationM),
    alertLevel: row?.alertLevel ?? null,
    colorCode: row?.colorCode ?? null,
    concern: volcanoConcern(row),
    monitored: row?.monitored === true,
    threat: row?.threat ?? null,
    region: row?.region ?? null,
    noticeTimeMs: num(row?.noticeTimeMs),
  };
}

export {
  normalizeVolcanoSnapshot,
  volcanoConcern,
  VOLCANO_ALERT_LEVELS,
  VOLCANO_COLOR_CODES,
} from './records.js';
