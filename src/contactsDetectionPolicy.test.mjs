

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  applyContactsDetection,
  contactsDetectionEnterPlan,
  contactsDetectionExitPlan,
  shareCacheNeedsHeal,
  shareableDetectionState,
} from './contactsDetectionPolicy.js';
import {
  cycleMode as cycleDetectionMode,
  getDetectionTuning,
  getMode as getDetectionMode,
  setDetectionTuning,
  setMode as setDetectionModeByLabel,
} from './data/detection.js';
import { canonicalizeDensity } from './data/detectionPolicy.js';

const uiSource = fs.readFileSync(new URL('./ui.js', import.meta.url), 'utf8');

const MILITARY_PRESET = (() => {
  const match = uiSource.match(
    /const MILITARY_DETECTION_PRESET = Object\.freeze\(\{ mode: '(\w+)', densityPct: (\d+) \}\)/,
  );
  assert.ok(match, 'ui.js must expose one shared military detection preset');
  return { mode: match[1].toUpperCase(), densityPct: Number(match[2]) };
})();

function applyDetectionState({ mode, densityPct }) {
  if (Number.isFinite(densityPct)) setDetectionTuning({ densityPct: canonicalizeDensity(densityPct) });
  if (mode) setDetectionModeByLabel(String(mode).toUpperCase());
}

const readState = () => ({ mode: getDetectionMode(), densityPct: getDetectionTuning().densityPct });

function transition(active, { restore = null, styleOwnsDetection = false } = {}) {
  return applyContactsDetection({
    active,
    restore,
    styleOwnsDetection,
    getState: readState,
    applyPreset: () => applyDetectionState(MILITARY_PRESET),
    restoreState: applyDetectionState,
  });
}

function startAt(mode, densityPct = null) {
  if (Number.isFinite(densityPct)) setDetectionTuning({ densityPct: canonicalizeDensity(densityPct) });
  setDetectionModeByLabel(mode);
  assert.equal(getDetectionMode(), mode, 'engine precondition');
}

test('activating Contacts turns the real detection engine on from OFF', () => {
  startAt('OFF', 50);
  const { restore } = transition(true);
  assert.notEqual(getDetectionMode(), 'OFF');
  assert.deepEqual(restore, { mode: 'OFF', densityPct: 50 });
});

test('the snapshot carries every field activation mutates, not just the mode', () => {

  startAt('OFF', 25);
  const { restore } = transition(true);
  assert.deepEqual(restore, { mode: 'OFF', densityPct: 25 });
  assert.equal(getDetectionTuning().densityPct, MILITARY_PRESET.densityPct, 'activation moved density');

  transition(false, { restore });
  assert.equal(getDetectionMode(), 'OFF');
  assert.equal(getDetectionTuning().densityPct, 25, 'deactivation puts the density back');

  cycleDetectionMode();
  assert.equal(getDetectionMode(), 'SPARSE', 'manual enable returns 25%, not the tactical 75%');
  assert.equal(getDetectionTuning().densityPct, 25);
});

test('a density-only difference is still a restore worth making', () => {

  assert.deepEqual(
    contactsDetectionExitPlan({ mode: 'DENSE', densityPct: 100 }, { mode: 'DENSE', densityPct: 75 }),
    { mode: 'DENSE', densityPct: 100 },
  );
  assert.equal(
    contactsDetectionExitPlan({ mode: 'DENSE', densityPct: 75 }, { mode: 'DENSE', densityPct: 75 }),
    null,
  );
});

test('activating Contacts lands on the tactical preset, not the last profile used', () => {

  setDetectionTuning({ densityPct: 25 });
  startAt('SPARSE');
  startAt('OFF');
  transition(true);
  assert.equal(getDetectionMode(), MILITARY_PRESET.mode);
  assert.equal(getDetectionTuning().densityPct, MILITARY_PRESET.densityPct);
});

