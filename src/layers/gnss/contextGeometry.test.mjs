import test from 'node:test';
import assert from 'node:assert/strict';
import { getRes0Cells, cellToChildren } from 'h3-js';
import { binGnssCells } from './records.js';
import {
  CONTEXT_AREA,
  CONTEXT_LINES,
  contextLine,
} from '../../data/contextGeometry.js';

const store = (ids) =>
  new Map(
    ids.map((cell, i) => [`p${i}`, { cell, seenAt: 1, degradedAt: null }]),
  );

test("a cell's Context area and outline are made from its boundary when read, the same as it carried before", () => {
  const ids = cellToChildren(getRes0Cells()[3], 3).slice(0, 40);
  for (const cell of binGnssCells(store(ids))) {
    const ring = [...cell.boundary, cell.boundary[0]];
    assert.deepEqual(
      cell[CONTEXT_AREA],
      ring.map(({ lon, lat }) => [lon, lat]),
    );
    // An outline holds its own functions: compared by what they give.
    const [line] = cell[CONTEXT_LINES];
    const [want] = [contextLine(ring)];
    assert.equal(cell[CONTEXT_LINES].length, 1);
    assert.deepEqual(line.bounds, want.bounds);
    assert.deepEqual(line.points(), want.points());
    // Read again, the same arrays while kept.
    assert.equal(cell[CONTEXT_AREA], cell[CONTEXT_AREA]);
    assert.equal(cell[CONTEXT_LINES], cell[CONTEXT_LINES]);
    // Not own fields: a copy of the record carries none.
    assert.equal({ ...cell }[CONTEXT_AREA], undefined);
  }
});

test('only the most recently read cells keep their geometry; a cell read again after it was let go gets the same values', () => {
  const ids = [];
  for (const base of getRes0Cells().slice(0, 2))
    ids.push(...cellToChildren(base, 4));
  const cells = binGnssCells(store(ids));
  assert.ok(cells.length > 4096, `${cells.length} cells`);
  const first = cells[0];
  const area = first[CONTEXT_AREA];
  for (const cell of cells.slice(1)) void cell[CONTEXT_AREA];
  const again = first[CONTEXT_AREA];
  assert.notEqual(again, area, 'let go and made again');
  assert.deepEqual(again, area);
});
