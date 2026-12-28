import assert from 'node:assert/strict';
import test from 'node:test';
import { layerSnapshot } from '../data/layerSnapshot.js';
import { staleAgeToken } from '../hudTelemetry.js';
import { presentLayerToggle } from './layerPanel.js';
import { inspectorFeedLabel, presentLayerRow } from './layerRowState.js';

const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function surfaces(stats) {
  const layer = { id: 'traffic', name: 'Traffic', enabled: true, stats };
  const row = presentLayerRow({ id: 'traffic', stats });
  const snapshot = layerSnapshot(layer, { now: NOW });
  return {
    chip: presentLayerToggle(layer, NOW).status?.text,
    inspector: inspectorFeedLabel(row.tone, row, NOW),
    hud: staleAgeToken(snapshot.ageSec).full,
    ageSec: snapshot.ageSec,
  };
}

test('row chip, inspector, HUD and snapshot agree on tiles loaded now that are 2 h old', () => {
  const shown = surfaces({
    stale: true,
    count: 40,
    source: 'TomTom',
    lastUpdate: NOW,
    oldestTileAt: NOW - 2 * HOUR,
  });
  assert.deepEqual(shown, {
    chip: 'Updated 2 h ago',
    inspector: 'Updated 2 h ago',
    hud: '2H AGO',
    ageSec: 7200,
  });
});

test('row chip, inspector, HUD and snapshot agree on a layer following the clock 10 min behind its scene time', () => {
  const scene = NOW - 5 * HOUR;
  const shown = surfaces({
    stale: true,
    count: 40,
    source: 'TomTom',
    lastUpdate: scene - 10 * MINUTE,
    atMs: scene,
  });
  assert.deepEqual(shown, {
    chip: 'Updated 10 min ago',
    inspector: 'Updated 10 min ago',
    hud: '10M AGO',
    ageSec: 600,
  });
});
