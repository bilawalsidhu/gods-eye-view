// Shapes drawn west of Greenwich copy like any other; only a shape that
// really crosses ±180° is the one Copy explains. Every shape is drawn as the
// browser draws it (src/testSupport/drawnMarks.mjs): globe picks, the draw
// session's spec, the annotation engine's mark, then Draw's row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { presentDrawMarks } from './drawMarks.js';
import { areaGeoJson } from '../ui/areaList.js';
import { drawMark, freehandStroke } from '../testSupport/drawnMarks.mjs';

// Where a user drew in the United States, and two places east of Greenwich.
const PLACES = {
  'Colorado (-105°)': [-105, 39.7],
  'Texas (-97°)': [-97.74, 30.27],
  'California (-118°)': [-118.24, 34.05],
  'Rotterdam (4.5°)': [4.48, 51.92],
  'Zaporizhzhia (35°)': [35.14, 47.84],
};

const at = ([lon, lat], dLon, dLat) => [lon + dLon, lat + dLat];
const SHAPES = {
  pin: (c) => ({ shape: 'pin', points: [c], type: 'Point' }),
  line: (c) => ({
    shape: 'line',
    points: [c, at(c, 0.1, 0.05), at(c, 0.2, -0.02)],
    type: 'LineString',
  }),
  rectangle: (c) => ({
    shape: 'rect',
    points: [c, at(c, 0.1, 0.08)],
    type: 'Polygon',
  }),
  polygon: (c) => ({
    shape: 'area',
    points: [c, at(c, 0.1, 0), at(c, 0.12, 0.09), at(c, -0.02, 0.07)],
    type: 'Polygon',
  }),
  freehand: (c) => ({
    shape: 'free',
    points: freehandStroke(c),
    type: 'Polygon',
  }),
};

for (const [place, centre] of Object.entries(PLACES))
  for (const [kind, make] of Object.entries(SHAPES))
    test(`a ${kind} drawn in ${place} has its GeoJSON and no date-line note`, async () => {
      const { shape, points, type } = make(centre);
      const mark = await drawMark(shape, points);
      const [row] = presentDrawMarks([mark]);
      assert.ok(row, 'the shape is a Draw row');
      assert.equal(row.geometry?.type, type, 'the row carries its shape');
      assert.equal(
        row.crossesDateLine,
        false,
        'and says nothing of the date line',
      );
      for (const [lon, lat] of row.geometry.type === 'Point'
        ? [row.geometry.coordinates]
        : row.geometry.coordinates.flat(
            row.geometry.type === 'Polygon' ? 1 : 0,
          )) {
        assert.ok(lon >= -180 && lon <= 180 && Math.abs(lat) <= 90);
        assert.ok(
          Math.abs(lon - centre[0]) < 1,
          `${lon} stays near ${centre[0]}`,
        );
      }
      const copied = areaGeoJson({
        source: 'drawn',
        id: `drawn:${row.id}`,
        mark: row,
      });
      assert.equal(copied?.geometry, row.geometry, 'the Areas page copies it');
    });

// Shapes over the antimeridian, between Fiji and Samoa.
const SEAM = {
  line: {
    shape: 'line',
    points: [
      [179.9, -17],
      [-179.9, -16.9],
    ],
  },
  rectangle: {
    shape: 'rect',
    points: [
      [179.9, -17],
      [-179.9, -16.9],
    ],
  },
  polygon: {
    shape: 'area',
    points: [
      [179.9, -17],
      [-179.9, -17],
      [-179.9, -16.9],
      [179.9, -16.9],
    ],
  },
  freehand: { shape: 'free', points: freehandStroke([180, -17], 0.05) },
};

for (const [kind, { shape, points }] of Object.entries(SEAM))
  test(`a ${kind} across ±180° has no GeoJSON, and the row says why`, async () => {
    const mark = await drawMark(shape, points);
    const [row] = presentDrawMarks([mark]);
    assert.equal(row.geometry, null);
    assert.equal(row.crossesDateLine, true);
    assert.equal(
      areaGeoJson({ source: 'drawn', id: `drawn:${row.id}`, mark: row }),
      null,
    );
  });

test('a pin on the antimeridian itself is a point, not a date-line shape', async () => {
  const mark = await drawMark('pin', [[-180, -17]]);
  const [row] = presentDrawMarks([mark]);
  assert.equal(row.geometry?.type, 'Point');
  assert.equal(row.crossesDateLine, false);
});
