import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

/**
 * A fixed tile and the exact bytes its thinning must give, so any other
 * implementation of this thinning can be checked against the same bytes. Edge
 * values: a capture time of +inf (read as 0), a bool of 2
 * (set), a tag pair past the key and value tables, and in the broken tile a
 * feature with field number 0 (its image layer goes, the rest stays).
 */
const PARITY = {
  tile: '1a0f78020a0873657175656e63652880201aef0178020a05696d61676512170801120c00000103020603090407050818012203090202121308011208000101040206040718012203090a0a121308011208000201040205096318012203091212120f080112040009010318012203095002121108011206000001030206180122030952041a0269641a0b63617074757265645f61741a0769735f70616e6f1a0a63726561746f725f69641a0b73657175656e63655f69641a0d636f6d706173735f616e676c652202280a2202280b2202280c220919000000000000f07f220328f403220238022202380022050a03736571220919000000000000f83f2202280d288020',
  thin: '1a0f78020a0873657175656e63652880201aa60178020a05696d616765288020121312080000010102020303080118012203090a0a12111206000401010205080118012203091212120f1204000601070801180122030950021a0269641a0b63617074757265645f61741a0769735f70616e6f1a0b73657175656e63655f69641a0d636f6d706173735f616e676c652202280b220328f4032202380022050a037365712202280c220238022202280d220919000000000000f07f',
  broken:
    '1a0f78020a0873657175656e63652880201a800278020a05696d61676512170801120c00000103020603090407050818012203090202121308011208000101040206040718012203090a0a121308011208000201040205096318012203091212120f08011204000901031801220309500212110801120600000103020618012203095204120f0801120200001801220309060600001a0269641a0b63617074757265645f61741a0769735f70616e6f1a0a63726561746f725f69641a0b73657175656e63655f69641a0d636f6d706173735f616e676c652202280a2202280b2202280c220919000000000000f07f220328f403220238022202380022050a03736571220919000000000000f83f2202280d288020',
  linesOnly: '1a0f78020a0873657175656e6365288020',
};

test('thinning gives these exact bytes on edge values', () => {
  const bytes = (hex) => Buffer.from(hex, 'hex');
  const hex = (buffer) => Buffer.from(buffer).toString('hex');
  assert.equal(hex(trimCoverageTile(bytes(PARITY.tile), 14)), PARITY.thin);
  assert.equal(
    hex(trimCoverageTile(bytes(PARITY.broken), 14)),
    PARITY.linesOnly,
  );
  assert.equal(hex(trimCoverageTile(bytes(PARITY.tile), 13)), PARITY.linesOnly);
});

test('a tile that cannot be read throws rather than coming back whole', () => {
  assert.throws(() => trimCoverageTile(Buffer.from([0x1a, 0xff]), 14));
  assert.throws(() => trimCoverageTile(Buffer.from([0x1a, 0xff]), 13));
});

test('a dense z14 tile thins inside a small heap: features are walked in place', () => {
  // 150,000 photos, as a dense city tile holds (~9 MB). Materializing a
  // record per photo took ~470 MB of heap; walked in place it fits in 32 MB.
  const images = Array.from({ length: 150_000 }, (_, i) => {
    const point = at(i % 4000, Math.floor(i / 4000) * 8);
    return {
      id: 1e12 + i,
      ...point,
      capturedAt: 1e12 + i,
      sequenceId: `s${i % 900}`,
      compassAngle: i % 360,
    };
  });
  const bytes = Buffer.from(encodeCoverageTile(TILE, { images }));
  const child = spawnSync(
    process.execPath,
    [
      '--max-old-space-size=32',
      '--input-type=module',
      '-e',
      `import { trimCoverageTile } from ${JSON.stringify(new URL('./trim.js', import.meta.url).href)};
       const chunks = [];
       for await (const chunk of process.stdin) chunks.push(chunk);
       process.stdout.write(trimCoverageTile(Buffer.concat(chunks), 14));`,
    ],
    { input: bytes, maxBuffer: 64 << 20 },
  );
  assert.equal(child.status, 0, String(child.stderr));
  // 4,000 x 300 tile units of photos 1 x 8 apart: 125 x 10 cells of 32, one
  // photo kept in each (all flat), so about 1,250 of 150,000.
  const kept = photos(child.stdout).length;
  assert.ok(kept >= 1_200 && kept <= 1_300, `${kept} photos kept`);
  assert.ok(child.stdout.length < bytes.length / 20);
});
