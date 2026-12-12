// The head of one run in Context ▸ Runs: the line under its name (where,
// how big, and the settings its workflow marks `head`) and whether it
// still reads LIVE.

import { formatDistanceText, formatAreaText } from '../data/distanceFormat.js';
import { approxDistanceKm } from '../data/approxDistance.js';
import { ringAreaM2 } from '../sources/featureGeometry.js';
import { runText } from './runText.js';

/** A live run reads LIVE for this long after it ran; its time stays. */
export const LIVE_MINUTES = 15;

/** True while a live run holds the map and ran less than LIVE_MINUTES ago. */
export function liveFresh(run, now = Date.now()) {
  if (!run?.liveOn) return false;
  const ranAt = Number(run.startedAt ?? run.createdAt);
  return Number.isFinite(ranAt) && now - ranAt < LIVE_MINUTES * 60_000;
}

/** The milliseconds until a fresh live run stops reading LIVE, or null. */
export function liveLeftMs(run, now = Date.now()) {
  if (!liveFresh(run, now)) return null;
  return Number(run.startedAt ?? run.createdAt) + LIVE_MINUTES * 60_000 - now;
}

const finite = (...values) => values.every(Number.isFinite);

/** A scope's middle as {lat, lon}, or null. */
export function scopeCentre(scope) {
  const b = scope?.bounds;
  if (b && finite(b.west, b.south, b.east, b.north)) {
    const east = b.east < b.west ? b.east + 360 : b.east;
    const lon = (b.west + east) / 2;
    return { lat: (b.south + b.north) / 2, lon: lon > 180 ? lon - 360 : lon };
  }
  const points = (scope?.positions ?? []).filter((p) => finite(p?.lat, p?.lon));
  if (!points.length) {
    const { lat, lon } = scope ?? {};
    return finite(lat, lon) ? { lat, lon } : null;
  }
  const lat = points.reduce((sum, p) => sum + p.lat, 0) / points.length;
  const lon = points.reduce((sum, p) => sum + p.lon, 0) / points.length;
  return { lat, lon };
}

const kmText = (km) => (km >= 10 ? Math.round(km).toString() : km.toFixed(1));

/**
 * How big a scope is, as its row in Areas says it: a drawn area's surface,
 * a line's length, a box's width × height; '' for a point or nothing.
 */
export function scopeSizeText(scope) {
  const outline = scope?.outline;
  if (outline?.type === 'Polygon' || outline?.type === 'MultiPolygon') {
    const polygons =
      outline.type === 'Polygon' ? [outline.coordinates] : outline.coordinates;
    const m2 = polygons.reduce(
      (sum, rings) =>
        sum +
        ringAreaM2(rings[0]) -
        rings.slice(1).reduce((holes, ring) => holes + ringAreaM2(ring), 0),
      0,
    );
    return formatAreaText(m2) ?? '';
  }
  if (outline?.type === 'LineString') {
    let km = 0;
    const c = outline.coordinates;
    for (let i = 1; i < c.length; i += 1)
      km += approxDistanceKm(c[i - 1][1], c[i - 1][0], c[i][1], c[i][0]);
    return formatDistanceText(km * 1000) ?? '';
  }
  const b = scope?.bounds;
  if (b && finite(b.west, b.south, b.east, b.north)) {
    const mid = (b.south + b.north) / 2;
    const east = b.east < b.west ? b.east + 360 : b.east;
    const w = approxDistanceKm(
      mid,
      b.west,
      mid,
      east > 180 ? east - 360 : east,
    );
    const h = approxDistanceKm(b.south, b.west, b.north, b.west);
    return `${kmText(w)} × ${kmText(h)} km`;
  }
  return '';
}

/** "51.92, 4.48": a point to two decimals. */
export function coordsText({ lat, lon }) {
  return `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
}

/**
 * The settings a workflow shows in a run's head (its controls marked
 * `head`), each as "Label value": "Max cloud 20%".
 */
export function headSettingsText(def, params = {}) {
  return (def?.controls ?? [])
    .filter((control) => control.head && params[control.param] !== undefined)
    .map((control) => {
      const value = params[control.param];
      const option = (control.options ?? []).find(
        (entry) => entry.value === value,
      );
      return `${runText(control.label)} ${option ? runText(option.label) : String(value)}`;
    })
    .join(' · ');
}

/**
 * The line under a run's name: where (the nearest town, else the
 * coordinates; a view or a point also gets its coordinates, img-17), how
 * big, then its head settings.
 * @param {{scope: object, def?: object, params?: object, city?: ?string}} input
 */
export function runHeadLine({ scope, def, params, city }) {
  const centre = scopeCentre(scope);
  const parts = [];
  if (city) parts.push(city);
  const drawnShape = scope?.kind === 'aoi' && scope.geometry !== 'point';
  if (centre && (!city || !drawnShape)) parts.push(coordsText(centre));
  const size = scopeSizeText(scope);
  if (size) parts.push(size);
  const settings = headSettingsText(def, params);
  if (settings) parts.push(settings);
  return parts.join(' · ');
}
