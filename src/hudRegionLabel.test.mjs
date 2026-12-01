import { test } from 'node:test';
import assert from 'node:assert/strict';
import './testSupport/stubMgrs.mjs';

const { IntelHUD } = await import('./hud.js');

const regionLabel = (lat, lon) =>
  IntelHUD.prototype._regionLabel.call(null, lat, lon);

test('the Middle East reads as its own region', () => {
  assert.equal(regionLabel(32.5, 48), 'MIDDLE EAST');
  assert.equal(regionLabel(36.3, 43.1), 'MIDDLE EAST');
  assert.equal(regionLabel(33.31, 44.36), 'MIDDLE EAST');
  assert.equal(regionLabel(35.69, 51.39), 'MIDDLE EAST');
});

test('the Middle East box keeps neighbouring regions unchanged', () => {
  assert.equal(regionLabel(30.04, 31.24), 'AFRICA');
  assert.equal(regionLabel(39.93, 32.86), 'EUROPE');
  assert.equal(regionLabel(25.2, 55.27), 'ASIA');
});
