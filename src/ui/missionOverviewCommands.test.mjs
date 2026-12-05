import test from 'node:test';
import assert from 'node:assert/strict';
import { placeIdentity } from './placeCard.js';
import { installVoiceWindow } from '../testSupport/voiceRunnerFakes.mjs';
import {
  entries,
  fixture as missionContext,
  settle,
} from '../testSupport/missionContext.mjs';

installVoiceWindow();
const fixture = (t) => missionContext(t, { voice: true });
const $ = (s) => document.querySelector(s);

test('explicit mission roster over an unfollowed place card', async (t) => {
  const { missions, cards, setRoster, runner } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  cards.select(
    placeIdentity({ name: 'Cape', lat: 28.4, lon: -80.6, from: 'spot' }),
  );
  await settle();
  assert.ok($('#entity-card'), 'precondition: place card shown');
  const result = await runner('set_panel_open', {
    panelId: 'space-missions-panel',
    open: true,
  });
  await settle();
  assert.equal(result.ok, true, `tool reports success: ${result.say}`);
  assert.ok($('.nearby-missions'), 'roster visible after a success reply');
});

test('explicit mission roster over a standalone mission card', async (t) => {
  const { missions, layer, setRoster, runner } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  layer.selectMissionAt(0);
  await settle();
  const result = await runner('set_panel_open', {
    panelId: 'space-missions-panel',
    open: true,
  });
  await settle();
  assert.equal(result.ok, true, `tool reports success: ${result.say}`);
  assert.ok($('.nearby-missions'), 'roster visible after a success reply');
});

test('nearby over standalone mission: success reply means Nearby is visible', async (t) => {
  const { missions, layer, setRoster, runner } = fixture(t);
  missions.setEnabled(true);
  setRoster(entries());
  layer.selectMissionAt(0);
  await settle();
  assert.ok(
    $('#space-mission-panel'),
    'precondition: standalone mission shown',
  );
  const result = await runner('set_context_mode', { mode: 'nearby' });
  await settle();
  assert.equal(result.ok, true, 'tool reports success');
  assert.equal(
    Boolean($('#space-mission-panel')),
    false,
    'mission card no longer covers Nearby',
  );
});
