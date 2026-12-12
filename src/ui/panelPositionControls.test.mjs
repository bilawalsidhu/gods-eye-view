import assert from 'node:assert/strict';
import test from 'node:test';
import { PanelPositionControls } from './panelPositionControls.js';

/** A localStorage stand-in whose keys enumerate like the real one. */
function fakeStorage(entries) {
  const storage = {};
  Object.defineProperties(storage, {
    getItem: { value: (key) => (key in storage ? storage[key] : null) },
    setItem: { value: (key, value) => (storage[key] = String(value)) },
    removeItem: { value: (key) => delete storage[key] },
  });
  Object.assign(storage, entries);
  return storage;
}

test('the floating panels’ stored positions and hint flag are dropped; collapse state stays', (t) => {
  const saved = globalThis.localStorage;
  globalThis.localStorage = fakeStorage({
    'godsEyeView.v8.panelPos.cctv-panel': '{"x":1}',
    'godsEyeView.v8.panelFloatHintShown': '1',
    'godsEyeView.v6.panelCollapsed.cctv-panel': '1',
    'godsEyeView.v8.layoutResetNotified': '1',
  });
  t.after(() => {
    globalThis.localStorage = saved;
  });
  const controls = new PanelPositionControls({ showToast() {} });
  controls._maybeNotifyLayoutReset();
  assert.deepEqual(Object.keys(globalThis.localStorage).sort(), [
    'godsEyeView.v6.panelCollapsed.cctv-panel',
    'godsEyeView.v8.layoutResetNotified',
  ]);
});

test('_resetStrayDisplayOpen removes a stored 0 on pp-toggles once and leaves 1 alone', (t) => {
  const saved = globalThis.localStorage;
  t.after(() => {
    globalThis.localStorage = saved;
  });

  // Removes stray '0' once, sets marker, and never clears a later deliberate '0'.
  globalThis.localStorage = fakeStorage({
    'godsEyeView.v6.panelCollapsed.pp-toggles': '0',
  });
  const controls = new PanelPositionControls({ showToast() {} });
  controls._resetStrayDisplayOpen();
  assert.equal(
    globalThis.localStorage.getItem('godsEyeView.v6.panelCollapsed.pp-toggles'),
    null,
  );
  assert.equal(
    globalThis.localStorage.getItem(
      'godsEyeView.v6.panelCollapsed.pp-toggles.reset1',
    ),
    '1',
  );

  // User later opens pp-toggles intentionally -> second boot keeps '0'.
  globalThis.localStorage.setItem(
    'godsEyeView.v6.panelCollapsed.pp-toggles',
    '0',
  );
  controls._resetStrayDisplayOpen();
  assert.equal(
    globalThis.localStorage.getItem('godsEyeView.v6.panelCollapsed.pp-toggles'),
    '0',
  );

  // Stored '1' is left untouched.
  globalThis.localStorage = fakeStorage({
    'godsEyeView.v6.panelCollapsed.pp-toggles': '1',
  });
  controls._resetStrayDisplayOpen();
  assert.equal(
    globalThis.localStorage.getItem('godsEyeView.v6.panelCollapsed.pp-toggles'),
    '1',
  );
});

test('_savePanelCollapsedState marks dataset.collapsedPreference as stored', () => {
  const savedDoc = globalThis.document;
  const savedStorage = globalThis.localStorage;
  const fakePanel = { dataset: { collapsedPreference: 'default' } };
  globalThis.document = {
    getElementById: (id) => (id === 'weather-panel' ? fakePanel : null),
  };
  globalThis.localStorage = fakeStorage();
  try {
    const controls = new PanelPositionControls({
      _panelCollapseStorageKey: (id) => `godsEyeView.v6.panelCollapsed.${id}`,
    });
    controls._savePanelCollapsedState('weather-panel', true);
    assert.equal(fakePanel.dataset.collapsedPreference, 'stored');
    assert.equal(
      globalThis.localStorage.getItem(
        'godsEyeView.v6.panelCollapsed.weather-panel',
      ),
      '1',
    );
  } finally {
    globalThis.document = savedDoc;
    globalThis.localStorage = savedStorage;
  }
});
