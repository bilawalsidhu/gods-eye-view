/** Web-Mercator tile math for Street Level coverage, without Cesium. */

import { VectorTileFeature } from '@mapbox/vector-tile';
import { isGeoPoint, wrapLon } from '../../geoDistance.js';
export { wrapLon };

const MAX_LAT = 85.05112878;

function clampLat(lat) {
  return Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
}

/** Fractional tile column of a longitude in [-180, 180] at zoom z. */
function tileXAt(lon, z) {
  return ((lon + 180) / 360) * 2 ** z;
}

/** Fractional tile row of a latitude at zoom z. */
function tileYAt(lat, z) {
  const rad = (clampLat(lat) * Math.PI) / 180;
  return (
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** z
  );
}

export function lonToTileX(lon, z) {
  const n = 2 ** z;
  // 180° is the east edge of the last column, not the west edge of the first.
  if (lon >= 180) return n - 1;
  return Math.min(n - 1, Math.max(0, Math.floor(tileXAt(wrapLon(lon), z))));
}

export function latToTileY(lat, z) {
  const n = 2 ** z;
  return Math.min(n - 1, Math.max(0, Math.floor(tileYAt(lat, z))));
}

/** West longitude of tile column x at zoom z. */
function tileXToLon(x, z) {
  return (x / 2 ** z) * 360 - 180;
}

/** North latitude of tile row y at zoom z. */
function tileYToLat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/** @returns {{west:number,south:number,east:number,north:number}} degrees */
export function tileBounds(x, y, z) {
  return {
    west: tileXToLon(x, z),
    east: tileXToLon(x + 1, z),
    north: tileYToLat(y, z),
    south: tileYToLat(y + 1, z),
  };
}

/** A [west, south, east, north] array as finite, ordered bounds; null if unusable. */
export function normalizeBbox(input) {
  if (!Array.isArray(input) || input.length !== 4) return null;
  const [w, s, e, n] = input.map(Number);
  if (![w, s, e, n].every(Number.isFinite)) return null;
  const west = Math.max(-180, Math.min(w, e));
  const east = Math.min(180, Math.max(w, e));
  const south = Math.max(-MAX_LAT, Math.min(s, n));
  const north = Math.min(MAX_LAT, Math.max(s, n));
  if (east - west <= 0 || north - south <= 0) return null;
  return { west, south, east, north };
}

/**
 * Tiles at zoom z covering a [west, south, east, north] box (west > east
 * crosses the date line), nearest to `from` first (default: the box centre),
 * capped at `limit`. Distances are measured the short way round ±180°.
 * @param {{limit?: number, from?: {lon: number, lat: number}|null}} [options]
 * @returns {Array<{x:number,y:number,z:number}>}
 */
export function tilesForBbox(bbox, z, { limit = Infinity, from = null } = {}) {
  const [west, south, east, north] = Array.isArray(bbox)
    ? bbox.map(Number)
    : [];
  const across = west > east;
  // A box across the date line is split at ±180°.
  const halves = across
    ? [
        [west, south, 180, north],
        [-180, south, east, north],
      ]
    : [bbox];
  // The halves share a column when the gap between east and west is
  // narrower than a tile: count it once, so a capped set holds no repeats.
  const grid = [
    ...new Map(
      halves
        .map(normalizeBbox)
        .filter(Boolean)
        .flatMap((box) => tileGrid(box, z))
        .map((tile) => [`${tile.x}/${tile.y}`, tile]),
    ).values(),
  ];
  const n = 2 ** z;
  const centre = from || {
    lon: wrapLon(west + (east - west + (across ? 360 : 0)) / 2),
    lat: (south + north) / 2,
  };
  const cx = tileXAt(wrapLon(centre.lon), z);
  const cy = tileYAt(centre.lat, z);
  // Each tile's distance is computed once; ties keep their row order.
  const ranked = grid
    .map((tile) => {
      const dx = Math.abs(tile.x + 0.5 - cx);
      const d = Math.min(dx, n - dx) ** 2 + (tile.y + 0.5 - cy) ** 2;
      return { tile, d };
    })
    .sort((a, b) => a.d - b.d)
    .map(({ tile }) => tile);
  return ranked.slice(0, limit);
}

/** The tiles at zoom z in a normalized box, row by row. */
function tileGrid(box, z) {
  const x0 = lonToTileX(box.west, z);
  const x1 = lonToTileX(box.east, z);
  const y0 = latToTileY(box.north, z);
  const y1 = latToTileY(box.south, z);
  const tiles = [];
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) tiles.push({ x, y, z });
  return tiles;
}

