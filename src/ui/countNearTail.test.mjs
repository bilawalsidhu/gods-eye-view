// Count-near questions must not take time, deictic, unit or magnitude tails as
// a place, and a count-near answer keeps a way to Ask GEV.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createOmnibar } from './omnibarRows.js';

const LAYERS = [
  { id: 'flights', name: 'Live Flights', enabled: true },
  { id: 'earthquakes', name: 'Earthquakes', enabled: true },
  { id: 'satellites', name: 'Satellites', enabled: true },
  { id: 'ais-live-vessels', name: 'Live Vessels', enabled: true },
];

test('count questions without a real place keep the Ask GEV row', () => {
  const reader = createOmnibar({ layers: LAYERS });
  for (const line of [
    'how many flights near me?',
    'how many flights around here?',
    'how many flights in view?',
    'how many flights in the last hour?',
    'how many flights are in the air right now?',
    'how many satellites in orbit?',
    'how many flights over 30000 feet?',
    'how many quakes above M5 in Japan?',
  ]) {
    const place = reader.countNearRequest(line)?.place ?? null;
    assert.equal(reader.placeQuery(line), null, `${line}: "${place}" is sent to the place service`);
    assert.ok(
      reader.rows(line).rows.some(({ kind }) => kind === 'ask'),
      `${line}: no Ask GEV row`,
    );
  }
  // A real place still counts, and the place is the last clause.
  assert.equal(reader.countNearRequest('how many flights near Austin?').place, 'Austin');
  assert.equal(reader.countNearRequest('how many flights in the air near Austin').place, 'Austin');
});

test('an Unavailable count answer still offers Ask GEV', () => {
  const reader = createOmnibar({ layers: LAYERS });
  const line = 'how many flights near Austin?';
  const { rows } = reader.rows(line, { nearCount: { state: 'unavailable', place: { name: 'Austin' } } });
  assert.ok(rows.some(({ kind }) => kind === 'ask'), 'no Ask GEV row beside Unavailable');
});
