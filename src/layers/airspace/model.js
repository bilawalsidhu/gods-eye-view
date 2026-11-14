import { FEET_TO_METERS, tfrLimitsText, tfrStatus } from './records.js';
export const AIRSPACE_OVERLAY_SOURCE_ID = 'airspace';
export const AIRSPACE_OVERLAY_COHORT_LIMIT = 40;
export const AIRSPACE_OVERLAY_COLLISION_CAPACITY = 28;
/** Restrictions starting within this window are drawn faintly as upcoming. */
export const AIRSPACE_UPCOMING_WINDOW_MS = 24 * 3_600_000;
/** Height drawn for a restriction whose ceiling the FAA detail did not give. */
export const AIRSPACE_UNKNOWN_CEILING_M = 900;
/** Drawn ceiling for restrictions that reach the upper flight levels. */
export const AIRSPACE_MAX_DRAWN_CEILING_M = 20_000;
const MIN_DRAWN_THICKNESS_M = 60;

const TYPE_COLORS = Object.freeze({
  SECURITY: '#ff4d4d',
  VIP: '#ff2bd6',
  HAZARDS: '#ff9f1a',
  'SPACE OPERATIONS': '#7c8cff',
  'AIR SHOWS/SPORTS': '#33d6c2',
  'UAS PUBLIC GATHERING': '#ffe14d',
  SPECIAL: '#c9a0ff',
  OTHER: '#b8c4cc',
});
const TYPE_PRIORITY = Object.freeze({
  VIP: 7,
  'SPACE OPERATIONS': 6,
  HAZARDS: 5,
  SECURITY: 4,
  SPECIAL: 3,
  'AIR SHOWS/SPORTS': 2,
  'UAS PUBLIC GATHERING': 1,
  OTHER: 0,
});
/** CSS colour for a restriction's category. */
export function airspaceColor(row) {
  return TYPE_COLORS[row?.type] ?? TYPE_COLORS.OTHER;
}

/**
 * Whether a restriction is drawn now: in effect, or starting within a day.
 * @returns {'active'|'upcoming'|null}
 */
export function airspaceDisplayStatus(row, nowMs) {
  const status = tfrStatus(row, nowMs);
  if (status === 'active') return 'active';
  if (
    status === 'upcoming' &&
    row.effectiveMs - nowMs <= AIRSPACE_UPCOMING_WINDOW_MS
  )
    return 'upcoming';
  return null;
}

/**
 * The drawn floor and ceiling of a restriction, in metres above the ellipsoid.
 *
 * Limits given above ground level are lifted by the ground height under the
 * restriction; limits given above mean sea level are used as heights directly,
 * which ignores the geoid offset (tens of metres) and is well inside the
 * precision a restriction volume is drawn at. A volume never starts below
 * ground and always has visible thickness.
 * @param {object} row
 * @param {number} [groundM] Ground height under the restriction.
 */
export function airspaceVolumeM(row, groundM = 0) {
  const ground = Number.isFinite(groundM) ? groundM : 0;
  const height = (ft, ref) =>
    ref === 'AGL' ? ground + ft * FEET_TO_METERS : ft * FEET_TO_METERS;
  const floor =
    row?.lowerFt === null || row?.lowerFt === undefined
      ? ground
      : Math.max(ground, height(row.lowerFt, row.lowerRef));
  const ceilingKnown = row?.upperFt !== null && row?.upperFt !== undefined;
  const ceiling = ceilingKnown
    ? Math.min(AIRSPACE_MAX_DRAWN_CEILING_M, height(row.upperFt, row.upperRef))
    : floor + AIRSPACE_UNKNOWN_CEILING_M;
  return {
    floorM: floor,
    ceilingM: Math.max(floor + MIN_DRAWN_THICKNESS_M, ceiling),
    ceilingKnown,
  };
}

/** Build the ambient label for one drawn restriction. */
export function createAirspaceOverlayEntry({ row, position, status }) {
  return {
    id: String(row.stableId),
    position,
    variant: 'label',
    // i18n-ignore: TFR type code and altitude limits, as the FAA publishes them
    title: `TFR ${row.type} · ${tfrLimitsText(row)}${status === 'upcoming' ? ' · upcoming' : ''}`,
    accent: airspaceColor(row),
    priority:
      (status === 'active' ? 10_000 : 0) + (TYPE_PRIORITY[row.type] ?? 0) * 100,
    collisionGroup: 'ambient-label',
    paintLane: 'ambient-label',
    interactive: false,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: 12,
    verticalOnly: true,
    placement: 'above',
  };
}

/** Keep the highest-priority restrictions, with stable identity as tie-break. */
export function selectAirspaceOverlayCohort(
  entries,
  limit = AIRSPACE_OVERLAY_COHORT_LIMIT,
) {
  const cap = Math.max(
    0,
    Math.min(AIRSPACE_OVERLAY_COHORT_LIMIT, Math.floor(Number(limit) || 0)),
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
 * Map one restriction to a JSON-safe analyst record. Missing fields are null.
 * @returns {{id: string, notamId: string|null, type: string|null,
 *   title: string|null, state: string|null, lat: number|null,
 *   lon: number|null, lowerFt: number|null, lowerRef: string|null,
 *   upperFt: number|null, upperRef: string|null, status: string,
 *   effectiveMs: number|null, expireMs: number|null}}
 */
export function mapAnalystRecord(row, index = 0, nowMs = Date.now()) {
  const num = (value) => (Number.isFinite(value) ? value : null);
  return {
    id: row?.stableId ?? `TFR-${String(index).padStart(4, '0')}`,
    notamId: row?.notamId ?? null,
    type: row?.type ?? null,
    title: row?.title ?? null,
    state: row?.state ?? null,
    lat: num(row?.lat),
    lon: num(row?.lon),
    lowerFt: num(row?.lowerFt),
    lowerRef: row?.lowerRef ?? null,
    upperFt: num(row?.upperFt),
    upperRef: row?.upperRef ?? null,
    status: tfrStatus(row, nowMs),
    effectiveMs: num(row?.effectiveMs),
    expireMs: num(row?.expireMs),
  };
}

export {
  buildAirspaceRows,
  normalizeAirspaceSnapshot,
  parseTfrDetail,
  tfrContainsPoint,
  tfrLimitsText,
  tfrStatus,
  FEET_TO_METERS,
  TFR_TYPES,
} from './records.js';
