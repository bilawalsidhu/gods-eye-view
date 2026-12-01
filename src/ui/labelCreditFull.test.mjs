import assert from 'node:assert/strict';
import test from 'node:test';
import { cardImagery, setCardImagery } from './mapTiles.js';

test('label credits inherit the full imagery credit', (t) => {
  t.after(
    setCardImagery({
      tiles: '/b/{z}/{y}/{x}',
      labels: '/l/{z}/{y}/{x}',
      credit: 'Atlas',
      creditFull: 'Atlas, Survey A and Survey B',
    }),
  );
  const look = cardImagery();
  assert.equal(look.labelsCreditFull, 'Atlas, Survey A and Survey B');
});
