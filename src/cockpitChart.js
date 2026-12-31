/**
 * Bridge radar chart geometry: which map tiles cover the radar's range, the
 * heading-up projection that lays them (and cables) under the scope, the
 * cable stretches near the ship and which contact names fit. Pure: no DOM,
 * no network and no translated text.
 *
 * Scope positions are fractions of the scope's square: (0.5, 0.5) is own
 * ship, 0 and 1 are the range circle's left/right and top/bottom edges, and
 * up is the ship's heading.
 */
import { EARTH_RADIUS_KM } from './geoDistance.js';
import { METRES_PER_NM, radarRangeNm } from './cockpitRadar.js';
import { hypot2 } from './geo/vector.js';

/**
 * Tile zoom per radar range (NM) at low and mid latitudes. Each range is
 * about three tiles across there, so a range needs 9 to 16 tiles. Further
 * north or south a tile covers less ground, so the zoom is lowered there
 * (see chartTileZoom).
 */
export const CHART_TILE_ZOOM = Object.freeze({
  3: 13,
  6: 12,
  12: 11,
  24: 10,
});

/**
 * At most this many tiles of one kind per view: water and sea marks together
 * then fit the chart's tile cache (64), so a wanted tile is never evicted.
 */
export const MAX_CHART_TILES = 32;

/** Cables are kept this far out, as a multiple of the range. */
const CABLE_WINDOW = 1.5;

const EARTH_RADIUS_M = EARTH_RADIUS_KM * 1000;
const DEG = Math.PI / 180;
/** Web mercator's latitude limit. */
const MAX_LATITUDE = 85.05112878;

/** Longitude as a web-mercator fraction of the world, 0 at 180°W. */
const mercatorX = (lon) => (lon + 180) / 360;

/** Latitude as a web-mercator fraction of the world, 0 at the top. */
function mercatorY(lat) {
  const clamped = Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat));
  const sin = Math.sin(clamped * DEG);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
}

/** A world-fraction difference wrapped to the shorter way round, [-0.5, 0.5). */
const wrapWorld = (delta) => delta - Math.floor(delta + 0.5);

/** Ground metres in one world fraction of mercator at a latitude. */
const metresPerWorld = (lat) =>
  2 *
  Math.PI *
  EARTH_RADIUS_M *
  Math.cos(Math.max(-89, Math.min(89, lat)) * DEG);

/**
 * The tile zoom for a range at a latitude: the range's zoom, lowered by one
 * for each doubling of the ground a tile loses to the latitude (one at 60°,
 * two at 70°), never raised, so the scope stays about three tiles across.
 * @param {number} rangeNm
 * @param {number} [latitude] Without one, the low-latitude zoom.
 * @returns {number}
 */
export function chartTileZoom(rangeNm, latitude = 0) {
  const zoom = CHART_TILE_ZOOM[radarRangeNm(rangeNm)];
  const cos = Math.cos(Math.min(MAX_LATITUDE, Math.abs(latitude || 0)) * DEG);
  return Math.max(0, zoom - Math.max(0, Math.round(Math.log2(1 / cos))));
}

