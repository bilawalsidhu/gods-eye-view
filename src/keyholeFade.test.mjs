import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getKeyholeFadeTuning,
  keyholeLabelAlphaAt,
  keyholeLabelAlphaFromGeometry,
  setKeyholeFadeTuning,
} from './celestialRing.js';
import { keyholeFadeAlpha, keyholeFadeAlphaAt } from './keyholeFade.js';

const geometry = { centerX: 500, centerY: 400, radius: 300, featherPx: 40 };
const points = [
  [500, 400],
  [800, 400],
  [810, 400],
  [839.9, 400],
  [841, 400],
  [Number.NaN, 0],
];

test('the pure fade is the tuned one given the tuned outside opacity', () => {
  const saved = getKeyholeFadeTuning();
  try {
    for (const outside of [0.01, 0.3, 1]) {
      setKeyholeFadeTuning({ outsideOpacity: outside });
      const slots = new Float64Array(3);
      const pure = new Float64Array(3);
      for (const [x, y] of points) {
        assert.equal(
          keyholeFadeAlpha(x, y, geometry, outside),
          keyholeLabelAlphaFromGeometry(x, y, geometry),
        );
        slots[0] = pure[0] = x;
        slots[1] = pure[1] = y;
        keyholeLabelAlphaAt(geometry, slots);
        keyholeFadeAlphaAt(geometry, pure, outside);
        assert.equal(pure[2], slots[2]);
        assert.equal(pure[2], keyholeFadeAlpha(x, y, geometry, outside));
      }
    }
  } finally {
    setKeyholeFadeTuning(saved);
  }
});

test('opaque inside, the outside opacity past the feather, 0 with no keyhole', () => {
  assert.equal(keyholeFadeAlpha(500, 400, geometry, 0.2), 1);
  assert.equal(keyholeFadeAlpha(900, 400, geometry, 0.2), 0.2);
  assert.equal(keyholeFadeAlpha(820, 400, geometry, 0.2), 1 - 0.8 * 0.5);
  assert.equal(keyholeFadeAlpha(0, 0, { ...geometry, radius: 0 }, 0.2), 0);
});
