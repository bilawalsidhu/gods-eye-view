import test from 'node:test';
import assert from 'node:assert/strict';
import { listTitle, recordMatches } from './entityContext.js';
test('generated title is searchable', () => {
  const rec = { id: '406123', icao24: '406123', lat: 1, lon: 2 };
  const { title } = listTitle('flights', rec);
  assert.equal(recordMatches(rec, '406123', 'Flights', 'flights'), true);
  assert.equal(
    recordMatches(rec, title.toLowerCase(), 'Flights', 'flights'),
    true,
  );
});
