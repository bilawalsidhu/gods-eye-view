import assert from 'node:assert/strict';
import test from 'node:test';
import { tileBlock } from './mapTiles.js';

test('every repeated placeholder is filled', () => {
  const [tile] = tileBlock(35, -108, 8, '/tiles/{z}/{x}/{y}?matrix={z}');
  assert.ok(!tile.src.includes('{z}'));
});
