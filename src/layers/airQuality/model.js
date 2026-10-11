import { AQI_BANDS } from './records.js';
export const AIR_QUALITY_OVERLAY_SOURCE_ID = 'air-quality';
export const AIR_QUALITY_OVERLAY_COHORT_LIMIT = 30;
export const AIR_QUALITY_OVERLAY_COLLISION_CAPACITY = 24;
/** Points in this band or worse (unhealthy for sensitive groups) are labelled. */
export const AIR_QUALITY_LABEL_BAND = 2;
const UNKNOWN_COLOR = '#7f8c93';

/** CSS colour for a sample's EPA band. */
export function airQualityColor(row) {
  return AQI_BANDS[row?.band]?.color ?? UNKNOWN_COLOR;
}

/** Band words for a sample, e.g. "Moderate". */
export function airQualityBandText(row) {
  return AQI_BANDS[row?.band]?.label ?? 'No data';
}

/** Build the ambient label for one poor-air sample. */
export function createAirQualityOverlayEntry({ row, position }) {
  return {
    id: String(row.stableId),
    position,
    variant: 'label',
    title: `AQI ${Math.round(row.usAqi)} · ${airQualityBandText(row)}`,
    accent: airQualityColor(row),
    priority: row.usAqi,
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
 * Map one sample to a JSON-safe analyst record. Missing fields are null.
 * @returns {{id: string, lat: number|null, lon: number|null,
 *   usAqi: number|null, band: string, pm25: number|null, pm10: number|null,
 *   ozone: number|null, timeMs: number|null}}
 */
export function mapAnalystRecord(row, index = 0) {
  const num = (value) => (Number.isFinite(value) ? value : null);
  return {
    id: row?.stableId ?? `AQ-${String(index).padStart(4, '0')}`,
    lat: num(row?.lat),
    lon: num(row?.lon),
    usAqi: num(row?.usAqi),
    band: airQualityBandText(row),
    pm25: num(row?.pm25),
    pm10: num(row?.pm10),
    ozone: num(row?.ozone),
    timeMs: num(row?.timeMs),
  };
}

export {
  AQI_BANDS,
  AIR_QUALITY_MAX_POINTS,
  airQualityGrid,
  aqiBandIndex,
  normalizeAirQuality,
} from './records.js';
