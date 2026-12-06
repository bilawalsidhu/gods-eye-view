import { EARTH_RADIUS_KM } from '../geoDistance.js';
import { tilePosition } from '../stories/thumbs.js';

const RAD = Math.PI / 180;

/** Ground metres per tile pixel at zoom 0 on the equator (Web Mercator). */
const METRES_PER_PIXEL_Z0 = 156_543.03;
const TILE_PX = 256;
/** Target share of the ground view's width for framing the swath. */
export const SWATH_SHARE = 0.45;
/** The ground view's width before it has been laid out. */
export const GROUND_VIEW_WIDTH_PX = 340;
/** The tile zooms the ground view draws from. */
export const GROUND_ZOOM = Object.freeze({ min: 2, max: 13 });

/**
 * Approximate projected width for framing the map, in pixels.
 * @param {number} lat
 * @param {number} swathKm
 * @param {number} zoom
 * @param {number} [scale]
 * @returns {number}
 */
export function swathPixels(lat, swathKm, zoom, scale = 1) {
  if (!Number.isFinite(lat) || !Number.isFinite(swathKm) || swathKm <= 0)
    return 0;
  const cosLat = Math.cos((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return (
    ((swathKm * 1000 * 2 ** zoom) / (METRES_PER_PIXEL_Z0 * cosLat)) * scale
  );
}

/**
 * How the ground view frames a swath: the tile zoom it reads, the scale it
 * draws those tiles at, and the approximate swath width in screen pixels.
 * The zoom is the closest whose 3 by 3 tile block,
 * once scaled, still covers the whole width; a swath too wide for that
 * even at the widest zoom takes more of the view.
 * @param {number} lat
 * @param {number} swathKm
 * @param {number} [widthPx] The view's width.
 * @param {number} [share]
 * @returns {?{zoom: number, scale: number, swathPx: number}}
 */
export function groundFrame(
  lat,
  swathKm,
  widthPx = GROUND_VIEW_WIDTH_PX,
  share = SWATH_SHARE,
) {
  if (!Number.isFinite(lat) || !Number.isFinite(swathKm) || swathKm <= 0)
    return null;
  const width =
    Number.isFinite(widthPx) && widthPx > 0 ? widthPx : GROUND_VIEW_WIDTH_PX;
  const swathPxAt = (zoom) => swathPixels(lat, swathKm, zoom);
  const target = share * width;
  let zoom = Math.ceil(Math.log2(target / swathPxAt(0)));
  zoom = Math.max(GROUND_ZOOM.min, Math.min(GROUND_ZOOM.max, zoom));
  let scale = target / swathPxAt(zoom);
  // The block reaches at least one scaled tile past the spot on every side.
  const reach = width / 2 + 1;
  while (TILE_PX * scale < reach && zoom > GROUND_ZOOM.min) {
    zoom -= 1;
    scale *= 2;
  }
  scale = Math.max(scale, reach / TILE_PX);
  return { zoom, scale, swathPx: swathPxAt(zoom) * scale };
}

/** Project the edge of a geographic disc into the map's own unscaled tile pixels. */
export function swathPaths(lat, lon, swathKm, zoom) {
  const radius = swathKm / (2 * EARTH_RADIUS_KM);
  const latitude = lat * RAD;
  const sinLat = Math.sin(latitude);
  const cosLat = Math.cos(latitude);
  const sinRadius = Math.sin(radius);
  const cosRadius = Math.cos(radius);
  const origin = tilePosition(lon, lat, zoom);
  const world = 2 ** zoom;
  const edges = [];
  let previousX = 0;
  // Start on the meridian away from the nearest pole, so a polar ring can
  // close along the map limit and repeat either side of that meridian.
  for (let i = 0; i <= 96; i++) {
    const bearing = (lat >= 0 ? Math.PI : 0) + (2 * Math.PI * i) / 96;
    const y = Math.asin(
      Math.max(
        -1,
        Math.min(
          1,
          sinLat * cosRadius + cosLat * sinRadius * Math.cos(bearing),
        ),
      ),
    );
    const delta = Math.atan2(
      Math.sin(bearing) * sinRadius * cosLat,
      cosRadius - sinLat * Math.sin(y),
    );
    const projected = tilePosition(lon + delta / RAD, y / RAD, zoom);
    const x = projected.x - origin.x;
    previousX = x + world * Math.round((previousX - x) / world);
    edges.push([previousX, projected.y - origin.y]);
  }
  const pixels = (n) => Number((n * TILE_PX).toFixed(3));
  const path = (offset = 0) =>
    edges
      .map(([x, y], i) => `${i ? 'L' : 'M'}${pixels(x + offset)} ${pixels(y)}`)
      .join('');
  const wrap = world * Math.round((edges.at(-1)[0] - edges[0][0]) / world);
  if (!wrap) {
    const outline = path() + 'Z';
    return { outline, fill: outline };
  }
  const limit = pixels((lat > 0 ? 0 : world) - origin.y);
  const fill = (offset) =>
    path(offset) +
    `L${pixels(edges.at(-1)[0] + offset)} ${limit}L${pixels(edges[0][0] + offset)} ${limit}Z`;
  return { outline: path() + path(-wrap), fill: fill(0) + fill(-wrap) };
}

/** How far ahead of the satellite the ground track's arrow sits, view pixels. */
export const TRACK_ARROW_AHEAD_PX = 44;
/** The ground track arrow's length back from its tip, view pixels. */
export const TRACK_ARROW_PX = 7;

/**
 * The satellite's ground track over the ground view, in the map's own
 * unscaled tile pixels about its centre point (as `swathPaths` draws), and
 * an arrowhead the way it flies.
 *
 * The centre point is the track's point at `atMs` (the instant the track is
 * for, the one the still shows): the track passes through the satellite's
 * dot. Each longitude is unwrapped from its neighbour's, outward from the
 * centre, so a track across the antimeridian runs on rather than spanning
 * the map; a gap in time (a point SGP4 could not propagate) breaks the line.
 * The arrow sits `aheadPx` view pixels along the track ahead of the dot,
 * `arrowPx` long, both divided by the view's `scale` so they keep their
 * size on screen.
 * @param {Array<{latitude: number, longitude: number, atMs: number}>} track
 *   In time order.
 * @param {number} atMs The instant the view shows.
 * @param {number} zoom The tile zoom the view reads.
 * @param {{scale?: number, aheadPx?: number, arrowPx?: number}} [options]
 * @returns {?{path: string, arrow: string|null,
 *   centre: {latitude: number, longitude: number}}} Null without two points.
 */
export function groundTrackPaths(
  track,
  atMs,
  zoom,
  { scale = 1, aheadPx = TRACK_ARROW_AHEAD_PX, arrowPx = TRACK_ARROW_PX } = {},
) {
  const points = (Array.isArray(track) ? track : []).filter(
    (point) =>
      Number.isFinite(point?.latitude) &&
      Number.isFinite(point?.longitude) &&
      Number.isFinite(point?.atMs),
  );
  if (points.length < 2 || !Number.isFinite(atMs) || !Number.isFinite(zoom))
    return null;
  let mid = 0;
  for (let i = 1; i < points.length; i++)
    if (Math.abs(points[i].atMs - atMs) < Math.abs(points[mid].atMs - atMs))
      mid = i;
  const centre = points[mid];
  const origin = tilePosition(centre.longitude, centre.latitude, zoom);
  const world = 2 ** zoom;
  const xy = new Array(points.length);
  const place = (i, from) => {
    const projected = tilePosition(
      points[i].longitude,
      points[i].latitude,
      zoom,
    );
    const x = projected.x - origin.x;
    const near = from === null ? 0 : xy[from][0];
    xy[i] = [
      x + world * Math.round((near - x) / world),
      projected.y - origin.y,
    ];
  };
  place(mid, null);
  for (let i = mid + 1; i < points.length; i++) place(i, i - 1);
  for (let i = mid - 1; i >= 0; i--) place(i, i + 1);
  // The usual step between points; one much longer is a gap.
  const steps = points
    .slice(1)
    .map((point, i) => point.atMs - points[i].atMs)
    .sort((a, b) => a - b);
  const step = steps[Math.floor(steps.length / 2)];
  const gap = (i) => !(points[i].atMs - points[i - 1].atMs <= 1.5 * step);
  const pixels = (n) => Number((n * TILE_PX).toFixed(3));
  const path = xy
    .map(
      ([x, y], i) =>
        `${i === 0 || gap(i) ? 'M' : 'L'}${pixels(x)} ${pixels(y)}`,
    )
    .join('');
  // The arrow: walk ahead of the dot to `aheadPx` on screen.
  const unit = Number.isFinite(scale) && scale > 0 ? TILE_PX * scale : TILE_PX;
  let arrow = null;
  let walked = 0;
  for (let i = mid + 1; i < points.length && !gap(i); i++) {
    const [ax, ay] = xy[i - 1];
    const [bx, by] = xy[i];
    const length = Math.hypot(bx - ax, by - ay) * unit;
    if (!(length > 0)) continue;
    if (walked + length < aheadPx) {
      walked += length;
      continue;
    }
    const k = (aheadPx - walked) / length;
    const tip = [ax + (bx - ax) * k, ay + (by - ay) * k];
    const dir = [(bx - ax) / (length / unit), (by - ay) / (length / unit)];
    const back = arrowPx / unit;
    const wing = (sign) => [
      tip[0] - dir[0] * back - sign * dir[1] * back * 0.7,
      tip[1] - dir[1] * back + sign * dir[0] * back * 0.7,
    ];
    const [l, r] = [wing(1), wing(-1)];
    arrow = `M${pixels(l[0])} ${pixels(l[1])}L${pixels(tip[0])} ${pixels(tip[1])}L${pixels(r[0])} ${pixels(r[1])}Z`;
    break;
  }
  return {
    path,
    arrow,
    centre: { latitude: centre.latitude, longitude: centre.longitude },
  };
}
