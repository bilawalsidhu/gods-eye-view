import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';

/**
 * The Areas tab in Context: whether it is shown, the area whose page is
 * open, the list's search and sort, and the groups the person folded or
 * opened against their default (a group over AREA_FOLD_AFTER opens folded,
 * areaList.js).
 */
/**
 * The drawing whose page opens is the selected mark, so Delete removes the
 * drawing on screen; an imported feature, or a drawing that cannot be
 * selected (hidden), leaves none selected.
 * @param {string | null} id
 */
function selectAreaMark(id) {
  const annotations = globalThis.window?.__gevAnnotations;
  if (!annotations) return;
  const markId = id?.startsWith('drawn:') ? id.slice('drawn:'.length) : null;
  if (!markId || !annotations.select?.(markId)) annotations.deselect?.();
}

/**
 * Where the person's own groups are kept: their ids and names only.
 * Drawings and imports last only for the page, and their ids start again
 * after a reload, so who is in which group is never saved.
 */
const GROUPS_KEY = 'gev.areaGroups';

/** The saved groups, or none when nothing (or nothing readable) is saved. */
function readFolders() {
  try {
    const saved = JSON.parse(
      globalThis.localStorage?.getItem(GROUPS_KEY) || '{}',
    );
    return Array.isArray(saved?.folders)
      ? saved.folders
          .filter(
            (folder) =>
              typeof folder?.id === 'string' &&
              typeof folder?.name === 'string',
          )
          .map(({ id, name }) => ({ id, name }))
      : [];
  } catch {
    return [];
  }
}