test('the Contacts preset is the very object the military styles apply', () => {

  assert.equal(MILITARY_PRESET.mode, 'DENSE');
  assert.equal(MILITARY_PRESET.densityPct, 75);
  const styles = uiSource.match(/detection: MILITARY_DETECTION_PRESET,/g) || [];
  assert.equal(styles.length, 3, 'retro, surveillance and thermal all share the one preset object');
  assert.doesNotMatch(
    uiSource,
    /detection: \{ mode: 'dense'/,
    'no style may keep its own copy of the tactical detection numbers',
  );
  assert.match(
    uiSource,
    /applyPreset: \(\) => this\._applyDetectionPreset\(MILITARY_DETECTION_PRESET\)/,
    'the Contacts force-on must apply that same object',
  );
});

test('the shared preset applier ignores the style override flag — the caller owns it', () => {
  const applier = uiSource.slice(
    uiSource.indexOf('_applyDetectionPreset(det) {'),
    uiSource.indexOf('Applies the global post-processing baseline'),
  );
  assert.ok(applier.length > 0);
  assert.doesNotMatch(applier, /_detectionUserOverridden/);

  assert.match(
    uiSource,
    /if \(preset\.detection && !this\._detectionUserOverridden\) \{\s*\n\s*this\._applyDetectionPreset\(preset\.detection\);/,
  );
});

test('activating Contacts leaves an already-on profile untouched', () => {
  startAt('DENSE');
  const { restore, changed } = transition(true);
  assert.equal(getDetectionMode(), 'DENSE');
  assert.equal(changed, false, 'no engine write, so no redundant UI sync');
  assert.deepEqual(restore, { mode: 'DENSE', densityPct: getDetectionTuning().densityPct });
});

test('detection survives cockpit enter and exit inside a Contacts session', () => {

  startAt('OFF');
  let { restore } = transition(true);
  const insideContacts = getDetectionMode();
  assert.equal(insideContacts, MILITARY_PRESET.mode);

  for (let sync = 0; sync < 4; sync += 1) {
    ({ restore } = transition(true, { restore }));
    assert.equal(getDetectionMode(), insideContacts, 'a move within Contacts never changes detection');
  }
  assert.deepEqual(restore, { mode: 'OFF', densityPct: restore.densityPct }, 'the entry snapshot is not rewritten');
});

test('a manual detection-off during a Contacts session holds for the session', () => {
  startAt('OFF');
  let { restore } = transition(true);
  assert.notEqual(getDetectionMode(), 'OFF');

  setDetectionModeByLabel('OFF');

  ({ restore } = transition(true, { restore }));
  ({ restore } = transition(true, { restore }));
  assert.equal(getDetectionMode(), 'OFF');
  assert.deepEqual(restore, { mode: 'OFF', densityPct: restore.densityPct }, 'the entry snapshot is not rewritten');
});

test('deactivating Contacts restores the pre-Contacts state in every direction', () => {
  startAt('OFF');
  let { restore } = transition(true);
  ({ restore } = transition(false, { restore }));
  assert.equal(getDetectionMode(), 'OFF', 'a Contacts-forced on reverts on deactivation');
  assert.equal(restore, null);

  startAt('DENSE');
  ({ restore } = transition(true));
  ({ restore } = transition(false, { restore }));
  assert.equal(getDetectionMode(), 'DENSE', 'on stays on when it was on before');

  startAt('DENSE');
  ({ restore } = transition(true));
  setDetectionModeByLabel('OFF');
  transition(false, { restore });
  assert.equal(getDetectionMode(), 'DENSE', 'the Contacts-scoped off does not leak out');
});

test('re-activating Contacts re-enables after a session-scoped off', () => {
  startAt('OFF');
  let { restore } = transition(true);
  setDetectionModeByLabel('OFF');
  ({ restore } = transition(false, { restore }));
  assert.equal(getDetectionMode(), 'OFF');
  transition(true, { restore });
  assert.equal(getDetectionMode(), MILITARY_PRESET.mode);
});

test('a style chosen DURING the session keeps its auto-enable instead of the snapshot', () => {

  startAt('OFF');
  const { restore } = transition(true);
  setDetectionModeByLabel('DENSE');
  const result = transition(false, { restore, styleOwnsDetection: true });
  assert.equal(getDetectionMode(), 'DENSE');
  assert.equal(result.changed, false, 'the style rule wins, so nothing is replayed');
  assert.equal(result.restore, null);
});

test('an operator who overrode detection still gets the entry snapshot back', () => {

  startAt('OFF');
  const { restore } = transition(true);
  setDetectionModeByLabel('DENSE');
  transition(false, { restore, styleOwnsDetection: false });
  assert.equal(getDetectionMode(), 'OFF');
});

test('deactivation with no captured Contacts state changes nothing', () => {
  assert.equal(contactsDetectionExitPlan(null, { mode: 'OFF', densityPct: 50 }), null);
  const same = { mode: 'DENSE', densityPct: 75 };
  assert.equal(contactsDetectionExitPlan(same, same), null);
  assert.equal(contactsDetectionExitPlan({ mode: 'OFF', densityPct: 25 }, same, true), null);
  startAt('DENSE');
  const result = transition(false, { restore: null });
  assert.equal(getDetectionMode(), 'DENSE');
  assert.equal(result.changed, false);
});

test('re-entrancy is decided by the saved snapshot, not the engine state', () => {
  assert.equal(
    contactsDetectionEnterPlan({ mode: 'OFF', densityPct: 25 }, { mode: 'DENSE', densityPct: 75 }),
    null,
  );
  assert.deepEqual(
    contactsDetectionEnterPlan({ mode: 'OFF', densityPct: 25 }, null),
    { restore: { mode: 'OFF', densityPct: 25 }, turnOn: true },
  );
  assert.deepEqual(
    contactsDetectionEnterPlan({ mode: 'sparse', densityPct: 25 }, null),
    { restore: { mode: 'SPARSE', densityPct: 25 }, turnOn: false },
  );

  assert.deepEqual(
    contactsDetectionEnterPlan({ mode: 'OFF' }, null),
    { restore: { mode: 'OFF', densityPct: null }, turnOn: true },
  );
});

test('detection is wired to the Contacts transaction, and cockpit no longer touches it', () => {

  const helper = uiSource.slice(
    uiSource.indexOf('_syncContactsDetection() {'),
    uiSource.indexOf('/** Apply a temporary cockpit-only'),
  );
  assert.ok(helper.length > 0, 'the Contacts detection helper is present in ui.js');
  assert.match(helper, /if \(this\._contextModeChanging\) return;/, 'fires at settle, not at click');
  assert.match(helper, /active: this\._contextMode === 'flights'/);
  assert.match(helper, /styleOwnsDetection:\s*!this\._detectionUserOverridden/);
  assert.doesNotMatch(
    helper.split('styleOwnsDetection')[0],
    /_detectionUserOverridden/,
    'ACTIVATION turns detection on REGARDLESS of the style-preset override flag',
  );
  assert.match(
    uiSource,
    /this\.cockpitView\?\.syncEntry\(\);[\s\S]{0,220}?this\._syncContactsDetection\(\);/,
    'called from _syncContextModeButtons, the funnel every _contextMode mutation routes through',
  );

  const visionHook = uiSource.slice(
    uiSource.indexOf('_setCockpitVision(mode, active, { revealParameters = false } = {}) {'),
    uiSource.indexOf('_syncIrBoost() {'),
  );
  assert.ok(visionHook.length > 0, 'the cockpit vision hook is present in ui.js');
  assert.doesNotMatch(visionHook, /etection/, 'cockpit transitions must not touch detection');
});

test('share serialization publishes the operator preference, not the Contacts override', () => {

  assert.deepEqual(
    shareableDetectionState({ owned: null, liveMode: 'BALANCED', liveDensityPct: 40 }),
    { mode: 'BALANCED', densityPct: 40 },
  );

  assert.deepEqual(
    shareableDetectionState({
      owned: { mode: 'OFF', densityPct: 50 },
      liveMode: 'DENSE',
      liveDensityPct: 75,
    }),
    { mode: 'OFF', densityPct: 50 },
  );

  assert.deepEqual(
    shareableDetectionState({
      owned: { mode: 'SPARSE', densityPct: null },
      liveMode: 'DENSE',
      liveDensityPct: 75,
    }),
    { mode: 'SPARSE', densityPct: 75 },
  );
  assert.deepEqual(
    shareableDetectionState({ owned: {}, liveMode: 'DENSE', liveDensityPct: 75 }),
    { mode: 'DENSE', densityPct: 75 },
  );
});

test('the share cache is healed whenever Contacts ownership changes, engine or not', () => {

  assert.equal(
    shareCacheNeedsHeal({ changed: true, hadOwnership: false, hasOwnership: true }),
    true,
  );

  assert.equal(
    shareCacheNeedsHeal({ changed: false, hadOwnership: true, hasOwnership: false }),
    true,
    'releasing ownership must heal the cache even with no engine change',
  );

  assert.equal(
    shareCacheNeedsHeal({ changed: false, hadOwnership: false, hasOwnership: true }),
    true,
  );

  assert.equal(
    shareCacheNeedsHeal({ changed: false, hadOwnership: false, hasOwnership: false }),
    false,
  );
  assert.equal(
    shareCacheNeedsHeal({ changed: false, hadOwnership: true, hasOwnership: true }),
    false,
  );
});
