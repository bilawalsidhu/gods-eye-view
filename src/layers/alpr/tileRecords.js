import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { addTileCell, binTilePoints } from '../streetLevel/tileMath.js';
import { normalizeAlprNode } from './records.js';

/** Map extract attributes without treating an OSM edit date as a field verification. */
function normalizeAlprTileFeature(feature) {
  const p = feature?.properties || {};
  if (feature?.geometry?.type !== 'Point' || p.osmType !== 'node') return null;
  const [lon, lat] = feature.geometry.coordinates;
  const record = normalizeAlprNode({
    type: 'node',
    id: Number(p.osmId),
    lat,
    lon,
    tags: {
      'surveillance:type': 'ALPR',
      operator: p.operator,
      manufacturer: p.brand,
      // Not in the hourly extract yet; read when it ships the OSM tag.
      model: p.model,
      'camera:type': p.cameraType,
      'camera:direction': p.direction,
      'surveillance:zone': p.surveillanceZone,
      ref: p.ref,
      check_date: p.check_date,
    },
  });
  return record ? { ...record, osmTimestamp: p.osmTimestamp || null } : null;
}

/** Decode detail-level camera points; geometry-only heatmap tiles are not records. */
export function decodeAlprTile(bytes, z, x, y) {
  const layer = new VectorTile(new PbfReader(bytes)).layers.cameras;
  if (!layer) return [];
  if (layer.length > 40_000)
    throw new Error('Camera tile feature limit exceeded');
  const records = [];
  for (let i = 0; i < layer.length; i++) {
    const record = normalizeAlprTileFeature(
      layer.feature(i).toGeoJSON(x, y, z),
    );
    if (record) records.push(record);
  }
  return records;
}

/** Coverage cells are this many degrees square. */
const COVERAGE_CELL_DEGREES = 0.25;

// A country-wide zoom-zero tile holds all mapped camera points.
const MAX_COVERAGE_POINTS = 500_000;

/**
 * Count a geometry-only heat tile's cameras per cell, as `[lon, lat, count]`
 * at each cell's mean camera position.
 */
export function decodeAlprCoverageTile(bytes, z, x, y) {
  const layer = new VectorTile(new PbfReader(bytes)).layers.cameras;
  if (!layer) return [];
  if (layer.length > MAX_COVERAGE_POINTS)
    throw new Error('Camera tile feature limit exceeded');
  const cells = new Map();
  binTilePoints(
    layer,
    { x, y, z },
    {
      cellDegrees: COVERAGE_CELL_DEGREES,
      maxPoints: MAX_COVERAGE_POINTS,
      addPoint: (key, lon, lat) => addTileCell(cells, key, lon, lat),
    },
  );
  return [...cells.values()].map(([lon, lat, count]) => [
    lon / count,
    lat / count,
    count,
  ]);
}
