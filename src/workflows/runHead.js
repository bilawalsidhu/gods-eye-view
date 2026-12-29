// The head of one run in Context ▸ Runs: the line under its name (where,
// how big, and the settings its workflow marks `head`) and whether it
// still reads LIVE.

import { formatNumber, isolate, translateKnown } from '../i18n/index.js';
import { areaParts, distanceParts } from '../data/distanceFormat.js';
import { pathLengthM, ringAreaM2 } from '../annotations/drawMode.js';
import { formatQuantity } from '../ui/unitLabels.js';
import { placeOf } from './place.js';
import { controlShown } from './registry.js';
import { runText } from './runText.js';

/** A live run reads LIVE for this long after it ran; its time stays. */
export const LIVE_MINUTES = 15;

/**
 * True while a live run holds the map and ran less than LIVE_MINUTES ago;
 * never for a run whose workflow has no LIVE badge (registry.js `badge`).
 */
export function liveFresh(run, now = Date.now()) {
  if (!run?.liveOn || run.liveBadge === false) return false;
  const ranAt = Number(run.startedAt ?? run.createdAt);
  return Number.isFinite(ranAt) && now - ranAt < LIVE_MINUTES * 60_000;
}

const finite = (...values) => values.every(Number.isFinite);

/** A box's eastward width in degrees: past ±180° the east edge runs on from the west. */
const lonSpan = ({ west, east }) =>
  Math.min(360, east >= west ? east - west : east + 360 - west);

/**
 * How far the run head looks for the town of a run's place: the nearest town
 * within 25 km, and a bigger one only within 3 km, where the place is in it,
 * so a run on a small town is not named after the city next door.
 */
export const RUN_TOWN_REACH = Object.freeze({ radiusKm: 25, nearKm: 3 });

/**
 * A scope's middle as {lat, lon}, or null: an item's or a pin's point, else
 * the middle of its box (a drawn shape's, a found place's, the view's), taken
 * eastward so a place across ±180° is not centred on the other side.
 */
export function scopeCentre(scope) {
  const place = placeOf(scope);
  if (place?.point && finite(place.point.lat, place.point.lon))
    return { lat: place.point.lat, lon: place.point.lon };
  const b = place?.bbox;
  if (!b || !finite(b.west, b.south, b.east, b.north)) return null;
  let lon = b.west + lonSpan(b) / 2;
  if (lon > 180) lon -= 360;
  return { lat: (b.south + b.north) / 2, lon };
}

/** A number and its unit in the page language: "911,43 km²". */
const quantity = (parts) =>
  parts
    ? formatQuantity(parts.value, parts.unit, {
        minimumFractionDigits: parts.digits,
        maximumFractionDigits: parts.digits,
      })
    : '';

/** `[lon, lat]` pairs as drawMode's vertices, without a ring's closing point. */
const vertices = (pairs, { ring = false } = {}) => {
  const list = pairs.map(([lon, lat]) => ({ lat, lon }));
  const [first, last] = [list[0], list[list.length - 1]];
  return ring &&
    list.length > 1 &&
    first.lat === last.lat &&
    first.lon === last.lon
    ? list.slice(0, -1)
    : list;
};

const KM_PER_DEGREE = 111.32;

/**
 * How big a scope is, measured as Areas measures the drawn shape: an area's
 * surface, a line's length, a view's width × height; '' for a point, an item
 * or nothing.
 */
export function scopeSizeText(scope) {
  const place = placeOf(scope);
  const outline = place?.outline;
  if (outline?.type === 'Polygon' || outline?.type === 'MultiPolygon') {
    const polygons =
      outline.type === 'Polygon' ? [outline.coordinates] : outline.coordinates;
    const m2 = polygons.reduce(
      (sum, [outer, ...holes]) =>
        sum +
        ringAreaM2(vertices(outer, { ring: true })) -
        holes.reduce(
          (cut, hole) => cut + ringAreaM2(vertices(hole, { ring: true })),
          0,
        ),
      0,
    );
    return quantity(areaParts(Math.max(0, m2)));
  }
  if (outline?.type === 'LineString')
    return quantity(
      distanceParts(pathLengthM(vertices(outline.coordinates)), {
        metreStep: 10,
        exactBelowM: 100,
      }),
    );
  const b = place?.kind === 'view' ? place.bbox : null;
  if (b && finite(b.west, b.south, b.east, b.north)) {
    const mid = ((b.south + b.north) / 2) * (Math.PI / 180);
    const w = lonSpan(b) * KM_PER_DEGREE * Math.cos(mid);
    const h = Math.abs(b.north - b.south) * KM_PER_DEGREE;
    const digits = (km) => (km >= 10 ? 0 : 1);
    const width = formatNumber(w, {
      useGrouping: false,
      minimumFractionDigits: digits(w),
      maximumFractionDigits: digits(w),
    });
    const height = formatQuantity(h, 'km', {
      minimumFractionDigits: digits(h),
      maximumFractionDigits: digits(h),
    });
    return isolate(`${width} × ${height}`);
  }
  return '';
}

/** "51.92, 4.48": a point to two decimals, kept in order in right-to-left text. */
export function coordsText({ lat, lon }) {
  return isolate(`${lat.toFixed(2)}, ${lon.toFixed(2)}`);
}

/**
 * The settings a workflow shows in a run's head (its controls marked
 * `head`), each as "Label value": "Max cloud 20%".
 */
export function headSettingsText(def, params = {}) {
  return (def?.controls ?? [])
    .filter(
      (control) =>
        control.head &&
        controlShown(control, params) &&
        params[control.param] !== undefined,
    )
    .map((control) => {
      const value = params[control.param];
      const option = (control.options ?? []).find(
        (entry) => entry.value === value,
      );
      return `${runText(translateKnown(control.label))} ${option ? runText(translateKnown(option.label)) : String(value)}`;
    })
    .join(' · ');
}

/**
 * The line under a run's name: where (a place found by its name, else the
 * nearest town, else the coordinates; a view, an item or a pin also gets its
 * coordinates), how big, then its head settings.
 * @param {{scope: object, def?: object, params?: object, city?: ?string}} input
 */
export function runHeadLine({ scope, def, params, city }) {
  const centre = scopeCentre(scope);
  const parts = [];
  // The town nearest the middle of London is Lambeth.
  const where =
    scope?.resolvedAreaId && scope.name ? runText(scope.name) : city;
  if (where) parts.push(where);
  const drawnShape = scope?.kind === 'aoi' && scope.geometry !== 'point';
  if (centre && (!where || !drawnShape)) parts.push(coordsText(centre));
  const size = scopeSizeText(scope);
  if (size) parts.push(size);
  const settings = headSettingsText(def, params);
  if (settings) parts.push(settings);
  return parts.join(' · ');
}
