import test from 'node:test';
import assert from 'node:assert/strict';
import { cellLevel, groundCellKey, metresPerPixelPerMetre } from './viewCells.js';

test('cellLevel rounds a cell up to a power of two metres', () => {
  assert.equal(cellLevel(1000), 10);
  assert.equal(cellLevel(1024), 10);
  assert.equal(cellLevel(1025), 11);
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
  assert.equal(groundCellKey(40.7128, -74.006, 9), '9:8851:-12197');
});

test('metresPerPixelPerMetre is the view height in metres per pixel at one metre', () => {
  const fovy = Math.PI / 3;
  assert.ok(
    Math.abs(metresPerPixelPerMetre(fovy, 1000) - 0.0011547005383792514) < 1e-15,
  );
  // A view with no height is taken as one pixel tall.
  assert.equal(metresPerPixelPerMetre(fovy, 0), metresPerPixelPerMetre(fovy, 1));
});
