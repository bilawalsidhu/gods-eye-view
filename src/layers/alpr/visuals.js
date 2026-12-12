import { fromDegrees } from '../../geo/index.js';
import { destinationPoint } from '../../geoDistance.js';
import { lookupAlprModelSpec } from './modelSpecs.js';
import { specSummary } from '../cctv/modelSpecs.js';
import {
  DIRECTION_CONE_M,
  DIRECTION_CONE_HALF_ANGLE_DEG,
  MARKER_SCALE_BY_DISTANCE,
  OVERLAY_WEDGE_FADE_START_M,
  OVERLAY_WEDGE_MAX_DISTANCE_M,
} from './policy.js';
import { roundHeadingDegrees } from '../../data/headingDegrees.js';

const [SCALE_NEAR, SCALE_NEAR_VALUE, SCALE_FAR, SCALE_FAR_VALUE] =
  MARKER_SCALE_BY_DISTANCE;
const SCALE_NEAR_SQ = SCALE_NEAR * SCALE_NEAR;
const SCALE_SPAN_SQ = SCALE_FAR * SCALE_FAR - SCALE_NEAR_SQ;

/**
 * Badge scale at a camera distance, matching Cesium's `czm_nearFarScalar`
 * curve (`((d² - near²) / (far² - near²))^0.2`) used by native GPU icons and
 * billboards so handoff has zero size pop.
 * @param {number} distanceM Camera-to-marker distance.
 * @returns {number} Scale factor.
 */
export function markerScale(distanceM) {
  if (!Number.isFinite(distanceM) || distanceM <= SCALE_NEAR)
    return SCALE_NEAR_VALUE;
  if (distanceM >= SCALE_FAR) return SCALE_FAR_VALUE;
  const t = Math.pow(
    (distanceM * distanceM - SCALE_NEAR_SQ) / SCALE_SPAN_SQ,
    0.2,
  );
  return SCALE_NEAR_VALUE + (SCALE_FAR_VALUE - SCALE_NEAR_VALUE) * t;
}

/**
 * Smooth attenuation for close-in bearing wedges: full opacity inside
 * `OVERLAY_WEDGE_FADE_START_M`, easing smoothly to 0 at `OVERLAY_WEDGE_MAX_DISTANCE_M`.
 * @param {number} distanceM Eye-to-marker distance in metres.
 * @returns {number} Alpha multiplier in [0, 1].
 */
export function wedgeDistanceAlpha(distanceM) {
  if (!Number.isFinite(distanceM) || distanceM <= OVERLAY_WEDGE_FADE_START_M)
    return 1;
  if (distanceM >= OVERLAY_WEDGE_MAX_DISTANCE_M) return 0;
  const t =
    (distanceM - OVERLAY_WEDGE_FADE_START_M) /
    (OVERLAY_WEDGE_MAX_DISTANCE_M - OVERLAY_WEDGE_FADE_START_M);
  return 1 - t * t * (3 - 2 * t);
}

// Lightweight wide-city micro-dot: a ~quarter-width cyan core with dark halo
// inside a 32x32 transparent square, reading as a crisp ~5-7 px dot from city
// altitude before GPU imageLod swaps to the full ALPR badge artwork.
const MICRO_DOT_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">' +
  '<circle cx="16" cy="16" r="4.2" fill="#52d4ff" stroke="#08131c" stroke-opacity="0.85" stroke-width="1.4"/>' +
  '<circle cx="16" cy="16" r="1.6" fill="#d9f7ff"/>' +
  '</svg>';
