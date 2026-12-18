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

/** A Map-backed localStorage for one test. */
function fakeStorage(t, seed = {}) {
  const data = new Map(Object.entries(seed));
  const storage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
  });
  t.after(() => {
    if (had) Object.defineProperty(globalThis, 'localStorage', had);
    else delete globalThis.localStorage;
  });
  return data;
}

test('groups of your own: made, named, filled, and kept for the next visit', (t) => {
  const data = fakeStorage(t);
  const areas = store();
  assert.deepEqual(areas.folders, []);
  const id = areas.createFolder('Group 1');
  assert.equal(typeof id, 'string');
  areas.renameFolder(id, '  Port survey ');
  areas.moveToFolder('drawn:anno-1', id);
  areas.moveToFolder('import:import-1:0', id);
  assert.deepEqual(areas.folders, [{ id, name: 'Port survey' }]);
  assert.deepEqual(areas.members, {
    'drawn:anno-1': id,
    'import:import-1:0': id,
  });
  // A blank name keeps the old one; out of a group is null.
  areas.renameFolder(id, '   ');
  areas.moveToFolder('import:import-1:0', null);
  assert.equal(areas.folders[0].name, 'Port survey');
  assert.deepEqual(areas.members, { 'drawn:anno-1': id });
  // After a reload the folder stays, empty: drawings and imports live only
  // for the page, and their ids start again, so a new one must not inherit.
  const again = store();
  assert.deepEqual(again.folders, [{ id, name: 'Port survey' }]);
  assert.deepEqual(again.members, {});
  assert.deepEqual(JSON.parse(data.get('gev.areaGroups')), {
    folders: [{ id, name: 'Port survey' }],
  });
});

test('members saved by an older visit are ignored on load', (t) => {
  fakeStorage(t, {
    'gev.areaGroups': JSON.stringify({
      folders: [{ id: 'g1', name: 'Ops' }],
      members: { 'drawn:anno-1': 'g1', 'import:import-1:0': 'g1' },
    }),
  });
  const areas = store();
  assert.deepEqual(areas.folders, [{ id: 'g1', name: 'Ops' }]);
  assert.deepEqual(areas.members, {});
});

test('an area that is gone leaves its group', (t) => {
  fakeStorage(t);
  const areas = store();
  const id = areas.createFolder('Ops');
  areas.moveToFolder('drawn:anno-1', id);
  areas.moveToFolder('import:import-1:0', id);
  areas.reconcile(new Set(['import:import-1:0']));
  assert.deepEqual(areas.members, { 'import:import-1:0': id });
});

test('removing a group drops it and its members', (t) => {
  const data = fakeStorage(t);
  const areas = store();
  const keep = areas.createFolder('Keep');
  const drop = areas.createFolder('Drop');
  areas.moveToFolder('drawn:anno-1', drop);
  areas.moveToFolder('drawn:anno-2', keep);
  areas.removeFolder(drop);
  assert.deepEqual(areas.folders, [{ id: keep, name: 'Keep' }]);
  assert.deepEqual(areas.members, { 'drawn:anno-2': keep });
  assert.deepEqual(JSON.parse(data.get('gev.areaGroups')).folders, [
    { id: keep, name: 'Keep' },
  ]);
});

test("groups a host put back stay out of this browser's saved copy", (t) => {
  const saved = JSON.stringify({ folders: [{ id: 'g1', name: 'Ops' }] });
  const data = fakeStorage(t, { 'gev.areaGroups': saved });
  const areas = store();
  areas.setGroups([{ id: 'g-private', name: 'Private folder' }], {});
  assert.deepEqual(areas.folders, [
    { id: 'g-private', name: 'Private folder' },
  ]);
  // Later edits are the host's to keep too.
  const id = areas.createFolder('Mine');
  areas.renameFolder(id, 'Still mine');
  areas.removeFolder('g-private');
  assert.equal(data.get('gev.areaGroups'), saved);
  // The next visit on this browser, without the host's snapshot.
  assert.deepEqual(store().folders, [{ id: 'g1', name: 'Ops' }]);
});

test('unreadable saved groups start empty', (t) => {
  fakeStorage(t, { 'gev.areaGroups': '{not json' });
  const areas = store();
  assert.deepEqual(areas.folders, []);
  assert.deepEqual(areas.members, {});
});

test("a host's attention puts a dot on the tab until it clears it", () => {
  const areas = store();
  assert.equal(areas.attention, false);
  areas.setAttention(true);
  assert.equal(areas.attention, true);
  areas.setAttention(false);
  assert.equal(areas.attention, false);
});

test("a host's page section is held until it is taken back", () => {
  const areas = store();
  assert.equal(areas.pageSection, null);
  const section = () => {};
  areas.setPageSection(section);
  assert.equal(areas.pageSection, section);
  areas.setPageSection('not a function');
  assert.equal(areas.pageSection, null);
});