/** A vector-tile-local coordinate (0..extent) in tile (x, y, z) as [lon, lat]. */
export function tileLocalToLonLat(px, py, extent, x, y, z) {
  const n = 2 ** z;
  const lon = ((x + px / extent) / n) * 360 - 180;
  const merc = Math.PI - (2 * Math.PI * (y + py / extent)) / n;
  const lat =
    (180 / Math.PI) * Math.atan(0.5 * (Math.exp(merc) - Math.exp(-merc)));
  return [lon, lat];
}

/**
 * Coverage-tile zoom for a camera height above ground (m): the zoom of the
 * first `[maxHeightM, zoom]` band (lowest first) the height is at or under;
 * null above the last band, or for a height that is not finite.
 */
export function zoomForHeight(heightM, bands) {
  if (!Number.isFinite(heightM)) return null;
  for (const [maxHeightM, zoom] of bands)
    if (heightM <= maxHeightM) return zoom;
  return null;
}

/** Count geometry points before decoding, using vector-tile's _pbf and _geometry offsets. */
export function featurePointCount(feature, limit) {
  if (feature._geometry < 0) return 0;
  const pbf = feature._pbf;
  pbf.pos = feature._geometry;
  const end = pbf.readVarint() + pbf.pos;
  if (end > pbf.length) throw new Error('Incomplete vector tile geometry');
  let points = 0;
  while (pbf.pos < end) {
    const command = pbf.readVarint();
    const kind = command & 7;
    const repetitions = Math.floor(command / 8);
    if (kind !== 1 && kind !== 2 && kind !== 7)
      throw new Error('Unknown vector tile geometry command');
    // ClosePath also allocates a point in loadGeometry.
    points += repetitions;
    if (points > limit) return limit + 1;
    if (kind === 7) continue;
    for (let i = 0; i < repetitions; i++) {
      pbf.readSVarint();
      pbf.readSVarint();
      if (pbf.pos > end) throw new Error('Incomplete vector tile geometry');
    }
  }
  return points;
}

/**
 * A layer's feature `i` with only its type and geometry read: its tags are
 * skipped, not decoded (vector-tile's private _pbf/_features layout).
 */
export function geometryFeature(layer, i) {
  const pbf = layer._pbf;
  pbf.pos = layer._features[i];
  const end = pbf.readVarint() + pbf.pos;
  if (end > pbf.length) throw new Error('Incomplete vector tile feature');
  let type = 0;
  let geometry = -1;
  while (pbf.pos < end) {
    const tag = pbf.readVarint();
    if (tag === 24) type = pbf.readVarint();
    else if (tag === 34) {
      geometry = pbf.pos;
      pbf.skip(tag);
    } else pbf.skip(tag);
    if (pbf.pos > end) throw new Error('Incomplete vector tile field');
  }
  return {
    type,
    extent: layer.extent,
    _pbf: pbf,
    _geometry: geometry,
    loadGeometry: VectorTileFeature.prototype.loadGeometry,
  };
}

/** Add a vector tile's accepted point features to degree-cell sums. */
export function binTilePoints(
  layer,
  { x, y, z },
  { cellDegrees, maxPoints, includePoint = () => true, addPoint },
) {
  let remaining = maxPoints;
  for (let i = 0; i < layer.length; i++) {
    const feature = geometryFeature(layer, i);
    if (feature.type !== 1) continue;
    remaining -= featurePointCount(feature, remaining);
    if (remaining < 0) throw new Error('Vector tile point limit exceeded');
    for (const ring of feature.loadGeometry()) {
      for (const point of ring) {
        if (!includePoint(point, layer.extent)) continue;
        const [lon, lat] = tileLocalToLonLat(
          point.x,
          point.y,
          layer.extent,
          x,
          y,
          z,
        );
        if (!isGeoPoint({ lat, lon })) continue;
        const key = `${Math.floor(lon / cellDegrees)},${Math.floor(lat / cellDegrees)}`;
        addPoint(key, lon, lat);
      }
    }
  }
}

/** Add a point to its cell as `[lonSum, latSum, count, pointLon, pointLat]`: the sums and one real point of the cell. */
export function addTileCell(cells, key, lon, lat) {
  const cell = cells.get(key);
  if (cell) {
    cell[0] += lon;
    cell[1] += lat;
    cell[2]++;
  } else cells.set(key, [lon, lat, 1, lon, lat]);
}

/** addTileCell's sums as [lon, lat, count, pointLon, pointLat]: each cell's mean point, its count and one real point of the cell. */
export function tileCellMeans(cells) {
  return [...cells.values()].map(([lonSum, latSum, n, pointLon, pointLat]) => [
    lonSum / n,
    latSum / n,
    n,
    pointLon,
    pointLat,
  ]);
}
