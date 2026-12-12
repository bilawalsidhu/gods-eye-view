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

/** Where the person's own groups and their members are kept. */
const GROUPS_KEY = 'gev.areaGroups';

/** The saved groups, or none when nothing (or nothing readable) is saved. */
function readGroups() {
  try {
    const saved = JSON.parse(
      globalThis.localStorage?.getItem(GROUPS_KEY) || '{}',
    );
    const folders = Array.isArray(saved?.folders)
      ? saved.folders.filter(
          (folder) =>
            typeof folder?.id === 'string' && typeof folder?.name === 'string',
        )
      : [];
    const members =
      saved?.members && typeof saved.members === 'object'
        ? Object.fromEntries(
            Object.entries(saved.members).filter(
              ([, id]) => typeof id === 'string',
            ),
          )
        : {};
    return { folders, members };
  } catch {
    return { folders: [], members: {} };
  }
}

export const useAreasStore = defineStore('gev-areas', () => {
  const shown = ref(false);
  const openId = ref(null);
  const query = ref('');
  /** 'kind' groups the list by kind ("Group: kind"); the others sort it. */
  /** @type {import('vue').Ref<'used'|'name'|'size'|'kind'>} */
  const sort = ref('used');
  // The person's own groups, in the order made, and each area's group by
  // area id; replaced on each change and saved for the next visit.
  const saved = readGroups();
  /** @type {import('vue').ShallowRef<{id: string, name: string}[]>} */
  const folders = shallowRef(saved.folders);
  /** @type {import('vue').ShallowRef<Record<string, string>>} */
  const members = shallowRef(saved.members);
  // Replaced, not changed in place, so the view sees each change.
  const unfolded = shallowRef(new Set());
  const folded = shallowRef(new Set());
  // Bumped by each area opened, so Context comes forward on Areas (a click
  // on the map, a shape just drawn); ContextView watches it.
  const revealRevision = ref(0);
  // Setup's "Select area…": the workflow (and the run an Edit changes)
  // whose Setup gets the area the person picks in the list, or null.
  /** @type {import('vue').Ref<{workflowId: string, editRunId?: string|null, label: string} | null>} */
  const picking = ref(null);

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
    try {
      globalThis.localStorage?.setItem(
        GROUPS_KEY,
        JSON.stringify({ folders: folders.value, members: members.value }),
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
  /** Put an area in a group, or (null) back where it came from. */
  function moveToFolder(areaId, folderId) {
    const next = { ...members.value };
    if (folderId) next[areaId] = folderId;
    else delete next[areaId];
    members.value = next;
    saveGroups();
  }
  /** Close the page of an area that is gone. */
  function reconcile(existingIds) {
    if (openId.value && !existingIds?.has(openId.value)) openId.value = null;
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
    moveToFolder,
    reconcile,
  };
});
