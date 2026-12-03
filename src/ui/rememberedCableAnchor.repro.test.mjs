import assert from 'node:assert/strict';
import test from 'node:test';
import { rememberedRows } from './stores/entityCard.js';
import { describeEntity } from '../data/entityContext.js';

test('a remembered cable row opens at the part that earned its distance', () => {
  const record = Object.freeze({
    id: 'cable:demo',
    name: 'Demo cable',
    feature: 'cable',
    lat: 10,
    lon: 0,
    parts: [
      { lat: 0.01, lon: 0 },
      { lat: 5, lon: 0 },
    ],
  });
  const module = { getSeenRecords: () => [record] };
  const [row] = rememberedRows(
    module,
    'submarine-cables',
    { lat: 0, lon: 0 },
    [],
    5,
  );
  assert.ok(row.distanceKm < 2, `row distance ${row.distanceKm}`);
  const dm = { layers: new Map(), getLayer: () => null };
  const card = describeEntity(dm, row.identity);
  const km = Math.hypot(card.lat - 0, card.lon - 0) * 111.2;
  assert.ok(
    km < 2,
    `card opens ${km.toFixed(0)} km from the centre while the row says ${row.distanceKm.toFixed(1)} km`,
  );
});