export const useAreasStore = defineStore('gev-areas', () => {
  const shown = ref(false);
  const openId = ref(null);
  const query = ref('');
  /** 'kind' groups the list by kind ("Group: kind"); the others sort it. */
  /** @type {import('vue').Ref<'used'|'name'|'size'|'kind'>} */
  const sort = ref('used');
  // The person's own groups, in the order made (saved for the next visit),
  // and each area's group by area id (for this page only); replaced on each
  // change.
  /** @type {import('vue').ShallowRef<{id: string, name: string}[]>} */
  const folders = shallowRef(readFolders());
  /** @type {import('vue').ShallowRef<Record<string, string>>} */
  const members = shallowRef({});
  // Replaced, not changed in place, so the view sees each change.
  const unfolded = shallowRef(new Set());
  const folded = shallowRef(new Set());
  // Bumped by each area opened, so Context comes forward on Areas (a click
  // on the map, a shape just drawn); ContextView watches it.
  const revealRevision = ref(0);
  // A host's "something new" for the Areas tab (a watch that found
  // something): a dot on the tab until the host clears it.
  const attention = ref(false);
  // A host's own section on an area's page (createApplicationTools'
  // `areaPageSection`), or null: called with `{element, area, signal}`.
  /** @type {import('vue').ShallowRef<Function | null>} */
  const pageSection = shallowRef(null);
  // A host's splits for an opened layer row in What's inside now
  // (createApplicationTools' `areaLayerDetail`), or null: called with a
  // layer id, it gives `{fields?, row?, action?, component?}` or null.
  /** @type {import('vue').ShallowRef<Function | null>} */
  const layerDetail = shallowRef(null);
  // The component an application draws a picture's page with
  // (`importPictures`), or null.
  /** @type {import('vue').ShallowRef<object | null>} */
  const picturePage = shallowRef(null);
  // Setup's "Select area…": the workflow (and the run an Edit changes)
  // whose Setup gets the area the person picks in the list, or null.
  /** @type {import('vue').Ref<{workflowId: string, editRunId?: string|null, label: string} | null>} */
  const picking = ref(null);
  // Set once a host keeps the person's work (`hostKeepsGroups`, `setGroups`):
  // from then on the host keeps the groups, and this browser's shared saved
  // copy is left alone, so a later visit without that host never reads one
  // person's group names.
  let hostKeeps = false;

  function show() {
    shown.value = true;
  }
  function leave() {
    shown.value = false;
    openId.value = null;
    picking.value = null;
  }
  /** Show the tab with one area's page. */
  function openArea(id) {
    openId.value = typeof id === 'string' ? id : null;
    selectAreaMark(openId.value);
    show();
    revealRevision.value += 1;
  }
  /** Bring the list forward in Context (TOOLS ▸ Draw turned on). */
  function reveal() {
    openId.value = null;
    show();
    revealRevision.value += 1;
  }
  /** Show the list to pick an area for a workflow's Setup. */
  function startPick({ workflowId, editRunId = null, label = '' }) {
    picking.value = { workflowId, editRunId, label };
    reveal();
  }
  function endPick() {
    picking.value = null;
  }
  /** Back to the list. */
  function closeArea() {
    openId.value = null;
  }
  function isFolded(id, foldedByDefault) {
    return foldedByDefault ? !unfolded.value.has(id) : folded.value.has(id);
  }
  function toggleGroup(id, foldedByDefault) {
    const own = foldedByDefault ? unfolded : folded;
    const next = new Set(own.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    own.value = next;
  }
  function saveGroups() {
    if (hostKeeps) return;
    try {
      globalThis.localStorage?.setItem(
        GROUPS_KEY,
        JSON.stringify({ folders: folders.value }),
      );
    } catch {
      // Blocked or full: the groups still hold for this visit.
    }
  }
  /** A new group of one's own, last in the list; returns its id. */
  function createFolder(name) {
    const id = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    folders.value = [...folders.value, { id, name: String(name ?? '').trim() }];
    saveGroups();
    return id;
  }
  /** Rename a group; a blank name keeps the one it has. */
  function renameFolder(id, name) {
    const next = String(name ?? '').trim();
    if (!next) return;
    folders.value = folders.value.map((folder) =>
      folder.id === id ? { ...folder, name: next } : folder,
    );
    saveGroups();
  }
  /** Remove a group; its areas go back where they came from. */
  function removeFolder(id) {
    folders.value = folders.value.filter((folder) => folder.id !== id);
    members.value = Object.fromEntries(
      Object.entries(members.value).filter(([, folderId]) => folderId !== id),
    );
    saveGroups();
  }
  /** Put an area in a group, or (null) back where it came from. */
  function moveToFolder(areaId, folderId) {
    const next = { ...members.value };
    if (folderId) next[areaId] = folderId;
    else delete next[areaId];
    members.value = next;
  }
  /** A host keeps the groups from now on: stop saving them in this browser. */
  function hostKeepsGroups() {
    hostKeeps = true;
  }
  /**
   * Put back groups a host kept (see createApplicationTools' `keep`): both
   * lists replace what is there. The host keeps them from then on, so
   * neither these nor later edits go to this browser's saved copy. Entries
   * that are not what a group or a membership looks like are dropped.
   */
  function setGroups(nextFolders, nextMembers) {
    hostKeepsGroups();
    folders.value = (Array.isArray(nextFolders) ? nextFolders : [])
      .filter(
        (folder) =>
          typeof folder?.id === 'string' && typeof folder?.name === 'string',
      )
      .map(({ id, name }) => ({ id, name }));
    const known = new Set(folders.value.map((folder) => folder.id));
    members.value = Object.fromEntries(
      Object.entries(nextMembers ?? {}).filter(
        ([, folderId]) => typeof folderId === 'string' && known.has(folderId),
      ),
    );
  }
  /** @param {boolean} on */
  function setAttention(on) {
    attention.value = Boolean(on);
  }
  /** @param {Function | null} section */
  function setPageSection(section) {
    pageSection.value = typeof section === 'function' ? section : null;
  }
  /** @param {Function | null} detail */
  function setLayerDetail(detail) {
    layerDetail.value = typeof detail === 'function' ? detail : null;
  }
  /** @param {object | null} component */
  function setPicturePage(component) {
    picturePage.value = component ?? null;
  }
  /** Close the page of an area that is gone, and take it out of its group. */
  function reconcile(existingIds) {
    if (openId.value && !existingIds?.has(openId.value)) openId.value = null;
    const entries = Object.entries(members.value);
    const kept = entries.filter(([areaId]) => existingIds?.has(areaId));
    if (kept.length !== entries.length)
      members.value = Object.fromEntries(kept);
  }

  return {
    shown,
    openId,
    query,
    sort,
    folders,
    members,
    unfolded,
    folded,
    revealRevision,
    attention,
    pageSection,
    layerDetail,
    picturePage,
    picking,
    show,
    leave,
    openArea,
    reveal,
    startPick,
    endPick,
    closeArea,
    isFolded,
    toggleGroup,
    createFolder,
    renameFolder,
    removeFolder,
    moveToFolder,
    setGroups,
    hostKeepsGroups,
    setAttention,
    setPageSection,
    setLayerDetail,
    setPicturePage,
    reconcile,
  };
});
