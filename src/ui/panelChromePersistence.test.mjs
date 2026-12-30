import assert from 'node:assert/strict';
import test from 'node:test';
import { startColumn } from './coveredStartPanels.js';
import { PanelChrome } from './panelChrome.js';

function fakePanelChrome() {
  const saves = [];
  let collapsedState = true;
  const owner = Object.create(PanelChrome.prototype);
  owner._disposed = false;
  owner._persistenceHolds = 0;
  owner._presentPanel = (_el, patch) => {
    if (typeof patch?.collapsed === 'boolean') collapsedState = patch.collapsed;
  };
  owner._shownPanel = () => ({ collapsed: collapsedState });
  owner._savePanelCollapsedState = (panelId, collapsed) =>
    saves.push({ panelId, collapsed });
  owner._layoutRightPanels = () => {};
  owner._scheduleRightPanelLayout = () => {};
  owner._scheduleLeftPanelLayout = () => {};
  owner._syncCctvPanelViewport = () => {};
  owner._rightPanelStack = { contains: () => false };
  owner._leftPanelStack = { contains: () => false };
  owner._panelLayout = {
    _leftStackPreferredPanelId: null,
    _rightStackPreferredPanelId: null,
  };
  owner.readCockpit = () => null;
  owner.readShareLinks = () => null;
  return { owner, saves };
}

test('suspendPanelPersistence suppresses storage writes across nested holds and resumes after release', (t) => {
  const savedDoc = globalThis.document;
  const panelEl = {
    id: 'pp-toggles',
    classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
    closest: () => null,
  };
  globalThis.document = {
    getElementById: (id) => (id === 'pp-toggles' ? panelEl : null),
  };
  t.after(() => {
    globalThis.document = savedDoc;
  });

  const { owner, saves } = fakePanelChrome();

  // Normal open writes to storage.
  owner.setPanelCollapsed('pp-toggles', false, { explicit: true });
  assert.equal(saves.length, 1);

  // Nested holds suppress writes until every hold is released.
  const releaseA = owner.suspendPanelPersistence();
  const releaseB = owner.suspendPanelPersistence();
  owner.setPanelCollapsed('pp-toggles', false, { explicit: true });
  assert.equal(saves.length, 1);

  // Releasing once (even calling releaseA twice) keeps persistence suspended while B holds.
  releaseA();
  releaseA();
  owner.setPanelCollapsed('pp-toggles', true, { explicit: true });
  assert.equal(saves.length, 1);

  // Releasing the last hold restores persistence.
  releaseB();
  owner.setPanelCollapsed('pp-toggles', false, { explicit: true });
  assert.equal(saves.length, 2);
  assert.deepEqual(saves[1], { panelId: 'pp-toggles', collapsed: false });
});

test('a held or unsaved Data Layers change leaves whether it opens with chat as it was', (t) => {
  const savedDoc = globalThis.document;
  const panelEl = {
    id: 'data-panel',
    classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
    closest: () => null,
  };
  globalThis.document = {
    getElementById: (id) => (id === 'data-panel' ? panelEl : null),
  };
  startColumn.value = { top: 97, bottom: 431, start: 36, width: 394 };
  t.after(() => {
    globalThis.document = savedDoc;
    startColumn.value = null;
  });
  const { owner } = fakePanelChrome();
  const kept = [];
  owner._panelPosition = { saveCompanionClosed: (closed) => kept.push(closed) };
  const release = owner.suspendPanelPersistence();
  owner.setPanelCollapsed('data-panel', false, { explicit: true });
  release();
  owner.setPanelCollapsed('data-panel', true, {
    explicit: true,
    persist: false,
  });
  assert.deepEqual(kept, []);
  owner.setPanelCollapsed('data-panel', true, { explicit: true });
  assert.deepEqual(kept, [true]);
});