/** Every tile at zoom z overlapping the square around the range circle. */
function tilesAt(z, cx, cy, half) {
  const n = 2 ** z;
  const x0 = Math.floor((cx - half) * n);
  const x1 = Math.floor((cx + half) * n);
  const y0 = Math.max(0, Math.floor((cy - half) * n));
  const y1 = Math.min(n - 1, Math.floor((cy + half) * n));
  const tiles = [];
  const seen = new Set();
  for (let x = x0; x <= x1; x++) {
    const wrapped = ((x % n) + n) % n;
    for (let y = y0; y <= y1; y++) {
      const key = `${wrapped}/${y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      tiles.push({ z, x: wrapped, y });
    }
  }
  return tiles;
}

/**
 * Every tile overlapping the square around the range circle, with x wrapped
 * across the antimeridian, at the range's zoom for the latitude (one lower
 * again while there would be more than MAX_CHART_TILES).
 * @param {{latitude: number, longitude: number, rangeNm: number}} view
 * @returns {Array<{z: number, x: number, y: number}>} Empty without a position.
 */
export function chartTiles({ latitude, longitude, rangeNm }) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return [];
  const half =
    (radarRangeNm(rangeNm) * METRES_PER_NM) / metresPerWorld(latitude);
  const cx = mercatorX(longitude);
  const cy = mercatorY(latitude);
  let z = chartTileZoom(rangeNm, latitude);
  let tiles = tilesAt(z, cx, cy, half);
  while (tiles.length > MAX_CHART_TILES && z > 0)
    tiles = tilesAt(--z, cx, cy, half);
  return tiles.slice(0, MAX_CHART_TILES);
}

/**
 * The heading-up projection onto the scope. Ground offsets from the ship
 * are the mercator offsets scaled by the cosine of its latitude, turned by
 * the heading and divided by the scope's width (twice the range).
 * @param {{latitude: number, longitude: number, headingDeg: number,
 *   rangeNm: number}} view
 * @returns {((lat: number, lon: number) => {x: number, y: number}) &
 *   {tile: (z: number, x: number, y: number) => {x: number, y: number,
 *   ux: number, uy: number, vx: number, vy: number}}} The projector; its
 *   `tile` places a tile: a point at tile fractions (u, v) lands at
 *   (x + u·ux + v·vx, y + u·uy + v·vy).
 */
export function chartProjector({ latitude, longitude, headingDeg, rangeNm }) {
  const cx = mercatorX(longitude);
  const cy = mercatorY(latitude);
  const heading = (Number(headingDeg) || 0) * DEG;
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  // Scope fractions per world fraction of mercator.
  const scale =
    metresPerWorld(latitude) / (2 * radarRangeNm(rangeNm) * METRES_PER_NM);
  const place = (dx, dy) => ({
    x: 0.5 + scale * (dx * cos + dy * sin),
    y: 0.5 + scale * (dy * cos - dx * sin),
  });
  const project = (lat, lon) =>
    place(wrapWorld(mercatorX(lon) - cx), mercatorY(lat) - cy);
  project.tile = (z, x, y) => {
    const n = 2 ** z;
    // Wrapped by the tile's centre, so a whole tile stays on one side.
    const dx = wrapWorld((x + 0.5) / n - cx) - 0.5 / n;
    const origin = place(dx, y / n - cy);
    const unit = scale / n;
    return {
      ...origin,
      ux: unit * cos,
      uy: -unit * sin,
      vx: unit * sin,
      vy: unit * cos,
    };
  };
  return project;
}

/** Ground metres east and north of a point, flat-earth near it. */
function localMetres(latitude, longitude) {
  const east = Math.cos(latitude * DEG) * DEG * EARTH_RADIUS_M;
  const north = DEG * EARTH_RADIUS_M;
  return ([lon, lat]) => [
    (((((lon - longitude + 540) % 360) + 360) % 360) - 180) * east,
    (lat - latitude) * north,
  ];
}

/** Distance from the origin to the segment a-b. */
function segmentDistance([ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length
    ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length))
    : 0;
  return hypot2(ax + t * dx, ay + t * dy);
}

/** The lines of a GeoJSON LineString or MultiLineString; none otherwise. */
function linesOf(geometry) {
  if (geometry?.type === 'LineString') return [geometry.coordinates];
  if (geometry?.type === 'MultiLineString') return geometry.coordinates;
  return [];
}

/**
 * The cable stretches near the ship: every run of segments that comes
 * within 1.5 × the range, as points. A cable that leaves that window and
 * comes back is split at the gap. Segments are tested, not just vertices,
 * so a long straight stretch past the ship is kept.
 * @param {{features: object[]}|object[]} cables GeoJSON features, or a
 *   collection of them.
 * @param {{latitude: number, longitude: number, rangeNm: number}} view
 * @returns {Array<Array<{lat: number, lon: number}>>}
 */
export function clipCables(cables, { latitude, longitude, rangeNm }) {
  const features = Array.isArray(cables) ? cables : cables?.features;
  if (
    !Array.isArray(features) ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  )
    return [];
  const windowM = CABLE_WINDOW * radarRangeNm(rangeNm) * METRES_PER_NM;
  // Quick refusal: a segment whose ends both lie this far north or south
  // cannot come near.
  const windowLat = windowM / (DEG * EARTH_RADIUS_M);
  const toLocal = localMetres(latitude, longitude);
  const parts = [];
  for (const feature of features) {
    for (const line of linesOf(feature?.geometry)) {
      if (!Array.isArray(line)) continue;
      let run = null;
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1];
        const b = line[i];
        const near =
          !(a[1] - latitude > windowLat && b[1] - latitude > windowLat) &&
          !(latitude - a[1] > windowLat && latitude - b[1] > windowLat) &&
          segmentDistance(toLocal(a), toLocal(b)) <= windowM;
        if (!near) {
          run = null;
          continue;
        }
        if (!run) {
          run = [{ lat: a[1], lon: a[0] }];
          parts.push(run);
        }
        run.push({ lat: b[1], lon: b[0] });
      }
    }
  }
  return parts;
}

/**
 * The contacts whose names fit: nearest first, at most `max`. A label is a
 * box `width(item)` wide and `height` tall, centred on its contact's height
 * and `gap` beside it: to the right, or to the left when the right would
 * leave the circle of `radius` round the origin or cover a label already
 * placed. A contact whose label fits neither way goes unnamed.
 * @template {{x: number, y: number, distanceNm?: number}} T
 * @param {T[]} items Contacts, in the unit of the width, height, gap and
 *   radius (the caller's), x right of the scope's centre.
 * @param {{max?: number, width: (item: T) => number, height: number,
 *   gap?: number, radius?: number}} options
 * @returns {Array<T & {side: 'right'|'left'}>} The winners, nearest first,
 *   with the side their label is on.
 */
export function declutterLabels(
  items,
  { max = 8, width, height, gap = 0, radius = Infinity },
) {
  if (!Array.isArray(items)) return [];
  const sorted = items
    .filter((item) => Number.isFinite(item?.x) && Number.isFinite(item?.y))
    .sort(
      (a, b) =>
        (a.distanceNm ?? hypot2(a.x, a.y)) - (b.distanceNm ?? hypot2(b.x, b.y)),
    );
  const boxes = [];
  const winners = [];
  const inside = (box) =>
    [box.left, box.right].every((x) =>
      [box.top, box.bottom].every((y) => hypot2(x, y) <= radius),
    );
  const free = (box) =>
    !boxes.some(
      (other) =>
        box.left < other.right &&
        other.left < box.right &&
        box.top < other.bottom &&
        other.top < box.bottom,
    );
  for (const item of sorted) {
    if (winners.length >= max) break;
    const w = width(item);
    const top = item.y - height / 2;
    const bottom = item.y + height / 2;
    const right = {
      left: item.x + gap,
      right: item.x + gap + w,
      top,
      bottom,
    };
    const left = {
      left: item.x - gap - w,
      right: item.x - gap,
      top,
      bottom,
    };
    const side = [
      ['right', right],
      ['left', left],
    ].find(([, box]) => inside(box) && free(box));
    if (!side) continue;
    boxes.push(side[1]);
    winners.push({ ...item, side: side[0] });
  }
  return winners;
}
