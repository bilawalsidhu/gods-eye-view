// src/ui/stores/areas.test.mjs — the Areas tab's store: showing the tab,
// the open area's page, folded groups, and an open area that went away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { useAreasStore } from './areas.js';

const store = () => useAreasStore(createPinia());

test('openArea shows the tab with the page', () => {
  const areas = store();
  assert.equal(areas.shown, false);
  assert.equal(areas.sort, 'used');
  areas.openArea('drawn:anno-1');
  assert.equal(areas.shown, true);
  assert.equal(areas.openId, 'drawn:anno-1');
  areas.closeArea();
  assert.equal(areas.openId, null);
  assert.equal(areas.shown, true, 'back to the list');
  areas.openArea('drawn:anno-1');
  areas.leave();
  assert.equal(areas.shown, false);
  assert.equal(areas.openId, null);
  areas.show();
  assert.equal(areas.shown, true);
});

test('a removed area closes its page', () => {
  const areas = store();
  areas.openArea('import:import-1:4');
  areas.reconcile(new Set(['import:import-1:4']));
  assert.equal(areas.openId, 'import:import-1:4');
  areas.reconcile(new Set());
  assert.equal(areas.openId, null);
  assert.equal(areas.shown, true);
});

test('a big group stays folded until opened, a small one until closed', () => {
  const areas = store();
  assert.equal(areas.isFolded('import-1', true), true);
  assert.equal(areas.isFolded('drawn', false), false);
  areas.toggleGroup('import-1', true);
  areas.toggleGroup('drawn', false);
  assert.equal(areas.isFolded('import-1', true), false);
  assert.equal(areas.isFolded('drawn', false), true);
  areas.toggleGroup('import-1', true);
  assert.equal(areas.isFolded('import-1', true), true);
});

test('opening an area asks Context to come forward', () => {
  const areas = store();
  const before = areas.revealRevision;
  areas.openArea('drawn:anno-1');
  assert.equal(areas.revealRevision, before + 1);
  areas.show();
  assert.equal(areas.revealRevision, before + 1, 'the tab alone does not');
});

test('reveal brings the list forward', () => {
  const areas = store();
  areas.openArea('drawn:anno-1');
  const before = areas.revealRevision;
  areas.reveal();
  assert.equal(areas.shown, true);
  assert.equal(areas.openId, null);
  assert.equal(areas.revealRevision, before + 1);
});

test('an opened drawing is the one Delete removes; any other area leaves no drawing selected', (t) => {
  let selectedId = 'a';
  globalThis.window ??= globalThis;
  const before = globalThis.window.__gevAnnotations;
  globalThis.window.__gevAnnotations = {
    select: (id) => (id === 'hidden' ? false : ((selectedId = id), true)),
    deselect: () => ((selectedId = null), true),
  };
  t.after(() => {
    globalThis.window.__gevAnnotations = before;
  });
  const areas = store();
  areas.openArea('drawn:b');
  assert.equal(selectedId, 'b');
  areas.openArea('import:import-1:4');
  assert.equal(selectedId, null);
  selectedId = 'a';
  areas.openArea('drawn:hidden');
  assert.equal(selectedId, null);
});
