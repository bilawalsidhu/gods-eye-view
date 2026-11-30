import test from 'node:test';
import assert from 'node:assert/strict';
import { cellLevel, groundCellKey, metresPerPixelPerMetre } from './viewCells.js';

test('cellLevel rounds a cell up to a power of two metres', () => {
  assert.equal(cellLevel(1000), 10);
  assert.equal(cellLevel(1024), 10);
  assert.equal(cellLevel(1025), 11);
});

test('cellLevel keeps the previous level until the cell is a margin past it', () => {
  // Level 10 covers (512, 1024] m; a 0.3 margin in log2 holds it to about 1260 m.
  assert.equal(cellLevel(1100, 10, 0.3), 10);
  assert.equal(cellLevel(1300, 10, 0.3), 11);
  // Level 11 covers (1024, 2048] m; going down it holds to about 830 m.
  assert.equal(cellLevel(900, 11, 0.3), 11);
  assert.equal(cellLevel(800, 11, 0.3), 10);
  // No margin: the plain level, whatever came before.
  assert.equal(cellLevel(1100, 10), 11);
});

test('groundCellKey names one square for nearby points and another past its edge', () => {
  const level = 14; // 16,384 m squares
  assert.equal(
    groundCellKey(48.001, 11.001, level),
    groundCellKey(48.002, 11.002, level),
  );
  assert.notEqual(
    groundCellKey(48.001, 11.001, level),
    groundCellKey(48.4, 11.001, level),
  );
  assert.notEqual(
    groundCellKey(48.001, 11.001, level),
    groundCellKey(48.001, 11.001, level + 1),
  );
});

test('groundCellKey keeps the CCTV key format', () => {
  // The same arithmetic the CCTV layer has always keyed its cells with.
  const lat = 40.7128;
  const lon = -74.006;
  const level = 9;
  const latStep = 2 ** level / 111_320;
  const row = Math.floor(lat / latStep);
  const rowLat = ((row + 0.5) * latStep * Math.PI) / 180;
  const lonStep = latStep / Math.max(0.05, Math.cos(rowLat));
  assert.equal(
    groundCellKey(lat, lon, level),
    `${level}:${row}:${Math.floor(lon / lonStep)}`,
  );
});

test('metresPerPixelPerMetre is the view height in metres per pixel at one metre', () => {
  const fovy = Math.PI / 3;
  assert.ok(
    Math.abs(metresPerPixelPerMetre(fovy, 1000) - (2 * Math.tan(fovy / 2)) / 1000) <
      1e-15,
  );
  // A view with no height still answers.
  assert.equal(metresPerPixelPerMetre(fovy, 0), 2 * Math.tan(fovy / 2));
});
