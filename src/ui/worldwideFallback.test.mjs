import assert from 'node:assert/strict';
import test from 'node:test';
import { selectCountTiles } from './layerCounts.js';

test('off flights use saved loaded count when no worldwide total', () => {
  const now = Date.UTC(2026, 11, 3);
  const saved = { flights: { count: 17, at: now - 60_000 } };
  const rows = ['flights', 'satellites', 'cctv'].map((id) => ({
    id,
    enabled: false,
    name: id,
  }));
  const tiles = selectCountTiles(rows, {
    worldwide: {},
    recent: (id) => saved[id] ?? null,
    now,
    toneOf: () => 'nominal',
    kindOf: () => 'items',
  });
  const flights = tiles.find((tile) => tile.id === 'flights');
  assert.equal(
    flights?.count,
    17,
    `flights tile: ${JSON.stringify({ count: flights?.count, pending: flights?.pending })}`,
  );
  assert.equal(flights.worldwide, false);
});
