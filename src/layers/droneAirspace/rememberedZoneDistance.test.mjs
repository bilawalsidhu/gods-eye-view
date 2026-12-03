// Remembered drone-airspace zones should rank by their nearest boundary, not their anchor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rememberedRows } from '../../ui/stores/entityCard.js';
import {
  CONTEXT_LINES,
  CONTEXT_AREA,
  contextLine,
} from '../../data/contextGeometry.js';

const KM_PER_DEG = 111.195;
function zone(id, ring, anchor) {
  const record = { id, name: id, lat: anchor.lat, lon: anchor.lon };
  Object.defineProperty(record, CONTEXT_LINES, {
    value: [contextLine(ring.map(([lon, lat]) => ({ lon, lat })))],
  });
  Object.defineProperty(record, CONTEXT_AREA, {
    value: [[ring.map(([lon, lat]) => [lon, lat])]],
  });
  return record;
}
test('remembered zones rank by nearest boundary', () => {
  // A: big square from lon 2.7deg (~300 km) to 6.3deg, anchor at 4.5deg (~500 km).
  const a0 = 300 / KM_PER_DEG,
    a1 = 700 / KM_PER_DEG,
    mid = 500 / KM_PER_DEG;
  const A = zone(
    'A',
    [
      [a0, -1.8],
      [a1, -1.8],
      [a1, 1.8],
      [a0, 1.8],
      [a0, -1.8],
    ],
    { lat: 0, lon: mid },
  );
  // B: compact zone at ~400 km.
  const b = 400 / KM_PER_DEG;
  const B = zone(
    'B',
    [
      [b - 0.01, -0.01],
      [b + 0.01, -0.01],
      [b + 0.01, 0.01],
      [b - 0.01, 0.01],
      [b - 0.01, -0.01],
    ],
    { lat: 0, lon: b },
  );
  const module = { getSeenRecords: () => [B, A] };
  const rows = rememberedRows(
    module,
    'drone-airspace',
    { lat: 0, lon: 0 },
    [],
    5,
  );
  assert.equal(
    rows[0].identity.id,
    'A',
    'A edge (~300 km) is nearer than B (~400 km)',
  );
  assert.ok(Math.abs(rows[0].distanceKm - 300) < 5);
});
