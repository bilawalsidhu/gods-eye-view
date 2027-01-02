import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGevActionRunner } from '../voice/gevActions.js';

test('Display commands use its panel and retired Street Level shortcuts cannot close Context', async () => {
  const calls = [];
  const run = createGevActionRunner({
    viewer: bindFakeCesiumCamera({
      camera: { moveEnd: { addEventListener() {} } },
      scene: { canvas: { addEventListener() {}, removeEventListener() {} } },
      clock: { onTick: { addEventListener: () => () => {} } },
    }),
    styleManager: { setPanelCollapsed: (...args) => calls.push(args) },
    dataManager: { layers: new Map() },
  });
  for (const open of [true, false]) {
    const result = await run('set_panel_open', { panelId: 'Display', open });
    assert.equal(result.ok, true);
    assert.equal(result.panelId, 'pp-toggles');
    assert.deepEqual(calls.at(-1), ['pp-toggles', !open, { explicit: true }]);
  }
  for (const panelId of [
    'Street Level',
    'street-level',
    'street-level-panel',
  ]) {
    const result = await run('set_panel_open', { panelId, open: false });
    assert.equal(result.ok, false);
    assert.equal(result.panelId, 'global-context-panel');
    assert.match(result.say, /nothing was closed/);
  }
  assert.equal(calls.length, 2);
});
