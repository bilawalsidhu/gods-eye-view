import assert from 'node:assert/strict';
import test from 'node:test';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { encodeCoverageTile } from '../../../src/layers/streetLevel/providers/mapillary/coverageFixture.mjs';
import { trimCoverageTile } from './trim.js';

const TILE = { x: 2620, y: 6332, z: 14 };
/** A point `dx`, `dy` tile units (of 4096) from the tile's north-west corner, as lon/lat. */
function at(dx, dy) {
  const n = 2 ** TILE.z;
  const lon = ((TILE.x + dx / 4096) / n) * 360 - 180;
  const lat =
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (TILE.y + dy / 4096)) / n))) *
      180) /
    Math.PI;
  return { lon, lat };
}
const photo = (id, dx, dy, capturedAt, isPano = false) => ({
  id,
  ...at(dx, dy),
  capturedAt,
  isPano,
  sequenceId: 's',
  compassAngle: 12.5,
});

function photos(bytes) {
  const layer = new VectorTile(new PbfReader(bytes)).layers.image;
  if (!layer) return null;
  return Array.from(
    { length: layer.length },
    (_, i) => layer.feature(i).properties,
  );
}

test('a z14 tile keeps the newest photo and the newest 360° photo of each cell, with only the fields drawn', () => {
  const bytes = encodeCoverageTile(TILE, {
    sequences: [
      {
        id: 'line',
        capturedAt: 1,
        parts: [[at(1, 1), at(90, 90)].map(({ lon, lat }) => [lon, lat])],
      },
    ],
    images: [
      photo(10, 2, 2, 100), // cell 0: older flat
      photo(11, 6, 6, 300), // cell 0: newest flat, kept
      photo(12, 10, 10, 200, true), // cell 0: 360°, kept too
      photo(13, 70, 3, 100), // another cell: kept
      photo(14, 71, 4, 100), // same cell, same time: the first stays
    ],
  });
  const trimmed = trimCoverageTile(Buffer.from(bytes), 14);
  assert.deepEqual(
    photos(trimmed).map((p) => p.id),
    [11, 12, 13],
  );
  assert.deepEqual(Object.keys(photos(trimmed)[0]).sort(), [
    'captured_at',
    'compass_angle',
    'id',
    'is_pano',
    'sequence_id',
  ]);
  assert.equal(
    new VectorTile(new PbfReader(trimmed)).layers.sequence.length,
    1,
  );
  assert.deepEqual(trimCoverageTile(Buffer.from(bytes), 14), trimmed);
  // Below z14 the image layer goes.
  assert.equal(photos(trimCoverageTile(Buffer.from(bytes), 13)), null);
});
