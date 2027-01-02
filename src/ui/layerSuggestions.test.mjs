import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { suggestLayers } from './layerSuggestions.js';

const row = (id, extra = {}) => ({ id, enabled: false, ...extra });
const ALL = [
  'satellites',
  'flights',
  'ais-live-vessels',
  'street-level',
  'recent-imagery',
  'cctv',
  'transit',
  'local-firms',
  'wind',
  'earthquakes',
].map((id) => row(id, { stats: { lastUpdate: 1 } }));

test('at globe view: satellites, flights and vessels', () => {
  assert.deepEqual(suggestLayers(ALL, { globe: true }), [
    'satellites',
    'flights',
    'ais-live-vessels',
  ]);
});

test('Vessels, which needs no key, is suggested before its first update', () => {
  const rows = ALL.map((layer) =>
    layer.id === 'ais-live-vessels'
      ? { ...layer, stats: { count: 0, lastUpdate: null } }
      : layer,
  );
  assert.deepEqual(suggestLayers(rows, { globe: true }), [
    'satellites',
    'flights',
    'ais-live-vessels',
  ]);
});

test('Earthquakes suggests Active Fires only after a successful FIRMS update', () => {
  const earthquakes = row('earthquakes', { enabled: true });
  const firms = (stats) => row('local-firms', { stats });

  assert.deepEqual(
    suggestLayers([earthquakes, firms({ lastUpdate: null })]),
    [],
  );
  assert.deepEqual(suggestLayers([earthquakes, firms({ lastUpdate: 1 })]), [
    'local-firms',
  ]);
  assert.deepEqual(
    suggestLayers([earthquakes, firms({ lastUpdate: 1, keyRequired: true })]),
    [],
  );
});

test('a grounded local view with nothing on suggests globally available layers', () => {
  assert.deepEqual(suggestLayers(ALL, { grounded: true }), [
    'flights',
    'satellites',
    'recent-imagery',
  ]);
  assert.deepEqual(suggestLayers(ALL), [], 'no view or a sky-only view');
});

test('a grounded view falls back to Data Layers when no baseline layer is available', () => {
  const rows = [
    row('flights', { stats: { sourceUnavailable: true } }),
    row('satellites', { showInTogglePanel: false }),
    row('recent-imagery', { stats: { keyRequired: true } }),
    row('street-level'),
    row('cctv'),
    row('transit'),
  ];
  assert.deepEqual(suggestLayers(rows, { grounded: true }), []);
});

test('a layer with an unavailable source is not suggested', () => {
  const rows = ALL.map((layer) =>
    layer.id === 'satellites'
      ? { ...layer, stats: { sourceUnavailable: true } }
      : layer,
  );
  assert.deepEqual(suggestLayers(rows, { globe: true }), [
    'flights',
    'ais-live-vessels',
  ]);
});

test('with layers on, what goes with them comes first; a layer that is on is never suggested', () => {
  const rows = ALL.map((layer) =>
    layer.id === 'local-firms' ? { ...layer, enabled: true } : layer,
  );
  assert.deepEqual(suggestLayers(rows, { grounded: true }), ['wind']);
  const flightsOn = ALL.map((layer) =>
    layer.id === 'flights' ? { ...layer, enabled: true } : layer,
  );
  assert.deepEqual(suggestLayers(flightsOn, { globe: true }), [
    'ais-live-vessels',
    'satellites',
  ]);
});

test('never more than three, never a layer whose key is missing or that has no row', () => {
  const rows = ALL.map((layer) =>
    layer.id === 'satellites'
      ? { ...layer, stats: { keyRequired: true } }
      : layer.id === 'flights'
        ? { ...layer, showInTogglePanel: false }
        : layer,
  );
  assert.deepEqual(suggestLayers(rows, { globe: true }), ['ais-live-vessels']);
  assert.deepEqual(suggestLayers([], { globe: true }), []);
  const many = suggestLayers(
    ALL.map((layer) =>
      ['local-firms', 'earthquakes'].includes(layer.id)
        ? { ...layer, enabled: true }
        : layer,
    ),
    { globe: true },
  );
  assert.deepEqual(many, ['wind', 'satellites', 'flights']);
});

test('street suggestions use verified photo cells while city suggestions use camera coverage', () => {
  const paris = { lat: 48.86, lon: 2.35 };
  const camera = { lat: 33.321083, lon: 130.449028 };
  const options = { grounded: true, city: true };
  assert.deepEqual(
    suggestLayers(ALL, { ...options, scaleKm: 2, center: paris }),
    ['street-level', 'flights'],
  );
  assert.deepEqual(
    suggestLayers(ALL, { ...options, scaleKm: 25, center: camera }),
    ['flights', 'cctv', 'recent-imagery'],
  );
  assert.deepEqual(
    suggestLayers(ALL, {
      ...options,
      scaleKm: 2,
      center: { lat: 0, lon: -45 },
    }),
    ['flights'],
  );
});

test('the bundled coverage matches its sources and stays under the gzip budget', () => {
  execFileSync(process.execPath, [
    'scripts/generate-suggestion-coverage.mjs',
    '--check',
  ]);
});