export const MICRO_DOT_IMAGE = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(MICRO_DOT_SVG)}`;

// Camera artwork and visual treatment contributed by Manjunath (@manjunath22466).
// Module-relative assets also resolve when the layer is consumed by another app.
export const MARKER_IMAGE = new URL(
  './assets/alpr-marker-normal.png',
  import.meta.url,
).href;
export const SELECTED_IMAGE = new URL(
  './assets/alpr-marker-selected.png',
  import.meta.url,
).href;
export const BRACKETS_IMAGE = new URL(
  './assets/alpr-marker-selected-brackets.png',
  import.meta.url,
).href;

/** Compact display label; selection identity always uses the full record id. */
export function alprDisplayId(record) {
  if (!Number.isSafeInteger(record.osmId)) return 'ALPR CAMERA';
  return `ALPR-${String(record.osmId).slice(-4).padStart(4, '0')}`;
}

/** Show only supplied metadata, with the actual source named for custom adapters. */
export function alprLabelDetails(record, source) {
  const sourceName =
    source.attribution?.name || source.label || 'Camera source';
  const details = [
    sourceName === 'OpenStreetMap' ? 'OSM MAPPED' : `Source: ${sourceName}`,
  ];
  if (Number.isFinite(record.directionDeg))
    details.push(`DIRECTION ${roundHeadingDegrees(record.directionDeg)}°`);
  const equipment = [
    ...new Set(
      [record.manufacturer, record.operator, record.cameraType]
        .map((value) =>
          String(value || '')
            .trim()
            .toUpperCase(),
        )
        .filter(Boolean),
    ),
  ];
  if (equipment.length) details.push(equipment.join(' · '));
  // Only a datasheet match is shown: the raw OSM `model` text never is.
  const spec = lookupAlprModelSpec(record.model, record.manufacturer);
  if (spec) {
    // The equipment line usually names the maker already; the card does not wrap.
    const withBrand = !equipment.some((line) =>
      line.includes(spec.brand.toUpperCase()),
    );
    details.push(`SPEC ${specSummary(spec, { withBrand }).toUpperCase()}`);
  }
  if (sourceName === 'OpenStreetMap') details.push('PUBLIC MAP DATA');
  return details;
}

/**
 * Illustrative bearing wedge, not measured field of view or operating range.
 * @param {object} record Camera record.
 * @param {number} [heightM] Apex height.
 * @param {function(number, number): (number|null)} [heightAt] Optional height
 *   for the two far corners (degrees lat, lon), so the wedge follows a slope
 *   instead of floating level from the apex; falls back to the apex height.
 * @returns {Array<{x: number, y: number, z: number}>|null} Apex, left and
 *   right corners, ECEF.
 */
export function directionWedgePositions(record, heightM = 0, heightAt = null) {
  if (!Number.isFinite(record.directionDeg)) return null;
  const left = destinationPoint(
    record.latitude,
    record.longitude,
    record.directionDeg - DIRECTION_CONE_HALF_ANGLE_DEG,
    DIRECTION_CONE_M,
  );
  const right = destinationPoint(
    record.latitude,
    record.longitude,
    record.directionDeg + DIRECTION_CONE_HALF_ANGLE_DEG,
    DIRECTION_CONE_M,
  );
  const corner = (point) => {
    const height = heightAt?.(point.lat, point.lon);
    return Number.isFinite(height) ? height : heightM;
  };
  return [
    fromDegrees(record.longitude, record.latitude, heightM),
    fromDegrees(left.lon, left.lat, corner(left)),
    fromDegrees(right.lon, right.lat, corner(right)),
  ];
}

const WEDGE_STOPS = Object.freeze([0, 0.36, 0.72, 1]);
/**
 * A wedge's colour strings by colour, one map for selected wedges and one
 * for the rest, so a lookup builds no key.
 */
const selectedWedgeStyles = new Map();
const wedgeStyles = new Map();

/**
 * The colour strings a wedge paints in `rgb`, selected or not: its gradient
 * stops, dark casing and edge, built once per colour and reused, so a paint
 * builds no strings and no lookup key.
 * @param {string} rgb Colour as a `'r, g, b'` triple.
 * @param {boolean} selected Whether the camera is selected.
 * @returns {{stops: string[], casing: string, edge: string}} The strings.
 */
export function wedgeStyleFor(rgb, selected) {
  const styles = selected ? selectedWedgeStyles : wedgeStyles;
  let style = styles.get(rgb);
  if (!style) {
    const alpha = selected ? [0.84, 0.54, 0.26, 0.08] : [0.48, 0.3, 0.15, 0.04];
    style = Object.freeze({
      stops: Object.freeze(alpha.map((a) => `rgba(${rgb}, ${a})`)),
      casing: `rgba(5, 10, 16, ${selected ? 0.52 : 0.36})`,
      edge: `rgba(${rgb}, ${selected ? 0.98 : 0.88})`,
    });
    styles.set(rgb, style);
  }
  return style;
}

/**
 * Paint the tactical cyan/coral gradient with a subtle dark casing for
 * daytime legibility; `accentRgb` (`'r, g, b'`) replaces the colour, as an
 * atlas presentation's marker accent does. Its colour strings are cached
 * (`wedgeStyleFor`).
 */
export function paintDirectionWedge(
  ctx,
  origin,
  left,
  right,
  selected,
  accentRgb = null,
) {
  const rgb = accentRgb ?? (selected ? '255, 100, 116' : '82, 212, 255');
  const style = wedgeStyleFor(rgb, selected);
  const gradient = ctx.createLinearGradient(
    origin.x,
    origin.y,
    (left.x + right.x) / 2,
    (left.y + right.y) / 2,
  );
  for (let i = 0; i < WEDGE_STOPS.length; i++)
    gradient.addColorStop(WEDGE_STOPS[i], style.stops[i]);
  ctx.beginPath();
  ctx.moveTo(origin.x, origin.y);
  ctx.lineTo(left.x, left.y);
  ctx.lineTo(right.x, right.y);
  ctx.closePath();
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(left.x, left.y);
  ctx.lineTo(origin.x, origin.y);
  ctx.lineTo(right.x, right.y);
  ctx.lineJoin = 'round';
  // Subtle dark casing holds crisp V-edge contrast on bright daytime satellite
  // roofs and roads while staying invisible on dark/night basemaps.
  ctx.strokeStyle = style.casing;
  ctx.lineWidth = selected ? 4 : 2.8;
  ctx.stroke();
  ctx.strokeStyle = style.edge;
  ctx.lineWidth = selected ? 2.5 : 1.75;
  ctx.stroke();
}

/**
 * A `#rrggbb` colour as the `'r, g, b'` triple canvas colour strings take.
 * @param {string} hex Colour.
 * @returns {string|null} The triple, or null when `hex` is not `#rrggbb`.
 */
export function hexRgbTriple(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex ?? '')) return null;
  const n = Number.parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

/** Reject transient tile/terrain samples outside plausible mapped ground heights. */
export function validAlprGroundHeight(height) {
  return Number.isFinite(height) && height >= -500 && height <= 10000;
}
